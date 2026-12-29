import {diagnostics} from './offline/connection.js';
import {Receipt,Users,MessageCircle,History,BellRing} from 'lucide-react';
import React,{useEffect,useState} from 'react';
import AdminProfiles from './AdminProfiles.jsx';
import {request} from './api.js';
import {money} from '../shared/calculations.js';
import './admin-dashboard.css';

const names={eligible:'Eligible',accepted:'Accepted by Gateway',delivered:'Delivered',pending:'Awaiting confirmation',dispatching:'Handed to relay'};
const title=s=>names[s]||s.charAt(0).toUpperCase()+s.slice(1);
function BillCard({bill}) {
  const settled=bill.status==='published' && bill.state==='settled';
  return <details className={`admin-bill ${settled?'admin-bill-settled':''}`}>
    <summary>
      <span className="admin-bill-title">{bill.title}{bill.status==='cancelled'?' · Cancelled':''}</span>
      <strong className="admin-bill-total">{money(bill.total)}</strong>
      {settled&&<span className="admin-sr-only">Fully settled</span>}
    </summary>
    <div className="admin-bill-body">
      <p className="muted">{[bill.date,`Created by ${bill.creator}`].filter(Boolean).join(' · ')}</p>
      {bill.status==='draft' ? <p>Draft · No repayments yet.</p> :
       !bill.debts.length ? <p>No repayments required.</p> :
       <ul className="admin-debts" aria-label="Repayments">{bill.debts.map((debt,i)=>{
        const cleared=!debt.pending&&!debt.payable;
        const status=cleared ? (debt.offset?'Settled':'Paid') : debt.pending ? 'Awaiting confirmation' : debt.settled ? 'Partially settled' : 'Unpaid';
        const paid=debt.settled-debt.offset;
        return <li key={i}>
          <div className="admin-debt-heading"><strong>{debt.from} → {debt.to}</strong>
            <span className={`admin-debt-status ${cleared?'admin-debt-paid':''}`}>{status}</span></div>
          <dl>
            <div><dt>Original amount</dt><dd>{money(debt.amount)}</dd></div>
            <div><dt>Paid</dt><dd>{money(paid)}</dd></div>
            <div><dt>Still due</dt><dd>{money(debt.payable)}</dd></div>
            {debt.pending>0&&<div><dt>Awaiting confirmation</dt><dd>{money(debt.pending)}</dd></div>}
            {debt.offset>0&&<div><dt>Settled by Smart Offset</dt><dd>{money(debt.offset)}</dd></div>}
          </dl>
        </li>;
      })}</ul>}
    </div>
  </details>;
}
function TestNotifications(){
  const [preview,setPreview]=useState(null), [busy,setBusy]=useState(false), [message,setMessage]=useState('');
  async function test(send){
    if(busy)return;
    setBusy(true);
    setMessage('');
    try{
      if(!send){
        const data=await request('/admin/push-test');
        if(data.devices)setPreview(data);
        else setMessage('No devices have phone alerts enabled.');
        return;
      }
      const result=await request('/admin/push-test',{method:'POST',body:{confirm:true,audience:preview.audience},
        signal:AbortSignal.timeout(60000)});
      setMessage(`Push services accepted ${result.accepted} of ${result.devices} alerts. Expired subscriptions · ${result.expired}. Failed · ${result.failed}. Check your phone to confirm delivery.`);
    }catch(error){
      setMessage(send && error.network?'Connection interrupted. Some alerts may have been sent. Check your phone before retrying.':error.message);
    }finally{
      if(send)setPreview(null);
      setBusy(false);
    }
  }
  return <section className="card admin-push-test">
    <h2><BellRing size={21} aria-hidden="true"/>Test push notifications</h2>
    <p className="muted">Send a test to everyone with phone alerts enabled. Each device gets one notification. No balances change.</p>
    {preview ? <>
      <div className="admin-push-preview" aria-live="polite">
        <strong>{preview.people} {preview.people===1?'person':'people'} · {preview.devices} {preview.devices===1?'device':'devices'}</strong>
        <span>Paisay Dou · Test notification</span>
      </div>
      <div className="admin-reminder-actions">
        <button className="button primary" disabled={busy} onClick={()=>test(true)}>{busy?'Sending…':'Send test to everyone'}</button>
        <button className="button" disabled={busy} onClick={()=>setPreview(null)}>Cancel</button>
      </div>
    </> : <button className="button full" disabled={busy} onClick={()=>test(false)}>{busy?'Checking…':'Preview test notification'}</button>}
    {message && <p role="status">{message}</p>}
  </section>;
}

