import {capacity,remaining,reservations,replace,store,matches,transact} from '../reservations.js';
import {collectionIssue} from '../../shared/allocations.js';
import {assignmentEvents,commitSelection,locked,ownItems,receipt} from '../claim-session.js';
import {randomBytes} from 'node:crypto';
import {calculate,money} from '../../shared/calculations.js';
import {payableAmount} from '../../shared/payments.js';
import {guestLabel,isGuestId} from '../../shared/guests.js';
import {hash} from './meta.js';

const minute=60_000;
const epsilon=0.000001;
const codePattern='[a-f0-9]{10}';
const unavailable='This bill code is unavailable for your account. Ask the creator to check the code and participant list.';
const units=n=>Number(n.toFixed(6));
const estimate=amount=>amount<0?'pending creator review':money(amount);
function lockedText(row,user){
  const info=receipt(row.data,user);
  return [info.title+' · Selection confirmed',...info.selected.map(i=>units(i.quantity)+' × '+i.name),
    'Estimated share '+estimate(info.share.total)+'. Only the creator can change your selection.'];
}
const normalize=text=>text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ');
const itemCode=item=>hash(item.id).slice(0,8).toUpperCase();
const itemTerms=item=>JSON.stringify([item.id,item.name,item.quantity,item.unitPriceCents,item.lineTotalCents,item.priceMissing]);
const label=item=>item.name.replace(/[\p{Cc}\p{Cf}]/gu,' ');
const price=item=>item.priceMissing?'price under review':money(Math.round((item.lineTotalCents??item.quantity*item.unitPriceCents)/item.quantity))+' per unit';
const eligible=(row,userId)=>row?.data.kind!=='ride'&&row?.data.participants.includes(userId);

function availability(row,holds,user){
  const left=i=>capacity(holds,user,i);
  const available=row.data.items.filter(item=>left(item)>epsilon);
  return [
    row.data.title+' · available to claim',
    ...available.map(item=>itemCode(item)+' · '+units(left(item))+' × '+label(item)+' · '+price(item)),
    available.length
      ? 'Reply with all your items together, e.g. “half [item name], [item code]”, or NOTHING, or send CLAIM '+row.claim_code+' followed by item codes or exact names. To specify quantity with a code, put the quantity first.'
      : holds.length?'Remaining portions are reserved. Send the code again shortly.':'All items have been assigned. The creator is reviewing the bill.'
  ];
}

function parseSelections(text,items){
  const find=value=>{
    const key=normalize(value);
    const exact=items.filter(item=>normalize(item.name)===key||itemCode(item).toLowerCase()===key);
    return exact.length||!key.endsWith('s')?exact:items.filter(item=>normalize(item.name)===key.slice(0,-1));
  };
  const exact=find(text);
  if(exact.length===1)return [{item:exact[0],quantity:1}];
  if(exact.length>1)return null;
  const counts=new Map();
  const words=['','one','two','three','four','five','six','seven','eight','nine','ten'];
  const parts=text.split(/\s*[,;\n]\s*/).flatMap(part=>find(part).length?[part]:part.split(/\s+and\s+/i));
  for(const part of parts){
    const portion=/^(half|third|quarter|\d+\/\d+)\s+(?:of\s+)?(.+)$/i.exec(part);
    if(portion){
      const [a,b]=portion[1].split('/').map(Number);
      const amount=({half:.5,third:1/3,quarter:.25})[portion[1].toLowerCase()]??a/b;
      const matches=find(portion[2]);
      if(matches.length!==1||!Number.isFinite(amount)||amount<=epsilon)return null;
      counts.set(matches[0],(counts.get(matches[0])||0)+amount);
      continue;
    }
    const match=/^(\d{1,5}(?:\.\d{1,6})?|one|two|three|four|five|six|seven|eight|nine|ten)\s+(.+)$/i.exec(part);
    const full=find(part);
    const matches=full.length?full:find(match?.[2]||part.replace(/^(?:a|an)\s+/i,''));
    if(matches.length!==1)return null;
    const item=matches[0],amount=match&&!full.length?(Number(match[1])||words.indexOf(match[1].toLowerCase())):1;
    if(amount<=0)return null;
    counts.set(item,(counts.get(item)||0)+amount);
  }
  return [...counts].map(([item,quantity])=>({item,quantity}));
}

