import {assignedQuantity} from '../shared/allocations.js';
import {pendingAmount,payableAmount} from '../shared/payments.js';

export function frequentFirst(people,bills,userId){
  const counts=new Map();
  for(const b of bills){
    if(b.status!=='published'||b.creatorId!==userId||b.groupSettlement)continue;
    for(const id of new Set(b.participants))counts.set(id,(counts.get(id)||0)+1);
  }
  const score=p=>p.id===userId?Number.MAX_SAFE_INTEGER:p.guest?-1:counts.get(p.id)||0;
  return [...people].sort((a,b)=>score(b)-score(a));
}

const unfinished=item=>Math.abs(item.quantity-assignedQuantity(item))>1e-6;
export function nextAssignment(items,item,patch){
  if(!patch.allocations||!unfinished(item)||unfinished({...item,...patch}))return;
  const index=items.indexOf(item);
  return [...items.slice(index+1),...items.slice(0,index)].find(unfinished)?.id;
}

export function historyStatus(b,rows){
  if(b.status==='draft')return b.claimCode||b.awaitingClaims?'claims':'draft';
  if(b.status!=='published')return b.status;
  return b.hasOpenDebts||rows.some(d=>payableAmount(d)||pendingAmount(d))?'open':'settled';
}

export function groupByDay(rows,dateOf,now=new Date()){
  const dateKey=days=>{
    const d=new Date(now);
    d.setDate(d.getDate()-days);
    return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  };
  const today=dateKey(0),yesterday=dateKey(1),monday=dateKey((now.getDay()+6)%7);
  const groups=new Map();
  for(const row of [...rows].sort((a,b)=>dateOf(b).localeCompare(dateOf(a)))){
    const day=dateOf(row);
    const label=day>today?'Upcoming':day===today?'Today':day===yesterday?'Yesterday':day>=monday?'This week':'Earlier';
    if(!groups.has(label))groups.set(label,[]);
    groups.get(label).push(row);
  }
  return [...groups];
}
