import {randomUUID,createHash} from 'node:crypto';
import {assignedQuantity} from '../shared/allocations.js';

// One serialization point per draft, outside the ledger and its sync cursor.
// Expiry is enforced on every read, independent of Mongo's TTL sweep.
const key=id=>'holds:'+id;
export const remaining=item=>Math.max(0,item.quantity-assignedQuantity(item));
export function capacity(holds,user,item){
  let left=remaining(item);
  for(const hold of holds)if(hold.user!==user)
    left-=hold.items.find(i=>i.id===item.id)?.quantity||0;
  return Math.max(0,left);
}
export const stampFor=holds=>holds.length?createHash('sha256').update(holds.map(h=>h.id).join('.')).digest('hex').slice(0,24):'';
export async function reservations(db,id,clock=()=>new Date()){
  const doc=await db.one('wa_bill_claims',{id:key(id)});
  const now=+clock();
  const holds=(doc?.holds||[]).filter(h=>h.until>now);
  return {holds,now,stamp:stampFor(holds)};
}
// Call inside the same transaction as every selection, confirmation or override.
// Always write on creator changes, even with zero holds, to fence concurrent taps.
export async function store(db,id,holds,now){
  await db.update('wa_bill_claims',{id:key(id)},{$set:{holds,revision:randomUUID(),
    expiresAt:new Date(now+86400000)}},{upsert:true});
}
export async function replace(db,row,state,user,items){
  const others=state.holds.filter(h=>h.user!==user);
  const hold={user,items,id:randomUUID(),until:state.now+90000};
  if(items.length)others.push(hold);
  await store(db,row.id,others,state.now);
  state.stamp=stampFor(others);
  return hold;
}
export function matches(hold,id,items){
  return hold?.id===id&&!!hold&&items.length===hold.items.length&&
    items.every(i=>hold.items.some(p=>p.id===i.id&&p.quantity===i.quantity));
}
export async function override(db,row,data,clock){
  const {holds,now}=await reservations(db,row.id,clock);
  const kept=[];
  for(const h of holds){
    if(!data?.participants.includes(h.user))continue;
    const items=h.items.filter(p=>{
      const next=data.items.find(i=>i.id===p.id);
      const old=row.data.items.find(i=>i.id===p.id);
      return next&&old&&old.name===next.name&&old.unitPriceCents===next.unitPriceCents&&
        old.lineTotalCents===next.lineTotalCents&&p.quantity<=capacity(kept,h.user,next)+1e-9;
    });
    if(items.length)kept.push({...h,items,id:randomUUID()});
  }
  await store(db,row.id,kept,now);
}

// Legacy drafts may have no reservation document yet. Concurrent upserts can
// lose the unique-index race before MongoDB can retry a write conflict.
export async function transact(db,run){
  try{return await db.transaction(run);}
  catch(error){if(error.code!==11000)throw error;return db.transaction(run);}
}
