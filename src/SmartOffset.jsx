import React, {useEffect,useState} from 'react';
import {ArrowLeftRight} from 'lucide-react';
import {request} from './api.js';
import {money} from '../shared/calculations.js';
import {offsetRelationship} from '../shared/offsets.js';
import {mutualOffsetAmount,offsetAmount,externalConfirmedAmount,pendingAmount,payableAmount,settlementLabel} from '../shared/payments.js';
import './offsets.css';

export function DebtSettlement({debt,onOffsets,userId}) {
  return <div className="debt-settlement">
    <dl><div><dt>Original share</dt><dd>{money(debt.amount)}</dd></div>
      <div><dt>External payments</dt><dd>{money(externalConfirmedAmount(debt))}</dd></div>
      <div><dt>Smart Offset</dt><dd>{money(mutualOffsetAmount(debt))}</dd></div>
      {!!debt.group_offset_amount&&<div><dt>Group settlement</dt><dd>{money(debt.group_offset_amount)}</dd></div>}
      <div><dt>Pending confirmation</dt><dd>{money(pendingAmount(debt))}</dd></div>
      <div><dt>Remaining payable</dt><dd>{money(payableAmount(debt))}</dd></div></dl>
    {offsetAmount(debt)>0&&<div className="offset-note"><strong>{settlementLabel(debt)||'Partly settled through Smart Offset'}</strong><small>No money was transferred for the offset.</small>
      {mutualOffsetAmount(debt)>0&&onOffsets&&[debt.debtor_id,debt.creditor_id].includes(userId)&&<button className="text-button" onClick={()=>onOffsets({debt:debt.id})}>View offset breakdown</button>}</div>}
  </div>;
}
export function OffsetSummary({debts,user,onOpen}) {
  const amount=debts.filter(d=>d.debtor_id===user.id).reduce((s,d)=>s+mutualOffsetAmount(d),0);
  if(!amount)return null;
  return <section className="offset-summary" aria-label="Smart Offset"><ArrowLeftRight size={24}/><div><strong>{money(amount)} automatically cleared</strong><p>Against what your friends owed you. No money was transferred.</p><button className="text-button" onClick={()=>onOpen({})}>View breakdown</button></div></section>;
}
export default function OffsetHistory({user,person,onBill,friend,debt,offsetId}) {
  const [page,setPage]=useState({items:[],nextCursor:null}),[loading,setLoading]=useState(true),[error,setError]=useState('');
  const query=new URLSearchParams({...(friend?{friend}:{}),...(debt?{debt}:{})});
  const path=offsetId?`/offsets/${encodeURIComponent(offsetId)}`:`/offsets?${query}`;
  useEffect(()=>{let active=true;setLoading(true);setError('');request(path).then(data=>{if(active)setPage(offsetId?{items:[data],nextCursor:null}:data);}).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;};},[path,offsetId]);
  async function more(){setLoading(true);setError('');try{const data=await request(`${path}&before=${encodeURIComponent(page.nextCursor)}`);setPage(p=>({items:[...p.items,...data.items],nextCursor:data.nextCursor}));}catch(e){setError(e.message);}finally{setLoading(false);}}
  return <div className="offset-history"><p className="muted">Mutual debts settled automatically, across bills and outings. Original bills stay unchanged. No money was transferred.</p>
    {error&&<p role="alert" className="notice error">{error}</p>}
    {!loading&&!error&&!page.items.length&&<p>No Smart Offset settlements yet.</p>}
    {page.items.map(row=>{const friendId=row.user_a_id===user.id?row.user_b_id:row.user_a_id,friendName=person(friendId).name;return <article className="offset-record" key={row.id}>
      <div className="section-heading"><h3><ArrowLeftRight size={18}/> Smart Offset with {friendName}</h3><strong>{money(row.amount)}</strong></div>
      <time dateTime={row.created_at}>{new Date(row.created_at).toLocaleString('en-GB')}</time>
      <p className="offset-note">At this settlement: {offsetRelationship(row,user.id,friendName)}</p>
      {[[row.user_a_id,row.a_to_b_allocations],[row.user_b_id,row.b_to_a_allocations]].map(([debtor,allocations])=><section key={debtor}><h4>{debtor===user.id?`You owed ${friendName}`:`${friendName} owed you`}</h4><ul>{allocations.map(a=><li key={a.debtId}><button className="text-button" onClick={()=>onBill(a.billId)}>{row.billTitles?.[a.billId]||'Shared bill'}</button><strong>{money(a.amount)}</strong></li>)}</ul></section>)}
      <small>No money was transferred. Both sides above cleared the same amount.</small>
    </article>;})}
    {loading&&<p role="status">Loading settlements…</p>}
    {page.nextCursor&&<button className="button full" disabled={loading} onClick={more}>Load older settlements</button>}
  </div>;
}
