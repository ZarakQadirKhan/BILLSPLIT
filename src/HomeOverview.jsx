import React, { useState } from 'react';
import { ArrowRight, ArrowUpRight, ArrowDownLeft, CheckCheck, ChevronRight, Receipt, Car, ArrowLeftRight } from 'lucide-react';
import { calculate,money } from '../shared/calculations.js';
import { payableAmount, pendingAmount, externalConfirmedAmount, mutualOffsetAmount, repaymentCard } from '../shared/payments.js';
import OffsetHistory, {OffsetSummary} from './SmartOffset.jsx';
import { Avatar, Badge, Empty } from './ui.jsx';
import './payments-layout.css';

function GuestShare({debt,bills}){
  const bill=bills.find(b=>b.id===debt.bill_id);
  if(!debt.guest_owner_id||!bill)return null;
  const share=calculate(bill).shares[debt.debtor_id];
  return share?<small>Bill share {money(share.total)}</small>:null;
}

export default function HomeOverview({ onQuickPaid,onRecordDebt,debts, repayments=[], user, person, bills, onOpen, onAction, onCreate, onPayments, onChangeFilter, initialFilter="owe", paymentsPage=false, onOffsets, offline=false }) {
  const captionId=React.useId();
  const [localFilter,setLocalFilter]=useState(initialFilter);
  const filter=onChangeFilter ? initialFilter : localFilter, setFilter=onChangeFilter || setLocalFilter;
  const mine=debts.filter(d=>d.debtor_id===user.id||d.creditor_id===user.id);
  const legacy=mine.filter(d=>d.status==='marked_paid'&&d.pending_amount==null);
  const pending=[...repayments.filter(p=>p.status==='pending').map(repaymentCard),...legacy];
  const approvals=pending.filter(p=>p.creditor_id===user.id);
  const waiting=pending.filter(p=>p.debtor_id===user.id);
  const reported=waiting.filter(p=>!p.sending);
  const history=[...repayments.filter(p=>p.status==='confirmed').map(repaymentCard),...mine.filter(d=>d.status==='confirmed'&&d.paid_amount==null)];
  const count=new Set(mine.filter(d=>d.debtor_id===user.id&&payableAmount(d)>0).map(d=>d.creditor_id)).size;
  const total=key=>mine.filter(d=>d[key]===user.id).reduce((sum,d)=>sum+payableAmount(d),0);
  return <div className={paymentsPage?'simple-home payments-page':'simple-home'}>{offline&&<p className="offline-only-note">Last-synced balances. Connect to report or approve payments, view offset history, or change friends and profile details.</p>}
    {!paymentsPage && <><div className="quick-create" aria-label="Create a shared expense">
      <button className="create-expense create-food" onClick={()=>onCreate('food')}>
        <Receipt size={26} aria-hidden="true"/><span><strong>Split a bill</strong><small>Scan or enter items</small></span><ArrowRight size={20} aria-hidden="true"/>
      </button>
      <button className="create-expense create-ride" onClick={()=>onCreate('ride')}>
        <Car size={26} aria-hidden="true"/><span><strong>inDrive ride</strong><small>Split the fare</small></span><ArrowRight size={20} aria-hidden="true"/>
      </button>
      <button className="create-expense create-debt" disabled={offline} onClick={onRecordDebt}>
        <ArrowLeftRight size={26} aria-hidden="true"/><span><strong>Record a debt</strong><small>{offline?'Connect to record':'Log an IOU'}</small></span><ArrowRight size={20} aria-hidden="true"/>
      </button>
    </div>
    <div className="simple-totals">
      <button aria-describedby={captionId} onClick={()=>onPayments('owe')}><span><ArrowUpRight size={18}/> You owe</span><strong>{money(total('debtor_id'))}</strong></button>
      <button aria-describedby={captionId} onClick={()=>onPayments('owed')}><span><ArrowDownLeft size={18}/> Owed to you</span><strong>{money(total('creditor_id'))}</strong></button>
    </div>
    <small id={captionId} className="balance-caption">Balances exclude payments awaiting confirmation.</small>
    </>}
    {paymentsPage && <>
    <section className="card payment-list-card">
      <div className="tabs payment-tabs" role="group" aria-label="Filter balances">{[['owe','You owe'],['owed','Owed to you'],['pending','Pending'],['paid','Settled']].map(([key,label])=><button key={key} aria-pressed={filter===key} className={filter===key?'active':''} onClick={()=>setFilter(key)}>{label}</button>)}</div>
      {filter==='owe'&&<div className="pay-summary" aria-live="polite">
        <span>Still to pay</span><strong>{money(total('debtor_id'))}</strong>
        <small>{count} {count===1?'person':'people'} · After offsets, excluding pending</small>
      </div>}
      {filter==='owe'&&waiting.length>0&&<div className="waiting-block">
        {reported.length>0&&<button className="pending-summary" onClick={()=>setFilter('pending')}><span>Awaiting confirmation — don’t pay again</span><strong>{money(reported.reduce((s,p)=>s+p.amount,0))}</strong></button>}
        {[...new Set(waiting.map(p=>p.creditor_id))].map(id=>{
          const rows=waiting.filter(p=>p.creditor_id===id);
          return <div key={id} className="waiting-person">
            <div><strong>{person(id).name}</strong><strong>{money(rows.reduce((n,p)=>n+p.amount,0))}</strong></div>
            {rows.map(p=><div key={p.id}>{rows.length>1&&<small>{money(p.amount)}</small>}
              {p.sending?<small role="status">Reporting payment…</small>:<ReviewDeadline deadline={p.auto_confirm_at}/>}</div>)}
          </div>;
        })}
      </div>}
      {['owe','owed'].includes(filter)?<GroupedBalances sending={waiting.filter(p=>p.sending)} onQuickPaid={onQuickPaid} offline={offline} debts={mine} user={user} person={person} bills={bills} filter={filter} onOpen={onOpen} onPaid={d=>onAction(d,'paid')} onReceived={d=>onAction(d,'received')} onOffsets={onOffsets}/>:<BalanceList offline={offline} debts={filter==='pending'?waiting:history} user={user} person={person} bills={bills} filter="all" onReopen={d=>onAction(d,"reopen")} paidHistory={filter==='paid'} pendingHistory={filter==='pending'} onOpen={onOpen}/>}
      {filter==='owed'&&debts.filter(d=>d.guest_owner_id===user.id&&d.creditor_id!==user.id&&payableAmount(d)>0).map(d=><div className="balance-entry friend-balance" key={d.id}>
        <button className="balance-row payment-person-row" onClick={()=>onOpen(d.bill_id)}>
          <Avatar person={person(d.debtor_id)}/><span className="row-description"><strong>{person(d.debtor_id).name} owes {person(d.creditor_id).name}</strong>
            <small>{bills.find(b=>b.id===d.bill_id)?.title||'Shared bill'}</small><GuestShare debt={d} bills={bills}/></span>
          <strong className="payment-row-total">{money(payableAmount(d))}</strong>
        </button>
        <button className="button" disabled={offline} onClick={()=>onAction(d,'received')}>Mark as paid</button></div>)}
      {filter==='paid'&&!offline&&<><h3>Smart Offset history</h3><OffsetHistory user={user} person={person} onBill={onOpen}/></>}
    </section>
    {approvals.length>0&&<section className="card approval-card"><div className="section-heading"><h2>Did these payments arrive?</h2><span className="count-pill">{approvals.length}</span></div><p className="muted">Confirm the amount received, not the original bill total.</p><BalanceList offline={offline} debts={approvals} user={user} person={person} bills={bills} filter="all" onOpen={onOpen} onConfirm={d=>onAction(d,'confirm')} onReject={d=>onAction(d,'reject')}/></section>}
    {onOffsets&&<OffsetSummary debts={mine} user={user} onOpen={onOffsets}/>}
    </>}
  </div>;
}

