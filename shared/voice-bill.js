import {resolveParticipant,CREATE_GUEST} from './guests.js';
import { id, money, normalizeBill } from './calculations.js';
import { separateServings } from './servings.js';

export const VOICE_SECONDS = 45;
export const SAMPLE_RATE = 16000;

const string = {type:'string', maxLength:200};
const quantity = {type:'number', exclusiveMinimum:0, maximum:10000};
const cents = {type:'integer', minimum:0, maximum:10000000000};
const rate = {type:'number', minimum:0, maximum:100};
const list = (items, maxItems) => ({type:'array', items, maxItems});
const object = properties => ({type:'object', properties, required:Object.keys(properties), additionalProperties:false});
const optional = schema => ({anyOf:[schema,{type:'null'}]});
const choice = (...values) => ({type:'string', enum:values});
const personShare = object({person:string, quantity});
const item = object({
  target:optional(string), name:optional(string), quantity:optional(quantity),
  priceCents:optional(cents), priceBasis:optional(choice('unit','line','unclear')),
  eligible:optional({type:'boolean'}), servings:optional(list(list(personShare,50),200)),
  question:optional(string), reviewField:optional(choice('name','quantity','price','assignment')),
});
export const voiceSchema = object({
  outputLanguage:choice('en'), expenseType:choice('itemized','ride','unclear'),
  fareCents:optional(cents), passengers:optional(list(string,50)),
  title:optional({...string,maxLength:120}), items:list(item,200),
  tax:optional(object({kind:choice('percent','fixed'), rate:optional(rate), amountCents:optional(cents)})),
  discount:optional(object({kind:choice('fixed','percent','eligible_cap','savings_cap','unclear','unsupported'),
    rate:optional(rate), amountCents:optional(cents), capCents:optional(cents)})),
  deliveryCents:optional(cents), serviceCents:optional(cents), tipCents:optional(cents), receiptTotalCents:optional(cents),
  nonDiners:list(string,50), payers:optional(list(object({person:string,amountCents:optional(cents)}),50)), questions:list(string,12),
});

export function conforms(value,schema) {
  if(schema.anyOf)return schema.anyOf.some(s=>conforms(value,s));
  if(schema.enum)return schema.enum.includes(value);
  switch(schema.type){
    case 'null':return value===null;
    case 'boolean':return typeof value==='boolean';
    case 'string':return typeof value==='string' && value.trim().length>0 && value.length<=schema.maxLength;
    case 'number':case 'integer':
      return Number.isFinite(value) && (schema.type!=='integer'||Number.isSafeInteger(value)) &&
        value<=(schema.maximum??Infinity) && value>=(schema.minimum??-Infinity) && value>(schema.exclusiveMinimum??-Infinity);
    case 'array':return Array.isArray(value)&&value.length<=schema.maxItems&&value.every(v=>conforms(v,schema.items));
    case 'object':return value!==null && typeof value==='object' && !Array.isArray(value) &&
      Object.keys(value).length===schema.required.length && schema.required.every(k=>Object.hasOwn(value,k)&&conforms(value[k],schema.properties[k]));
    default:return false;
  }
}
export function validateVoiceProposal(p) {
  if(!conforms(p,voiceSchema))throw Error('The recording produced an unreadable draft. Try again or enter the bill manually.');
  const generated=[p.title,...p.questions,...p.items.flatMap(i=>[i.name,i.question])].filter(Boolean);
  if(generated.some(s=>[...s].some(c=>/\p{Script=Arabic}/u.test(c)||(/\p{L}/u.test(c)&&! /\p{Script=Latin}/u.test(c)))))
    throw Error('The generated text needs Latin letters. Record again or enter the correction manually.');
  return p;
}

