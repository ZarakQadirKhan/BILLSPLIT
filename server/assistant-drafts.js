import {guestLabel,isGuestId,guestCreditorMessage} from '../shared/guests.js';
import {newBill,newRideBill,normalizeBill,calculate,validateBill,UNASSIGNED,money} from '../shared/calculations.js';
import {previewVoiceBill,proposalForEditor} from '../shared/voice-bill.js';
import {printedDiner} from '../shared/receipt-schema.js';
import {canonical} from '../shared/publication.js';

export function personLabel(people,id){
  const person=people.find(p=>p.id===id);
  if(!person)return id;
  if(person.guest)return guestLabel(person);
  return people.some(p=>p.id!==id&&p.name.toLowerCase()===person.name.toLowerCase())?
    person.name+' (@'+(person.username||id)+')':person.name;
}

export function receiptPatch(receipt,bill,expenseType='itemized'){
  const c=receipt.charges, alternatives=receipt.paymentOptions?.length>1;
  const discount=c.discountCents!=null?{kind:'fixed',amountCents:c.discountCents,rate:null,capCents:null}:
    c.discountRate!=null?{kind:c.eligibleCapCents!=null?'eligible_cap':c.maxDiscountCents!=null?'savings_cap':'percent',
      rate:c.discountRate,capCents:c.eligibleCapCents??c.maxDiscountCents,amountCents:null}:null;
  return {taxBasis:c.taxBasis,patch:{outputLanguage:'en',expenseType,fareCents:expenseType==='ride'?receipt.receiptTotalCents:null,passengers:null,
    title:receipt.title||null,items:receipt.items.map(i=>({
      target:bill?.items.some(old=>old.name.toLowerCase()===i.name.toLowerCase())?i.name:null,name:i.name,
      quantity:i.quantity,priceCents:i.priceMissing?null:i.lineTotalCents??i.unitPriceCents,
      priceBasis:i.lineTotalCents!=null?'line':'unit',eligible:i.eligible,servings:printedDiner(i,receipt.title)?[[{person:printedDiner(i,receipt.title),quantity:i.quantity}]]:null,
      question:i.uncertain?'Please check this receipt row.':null,reviewField:i.uncertain?'price':null})),
    discount,tax:alternatives?null:c.taxCents!=null?{kind:'fixed',amountCents:c.taxCents,rate:null}:
      c.taxRate!=null?{kind:'percent',rate:c.taxRate,amountCents:null}:null,
    deliveryCents:c.deliveryCents,serviceCents:c.serviceCents,tipCents:c.tipCents,
    receiptTotalCents:alternatives?null:receipt.receiptTotalCents,nonDiners:[],payers:null,questions:[]}};
}