export function combinedBalance(rows,bills){
  return {...rows[0],id:'group-'+rows[0].debtor_id+'-'+rows[0].creditor_id,
    debts:rows.map(d=>({...d,billTitle:bills.find(b=>b.id===d.bill_id)?.title||'Shared bill'})),
    amount:rows.reduce((sum,d)=>sum+payableAmount(d),0),paid_amount:0,offset_amount:0,pending_amount:0,status:'assigned'};
}

export function GroupedBalances({sending=[],onQuickPaid,debts,user,person,bills,filter,onOpen,onPaid,onReceived,onOffsets,offline=false}) {
  const incoming=filter==='owed',groups=new Map();
  for(const d of debts) {
    if(d[incoming?'creditor_id':'debtor_id']!==user.id||!payableAmount(d)) continue;
    const other=d[incoming?'debtor_id':'creditor_id'];
    if(!groups.has(other))groups.set(other,[]); groups.get(other).push(d);
  }
  if(!groups.size&&sending.length&&!incoming)return null;
  if(!groups.size)return <Empty icon={CheckCheck} title={incoming?'No outstanding payments here':'Nothing to pay'} text="Payments awaiting approval are shown separately."/>;
  return <div className="balance-list">{[...groups].map(([other,rows])=>{
    const amount=rows.reduce((sum,d)=>sum+payableAmount(d),0);
    const otherPerson=person(other);
    const group=combinedBalance(rows,bills);
    const busy=offline||sending.length>0;
    const count=new Set(rows.map(d=>d.bill_id)).size;
    return <section className="balance-entry friend-balance" key={other}>
      <div className="payment-person-row"><Avatar person={otherPerson}/><div className="row-description"><strong>{otherPerson.name}</strong><small>{incoming?'Owes you':'You owe'} · {count} {count===1?'bill':'bills'}</small></div><strong className="payment-row-total">{money(amount)}</strong></div>
      {onOffsets&&debts.some(d=>d.debtor_id===user.id&&d.creditor_id===other&&mutualOffsetAmount(d)>0)&&<p className="offset-note">{money(debts.filter(d=>d.debtor_id===user.id&&d.creditor_id===other).reduce((s,d)=>s+mutualOffsetAmount(d),0))} automatically cleared against what you owed {person(other).name}. <button className="text-button" onClick={()=>onOffsets({friend:other})}>View breakdown</button></p>}
      {rows.some(d => d.last_rejected_at) && <p className="notice">A payment wasn’t confirmed. The unpaid amount is back here; its original clock continues.</p>}
      <details><summary>View bill breakdown</summary>{rows.map(d=><button className="balance-row payment-bill-row" key={d.id} onClick={()=>onOpen(d.bill_id)}><span>{bills.find(b=>b.id===d.bill_id)?.title||'Shared bill'}<GuestShare debt={d} bills={bills}/></span><strong className="payment-row-total">{money(payableAmount(d))}</strong><ChevronRight size={15} aria-hidden="true"/></button>)}{!incoming&&otherPerson.paymentDetails&&<p>Transfer details · {otherPerson.paymentDetails}</p>}</details>
      {incoming?onReceived&&<button className="button primary" disabled={offline} onClick={()=>onReceived(group)}>Mark as paid</button>:
        <div className="pay-actions">
          <button className="button primary" disabled={busy} onClick={()=>(onQuickPaid||onPaid)(group)}>I’ve paid {money(amount)}</button>
          <button className="text-button" disabled={busy} onClick={()=>onPaid(group)}>Partial payment{count>1?' or choose bills':''}</button>
        </div>}
    </section>;
  })}</div>;
}

