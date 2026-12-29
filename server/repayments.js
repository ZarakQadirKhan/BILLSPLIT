import {reviewWindow,paymentReview} from './payment-review.js';
import {money} from '../shared/calculations.js';
import { confirmedAmount, pendingAmount, payableAmount, paymentStatus, assertDebtAmounts } from '../shared/payments.js';

import {isGuestId} from '../shared/guests.js';
import { lockLedgerUsers } from './ledger-locks.js';

const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const clean=(value,max)=>typeof value==='string'?value.trim().slice(0,max):'';
export function createRepaymentService(db,mail,event,{clock=()=>new Date(),offset=async()=>{}}={}) {
  const now=()=>clock().toISOString();
  async function report(user,body,received=false) {
    const {debtIds,amountCents,requestId}=body;
    if(!Array.isArray(debtIds)||!debtIds.length||debtIds.length>100||debtIds.some(x=>typeof x!=='string')||new Set(debtIds).size!==debtIds.length) fail('Choose up to 100 unique payments.');
    if(!Number.isSafeInteger(amountCents)||amountCents<=0||amountCents>10000000000) fail('Enter a valid payment amount greater than zero.');
    if(typeof requestId!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(requestId)) fail('Refresh the payment form and try again.');
    const id=`${user.id}:${requestId}`,reference=clean(body.reference,200),requestedNote=clean(body.note,500);
    return db.transaction(async()=>{
      const existing=await db.one('repayments',{id});
      if(existing) {
        const checksNote=received||existing.recorded_by_debtor;
        if(existing.amount!==amountCents||JSON.stringify(existing.requestedDebtIds)!==JSON.stringify(debtIds)||existing.reference!==reference||
          (checksNote&&(existing.note||'')!==requestedNote)||!!(existing.recorded_by_creditor||existing.recorded_by_guest_owner)!==received)
          fail('This payment request was already used. Reopen the form.',409);
        return existing;
      }
      const requested=await db.many('debts',{id:{$in:debtIds}});
      const allowed=d=>d[received?'creditor_id':'debtor_id']===user.id ||
        (received && isGuestId(d.debtor_id) && d.guest_owner_id===user.id);
      if(requested.some(d=>!allowed(d)))fail('You cannot change these payments.',403);
      await lockLedgerUsers(db,requested.flatMap(d=>[d.debtor_id,d.creditor_id]));
      const debts=[];
      for(const id of debtIds) {
        const d=await db.one('debts',{id});
        if(!d||!allowed(d)) fail(received?'You can only mark payments owed to you as received.':'You can only report your own repayments.',403);
        if(body.revisions && body.revisions[id] !== (d.revision||0))fail("This bill changed. Refresh and review the new balance.",409);
        if(debts.length&&(d.debtor_id!==debts[0].debtor_id||d.creditor_id!==debts[0].creditor_id)) fail('A combined payment must be between the same two people.');
        assertDebtAmounts(d);
        debts.push(d);
      }
      if(amountCents>debts.reduce((s,d)=>s+payableAmount(d),0)) fail('This amount exceeds what is still payable. Refresh your balances.',409);
      const {debtor_id,creditor_id}=debts[0];
      const guestCreditor=isGuestId(creditor_id), immediate=received||guestCreditor, at=now();
      const note=immediate?requestedNote:'';
      let left=amountCents; const allocations=[];
      for(const d of debts) {
        const amount=Math.min(left,payableAmount(d)); if(!amount) continue;
        const paid=confirmedAmount(d)+(immediate?amount:0),pending=pendingAmount(d)+(immediate?0:amount);
        allocations.push({debtId:d.id,billId:d.bill_id,amount,...(d.status==='disputed'?{wasDisputed:true}:{})}); left-=amount;
        assertDebtAmounts({...d,paid_amount:paid,pending_amount:pending});
        const changed=await db.update('debts',{id:d.id},{$set:{paid_amount:paid,pending_amount:pending,status:paymentStatus(d.amount,paid,pending),reference,...note?{note}:{},marked_paid_at:at,updated_at:at,...(immediate?{confirmed_at:at}:{})}});
        if(changed.matchedCount!==1)fail('Payment records changed.',409);
      }
      const recording=received?creditor_id===user.id?{recorded_by_creditor:true}:{recorded_by_guest_owner:true}:{recorded_by_debtor:true};
      const manual=debts.some(d=>d.status==='disputed'||d.last_rejected_at);
      const payment={...(immediate?{}:manual?{manual_review:true}:reviewWindow(Date.parse(at))),id,debtor_id,creditor_id,amount:amountCents,allocations,requestedDebtIds:debtIds,reference,note,
        status:immediate?'confirmed':'pending',created_at:at,...(immediate?{...recording,recorded_by:user.id,reviewed_at:at}:{})};
      await db.insert('repayments',payment);
      if(received) {
        if(!isGuestId(debtor_id)&&!guestCreditor){
          await offset(payment.debtor_id,payment.creditor_id,'payment_received');
          await event(payment.debtor_id,allocations[0].billId,`${user.name} confirmed receiving your payment. Balances updated.`);
        }
      } else if(!guestCreditor) {
        await event(payment.creditor_id,allocations[0].billId,`${user.name} reported a payment of ${money(amountCents)}. Please confirm the amount received.${manual?'':' It will automatically confirm after seven days unless you reject it.'}`);
      }
      return payment;
    });
  }
  // Keep the original request ID as a tombstone so a delayed retry cannot reapply it.
  async function undo(user,id) {
    return db.transaction(async()=>{
      const p=await db.one('repayments',{id});
      if(!p||p.debtor_id!==user.id||!p.id.startsWith(user.id+':'))fail('Only the payer can undo their own report.',403);
      if(p.status==='withdrawn')return p;
      const guest=isGuestId(p.creditor_id);
      const age=clock().getTime()-Date.parse(p.created_at);
      if(!Number.isFinite(age)||age<0||age>30000)fail('Undo expired. Check the payment status.',409);
      if(guest ? p.status!=='confirmed'||!p.recorded_by_debtor : p.status!=='pending')
        fail('This payment has already been reviewed.',409);
      await lockLedgerUsers(db,[p.debtor_id,p.creditor_id]);
      const at=now();
      for(const a of p.allocations){
        const d=await db.one('debts',{id:a.debtId,bill_id:a.billId,debtor_id:p.debtor_id,creditor_id:p.creditor_id});
        if(!d)fail('Payment records changed. Refresh your balances.',409);
        const paid=confirmedAmount(d)-(guest?a.amount:0),pending=pendingAmount(d)-(guest?0:a.amount);
        const fields={paid_amount:paid,pending_amount:pending,updated_at:at,
          status:a.wasDisputed&&!pending?'disputed':paymentStatus(d.amount,paid,pending)};
        assertDebtAmounts({...d,...fields});
        const unset={};
        if(!pending&&paid===(d.offset_amount||0)){
          unset.marked_paid_at='';unset.reference='';
          if(guest&&!paid)unset.confirmed_at='';
        }
        const changed=await db.update('debts',{id:d.id},{$set:fields,...(Object.keys(unset).length?{$unset:unset}:{})});
        if(!changed.matchedCount)fail('Payment records changed.',409);
      }
      const fields={status:'withdrawn',withdrawn_at:at};
      const change=await db.update('repayments',{id,status:p.status},{$set:fields,$unset:{review_next:''}});
      if(!change.matchedCount)fail('Payment records changed.',409);
      if(!guest){
        await offset(p.debtor_id,p.creditor_id,'payment_rejected');
        await event(p.creditor_id,p.allocations[0].billId,user.name+' withdrew a payment report of '+money(p.amount)+'. No confirmation needed.');
      }
      return {...p,...fields};
    });
  }
  async function decide(user,id,action,note,automatic=false) {
    return db.transaction(async()=>{
      const p=await db.one('repayments',{id});
      if(!p||p.creditor_id!==user.id) fail('Only the recipient can confirm this payment.',403);
      if(action==='reopen')return reopen(p,note);
      if(!['confirm','reject'].includes(action)) fail('Choose confirm or not received.');
      if(p.status!=='pending') fail('This payment has already been reviewed.',409);
      await lockLedgerUsers(db,[p.debtor_id,p.creditor_id]);
      const explanation=clean(note,500);
      if(action==='reject'&&!explanation) fail('Add a short explanation.');
      for(const a of p.allocations) {
        const d=await db.one('debts',{id:a.debtId});
        if(!d||d.creditor_id!==p.creditor_id||d.debtor_id!==p.debtor_id||pendingAmount(d)<a.amount) fail('Payment records changed. Refresh and try again.',409);
        assertDebtAmounts(d);
        const paid=confirmedAmount(d)+(action==='confirm'?a.amount:0),pending=pendingAmount(d)-a.amount;
        if(paid>d.amount) fail('Payment exceeds the original share.',409);
        assertDebtAmounts({...d,paid_amount:paid,pending_amount:pending});
        const changed=await db.update('debts',{id:d.id},{$set:{paid_amount:paid,pending_amount:pending,status:paymentStatus(d.amount,paid,pending),note:explanation||d.note,updated_at:now(),...(action==='confirm'?{confirmed_at:now()}:{last_rejected_at:now(),last_rejection_note:explanation})}});
        if(changed.matchedCount!==1)fail('Payment records changed.',409);
      }
      const mode=automatic?'automatic':'manual';
      const updated={...p,review_mode:mode,status:action==='confirm'?'confirmed':'rejected',note:explanation,reviewed_at:now()};
      const reviewed=await db.update('repayments',{id,status:'pending'},{$set:{status:updated.status,note:explanation,reviewed_at:updated.reviewed_at,review_mode:mode},$unset:{review_next:""}});
      if(reviewed.matchedCount!==1)fail('Payment records changed.',409);
      await offset(p.debtor_id,p.creditor_id,action==='confirm'?'payment_confirmed':'payment_rejected');
      if(automatic){
        await event(p.debtor_id,p.allocations[0].billId,'Your reported payment of '+money(p.amount)+' was automatically confirmed after the review period.');
        await event(p.creditor_id,p.allocations[0].billId,'A payment of '+money(p.amount)+' was automatically confirmed. If it did not arrive, open Payments → Settled and choose Not received.');
      }else await event(p.debtor_id,p.allocations[0].billId,`${user.name} ${action==='confirm'?'confirmed your payment':'could not confirm your payment'}.`);
      if(action==='reject')await mail.queueRejectedRepayment(updated);
      return updated;
    });
  }
  async function reopen(p,note){
    const reason=clean(note,500);
    if(p.status!=='confirmed'||p.review_mode!=='automatic')fail('Only automatically confirmed payments can be reopened.',409);
    if(!reason)fail('Explain why you did not receive this payment.');
    await lockLedgerUsers(db,[p.debtor_id,p.creditor_id]);
    const at=now();
    for(const a of p.allocations){
      const d=await db.one('debts',{id:a.debtId,bill_id:a.billId,creditor_id:p.creditor_id,debtor_id:p.debtor_id});
      if(!d||confirmedAmount(d)-(d.offset_amount||0)<a.amount)fail('Payment records changed. Check the bill before reopening.',409);
      const paid=confirmedAmount(d)-a.amount;
      const fields={paid_amount:paid,status:paymentStatus(d.amount,paid,pendingAmount(d)),last_rejected_at:at,last_rejection_note:reason,updated_at:at};
      assertDebtAmounts({...d,...fields});
      await db.update('debts',{id:d.id},{$set:fields,$unset:{confirmed_at:''}});
    }
    const fields={status:'rejected',reopened_at:at,note:reason};
    await db.update('repayments',{id:p.id},{$set:fields});
    await event(p.debtor_id,p.allocations[0].billId,'Your recipient disputed the automatic confirmation of '+money(p.amount)+'. Check Payments before paying again.');
    await event(p.creditor_id,p.allocations[0].billId,'Automatic confirmation reversed. The reported amount is outstanding again.');
    return {...p,...fields};
  }
  const runReviews=paymentReview(db,(id,bill,message)=>event(id,bill,message,{category:'reminders'}),(user,id)=>decide(user,id,'confirm','',true),clock);
  // Old pending records have no repayment document. New multi-bill claims must be
  // confirmed together, never silently through a single old-client debt button.
  async function decideDebt(user,debt,action,note) {
    let claims=await db.many('repayments',{status:'pending','allocations.debtId':debt.id});
    if(!claims.length&&debt.status==='marked_paid'&&debt.pending_amount==null) {
      const p={id:`legacy-${debt.id}`,debtor_id:debt.debtor_id,creditor_id:debt.creditor_id,amount:pendingAmount(debt),allocations:[{debtId:debt.id,billId:debt.bill_id,amount:pendingAmount(debt)}],status:'pending',reference:debt.reference||'',created_at:debt.marked_paid_at||debt.updated_at};
      await db.insert('repayments',p); claims=[p];
    }
    if(claims.length!==1||claims[0].allocations.length!==1) fail('Open your dashboard to review the complete payment report.',409);
    return decide(user,claims[0].id,action,note);
  }
  return {report:(user,body)=>report(user,body),receive:(user,body)=>report(user,body,true),decide:(user,id,action,note)=>action==="undo"?undo(user,id):decide(user,id,action,note),decideDebt,runReviews};
}
