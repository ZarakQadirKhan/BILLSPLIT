import { randomUUID } from 'node:crypto';
import { payableAmount, pendingAmount, confirmedAmount, offsetAmount, validDebtAmounts, assertDebtAmounts } from '../shared/payments.js';
import { pairKey, offsetAllocations, offsetRelationship } from '../shared/offsets.js';
import { money } from '../shared/calculations.js';
import { lockLedgerUsers } from './ledger-locks.js';

const time = value => { const n = typeof value === 'string' || value instanceof Date ? new Date(value).getTime() : NaN; return Number.isFinite(n) ? n : Infinity; };
const sum = rows => rows.reduce((n, row) => { const next=n+row; if(!Number.isSafeInteger(next)) throw Error('Ledger amount exceeds safe integer range.'); return next; },0);
const pairFilter = (a,b) => ({ $or: [{debtor_id:a,creditor_id:b},{debtor_id:b,creditor_id:a}] });
const currencyOf = (debt,bill) => debt.currency ?? bill?.currency ?? bill?.data?.currency ?? 'PKR';

export async function applyMutualOffset(db, userAId, userBId, { trigger='backfill', currency='PKR', preview=false, mail, clock=()=>new Date() }={}) {
  if(typeof userAId!=='string'||typeof userBId!=='string'||!userAId||!userBId||userAId===userBId)return null;
  if(!['bill_published','payment_confirmed','payment_rejected','payment_received','debt_accepted','invitation_claimed','backfill'].includes(trigger))throw Error('Invalid offset trigger.');
  const [a,b]=[userAId,userBId].sort();
  return db.transaction(async()=>{
    // Preview deliberately acquires no write locks and makes no writes.
    const users=await db.many('users',{id:{$in:[a,b]}});
    if(users.length!==2||users.some(u=>!u.claimed))return null;
    const debts=await db.many('debts',pairFilter(a,b));
    if(debts.some(d=>pendingAmount(d)>0||d.status==='marked_paid')||await db.one('repayments',{...pairFilter(a,b),status:'pending'}))return null;
    const bills=new Map((await db.many('bills',{id:{$in:debts.map(d=>d.bill_id)}})).map(row=>[row.id,row]));
    const eligible=debts.filter(d=>bills.get(d.bill_id)?.status==='published' && currencyOf(d,bills.get(d.bill_id))===currency &&
      validDebtAmounts(d) && ['assigned','accepted'].includes(d.status) && payableAmount(d)>0);
    const compare=(x,y)=>{
      const xp=time(bills.get(x.bill_id)?.published_at),yp=time(bills.get(y.bill_id)?.published_at);
      const xt=Number.isFinite(time(x.assigned_at))?time(x.assigned_at):xp,yt=Number.isFinite(time(y.assigned_at))?time(y.assigned_at):yp;
      return (xt===yt?0:xt<yt?-1:1)||(xp===yp?0:xp<yp?-1:1)||(x.id<y.id?-1:x.id>y.id?1:0);
    };
    const ab=eligible.filter(d=>d.debtor_id===a).sort(compare),ba=eligible.filter(d=>d.debtor_id===b).sort(compare);
    const amount=Math.min(sum(ab.map(payableAmount)),sum(ba.map(payableAmount)));
    if(!amount)return null;
    if(!preview)await lockLedgerUsers(db,[a,b]);
    const allocate=rows=>{let left=amount;return rows.flatMap(d=>{const part=Math.min(left,payableAmount(d));left-=part;return part?[{debtId:d.id,billId:d.bill_id,amount:part}]:[];});};
    const record={id:randomUUID(),user_a_id:a,user_b_id:b,pair_key:pairKey(a,b),currency,amount,a_to_b_allocations:allocate(ab),b_to_a_allocations:allocate(ba),created_at:clock().toISOString(),trigger,algorithm_version:1};
    for(const allocations of [record.a_to_b_allocations,record.b_to_a_allocations])if(sum(allocations.map(x=>x.amount))!==amount)throw Error('Offset allocation mismatch.');
    const changes=new Map();
    for(const allocation of offsetAllocations(record)) {
      const d=eligible.find(d=>d.id===allocation.debtId);
      const paid=confirmedAmount(d)+allocation.amount,offset=offsetAmount(d)+allocation.amount;
      const fields={paid_amount:paid,offset_amount:offset,pending_amount:0,status:paid===d.amount?'confirmed':d.status,last_offset_at:record.created_at,updated_at:record.created_at};
      assertDebtAmounts({...d,...fields});changes.set(d.id,{...d,...fields});
      if(!preview){const result=await db.update('debts',{id:d.id,amount:d.amount},{$set:fields});if(result.matchedCount!==1)throw Error('Offset debt update failed.');}
    }
    const remaining=debts.map(d=>changes.get(d.id)||d).filter(d=>validDebtAmounts(d)&&bills.get(d.bill_id)?.status==='published'&&currencyOf(d,bills.get(d.bill_id))===currency);
    record.a_to_b_remaining=sum(remaining.filter(d=>d.debtor_id===a).map(payableAmount));
    record.b_to_a_remaining=sum(remaining.filter(d=>d.debtor_id===b).map(payableAmount));
    if(preview)return record;
    await db.insert('mutual_offsets',record);
    const ids=[...changes.keys()];
    // Pending owed messages are rebuilt just before delivery. Cancel cleared
    // debts (and ALL historical backfill messages) instead of sending stale dues.
    const cancel=trigger==='backfill'?ids:ids.filter(id=>payableAmount(changes.get(id))===0);
    await db.updateMany('email_outbox',{kind:'owed',debt_id:{$in:cancel},status:{$in:['pending','failed']}},{$set:{status:'canceled',delete_after:new Date(Date.now()+86400000)},$unset:{text:''}});
    for(const user of users) {
      const friend=users.find(u=>u.id!==user.id);
      await db.insert('events',{id:`offset:${record.id}:${user.id}`,user_id:user.id,bill_id:null,offset_id:record.id,message:`${money(amount)} was automatically offset between your balances with ${friend.name}. ${offsetRelationship(record,user.id,friend.name)} No money was transferred.`,is_read:false,created_at:record.created_at});
      if(trigger!=='backfill')await mail?.queueOffset(record,user.id);
    }
    return record;
  });
}

export function createOffsetService(db, options={}) {
  const apply=(a,b,trigger)=>applyMutualOffset(db,a,b,{...options,trigger});
  async function forUser(id,trigger) {
    const debts=await db.many('debts',{$or:[{debtor_id:id},{creditor_id:id}]});
    for(const other of [...new Set(debts.map(d=>d.debtor_id===id?d.creditor_id:d.debtor_id))].sort())await apply(id,other,trigger);
  }
  return {apply,forUser};
}