export function ReviewDeadline({deadline}){
  const [now,setNow]=React.useState(Date.now);
  React.useEffect(()=>{
    if(!deadline)return;
    const timer=setInterval(()=>setNow(Date.now()),60000);
    return ()=>clearInterval(timer);
  },[deadline]);
  if(!deadline)return <small>Requires manual confirmation</small>;
  const minutes=Math.ceil((Date.parse(deadline)-now)/60000);
  const days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60);
  const left=days?days+'d '+hours+'h':hours?hours+'h '+minutes%60+'m':minutes+'m';
  return <p className="review-deadline">
    <strong>{minutes>0?'Automatic confirmation in '+left:'Review deadline reached. Refresh to check status.'}</strong>
    <time dateTime={deadline}>{new Date(deadline).toLocaleString()}</time>
  </p>;
}
export function BalanceList({onReopen,debts,user,person,filter,bills,onOpen,onPaid,onConfirm,onReject,paidHistory=false,pendingHistory=false,offline=false}) {
  const relevant=debts.filter(d=>(d.debtor_id===user.id||d.creditor_id===user.id)&&(filter==='all'||filter==='owe'&&d.debtor_id===user.id||filter==='owed'&&d.creditor_id===user.id));
  if(!relevant.length)return <Empty icon={CheckCheck} title={paidHistory?'No external payments yet':pendingHistory?'Nothing awaiting confirmation':filter==='owe'?'Nothing to pay':'No outstanding payments here'} text={paidHistory?'Confirmed bank, wallet or cash payments appear here.':'Your payment updates will appear here.'}/>;
  return <div className="balance-list">{relevant.map((d,i)=>{
    const incoming=d.creditor_id===user.id,other=person(incoming?d.debtor_id:d.creditor_id);
    const amount=d.repaymentId?d.amount:paidHistory?externalConfirmedAmount(d):d.status==='marked_paid'?pendingAmount(d):payableAmount(d);
    return <div className="balance-entry" key={d.id}>
      <button className="balance-row payment-person-row payment-activity-row" onClick={()=>onOpen(d.bill_id)}><Avatar person={other} index={i}/><span className="row-description"><strong>{other.name}</strong><small>{d.allocations?.length>1?`${d.allocations.length} bill shares in one payment`:bills.find(b=>b.id===d.bill_id)?.title||'Shared bill'}</small></span><span className="row-amount"><small>{d.sending?'Reporting…':d.status==='confirmed'?incoming?'paid you':'you paid':d.status==='marked_paid'?'Awaiting confirmation':incoming?'owes you':'you owe'}</small><strong className="payment-row-total">{money(amount)}</strong></span><ChevronRight size={16} aria-hidden="true"/></button>
      {d.allocations?.length>1&&<details><summary>Included bills</summary>{d.allocations.map(a=><p key={a.debtId}>{bills.find(b=>b.id===a.billId)?.title||'Shared bill'}: {money(a.amount)}</p>)}</details>}
      {d.status==='marked_paid'&&(d.sending?<small>Reporting payment…</small>:<ReviewDeadline deadline={d.auto_confirm_at}/>)}
      {d.status==='confirmed'&&d.repaymentId&&<small>{d.review_mode==='automatic'?'Automatically confirmed · transfer unverified':d.review_mode==='manual'?'Manually confirmed':'Recorded as received'}</small>}
      {incoming&&d.status==='confirmed'&&d.review_mode==='automatic'&&onReopen&&<button className="text-button" disabled={offline} onClick={()=>onReopen(d)}>Not received · reopen payment</button>}
      <div className="payment-row-actions">{!d.sending&&<Badge status={d.status}/>}
        {!incoming&&!d.repaymentId&&payableAmount(d)>0&&onPaid&&<button className="button primary" disabled={offline} title={offline?"Connect to update payments":undefined} onClick={()=>onPaid(d)}>I’ve paid</button>}
        {incoming&&d.status==='marked_paid'&&onConfirm&&<><button className="button primary" disabled={offline} title={offline?"Connect to update payments":undefined} onClick={()=>onConfirm(d)}>Confirm received</button><button className="text-button" disabled={offline} title={offline?"Connect to update payments":undefined} onClick={()=>onReject(d)}>Not received</button></>}
        {!incoming&&!d.sending&&d.status==='marked_paid'&&<small>Waiting for {other.name} to confirm. Don’t send this amount again.</small>}
      </div>
    </div>;
  })}</div>;
}
