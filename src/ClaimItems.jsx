import React,{useEffect,useRef,useState} from 'react';
import {Check,Minus,Plus,RefreshCw,Copy,ChevronRight} from 'lucide-react';
import {calculate,money} from '../shared/calculations.js';
import {assignedQuantity} from '../shared/allocations.js';
import {request} from './api.js';
import './claim-items.css';

const portions=[[.5,'½'],[1/3,'⅓'],[.25,'¼'],[2/3,'⅔'],[.75,'¾']];
function units(n){
  const whole=Math.floor(n),part=portions.find(([v])=>Math.abs(n-whole-v)<1e-6);
  return part?(whole?whole+' ':'')+part[1]:Number(n.toFixed(6));
}
const estimate=amount=>amount<0?'Pending review':money(amount);
const describe=items=>items.map(i=>units(i.quantity)+' × '+i.name).join(', ')||'No items';

// One small version check at a time, only while this view is visible.
function useLive(active,read,apply,delayNext){
  const latest=useRef();
  latest.current={read,apply};
  const [error,setError]=useState('');
  const [revision,reload]=useState(0);
  useEffect(()=>{
    if(!active)return;
    let stopped=false,running=false,timer;
    async function tick(){
      clearTimeout(timer);
      if(stopped||running||document.hidden)return;
      running=true;
      try{
        const data=await latest.current.read();
        if(!stopped){
          if(!data.unchanged)latest.current.apply(data);
          setError('');
        }
      }catch(e){
        if(!stopped)setError(e.message);
        if([401,404,410].includes(e.status))stopped=true;
      }
      finally{
        running=false;
        if(!stopped)timer=setTimeout(tick,4000);
      }
    }
    if(delayNext?.current){
      delayNext.current=false;
      timer=setTimeout(tick,4000);
    }else tick();
    document.addEventListener('visibilitychange',tick);
    return ()=>{stopped=true;clearTimeout(timer);document.removeEventListener('visibilitychange',tick);};
  },[active,revision]);
  return [error,()=>reload(n=>n+1)];
}

export function Invitations({sessions,onOpen}){
  if(!sessions?.length)return null;
  return <div className="claim-invites">{sessions.map(s=>
    <button key={s.id} className="card" onClick={()=>onOpen(s.id)}>
      <span><small>{s.confirmed?'Awaiting finalization':'Choose your items'}</small><strong>{s.title}</strong></span>
      <ChevronRight size={20}/>
    </button>)}</div>;
}

export function ClaimDashboard({initial,user,person,onEdit,onCopy,onDiscard,onBack}){
  const [live,setLive]=useState(null);
  const bill=live?.bill.version>=initial.version?live.bill:initial;
  const [releaseError,setReleaseError]=useState('');
  const path='/bills/'+bill.id+'/assignments';
  const [error,refresh]=useLive(true,()=>request(path+'?version='+(live?.bill.version||0)+'&stamp='+(live?.stamp||'')),
    update=>setLive(old=>update.bill?update:{...old,...update}));
  const holds=live?.holds||[];
  async function release(hold){
    try{
      setReleaseError('');
      await request(path+'/release',{method:'POST',body:{holdId:hold.id}});
    }catch(e){setReleaseError(e.message);}
    refresh();
  }
  const result=calculate(bill);
  const ready=result.unassignedUnits<=1e-6;
  return <section className="claim-dashboard">
    <button className="text-button" onClick={onBack}>← Back</button>
    <h1>{bill.title}</h1>
    <div className="card">
      <div className="claim-line"><strong>{ready?'All items assigned':units(result.unassignedUnits)+' left to assign'}</strong>
        <button className="text-button" onClick={refresh} aria-label="Refresh assignments"><RefreshCw size={18}/></button></div>
      <progress max={bill.items.length} value={bill.items.reduce((n,i)=>n+assignedQuantity(i)/i.quantity,0)}/>
      {(error||releaseError)&&<p role="alert">{error||releaseError}</p>}
      <button className="button primary full" onClick={()=>onEdit(bill)}>{ready?'Review & finalize':'Edit assignments'}</button>
      {user.whatsAppClaims&&<button className="button full" aria-label="Copy WhatsApp bill code" onClick={()=>onCopy('BILL '+bill.claimCode)}>
        <Copy size={16}/> <span>WhatsApp · {bill.claimCode}</span></button>}
    </div>
    <div className="card"><h2>People</h2>
      {bill.participants.map(id=>{
        const hold=holds.find(h=>h.user===id);
        return <div className="claim-line" key={id}>
        <span>{person(id).name}<small>{hold?'Selecting items':id===user.id?'You':person(id).guest?'Guest':bill.claimedBy.includes(id)?(bill.items.some(i=>i.allocations.some(a=>a.personId===id&&a.quantity>0))?'Confirmed':'No items'):'Awaiting selection'}</small></span>
        {hold?<button className="text-button" onClick={()=>release(hold)}>Release</button>:<strong>{estimate(result.shares[id].total)}</strong>}</div>;
      })}
    </div>
    <div className="card"><h2>Assignments</h2>
      {bill.items.map(i=>{
        const held=holds.flatMap(h=>h.items.filter(p=>p.id===i.id).map(p=>({...p,user:h.user})));
        const left=i.quantity-assignedQuantity(i)-held.reduce((sum,p)=>sum+p.quantity,0);
        return <div className="claim-line" key={i.id}><span><strong>{i.name}</strong>
          <small>{i.allocations.filter(a=>a.quantity).map(a=>person(a.personId).name+' × '+units(a.quantity)).join(' · ')}</small>
          {held.map(p=><small key={p.user}>Reserved · {person(p.user).name} × {units(p.quantity)}</small>)}</span>
          {left>1e-6?<b>{units(left)} left</b>:held.length?<b>Reserved</b>:<Check aria-label="Assigned" size={18}/>}</div>;
      })}
    </div>
    {!!live?.history.length&&<details className="card"><summary>Recent changes</summary>
      {live.history.map((event,i)=><div key={i}><small>{new Date(event.created_at).toLocaleString()}</small>
        {event.assignmentChanges.map(c=><p key={c.user}><strong>{person(c.user).name}</strong> · {describe(c.before)} → {describe(c.after)}</p>)}</div>)}
    </details>}
    <button className="text-button" onClick={()=>onDiscard(bill)}>Discard draft</button>
  </section>;
}

