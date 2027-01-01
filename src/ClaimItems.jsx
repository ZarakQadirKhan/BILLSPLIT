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
function useLive(active,read,apply){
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
    tick();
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
  const [error,refresh]=useLive(true,()=>request('/bills/'+bill.id+'/assignments?version='+(live?.bill.version||0)),setLive);
  const result=calculate(bill);
  const ready=result.unassignedUnits<=1e-6;
  return <section className="claim-dashboard">
    <button className="text-button" onClick={onBack}>← Back</button>
    <h1>{bill.title}</h1>
    <div className="card">
      <div className="claim-line"><strong>{ready?'All items assigned':units(result.unassignedUnits)+' left to assign'}</strong>
        <button className="text-button" onClick={refresh} aria-label="Refresh assignments"><RefreshCw size={18}/></button></div>
      <progress max={bill.items.length} value={bill.items.reduce((n,i)=>n+assignedQuantity(i)/i.quantity,0)}/>
      {error&&<p role="alert">{error}</p>}
      <button className="button primary full" onClick={()=>onEdit(bill)}>{ready?'Review & finalize':'Edit assignments'}</button>
      {user.whatsAppClaims&&<button className="button full" aria-label="Copy WhatsApp bill code" onClick={()=>onCopy('BILL '+bill.claimCode)}>
        <Copy size={16}/> <span>WhatsApp · {bill.claimCode}</span></button>}
    </div>
    <div className="card"><h2>People</h2>
      {bill.participants.map(id=><div className="claim-line" key={id}>
        <span>{person(id).name}<small>{id===user.id?'You':person(id).guest?'Guest':bill.claimedBy.includes(id)?(bill.items.some(i=>i.allocations.some(a=>a.personId===id&&a.quantity>0))?'Confirmed':'No items'):'Awaiting selection'}</small></span>
        <strong>{estimate(result.shares[id].total)}</strong></div>)}
    </div>
    <div className="card"><h2>Assignments</h2>
      {bill.items.map(i=>{
        const left=i.quantity-assignedQuantity(i);
        return <div className="claim-line" key={i.id}><span><strong>{i.name}</strong>
          <small>{i.allocations.filter(a=>a.quantity).map(a=>person(a.personId).name+' × '+units(a.quantity)).join(' · ')}</small></span>
          {left>1e-6?<b>{units(left)} left</b>:<Check aria-label="Assigned" size={18}/>}</div>;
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
  const [choices,setChoices]=useState(new Map());
  const [preview,setPreview]=useState(null);
  const [review,setReview]=useState(false);
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState('');
  const locked=useRef(false);
  const [liveError,reload]=useLive(!saving&&!bill?.confirmed,
    ()=>send(billId,token,'view',{version:bill?.version}),result=>{
      if(locked.current)return;
      if(result.confirmed)onConfirmed?.();
      else if(bill){
        const kept=new Map();
        for(const [id,count] of choices){
          const next=result.items.find(i=>i.id===id),old=bill.items.find(i=>i.id===id);
          if(next&&old?.name===next.name&&old.price===next.price&&count<=next.available+1e-6)kept.set(id,count);
        }
        setChoices(kept);setPreview(null);setReview(false);setError('');
        setNotice(kept.size<choices.size?'An item changed or ran out. Check your remaining choices.':'Availability updated.');
      }
      setBill(result);
    });
  useEffect(()=>{
    if(!choices.size||!bill||bill.confirmed)return;
    const controller=new AbortController();
    const selection={version:bill.version,items:Array.from(choices,([id,quantity])=>({id,quantity}))};
    const timer=setTimeout(async()=>{
      try{
        const result=await send(billId,token,'preview',selection,controller.signal);
        if(controller.signal.aborted)return;
        if(result.confirmed){setBill(result);onConfirmed?.();}
        else setPreview({selection,...result});
      }catch(e){if(!controller.signal.aborted)setError(e.message);}
    },220);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[choices,bill,token,billId]);
  function change(item,quantity){
    const next=new Map(choices);
    if(quantity>1e-6)next.set(item.id,Math.min(quantity,item.available));
    else next.delete(item.id);
    setChoices(next);setError('');setPreview(null);setNotice('');
  }
  async function confirm(){
    if(locked.current)return;
    locked.current=true;setSaving(true);setError('');
    try{
      const selection=preview?.selection||{version:bill.version,items:[],nothing:!bill.selected.length,acceptAssigned:!!bill.selected.length};
      setBill(await send(billId,token,'confirm',selection));onConfirmed?.();
    }catch(e){setError(e.message);setReview(false);}
    finally{locked.current=false;setSaving(false);}
  }
  const share=bill?.confirmed||!choices.size?bill?.share:preview?.share;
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
        <p>{describe(preview?.selected||bill.selected)}</p>
        {!choices.size&&!bill.selected.length&&!!share.fees&&<p>Your estimate includes shared fees. Ask the creator to remove you if needed.</p>}
        <p>Only the creator can make changes after you confirm.</p>
        <button disabled={saving} onClick={()=>setReview(false)}>Change selection</button>
      </section>:<>
      <h2>{bill.items.length?'Choose your items':'All items assigned'}</h2>
      {!!bill.selected.length&&<p>Already assigned to you · {describe(bill.selected)}</p>}
      {notice&&<p role="status">{notice}</p>}
      {bill.items.map(item=>{
        const count=choices.get(item.id)||0;
        return <div className="claim-row" key={item.id} data-selected={count>0}>
          <button className="claim-name" aria-pressed={count>0} onClick={()=>change(item,count?0:1)}>
            <strong>{item.name}</strong><small>{item.price} · {units(item.available)} left</small>
          </button>
          <button disabled={!count} aria-label={'Remove '+item.name} onClick={()=>change(item,count-1)}><Minus size={18}/></button>
          <b>{units(count)}</b>
          <button disabled={count>=item.available-1e-6} aria-label={'Add '+item.name} onClick={()=>change(item,count+1)}><Plus size={18}/></button>
          <Portions item={item} count={count} change={change}/>
        </div>;
      })}</>}
      <section className="claim-total card">
        {error&&<p role="alert">{error}</p>}
        <div aria-live="polite"><strong>Estimated share</strong><strong>{share?estimate(share.total):error?'—':'Calculating…'}</strong></div>
        {share&&!!(share.discount||share.tax||share.fees)&&<small>Items {money(share.items)}
          {!!share.discount&&<> · Discount {money(share.discount)}</>}
          {!!share.tax&&<> · Tax {money(share.tax)}</>}
          {!!share.fees&&<> · Fees {money(share.fees)}</>}
        </small>}
        <button className={'button full '+(review||choices.size?'primary':'')}
          disabled={saving||!!liveError||!!choices.size&&!preview} onClick={review?confirm:()=>setReview(true)}>
          {saving?'Confirming…':review?'Confirm selection':choices.size?'Review my items':bill.selected.length?'Review assigned items':'I didn’t order anything'}</button>
      </section>
    </>}
  </section>;
}
