import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHmac,randomUUID} from 'node:crypto';
import {offlineServer} from './helpers/offline-server.js';
import {proposal,row} from './helpers/voice.js';
import {webHandler} from '../server/whatsapp/webhook.js';
import {voiceWav,metaClient,hash} from '../server/whatsapp/meta.js';
import {renderResult} from '../server/whatsapp/render.js';

const phones=['15550100111','15550100222'];
const config=()=>({token:randomBytes(16).toString('hex'),secret:randomBytes(32).toString('hex'),verify:randomUUID(),
  phoneId:'10001',wabaId:'10002',recipients:phones,version:'v23.0'});
const signature=(bytes,c)=>'sha256='+createHmac('sha256',c.secret).update(bytes).digest('hex');
function envelope(c,messages){return {object:'whatsapp_business_account',entry:[{id:c.wabaId,changes:[{field:'messages',value:{
  messaging_product:'whatsapp',metadata:{phone_number_id:c.phoneId},messages}}]}]};}

import {ogg} from './helpers/ogg.js';
test('Web-standard production challenge and raw signature checks happen before database access',async()=>{
  const c=config(),events=[];const run=webHandler(async()=>({accept:async e=>events.push(e)}),c);
  const url='https://example.test/api/whatsapp/webhook';
  const challenge=await run(new Request(url+'?hub.mode=subscribe&hub.challenge=123&hub.verify_token='+c.verify));assert.equal(await challenge.text(),'123');
  assert.equal((await run(new Request(url+'?hub.mode=subscribe&hub.verify_token=no'))).status,403);
  const msg={from:phones[0],timestamp:'1234567890',type:'text',text:{body:'Hello'},id:'wamid.first'};
  const raw=JSON.stringify(envelope(c,[msg]),null,2);
  const post=(body,sig)=>run(new Request(url,{method:'POST',headers:{'content-type':'application/json','x-hub-signature-256':sig},body}));
  assert.equal((await post(raw+' ',signature(raw,c))).status,403);assert.equal(events.length,0);
  assert.equal((await post(raw,signature(raw,c))).status,200);assert.equal(events[0].sender,phones[0]);
  const foreign=raw.replace(c.phoneId,'99999');await post(foreign,signature(foreign,c));assert.equal(events.length,1);
  assert.equal((await post('{',signature('{',c))).status,400);
  const unavailable=webHandler(async()=>({accept:async()=>{throw Error('queue unavailable');}}),c);
  assert.equal((await unavailable(new Request(url,{method:'POST',headers:{'x-hub-signature-256':signature(raw,c)},body:raw}))).status,503);
});
test('real Opus decode and bounded authenticated media download',async()=>{
  const bytes=ogg(),wav=await voiceWav(bytes);assert.equal(wav.toString('ascii',0,4),'RIFF');assert.equal(wav.readUInt32LE(24),16000);
  assert.equal(wav.readUInt16LE(22),1);assert.equal(wav.length,32044);
  await assert.rejects(voiceWav(bytes.subarray(0,65)));
  const c=config();let url='https://elsewhere.example/file',size=3,downloads=0;
  const client=metaClient(c,async(u,o)=>{
    assert.equal(o.redirect,'error');assert.equal(o.headers.Authorization,'Bearer '+c.token);
    if(u.includes('graph.facebook.com'))return Response.json({url,id:'123',mime_type:'image/jpeg',file_size:size});
    downloads++;return new Response(Buffer.alloc(2*1024*1024+1));
  });
  const image={kind:'photo',mediaId:'123',mime:'image/jpeg'};
  await assert.rejects(client.media(image));assert.equal(downloads,0);
  url='https://lookaside.fbsbx.com/file';size=3000000;await assert.rejects(client.media(image));assert.equal(downloads,0);
  size=3;await assert.rejects(client.media(image));assert.equal(downloads,1);
});
test('signed WhatsApp messages link both identities, attach media, review, publish once and report repayments once',async()=>{
  const c=config(),queued=[],out=[],ai=[],scans=[],wav=ogg(),jpg=Buffer.from([255,216,255,224,0,16,0]);
  let time=Date.now(),sentCount=0,mode='ok',providerFailure=false;
  const transcript='دو لوگ inDrive';
  const app=await offlineServer({clock:()=>new Date(time),whatsapp:{config:c,enqueue:async id=>{queued.push(id);},fetcher:async(url,o)=>{
    if(url.endsWith('/messages')){
      const packet=JSON.parse(o.body);out.push(packet);assert.ok(packet.context.message_id);assert.ok(phones.includes(packet.to));
      if(mode==='token')return Response.json({error:{code:190}},{status:401});
      if(mode==='lost')throw Error('connection lost');
      return Response.json({messages:[{id:'reply-'+(++sentCount)}]});
    }
    const type=url.includes('123')?'image/jpeg':'audio/ogg';
    if(url.includes('graph.facebook.com'))return Response.json({id:type==='image/jpeg'?'123':'456',url:'https://lookaside.fbsbx.com/'+(type==='image/jpeg'?'123':'456'),mime_type:type});
    return new Response(type==='image/jpeg'?jpg:wav);
  }},voice:{key:randomUUID(),fetch:async(url,o)=>{assert.ok(url.endsWith('/transcriptions'));assert.ok(o.body.get('file').size>1000);return Response.json({text:transcript});}},
    assistant:{scanPhoto:async(bytes,mime,userId)=>{scans.push(userId);assert.ok(bytes.equals(jpg));return {source:'openai',expenseType:'itemized',receipt:{
      title:'Lunch',items:[{name:'Karahi',quantity:1,unitPriceCents:100000,lineTotalCents:100000,eligible:true}],charges:{taxCents:0,taxRate:null,taxBasis:null,deliveryCents:null,serviceCents:null,tipCents:null},receiptTotalCents:100000}};},
    model:async(text,ctx)=>{
      ai.push({text,speaker:ctx.speaker.id});
      if(providerFailure)throw Error('AI spending limit reached. Continue in the bill editor.');
      if(text==='I paid Alice 200')return {name:'prepare_repayment',args:{recipient:'Alice',amountCents:20000,bills:['Lunch']}};
      if(text==='Guest ride')return {name:'update_draft',args:{taxBasis:null,patch:proposal({expenseType:'ride',title:'Guest ride',fareCents:60000,passengers:['me','Aaliyah'],payers:[{person:'me',amountCents:null}]})}};
      if(text==='Long dinner')return {name:'update_draft',args:{taxBasis:null,patch:proposal({title:'Long dinner',tax:{kind:'fixed',amountCents:0,rate:null},
        items:Array.from({length:50},(_,i)=>row({name:'Dinner special with salad and freshly baked flatbread for the table '+i,servings:[[{person:'Bob',quantity:1}]]})),payers:[{person:'me',amountCents:null}]})}};
      if(text===transcript)return {name:'update_draft',args:{taxBasis:null,patch:proposal({expenseType:'ride',fareCents:50000,passengers:['me','Alice'],payers:[{person:'me',amountCents:null}]})}};
      return {name:'update_draft',args:{taxBasis:null,patch:proposal({items:[row({target:'Karahi',name:null,priceCents:null,quantity:null,servings:[[{person:'Bob',quantity:1}]]})],payers:[{person:'maine',amountCents:null}]})}};
    }}});
  const clock=()=>Math.floor(time/1000).toString();
  function incoming(sender,body,extra={}){
    time+=2000;return {id:'wamid.'+randomUUID(),from:sender,timestamp:clock(),...typeof body==='string'?{type:'text',text:{body}}:body,...extra};
  }
  async function webhook(msg){
    const raw=JSON.stringify(envelope(c,[msg]));
    const r=await fetch(app.base+'/api/whatsapp/webhook',{method:'POST',headers:{'content-type':'application/json','x-hub-signature-256':signature(raw,c)},body:raw});
    assert.equal(r.status,200);return hash(c.phoneId+'|'+msg.id);
  }
  async function delivery(sender,status='delivered'){
    const value=envelope(c,[]);value.entry[0].changes[0].value.statuses=[{status,id:'reply-'+sentCount,recipient_id:sender,timestamp:clock()}];
    const body=JSON.stringify(value);
    const r=await fetch(app.base+'/api/whatsapp/webhook',{method:'POST',headers:{'content-type':'application/json','x-hub-signature-256':signature(body,c)},body});
    assert.equal(r.status,200);
  }
  async function send(msg,delivered=true){
    const before=sentCount,id=await webhook(msg);await app.pilot.processJob(id);
    if(sentCount>before&&delivered)await delivery(msg.from);
    return out.at(-1)?.text.body;
  }
  async function link(user,sender){
    const {data}=await app.call('/whatsapp/link',user,{action:'issue'});
    assert.equal((await app.call('/whatsapp/link',user,{action:'approve'})).status,409);
    assert.match(await send(incoming(sender,'LINK '+data.code)),/Approve|approve/);
    const pending=(await app.call('/whatsapp/link',user)).data;
    assert.equal(pending.pending,sender.slice(-4));
    assert.equal((await app.call('/whatsapp/link',user,{action:'approve',attempt:randomUUID()})).status,409);
    assert.equal((await app.call('/whatsapp/link',user,{action:'approve',attempt:pending.pendingId})).data.linked,sender.slice(-4));
    assert.match(await send(incoming(sender,'yes')),/no matching/);
  }
  try{
    const [a,b]=phones;await app.user('alice',{linked:false});await app.user('bob',{linked:false});await app.link('alice','bob');
    assert.equal((await app.call('/whatsapp/link','unknown',{action:'issue'})).status,401);
    assert.match(await send(incoming(a,'I owe')),/Generate a code/);assert.equal(ai.length,0);
    const setup=(await app.call('/state','alice')).data;
    assert.equal(setup.user.whatsAppLinked,false);
    assert.ok(setup.people.some(p=>p.id==='bob'));
    await link('alice',a);
    assert.equal((await app.call('/state','alice')).data.user.whatsAppLinked,true);
    assert.equal((await app.call('/whatsapp/link','alice')).data.remindersAllowed,false);
    await link('bob',b);
    assert.match(await send(incoming(a,{type:'image',image:{id:'123',mime_type:'image/jpeg'}})),/Lunch|Karahi/);
    assert.deepEqual(scans,['alice']);
    const review=await send(incoming(a,'Bob ate it and I paid'),false);assert.match(review,/Before Smart Offset/);assert.match(review,/Reply YES/);
    assert.equal(ai.at(-1).speaker,'alice');assert.equal((await app.db.many('debts')).length,0);
    assert.match(await send(incoming(b,'yes')),/no matching/);
    const shown=(await app.db.one('wa_links',{id:hash(a)})).shown;
    assert.match(await send(incoming(a,'yes')),/Reply directly/);
    assert.equal((await app.db.many('debts')).length,0);
    const yes=incoming(a,'YES',{context:{id:shown.outboundId}});const id=await webhook(yes),before=out.length;await webhook(yes);
    await Promise.allSettled([app.pilot.processJob(id),app.pilot.processJob(id)]);await app.pilot.processJob(id);await webhook(yes);
    assert.equal(out.length,before+1);assert.match(out.at(-1).text.body,/Bill sent/);assert.equal((await app.db.many('debts')).length,1);
    assert.match(await send(incoming(b,'Outstanding')),/Lunch/);
    assert.match(await send(incoming(b,'I paid Alice 200')),/Reply YES to report/);
    const pay=incoming(b,'yes');await send(pay);await send(pay);assert.equal((await app.db.many('repayments')).length,1);
    assert.match(out.at(-1).text.body,/awaiting Alice/);
    assert.match(await send(incoming(b,{type:'audio',audio:{id:'456',mime_type:'audio/ogg; codecs=opus'}})),/inDrive/);
    assert.deepEqual(ai.at(-1),{text:transcript,speaker:'bob'});
    const data=JSON.stringify(await app.db.many('wa_inbox'));assert.ok(!data.includes(transcript)&&!data.includes(wav.toString('base64'))&&!data.includes('LINK '));
    const old=incoming(a,'some stale edit',{timestamp:String(Number(clock())-25)});
    assert.match(await send(old),/out of order/);
    assert.match(await send(incoming(a,{type:'document',document:{id:'123'}})),/voice note/);
    providerFailure=true;assert.match(await send(incoming(b,'more details')),/editor/);providerFailure=false;
    mode='token';const delayed=await webhook(incoming(a,'Pending'));await assert.rejects(app.pilot.processJob(delayed));
    assert.equal((await app.call('/whatsapp/link','alice')).data.lastIssue,'token');
    mode='ok';await app.pilot.processJob(delayed);assert.equal((await app.db.one('wa_inbox',{id:delayed})).status,'sent');
    mode='lost';const lost=await webhook(incoming(a,'Outstanding'));await app.pilot.processJob(lost);const count=out.length;
    await app.pilot.processJob(lost);assert.equal(out.length,count);assert.equal((await app.db.one('wa_inbox',{id:lost})).status,'uncertain');mode='ok';
    await send(incoming(a,'new bill'));
    const firstPage=await send(incoming(a,'Long dinner'));assert.match(firstPage,/Reply NEXT/);
    assert.match(await send(incoming(a,'yes')),/remaining review/);assert.equal((await app.db.many('debts')).length,1);
    let page=firstPage;
    while(page.includes('Reply NEXT'))page=await send(incoming(a,'next'));
    assert.match(page,/Reply YES to send/);
    time+=601000;
    assert.match(await send(incoming(a,'yes')),/no matching/);
    assert.equal((await app.db.many('debts')).length,1);
    await send(incoming(a,'new bill'));
    assert.match(await send(incoming(a,'Guest ride')),/Create guest “Aaliyah”/);
    assert.equal((await app.db.many('guests')).length,0);
    const creation=incoming(a,'Create guest Aaliyah');
    assert.match(await send(creation),/Aaliyah · Guest/);await send(creation);
    assert.equal((await app.db.many('guests')).length,1);
    assert.equal((await app.db.many('debts')).length,1);
    const guestReview=(await app.db.one('wa_links',{id:hash(a)})).shown;
    const guestYes=incoming(a,'yes',{context:{id:guestReview.outboundId}});
    assert.match(await send(guestYes),/Bill sent/);await send(guestYes);
    assert.equal((await app.db.many('debts')).length,2);
    await send(incoming(a,'new bill'));
    assert.match(await send(incoming(a,'Guest ride')),/Reply YES to send/);
    assert.equal((await app.db.many('guests')).length,1);
    assert.ok(out.every(reply=>phones.includes(reply.to)));
    const beforeUnlink=out.length;
    const staleJob=await webhook(incoming(a,'Outstanding'));await app.call('/whatsapp/link','alice',{action:'unlink'});await app.pilot.processJob(staleJob);
    assert.equal((await app.call('/state','alice')).data.user.whatsAppLinked,false);
    assert.equal((await app.call('/offline-publications','alice',{})).status,400);
    assert.ok((await app.call('/state','alice')).data.bills.length);
    assert.equal(out.length,beforeUnlink);assert.match(await send(incoming(a,'Outstanding')),/Generate a code/);
  }finally{await app.close();}
});

