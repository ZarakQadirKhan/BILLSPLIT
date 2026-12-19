import React,{useRef,useState} from 'react';
import {ArrowDownLeft,ArrowUpRight} from 'lucide-react';
import {id,money} from '../shared/calculations.js';
import {Avatar,Modal,MoneyInput} from './ui.jsx';
import './record-debt.css';

export default function RecordDebt({people,initialDirection,onClose,onSubmit}){
  const [direction,setDirection]=useState(initialDirection);
  const [personId,setPerson]=useState('');
  const [amountCents,setAmount]=useState(null);
  const [note,setNote]=useState('');
  const [review,setReview]=useState(false);
  const [requestId]=useState(id);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const reviewHeading=useRef(null);
  const friend=people.find(person=>person.id===personId);
  const validAmount=Number.isSafeInteger(amountCents)&&amountCents>0&&amountCents<=10000000000;
  async function submit(event){
    event.preventDefault();
    if(busy||!friend||!validAmount)return;
    setError('');
    if(!review){
      setReview(true);
      return;
    }
    setBusy(true);
    try{await onSubmit({direction,personId,amountCents,note,requestId});}
    catch(err){setError(err.message);}
    finally{setBusy(false);}
  }
  React.useEffect(()=>{if(review)reviewHeading.current?.focus();},[review]);
  const name=friend?.username?`${friend.name} (@${friend.username})`:friend?.name;
  return <Modal title="Record a debt" onClose={()=>!busy&&onClose()}>
    {people.length===0?<p className="muted">Add a friend who has joined Paisay Dou to record a debt.</p>:
      <form className="form-stack record-debt" onSubmit={submit}>
        {review ? <>
          <div className="record-debt-review">
            <Avatar person={friend}/>
            <div><h3 ref={reviewHeading} tabIndex={-1}>{direction==='they_owe'?`${name} owes you`:`You owe ${name}`}</h3><strong>{money(amountCents)}</strong></div>
          </div>
          {note.trim()&&<p className="record-debt-note">{note.trim()}</p>}
          <p className="muted">This adds the debt to both accounts. Your friend will be notified in Paisay Dou.</p>
          {error&&<p className="inline-error" role="alert">{error}</p>}
          <div className="record-debt-actions">
            <button className="button" type="button" disabled={busy} onClick={()=>{setReview(false);setError('');}}>Edit details</button>
            <button className="button primary" type="submit" disabled={busy}>{busy?'Recording…':'Record debt'}</button>
          </div>
        </> : <>
          <fieldset>
            <legend>Who owes whom?</legend>
            <div className="record-debt-directions">
              <label><input type="radio" name="debt-direction" value="they_owe" checked={direction==='they_owe'} onChange={()=>setDirection('they_owe')}/><ArrowDownLeft size={18} aria-hidden="true"/> They owe me</label>
              <label><input type="radio" name="debt-direction" value="i_owe" checked={direction==='i_owe'} onChange={()=>setDirection('i_owe')}/><ArrowUpRight size={18} aria-hidden="true"/> I owe them</label>
            </div>
          </fieldset>
          <label>Friend<select value={personId} onChange={event=>setPerson(event.target.value)} required>
            <option value="">Choose a friend</option>
            {people.map(person=><option key={person.id} value={person.id}>{person.name}{person.username?` (@${person.username})`:''}</option>)}
          </select></label>
          <label>Amount<MoneyInput aria-label="Amount" value={amountCents} onChange={setAmount} min={0.01} max={100000000} optional required/></label>
          <label>Note (optional)<input value={note} onChange={event=>setNote(event.target.value)} maxLength={120} placeholder="e.g. Doomsday ticket"/></label>
          <button className="button primary" type="submit" disabled={!friend||!validAmount}>Review debt</button>
        </>}
      </form>}
  </Modal>;
}
