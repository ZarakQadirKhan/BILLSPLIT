import TransferDetails from './TransferDetails.jsx';
import React, { useState } from 'react';
import { ArrowRight, ArrowUpRight, ArrowDownLeft, CheckCheck, Hourglass, History, ChevronDown, ChevronRight, Receipt, Equal, Car, ArrowLeftRight } from 'lucide-react';
import { calculate,money } from '../shared/calculations.js';
import { payableAmount, pendingAmount, externalConfirmedAmount, mutualOffsetAmount, repaymentCard } from '../shared/payments.js';
import OffsetHistory, {OffsetSummary} from './SmartOffset.jsx';
import { Avatar, Badge, Empty, shortDate } from './ui.jsx';
import './payments-layout.css';

const compactMoney=cents=>money(cents).replace(/\.00$/,'');
const headings={owe:'Still to pay',owed:'Owed to you',pending:'Pending payments',paid:'Settled payments'};

function BalanceTile({label,value,active,Icon,onClick}){
  const amount=compactMoney(value);
  const amountId=React.useId();
  return <button className="balance-tile" aria-pressed={active} aria-label={label} aria-describedby={amountId} onClick={onClick}>
    <span>{label}<Icon aria-hidden="true"/></span>
    <strong id={amountId}>{amount}</strong>
  </button>;
}

function GuestShare({debt,bills}){
  const bill=bills.find(b=>b.id===debt.bill_id);
  if(!debt.guest_owner_id||!bill)return null;
  const share=calculate(bill).shares[debt.debtor_id];
  return share?<small>Bill share {money(share.total)}</small>:null;
}

export default function HomeOverview({ onMore,plan,onReviewPlan,onQuickPaid,onRecordDebt,debts, repayments=[], user, person, bills, onOpen, onAction, onCreate, onPayments, onChangeFilter, initialFilter="owe", paymentsPage=false, onOffsets, offline=false }) {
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
  const pendingCount=reported.length+approvals.length;
  const total=key=>mine.filter(d=>d[key]===user.id).reduce((sum,d)=>sum+payableAmount(d),0);
  const outgoing=total('debtor_id'),incoming=total('creditor_id');
  const digits=Math.max(compactMoney(outgoing).length,compactMoney(incoming).length);
  return <div className={paymentsPage?'simple-home payments-page':'simple-home'}>
    {!paymentsPage && <><div className="quick-create" aria-label="Create a shared expense">
      <button className="create-expense create-food" onClick={()=>onCreate('food')}>
        <Receipt size={26} aria-hidden="true"/><span><strong>Split a bill</strong><small>Scan or enter items</small></span><ArrowRight size={20} aria-hidden="true"/>
      </button>
      <button className="create-expense create-quick" onClick={()=>onCreate('quick')}>
        <Equal size={26} aria-hidden="true"/><span><strong>Quick Split</strong><small>Divide equally</small></span><ArrowRight size={20} aria-hidden="true"/>
      </button>
      <button className="create-expense create-ride" onClick={()=>onCreate('ride')}>
        <Car size={26} aria-hidden="true"/><span><strong>inDrive ride</strong></span><ArrowRight size={20} aria-hidden="true"/>
      </button>
      <button className="create-expense create-debt" disabled={offline} onClick={onRecordDebt}>
        <ArrowLeftRight size={26} aria-hidden="true"/><span><strong>Record a debt</strong>{offline&&<small>Connect to record</small>}</span><ArrowRight size={20} aria-hidden="true"/>
      </button>
    </div>
    <div className="simple-totals">
      <button aria-describedby={captionId} onClick={()=>onPayments('owe')}><span><ArrowUpRight size={18}/> You owe</span><strong>{money(outgoing)}</strong></button>
      <button aria-describedby={captionId} onClick={()=>onPayments('owed')}><span><ArrowDownLeft size={18}/> Owed to you</span><strong>{money(incoming)}</strong></button>
    </div>
    <small id={captionId} hidden={!pending.length} className="balance-caption">Balances exclude payments awaiting confirmation.</small>
    </>}
    {paymentsPage && <>
    <section className="payment-list-card">
      <div className="balance-switch" role="group" aria-label="Filter balances">
        <div className="pay-summary" aria-live="polite" style={{"--digits":digits}}>
          <BalanceTile label="You owe" Icon={ArrowUpRight} value={outgoing} active={filter==='owe'} onClick={()=>setFilter('owe')}/>
          <BalanceTile label="Owed to you" Icon={ArrowDownLeft} value={incoming} active={filter==='owed'} onClick={()=>setFilter('owed')}/>
        </div>
        <div className="payment-links">
          <button aria-pressed={filter==='pending'} onClick={()=>setFilter('pending')}><Hourglass aria-hidden="true"/>Pending{pendingCount>0&&<b>{pendingCount}</b>}</button>
          <button aria-pressed={filter==='paid'} onClick={()=>setFilter('paid')}><History aria-hidden="true"/>Settled</button>
        </div>
      </div>
      {plan && <button className="settlement-offer" onClick={()=>onReviewPlan(plan.id)}>
        <ArrowLeftRight size={22} aria-hidden="true"/>
        <span><strong>{plan.automatic?'Fewer payments possible':'Review group settlement'}</strong>
          <small>{plan.originalTransfers} transfers → {plan.replacementTransfers} · {plan.approved.length} of {plan.members.length} approved</small>
          <b>{plan.approved.includes(user.id)?'View progress':'Review settlement'}</b>
        </span>
        <ChevronRight size={20} aria-hidden="true"/>
      </button>}
      <div className="pay-heading"><h2>{headings[filter]}</h2>
        <button className="text-button" disabled={offline} onClick={onMore}>More <span aria-hidden="true">•••</span></button>
      </div>
      {filter==='owe'&&waiting.some(p=>p.sending)&&<p role="status">Reporting payment…</p>}
      {filter==='pending'&&reported.length>0&&
        <div className="pending-summary">
          <span>Awaiting confirmation — don’t pay again</span>
          <strong>{money(reported.reduce((sum,p)=>sum+p.amount,0))}</strong>
        </div>}
      {['owe','owed'].includes(filter)&&<GroupedBalances compact
        sending={waiting.filter(p=>p.sending)} onQuickPaid={onQuickPaid} offline={offline}
        debts={mine} user={user} person={person} bills={bills} filter={filter} onOpen={onOpen}
        onPaid={d=>onAction(d,'paid')} onReceived={d=>onAction(d,'received')} onOffsets={onOffsets}/>}
      {(filter==='paid'||(filter==='pending'&&(waiting.length>0||!approvals.length)))&&
        <BalanceList offline={offline} debts={filter==='pending'?waiting:history}
          user={user} person={person} bills={bills} filter="all" onReopen={d=>onAction(d,"reopen")}
          paidHistory={filter==='paid'} pendingHistory={filter==='pending'} onOpen={onOpen}/>}
      {filter==='owed'&&debts.filter(d=>d.guest_owner_id===user.id&&d.creditor_id!==user.id&&payableAmount(d)>0).map(d=><div className="balance-entry friend-balance" key={d.id}>
        <button className="balance-row payment-person-row" onClick={()=>onOpen(d.bill_id)}>
          <Avatar person={person(d.debtor_id)}/><span className="row-description"><strong>{person(d.debtor_id).name} owes {person(d.creditor_id).name}</strong>
            <small>{bills.find(b=>b.id===d.bill_id)?.title||'Shared bill'}</small><GuestShare debt={d} bills={bills}/></span>
          <strong className="payment-row-total">{money(payableAmount(d))}</strong>
        </button>
        <button className="button" disabled={offline} onClick={()=>onAction(d,'received')}>Mark as paid</button></div>)}
      {filter==='paid'&&!offline&&<><h3>Smart Offset history</h3><OffsetHistory user={user} person={person} onBill={onOpen}/></>}
    </section>
    {filter==='pending'&&approvals.length>0&&<section className="card approval-card"><div className="section-heading"><h2>Did these payments arrive?</h2><span className="count-pill">{approvals.length}</span></div><p className="muted">Confirm the amount received, not the original bill total.</p><BalanceList offline={offline} debts={approvals} user={user} person={person} bills={bills} filter="all" onOpen={onOpen} onConfirm={d=>onAction(d,'confirm')} onReject={d=>onAction(d,'reject')}/></section>}
    {onOffsets&&<OffsetSummary debts={mine} user={user} onOpen={onOffsets}/>}
    </>}
  </div>;
}