// Use this projection on both sides of the network boundary.
export function voiceContext(bill={}) {
  bill=bill??{};
  const fields=(obj,keys)=>Object.fromEntries(keys.filter(k=>['string','number','boolean'].includes(typeof obj?.[k]))
    .map(k=>[k,typeof obj[k]==='string'?obj[k].slice(0,200):obj[k]]));
  const rows=(value,max,fn)=>Array.isArray(value)?value.slice(0,max).map(fn):[];
  return {...fields(bill,['kind','fareCents','title','paidBy','deliveryCents','serviceCents','tipCents','receiptTotalCents']),
    participants:rows(bill.participants,50,id=>typeof id==='string'?id.slice(0,100):null),
    payments:rows(bill.payments,50,p=>fields(p,['personId','amountCents'])),
    tax:fields(bill.tax,['type','rate','amountCents','confirmed','basis']),
    discount:fields(bill.discount,['type','rate','amountCents','eligibleCapCents','maxDiscountCents']),
    items:rows(bill.items,200,i=>({...fields(i,['id','name','quantity','unitPriceCents','lineTotalCents','priceMissing','eligible']),
      allocations:rows(i?.allocations,50,a=>fields(a,['personId','quantity']))}))};
}

export function previewVoiceBill(bill, proposal, people, speaker, decisions={}, recordedBill=bill) {
  const p=validateVoiceProposal(proposal), next=structuredClone(bill), needs=[], controls=[], notes=[...p.questions];
  function choose(key,label,options) {
    const field={key,label,options};
    if(!controls.some(n=>n.key===key))controls.push(field);
    if(options.some(([value])=>value===decisions[key]))return decisions[key];
    if(!needs.some(n=>n.key===key))needs.push(field);
    return null;
  }
  const references=new Map();
  const person=(token,label,fieldKey,allowUnassigned=false)=>{
    const normalized=token.trim().toLowerCase();
    if(['@self','i','me','main','maine'].includes(normalized))return speaker;
    const resolution=resolveParticipant(token,people);
    // Reuse one explicit answer for repeated unknown spellings across roles.
    // Identical real names may refer to different people, so keep those separate.
    const reusable=resolution.options?.some(([v])=>v===CREATE_GUEST);
    const key=(reusable&&references.get(normalized))||fieldKey+'/person';
    if(reusable)references.set(normalized,key);
    const chosen=decisions[key];
    // Keep an explicit choice if the directory changes before Apply.
    if(resolution.id){
      if(chosen==='unassigned:' && allowUnassigned)return null;
      return people.find(p=>p.id===chosen)?.id || resolution.id;
    }
    if(chosen && people.some(v=>v.id===chosen)&&!resolution.options.some(([id])=>id===chosen)){
      const p=people.find(v=>v.id===chosen);resolution.options.push([p.id,p.name]);
    }
    const options=resolution.options;
    if(allowUnassigned)options.push(['unassigned:', 'Leave unassigned']);
    const selected=choose(key,label+' — who did you mean by “'+token+'”?',options);
    if(options.some(([v])=>v===CREATE_GUEST)){
      controls.find(f=>f.key===key).guestName=token.trim();
    }
    return selected==='unassigned:'||selected===CREATE_GUEST?null:selected;
  };
  const number=(key,label,kind)=>{
    const field={key,label,kind}, v=decisions[key], n=Number(v);
    controls.push(field);
    if(v!=null && String(v).trim()!=='' && (kind==='money'?Number.isSafeInteger(Math.round(n*100))&&n>=0&&n<=1e8:n>0&&n<=10000))
      return kind==='money'?Math.round(n*100):n;
    needs.push(field);return null;
  };
  if(p.passengers!==null){
    // A named group can be retained after the user chooses the standard editor.
    // Only explicit item assignments determine who ate each portion.
    const named=p.passengers.map((name,i)=>
      person(name,bill.kind==='ride'?'Passenger':'Bill participant','passenger/'+i)).filter(Boolean);
    next.participants=[...new Set(bill.kind==='ride'?named:[...next.participants,...named])];
  }
  if(bill.kind==='ride'){
    if(p.fareCents!==null)next.fareCents=p.fareCents;
    if(p.receiptTotalCents!==null)next.rideReceiptTotalCents=p.receiptTotalCents;
  }
  if(p.title!==null)next.title=p.title;
  for(const k of ['deliveryCents','serviceCents','tipCents','receiptTotalCents'])if(p[k]!==null)next[k]=p[k];
  if(p.tax){
    const {kind,rate,amountCents}=p.tax;
    if((kind==='percent'?rate:amountCents)===null){next.tax={...bill.tax,confirmed:false};notes.push('Enter the missing tax in the editor.');}
    else next.tax={...bill.tax,type:kind,rate:rate??0,amountCents:amountCents??0,confirmed:true};
  }
  if(p.discount){
    const d=p.discount;
    const ambiguousCap = d.kind === 'unclear' && d.rate !== null && d.capCents !== null;
    const kind = ambiguousCap
      ? choose('discountBasis', 'What does the Rs '+d.capCents/100+' cap apply to?', [
          ['eligible_cap','Spending eligible for the discount'],
          ['savings_cap','Maximum amount saved'],
          ['fixed','Use the discount amount from the receipt'],
        ])
      : d.kind;
    if (kind) {
      const supportsSavingsCap = bill.calculationVersion !== 2 && kind === 'savings_cap' && d.capCents !== null;
      const percent = d.rate !== null && (kind === 'percent' || supportsSavingsCap ||
        (kind === 'eligible_cap' && d.capCents !== null));
      const label = kind === 'savings_cap'
        ? 'This bill needs the actual discount amount from the receipt (Rs).'
        : 'Enter the actual discount from the receipt (Rs).';
      const amount = percent ? 0 : d.kind === 'fixed' && d.amountCents !== null
        ? d.amountCents : number('discount', label, 'money');
      if (amount !== null) {
        next.discount = {...bill.discount, type:percent?'percent':'fixed', rate:percent?d.rate:0,
          amountCents:amount, eligibleCapCents:percent && kind==='eligible_cap'?d.capCents:null,
          maxDiscountCents:percent && supportsSavingsCap?d.capCents:null};
      }
    }
  }
  const touched=new Set();
  for(const [index,edit] of (bill.kind==='ride'?[]:p.items).entries()){
    const key='item/'+index;
    const targetName=recordedBill.items.find(i=>i.id===edit.target)?.name;
    const label=edit.name||targetName||edit.target||'Item '+(index+1);
    if(edit.question)notes.push(label+' — '+edit.question);
    let row;
    if(edit.target!==null){
      const recordedRow=recordedBill.items.find(i=>i.id===edit.target);
      const name=(recordedRow?.name??edit.target).trim().toLowerCase();
      const matchesName=i=>i.name.trim().toLowerCase()===name;
      const before=recordedBill.items.filter(matchesName);
      const matches=bill.items.filter(matchesName);
      if(before.length===1 && matches.length===1 && before[0].id===matches[0].id)row=matches[0];
      else {
        const options=(matches.length?matches:bill.items).map(i=>[i.id,'Row '+(bill.items.indexOf(i)+1)+' · '+i.name]);
        const selected=choose(key,'Which row should change for '+label+'?',options);
        row=bill.items.find(i=>i.id===selected);
        if(!row)continue;
      }
      if(touched.has(row.id))throw Error('Two corrections target the same item. Record those edits separately.');
      touched.add(row.id);row=next.items.find(i=>i.id===row.id);
    }else{
      row={id:id(),name:edit.name??'',unitPriceCents:0,lineTotalCents:null,priceMissing:true,eligible:true,allocations:[]};
      next.items.push(row);
    }
    if(row.voiceField&&({price:edit.priceCents,name:edit.name,assignment:edit.servings,quantity:edit.quantity})[row.voiceField]!=null){
      row.voiceField=null;row.voiceQuestion=null;
    }
    if(edit.name!==null)row.name=edit.name;
    if(edit.question){row.voiceQuestion=edit.question;row.voiceField=edit.reviewField;}
    if(!row.name){
      const field={key:key+'/name',label:'Item '+(index+1)+' name',kind:'text'};
      controls.push(field);
      row.name=(decisions[field.key]||'').trim().slice(0,200);
      if(!row.name)needs.push(field);
    }
    row.quantity=edit.quantity??row.quantity??number(key+'/qty','Quantity for '+label,'quantity');
    if(!row.quantity)continue;
    if(edit.eligible!==null)row.eligible=edit.eligible;
    if(edit.priceCents!==null){
      let basis=row.quantity===1 && !['unit','line'].includes(edit.priceBasis)?'line':edit.priceBasis;
      if(!['unit','line'].includes(basis)){
        const amount=money(edit.priceCents);
        basis=choose(key+'/basis',label+' — was that '+amount+' each or '+amount+' total?',
          [['unit',amount+' each'],['line',amount+' total']]);
      }
      if(['unit','line'].includes(basis)){
        row.unitPriceCents=basis==='unit'?edit.priceCents:Math.round(edit.priceCents/row.quantity);
        row.lineTotalCents=basis==='line'?edit.priceCents:null;row.priceMissing=false;
      }
    }
    if(row.priceMissing)notes.push(label+' — enter the missing price in the editor.');
    if(edit.servings!==null){
      const separate=edit.servings.length>1;
      if(separate&&edit.servings.length!==row.quantity)throw Error(label+' has conflicting serving counts. Describe each serving again.');
      const rows=separate?separateServings([row],row.id):[row];
      for(const [i,r] of rows.entries()){
        const allocations=new Map();
        for(const [j,share] of (edit.servings[i]||[]).entries()){
          const who=person(share.person,label,key+'/serving/'+i+'/'+j,true);
          if(who)allocations.set(who,(allocations.get(who)||0)+share.quantity);
        }
        r.allocations=[...allocations].map(([personId,quantity])=>({personId,quantity}));
        if(r.allocations.reduce((n,a)=>n+a.quantity,0)>r.quantity+0.000001)throw Error(label+' has more portions assigned than ordered. Correct the quantities.');
        for(const who of allocations.keys())if(!next.participants.includes(who))next.participants.push(who);
      }
      if(separate)next.items.splice(next.items.indexOf(row),1,...rows);
    }
  }
  // Use fully assigned first recordings to identify diners. Corrections retain
  // people previously named as sharing the bill.
  if(p.passengers===null && !bill._localDraftId && !bill.items.length && next.items.length && next.items.every(i=>i.quantity>0 &&
    Math.abs(i.quantity-i.allocations.reduce((sum,a)=>sum+a.quantity,0))<0.000001)){
    next.participants=[...new Set(next.items.flatMap(i=>i.allocations.map(a=>a.personId)))];
  }
  for(const [i,token] of p.nonDiners.entries()){
    const who=person(token,'Non-dining payer','nonDiner/'+i);
    if(!who)continue;
    if(bill.kind!=='ride' && next.items.some(i=>i.allocations.some(a=>a.personId===who)))throw Error('A non-diner still has food assigned. Review their assignments first.');
    next.participants=next.participants.filter(id=>id!==who);
  }
  if(next.items.length>200 || next.participants.length>50)throw Error('This change exceeds the bill’s item or participant limit.');
  if(p.payers?.length){
    const payments=p.payers.map((pay,i)=>({personId:person(pay.person,'Payer','payer/'+i),amountCents:pay.amountCents??
      (p.payers.length>1?number('payer/'+i,'Amount paid by '+(people.find(p=>p.id===pay.person)?.name||pay.person)+' (Rs)','money'):null)}));
    if(payments.every(a=>a.personId)){
      if(new Set(payments.map(a=>a.personId)).size!==payments.length)throw Error('Each payer needs a separate profile.');
      next.paidBy=payments[0].personId;next.payments=payments.length===1&&payments[0].amountCents===null?null:payments;
    }
  }
  if(p.items.length && !bill.items.length && !bill._localDraftId && !bill.id && !bill.title && !bill.payments && bill.paidBy===speaker && !p.payers?.length){
    next.paidBy='';
    notes.push('Choose who paid in the split step.');
  }
  return {bill:normalizeBill(next),needs,controls,notes};
}

// A choice after an ambiguous clip reuses its amounts and people without another provider call.
export function proposalForEditor(proposal, kind, correcting=false) {
  if(kind==='ride'){
    const single=proposal.items.length===1?proposal.items[0]:null;
    const line=single && (single.priceBasis==='line'||single.quantity===1)?single.priceCents:null;
    const fare=proposal.fareCents??(correcting?null:line??proposal.receiptTotalCents);
    const questions=[...proposal.questions];
    if(proposal.items.length && fare===null){
      for(const item of proposal.items)questions.push((item.name||'Item')+' — '+(item.priceCents===null?'price unclear':'Rs '+item.priceCents/100));
      questions.push('Enter the total ride fare.');
    }
    return {...proposal,fareCents:fare,questions};
  }
  if(!proposal.items.length && proposal.fareCents!==null){
    return {...proposal,items:[{target:null,name:proposal.title||'Fare',quantity:1,
      priceCents:proposal.fareCents,priceBasis:'line',eligible:null,servings:null,question:null,reviewField:null}]};
  }
  return proposal;
}
