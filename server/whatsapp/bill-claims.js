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
const normalize=text=>text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ');
const remaining=item=>Math.max(0,item.quantity-item.allocations.reduce((sum,a)=>sum+a.quantity,0));
const itemCode=item=>hash(item.id).slice(0,8).toUpperCase();
const itemTerms=item=>JSON.stringify([item.id,item.name,item.quantity,item.unitPriceCents,item.lineTotalCents,item.priceMissing]);
const label=item=>item.name.replace(/[\p{Cc}\p{Cf}]/gu,' ');
const price=item=>item.priceMissing?'price under review':money(Math.round((item.lineTotalCents??item.quantity*item.unitPriceCents)/item.quantity))+' per unit';
const eligible=(row,userId)=>row?.data.kind!=='ride'&&row?.data.participants.includes(userId);

function availability(row){
  const available=row.data.items.filter(item=>remaining(item)>epsilon);
  return [
    row.data.title+' · available to claim',
    ...available.map(item=>itemCode(item)+' · '+units(remaining(item))+' × '+label(item)+' · '+price(item)),
    available.length
      ? 'Reply with what you had, such as “2 burgers, fries”, or send CLAIM '+row.claim_code+' followed by item codes or exact names. To specify quantity with a code, put the quantity first.'
      : 'All items have been assigned. The creator is reviewing the bill.'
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

export function createBillClaims(db,clock=()=>new Date()){
  async function activate(owner,id,version){
    return db.transaction(async()=>{
      const row=await db.one('bills',{id,creator_id:owner,status:'draft'});
      if(!row)throw Object.assign(Error('Draft unavailable.'),{status:404});
      if(row.claim_code)return;
      if(row.version!==version)throw Object.assign(Error('This draft changed. Refresh it before creating a code.'),{status:409});
      const friends=await db.one('users',{id:{$in:row.data.participants.filter(id=>id!==owner&&!isGuestId(id))},claimed:true});
      if(row.data.kind==='ride'||!row.data.items.some(item=>remaining(item)>epsilon)||!friends){
        throw Object.assign(Error('Choose at least one registered friend and leave at least one item unassigned.'),{status:400});
      }
      await db.update('bills',{id,status:'draft',version},{$set:{claim_code:randomBytes(5).toString('hex').toUpperCase()}});
    });
  }

  async function select(row,job,link,input){
    if(!eligible(row,link.userId)||row.status!=='draft')return [unavailable];
    const token=hash(job.id).slice(0,12).toUpperCase();
    const previous=await db.one('wa_bill_claims',{id:token,userId:link.userId,binding:link.binding});
    if(previous&&previous.expiresAt>clock())return previous.preview;
    const selection=parseSelections(input.replace(/^i had\s+/i,''),row.data.items);
    if(!selection)return ['I couldn’t match every item. Use the exact names or item codes from this list.',...availability(row)];
    if(selection.some(p=>p.quantity>remaining(p.item)+epsilon))return ['Some requested quantities are no longer available.',...availability(row)];
    const preview=[
      'Claim on '+row.data.title,
      ...selection.map(({item,quantity})=>units(quantity)+' × '+label(item)+' · '+price(item)),
      'Send CONFIRM CLAIM '+token+' within 10 minutes to claim these items. Your final share will be sent here when the creator finalizes.'
    ];
    // A reused inbound ID can only reproduce its original selection.
    await db.update('wa_bill_claims',{id:token},{$setOnInsert:{
      userId:link.userId,binding:link.binding,billId:row.id,expiresAt:new Date(+clock()+10*minute),
      items:selection.map(p=>({id:p.item.id,terms:itemTerms(p.item),quantity:p.quantity})),preview
    }},{upsert:true});
    return preview;
  }

  async function confirm(token,job,link){
    return db.transaction(async()=>{
      const proposal=await db.one('wa_bill_claims',{id:token,userId:link.userId,binding:link.binding});
      const row=proposal&&await db.one('bills',{id:proposal.billId});
      if(!proposal||proposal.expiresAt<=clock()||!eligible(row,link.userId))return ['This claim expired or is unavailable. Send the bill code again.'];
      if(proposal.confirmedBy===job.id)return proposal.reply;
      if(proposal.confirmedBy)return ['These items were already claimed. Send BILL '+row.claim_code+' to see what’s left.'];
      if(row.status!=='draft')return [await billShareText(db,row,link.userId)];
      const selection=proposal.items.map(p=>({...p,item:row.data.items.find(item=>item.id===p.id)}));
      if(selection.some(p=>!p.item||itemTerms(p.item)!==p.terms||p.quantity>remaining(p.item)+epsilon)){
        return ['The bill or available quantities changed. Choose again from the updated list.',...availability(row)];
      }
      const active=await db.update('wa_links',{id:job.senderId,userId:link.userId,binding:link.binding},{$inc:{turns:1}});
      if(!active.matchedCount)return [unavailable];
      const data=withClaims(row,selection,link.userId),result=calculate(data);
      const reply=[
        'Claimed on '+data.title,
        ...selection.map(({item,quantity})=>units(quantity)+' × '+label(item)),
        'Your estimated share so far is '+money(result.shares[link.userId].total)+'.',
        'The creator can adjust assignments before sending your final share. Send BILL '+row.claim_code+' to see what’s left.'
      ];
      await db.update('bills',{id:row.id,status:'draft',version:row.version},{$set:{data},$inc:{version:1}});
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
      await db.update('wa_links',{id:job.senderId,binding:link.binding},{$set:{claimBill:{code,until:+clock()+10*minute}}});
      return availability(row);
    }
    if(claim)return select(row,job,link,claim[2]);
    if(row.status==='draft'){
      const choice=text.replace(/^i had\s+/i,'');
      if(/^i had\s+/i.test(text)||parseSelections(choice,row.data.items))return select(row,job,link,text);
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

  return {activate,turn,queueFinal};
}
