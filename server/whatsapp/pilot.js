import {randomBytes,randomUUID} from 'node:crypto';
import {hash,metaClient,ChannelError} from './meta.js';
import {inboundContext} from '../assistant-inbound.js';
import {paginateMessage,renderResult} from './render.js';

const DAY=86400000;
const linkHelp='Open Paisay Dou and sign in. Generate a code on the linking screen and send the LINK message here.';
const terminal=['sent','uncertain','failed','expired'];
const safeFail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const retry=()=>safeFail('WhatsApp job needs another attempt.',503);
const stale='That message arrived out of order. Send your request again to use the current draft.';
const newReview='There is no matching current review to confirm. Send REVIEW for the bill, or describe the repayment again.';

function assistantFailure(error){
  if(error instanceof ChannelError)return error.category==='media'?error.message:'Media is unavailable. Resend the attachment or use the editor.';
  if(/spending limit|AI budget/i.test(error.message))return 'The OpenAI spending limit is reached. Your draft is safe. Continue in the Paisay Dou editor.';
  if(error.voiceError)return 'Voice processing is unavailable. Try a shorter recording or send the details as text. Your draft is safe.';
  if(/receipt could not be read/.test(error.message))return 'The receipt could not be read. Send a clear, cropped photo or add the details in the editor.';
  if(error.status===409)return error.message+' Send REVIEW or retry your message.';
  if(error.status===403)return linkHelp;
  return 'I could not finish this request. Your saved draft is safe. Try a shorter message or continue in the Paisay Dou editor.';
}