export function combinedBalance(rows,bills){
  return {...rows[0],id:'group-'+rows[0].debtor_id+'-'+rows[0].creditor_id,
    debts:rows.map(d=>({...d,billTitle:bills.find(b=>b.id===d.bill_id)?.title||'Shared bill'})),
    amount:rows.reduce((sum,d)=>sum+payableAmount(d),0),paid_amount:0,offset_amount:0,pending_amount:0,status:'assigned'};
}

function BillPicker({rows,bills,name,busy,onCancel,onSubmit}) {
  const [selected,setSelected]=useState([]);
  const byBill=new Map();
  for(const row of rows){
    if(!byBill.has(row.bill_id))byBill.set(row.bill_id,[]);
    byBill.get(row.bill_id).push(row);
  }
  const choices=[...byBill].map(([id,entries])=>{
    const bill=bills.find(b=>b.id===id);
    // A refreshed balance or a new debt on a bill must be selected again.
    const key=JSON.stringify([id,entries.map(d=>[d.id,d.revision,payableAmount(d)])]);
    return {key,bill,entries,amount:entries.reduce((n,d)=>n+payableAmount(d),0)};
  });
  const chosen=choices.filter(c=>selected.includes(c.key));
  const all=chosen.length===choices.length;
  const picked=chosen.flatMap(c=>c.entries);
  const total=chosen.reduce((n,c)=>n+c.amount,0);
  return <div className="pay-actions bill-picker" role="group" aria-label={'Select bills for '+name}>
    <div className="pick-heading">
      <strong aria-live="polite">{chosen.length} of {choices.length} selected</strong>
      <button className="text-button" onClick={()=>setSelected(all?[]:choices.map(c=>c.key))}>{all?'Deselect all':'Select all'}</button>
    </div>
    {choices.map(({key,bill,amount})=>{
      const checked=selected.includes(key);
      return <label key={key} className={'pick-bill'+(checked?' picked':'')}>
        <input type="checkbox" checked={checked} onChange={()=>setSelected(checked?selected.filter(k=>k!==key):[...selected,key])}/>
        <span>{bill?.title||'Shared bill'}{bill?.date&&<small>{shortDate(bill.date)}</small>}</span>
        <strong>{money(amount)}</strong>
      </label>;
    })}
    <button className="button primary" disabled={busy||!total||picked.length>100}
      onClick={()=>{onSubmit(combinedBalance(picked,bills));onCancel();}}>
      {picked.length>100?'Select fewer bills':total?'I’ve paid '+money(total):'Choose bills to continue'}
    </button>
    <button className="text-button" onClick={onCancel}>Cancel</button>
  </div>;
}