function withClaims(row,selection,userId){
  return {...row.data,items:row.data.items.map(item=>{
    const claim=selection.find(p=>p.item.id===item.id);
    if(!claim)return item;
    const previous=item.allocations.find(a=>a.personId===userId)?.quantity||0;
    return {...item,allocations:[
      ...item.allocations.filter(a=>a.personId!==userId),
      {personId:userId,quantity:previous+Math.min(claim.quantity,remaining(item))}
    ]};
  })};
}

export async function billShareText(db,row,userId){
  const share=calculate(row.data).shares[userId];
  const debts=await db.many('debts',{bill_id:row.id,debtor_id:userId});
  const owed=debts.filter(d=>payableAmount(d)>0);
  const creditorIds=owed.map(d=>d.creditor_id);
  const creditors=new Map((await db.many('users',{id:{$in:creditorIds.filter(id=>!isGuestId(id))}})).map(u=>[u.id,u.name]));
  for(const guest of await db.many('guests',{id:{$in:creditorIds.filter(isGuestId)}}))creditors.set(guest.id,guestLabel(guest));
  const final=owed.length?['Still to pay '+money(owed.reduce((sum,d)=>sum+payableAmount(d),0))+' after repayments and Smart Offset.',
    ...owed.map(d=>'Pay '+(creditors.get(d.creditor_id)||'the bill payer')+' '+money(payableAmount(d)))]:['Nothing left to pay on this bill.'];
  const lines=[row.data.title+' · final bill','Your share '+money(share.total),
    'Items '+money(share.items)+' · Discount '+money(share.discount)+' · Tax '+money(share.tax)+' · Fees '+money(share.fees)];
  const items=row.data.items.flatMap(item=>{
    const allocation=item.allocations.find(a=>a.personId===userId&&a.quantity>0);
    return allocation?[units(allocation.quantity)+' × '+label(item)]:[];
  });
  // The relay accepts one message. Keep the amount and breakdown readable even for long lists of payers.
  const itemized=[...lines,...items,...final].join('\n');
  if(itemized.length<=3400)return itemized;
  const details=[...lines,...final].join('\n');
  return details.length<=3400?details+'\nOpen the bill to see your full item list.':[...lines,final[0],'Open the bill to see your items and individual payment amounts.'].join('\n');
}

