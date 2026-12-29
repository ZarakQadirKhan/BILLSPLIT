import {receiptChoices,paymentCharges} from '../shared/receipt-groups.js';
import {debtDescription} from '../shared/debt-agent.js';
import {debtAnswer,debtReview} from './debt-review.js';
import {completionQuestions,shortAnswer} from '../shared/bill-completion.js';
import {directory,identifyParticipants,rememberName} from './participant-identifier.js';
import {CREATE_GUEST,newGuestId,guestLabel} from '../shared/guests.js';
import {lockNewBillGuests,saveGuest} from './guests.js';
import {randomUUID,createHash} from 'node:crypto';
import {billAudience,money,calculate} from '../shared/calculations.js';
import {canonical} from '../shared/publication.js';
import {draftSnapshot} from '../shared/bill-snapshot.js';
import {voiceContext} from '../shared/voice-bill.js';
import {payableAmount} from '../shared/payments.js';
import {validReceiptImage} from './receipt-scan.js';
import {validAssistantCall} from './assistant-model.js';
import {billReview,receiptPatch,applyPatch,personLabel} from './assistant-drafts.js';
import {balances,preparePayment} from './assistant-ledger.js';

const help={
  bills:'Describe the items, who shared each serving, who paid, and any tax or discount. Review the split, then press Confirm & send.',
  discounts:'You can specify a percentage on the first part of eligible spending. For a maximum-saving promotion on a new bill, supply the actual rupees saved.',
  rides:'Tell me the inDrive fare, who rode, and who paid. Passengers split the fare equally. Funding can be split between multiple people.',
  payments:'To report money you sent, tell me the recipient, bill and amount. The recipient approves it in Payments. If someone paid you, tell me who and for which bill. I’ll show you the amount to confirm.',
  offsets:'Smart Offset cancels eligible amounts when two people owe each other. Outstanding shows what is still payable after offsets.',
  claiming:'Assign portions yourself in the chat or editor, then review and send. This version has no self-claiming option.',
  friends:'Open Friends, search for their profile, and send a friend request. They can accept inside Paisay Dou.',
  privacy:'Text, voice notes and photos can go to OpenAI for processing. Paisay Dou stores the draft and review state. Raw attachments and transcripts stay out of the database.',
  recovery:'Use your saved recovery code on the welcome screen to open your existing profile.'};
const shortcuts=['I owe','Owed to me','Outstanding','Pending'];
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const digest=x=>createHash('sha256').update(canonical(x)).digest('hex');
const safeId=v=>typeof v==='string'&&/^[\w-]{1,100}$/.test(v);

