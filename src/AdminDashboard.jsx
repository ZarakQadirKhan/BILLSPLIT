import React,{useEffect,useState} from 'react';
import AdminProfilePhotos from './AdminProfilePhotos.jsx';
import {request} from './api.js';
import {money} from '../shared/calculations.js';

const names={eligible:'Eligible',accepted:'Accepted by Gateway',delivered:'Delivered',pending:'Awaiting confirmation',dispatching:'Handed to relay'};
const title=s=>names[s]||s.charAt(0).toUpperCase()+s.slice(1);
export default function AdminDashboard({onUpdated}){
  const [ledger,setLedger]=useState(null),[q,search]=useState(''),[status,setStatus]=useState(''),[payment,setPayment]=useState(''),[page,setPage]=useState(0);
  const [pairPage,setPairPage]=useState(0);
  const [batch,setBatch]=useState(null),[history,setHistory]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [showPhotos,setShowPhotos]=useState(false);
  const recent=async()=>setHistory(await request('/admin/history'));
  useEffect(()=>{let active=true;const timer=setTimeout(async()=>{
    try{const query=new URLSearchParams({q,status,payment,page,pairPage});const data=await request('/admin/ledger?'+query);if(active){setLedger(data);setError('');}}
    catch(e){if(active){setLedger(null);setError(e.message);}}
  },200);return()=>{active=false;clearTimeout(timer);};},[q,status,payment,page,pairPage]);
  useEffect(()=>{recent().catch(e=>setError(e.message));},[]);
  async function load(path,method='GET'){
    if(busy)return;
    setBusy(true);setError('');
    try{setBatch(await request('/admin/'+path,{method}));await recent();}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <div className="editor-main"><h1>Admin dashboard</h1>{error&&<p role="alert" className="notice">{error}</p>}
    <section className="card"><h2>WhatsApp payment reminders</h2>
      <button className="button primary" disabled={busy} onClick={()=>load('preview','POST')}>Send WhatsApp reminders</button>
      {batch&&<div aria-live="polite"><h3>{batch.status==='preview'?'Review before sending':'Batch results'}</h3>
        <p>{Object.entries(batch.counts).filter(([k,v])=>v||batch.status==='confirmed'&&['accepted','delivered','failed','skipped','uncertain'].includes(k)).map(([k,v])=>title(k)+' '+v).join(' · ')}</p>
        {batch.rows.map((r,i)=><p key={i}><strong>{r.name}</strong> · {money(r.total)} payable · {title(r.status)}{r.reason&&' — '+r.reason}</p>)}
        {batch.status==='preview'?<button className="button primary" disabled={busy||!batch.counts.eligible} onClick={()=>load('batches/'+batch.id+'/confirm','POST')}>Confirm and queue {batch.counts.eligible} reminders</button>:
          <><small>Gateway acceptance records submission. Delivery receipts are unavailable on this relay.</small>
          <button className="button" disabled={busy} onClick={()=>load('batches/'+batch.id)}>Refresh results</button></>}
      </div>}
      {!!history?.batches.length&&<details><summary>Previous batches</summary>{history.batches.map(b=><button className="button" key={b.id} disabled={busy} onClick={()=>load('batches/'+b.id)}>{new Date(b.createdAt).toLocaleString()}</button>)}</details>}
    </section>
    <details className="card" onToggle={e=>{if(e.currentTarget.open)setShowPhotos(true);}}><summary>Manage profile pictures</summary>
      {showPhotos&&<AdminProfilePhotos onSaved={async()=>{await onUpdated?.();await recent();}}/>}
    </details>
    <section className="card"><h2>Bills and repayments</h2>
      <label>Search by bill, person or date<input value={q} onChange={e=>{search(e.target.value);setPage(0);setPairPage(0);}}/></label>
      <div className="form-grid"><label>Bill status<select value={status} onChange={e=>{setStatus(e.target.value);setPage(0);setPairPage(0);}}><option value="">All</option><option>draft</option><option>published</option></select></label>
      <label>Payment state<select value={payment} onChange={e=>{setPayment(e.target.value);setPage(0);setPairPage(0);}}><option value="">All</option>{['payable','pending','settled'].map(k=><option key={k} value={k}>{title(k)}</option>)}</select></label></div>
      {ledger&&<><h3>Balances across matching bills</h3>
        {ledger.balances.map((p,i)=><p key={i}><strong>{p.from} → {p.to}</strong><br/>Payable {money(p.payable)} · Awaiting confirmation {money(p.pending)} · Settled {money(p.settled)} (including {money(p.offset)} by Smart Offset)</p>)}
        {!ledger.balanceCount&&<p>No recorded debts for these filters.</p>}
        {ledger.balanceCount>25&&<><button className="button" disabled={!pairPage} onClick={()=>setPairPage(pairPage-1)}>Previous balances</button> <button className="button" disabled={(pairPage+1)*25>=ledger.balanceCount} onClick={()=>setPairPage(pairPage+1)}>Next balances</button></>}
        <h3>{ledger.count} bills</h3>{ledger.bills.map(b=><details key={b.id}><summary><strong>{b.title}</strong> · {money(b.total)} · {title(b.state)}</summary>
        <p>{b.date} · {title(b.status)} · Created by {b.creator}</p><p>Participants · {b.participants.join(', ')}</p>
        <p>Payable {money(b.payable)} · Awaiting confirmation {money(b.pending)} · Settled {money(b.settled)} (including {money(b.offset)} by Smart Offset)</p>
        {b.debts.map((d,i)=><p key={i}><strong>{d.from} → {d.to}</strong><br/>Payable {money(d.payable)} · Pending {money(d.pending)} · Settled {money(d.settled)} · Offset {money(d.offset)}</p>)}</details>)}
        <button className="button" disabled={!page} onClick={()=>setPage(page-1)}>Previous</button> <button className="button" disabled={(page+1)*25>=ledger.count} onClick={()=>setPage(page+1)}>Next</button></>}
    </section>
    <details className="card"><summary>Recent admin activity</summary>{history?.audit.map((a,i)=><p key={i}>{new Date(a.at).toLocaleString()} · {a.actor} · {a.action} {a.operation} {a.reason}{a.subject && ' · Account '+a.subject}</p>)}</details>
  </div>;
}
