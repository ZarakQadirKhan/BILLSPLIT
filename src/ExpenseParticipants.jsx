import React,{useRef,useState} from 'react';
import {Check, Plus, Search} from 'lucide-react';
import {Avatar,ParticipantName} from './Avatar.jsx';

export default function ExpenseParticipants({people,userId,selected,onToggle,onCreate,onSelect,needsReview,compact=false}){
  const [expanded,expand]=useState(false);
  const [query,setQuery]=useState('');
  const [open,setOpen]=useState(false),[name,setName]=useState(''),[error,setError]=useState('');
  const working=useRef(false);
  const search=query.trim().replace(/^@/,'').toLowerCase();
  const matches=people.filter(p=>[p.rawName||p.name,p.username].some(value=>value?.toLowerCase().includes(search)));
  const visible=compact&&!search&&!expanded ? matches.filter((p,i)=>i<4||selected.includes(p.id)) : matches;
  const duplicates=new Set();
  if(compact){
    const seen=new Set();
    for(const p of people){
      const name=p.name.toLowerCase();
      if(seen.has(name))duplicates.add(name);
      seen.add(name);
    }
  }
  async function add(){
    if(working.current)return;
    working.current=true;
    try{const p=await onCreate(name);onSelect(p.id);setQuery('');setName('');setOpen(false);setError('');}
    catch(e){setError(e.message);}finally{working.current=false;}
  }
  return <>
    {compact&&<div className="section-heading">
      <h2>Split with</h2>
      {!search&&(visible.length<matches.length||expanded)&&<button type="button" className="text-button" onClick={()=>expand(!expanded)} aria-expanded={expanded}>{expanded?'Show fewer':'Show all '+matches.length}</button>}
    </div>}
    <div className="participant-actions">
      <div className="participant-search">
        <Search size={16} aria-hidden="true"/>
        <input type="search" aria-label="Search friends" placeholder="Search friends" value={query}
          onChange={e=>setQuery(e.target.value)} autoCapitalize="none" spellCheck={false}/>
      </div>
      <button type="button" className="button" aria-expanded={open} onClick={()=>setOpen(!open)}>
        <Plus size={16} aria-hidden="true"/> Add guest
      </button>
    </div>
    {open&&<div className="guest-form"><label>Guest name<input autoFocus maxLength={60} value={name} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void add();}}}/></label>
    <button type="button" className="button" disabled={!name.trim()} onClick={add}>Add to this bill</button>
    <button type="button" className="text-button" onClick={()=>setOpen(false)}>Cancel</button>
    <small>Saved for your future bills. Guests receive no messages.</small>{error&&<p role="alert">{error}</p>}</div>}
    <div className={`participant-picker expense-participants${needsReview?' voice-needs-review':''}`}>
      {visible.map((p,index)=>{
        const checked=selected.includes(p.id);
        return <button key={p.id} type="button" className={`participant-chip${checked?' selected':''}`}
          aria-label={p.guest?p.name:undefined} aria-pressed={checked} onClick={()=>{onToggle(p.id);if(compact)setQuery('');}}>
          <Avatar person={p} index={index} small/>
          <span className="participant-label">
            <ParticipantName person={p}/>{p.id===userId?' (you)':''}{p.username&&(!compact||expanded||search||duplicates.has(p.name.toLowerCase()))&&<> <small>@{p.username}</small></>}
          </span>
          {checked&&<Check size={15}/>}
        </button>;
      })}
    </div>
    {search&&!matches.length&&<p className="muted" role="status">No matching friends or guests.</p>}
  </>;
}