export function pilotConfig(){
  if(process.env.WHATSAPP_TRANSPORT==='openclaw')return {
    transport:'openclaw', key:process.env.PD_RELAY_KEY,
    recipients:[...new Set([process.env.PD_RELAY_RECIPIENTS,process.env.PD_RELAY_EXTRA_RECIPIENTS]
      .join(',').split(',').map(n=>n.trim().replace(/^\+/, '')).filter(Boolean))]
  };
  return {recipients:(process.env.WHATSAPP_TEST_RECIPIENTS||'').split(',').map(n=>n.trim().replace(/^\+/, '')).filter(Boolean),token:process.env.WHATSAPP_ACCESS_TOKEN,secret:process.env.META_APP_SECRET,verify:process.env.WHATSAPP_VERIFY_TOKEN,
    phoneId:process.env.WHATSAPP_PHONE_NUMBER_ID,wabaId:process.env.WHATSAPP_BUSINESS_ACCOUNT_ID,version:process.env.WHATSAPP_GRAPH_VERSION||'v23.0'};
}
export function pilotEnabled(config){
  return !!(Array.isArray(config.recipients)&&config.recipients.length>0&&config.recipients.length<=5&&config.recipients.every(n=>/^\d{6,15}$/.test(n))&&config.token&&config.secret&&config.verify&&/^\d+$/.test(config.phoneId||'')&&/^\d+$/.test(config.wabaId||'')&&/^v\d+\.\d+$/.test(config.version));
}
export function parseInbound(body,config){
  const events=[];
  if(body?.object!=='whatsapp_business_account'||!Array.isArray(body.entry))return events;
  for(const entry of body.entry){
    if(entry?.id!==config.wabaId||!Array.isArray(entry.changes))continue;
    for(const change of entry.changes){
      const v=change?.value;
      if(change?.field!=='messages'||v?.metadata?.phone_number_id!==config.phoneId||v.messaging_product!=='whatsapp'||!Array.isArray(v.messages))continue;
      for(const m of v.messages){
        if(typeof m?.from!=='string'||!/^\d{6,15}$/.test(m.from)||typeof m.id!=='string'||!m.id.length||m.id.length>300||!/^\d{1,11}$/.test(m.timestamp))continue;
        let input={kind:'unsupported'};
        if(m.type==='text'&&typeof m.text?.body==='string'&&m.text.body.length<=4000){
          const text=m.text.body.trim(),link=/^LINK\s+([0-9a-f]{24})$/i.exec(text);
          input=link?{kind:'link',digest:hash(link[1].toLowerCase())}:{kind:'text',text};
        }else if(['image','audio'].includes(m.type)&&typeof m[m.type]?.id==='string'&&/^\d{1,40}$/.test(m[m.type].id)){
          input={kind:m.type==='image'?'photo':'audio',mediaId:m[m.type].id,mime:String(m[m.type].mime_type||'').slice(0,100)};
        }
        events.push({id:hash(config.phoneId+'|'+m.id),metaId:m.id,sender:m.from,senderId:hash(m.from),
          timestamp:Number(m.timestamp)*1000,quoted:typeof m.context?.id==='string'?m.context.id.slice(0,300):null,input});
      }
    }
  }
  return events;
}
export function createPilot({db,assistant,clock=()=>new Date(),config=pilotConfig(),enqueue,fetcher,billClaims}){
  const relay=config.transport==='openclaw';
  const enabled=relay ? /^[a-f0-9]{64}$/.test(config.key||'') && config.recipients.length>0 &&
    config.recipients.every(n=>/^[1-9]\d{6,14}$/.test(n)) : pilotEnabled(config);
  const meta=metaClient(config,fetcher),now=()=>clock().getTime();
  const linkFor=userId=>db.one('wa_links',{userId});
  async function profile(userId){
    if(!enabled)return {enabled:false};
    const link=await linkFor(userId),pending=await db.one('wa_codes',{id:userId,expiresAt:{$gt:clock()}});
    return {enabled,reminderBinding:link?.binding||null,remindersAllowed:link?.remindersAllowed===true,linked:link?.last4||null,pending:pending?.last4||null,pendingId:pending?.last4?pending.attempt:null,lastIssue:link?.issue||null};
  }
  async function linkAction(userId,action,attempt){
    if(!enabled)safeFail('The WhatsApp pilot is not configured.',503);
    if(action==='issue'){
      if((await db.rateLimit('wa-code:'+userId,3600000)).count>10)safeFail('Try again in an hour.',429);
      const code=randomBytes(12).toString('hex');
      await db.update('wa_codes',{id:userId},{$set:{digest:hash(code),attempt:randomUUID(),senderId:null,last4:null,expiresAt:new Date(now()+600000)}},{upsert:true});
      return {code};
    }
    return db.transaction(async()=>{
      if(['allow-reminders','stop-reminders'].includes(action)){
        if(typeof attempt!=='string')safeFail('Refresh the link before changing reminders.',409);
        const changed=await db.update('wa_links',{userId,binding:attempt},{$set:{remindersAllowed:action==='allow-reminders'}});
        if(!changed.matchedCount)safeFail('Link your WhatsApp number first.',409);
      }else if(action==='unlink'){
        await db.remove('wa_links',{userId});await db.remove('wa_codes',{id:userId});
      }else if(action==='approve'){
        const pending=await db.one('wa_codes',{id:userId,expiresAt:{$gt:clock()}});
        if(!pending?.senderId)safeFail('Send your current LINK code from WhatsApp first.',409);
        if(attempt!==pending.attempt||!config.recipients.some(n=>hash(n)===pending.senderId))safeFail('Link request changed. Refresh and check the number again.',409);
        if(await linkFor(userId)||await db.one('wa_links',{id:pending.senderId}))safeFail('This account or number is already linked. Unlink first.',409);
        await db.insert('wa_links',{id:pending.senderId,userId,last4:pending.last4,binding:randomUUID(),linkedAt:clock()});
        await db.remove('wa_codes',{id:userId,digest:pending.digest});
      }else safeFail('Unknown linking action.');
      return profile(userId);
    });
  }
  async function accept(event){
    if(event.timestamp<=now()-DAY||event.timestamp>now()+120000)return;
    try{
      await db.update('wa_streams',{id:event.senderId},{$setOnInsert:{latest:0,sequence:0}},{upsert:true});
    }catch(e){if(e.code!==11000)throw e;}
    await db.transaction(async()=>{
      if(await db.one('wa_inbox',{id:event.id}))return;
      await db.update('wa_streams',{id:event.senderId},{$inc:{sequence:1},$set:{expiresAt:new Date(now()+8*DAY)}});
      const stream=await db.one('wa_streams',{id:event.senderId});
      const link=await db.one('wa_links',{id:event.senderId});
      const outboundId=link?.shown?.outboundId||link?.more?.after;
      const receipt=outboundId&&await db.one('wa_receipts',{id:hash(outboundId),senderId:event.senderId});
      // Quoting proves which review the user saw. A bare YES needs Meta's
      // delivery/read evidence from before the incoming message.
      const saw=outboundId&&!receipt?.failed&&(event.quoted?event.quoted===outboundId:event.timestamp>receipt?.delivered);
      const confirmable=saw&&link?.shown?.expires>now();
      await db.insert('wa_inbox',{...event,binding:link?.binding||null,witness:confirmable?link.shown.token:null,pageWitness:saw?outboundId:null,order:stream.sequence,
        status:'new',expiresAt:new Date(now()+8*DAY)});
    });
    const job=await db.one('wa_inbox',{id:event.id});
    if(!relay&&job&&!terminal.includes(job.status)){
      // No HTTP 200 until the queue accepts this durable ID. Meta retries a
      // failed enqueue. Re-enqueue after a lost acknowledgement is harmless.
      if(enqueue)await enqueue(event.id);
      else await processJob(event.id); // local Express runner
    }
  }
  async function prepare(job,link,loadMedia){
    const single=(text)=>({pages:[text]});
    if(!enabled||!config.recipients.includes(job.sender))return single('This is a private WhatsApp pilot. Ask the owner to approve your number, then link it from your Paisay Dou profile.');
    if(job.input.kind==='link'){
      if((await db.rateLimit('wa-link:'+job.senderId,600000)).count>8)return single('Too many linking attempts. Try in ten minutes.');
      if(link)return single('This number is already linked. You can unlink it in your Paisay Dou profile.');
      const changed=await db.update('wa_codes',{digest:job.input.digest,expiresAt:{$gt:clock()},$or:[{senderId:null},{senderId:job.senderId}]},
        {$set:{senderId:job.senderId,last4:job.sender.slice(-4)}});
      return single(changed.matchedCount?'Return to Paisay Dou, refresh the linking status, and approve these last four digits: '+job.sender.slice(-4)+'.':'Code expired or unavailable. '+linkHelp);
    }
    if(!link||link.binding!==job.binding||job.timestamp+1000<link.linkedAt.getTime())return single(linkHelp);
    const account=await db.one('users',{id:link.userId,claimed:true});
    if(!account)return single(linkHelp);
    const text=job.input.text||'',rawCommand=text.trim().toLowerCase();
    const command=job.input.kind==='text'&&link.shown?.kind==='debt'&&['ہاں','جی ہاں','haan'].includes(rawCommand)?'yes':rawCommand;
    if(command==='next'){
      if(!link.more?.pages?.length||link.more.until<=now())return {pages:['There are no more pages. Send REVIEW to see the active bill.'],keep:true};
      if(job.pageWitness!==link.more.after)return {pages:['Reply directly to the last review page with NEXT.'],keep:true};
      return link.more;
    }
    if(billClaims&&job.input.kind==='text'&&!['yes','review','new bill','cancel','change','keep details'].includes(command)){
      const claimReply=await billClaims.turn(job,link);
      if(claimReply)return {pages:paginateMessage(claimReply)};
    }
    const authorizeChannel=async()=>{
      const access=await db.update('wa_links',{id:job.senderId,binding:job.binding},{$inc:{turns:1}});
      if(!access.matchedCount)safeFail('This WhatsApp number was unlinked.',403);
    };
    const context={...inboundContext({sender:job.sender,messageId:job.id},{id:account.id,name:account.name},link.binding),authorizeChannel};
    let result;
    if(command==='yes'){
      if(link.more?.pages.length&&link.more.until>now())return {pages:['Read the remaining review first. Reply NEXT.'],keep:true};
      if(!link.shown||link.shown.expires<=now())return single(newReview);
      if(job.witness!==link.shown.token)return {pages:['Reply directly to the final review with YES, or send REVIEW for a fresh split.'],keep:true};
      result=await assistant.confirm({...context,input:{action:link.shown.kind,token:link.shown.token}});
    }else{
      let input=job.input;
      if(['photo','audio'].includes(input.kind))input=await (loadMedia||meta.media)(input);
      else if(input.kind!=='text')return single('Send text, a receipt photo, or a WhatsApp voice note up to 45 seconds.');
      else if(['review','new bill','cancel','change','keep details'].includes(command))input={kind:({'review':'preview','new bill':'new','cancel':'cancel','change':'change','keep details':'keep_details'})[command]};
      else if(/^open [a-z0-9_-]{1,100}$/i.test(text))input={kind:'draft',id:text.slice(5)};
      result=await assistant.turn({...context,input});
      if(loadMedia && ['audio','photo'].includes(input.kind) && job.input.caption?.trim()){
        result=await assistant.turn({...context,messageId:hash(job.id+':caption'),input:{kind:'text',text:job.input.caption}});
      }
    }
    return {pages:renderResult(result),review:result.review?{token:result.review.token,kind:result.review.kind,expires:result.review.expires}:null};
  }
  const cleanup={input:'',plan:'',sender:'',metaId:'',quoted:'',witness:'',pageWitness:''};
  async function processJob(id,loadMedia){
    const first=await db.one('wa_inbox',{id});if(!first||terminal.includes(first.status)||(first.transport==='openclaw')!==relay||(relay&&!loadMedia))return;
    const key=first.senderId,lock=randomUUID();
    const acquired=await db.update('wa_streams',{id:key,$or:[{lock:null},{lease:{$lt:clock()}}]},{$set:{lock,lease:new Date(now()+310000)}});
    if(!acquired.matchedCount)retry();
    try{
      let job=await db.one('wa_inbox',{id});if(!job||terminal.includes(job.status))return;
      const finish=(status,issue)=>db.update('wa_inbox',{id},{$set:{status,...issue?{issue}:{}},$unset:cleanup});
      const bound={id:key,binding:job.binding};
      if(job.status==='sending'){
        // Meta may have accepted the POST before a crash. Never resend it.
        await finish('uncertain','delivery_unknown');await db.update('wa_links',bound,{$set:{issue:'delivery_unknown'},$unset:{shown:'',more:''}});return;
      }
      if(!enabled||job.timestamp<=now()-DAY){await finish('expired','window_closed');return;}
      const [head]=await db.many('wa_inbox',{senderId:key,transport:relay?'openclaw':{$exists:false},timestamp:{$gt:now()-DAY},status:{$in:['new','ready','sending']}},{sort:{timestamp:1,order:1},limit:1});
      if(head?.id!==id)retry();
      const stream=await db.one('wa_streams',{id:key}),link=await db.one('wa_links',{id:key});
      if(job.status==='new'){
        let plan;
        try{plan=stream.latest>job.timestamp?{pages:[stale],keep:true}:await prepare(job,link,loadMedia);}
        catch(e){
          if(e.name?.startsWith('Mongo'))throw e;
          if(e.category==='token'||e.category==='rate'){await db.update('wa_links',bound,{$set:{issue:e.category}});retry();}
          plan={pages:[assistantFailure(e)]};
        }
        await db.transaction(async()=>{
          await db.update('wa_inbox',{id,status:'new'},{$set:{status:'ready',plan},$unset:{input:''}});
          await db.update('wa_streams',{id:key,lock},{$max:{latest:job.timestamp}});
        });
        job={...job,plan};
      }
      const live=await db.one('wa_links',{id:key});
      if(job.binding&&(live?.binding!==job.binding||!config.recipients.includes(job.sender))){await finish('expired','unlinked');return;}
      if(relay)return;
      const [page,...pages]=job.plan.pages;
      const claimed=await db.update('wa_inbox',{id,status:'ready'},{$set:{status:'sending'}});
      if(!claimed.matchedCount)return;
      let outboundId;
      try{outboundId=await meta.reply(job,page+(pages.length?'\nReply NEXT to continue.':''));}
      catch(e){
        const issue=e.category||'uncertain';
        await db.update('wa_links',bound,{$set:{issue},$unset:{shown:'',more:''}});
        if(['token','rate'].includes(issue)){
          await db.update('wa_inbox',{id,status:'sending'},{$set:{status:'ready',issue}});retry();
        }
        await finish(issue==='rejected'?'failed':'uncertain',issue);return;
      }
      await db.transaction(async()=>{
        await recordReply(job,outboundId);
        await db.update('wa_streams',{id:key,lock},{$max:{latest:job.timestamp}});
        await finish('sent');
      });
    }finally{await db.update('wa_streams',{id:key,lock},{$unset:{lock:'',lease:''}});}
  }
  async function recordReply(job,outboundId){
    const pages=job.plan.pages.slice(1),review=job.plan.review;
    if(!job.plan.keep)await db.update('wa_links',{id:job.senderId,binding:job.binding},{$set:{
      issue:null,more:pages.length?{pages,after:outboundId,until:job.plan.until||now()+600000,review:review||null}:null,
      shown:!pages.length&&review?{...review,outboundId,deliveredAt:now()}:null
    }});
    await db.update('wa_inbox',{id:job.id},{$set:{outboundId},$unset:{issue:''}});
  }
  async function relayTurn(event,loadMedia){
    await accept(event);
    const previous=await db.one('wa_inbox',{id:event.id});
    if(!previous)safeFail('Expired message.',410);
    if(previous.digest!==event.digest||previous.senderId!==event.senderId)safeFail('Message identity conflict.',422);
    await processJob(event.id,loadMedia);
    return relayReply(event.id,event.senderId);
  }
  async function relayReply(id,senderId){
    const job=await db.one('wa_inbox',{id,senderId,transport:'openclaw'});
    if(!job)safeFail('Unknown relay message.',404);
    if(terminal.includes(job.status))return {done:true};
    if(job.timestamp<=now()-DAY || (job.binding && !(await db.one('wa_links',{id:senderId,binding:job.binding})))){
      await db.update('wa_inbox',{id,status:'ready'},{$set:{status:'expired'},$unset:cleanup});
      return {done:true};
    }
    if(job.status!=='ready')safeFail('Message is processing.',503);
    const [page,...rest]=job.plan.pages;
    return {reply:{text:page+(rest.length?'\nReply NEXT to continue.':''),attachments:[]}};
  }
  async function relayAck(id,senderId,status,outboundId){
    await db.transaction(async()=>{
      const job=await db.one('wa_inbox',{id,senderId,transport:'openclaw'});
      if(!job)safeFail('Unknown relay receipt.',404);
      if(terminal.includes(job.status))return;
      if(job.status!=='ready')safeFail('Reply is not ready.',409);
      if(status==='accepted')await recordReply(job,outboundId);
      else await db.update('wa_links',{id:senderId,binding:job.binding},{$set:{issue:status},$unset:{shown:'',more:''}});
      await db.update('wa_inbox',{id},{$set:{status:status==='accepted'?'sent':status},$unset:cleanup});
    });
  }
  async function delivery(status){
    const {id:outboundId,recipient_id:phone}=status;
    const senderId=hash(phone),at=Number(status.timestamp)*1000;
    if(!config.recipients.includes(phone)||at<now()-DAY||at>now()+120000)return;
    const filter={id:hash(outboundId),senderId};
    const update=status.status==='failed'?{$set:{failed:true}}:{$min:{delivered:at}};
    await db.update('wa_receipts',filter,{...update,$setOnInsert:{expiresAt:new Date(now()+2*DAY)}},{upsert:true});
    if(status.status!=='failed')return;
    const row=await db.one('wa_inbox',{outboundId,senderId});
    if(!row)return;
    await db.update('wa_inbox',{id:row.id},{$set:{issue:'delivery_failed'}});
    const bound={id:senderId,binding:row.binding};
    await db.update('wa_links',bound,{$set:{issue:'delivery_failed'}});
    await db.update('wa_links',{...bound,$or:[{'shown.outboundId':outboundId},{'more.after':outboundId}]},{$unset:{shown:'',more:''}});
  }
  return {enabled,profile,linkAction,accept,processJob,delivery,relayTurn,relayReply,relayAck};
}