export function GroupedBalances(props) {
  const {debts,user,filter,sending=[]}=props;
  const incoming=filter==='owed',groups=new Map();
  for(const d of debts) {
    if(d[incoming?'creditor_id':'debtor_id']!==user.id||!payableAmount(d)) continue;
    const other=d[incoming?'debtor_id':'creditor_id'];
    if(!groups.has(other))groups.set(other,[]); groups.get(other).push(d);
  }
  if(!groups.size&&sending.length&&!incoming)return null;
  if(!groups.size)return <Empty icon={CheckCheck} title={incoming?'No outstanding payments here':'Nothing to pay'}/>;
  return <div className="balance-list">{[...groups].map(([other,rows])=>
    <FriendBalance key={other} {...props} other={other} rows={rows} incoming={incoming} busy={props.offline||sending.length>0}/>
  )}</div>;
}

function FriendBalance({other,rows,compact,busy,onQuickPaid,debts,user,person,bills,incoming,onOpen,onPaid,onReceived,onOffsets,offline}){
    const [selecting,setSelecting]=useState(false);
    const breakdown=React.useRef(null);
    const amount=rows.reduce((sum,d)=>sum+payableAmount(d),0);
    const otherPerson=person(other);
    const group=combinedBalance(rows,bills);
    const count=new Set(rows.map(d=>d.bill_id)).size;
    return <section className="balance-entry friend-balance">
      <details ref={breakdown} className="person-breakdown">
        <summary className="payment-person-row">
          <Avatar person={otherPerson}/>
          <span className="row-description"><strong>{otherPerson.name}</strong>
            <small>{count} {count===1?'bill':'bills'} <ChevronDown size={19} aria-hidden="true"/></small>
          </span>
          <strong className="payment-row-total">{compact?compactMoney(amount):money(amount)}</strong>
        </summary>
        {rows.map(d=><button className="balance-row payment-bill-row" key={d.id} onClick={()=>onOpen(d.bill_id)}><span>{bills.find(b=>b.id===d.bill_id)?.title||'Shared bill'}<GuestShare debt={d} bills={bills}/></span><strong className="payment-row-total">{money(payableAmount(d))}</strong><ChevronRight size={15} aria-hidden="true"/></button>)}</details>
      {onOffsets&&debts.some(d=>d.debtor_id===user.id&&d.creditor_id===other&&mutualOffsetAmount(d)>0)&&<p className="offset-note">{money(debts.filter(d=>d.debtor_id===user.id&&d.creditor_id===other).reduce((s,d)=>s+mutualOffsetAmount(d),0))} automatically cleared against what you owed {person(other).name}. <button className="text-button" onClick={()=>onOffsets({friend:other})}>View breakdown</button></p>}
      {rows.some(d => d.last_rejected_at) && <p className="notice">Payment declined. The unpaid amount is due again.</p>}
      {!incoming&&!offline&&<TransferDetails person={otherPerson}/>}
      {incoming?onReceived&&<button className="button primary" disabled={offline} onClick={()=>onReceived(group)}>Mark as paid</button>:
        selecting?<BillPicker rows={rows} bills={bills} name={otherPerson.name} busy={busy}
          onSubmit={onQuickPaid||onPaid} onCancel={()=>setSelecting(false)}/>:
        <div className="pay-actions">
          <button className="button primary" disabled={busy} onClick={()=>(onQuickPaid||onPaid)(group)}>I’ve paid {compact?compactMoney(amount):money(amount)}</button>
          <div className="pay-options">
            {count>1&&<button className="text-button" disabled={busy} onClick={()=>{breakdown.current.open=false;setSelecting(true);}}>Select bills</button>}
            <button className="text-button" disabled={busy} onClick={()=>onPaid(group)}>Partial payment</button>
          </div>
        </div>}
    </section>;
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
  if(!relevant.length)return <Empty icon={CheckCheck} title={paidHistory?'No external payments yet':pendingHistory?'Nothing awaiting confirmation':filter==='owe'?'Nothing to pay':'No outstanding payments here'} text={paidHistory?'Confirmed bank, wallet or cash payments appear here.':null}/>;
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
