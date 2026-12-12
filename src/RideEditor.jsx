import React, { useEffect, useState } from 'react';
import { ArrowLeft, Car, Users, Plus, Save, Send, Check, AlertCircle, Loader2 } from 'lucide-react';
import { billAudience, calculate, normalizeBill, validateBill, money } from '../shared/calculations.js';
import { request } from './api.js';
import { Avatar, MoneyInput } from './ui.jsx';
import { PayerPicker, TransferSummary, receiversReady } from './Payers.jsx';
import { useDraftAutosave } from './drafts.js';
import AddGuest from './AddGuest.jsx';
import VoiceReview from './VoiceReview.jsx';
import {OutingPicker} from './Outings.jsx';

export default function RideEditor({ initial, people, user, onAddGuest, onAddFriend, onProfile, onClose, onSaved, outings=[], onPersist, initialVoice, flushRef, offline=false }) {
  const [bill, setBill] = useState(() => normalizeBill(structuredClone(initial)));
  const [review,setReview]=useState(initialVoice?.review);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const change = patch => setBill(current => normalizeBill({ ...current, ...patch }));
  const result = calculate(bill);
  let validationError = "";
  try { validateBill(bill); } catch (e) { validationError = e.message; }
  const autosave=useDraftAutosave(user.id,bill,{prepared:!!initialVoice&&!initialVoice.review});
  useEffect(()=>{if(flushRef){flushRef.current=autosave.flush;return ()=>{flushRef.current=null;};}});
  const leave=async()=>{try{await autosave.flush();onClose();}catch{setError('Could not save this draft. Free device storage and try again.');}};
  const passengers = bill.participants.map(personId => people.find(p => p.id === personId)).filter(Boolean);
  const toggle = personId => {
    if (bill.calculationVersion !== 2 && result.payments.some(p => p.personId === personId)) return;
    change({ participants: bill.participants.includes(personId) ? bill.participants.filter(p => p !== personId) : [...bill.participants, personId] });
  };
  async function save(publish) {
    if(busy||(!publish&&!autosave.canSave))return;
    setBusy(true); setError('');
    try {
      if(onPersist){
        if(publish)validateBill(bill);else await autosave.flush();
        const saved=await onPersist({...bill,_localDraftId:autosave.draftId},publish);
        if(publish||!saved._local)await autosave.clear();
        await onSaved(saved);return;
      }
      const valid = validateBill(bill);
      let saved = await request(bill.id ? `/bills/${bill.id}` : '/bills', { method: bill.id ? 'PUT' : 'POST', body: { bill: valid, version: bill.version } });
      setBill(saved);
      if (publish) saved = await request(`/bills/${saved.id}/publish`, { method: 'POST', body: { version: saved.version } });
      await autosave.clear(); await onSaved(saved);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return <>
    <button className="text-button back-button" onClick={leave}><ArrowLeft size={16}/> Back to your space</button>
    {initialVoice?.notes?.map((note,i)=><p key={i} className="notice">{note}</p>)}
    {review&&<VoiceReview onAddGuest={onAddGuest} review={review} bill={bill} user={user} people={people} onDismiss={()=>setReview(null)}
      onApply={next=>{setBill(next);setReview(null);}}/>}
    <div className="page-heading"><div><div className="eyebrow">ONE RIDE. AN EQUAL SHARE.</div><h1>Split your inDrive<span>.</span></h1><p>Choose everyone in the car. We’ll divide the fare equally.</p></div><span className="ride-type-badge"><Car size={19}/> inDrive</span></div>
    {autosave.message&&<p className="draft-save-status" role="status">{autosave.message}</p>}
    {offline&&<p className="notice">Estimated shares. Final balances and Smart Offset will be calculated after synchronization.</p>}
    {bill._repeatTitle&&<p className="notice repeat-notice">New draft based on “{bill._repeatTitle}”. Review today’s fare, passengers and who paid before sending.</p>}
    <OutingPicker value={bill.outingId} outings={outings} participants={billAudience(bill)} onChange={outingId=>change({outingId})}/>
    {error && <div className="notice error" role="alert"><AlertCircle size={18}/>{error}</div>}
    <div className="editor-layout"><div className="editor-main">
      <section className="card"><h2>The ride</h2><div className="form-grid"><label>Ride name<input value={bill.title} onChange={e => change({ title: e.target.value })} maxLength={120} placeholder="e.g. inDrive · dinner to home"/></label><label>Date<input type="date" value={bill.date} onChange={e => change({ date: e.target.value })}/></label><label className={bill.fareCents==null?'voice-needs-review':undefined}>Total fare paid<MoneyInput aria-label="Total ride fare" value={bill.fareCents} onChange={fareCents => change({ fareCents })}/></label>
      {bill.rideReceiptTotalCents!=null&&<label className={result.receiptDifference?'voice-needs-review':undefined}>Spoken final total<MoneyInput optional value={bill.rideReceiptTotalCents} onChange={rideReceiptTotalCents=>change({rideReceiptTotalCents})}/></label>}
      </div>{result.receiptDifference!==0&&<p className="notice">Check the difference of {money(Math.abs(result.receiptDifference))} against the total fare.</p>}<p className="muted">Enter the complete amount paid, including any tolls or tip.</p></section>
      <section className="card"><div className="section-heading"><h2><Users size={19}/> Who was in the car?</h2><button className="text-button" disabled={offline} title={offline?"Connect to add friends":undefined} onClick={onAddFriend}><Plus size={16}/> Add a friend</button></div><AddGuest onCreate={onAddGuest} onSelect={id=>setBill(b=>normalizeBill({...b,participants:[...new Set([...b.participants,id])]}))}/><div className={'participant-picker expense-participants '+(!passengers.length?'voice-needs-review':'')}>
        {people.map((p, i) => (
          <button key={p.id} className={`participant-chip ${bill.participants.includes(p.id) ? 'selected' : ''}`}
            aria-pressed={bill.participants.includes(p.id)} onClick={() => toggle(p.id)}>
            <Avatar person={p} index={i} small/>
            <span className="participant-label">
              {p.name}{p.username && <> <small>@{p.username}</small></>}{p.id === user.id ? ' (you)' : ''}
            </span>
            {bill.participants.includes(p.id) && <Check size={15}/>}
          </button>
        ))}
      </div><PayerPicker bill={bill} result={result} people={people} change={change} onProfile={onProfile}/></section>
      <section className="card"><div className="section-heading"><h2>Passengers’ shares</h2><span className="badge">Split equally · {passengers.length} {passengers.length === 1 ? 'person' : 'people'}</span></div>{passengers.map((p, i) => <div className="share-preview" key={p.id}><Avatar person={p} index={i}/><div className="row-description"><strong>{p.name}{p.id === user.id && ' (you)'}</strong><small>{result.balances[p.id] > 0 ? 'Receives ' + money(result.balances[p.id]) : result.balances[p.id] < 0 ? 'Still pays ' + money(-result.balances[p.id]) : 'Already covered'}</small></div><strong>{money(result.shares[p.id]?.total || 0)}</strong></div>)}<p className="footnote">When the fare doesn’t divide exactly, a leftover paisa goes to the first selected passengers. The shares always add up to the fare.</p></section>
    </div><aside className="editor-summary"><section className="card summary-card"><h2>The fare, settled</h2><div className="breakdown"><div><span>Total fare</span><strong>{money(result.total)}</strong></div><div><span>People in the car</span><strong>{passengers.length}</strong></div></div>{validationError && <p className="inline-error">{validationError}</p>}<TransferSummary result={result} people={people}/>{result.complete && <p className="muted" data-testid="ride-to-collect">Total repayments: {money(result.transfers.reduce((sum, t) => sum + t.amount, 0))}</p>}<button className="button primary full" disabled={busy || !!validationError || !result.complete || !receiversReady(result, people)} onClick={() => save(true)}>{busy ? <Loader2 className="spin" size={17}/> : <Send size={17}/>} Send ride shares</button><button className="button full" disabled={busy||!autosave.canSave} onClick={() => save(false)}><Save size={17}/> Save as draft</button><p className="footnote">Each passenger sees who to pay. Each payer sees everyone who owes them money.</p></section></aside></div>
  </>;
}