function SyncDiagnostics(){
  const d=diagnostics();
  return <details className="card admin-sync">
    <summary>Connection diagnostics</summary>
    <p className="muted">This device · {d.attempts} recent sync attempts since opening the app</p>
    <dl>{[
      ['Average response time',d.connect],['Average sync time',d.sync],
      ['Average ledger database time',d.database],['Failed syncs',d.failed],
      ['Last successful sync',d.last?new Date(d.last).toLocaleString():'—'],
      ['Last failure',d.reason||'None']
    ].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
  </details>;
}

export default function AdminDashboard({onUpdated}){
  const [ledger,setLedger]=useState(null),[q,search]=useState(''),[status,setStatus]=useState(''),[payment,setPayment]=useState(''),[page,setPage]=useState(0);
  const [pairPage,setPairPage]=useState(0);
  const [batch,setBatch]=useState(null),[history,setHistory]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [recipients,setRecipients]=useState(null),[selected,setSelected]=useState(new Set());
  const [section,setSection]=useState('Bills');
  const [ledgerRevision,setLedgerRevision]=useState(0);
  const recent=async()=>setHistory(await request('/admin/history'));
  useEffect(()=>{let active=true;const timer=setTimeout(async()=>{
    try{const query=new URLSearchParams({q,status,payment,page,pairPage});const data=await request('/admin/ledger?'+query);if(active)setLedger(data);}
    catch(e){if(active){setLedger(null);setError(e.message);}}
  },200);return()=>{active=false;clearTimeout(timer);};},[q,status,payment,page,pairPage,ledgerRevision]);
  useEffect(()=>{
    if(section==='Activity'||section==='Reminders')recent().catch(e=>setError(e.message));
  },[section]);
  async function load(path,method='GET',body){
    if(busy)return;
    setBusy(true);setError('');
    try{
      if(path==='preview')setBatch(null);
      setBatch(await request('/admin/'+path,{method,body}));
      setRecipients(null);
      if(path!=='preview')await recent();
    }
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  async function chooseRecipients(){
    if(busy)return;
    setBusy(true);setError('');setBatch(null);setSelected(new Set());
    setRecipients(null);
    try{setRecipients((await request('/admin/reminder-recipients')).rows);}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  function toggleRecipient(id){
    setSelected(current=>{
      const next=new Set(current);
      if(next.has(id))next.delete(id);else next.add(id);
      return next;
    });
  }
  return <div className="admin-dashboard"><h1>Admin dashboard</h1>
    <SyncDiagnostics/>
    <nav className="admin-tabs" aria-label="Dashboard sections">
      {Object.entries({Bills:Receipt,People:Users,Reminders:MessageCircle,Activity:History}).map(([name,Icon])=>
        <button key={name} aria-pressed={section===name} onClick={()=>{setSection(name);setError('');}}><Icon size={20}/>{name}</button>)}
    </nav>
    {error&&<p role="alert" className="notice">{error}</p>}
    {section==='Reminders'&&<div className="admin-reminders">
      <TestNotifications/>
      <section className="card"><h2><MessageCircle size={21} aria-hidden="true"/>WhatsApp payment reminders</h2>
      <div className="admin-reminder-actions">
        <button className="button" disabled={busy} onClick={chooseRecipients}>Select people</button>
        <button className="button primary" disabled={busy} onClick={()=>load('preview','POST',{})}>Remind everyone</button>
      </div>
      {recipients&&<fieldset className="admin-recipient-picker"><legend>Who should receive a reminder?</legend>
        {recipients.length ? recipients.map(r=><label className="admin-recipient" key={r.user}>
          <input type="checkbox" checked={selected.has(r.user)} disabled={busy||!!r.reason} onChange={()=>toggleRecipient(r.user)}/>
          <span><strong>{r.name}</strong><small>{money(r.total)} due{r.reason&&` · ${r.reason}`}</small></span>
        </label>) : <p>Nobody has money due right now.</p>}
        <button type="button" className="button primary" disabled={busy||!selected.size}
          onClick={()=>load('preview','POST',{recipients:[...selected]})}>Review selected reminders</button>
      </fieldset>}
      {batch&&<div aria-live="polite"><h3>{batch.status==='preview'?'Review before sending':'Batch results'}</h3>
        <p>{Object.entries(batch.counts).filter(([k,v])=>v||batch.status==='confirmed'&&['accepted','delivered','failed','skipped','uncertain'].includes(k)).map(([k,v])=>title(k)+' '+v).join(' · ')}</p>
        {batch.rows.filter(r=>r.status!=='skipped'||batch.status==='confirmed').map((r,i)=><p key={r.user??i}><strong>{r.name}</strong> · {money(r.total)} payable · {title(r.status)}{r.reason&&' · '+r.reason}</p>)}
        {batch.status==='preview'&&batch.counts.skipped>0&&<details><summary>Skipped recipients ({batch.counts.skipped})</summary>
          {batch.rows.filter(r=>r.status==='skipped').map((r,i)=><p key={r.user??i}><strong>{r.name}</strong> · {r.reason}</p>)}
        </details>}
        {batch.status==='preview'?<button className="button primary" disabled={busy||!batch.counts.eligible} onClick={()=>load('batches/'+batch.id+'/confirm','POST')}>Confirm and queue {batch.counts.eligible} reminders</button>:
          <><small>Gateway acceptance records submission. Delivery receipts are unavailable on this relay.</small>
          <button className="button" disabled={busy} onClick={()=>load('batches/'+batch.id)}>Refresh results</button></>}
      </div>}
      {!!history?.batches.length&&<details><summary>Previous batches</summary>{history.batches.map(b=><button className="button" key={b.id} disabled={busy} onClick={()=>load('batches/'+b.id)}>{new Date(b.createdAt).toLocaleString()}</button>)}</details>}
      </section>
    </div>}
    {section==='People'&&<section className="card"><h2>Manage user profiles</h2>
      <AdminProfiles onSaved={async()=>{
        setLedgerRevision(n=>n+1);
        try {await Promise.all([onUpdated?.(),recent()]);}
        catch(e){setError(e.message);}
      }}/>
    </section>}
    {section==='Bills'&&<section className="card"><h2>Bills and repayments</h2>
      <label>Search by bill, person or date<input value={q} onChange={e=>{search(e.target.value);setPage(0);setPairPage(0);}}/></label>
      <div className="form-grid"><label>Bill status<select value={status} onChange={e=>{setStatus(e.target.value);setPage(0);setPairPage(0);}}><option value="">All</option><option>draft</option><option>published</option><option>cancelled</option></select></label>
      <label>Payment state<select value={payment} onChange={e=>{setPayment(e.target.value);setPage(0);setPairPage(0);}}><option value="">All</option>{['payable','pending','settled'].map(k=><option key={k} value={k}>{title(k)}</option>)}</select></label></div>
      {ledger&&<>
        {!ledger.count&&<p>No bills match these filters.</p>}
        <div className="admin-bill-list">{ledger.bills.map(bill=><BillCard key={bill.id} bill={bill}/>)}</div>
        {(page>0||ledger.count>25)&&<div className="admin-reminder-actions">
          <button className="button" disabled={!page} onClick={()=>setPage(page-1)}>Previous bills</button>
          <button className="button" disabled={(page+1)*25>=ledger.count} onClick={()=>setPage(page+1)}>Next bills</button>
        </div>}
        <details className="admin-matching-balances"><summary>Balances across matching bills</summary>
          {ledger.balances.map((p,i)=><p key={i}><strong>{p.from} → {p.to}</strong><br/>Payable {money(p.payable)} · Awaiting confirmation {money(p.pending)} · Settled {money(p.settled)} (including {money(p.offset)} by Smart Offset)</p>)}
          {!ledger.balanceCount&&<p>No recorded debts for these filters.</p>}
          {ledger.balanceCount>25&&<><button className="button" disabled={!pairPage} onClick={()=>setPairPage(pairPage-1)}>Previous balances</button> <button className="button" disabled={(pairPage+1)*25>=ledger.balanceCount} onClick={()=>setPairPage(pairPage+1)}>Next balances</button></>}
        </details>
      </>}
    </section>}
    {section==='Activity'&&<section className="card"><h2>Recent admin activity</h2>
      {history?.audit.map((a,i)=><div className="admin-log" key={i}>
        <strong>{a.action==='admin access denied'?'Denied · ':''}{a.operation||a.action}</strong> {a.reason}
        <small>{new Date(a.at).toLocaleString()} · {a.actor}</small>
        {a.subject&&<small>Account · {a.subject}</small>}
      </div>)}
    </section>}
  </div>;
}
