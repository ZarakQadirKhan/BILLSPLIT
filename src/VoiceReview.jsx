import {request} from './api.js';
import {CREATE_GUEST} from '../shared/guests.js';
import React,{useMemo,useState} from 'react';
import { calculate,money } from '../shared/calculations.js';
import { previewVoiceBill } from '../shared/voice-bill.js';

export default function VoiceReview({review,bill,user,people,onAddGuest,onApply,onDismiss}){
  const [answers,setAnswers]=useState({});
  const [creating,setCreating]=useState(false),[error,setError]=useState('');
  const [newGuest,setNewGuest]=useState(null);
  const preview=useMemo(()=>{
    try{return previewVoiceBill(bill,review.proposal,people.filter(p=>p.guest||!review.eligibleIds||review.eligibleIds.includes(p.id)),user.id,answers,review.original);}
    catch(error){return {error:error.message};}
  },[bill,review,people,user.id,answers]);
  const change=(key,value)=>setAnswers(current=>({...current,[key]:value}));
  async function createGuest() {
    setCreating(true);setError('');
    try {
      const guest=await onAddGuest(newGuest.name.trim());
      change(newGuest.key,guest.id);
      setNewGuest(null);
    } catch(e) {setError(e.message);}
    finally {setCreating(false);}
  }
  function apply(){
    const choices=preview.controls.filter(f=>f.guestName&&people.some(p=>p.id===answers[f.key]))
      .map(f=>({heard:f.guestName,target:answers[f.key]}));
    // Learning is optional. A lost connection must not lose the draft.
    if(choices.length)void request('/participant-aliases',{method:'POST',body:{choices}}).catch(()=>{});
    onApply(preview.bill);
  }
  const result=preview.bill&&calculate(preview.bill);
  return <section className="card voice-review" aria-label="Review voice changes">
    <h2>Review voice changes</h2>
    {review.stale&&<p className="notice">This draft changed during recording. Check these edits against the latest saved version.</p>}
    {error&&<p role="alert">{error}</p>}
    {preview.error?<p role="alert">{preview.error}</p>:<>
      {review.proposal.title&&<p>Bill name · {preview.bill.title}</p>}
      {preview.bill.items.filter(i=>JSON.stringify(i)!==JSON.stringify(bill.items.find(old=>old.id===i.id))).map(i=>
        <div key={i.id}><strong>{i.name||'Unnamed item'}</strong> · {i.quantity??'?'} × {i.priceMissing?'price needed':money(i.unitPriceCents)}
          {i.allocations.map(a=>' · '+(people.find(p=>p.id===a.personId)?.name||'Friend')+' × '+a.quantity).join('')}</div>)}
      {review.proposal.payers&&<p>Paid by {result.payments.map(p=>(people.find(v=>v.id===p.personId)?.name||'Choose payer')+' '+money(p.amountCents)).join(', ')}</p>}
      {review.proposal.discount&&<p>Discount · {money(result.discount)}</p>}
      {review.proposal.tax&&<p>Tax · {money(result.tax)}</p>}
      {['deliveryCents','serviceCents','tipCents'].map((key,i)=>review.proposal[key]!=null&&<p key={key}>{['Delivery','Service','Tip'][i]} · {money(preview.bill[key])}</p>)}
      <strong>Calculated total · {money(result.total)}</strong>
      {result.receiptDifference!==0&&<p className="notice">Spoken total {money(preview.bill.receiptTotalCents)} · difference {money(Math.abs(result.receiptDifference))}</p>}
      {preview.notes.map((text,i)=><p className="notice" key={i}>{text}</p>)}
      {preview.controls.map(field=>field.key.endsWith('/basis')&&field.options?
        <fieldset className="voice-price-choices" key={field.key}>
          <legend>{field.label}</legend>
          {field.options.map(([value,label])=><button key={value} type="button" className="button"
            aria-pressed={answers[field.key]===value} onClick={()=>change(field.key,value)}>{label}</button>)}
        </fieldset>:<React.Fragment key={field.key}><label>{field.label}
        {field.options?<select value={newGuest?.key===field.key?CREATE_GUEST:answers[field.key]||''} disabled={creating} onChange={e=>{
          const v=e.target.value;
          if(v===CREATE_GUEST){setNewGuest({key:field.key,name:field.guestName});return;}
          setNewGuest(null);change(field.key,v);
        }}>
          <option value="">Choose…</option>{field.options.map(([v,label])=><option key={v} value={v}>{label}</option>)}</select>:
          <input type={field.kind==='text'?'text':'number'} min="0" step="any" value={answers[field.key]??''} onChange={e=>change(field.key,e.target.value)}/>}</label>
          {newGuest?.key===field.key&&<div className="guest-form">
            <label>Guest name<input autoFocus maxLength={60} value={newGuest.name} disabled={creating}
              onChange={e=>setNewGuest({...newGuest,name:e.target.value})}/></label>
            <button type="button" className="button" disabled={creating||!newGuest.name.trim()} onClick={createGuest}>Create guest</button>
            <button type="button" className="text-button" disabled={creating} onClick={()=>setNewGuest(null)}>Cancel</button>
          </div>}
        </React.Fragment>)}
      <button type="button" className="button primary" disabled={creating||!!newGuest||!!preview.needs.length} onClick={apply}>Apply to draft</button>
    </>}
    <button type="button" className="text-button" onClick={onDismiss}>Discard suggestion</button>
  </section>;
}