export function createBillClaims(db,clock=()=>new Date(),baseUrl){
  const origin=baseUrl&&URL.canParse(baseUrl)?new URL(baseUrl):null;
  const pickerOrigin=origin&&(origin.protocol==='https:'||['localhost','127.0.0.1'].includes(origin.hostname))?origin.origin:null;

  async function pickerLink(row,link){
    if(!pickerOrigin)return null;
    const secret=randomBytes(32).toString('hex');
    // Separate namespace from the short codes confirmed in chat. Only the
    // digest is used to look up a picker, never a user or bill ID from a URL.
    await db.insert('wa_bill_claims',{
      id:'picker:'+hash(secret),billId:row.id,userId:link.userId,senderId:link.id,binding:link.binding,
      expiresAt:new Date(+clock()+10*minute)
    });
    return 'Choose your items · private link, valid for 10 minutes. Do not forward.\n'+pickerOrigin+'/#pick='+secret;
  }

  async function picker(body={},recipients,account,limit){
    const denied=()=>{throw Object.assign(Error(account?'This selection is closed or unavailable. Return to Bills.':'Link unavailable. Send the bill code on WhatsApp for a new link.'),{status:410});};
    const stale=()=>{throw Object.assign(Error('The bill changed. Refresh the list and check your selection.'),{status:409});};
    const run=async()=>{
      let userId,billId,bound;
      if(account){
        userId=account.userId;
        billId=account.billId;
      }else{
        const valid=typeof body?.token==='string'&&/^[a-f0-9]{64}$/.test(body.token);
        const ticket=valid?await db.one('wa_bill_claims',{id:'picker:'+hash(body.token)}):null;
        if(limit){await limit(ticket?.userId);limit=null;}
        if(!ticket||ticket.expiresAt<=clock()||!recipients.some(phone=>hash(phone)===ticket.senderId))denied();
        ({userId,billId}=ticket);
        bound={id:ticket.senderId,userId,binding:ticket.binding};
        if(!await db.one('wa_links',bound,{projection:{id:1}}))denied();
      }
      const filter={id:billId,status:'draft',claim_code:{$exists:true},'data.participants':userId};
      const state=await reservations(db,billId,clock);
      const mine=state.holds.find(h=>h.user===userId);
      if(body.action==='view'&&state.stamp===(body.stamp||'')&&Number.isSafeInteger(body.version)&&
        await db.one('bills',{...filter,version:body.version},{projection:{id:1}}))return {unchanged:true};
      const row=await db.one('bills',filter);
      if(!eligible(row,userId))denied();
      if(locked(row,userId))return receipt(row.data,userId);
      const {items,title}=row.data;
      const share=data=>calculate(data).shares[userId];
      const byId=new Map(items.map(i=>[i.id,i]));
      function view(hold,stamp){
        const selection=(hold?.items||[]).map(p=>({...p,item:byId.get(p.id)})).filter(p=>p.item);
        const data=withClaims(row,selection,userId);
        return {title,version:row.version,stamp,selected:ownItems(row.data,userId),share:share(data),
          reservation:hold?{id:hold.id,items:hold.items,ms:Math.max(0,hold.until-state.now),selected:ownItems(data,userId)}:null,
          items:items.filter(i=>remaining(i)>epsilon).map(item=>{
            const left=capacity(state.holds,userId,item);
            const available=left>epsilon?left:0;
            return {id:item.id,name:label(item),available,price:price(item),reserved:remaining(item)-available};
          })};
      }
      if(body.action==='view')return view(mine,state.stamp);
      if(!['reserve','preview','confirm','cancel'].includes(body.action))denied();
      if(body.action==='cancel'){
        if(mine&&body.holdId!==mine.id)stale();
        if(mine)await replace(db,row,state,userId,[]);
        return view(null,state.stamp);
      }
      if(body.version!==row.version)stale();
      const acceptCurrent=ownItems(row.data,userId).length?body.acceptAssigned===true:body.nothing===true;
      if(!Array.isArray(body.items)||(!body.items.length&&!acceptCurrent)||body.items.length>items.length)
        throw Object.assign(Error('Select available items.'),{status:400});
      const seen=new Set();
      const selection=body.items.map(input=>{
        const item=byId.get(input?.id),quantity=input?.quantity;
        if(!item||seen.has(item.id)||!Number.isFinite(quantity)||quantity<=epsilon)stale();
        if(quantity>capacity(state.holds,userId,item)+1e-9)
          throw Object.assign(Error('Someone just selected this portion. Your other reservations are safe.'),{status:409});
        seen.add(item.id);
        return {item,quantity};
      });
      if(body.action==='reserve'){
        if((mine?.id||null)!==(body.holdId||null)||!selection.length)stale();
        const hold=await replace(db,row,state,userId,selection.map(p=>({id:p.item.id,quantity:p.quantity})));
        return view(hold,state.stamp);
      }
      const data=withClaims(row,selection,userId);
      if(body.action==='preview')return {title,share:share(data),selected:ownItems(data,userId)};
      if(selection.length?!matches(mine,body.holdId,body.items):!!mine)stale();
      await replace(db,row,state,userId,[]);
      // Serialize with unlink, other claims and creator edits. A lost reply
      // can be replayed with the same ticket without increasing any quantity.
      if(bound&&!(await db.update('wa_links',bound,{$inc:{turns:1}})).matchedCount)denied();
      await commitSelection(db,row,data,userId,clock);
      return receipt(data,userId);
    };
    return ['reserve','confirm','cancel'].includes(body?.action)?transact(db,run):run();
  }

  async function activate(owner,id,version){
    return db.transaction(async()=>{
      const row=await db.one('bills',{id,creator_id:owner,status:'draft'});
      if(!row)throw Object.assign(Error('Draft unavailable.'),{status:404});
      if(row.claim_code)return;
      if(row.version!==version)throw Object.assign(Error('This draft changed. Refresh it before creating a code.'),{status:409});
      const totals=calculate(row.data);
      const issue=collectionIssue(row.data,totals);
      if(issue)throw Object.assign(Error(issue),{status:400});
      const friends=await db.one('users',{id:{$in:row.data.participants.filter(id=>id!==owner&&!isGuestId(id))},claimed:true});
      if(row.data.kind==='ride'||!row.data.items.some(item=>remaining(item)>epsilon)||!friends){
        throw Object.assign(Error('Choose at least one registered friend and leave at least one item unassigned.'),{status:400});
      }
      await store(db,id,[],+clock());
      await assignmentEvents(db,row,row.data,owner,clock,{starting:true});
      await db.update('bills',{id,status:'draft',version},{$set:{claim_code:randomBytes(5).toString('hex').toUpperCase()}});
    });
  }

  async function select(original,job,link,input){
    return transact(db,async()=>{
      const row=await db.one('bills',{id:original.id});
      const state=await reservations(db,original.id,clock);
      if(!eligible(row,link.userId)||row.status!=='draft')return [unavailable];
      if(/^cancel$/i.test(input)){
        if(!state.holds.some(h=>h.user===link.userId))return null;
        await replace(db,row,state,link.userId,[]);
        return ['Reservation released.',...availability(row,state.holds,link.userId)];
      }
      if(locked(row,link.userId))return lockedText(row,link.userId);
      const token=hash(job.id).slice(0,12).toUpperCase();
      const previous=await db.one('wa_bill_claims',{id:token,userId:link.userId,binding:link.binding});
      if(previous&&previous.expiresAt>clock())return previous.preview;
      const prior=ownItems(row.data,link.userId);
      const nothing=prior.length?/^done$/i.test(input):/^(nothing|i didn['’]t order anything)$/i.test(input);
      const selection=nothing?[]:parseSelections(input.replace(/^i had\s+/i,''),row.data.items);
      if(!selection)return ['I couldn’t match every item. Use the exact names or item codes from this list.',...availability(row,state.holds,link.userId)];
      if(selection.some(p=>p.quantity>capacity(state.holds,link.userId,p.item)+1e-9))return ['Someone just selected this portion. Your other reservations are safe.',...availability(row,state.holds,link.userId)];
      const hold=await replace(db,row,state,link.userId,selection.map(p=>({id:p.item.id,quantity:p.quantity})));
      if(!(await db.update('wa_links',{id:link.id,binding:link.binding,userId:link.userId},
        {$set:{claimBill:{code:row.claim_code,until:+clock()+10*minute}}})).matchedCount)
        throw Object.assign(Error(unavailable),{status:403});
      const preview=[
        'Claim on '+row.data.title,
        ...prior.map(i=>'Already assigned · '+units(i.quantity)+' × '+i.name),
        ...nothing&&!prior.length?['No items']:[],
        'Estimated share '+estimate(calculate(withClaims(row,selection,link.userId)).shares[link.userId].total),
        'Only the creator can change this after confirmation.',
        ...selection.map(({item,quantity})=>units(quantity)+' × '+label(item)+' · '+price(item)),
        'Send CONFIRM CLAIM '+token+' within 90 seconds. Send a revised list to restart the timer, or CANCEL to release. Your final share will be sent here when the creator finalizes.'
      ];
      // A reused inbound ID can only reproduce its original selection.
      await db.update('wa_bill_claims',{id:token},{$setOnInsert:{
        userId:link.userId,binding:link.binding,billId:row.id,holdId:hold.id,expiresAt:new Date(hold.until),
        version:row.version,items:selection.map(p=>({id:p.item.id,terms:itemTerms(p.item),quantity:p.quantity})),preview
      }},{upsert:true});
      return preview;
    });
  }

  async function confirm(token,job,link){
    return db.transaction(async()=>{
      const proposal=await db.one('wa_bill_claims',{id:token,userId:link.userId,binding:link.binding});
      const row=proposal&&await db.one('bills',{id:proposal.billId});
      if(!proposal||proposal.expiresAt<=clock()||!eligible(row,link.userId))return ['This claim expired or is unavailable. Send the bill code again.'];
      if(proposal.confirmedBy===job.id)return proposal.reply;
      if(row.status==='draft'&&locked(row,link.userId))return lockedText(row,link.userId);
      if(proposal.confirmedBy)return ['These items were already claimed. Send BILL '+row.claim_code+' to review your selection.'];
      if(row.status!=='draft')return [await billShareText(db,row,link.userId)];
      const state=await reservations(db,row.id,clock);
      const mine=state.holds.find(h=>h.user===link.userId);
      const selection=proposal.items.map(p=>({...p,item:row.data.items.find(item=>item.id===p.id)}));
      if((selection.length?!matches(mine,proposal.holdId,proposal.items):!!mine||proposal.version!==row.version)||selection.some(p=>!p.item||itemTerms(p.item)!==p.terms||p.quantity>remaining(p.item)+epsilon)){
        return ['The bill or available quantities changed. Choose again from the updated list.',...availability(row,state.holds,link.userId)];
      }
      const active=await db.update('wa_links',{id:job.senderId,userId:link.userId,binding:link.binding},{$inc:{turns:1}});
      if(!active.matchedCount)return [unavailable];
      const data=withClaims(row,selection,link.userId),result=calculate(data);
      const reply=[
        'Claimed on '+data.title,
        ...selection.map(({item,quantity})=>units(quantity)+' × '+label(item)),
        'Your estimated share so far is '+estimate(result.shares[link.userId].total)+'.',
        'The creator can adjust assignments before sending your final share. Send BILL '+row.claim_code+' to review your selection.'
      ];
      await replace(db,row,state,link.userId,[]);
      await commitSelection(db,row,data,link.userId,clock);
      await db.update('wa_bill_claims',{id:token},{$set:{confirmedBy:job.id,reply}});
      return reply;
    });
  }

  async function turn(job,link){
    const text=job.input.text?.trim()||'';
    const approval=/^confirm claim\s+([a-f0-9]{12})$/i.exec(text);
    if(approval)return confirm(approval[1].toUpperCase(),job,link);
    const list=new RegExp('^(?:bill\\s+)?('+codePattern+')$','i').exec(text);
    const claim=new RegExp('^claim\\s+('+codePattern+')\\s+([\\s\\S]+)$','i').exec(text);
    const context=link.claimBill?.until>+clock()&&link.claimBill.code;
    if(!list&&!claim&&!context)return null;
    const code=(list?.[1]||claim?.[1]||context).toUpperCase();
    const row=await db.one('bills',{claim_code:code});
    if(!eligible(row,link.userId))return list||claim?[unavailable]:null;
    if(list){
      if(row.status!=='draft')return [await billShareText(db,row,link.userId)];
      if(locked(row,link.userId))return lockedText(row,link.userId);
      await db.update('wa_links',{id:job.senderId,binding:link.binding},{$set:{claimBill:{code,until:+clock()+10*minute}}});
      const {holds,now}=await reservations(db,row.id,clock);
      const lines=availability(row,holds,link.userId);
      const mine=holds.find(h=>h.user===link.userId);
      if(mine)lines.push((mine.until-now<=15000?'Expiring soon · ':'')+'Reserved for '+Math.ceil((mine.until-now)/1000)+' seconds. Reply CANCEL to release.');
      if(ownItems(row.data,link.userId).length)lines.push('Reply DONE to keep only the items already assigned to you.');
      const url=await pickerLink(row,link);
      if(url)lines.splice(1,0,url);
      return lines;
    }
    if(claim)return select(row,job,link,claim[2]);
    if(row.status==='draft'){
      const choice=text.replace(/^i had\s+/i,'');
      if(/^(i had\s+|nothing$|cancel$|done$|i didn['’]t order anything$)/i.test(text)||parseSelections(choice,row.data.items))return select(row,job,link,text);
    }
    return null;
  }

  async function queueFinal(row,recipients){
    if(!row.claim_code)return;
    const createdAt=clock();
    const links=await db.many('wa_links',{userId:{$in:row.data.participants},id:{$in:recipients.map(hash)}});
    if(links.length)await db.insertMany('reminder_jobs',links.map(link=>({
      id:hash(JSON.stringify(['bill-share',row.id,link.userId])),kind:'bill-share',billId:row.id,
      user:link.userId,binding:link.binding,actor:row.creator_id,status:'queued',createdAt,expiresAt:new Date(+createdAt+24*60*minute)
    })));
  }

  return {activate,turn,queueFinal,picker};
}
