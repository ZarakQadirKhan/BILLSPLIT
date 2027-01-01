import React,{useEffect,useRef,useState} from 'react';
import {ArrowLeft,Send} from 'lucide-react';
import {calculate,id,money,validateBill} from '../shared/calculations.js';
import {equalAllocations} from '../shared/allocations.js';
import {useDraftAutosave} from './drafts.js';
import {MoneyInput} from './ui.jsx';
import {PayerSelect,receiversReady} from './Payers.jsx';
import ExpenseParticipants from './ExpenseParticipants.jsx';
import './quick-split.css';

// Store a normal bill with one all-inclusive line. Rebuild its allocation
// whenever the selection changes, including after resuming a local draft.
export default function QuickSplit({initial,user,people,onAddGuest,onPersist,onSaved,onClose,flushRef,offline,outings=[]}){
  const [title,setTitle]=useState(initial.title);
  const [amount,setAmount]=useState(initial.items[0]?.unitPriceCents??null);
  const [selected,select]=useState(initial.participants);
  const [payer,setPayer]=useState(initial.paidBy);
  const [lineId]=useState(()=>initial.items[0]?.id||id());
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const sending=useRef(false);
  const members=selected.map(key=>people.find(p=>p.id===key)).filter(Boolean);
  const missing=selected.length-members.length;
  const bill={...initial,title,participants:selected,paidBy:payer,
    tax:{...initial.tax,confirmed:amount!=null},
    items:amount==null?[]:[{id:lineId,name:title.trim()||'Shared expense',quantity:1,
      unitPriceCents:amount,eligible:true,allocations:equalAllocations(1,selected)}]};
  const draft=useDraftAutosave(user.id,bill);
  useEffect(()=>{
    if(!flushRef)return;
    flushRef.current=draft.flush;
    return ()=>{flushRef.current=null;};
  });
  const result=calculate(bill);
  const shares=members.map(p=>result.shares[p.id].total);
  const equal=shares.every(value=>value===shares[0]);
  const ready=amount>0 && title.trim() && selected.length>=2;
  let issue='';
  if(missing) issue='Someone in this draft is unavailable. Review the split before sending.';
  else if(ready){
    try{validateBill(bill);}catch(e){issue=e.message;}
    if(!issue && !receiversReady(result,people))issue='Choose a payer who can receive payments.';
  }
  function toggle(key){
    if(selected.includes(key)){
      if(key===user.id)return;
      select(selected.filter(x=>x!==key));
      if(key===payer)setPayer(user.id);
    }else select([...selected,key]);
  }
  async function send(){
    if(sending.current || !ready || issue || !result.complete)return;
    sending.current=true;
    setBusy(true);
    setError('');
    let saved;
    try{
      saved=await onPersist({...bill,title:title.trim(),_localDraftId:draft.draftId},true);
    }catch(e){
      setError(e.message);
      sending.current=false;
      setBusy(false);
      return;
    }
    // Publication is queued. Never offer a second send after a cleanup failure.
    try{
      await draft.clear();
    }catch{
      setError('Already queued. Check your saved drafts after syncing.');
    }
    await onSaved(saved);
  }
  return <div className="quick-split">
    <section className="card">
      <div className="quick-heading">
        <button type="button" className="text-button" aria-label="Back" onClick={onClose} disabled={busy}><ArrowLeft size={20}/></button>
        <h1>Quick Split</h1>
      </div>
      {initial.outingId&&<strong>{outings.find(o=>o.id===initial.outingId)?.title}</strong>}
      <fieldset disabled={busy}>
        <label>Bill name<input maxLength={120} placeholder="Dinner at Arcadian" value={title} onChange={e=>setTitle(e.target.value)}/></label>
        <label>Total paid, including tax<MoneyInput aria-label="Total paid" optional placeholder="0.00" value={amount} onChange={setAmount}/></label>
        <ExpenseParticipants compact people={people.filter(p=>p.id!==user.id)} userId={user.id} selected={selected}
          onToggle={toggle} onCreate={onAddGuest} onSelect={key=>select(current=>[...new Set([...current,key])])}/>
        {missing>0&&members.some(p=>p.id===user.id)&&<button type="button" className="text-button" onClick={()=>{
          select(members.map(p=>p.id));
          if(!members.some(p=>p.id===payer))setPayer(user.id);
        }}>Remove unavailable people ({missing})</button>}
        <PayerSelect label="Paid by" people={members} value={payer} onChange={setPayer}/>
      </fieldset>
      <div className="quick-summary" aria-live="polite">
        <strong>{missing?'Check participants':selected.length<2?'Choose at least one other person':!amount?'Enter the total':equal?money(shares[0])+' each':'Equal split · rounded to the paisa'}</strong>
        {selected.length>1&&members.map((p,i)=><div key={p.id}><span>{p.id===user.id?'You':p.name}{p.id===payer?' · paid':''}</span>
          {!equal && amount>0 && <strong>{money(shares[i])}</strong>}</div>)}
      </div>
      {offline&&<small>Saved on this device until you reconnect.</small>}
      {(error||issue)&&<p role="alert" className="notice error">{error||issue}</p>}
      <button type="button" className="button primary full" disabled={busy||!ready||!!issue||!result.complete} onClick={send}>
        <Send size={17}/>{busy?'Saving…':offline?'Confirm & send when online':'Confirm & send'}
      </button>
      {draft.message&&<small role="status">{draft.message}</small>}
    </section>
  </div>;
}