export function applyPatch(base,args,people,actor,answers={}){
  const patch=args.patch, needs=[];
  if(base&&patch.expenseType!=='unclear'&&(base.kind==='ride')!==(patch.expenseType==='ride'))
    throw Error('This is a different expense type. Choose New bill to start a separate draft.');
  function select(key,label,options){
    if(options.some(([value])=>value===answers[key]))return answers[key];
    needs.push({key,label,options});return null;
  }
  let kind=base?.kind || (base?'food':patch.expenseType);
  if(kind==='unclear')kind=select('expenseType','What kind of expense is this?',[['itemized','Split a bill'],['ride','inDrive ride']]);
  if(!kind)return {needs,bill:null};
  const original=base||{...(kind==='ride'?newRideBill(actor):newBill(actor)),paidBy:'',participants:[],title:kind==='ride'?'inDrive ride':'Shared bill'};
  const result=previewVoiceBill(original,proposalForEditor(patch,kind==='ride'?'ride':'itemized',!!base),people,actor,answers);
  const bill=result.bill;
  if(args.taxBasis)bill.tax.basis=args.taxBasis;
  else if(patch.tax?.kind==='percent'&&bill.discount.type!=='none'&&!(base?.tax?.confirmed&&base.tax.type==='percent')){
    const basis=select('taxBasis','Does the tax apply before or after the discount?',[['before','Before discount'],['after','After discount']]);
    if(basis)bill.tax.basis=basis;
  }
  // Keep earlier values until the user resolves a material disagreement.
  if(base){
    function resolve(key,label,oldValue,newValue,describe,restore){
      if(canonical(oldValue)===canonical(newValue))return;
      const oldLabel=describe(oldValue),newLabel=describe(newValue);
      const chosen=select('conflict/'+key,label+' changed from '+oldLabel+' to '+newLabel+'. Which should we use?',
        [['old','Keep '+oldLabel],['new','Use '+newLabel]]);
      if(chosen!=='new')restore();
    }
    for(const key of ['fareCents','receiptTotalCents','deliveryCents','serviceCents','tipCents']){
      if(patch[key]!=null && base[key]!=null && (base[key]!==0||key==='receiptTotalCents'))resolve(key,key.replace('Cents',''),base[key],bill[key],money,()=>{bill[key]=base[key];});
    }
    const who=id=>personLabel(people,id);
    if(base.kind==='ride'&&base.participants.length&&patch.passengers!==null){
      resolve('passengers','Passengers',base.participants,bill.participants,ids=>ids.map(who).join(', '),()=>{bill.participants=base.participants;});
    }
    if(base.paidBy&&patch.payers?.length&&bill.paidBy){
      const contributions=b=>b.payments??[{personId:b.paidBy,amountCents:null}];
      resolve('payers','Funding',contributions(base),contributions(bill),ps=>ps.map(p=>who(p.personId)+(p.amountCents!=null?' '+money(p.amountCents):'')).join(', '),
        ()=>{bill.paidBy=base.paidBy;bill.payments=base.payments;});
    }
    const describeRule=r=>r.type==='percent'?r.rate+'%'+(r.eligibleCapCents!=null?' on '+money(r.eligibleCapCents):'')+(r.maxDiscountCents!=null?' up to '+money(r.maxDiscountCents):'')+(r.basis?' '+r.basis+' discount':''):money(r.amountCents);
    for(const key of ['tax','discount'])if(patch[key]&&(key==='tax'?base.tax.confirmed:base.discount.type!=='none')){
      resolve(key,key,base[key],bill[key],describeRule,()=>{bill[key]=base[key];});
    }
    for(const old of base.items){
      const next=bill.items.find(i=>i.id===old.id);
      if(base.kind==='ride')continue;
      if(!next){
        const index=patch.items.findIndex(item=>item.servings?.length>1&&(item.target===old.id||item.target?.toLowerCase()===old.name.toLowerCase()&&base.items.filter(i=>i.name===old.name).length===1));
        if(index<0)continue;
        const portions=bill.items.filter(i=>!base.items.some(prior=>prior.id===i.id)&&i.name.startsWith((patch.items[index].name||old.name).slice(0,175)+' · serving '));
        if(!portions.length)continue;
        const oldTotal=old.lineTotalCents??Math.round(old.unitPriceCents*old.quantity);
        const total=portions.reduce((s,i)=>s+i.lineTotalCents,0);
        const previous=old.allocations.map(a=>who(a.personId)+' × '+a.quantity).join(', ');
        const proposed=portions.map(i=>i.allocations.map(a=>who(a.personId)+' × '+a.quantity).join(', ')).join(' / ');
        if(!old.priceMissing&&oldTotal!==total||old.allocations.length){
          const keep=select('conflict/'+old.id+'/servings',old.name+' was '+money(oldTotal)+(previous?' for '+previous:'')+'. Use separate servings at '+money(total)+' for '+proposed+'?',
            [['old','Keep earlier row'],['new','Use separate servings']]);
          if(keep!=='new')bill.items.splice(bill.items.indexOf(portions[0]),portions.length,structuredClone(old));
        }
        continue;
      }
      if(old.quantity&&next.quantity!==old.quantity && !patch.items.some(i=>i.servings?.length>1))
        resolve(old.id+'/qty',old.name+' quantity',old.quantity,next.quantity,String,()=>{next.quantity=old.quantity;});
      if(!old.priceMissing&&next.quantity===old.quantity){
        const total=i=>i.lineTotalCents??Math.round(i.unitPriceCents*i.quantity);
        resolve(old.id+'/price',old.name+' price',total(old),total(next),money,()=>{next.unitPriceCents=old.unitPriceCents;next.lineTotalCents=old.lineTotalCents;});
      }
      if(old.eligible!==next.eligible)resolve(old.id+'/eligibility',old.name+' discount eligibility',old.eligible,next.eligible,v=>v?'eligible':'excluded',()=>{next.eligible=old.eligible;});
      if(old.allocations.length)resolve(old.id+'/shares',old.name+' assignment',old.allocations,next.allocations,
        a=>a.map(x=>who(x.personId)+' × '+x.quantity).join(', ')||'unassigned',()=>{next.allocations=old.allocations;});
    }
  }
  return {bill:normalizeBill(bill),needs:[...result.needs,...needs],notes:result.notes};
}