test('new and recovered profiles can use the app without granting WhatsApp or admin access',async t=>{
  const app=await offlineServer({whatsapp:{config:config()}});
  t.after(()=>app.close());
  const created=await app.call('/register',null,{name:'New member',username:'newmember',whatsAppLinked:true});
  assert.equal(created.status,201);
  const recovered=await app.call('/recover',null,{code:created.data.recoveryCode});
  assert.equal(recovered.status,200);
  for(const session of [created.data.token,recovered.data.token]){
    const setup=await app.call('/state',session);
    assert.equal(setup.data.user.whatsAppLinked,false);
    assert.deepEqual(setup.data.bills,[]);
    assert.equal((await app.call('/whatsapp/link',session)).data.enabled,true);
    assert.equal((await app.call('/repayments',session,{})).status,400);
    assert.equal((await app.call('/admin/history',session)).status,403);
  }
});

test('unlinked friends can publish, report and confirm a payment',async t=>{
  const app=await offlineServer();
  t.after(()=>app.close());
  for(const id of ['alice','bob'])await app.user(id,{linked:false});
  await app.link('alice','bob');
  const b=await app.publish('alice','bob',240000);
  const state=(await app.call('/state','bob')).data;
  const debt=state.debts.find(d=>d.bill_id===b.id);
  const report=await app.call('/repayments','bob',{requestId:'unlinked-report',debtIds:[debt.id],amountCents:debt.amount});
  assert.equal(report.status,201);
  const result=await app.call('/repayments/'+encodeURIComponent(report.data.id)+'/action','alice',{action:'confirm'});
  assert.equal(result.data.status,'confirmed');
  assert.equal((await app.call('/state','bob')).data.debts[0].paid_amount,debt.amount);
});
