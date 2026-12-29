import {isGuestId} from '../shared/guests.js';
import React,{useId,useRef} from 'react';
import {ParticipantName,PersonName} from './Avatar.jsx';
import { ArrowRight, ChevronDown, Plus, Trash2 } from 'lucide-react';
import { money, distribute } from '../shared/calculations.js';
import { MoneyInput } from './ui.jsx';

export const receiversReady = (result, people) => result.transfers.every(t => {
  const p = people.find(p => p.id === t.creditorId);
  return !!(p?.claimed||p?.guest);
});

export function PayerSelect({label,people,value,onChange,placeholder="Choose a payer"}) {
  const choiceId = useId();
  const details = useRef(null);
  const summary = useRef(null);
  const selected = people.find(person=>person.id===value);
  return <div className="payer-person-picker">
    <span>{label}</span>
    <details ref={details} onKeyDown={event=>{
      if (event.key==='Escape' && details.current.open) {
        event.stopPropagation();
        details.current.open=false;
        summary.current.focus();
      }
    }}>
      <summary ref={summary} aria-label={label} aria-describedby={choiceId}>
        <span id={choiceId}>{selected ? <PersonName person={selected}><span><ParticipantName person={selected}/></span></PersonName> : placeholder}</span>
        <ChevronDown size={18} className="payer-picker-arrow" aria-hidden="true"/>
      </summary>
      <div className="payer-person-options">{people.map(person=><button key={person.id} type="button" className="button"
        aria-label={person.guest?person.name:undefined} aria-pressed={person.id===value} onClick={()=>{
          onChange(person.id);
          details.current.open=false;
          summary.current.focus();
        }}>
        <PersonName person={person}><ParticipantName person={person}/>{person.username && ` (@${person.username})`}</PersonName>
      </button>)}</div>
    </details>
  </div>;
}

export function PayerPicker({ bill, result, people, change, onProfile }) {
  const participants = bill.calculationVersion === 2 ? people : people.filter(p => bill.participants.includes(p.id));
  const multiple = Array.isArray(bill.payments);
  const update = payments => change({ payments, paidBy: payments[0]?.personId || bill.paidBy });
  const available = participants.filter(p => !result.payments.some(payment => payment.personId === p.id));
  return <div className="payer-select">
    <h3>Who paid?</h3>
    <div className="tabs" role="group" aria-label="Number of payers">
      <button type="button" className={!multiple ? 'active' : ''} aria-pressed={!multiple} onClick={() => change({ payments: null })}>One person</button>
      <button type="button" className={multiple ? 'active' : ''} aria-pressed={multiple} onClick={() => update(result.payments.map(p => ({ ...p, personId:p.personId || participants[0]?.id })))}>Multiple people</button>
    </div>
    {!multiple ? <PayerSelect label="Who paid the original bill?" people={participants} value={bill.paidBy} onChange={paidBy=>change({paidBy})}/> : <>
      <p className="muted">{bill.payments.length} {bill.payments.length === 1 ? 'payer' : 'payers'} selected. Add everyone who contributed, then enter what each paid.</p>
      {result.payments.map((payment, i) => <div className="contribution-row" key={i}>
        <PayerSelect label={`Payer ${i+1}`} value={payment.personId} people={participants.filter(p=>p.id===payment.personId || !bill.payments.some(x=>x.personId===p.id))}
          onChange={personId=>update(bill.payments.map((p,j)=>j===i ? {...p,personId} : p))}/>
        <label>Amount paid<MoneyInput aria-label={`Payer ${i + 1} amount`} value={payment.amountCents} onChange={amountCents => update(bill.payments.map((p, j) => j === i ? { ...p, amountCents } : p))}/></label>
        <button type="button" className="icon-button" aria-label={`Remove payer ${i + 1}`} disabled={bill.payments.length < 2} onClick={() => update(bill.payments.filter((_, j) => j !== i))}><Trash2 size={18}/></button>
      </div>)}
      <button type="button" className="text-button" disabled={!available.length} onClick={() => update([...bill.payments, { personId: available[0].id, amountCents: Math.max(0, result.paymentDifference) }])}><Plus size={16}/> Add another payer</button>
      <button type="button" className="button full" disabled={bill.payments.length < 2 || result.total <= 0} onClick={() => {
        const amounts = distribute(result.total, Object.fromEntries(bill.payments.map(p => [p.personId, 1])));
        update(bill.payments.map(p => ({ ...p, amountCents: amounts[p.personId] })));
      }}>These payers contributed equally</button>
      <p className={result.paymentDifference ? 'notice' : 'footnote'} role="status">{result.paymentDifference > 0 ? `${money(result.paymentDifference)} still to account for` : result.paymentDifference < 0 ? `${money(-result.paymentDifference)} more than the bill total` : 'Contributions match the bill total.'}</p>
    </>}
    <small>Each person’s own share is deducted from what they paid. We calculate the remaining transfers.</small>
    {!receiversReady(result, people) && <p className="notice">Friends receiving money need to join the app first. Payment details are optional.</p>}
    {result.transfers.some(t=>isGuestId(t.creditorId))&&<p className="footnote">Pay guests outside Paisay Dou, then use I’ve paid to record the amount immediately.</p>}
  </div>;
}

export function TransferSummary({ result, people }) {
  const person = id => people.find(p => p.id === id) || {name:'Friend'};
  const transferPerson = id => {
    const profile = person(id);
    return <PersonName person={profile}><span className="transfer-name"><ParticipantName person={profile}/></span></PersonName>;
  };
  return <div className="transfer-summary"><h3>Who pays whom</h3>
    {result.paymentDifference !== 0 ? <p>Match the contributions to the bill total first.</p> : result.unassignedUnits > 0.000001 ? <p>Assign every item to see the repayments.</p> : !result.complete ? <p>Resolve the bill warnings and final total to see the repayments.</p> : result.transfers.length ? <div className="transfer-rows">{result.transfers.map(t => (
      <div className="transfer-row" key={`${t.debtorId}:${t.creditorId}`}>
        {transferPerson(t.debtorId)}
        <span role="img" aria-label="pays"><ArrowRight size={14} aria-hidden="true"/></span>
        {transferPerson(t.creditorId)}
        <strong>{money(t.amount)}</strong>
      </div>
    ))}</div> : <p>Everyone has covered their own share. No transfers needed.</p>}
  </div>;
}