export function billReview(row,people,needs=[],notes=[]){
  const b=row.data,r=calculate(b), who=id=>personLabel(people,id);
  const issues=[...needs.map(n=>n.label),...notes,...r.errors];
  if(r.taxMissing)issues.push('How much tax was charged? Say “Tax was Rs 0” if there was none.');
  if(!b.paidBy)issues.push('Who paid the original bill?');
  if(!b.items.length)issues.push('What items and prices should I add?');
  const withoutPrices=b.items.filter(i=>i.priceMissing);
  if(withoutPrices.length)issues.push('Tell me the price for '+withoutPrices.map(i=>i.name).join(', ')+'.');
  if(!b.participants.length&&b.kind==='ride')issues.push('Who rode in the car?');
  const unassigned=b.items.filter(i=>i.quantity-(i.allocations||[]).reduce((s,a)=>s+a.quantity,0)>0.000001);
  if(unassigned.length)issues.push('Who shared '+unassigned.map(i=>i.name).join(', ')+'?');
  if(r.paymentDifference)issues.push('Payer contributions differ from the bill by '+money(r.paymentDifference)+'.');
  if(r.receiptDifference)issues.push('Receipt total '+money(b.receiptTotalCents)+' differs from the calculated '+money(r.total)+'.');
  if(!issues.length){
    try{validateBill(b);}catch(e){issues.push(e.message);}
    if(!r.complete)issues.push('Check the quantities, prices and payer contributions in the editor.');
    if(r.transfers.some(t=>isGuestId(t.creditorId)))issues.push(guestCreditorMessage);
    else if(r.transfers.some(t=>!people.find(p=>p.id===t.creditorId)?.claimed))issues.push('Everyone receiving repayments must join first.');
  }
  const summary={billId:row.id,version:row.version,title:b.title,date:b.date,
    items:b.items.map(i=>({name:i.name,quantity:i.quantity,total:i.lineTotalCents??Math.round(i.quantity*i.unitPriceCents),
      assignments:i.allocations.map(a=>who(a.personId)+' × '+a.quantity),eligible:i.eligible!==false})),
    subtotal:r.subtotal,discount:r.discount,discountRule:b.discount,tax:r.tax,taxRule:b.tax,
    fees:{delivery:b.deliveryCents,service:b.serviceCents,tip:b.tipCents,adjustment:b.adjustmentCents},total:r.total,
    payments:r.payments.map(p=>({person:who(p.personId),amount:p.amountCents})),
    shares:Object.entries(r.shares).filter(([id])=>id!==UNASSIGNED).map(([id,s])=>({person:who(id),amount:s.total})),
    transfers:r.transfers.map(t=>({from:who(t.debtorId),to:who(t.creditorId),amount:t.amount}))};
  return {summary,issues:[...new Set(issues)]};
}
