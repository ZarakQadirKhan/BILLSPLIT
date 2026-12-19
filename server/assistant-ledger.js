import {guestLabel,isGuestId} from '../shared/guests.js';
import {pendingAmount,payableAmount} from '../shared/payments.js';
import {money} from '../shared/calculations.js';

const lower=s=>s.trim().toLowerCase();
function select(rows,query,id,labels){
  if(!query)return rows;
  const q=lower(query);
  const exact=rows.filter(r=>r[id]===query||labels.some(k=>r[k]&&lower(r[k])===q));
  const matches=exact.length?exact:rows.filter(r=>labels.some(k=>r[k]&&lower(r[k]).includes(q)));
  if(new Set(matches.map(r=>r[id])).size>1)throw Object.assign(Error('More than one match. Choose by '+(id==='personId'?'username':'bill ID')+': '+[...new Set(matches.map(r=>id==='personId'?(r.username?'@'+r.username:r.person):r.title+' ('+r.billId+')'))].join(', ')),{ambiguous:true});
  return matches;
}
export async function ledgerRows(db,userId){
  const debts=await db.many('debts',{$or:[{debtor_id:userId},{creditor_id:userId}]},{sort:{assigned_at:1,id:1}});
  const people=await db.many('users',{id:{$in:debts.map(d=>d.debtor_id===userId?d.creditor_id:d.debtor_id)}},{projection:{id:1,name:1,username:1,_id:0}});
  const guestIds=debts.flatMap(d=>[d.debtor_id,d.creditor_id]).filter(isGuestId);
  for(const g of await db.many('guests',{id:{$in:guestIds}}))people.push({...g,name:guestLabel(g),rawName:g.name});
  const bills=await db.many('bills',{id:{$in:debts.map(d=>d.bill_id)}},{projection:{id:1,'data.title':1,_id:0}});
  return debts.map(d=>{
    const outgoing=d.debtor_id===userId,personId=outgoing?d.creditor_id:d.debtor_id,p=people.find(p=>p.id===personId);
    return {debtId:d.id,billId:d.bill_id,title:bills.find(b=>b.id===d.bill_id)?.data.title||'Bill',personId,person:p?.name||'Member',username:p?.username,rawName:p?.rawName,
      direction:outgoing?'owe':'owed',payable:payableAmount(d),pending:pendingAmount(d)};
  });
}
export async function balances(db,userId,args){
  let rows=await ledgerRows(db,userId);
  rows=select(rows,args.friend?.replace(/^@/,''),'personId',['person','username','rawName']);
  rows=select(rows,args.bill,'billId',['title']);
  rows=rows.filter(r=>(r.payable||r.pending)&&
    (args.view==='Pending'?r.pending:args.view==='I owe'?r.direction==='owe':args.view==='Owed to me'?r.direction==='owed':true));
  const totals={owe:0,owed:0,pendingOut:0,pendingIn:0},byPerson=new Map();
  for(const r of rows){
    totals[r.direction]+=r.payable;totals[r.direction==='owe'?'pendingOut':'pendingIn']+=r.pending;
    const key=r.direction+':'+r.personId, group=byPerson.get(key)||{personId:r.personId,person:r.person,direction:r.direction,payable:0,pending:0};
    group.payable+=r.payable;group.pending+=r.pending;byPerson.set(key,group);
  }
  const reports=[];
  if(args.view==='Pending'){
    const visible=new Map(rows.map(r=>[r.debtId,r])),covered=new Map();
    const pending=await db.many('repayments',{status:'pending',$or:[{debtor_id:userId},{creditor_id:userId}]},{sort:{created_at:-1}});
    for(const report of pending){
      const allocations=[];
      for(const a of report.allocations){
        const debt=visible.get(a.debtId);if(!debt)continue;
        allocations.push({title:debt.title,amount:a.amount});
        covered.set(a.debtId,(covered.get(a.debtId)||0)+a.amount);
      }
      if(allocations.length){
        const debt=visible.get(report.allocations.find(a=>visible.has(a.debtId)).debtId);
        reports.push({id:report.id,person:debt.person,direction:debt.direction,date:report.created_at,allocations});
      }
    }
    // Old marked-paid records predate repayment documents.
    for(const debt of rows){
      const legacy=debt.pending-(covered.get(debt.debtId)||0);
      if(legacy>0)reports.push({id:debt.debtId,person:debt.person,direction:debt.direction,allocations:[{title:debt.title,amount:legacy}]});
    }
  }
  return {view:args.view,totals,groups:[...byPerson.values()],rows,reports};
}
export async function preparePayment(db,userId,intent){
  const incoming=intent.direction==='received',person=incoming?intent.payer:intent.recipient;
  if(!person)return {reply:incoming?'Who paid you?':'Who did you send the money to?'};
  const rows=(await ledgerRows(db,userId)).filter(r=>incoming?r.direction==='owed':r.direction==='owe'&&r.payable);
  const matching=select(rows,person.replace(/^@/,''),'personId',['person','username','rawName']);
  const selected=matching.filter(r=>r.payable);
  if(!selected.length)return {reply:incoming
    ? matching.some(r=>r.pending)?'A payment from this person is already awaiting confirmation. Open Payments in Paisay Dou to review it.':'There is no outstanding balance owed to you by that person.'
    :'There is no payable balance to that person.'};
  const chosen=[];
  if(!intent.bills.length&&selected.length>1)return {reply:(incoming?'Which bill did '+selected[0].person+' pay you for? Reply FOR followed by the bill name or ID. ':'Which bill did you repay? ')+selected.map(r=>r.title+' ('+r.billId+')').join(', ')+'. You can also choose all bills.'};
  if(intent.bills.length&&!intent.bills.includes('*')){
    for(const query of intent.bills){
      const match=select(selected,query,'billId',['title'])[0];
      if(!match)return {reply:incoming?'That bill has no outstanding amount you can record from '+selected[0].person+'. Check the bill in Payments or choose another bill.':'That bill has no payable amount to '+selected[0].person+'. Choose another bill.'};
      if(!chosen.includes(match))chosen.push(match);
    }
  }else chosen.push(...selected);
  const max=chosen.reduce((s,r)=>s+r.payable,0);
  const amount=intent.amountCents??(incoming&&chosen.length===1?max:null);
  if(amount==null||amount>max)return {reply:(incoming?'How much did you receive from ':'How much did you send to ')+chosen[0].person+'? Up to '+money(max)+' is payable.'};
  let left=amount;
  const allocations=chosen.map(r=>{const amount=Math.min(left,r.payable);left-=amount;
    return {debtId:r.debtId,billId:r.billId,title:r.title,available:r.payable,amount};});
  const other=incoming?{payer:chosen[0].person,payerId:chosen[0].personId}:{recipient:chosen[0].person,recipientId:chosen[0].personId};
  return {summary:{...other,amount,allocations}};
}
