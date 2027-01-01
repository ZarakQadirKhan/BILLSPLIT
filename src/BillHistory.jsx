import {Invitations} from './ClaimItems.jsx';
import React from 'react';
import {Car, Utensils, Wallet, Search} from 'lucide-react';
import {calculate,money} from '../shared/calculations.js';
import {billMatches} from '../shared/insights.js';
import {historyStatus,groupByDay} from './workflow.js';
import {shortDate} from './ui.jsx';

const filters={all:'All bills',open:'Outstanding',settled:'Settled',draft:'Drafts',claims:'Awaiting claims'};
export default function BillHistory({sessions=[],bills,localDrafts,debts,user,person,filter,setFilter,search,setSearch,onOpen,onResume,onCreate}){
  const invites=['claims','all'].includes(filter)?sessions.filter(c=>c.title.toLowerCase().includes(search.trim().toLowerCase())):[];
  const known=new Set(bills.map(b=>b.id));
  const local=localDrafts.filter(d=>!known.has(d.bill.id||d.id)).map(d=>({
    ...d.bill,id:d.id,status:'draft',localDraft:d.bill
  }));
  const byBill=new Map();
  for(const debt of debts){
    if(!byBill.has(debt.bill_id))byBill.set(debt.bill_id,[]);
    byBill.get(debt.bill_id).push(debt);
  }
  const rows=[...local,...bills].flatMap(b=>{
    const entries=byBill.get(b.id)||[],status=historyStatus(b,entries);
    if(filter!=='all'&&filter!==status&&!(filter==='draft'&&b.status==='draft'))return [];
    const result=calculate(b),share=result.shares[user.id]?.total;
    const query=search.trim().replace(/^(?:rs\.?|pkr)\s*(?=\d)/i,'');
    if(!billMatches(b,query,entries,person)&&!(share!=null&&(share/100).toFixed(2).includes(query.replaceAll(',',''))))return [];
    return [{b,status,share,total:result.total}];
  });
  const groups=groupByDay(rows,row=>row.b.date||'');
  return <section className="card history-browser">
    <div className="history-tools">
      <label><Search size={18}/><input type="search" aria-label="Search bills" placeholder="Place, name or amount" value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <select aria-label="Filter bills" value={filter} onChange={e=>setFilter(e.target.value)}>
        {Object.entries(filters).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    <Invitations sessions={invites} onOpen={onOpen}/>
    {groups.map(([label,items])=><section key={label}>
      <h2>{label}</h2>
      {items.map(({b,status,share,total})=>{
        const Icon=b.directDebt?Wallet:b.kind==='ride'?Car:Utensils;
        return <button key={b.id} className="history-entry" onClick={()=>b.localDraft?onResume(b.localDraft):onOpen(b.id)}>
          <span className="history-name"><Icon size={18}/>{b.title||'Untitled bill'}</span>
          <span className={'history-status '+status}>{status==='draft'?'Draft':filters[status]||status}</span>
          <small>{b.date&&shortDate(b.date)} · {b.directDebt?'Recorded debt':b.status==='draft'?'Draft':'Paid by '+(b.payments?.length?b.payments:[{personId:b.paidBy}]).map(p=>person(p.personId).name).join(' & ')}</small>
          <span className="history-amounts"><span>Total <b>{money(total)}</b></span>
            {share!=null&&<span>Your share <b>{money(share)}</b></span>}</span>
        </button>;
      })}
    </section>)}
    {!groups.length&&!invites.length&&<p>{search||filter!=='all'?<>No matching bills. <button className="text-button" onClick={()=>{setSearch('');setFilter('all');}}>Clear filters</button></>:<button className="button" onClick={onCreate}>Create a bill</button>}</p>}
  </section>;
}
