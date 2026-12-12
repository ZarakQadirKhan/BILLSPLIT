import React,{useEffect,useState} from 'react';
import {offlineStore} from './storage.js';
import {cancelQueued,retryQueued,safeErrors,UNSENT} from './outbox.js';
import {signal,scheduleSync} from './client.js';
import './offline.css';
export default function OfflinePanel({user,people,connection,onSync,onEdit,onOpen,onClear}){
 const [rows,setRows]=useState([]),[error,setError]=useState(''),[usage,setUsage]=useState(null);
 useEffect(()=>{let alive=true;const refresh=()=>offlineStore.list('outbox',user.id).then(r=>{if(alive)setRows(r.filter(x=>x.status!=='cancelled').sort((a,b)=>a.createdAt-b.createdAt));}).catch(()=>{if(alive)setError('Device storage is unavailable. Queued sending cannot be used.');});refresh();window.addEventListener('paisay-offline-changed',refresh);navigator.storage?.estimate?.().then(r=>{if(alive)setUsage(r.usage);}).catch(()=>{});return()=>{alive=false;window.removeEventListener('paisay-offline-changed',refresh);};},[user.id]);
 const unsent=rows.filter(row=>row.userId===user.id && UNSENT.includes(row.status) && (row.queuedOffline!==false || connection.offline || row.lastError || row.status==='needs_attention' || row.status==='retrying'));
 const recentSent=rows.filter(row=>row.userId===user.id&&row.status==='sent'&&row.sentAt>Date.now()-60000).sort((a,b)=>b.sentAt-a.sentAt);
 const newestSent=recentSent[0];
 useEffect(()=>{
  if(!newestSent)return;
  const timer=setTimeout(()=>setRows(current=>current.filter(row=>row.status!=='sent'||row.sentAt>Date.now()-60000)),Math.max(0,newestSent.sentAt+60000-Date.now()));
  return()=>clearTimeout(timer);
 },[newestSent]);
 const attention=unsent.filter(row=>row.status==='needs_attention'),syncing=unsent.filter(row=>row.status==='syncing');
 const canSync=!connection.offline && !syncing.length && unsent.some(row=>row.status!=='needs_attention' && !(row.retryNotBefore>Date.now()));
 const run=async fn=>{try{setError('');await fn();signal();}catch(e){setError(e.message);}};
 const message=attention.length ? `${attention.length} bill${attention.length===1?'':'s'} needs review before it can be sent.`
   : connection.offline ? 'Saved on this phone. Will send when online.'
   : syncing.length ? `Sending ${syncing.length} queued bill${syncing.length===1?'':'s'}…`
   : `${unsent.length} bill${unsent.length===1?'':'s'} waiting to send.`;
 if(!unsent.length&&!newestSent)return null;
 const friendCount=newestSent ? people.filter(person=>person.id!==user.id&&person.claimed&&newestSent.participants?.includes(person.id)).length : 0;

 return <section className="offline-panel" aria-label="Offline bills and storage">
 {newestSent&&<div className="connection-banner" role="status">
   <strong>{friendCount ? `Sent to ${friendCount} ${friendCount===1?'friend':'friends'}` : 'Bill sent'}</strong>
   <small>{newestSent.title}</small>
   <button className="button" onClick={()=>onOpen(newestSent.serverBillId)}>View sent bill</button>
 </div>}
 {unsent.length>0&&<><div className="connection-banner" role="status"><strong>{message}</strong><small>{connection.lastSync?`Last account refresh: ${new Date(connection.lastSync).toLocaleString()}`:'Waiting for the first successful sync.'} {connection.offline?'Balances below are from the last sync.':''}</small><button className="button" disabled={!canSync} onClick={()=>run(async()=>{for(const row of unsent.filter(r=>r.status==='retrying'))await retryQueued(user.id,row.operationId);await onSync();})}>Sync now</button></div>
 {connection.storageError&&<p role="alert">Could not prepare offline storage. Keep this page open; offline sending is unavailable until storage works.</p>}
 {error&&<p role="alert" className="notice error">{error}</p>}
 {rows.length>0&&<details open={unsent.length>0}><summary>Device queue · {unsent.length} unsent</summary><p>Estimated shares. Final balances and Smart Offset will be calculated after synchronization.</p>{unsent.map(row=><article key={row.id} className="queued-bill"><h3>{row.title}</h3><small>{new Date(row.createdAt).toLocaleString()} · {(row.participants||[]).map(id=>people.find(p=>p.id===id)?.name||'Friend').join(', ')}</small><p><strong>{({queued:'Queued — friends have not received it',syncing:'Sending — waiting for server confirmation',retrying:'Saved on this device — delivery unconfirmed',needs_attention:'Needs attention',sent:'Sent'})[row.status]}</strong></p>{row.lastError&&<p>{safeErrors[row.lastError]||safeErrors.bill_validation}</p>}
 <div className="offline-actions">{row.status==='queued'&&!row.transmissionStarted&&<><button className="button" onClick={()=>onEdit(row)}>Edit queued bill</button><button className="text-button" onClick={()=>run(async()=>{if(window.confirm('Cancel this unsent bill? Friends have not received it.'))await cancelQueued(user.id,row.operationId);})}>Cancel</button></>}
 {row.status==='needs_attention'&&<button className="button" disabled={connection.offline} onClick={()=>run(async()=>{await retryQueued(user.id,row.operationId);await scheduleSync();await onSync();})}>Reconcile / retry</button>}
 {row.status==='needs_attention'&&(row.definitelyRejected||!row.transmissionStarted)&&<button className="button" onClick={()=>onEdit(row,true)}>Copy into corrected draft</button>}
</div></article>)}</details>}
 <details><summary>Offline storage</summary><p>{unsent.length} unsent bills. {usage!=null?`Approximately ${(usage/1024/1024).toFixed(1)} MB used on this device.`:''}</p><p>No receipt photos, recovery codes or bank details are cached. Browser/site-data clearing can remove unsent bills.</p><div className="offline-actions"><button className="button" onClick={()=>run(async()=>{await offlineStore.clear(user.id);onClear(false);})}>Clear cached read-only data</button><button className="button" onClick={()=>run(async()=>{const warning=unsent.length?`Permanently delete ${unsent.length} unsent bills and all offline data for this profile? Bills already transmitted may still publish; this does not cancel server work.`:'Clear all offline data for this profile from this device?';if(window.confirm(warning)){window.dispatchEvent(new window.CustomEvent('paisay-clear-offline',{detail:user.id}));localStorage.removeItem(`tab-together-drafts:${user.id}`);await offlineStore.clear(user.id,true);onClear(true);}})}>Clear offline data from this device</button></div></details></>}</section>;
}
