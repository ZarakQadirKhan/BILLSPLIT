import React,{useRef,useState} from 'react';
import {Plus, UserPlus} from 'lucide-react';

export default function AddGuest({onCreate,onSelect,onAddFriend,offline}){
  const [open,setOpen]=useState(false),[name,setName]=useState(''),[error,setError]=useState('');
  const working=useRef(false);
  async function add(){
    if(working.current)return;
    working.current=true;
    try{const p=await onCreate(name);onSelect(p.id);setName('');setOpen(false);setError('');}
    catch(e){setError(e.message);}finally{working.current=false;}
  }
  return <>
    <div className="participant-actions">
      <button type="button" className="button" disabled={offline} title={offline?"Connect to add friends":undefined} onClick={onAddFriend}>
        <UserPlus size={16} aria-hidden="true"/> Add a friend
      </button>
      <button type="button" className="button" aria-expanded={open} onClick={()=>setOpen(!open)}>
        <Plus size={16} aria-hidden="true"/> Add guest
      </button>
    </div>
    {open&&<div className="guest-form"><label>Guest name<input autoFocus maxLength={60} value={name} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void add();}}}/></label>
    <button type="button" className="button" disabled={!name.trim()} onClick={add}>Add to this bill</button>
    <button type="button" className="text-button" onClick={()=>setOpen(false)}>Cancel</button>
    <small>Saved for your future bills. Guests receive no messages.</small>{error&&<p role="alert">{error}</p>}</div>}
  </>;
}
