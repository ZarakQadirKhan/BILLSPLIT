import {confirmedAmount,payableAmount,pendingAmount,paymentStatus} from '../shared/payments.js';

// Mirror the server's allocation order without writing speculative data to offline storage.
export function previewReport(user,debt,body){
  const rows=debt.debts||[debt],allocations=[];
  let left=body.amountCents;
  for(const id of body.debtIds){
    const row=rows.find(d=>d.id===id);
    if(!row)throw Error('Reopen this payment to check the latest balance.');
    const amount=Math.min(left,payableAmount(row));
    if(amount)allocations.push({debtId:id,billId:row.bill_id,amount});
    left-=amount;
  }
  if(left||!allocations.length)throw Error('Check the payment amount.');
  return {id:user.id+':'+body.requestId,debtor_id:user.id,creditor_id:debt.creditor_id,
    amount:body.amountCents,status:'pending',sending:true,allocations};
}

export function applyReport(state,p){
  if(!state||state.user.id!==p.debtor_id||state.repayments?.some(r=>r.id===p.id))return state;
  const debts=state.debts.map(d=>{
    const a=p.allocations.find(x=>x.debtId===d.id);
    if(!a||a.amount>payableAmount(d))return d;
    const paid=confirmedAmount(d)+(p.status==='confirmed'?a.amount:0);
    const pending=pendingAmount(d)+(p.status==='pending'?a.amount:0);
    return {...d,paid_amount:paid,pending_amount:pending,status:paymentStatus(d.amount,paid,pending)};
  });
  return {...state,debts,repayments:[p,...state.repayments||[]]};
}