async function send(billId,token,action,selection,signal){
  const body={action,...selection};
  if(billId)return request('/bills/'+billId+'/items',{method:'POST',body,signal});
  const response=await fetch('/api/claim-items',{
    method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',
    credentials:'omit',referrerPolicy:'no-referrer',signal:signal||AbortSignal.timeout(12000),
    body:JSON.stringify({token,...body})
  });
  const data=await response.json();
  if(!response.ok)throw Object.assign(Error(data.error||'Could not load this bill.'),{status:response.status});
  return data;
}

function Portions({item,count,change}){
  const [value,setValue]=useState('');
  const parts=value.trim().split('/').map(Number);
  const custom=parts.length===1?parts[0]:parts.length===2?parts[0]/parts[1]:0;
  return <details className="portions">
    <summary>Choose portion</summary>
    <div>{portions.slice(0,3).map(([v,label])=><button key={label} disabled={v>item.available+1e-6}
      aria-pressed={Math.abs(v-count)<1e-6} onClick={()=>change(item,v)}>{label}</button>)}
      <input aria-label={'Custom portion of '+item.name} placeholder="1.5 or 2/3" value={value} onChange={e=>setValue(e.target.value)}/>
      <button disabled={!(custom>1e-6&&custom<=item.available+1e-6)} onClick={()=>change(item,custom)}>Set</button>
    </div>
  </details>;
}