const plain = text => text.trim().replace(/[“”"]/g,'').replace(/[.!?]+$/,'').trim().toLowerCase();
const rupees = value => /^(?:(?:rs\.?|pkr)\s*)?(\d[\d,]*(?:\.\d{1,2})?)(?:\s*(?:rs\.?|rupees|pkr))?$/i.exec(value.trim())?.[1].replaceAll(',','');
function incomingPayment(text,intent){
  const statement=text.replace(/\s+so (?:confirm|mark) (?:that|it)(?: as)? (?:paid|payed)[.!]?$/i,'');
  const explicit=/^([\p{L}\p{M}@][\p{L}\p{M}\d_@ .’'-]{0,79}?) (?:already )?(?:paid|payed) me(?: back)?(?: for (.{1,120}?))?[.!]?$/iu.exec(statement);
  const lines=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const transfer=lines.length===3&&/^(.{1,80}?) to me$/i.exec(lines[0]);
  const amount=rupees(transfer?lines[2]:text);
  const amountCents=amount==null?null:Math.round(Number(amount)*100);
  if(transfer&&amountCents>0&&amountCents<=10000000000&&lines[1].length<=200){
    return {payer:transfer[1],amountCents,bills:[lines[1].replace(/ bill$/i,'')],newReceipt:true};
  }
  if(explicit)return {payer:explicit[1],amountCents:null,bills:explicit[2]?[explicit[2]]:[],newReceipt:true};
  if(intent?.direction!=='received')return null;
  if(/^all bills[.!]?$/i.test(text))return {payer:null,amountCents:null,bills:['*']};
  const bill=/^for (.{1,200})$/i.exec(text)?.[1];
  if(bill)return {payer:null,amountCents:null,bills:[bill]};
  if(amountCents>0&&amountCents<=10000000000)return {payer:null,amountCents,bills:[]};
  return null;
}
function directAnswer(text,fields){
  const explicit=/^answer\s+(.+)$/i.exec(text);
  const first=fields[0];
  if(explicit && first){
    const value=explicit[1].trim();
    if(first.options && /^\d+$/.test(value)){
      const option=first.options[Number(value)-1];
      if(option && option[0]!==CREATE_GUEST)return [{key:first.key,value:option[0]}];
    }
    if(!first.options && first.kind==='text')return [{key:first.key,value}];
    if(['money','quantity'].includes(first.kind) && rupees(value)!==undefined)return [{key:first.key,value:rupees(value)}];
  }
  const candidates=explicit&&first?[first]:fields;
  const options=candidates.flatMap(field=>(field.options||[]).filter(([value,label])=>
    plain(label)===plain(explicit?.[1]??text)||(value!==CREATE_GUEST&&plain(value)===plain(explicit?.[1]??text)))
    .map(([value])=>({key:field.key,value})));
  if(options.length && options.every(a=>a.value===CREATE_GUEST))return options;
  if(options.length===1)return options;
  if(fields.length===1 && ['money','quantity'].includes(first.kind) && rupees(text)!==undefined)
    return [{key:first.key,value:rupees(text)}];
  return [];
}

const fresh=()=>({debt:null,draftId:null,version:null,clarify:null,needs:[],notes:[],receiptOptions:[],intent:null,review:null,last:'Describe a bill, attach a receipt, or ask about your balance.'});
const asDraft=row=>row&&({...row.data,id:row.id,version:row.version,status:'draft',creatorId:row.creator_id,entryMode:'manual'});

export function createBillAssistant({db,recordDebt,model,processVoice,scanPhoto,validatePublication,publishSavedBill,payments,deliver,clock=()=>new Date()}){
  const owned=(user,id)=>id?db.one('bills',{id,creator_id:user,status:'draft'}):null;
  function scope(account,conversationId){
    if(!account?.id)fail('Sign in first.',401);
    if(!safeId(conversationId))fail('Invalid conversation.');
    return JSON.stringify([account.id,conversationId]);
  }
  function seal(kind,summary){
    return {kind,token:randomUUID(),expires:clock().getTime()+600000,summary};
  }
  async function state({account,conversationId}){
    const chat=await db.one('assistant_chats',{id:scope(account,conversationId)});
    const s=chat?.state||fresh(), row=await owned(account.id,s.draftId);
    const stale=s.draftId&&row?.version!==s.version;
    return {reply:stale?'The draft changed. Open it or request a fresh review.':s.last,
      draft:asDraft(row),needs:stale?[]:s.needs,review:!stale&&s.review?.expires>clock().getTime()?s.review:null};
  }
  async function interpret(input,s,base,people,user){
    if(!input||typeof input.kind!=='string')fail('Choose a message or attachment.');
    if(['new','cancel','change','preview','keep_details'].includes(input.kind))return {name:input.kind,args:{}};
    if(input.kind==='draft'&&safeId(input.id))return {name:'draft',args:{id:input.id}};
    if(input.kind==='answers')return validAssistantCall({name:'answer_fields',args:{answers:input.answers}});
    const missing=base&&!s.debt&&!s.needs.length&&!s.intent?completionQuestions(base):[];
    const nextQuestion=missing.find(q=>s.last?.includes(q.label));
    const answer=text=>{
      if(!nextQuestion||s.receiptOptions?.length)return null;
      const patch=shortAnswer(text,base,nextQuestion,people);
      return patch?{name:'update_draft',args:{patch,taxBasis:null}}:null;
    };
    const context={debt:s.debt,nextQuestion,missing:missing.slice(0,12),speaker:{id:user.id,name:user.name},people:people.slice(0,100).map(p=>({id:p.id,name:p.name,username:p.username,...p.guest?{label:guestLabel(p)}:{}})),
      draft:base?voiceContext(base):null,receiptOptions:s.receiptOptions,fields:s.needs,intent:s.intent,lastQuestion:s.last};
    if(input.kind==='text'){
      if(typeof input.text!=='string'||!input.text.trim()||input.text.length>4000)fail('Enter a message of up to 4,000 characters.');
      const text=input.text.trim(),view=shortcuts.find(v=>v.toLowerCase()===text.toLowerCase());
      const debtReply=debtAnswer(text,s.debt);
      if(debtReply)return debtReply;
      const receipt=incomingPayment(text,s.intent);
      if(receipt){
        const {newReceipt,...args}=receipt;
        return {...validAssistantCall({name:'prepare_received_payment',args}),newReceipt};
      }
      const choices=directAnswer(text,s.needs);
      if(choices.length)return {name:'answer_fields',args:{answers:choices},explicit:true};
      if(/^answer\s/i.test(text)&&s.needs.length)return {name:'ask',args:{question:'That answer did not match the expected format.'},invalidAnswer:true};
      const create=/^create guest ["“]?([^"“”\n]{1,60}?)["”]?$/iu.exec(text);
      if(create)return {name:'create_guest',args:{name:create[1]}};
      if(view)return {name:'balances',args:{view,friend:null,bill:null}};
      const quick=answer(text);
      if(quick)return validAssistantCall(quick);
      if(base && !base.paidBy && !s.needs.length && s.last.includes('Who paid the original bill?')){
        const named=/^payer\s+(.+)$/i.exec(text)?.[1];
        const person=named || (['me','i did','i paid'].includes(plain(text)) ? 'me' : null);
        if(person && person.length<=200){
          const args=receiptPatch({title:'',items:[],charges:{
            taxBasis:null,deliveryCents:null,serviceCents:null,tipCents:null
          },receiptTotalCents:null},base,base.kind==='ride'?'ride':'itemized');
          args.patch.payers=[{person,amountCents:null}];
          return validAssistantCall({name:'update_draft',args});
        }
      }
      if(base && !s.debt && !s.needs.length && calculate(base).taxMissing){
        const answer=/^tax(?: was)?\s+(.+)$/i.exec(text)?.[1];
        const value=rupees(answer??'') ?? (/^(no tax|none|zero)[.!]?$/i.test(text)?'0':undefined);
        const taxCents=value===undefined ? null : Math.round(Number(value)*100);
        if(taxCents!==null && Number.isSafeInteger(taxCents) && taxCents<=10000000000){
          return validAssistantCall({name:'update_draft',args:receiptPatch({title:'',items:[],charges:{
            taxCents,taxRate:null,taxBasis:null,deliveryCents:null,serviceCents:null,tipCents:null
          },receiptTotalCents:null},base)});
        }
      }
      if(s.receiptOptions?.length&&/^\d[\d,]*(\.\d{1,2})?$/.test(text)){
        const amount=Math.round(Number(text.replaceAll(',',''))*100);
        const options=s.receiptOptions.filter(o=>o.receiptTotalCents===amount);
        if(options.length===1){
          const option=options[0];
          const args=receiptPatch({title:'',items:[],charges:{taxCents:option.taxCents,taxRate:option.taxRate,taxBasis:option.taxBasis??null,
            deliveryCents:null,serviceCents:null,tipCents:null},receiptTotalCents:amount},base);
          return {...validAssistantCall({name:'update_draft',args}),chosenReceipt:option};
        }
      }
      if((await db.rateLimit('assistant:'+user.id)).count>12)fail('Too many messages. Try again shortly or use the editor.',429);
      return validAssistantCall(await model(text,context));
    }
    if(input.consent!==true)fail('Confirm OpenAI processing before sending media.');
    if(input.kind==='audio'){
      return validAssistantCall(await processVoice({audio:input.data,mime:input.mime,consent:true,context:base?{...base,kind:base.kind||"food"}:null},user.id,people,undefined,
        (text,signal)=>{
          const reply=debtAnswer(text,s.debt);
          return reply?.name==='edit_debt'?reply:answer(text)??model(text,context,signal);
        }));
    }
    if(input.kind==='photo'&&typeof input.data==='string'&&input.data.length<=2796204){
      const bytes=Buffer.from(input.data,'base64');
      if(!validReceiptImage(bytes,input.mime))fail('Choose a valid receipt photo under 2 MB.');
      const result=await scanPhoto(bytes,input.mime,user.id);
      if(result.source!=='openai')fail('The receipt could not be read. Your draft is safe. Add the items in the editor or try again.',503);
      const call=validAssistantCall({name:'update_draft',args:receiptPatch(result.receipt,base,result.expenseType)});
      return {...call,receiptOptions:receiptChoices(result.receipt),rounding:result.receipt.roundingCents};
    }
    fail('Unsupported attachment.');
  }
  async function checkedReview(row,people,s,user){
    const result=billReview(row,people,s.needs,s.notes);
    if(!result.issues.length){
      try{await validatePublication(row,user.id);}
      catch(error){if(error.name?.startsWith('Mongo'))throw error;result.issues.push(error.message);}
    }
    return result;
  }
  async function execute(call,s,row,people,user,input){
    const {name,args}=call;
    if(['prepare_debt','edit_debt','debt_guest','debt_choice'].includes(name)||s.debt&&name==='preview'){
      if(s.needs.length)fail('Answer the pending bill question or send CANCEL first.');
      if(name!=='prepare_debt'&&!s.debt)fail('Describe a new debt first.');
      return debtReview(db,user,s,call,people,clock,seal);
    }
    if(s.debt&&name==='change'){s.review=null;s.last='What should I change about this debt?';return {};}
    if(!['ask','help','find','balances'].includes(name))s.debt=null;
    if(['balances','help','ask','find'].includes(name))s.review=null;
    function resetReply(text){s.last=text;return {};}
    async function reviewDraft(){
      if(!row)return resetReply('Which bill would you like to review? Describe a new bill or choose a private draft.');
      const {summary,issues}=await checkedReview(row,people,s,user);
      if(s.receiptOptions?.length&&!row.data.tax.confirmed){
        const amounts=s.receiptOptions.filter(o=>o.receiptTotalCents!=null).map(o=>money(o.receiptTotalCents));
        if(amounts.length)issues.unshift('Which final amount did you pay? '+amounts.join(' or ')+'.');
      }
      s.review=issues.length?null:seal('publish',summary);
      s.last=issues[0]??'Review the split before sending it.';
      return {preview:summary,canKeepDetails:s.notes.length>0&&!s.needs.length};
    }
    if(name==='new'||name==='cancel'){
      Object.assign(s,fresh());return resetReply(name==='new'?'Ready for a new bill. What was it for?':'Action cancelled. Your saved drafts are in Your bills.');
    }
    if(name==='draft'){
      row=await owned(user.id,args.id);if(!row)fail('This private draft is unavailable.',404);
      Object.assign(s,fresh(),{draftId:row.id,version:row.version});return reviewDraft();
    }
    if(name==='create_guest'){
      const guest=await saveGuest(db,user.id,{id:newGuestId(),name:args.name});
      s.review=null;
      return resetReply('Added '+guestLabel(guest)+'. Tell me which item or ride share belongs to them.');
    }
    if(name==='change'){
      s.review=null;s.clarify=null;s.needs=[];
      return resetReply(row?'I kept your saved draft. Tell me the correction or missing detail you want to add.':'Describe the bill again with the corrected details.');
    }
    if(name==='keep_details'){
      if(s.needs.length)return resetReply('Answer the remaining question first.');
      s.notes=[];
      return reviewDraft();
    }
    if(name==='preview')return reviewDraft();
    if(name==='balances'){
      const result=await balances(db,user.id,args);
      // A restored chat never displays a cached ledger balance.
      s.last='Choose a balance shortcut to see the latest amounts.';
      return {reply:args.view,balance:result};
    }
    if(name==='help')return resetReply(help[args.topic]);
    if(name==='ask')return {...resetReply(args.question),clarificationHint:call.invalidAnswer?args.question:null};
    if(name==='find'){
      const query=args.query?.toLowerCase()||'';
      if(args.kind==='friends'){
        const names=people.filter(p=>(p.name+' '+p.username).toLowerCase().includes(query)).map(p=>personLabel(people,p.id));
        return resetReply(names.join(', ')||'No matching friends.');
      }
      const outings=await db.many('outings',{members:user.id},{projection:{id:1,_id:0}});
      const visible=await db.many('bills',{$or:[{creator_id:user.id},{status:'published',participants:user.id},{status:'published','data.outingId':{$in:outings.map(o=>o.id)}}]},{sort:{created_at:-1},projection:{id:1,'data.title':1,status:1,version:1}});
      const bills=visible.filter(b=>b.data.title.toLowerCase().includes(query)).map(b=>({id:b.id,title:b.data.title,status:b.status}));
      return { ...resetReply(bills.length?'Choose the bill you mean.':'No matching bills.'),bills};
    }
    if(name==='prepare_repayment'||name==='prepare_received_payment'){
      const received=name==='prepare_received_payment', direction=received?'received':'sent', key=received?'payer':'recipient';
      const previous=!call.newReceipt&&(s.intent?.direction??'sent')===direction?s.intent||{}:{};
      const same=!args[key]||!previous[key]||plain(args[key])===plain(previous[key]);
      const changedBills=received&&args.bills.length&&previous.bills?.length&&
        (args.bills.length!==previous.bills.length||args.bills.some((bill,i)=>plain(bill)!==plain(previous.bills[i])));
      s.intent={direction,[key]:args[key]??previous[key]??null,amountCents:args.amountCents??(same&&!changedBills?previous.amountCents:null)??null,
        bills:args.bills.length?args.bills:same?previous.bills||[]:[]};
      let p;
      try{p=await preparePayment(db,user.id,s.intent);}
      catch(e){if(!e.ambiguous)throw e;p={reply:e.message};}
      s.review=p.summary?seal(received?'received_payment':'repayment',p.summary):null;
      return resetReply(p.reply||(received?'Review the payment you received.':'Review this external payment report.'));
    }
    let job;
    if(name==='answer_fields'){
      if(!s.clarify||!args.answers.length)fail('There is no matching question. Ask for a fresh review.',409);
      job=s.clarify;
      for(const {key,value} of args.answers){
        const need=s.needs.find(n=>n.key===key);
        if(!need||(need.options&&!need.options.some(([v])=>v===value)))fail('Choose an answer from the active question.');
        if(value===CREATE_GUEST){
          const normalized=t=>t?.replace(/[“”"]/g,'').trim().toLowerCase();
          const explicit=input.kind==='answers'||(input.kind==='text' && normalized(input.text)===normalized('Create guest '+need.guestName));
          if(!explicit||!need.guestName)fail('To add this guest, choose or type Create guest '+need.guestName+'.');
          const prior=args.answers.slice(0,args.answers.findIndex(a=>a.key===key)).find(a=>a.value===CREATE_GUEST && s.needs.find(n=>n.key===a.key)?.guestName===need.guestName);
          if(prior){job.answers[key]=job.answers[prior.key];continue;}
          const guest=await saveGuest(db,user.id,{id:newGuestId(),name:need.guestName});
          people.push(guest);job.answers[key]=guest.id;
        }else {
          job.answers[key]=value;
          if(need.guestName && (call.explicit||input.kind==='answers') && job.learn)
            await rememberName(db,user.id,need.guestName,value,people);
        }
      }
    }else if(name==='update_draft'){
      if(s.needs.length&&s.clarify)
        return {...resetReply('The last change still needs an answer.'),clarificationHint:s.last};
      job={base:row?.data??null,args,answers:{},learn:input.kind==='audio'||input.kind==='text'};
    }else fail('Unknown assistant action.');
    if(job.base?.receipts)return resetReply("Edit combined receipts in Paisay Dou to keep each receipt’s charges separate.");
    const updated=applyPatch(job.base,job.args,people,user.id,job.answers);
    s.review=null;s.intent=null;s.needs=updated.needs;s.clarify=s.needs.length?job:null;
    s.notes=(updated.notes||[]).filter(note=>!note.endsWith('enter the missing price in the editor.') && note!=='Enter the missing tax in the editor.');
    if(!updated.bill)return resetReply(s.needs.map(n=>n.label).join(' '));
    if(call.chosenReceipt) Object.assign(updated.bill,paymentCharges(call.chosenReceipt));
    if(call.rounding!=null){
      updated.bill.adjustmentCents=call.rounding;
      updated.bill.adjustmentReason=call.rounding?'Printed rounding':'';
    }
    if(call.receiptOptions)s.receiptOptions=call.receiptOptions;
    if(updated.bill.tax.confirmed)s.receiptOptions=[];
    const data=draftSnapshot({...updated.bill,guidedDraft:true}),participants=billAudience(data).filter(Boolean);
    if(participants.some(id=>!people.some(p=>p.id===id)&&!row?.participants.includes(id)))fail('Choose people from your eligible friends.');
    await lockNewBillGuests(db,user.id,participants,row?.participants);
    if(row){
      const changed=await db.update('bills',{id:row.id,creator_id:user.id,version:row.version,status:'draft'},{$set:{data,participants},$inc:{version:1}});
      if(!changed.matchedCount)fail('Your draft changed. Reopen it before applying this edit.',409);
      row={...row,data,version:row.version+1};
    }else{
      row={id:randomUUID(),creator_id:user.id,status:'draft',data,participants,version:1,created_at:clock().toISOString()};
      await db.insert('bills',row);
    }
    s.draftId=row.id;s.version=row.version;return reviewDraft();
  }
  async function confirm(input,s,row,people,user){
    const review=s.review;
    if(!review||review.token!==input.token||review.kind!==input.action||review.expires<=clock().getTime())
      fail('This confirmation is unavailable or expired. Request a fresh review.',409);
    let extra={};
    if(review.kind==='debt'){
      if(!s.debt)fail('Request a new debt review.',409);
      await debtReview(db,user,s,{name:'preview'},people,clock,seal);
      if(!s.review||digest(s.review.summary)!==digest(review.summary))return {};
      const recorded=await recordDebt(user.id,{...review.summary,requestId:review.token});
      const debt=await db.one('debts',{bill_id:recorded.id});
      s.last='Debt recorded. '+debtDescription(review.summary,review.summary.label)+'\nRemaining after Smart Offset: '+money(payableAmount(debt));
      s.review=null;s.debt=null;
      return {publishedId:recorded.id};
    }
    if(review.kind==='publish'){
      if(!row)fail('The draft is no longer available.',409);
      const stale=s.version!==row.version;
      if(stale){s.needs=[];s.notes=[];s.clarify=null;s.version=row.version;}
      const current=await checkedReview(row,people,s,user);
      if(stale||current.issues.length||digest(current.summary)!==digest(review.summary)){
        s.review=current.issues.length?null:seal('publish',current.summary);
        s.last=['The bill changed. Review it again.',...current.issues].join(' ');return {preview:current.summary};
      }
      await publishSavedBill(user.id,row.id,row.version);
      const debts=await db.many('debts',{bill_id:row.id});
      const who=id=>personLabel(people,id);
      extra={publishedId:row.id,original:current.summary.transfers,remaining:debts.map(d=>({from:who(d.debtor_id),to:who(d.creditor_id),amount:payableAmount(d)}))};
      Object.assign(s,fresh());s.last=`Bill sent. ${current.summary.title} · ${money(current.summary.total)}.`;
    }else{
      const current=await preparePayment(db,user.id,s.intent);
      if(!current.summary||digest(current.summary)!==digest(review.summary)){
        s.review=current.summary?seal(review.kind,current.summary):null;s.last=current.reply||'The balance changed. Review the updated allocation.';return {};
      }
      const received=review.kind==='received_payment';
      const report=await payments[received?'receive':'report'](user,{requestId:review.token,debtIds:current.summary.allocations.map(r=>r.debtId),amountCents:current.summary.amount});
      if(received)s.last=`Recorded ${money(report.amount)} received from ${current.summary.payer}. Balances updated.`;
      else if(report.status==='confirmed')s.last=`Recorded ${money(report.amount)} paid to ${current.summary.recipient}. Balances updated.`;
      else s.last='Reported, awaiting '+current.summary.recipient+'’s confirmation.';
      s.review=null;s.intent=null;extra={reportedId:report.id};
    }
    return extra;
  }
  // Provider work stays outside Mongo retries. The lease serializes input; the
  // version check also detects edits from the regular editor during processing.
  async function dispatch({account,conversationId,messageId,input,authorizeChannel},confirmation=false){
    const id=scope(account,conversationId);
    if(!safeId(messageId))fail('A unique incoming message ID is required.');
    if(!input||typeof input!=='object')fail('Choose a message or confirmation.');
    if(confirmation&&(!['debt','publish','repayment','received_payment'].includes(input.action)||!safeId(input.token)))fail('Invalid confirmation.');
    const messageKey=JSON.stringify([id,messageId]),hash=digest({confirmation,input});
    const confirmationKey=confirmation?JSON.stringify([id,input.action,input.token]):null;
    async function replay(){
      const prior=await db.one('assistant_messages',{id:messageKey});
      if(!prior){
        const completed=confirmationKey&&await db.one('assistant_messages',{id:confirmationKey});
        return completed?{...await state({account,conversationId}),...completed.result}:null;
      }
      if(prior.hash!==hash)fail('Message ID already used for different content.',409);
      return {...await state({account,conversationId}),...prior.result,...prior.balanceArgs?{balance:await balances(db,account.id,prior.balanceArgs)}:{}};
    }
    const prior=await replay();if(prior)return prior;
    try{await db.update('assistant_chats',{id},{$setOnInsert:{state:fresh()}},{upsert:true});}
    catch(e){if(e.code!==11000)throw e;}
    const lock=randomUUID();
    const acquired=await db.update('assistant_chats',{id,$or:[{lock:null},{lease:{$lt:clock()}}]},{$set:{lock,lease:new Date(clock().getTime()+180000)}});
    if(!acquired.matchedCount)fail('Another message is processing. Retry this message shortly.',409);
    try{
      const again=await replay();if(again)return again;
      const snapshot=(await db.one('assistant_chats',{id,lock})).state;
      const before=await owned(account.id,snapshot.draftId);
      const people=await directory(db,account.id,before?.participants,before?.participants);
      if(!confirmation&&snapshot.draftId&&snapshot.version!==before?.version){
        Object.assign(snapshot,{version:before?.version??null,draftId:before?.id??null,needs:[],notes:[],clarify:null,review:null,receiptOptions:[]});
      }
      let call=confirmation?null:await interpret(input,snapshot,before?.data,people,account);
      if(input.kind==='text'&&['prepare_debt','edit_debt'].includes(call?.name)){
        const aliases=await db.many('participant_aliases',{owner:account.id});
        call={...call,args:await identifyParticipants(call.args,people,aliases)};
      }
      if(input.kind==='text'&&call?.name==='update_draft'){
        const aliases=await db.many('participant_aliases',{owner:account.id});
        call={...call,args:{...call.args,patch:await identifyParticipants(call.args.patch,people,aliases)}};
      }
      const result=await db.transaction(async()=>{
        if(authorizeChannel)await authorizeChannel();
        const s=structuredClone(snapshot);
        const row=await owned(account.id,s.draftId);
        if(!confirmation&&row?.version!==before?.version)fail('The draft changed while processing. Review the latest draft and retry.',409);
        const extra=confirmation?await confirm(input,s,row,people,account):await execute(call,s,row,[...people],account,input);
        const changed=await db.update('assistant_chats',{id,lock},{$set:{state:s},$unset:{lock:'',lease:''}});
        if(changed.matchedCount!==1)fail('This turn expired. Retry the message.',409);
        const durable={};
        for(const field of ['publishedId','reportedId','remaining','original'])if(extra[field])durable[field]=extra[field];
        if(extra.reportedId||extra.publishedId){
          durable.reply=s.last;
          await db.insert('assistant_messages',{id:confirmationKey,result:durable,expiresAt:new Date(clock().getTime()+7*86400000)});
        }
        await db.insert('assistant_messages',{id:messageKey,hash,result:durable,...call?.name==='balances'?{balanceArgs:call.args}:{},
          expiresAt:new Date(clock().getTime()+7*86400000)});
        return {reply:s.last,review:s.review,needs:s.needs,draft:asDraft(await owned(account.id,s.draftId)),...extra};
      });
      if(result.publishedId||result.reportedId)await deliver();
      return result;
    }finally{await db.update('assistant_chats',{id,lock},{$unset:{lock:'',lease:''}});}
  }
  return {state,turn:message=>dispatch(message),confirm:message=>dispatch(message,true)};
}
