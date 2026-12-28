import {setImmediate as yieldTurn} from 'node:timers/promises';
import {payableAmount, pendingAmount} from '../shared/payments.js';
import {canonical} from '../shared/publication.js';
import {lockLedgerUsers} from './ledger-locks.js';
import {simplify, snapshot, createPlan, transferCount} from './group-settlements.js';

const pair = (a,b) => JSON.stringify([a,b]);

// Expand only connected sets of mutual friends. Score distinct transfers, not bill rows.
export async function candidates(debts, contacts) {
  const friends = new Set(contacts.map(c=>pair(c.owner_id,c.person_id)));
  const mutual = (a,b) => friends.has(pair(a,b)) && friends.has(pair(b,a));
  const adjacent = new Map(), lines = [], blocked = new Set();
  for (const d of debts) {
    const a=d.debtor_id, b=d.creditor_id;
    if (!mutual(a,b)) continue;
    if (pendingAmount(d) || !['assigned','accepted'].includes(d.status)) {
      blocked.add(pair(a,b));
      continue;
    }
    if (!payableAmount(d)) continue;
    lines.push({from:a,to:b,amount:payableAmount(d)});
    for (const [u,v] of [[a,b],[b,a]]) {
      if (!adjacent.has(u)) adjacent.set(u,new Set());
      adjacent.get(u).add(v);
    }
  }
  const results=[];
  // Bound combinatorial work per connected neighbourhood, yielding to API traffic.
  for (const root of [...adjacent.keys()].sort()) {
    const queue=[[root]], seen=new Set();
    for (let i=0; i<queue.length; i++) {
      if (i && i%100===0) await yieldTurn();
      const members=queue[i];
      if (members.length>=3) {
        const before=lines.filter(l=>members.includes(l.from)&&members.includes(l.to));
        const saved=transferCount(before)-simplify(before).length;
        if (saved>0) results.push({members,saved});
      }
      if (members.length===10 || queue.length>=2048) continue;
      for (const id of new Set(members.flatMap(m=>[...adjacent.get(m)]))) {
        if (id<=root || members.includes(id) || !members.every(m=>mutual(m,id)
          && !blocked.has(pair(m,id)) && !blocked.has(pair(id,m)))) continue;
        const next=[...members,id].sort(), key=JSON.stringify(next);
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push(next);
        if (queue.length>=2048) break;
      }
    }
  }
  return results.sort((a,b)=>b.saved-a.saved || a.members.length-b.members.length);
}

async function current(db,members) {
  try { return await snapshot(db,members); }
  catch (err) { if (err.status===409) return null; throw err; }
}

export async function discoverGroups(db,event,clock=()=>new Date(),changed) {
  // All members must be mutual friends, so any newly possible group involving
  // a changed balance lives entirely inside this neighbourhood.
  let scope;
  if (changed?.size) {
    const friends=await db.many('contacts',{owner_id:{$in:[...changed]}},{projection:{person_id:1}});
    scope={$in:[...new Set([...changed,...friends.map(f=>f.person_id)])]};
  }
  const busy=new Set();
  const pending=await db.many('group_plans',{status:'pending',...(scope && {members:scope})});
  for (const p of pending) {
    if (p.expires>clock().getTime() && canonical(await current(db,p.members))===canonical(p.before)) {
      p.members.forEach(id=>busy.add(id));
    } else {
      await db.update('group_plans',{id:p.id,status:'pending'},{$set:{status:'expired'}});
    }
  }
  const debts=await db.many('debts',{status:{$ne:'confirmed'},...(scope && {debtor_id:scope,creditor_id:scope})},{
    projection:{debtor_id:1,creditor_id:1,status:1,amount:1,paid_amount:1,pending_amount:1}
  });
  const ids=[...new Set(debts.flatMap(d=>[d.debtor_id,d.creditor_id]))].filter(id=>!busy.has(id));
  if (ids.length<3) return;
  const users=await db.many('users',{id:{$in:ids},claimed:true},{projection:{id:1}});
  const within={$in:users.map(u=>u.id)};
  const contacts=await db.many('contacts',{owner_id:within,person_id:within},{projection:{owner_id:1,person_id:1}});
  const choices=await candidates(debts,contacts);
  for (const {members} of choices) {
    if (members.some(id=>busy.has(id))) continue;
    const created=await db.transaction(async()=>{
      // Serialize concurrent workers, manual proposals, and ledger changes.
      await lockLedgerUsers(db,members);
      const now=clock().getTime();
      const overlap={members:{$in:members}};
      if (await db.one('group_plans',{...overlap,status:'pending',expires:{$gt:now}})) return false;
      const before=await current(db,members);
      if (!before || !members.every(m=>before.some(l=>l.from===m||l.to===m))) return false;
      const after=simplify(before);
      if (after.length>=transferCount(before)) return false;
      // Don't repackage a declined suggestion with slightly different membership.
      const previous=await db.many('group_plans',{...overlap,status:{$in:['declined','expired']},
        'before.debtId':{$in:before.map(l=>l.debtId)}});
      if (previous.some(p=> (p.status==='declined'||p.expires<=now) &&
        p.before.every(old=>before.some(l=>l.debtId===old.debtId && l.amount===old.amount)))) return false;
      await createPlan(db,event,clock,members,before,after,null);
      return true;
    });
    if (created) members.forEach(id=>busy.add(id));
  }
}

// Coalesce bursts per instance. Other instances deduplicate under the ledger locks.
export function groupWorker(db,event,options) {
  let running, full=false, changed=new Set();
  function schedule(users) {
    if (!users?.size) full=true;
    else for (const id of users) changed.add(id);
    if (!running) {
      running=yieldTurn().then(async()=>{
        while (full || changed.size) {
          const scope=full ? undefined : changed;
          full=false;
          changed=new Set();
          await discoverGroups(db,event,options.clock,scope);
        }
      }).catch(e=>console.error('Group suggestions deferred',e.name)).finally(()=>{running=null;});
    }
    try { options.background?.(running); }
    catch { console.error('Could not register background settlement task'); }
    return running;
  }
  db.drainBackground=()=>running;
  db.afterCommit=(written,users)=>{
    if (['debts','repayments','bill_changes','contacts'].some(name=>written.has(name))) schedule(users);
  };
  return schedule;
}
