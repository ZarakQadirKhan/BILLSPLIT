import {CREATE_GUEST} from '../shared/guests.js';
import React,{useMemo,useState} from 'react';
import { calculate,money } from '../shared/calculations.js';
import { previewVoiceBill } from '../shared/voice-bill.js';

export default function VoiceReview({review,bill,user,people,onAddGuest,onApply,onDismiss}){
  const [answers,setAnswers]=useState({});
  const [creating,setCreating]=useState(false),[error,setError]=useState('');
  const preview=useMemo(()=>{
    try{return previewVoiceBill(bill,review.proposal,people,user.id,answers,review.original);}
    catch(error){return {error:error.message};}
  },[bill,review,people,user.id,answers]);
  const change=(key,value)=>setAnswers(current=>({...current,[key]:value}));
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
      {preview.controls.map(field=><label key={field.key}>{field.label}
        {field.options?<select value={answers[field.key]||''} disabled={creating} onChange={async e=>{
          const v=e.target.value;
          if(v!==CREATE_GUEST){change(field.key,v);return;}
          setCreating(true);setError('');
          try{const guest=await onAddGuest(field.guestName);change(field.key,guest.id);}
          catch(e){setError(e.message);}finally{setCreating(false);}
        }}>
          <option value="">Choose…</option>{field.options.map(([v,label])=><option key={v} value={v}>{label}</option>)}</select>:
          <input type={field.kind==='text'?'text':'number'} min="0" step="any" value={answers[field.key]??''} onChange={e=>change(field.key,e.target.value)}/>}</label>)}
      <button type="button" className="button primary" disabled={creating||!!preview.needs.length} onClick={()=>onApply(preview.bill)}>Apply to draft</button>
    </>}
    <button type="button" className="text-button" onClick={onDismiss}>Discard suggestion</button>
  </section>;
}