export default function ClaimItems({token,billId,onBack,onConfirmed}){
  const [bill,setBill]=useState(null);
  const [review,setReview]=useState(false);
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState('');
  const [seconds,setSeconds]=useState(0);
  const locked=useRef(false);
  const delayNext=useRef(false);
  const hold=bill?.reservation;
  const choices=new Map(hold?.items.map(i=>[i.id,i.quantity]));
  const share=bill?.share;

  function apply(result){
    if(result.confirmed)onConfirmed?.();
    const ms=result.reservation?.ms||0;
    setSeconds(Math.ceil(ms/1000));
    setBill({...result,deadline:Date.now()+ms});
  }
  const [liveError,reload]=useLive(!saving&&!bill?.confirmed,
    ()=>send(billId,token,'view',{version:bill?.version,stamp:bill?.stamp}),result=>{
      if(locked.current)return;
      if(bill&&(hold?.id!==result.reservation?.id||bill.version!==result.version)){
        setReview(false);
        setNotice(hold&&!result.reservation?'Reservation ended. Choose from the available items.':'Availability updated. Check your selection.');
      }
      apply(result);
    },delayNext);
  useEffect(()=>{
    if(!hold)return;
    const timer=setInterval(()=>{
      const left=Math.max(0,Math.ceil((bill.deadline-Date.now())/1000));
      setSeconds(left);
      if(!left){
        clearInterval(timer);setReview(false);reload();
      }
    },500);
    return ()=>clearInterval(timer);
  },[bill]);

  async function update(action,items=[]){
    if(locked.current)return;
    locked.current=true;setSaving(true);setError('');setNotice('');
    try{
      const selection={version:bill.version,holdId:hold?.id,items,
        nothing:!bill.selected.length,acceptAssigned:!!bill.selected.length};
      const result=await send(billId,token,action,selection);
      delayNext.current=!liveError;
      apply(result);
      if(action==='cancel')setReview(false);
    }catch(e){delayNext.current=false;setError(e.message);setReview(false);}
    finally{locked.current=false;setSaving(false);}
  }
  function change(item,quantity){
    if(locked.current||!item.available)return;
    const next=new Map(choices);
    if(quantity>1e-6)next.set(item.id,Math.min(quantity,item.available));
    else next.delete(item.id);
    update(next.size?'reserve':'cancel',Array.from(next,([id,quantity])=>({id,quantity})));
  }
  return <section className="claim-items">
    <header>{onBack?<button onClick={onBack}>← Back</button>:<strong>Paisay Dou</strong>}
      {!bill?.confirmed&&<button disabled={saving} onClick={reload}><RefreshCw size={15}/> Refresh</button>}</header>
    {bill&&<h1>{bill.title}</h1>}
    {!bill&&!liveError&&<p role="status">Loading available items…</p>}
    {liveError&&<p role="alert">{liveError}</p>}
    {bill?.confirmed?<section className="card">
      <h2><Check size={21}/> Selection confirmed</h2>
      <p>{describe(bill.selected)}</p>
      <strong>Estimated share · {estimate(share.total)}</strong>
      <p>Only the creator can change your selection. Your final share will appear {token?'on WhatsApp':'in Bills'} after review.</p>
    </section>:bill&&<>
      {review?<section className="card">
        <h2>Review your selection</h2>
        <p>{describe(hold?.selected||bill.selected)}</p>
        {!choices.size&&!bill.selected.length&&!!share.fees&&<p>Your estimate includes shared fees. Ask the creator to remove you if needed.</p>}
        <p>Only the creator can make changes after you confirm.</p>
        <button disabled={saving} onClick={()=>setReview(false)}>Change selection</button>
      </section>:<>
      <h2>{bill.items.length?'Choose your items':'All items assigned'}</h2>
      {!!bill.selected.length&&<p>Already assigned to you · {describe(bill.selected)}</p>}
      {notice&&<p role="status">{notice}</p>}
      <fieldset className="claim-options" disabled={saving}>
      {bill.items.map(item=>{
        const count=choices.get(item.id)||0;
        return <div className="claim-row" key={item.id} data-selected={count>0}>
          <button className="claim-name" disabled={!item.available} aria-pressed={count>0} onClick={()=>change(item,count?0:1)}>
            <strong>{item.name}</strong><small>{item.price} · {item.available?units(item.available)+' available':'Reserved'}{item.available>0&&item.reserved>1e-6?' · '+units(item.reserved)+' reserved':''}</small>
          </button>
          <button disabled={!count} aria-label={'Remove '+item.name} onClick={()=>change(item,count-1)}><Minus size={18}/></button>
          <b>{units(count)}</b>
          <button disabled={count>=item.available-1e-6} aria-label={'Add '+item.name} onClick={()=>change(item,count+1)}><Plus size={18}/></button>
          {item.available>0&&<Portions item={item} count={count} change={change}/>}
        </div>;
      })}</fieldset></>}
      <section className="claim-total card" aria-busy={saving}>
        {hold&&<div className="hold-time" data-urgent={seconds<=15}>
          <span role="timer">Reserved · {Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</span>
          <button disabled={saving} onClick={()=>update('cancel')}>Cancel</button>
        </div>}
        {hold&&seconds<=15&&<small role="alert">Reservation ending. Confirm now or adjust your selection.</small>}
        {error&&<p role="alert">{error}</p>}
        <div aria-live="polite"><strong>Estimated share</strong><strong>{share?estimate(share.total):error?'—':'Calculating…'}</strong></div>
        {share&&!!(share.discount||share.tax||share.fees)&&<small>Items {money(share.items)}
          {!!share.discount&&<> · Discount {money(share.discount)}</>}
          {!!share.tax&&<> · Tax {money(share.tax)}</>}
          {!!share.fees&&<> · Fees {money(share.fees)}</>}
        </small>}
        <button className={'button full '+(review||choices.size?'primary':'')}
          disabled={saving||!!liveError||!!hold&&!seconds} onClick={review?()=>update('confirm',hold?.items):()=>setReview(true)}>
          {saving?'Saving…':review?'Confirm selection':choices.size?'Review my items':bill.selected.length?'Review assigned items':'I didn’t order anything'}</button>
      </section>
    </>}
  </section>;
}
