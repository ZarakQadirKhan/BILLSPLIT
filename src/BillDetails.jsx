import TransferDetails from './TransferDetails.jsx';
import {PersonName} from './Avatar.jsx';
import React from "react";
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Copy,
  ArrowUpRight,
  Pencil,
  Receipt,
  ImageIcon,
  Wallet,
  AlertCircle,
} from "lucide-react";
import { calculate, money } from "../shared/calculations.js";
import { Avatar, Badge, Breakdown, shortDate } from "./ui.jsx";
import { confirmedAmount, offsetAmount, externalConfirmedAmount, settlementLabel, payableAmount, pendingAmount, repaymentCard } from '../shared/payments.js';
import {DebtSettlement} from './SmartOffset.jsx';
import { BalanceList,combinedBalance } from './HomeOverview.jsx';

export default function BillDetails({
  bill, controls, onProfile,
  bills = [bill],
  debts,allDebts=debts,onQuickPaid,
  repayments = [],
  person,
  user,
  onBack,
  onEdit,
  onAction,
  onCopy,
  onEnableClaims,
  onRefreshClaims,
  onRepeat,
  outing,
  onOpenOuting,
  onMoveOuting,
  onOffsets, offline=false,
}) {
  const [openingClaims,setOpeningClaims]=React.useState(false);
  const isRide = bill.kind === "ride";
  const direct=bill.directDebt;
  const result = calculate(bill),
    isPayer = result.payments.some(p => p.personId === user.id),
    myDebts = debts.filter((d) => d.debtor_id === user.id);
  const received = debts
      .filter((d) => d.creditor_id === user.id)
      .reduce((s, d) => s + externalConfirmedAmount(d), 0),
    outstanding = debts
      .filter((d) => d.status !== "confirmed" && d.creditor_id === user.id)
      .reduce((s, d) => s + payableAmount(d), 0),
    settled =
      bill.status === "published" &&
      debts.every((d) => d.status === "confirmed");
  return (
    <>
      <button className="text-button back-button" onClick={onBack}>
        <ArrowLeft size={16} /> Back to your space
      </button>
      <div className="page-heading">
        <div>
          <div className="eyebrow">
            {shortDate(bill.date)} · {direct?'Recorded debt':bill.participants.length+' PEOPLE'}
          </div>
          <h1>
            {bill.title}
            <span>.</span>
          </h1>
          <p>
            {!direct&&<>Paid by {result.payments.map(p => person(p.personId).name).join(" & ")} <span>·</span> </>}
            {direct?'Recorded by':'Created by'}{" "}
            {person(bill.creatorId).name}
          </p>
        </div>
        <div className="heading-actions">
          {onRepeat&&<button className="button" onClick={onRepeat}><Copy size={16}/> Do this again</button>}
          <Badge status={settled ? "settled" : bill.status} />
          {bill.status === "draft" && bill.creatorId === user.id && (
            <button className="button primary" onClick={onEdit}>
              <Pencil size={16} /> Continue editing
            </button>
          )}
        </div>
      </div>
      {controls}
      {bill.status!=="cancelled"&&<div className="outing-actions">{outing&&<button className="button" onClick={onOpenOuting}>In {outing.title}</button>}{bill.creatorId===user.id&&onMoveOuting&&<button className="text-button" disabled={offline} title={offline?"Connect to change outings":undefined} onClick={onMoveOuting}>{outing?'Change outing':'Add to an outing'}</button>}</div>}
      {bill.status === "draft" && (
        <div className="notice">
          <AlertCircle size={18} />
          <span>
            {bill.claimCode?'Invited participants can claim available items on WhatsApp. The full draft is only visible to you.':'This draft is only visible to you. Shares have not been sent.'}
          </span>
        </div>
      )}
      <div className="editor-layout">
        <div className="editor-main">
          {!isRide&&bill.status==='draft'&&bill.creatorId===user.id&&(user.whatsAppClaims||bill.claimCode)&&
            <section className="card">
              <h2>WhatsApp item claims</h2>
              {onProfile&&!offline&&user.whatsAppPilot&&user.whatsAppLinked===false&&<button className="text-button" onClick={onProfile}>Link WhatsApp in Profile to use chat (optional)</button>}
              {bill.claimCode ? <>
                <p>Share <strong>BILL {bill.claimCode}</strong> with participants. Only selected participants with a linked WhatsApp account can use it. They see the quantities still available.</p>
                <div className="action-row">
                  <button className="button" onClick={()=>onCopy('BILL '+bill.claimCode)}><Copy size={16}/> Copy bill code</button>
                  <button className="button" disabled={offline} onClick={onRefreshClaims}>Refresh assignments</button>
                </div>
                <ul>
                  {bill.items.map(item=>{
                    const assigned=item.allocations.filter(a=>a.quantity>0);
                    const left=Math.max(0,item.quantity-assigned.reduce((sum,a)=>sum+a.quantity,0));
                    return <li key={item.id}><strong>{bill.receipts&&bill.receipts[item.receiptIndex].title+' · '}{item.name}</strong>{assigned.map(a=><span key={a.personId}> · {Number(a.quantity.toFixed(6))} × {person(a.personId).name}</span>)}{left>0.000001&&<span> · {Number(left.toFixed(6))} unassigned</span>}</li>;
                  })}
                </ul>
                <p>Review claims before sending. Linked participants get their share on WhatsApp.</p>
                <button className="button" onClick={onEdit}><Pencil size={16}/> Edit assignments</button>
              </> : <>
                <p>Choose your friends in the editor and leave the items they’ll claim unassigned.</p>
                <button className="button" disabled={offline||openingClaims||!onEnableClaims||result.unassignedUnits<=0.000001||!bill.participants.some(id=>id!==user.id&&person(id).claimed)}
                  onClick={async()=>{setOpeningClaims(true);try{await onEnableClaims();}finally{setOpeningClaims(false);}}}>Create WhatsApp bill code</button>
              </>}
            </section>}
          {isPayer && !direct && bill.status === "published" && (
            <section className="payer-banner">
              <div>
                <span>
                  <Wallet size={17} /> You contributed
                </span>
                <strong>{money(result.payments.find(p => p.personId === user.id)?.amountCents || 0)}</strong>
              </div>
              <div>
                <span>Your own share</span>
                <strong>{money(result.shares[user.id]?.total || 0)}</strong>
              </div>
              <div>
                <span>External payments received</span>
                <strong>{money(received)}</strong>
              </div>
              <div>
                <span>Still owed to you</span>
                <strong>{money(outstanding)}</strong>
              </div>
            </section>
          )}
          {isPayer&&debts.some(d=>d.creditor_id===user.id&&offsetAmount(d)>0)&&<p className="offset-note">Smart Offset settled {money(debts.filter(d=>d.creditor_id===user.id).reduce((s,d)=>s+offsetAmount(d),0))} of repayments to you. No money was transferred.</p>}
          {repayments.some(p=>p.status==='pending'&&p.allocations.some(a=>a.billId===bill.id))&&<section className="card"><h2>Payments awaiting confirmation</h2><BalanceList offline={offline} debts={repayments.filter(p=>p.status==='pending'&&p.allocations.some(a=>a.billId===bill.id)).map(repaymentCard)} user={user} person={person} bills={bills} filter="all" onOpen={()=>{}} onConfirm={d=>onAction(d,'confirm')} onReject={d=>onAction(d,'reject')}/></section>}
          {myDebts.map(myDebt => { const payer = person(myDebt.creditor_id);
            const rows=allDebts.filter(d=>d.debtor_id===user.id&&d.creditor_id===myDebt.creditor_id&&payableAmount(d)>0);
            const group=rows.some(d=>d.bill_id!==bill.id)?combinedBalance(rows,bills):null;
            const sending=repayments.some(p=>p.sending&&p.allocations.some(a=>a.debtId===myDebt.id));
            const busy=offline||sending;
            return (
            <section className="card my-payment" key={myDebt.id}>
              <div className="section-heading">
                <h2>Your payment</h2>
                {offsetAmount(myDebt)>0&&myDebt.status==='confirmed'?<span className="badge">{settlementLabel(myDebt)}</span>:<Badge status={myDebt.status} />}
              </div>
              <div className="my-share">
                <Avatar person={payer} />
                <div>
                  <small>
                    {myDebt.status === "confirmed"
                      ? offsetAmount(myDebt)>0 ? "Settled with" : "You paid"
                      : "Still to pay"}{" "}
                    {payer.name}
                  </small>
                  <strong>{money(myDebt.status==='confirmed'?confirmedAmount(myDebt):payableAmount(myDebt))}</strong>
                  <DebtSettlement debt={myDebt} userId={user.id} onOffsets={offline?undefined:onOffsets}/>
                  {myDebt.last_rejected_at && payableAmount(myDebt) > 0 && <p className="notice">Payment not confirmed: {myDebt.last_rejection_note}. This amount is still owed; the clock runs from when this bill was first sent.</p>}
                </div>
              </div>
              {!direct&&result.shares[user.id]&&<details className="optional-breakdown"><summary>How your share was calculated</summary><Breakdown result={result.shares[user.id]} compact /></details>}
              {myDebt.note && <p className="notice">Note: {myDebt.note}</p>}
              {myDebt.reference && (
                <p className="muted">Transfer reference: {myDebt.reference}</p>
              )}
              <div className="action-row">
                {payableAmount(myDebt)>0&&!offline&&<TransferDetails person={payer}/>}
                {payableAmount(myDebt)>0 && <div className="pay-actions">
                  {group&&<><strong>Across {new Set(rows.map(d=>d.bill_id)).size} bills · {money(group.amount)}</strong>
                    <button className="button primary" disabled={busy} onClick={()=>onQuickPaid(group)}>I’ve paid {payer.name} for all bills</button></>}
                  <button className={group?"button":"button primary"} disabled={busy} onClick={()=>onQuickPaid?onQuickPaid(myDebt):onAction(myDebt,"paid")}>
                    <CheckCheck size={17}/> {group?'This bill only · '+money(payableAmount(myDebt)):'I’ve paid'}
                  </button>
                  <button className="text-button" disabled={busy} onClick={()=>onAction(group||myDebt,"paid")}>Partial payment{group?' or choose bills':''}</button>
                </div>}
                {["assigned", "accepted"].includes(myDebt.status) && (
                  <button
                    className="button"
                    disabled={offline} title={offline?"Connect to update payments":undefined} onClick={() => onAction(myDebt, "dispute")}
                  >
                    {direct?'Question this debt':'Question this share'}
                  </button>
                )}
                {myDebt.status === "marked_paid" && (
                  <p className="muted">
                    {sending?'Reporting payment…':'Pending approval from '+payer.name+'. Don’t pay the pending amount again.'}
                  </p>
                )}
                {myDebt.status === "confirmed" && (
                  <span className="settled-message">
                    <CheckCheck size={18} /> {offsetAmount(myDebt)>0?"This share is settled. No money moved for the offset.":"This payment has been confirmed."}
                  </span>
                )}
              </div>
            </section>
          ); })}
          {(!direct||isPayer)&&<section className="card">
            <div className="section-heading">
              <h2>{direct?'Repayment':isRide ? "Passenger payments" : "Everyone’s share"}</h2>
              {!direct&&<span className="badge">{bill.participants.length} people</span>}
            </div>
            {[...new Set([...bill.participants,...debts.map(d=>d.debtor_id)])].filter(id=>!direct||debts.some(d=>d.debtor_id===id))
              .map((personId, i) => {
                const p = person(personId),
                  share = result.shares[personId] || {total:0,items:0,discount:0,tax:0,fees:0},
                  personDebts = debts.filter((d) => d.debtor_id === personId);
                return (
                  <div className="participant-detail" key={personId}>
                    <div className="share-preview">
                      <Avatar person={p} index={i} />
                      <div className="row-description">
                        <strong>
                          {p.name}
                          {personId === user.id && " (you)"}
                        </strong>
                        <small>
                          {(() => {
                            const incoming = debts.filter(d => d.creditor_id === personId).reduce((sum, d) => sum + payableAmount(d), 0);
                            const outgoing = personDebts.reduce((sum, d) => sum + payableAmount(d), 0);
                            return bill.status==='cancelled'?'Cancelled':bill.status === 'draft' ? 'Draft share' : incoming > 0 ? 'Still receives ' + money(incoming) : outgoing > 0 ? 'Still pays ' + money(outgoing) : debts.some(d=>(d.debtor_id===personId||d.creditor_id===personId)&&pendingAmount(d)>0) ? 'Awaiting confirmation' : 'Settled';
                          })()}
                        </small>
                      </div>
                      <strong>{result.shares[personId]?money(share.total):"Transfer"}</strong>
                    </div>
                    {!direct&&result.shares[personId]&&<details className="participant-breakdown optional-breakdown"><summary>See items & calculation</summary>
                      {bill.items
                        .filter((item) =>
                          item.allocations.some(
                            (a) => a.personId === personId && a.quantity > 0,
                          ),
                        )
                        .map((item) => (
                          <span key={item.id}>
                            {Number(
                              item.allocations
                                .find((a) => a.personId === personId)
                                .quantity.toFixed(3),
                            )}{" "}
                            × {bill.receipts&&bill.receipts[item.receiptIndex].title+' · '}{item.name}
                          </span>
                        ))}
                      <p>
                        Items {money(share.items)} − discount{" "}
                        {money(share.discount)} + tax {money(share.tax)} + fees{" "}
                        {money(share.fees)}
                      </p>
                    </details>}
                    {personDebts.map(debt => (
                      <div className="debt-footer" key={debt.id}><strong>To <PersonName person={person(debt.creditor_id)}/></strong><DebtSettlement debt={debt} userId={user.id} onOffsets={offline?undefined:onOffsets}/>
                        {offsetAmount(debt)>0&&debt.status==='confirmed'?<span className="badge">{settlementLabel(debt)}</span>:<Badge status={debt.status} />}
                        {debt.note && (
                          <span className="debt-note">{debt.note}</span>
                        )}
                        {debt.reference && <small>Ref: {debt.reference}</small>}
                        {(debt.creditor_id === user.id || debt.guest_owner_id===user.id) && payableAmount(debt) > 0 && <button className="button primary" disabled={offline} title={offline?"Connect to update payments":undefined} onClick={()=>onAction(debt,"received")}><Check size={16}/> Mark as paid</button>}
                        {debt.creditor_id === user.id && debt.status === "marked_paid" && debt.pending_amount==null && (
                          <div className="action-row">
                            <button
                              className="button primary"
                              disabled={offline} title={offline?"Connect to update payments":undefined} onClick={() => onAction(debt, "confirm")}
                            >
                              <Check size={16} /> Confirm received
                            </button>
                            <button
                              className="button"
                              disabled={offline} title={offline?"Connect to update payments":undefined} onClick={() => onAction(debt, "reject")}
                            >
                              Not received
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                );
              })}
          </section>}
          {!direct&&<details className="card optional-fields">
            <summary>{isRide ? "Ride details" : "Original bill items"}</summary>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Qty</th>
                    <th>{isRide ? "Split" : "Unit price"}</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {bill.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        {bill.receipts&&bill.receipts[item.receiptIndex].title+' · '}{item.name}
                        {item.eligible === false && (
                          <small className="block">
                            Excluded from discount
                          </small>
                        )}
                      </td>
                      <td>{item.quantity}</td>
                      <td>{isRide ? "Equally" : money(item.unitPriceCents)}</td>
                      <td>
                        {money(
                          item.lineTotalCents ??
                            Math.round(item.quantity * item.unitPriceCents),
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>}
        </div>
        <aside className="editor-summary">
          {!direct&&<section className="card">
            <h2>The bill, explained</h2>
            <Breakdown result={result} />
            {bill.receipts?.map((r,i)=><details key={i}><summary>{r.title} · {money(result.parts[i].total)}</summary><Breakdown result={result.parts[i]}/></details>)}
            {bill.discount.type === "percent" && (
              <p className="footnote">
                {bill.discount.rate}% off {money(result.eligibleBase)} of
                eligible items
                {bill.calculationVersion !== 2 && bill.discount.maxDiscountCents != null
                  ? `, saving at most ${money(bill.discount.maxDiscountCents)}`
                  : ""}
                .
              </p>
            )}
            {!isRide&&!bill.receipts&&<>
              {result.tax>0&&<p className="footnote">Tax follows item values {bill.tax.basis} discount.</p>}
              {bill.calculationVersion===2 ? <>
                {(bill.deliveryCents>0||bill.tipCents>0)&&<p className="footnote">Delivery and tip follow item subtotals.</p>}
                {bill.serviceCents>0&&<p className="footnote">Service and packaging are shared equally.</p>}
              </> : (bill.deliveryCents>0||bill.tipCents>0||bill.serviceCents>0)&&
                <p className="footnote">Extra fees are split {bill.chargeSplit==="equal"?"equally":"in proportion to food shares"}.</p>}
            </>}
            {bill.adjustmentCents !== 0 && (
              <p className="footnote">
                Adjustment: {money(bill.adjustmentCents)} —{" "}
                {bill.adjustmentReason}
              </p>
            )}
          </section>}
          {[...new Set(myDebts.filter(d => d.status !== "confirmed").map(d => d.creditor_id))].map(creditorId => { const payer = person(creditorId); return (
            <section className="card payment-destination" key={creditorId}>
              <div className="section-heading">
                <h2>Pay {payer.name}</h2>
                <Wallet size={19} />
              </div>
              <pre>
                {payer.paymentDetails ||
                  "Payment details have not been added yet."}
              </pre>
              {payer.paymentDetails && (
                <button
                  className="button full"
                  onClick={() => onCopy(payer.paymentDetails)}
                >
                  <Copy size={16} /> Copy transfer details
                </button>
              )}
              <p className="footnote">
                Transfer through your bank or wallet, then mark your share as
                paid here.
              </p>
            </section>
          ); })}
        </aside>
      </div>
    </>
  );
}
