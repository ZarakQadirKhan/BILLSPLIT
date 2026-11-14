import test from 'node:test';
import assert from 'node:assert/strict';
import {MongoMemoryReplSet} from 'mongodb-memory-server-core';
import {openDatabase} from '../server/database.js';
import {applyMutualOffset} from '../server/mutual-offsets.js';
import {createEmailService} from '../server/email.js';
import {confirmedAmount,offsetAmount,externalConfirmedAmount,payableAmount,pendingAmount,validDebtAmounts} from '../shared/payments.js';
import {queueDailyReminders,reminderContent,reminderBalance} from '../server/reminders.js';
import {backfillMutualOffsets} from '../scripts/backfill-mutual-offsets.mjs';

const clock=()=>new Date('2026-11-14T19:00:00Z');
async function setup(t,name){
 const replica=await MongoMemoryReplSet.create({replSet:{count:1}}),db=await openDatabase(null,{uri:replica.getUri(),databaseName:name});
 t.after(async()=>{await db.close();await replica.stop();});
 let seq=0;
 async function pair(){const ids=[`a-${++seq}`,`b-${seq}`];for(const id of ids)await db.insert('users',{id,name:id,claimed:true,email:`${id}@example.test`,email_verified:true,email_notifications:true});return ids;}
 async function debt(a,b,amount,fields={},billFields={}){const id=fields.id||`d-${++seq}`,bid=`bill-${id}`;await db.insert('bills',{id:bid,status:'published',participants:[a,b],creator_id:b,published_at:'2026-11-01T00:00:00Z',data:{title:bid,...billFields.data},...billFields});const d={id,bill_id:bid,debtor_id:a,creditor_id:b,amount,status:'assigned',assigned_at:'2026-11-01T00:00:00Z',...fields};await db.insert('debts',d);return d;}
 return {db,pair,debt,read:id=>db.one('debts',{id})};
}
const total=xs=>xs.reduce((s,x)=>s+x.amount,0);

test('Smart Offset exact example, immutable audit, fresh emails and reminders',async t=>{
 const {db,pair,debt,read}=await setup(t,'offset_example');const [a,b]=await pair();
 const first=await debt(a,b,50000),second=await debt(b,a,20000,{}, {data:{title:'Other outing',outingId:'trip-two'}});
 const originals=await db.many('bills');const sent=[];
 const mail=createEmailService(db,{enabled:true,from:'sender@example.test',baseUrl:'https://example.test',clock,transport:{async sendMail(m){sent.push(m);}}});
 await mail.queueDebt('owed',first,a);await mail.queueDebt('owed',second,b);
 await queueDailyReminders(db,{now:clock(),choose:()=>0});
 const row=await applyMutualOffset(db,b,a,{trigger:'bill_published',clock,mail});
 assert.equal(row.amount,20000);assert.equal(row.user_a_id,a);assert.equal(total(row.a_to_b_allocations),20000);assert.equal(total(row.b_to_a_allocations),20000);
 assert.equal(payableAmount(await read(first.id)),30000);assert.equal(payableAmount(await read(second.id)),0);
 assert.equal((await read(first.id)).status,'assigned');assert.equal((await read(second.id)).status,'confirmed');
 assert.equal(externalConfirmedAmount(await read(first.id)),0);assert.equal(offsetAmount(await read(second.id)),20000);
 assert.equal((await read(first.id)).amount,50000);assert.deepEqual(await db.many('bills'),originals);
 assert.equal((await db.many('events',{offset_id:row.id})).length,2);
 assert.equal((await db.many('email_outbox',{kind:'offset'})).length,2);
 const before=await db.many('users');assert.equal(await applyMutualOffset(db,a,b,{clock,mail}),null);assert.deepEqual(await db.many('users'),before,'idempotent no-op changes nothing');
 await assert.rejects(async()=>db.update('mutual_offsets',{id:row.id},{$set:{amount:1}}),/immutable/);
 await assert.rejects(async()=>db.remove('mutual_offsets',{id:row.id}),/immutable/);
 assert.equal((await reminderBalance(db,a)).total,30000);assert.equal((await reminderBalance(db,b)).total,0);
 const rem=await db.one('email_outbox',{kind:'reminder',user_id:b});assert.equal(await reminderContent(db,rem,await db.one('users',{id:b}),clock()),null);
 await db.updateMany('email_outbox',{kind:'reminder'},{$set:{retry_at:new Date(0)}});
 await mail.flush();
 const owed=sent.filter(m=>m.subject.includes('new bill share'));assert.equal(owed.length,1);assert.match(owed[0].text,/300\.00/);assert.doesNotMatch(owed[0].text,/500\.00/);
 const emails=sent.filter(m=>m.subject.includes('Smart Offset'));assert.equal(emails.length,2);assert.ok(emails.every(m=>m.text.includes('No money was transferred')&&m.text.includes(first.bill_id)&&m.text.includes('Other outing')));
 assert.equal(sent.filter(m=>/still to pay/.test(m.subject)).length,1);
 assert.ok((await db.many('email_outbox',{kind:'owed',user_id:b})).every(m=>m.status==='canceled'));
});

test('eligibility, deterministic ordering, exclusions, pending pair blocks and rollback',async t=>{
 const {db,pair,debt,read}=await setup(t,'offset_rules');
 const [a,b]=await pair();
 const later=await debt(a,b,200,{assigned_at:'invalid',id:'later'},{published_at:'2026-11-03T00:00:00Z'});
 const earliest=await debt(a,b,100,{assigned_at:'2026-11-01T00:00:00Z',id:'early'});
 const missingZ=await debt(a,b,100,{assigned_at:null,id:'z'},{published_at:null});
 const missingA=await debt(a,b,100,{assigned_at:null,id:'a'},{published_at:'bad'});
 const reverse=await debt(b,a,450);
 const row=await applyMutualOffset(db,a,b,{clock});
 assert.deepEqual(row.a_to_b_allocations.map(x=>[x.debtId,x.amount]),[[earliest.id,100],[later.id,200],[missingA.id,100],[missingZ.id,50]]);
 assert.equal(total(row.b_to_a_allocations),450);assert.equal(row.b_to_a_allocations[0].debtId,reverse.id);
 for(const [name,fields,billFields] of [
  ['disputed',{status:'disputed'},{}],['draft',{}, {status:'draft'}],['cancelled',{}, {status:'cancelled'}],
  ['fully paid',{status:'confirmed'},{}],['zero',{amount:0},{}],['negative',{amount:-1},{}],['unsafe',{amount:Number.MAX_SAFE_INTEGER+1},{}],['fraction',{amount:1.5},{}],
  ['bad counters',{paid_amount:101},{}],['bad offsets',{offset_amount:2,paid_amount:1},{}],['currency',{currency:'USD'},{}]
 ]){const [x,y]=await pair();await debt(x,y,100,fields,billFields);await debt(y,x,100);assert.equal(await applyMutualOffset(db,x,y),null,name);}
 {const [x,y]=await pair();const d=await debt(x,y,100);await db.remove('bills',{id:d.bill_id});await debt(y,x,100);assert.equal(await applyMutualOffset(db,x,y),null);}
 {const [x,y]=await pair();await debt(x,y,100);assert.equal(await applyMutualOffset(db,x,y),null);await debt(x,x,100);assert.equal(await applyMutualOffset(db,x,x),null);}
 {const [x,y]=await pair();await debt(x,y,100);await debt(y,x,100);await db.update('users',{id:x},{$set:{claimed:false}});assert.equal(await applyMutualOffset(db,x,y),null);}
 for(const mode of ['pending_amount','legacy','document']){const [x,y]=await pair();await debt(x,y,100);await debt(y,x,100);if(mode==='document')await db.insert('repayments',{id:`pending-${x}`,debtor_id:y,creditor_id:x,status:'pending',allocations:[]});else await debt(y,x,10,mode==='legacy'?{status:'marked_paid'}:{paid_amount:0,pending_amount:5});assert.equal(await applyMutualOffset(db,x,y),null,mode);}
 {const [x,y]=await pair();const d=await debt(x,y,500,{paid_amount:150});await debt(y,x,500);const r=await applyMutualOffset(db,x,y);assert.equal(r.amount,350);assert.equal(externalConfirmedAmount(await read(d.id)),150);}
 {const [x,y]=await pair();await debt(x,y,100);await debt(y,x,100);const insert=db.insert;db.insert=(name,doc)=>{if(name==='mutual_offsets')throw Error('Audit failure');return insert(name,doc);};await assert.rejects(applyMutualOffset(db,x,y),/Audit failure/);db.insert=insert;assert.equal((await db.many('debts',{debtor_id:x}))[0].paid_amount,undefined,'both sides roll back with audit');}
 {const [x,y]=await pair();await debt(x,y,100);await debt(y,x,100);const update=db.update;db.update=(name,...args)=>name==='debts'?Promise.resolve({matchedCount:0}):update(name,...args);await assert.rejects(applyMutualOffset(db,x,y),/update failed/);db.update=update;assert.equal((await db.many('debts',{debtor_id:x}))[0].paid_amount,undefined);}
});

test('generated combinations conserve integer value and concurrent invocations cannot double-settle',async t=>{
 const {db,pair,debt,read}=await setup(t,'offset_generated');
 for(let i=1;i<=40;i++){
  const [a,b]=await pair(),amountA=i*137,amountB=(i*89)%1700+1,paidA=i%3?Math.floor(amountA/4):0;
  const a1=await debt(a,b,amountA,{paid_amount:paidA}),b1=await debt(b,a,amountB);
  const expected=Math.min(amountA-paidA,amountB);
  const results=await Promise.all([applyMutualOffset(db,a,b),applyMutualOffset(db,b,a),applyMutualOffset(db,a,b)]);
  assert.equal(results.filter(Boolean).length,1);const row=results.find(Boolean);assert.equal(row.amount,expected);
  assert.equal(total(row.a_to_b_allocations),expected);assert.equal(total(row.b_to_a_allocations),expected);
  const x=await read(a1.id),y=await read(b1.id);assert.ok(validDebtAmounts(x)&&validDebtAmounts(y));assert.equal(x.amount,amountA);assert.equal(y.amount,amountB);
  assert.equal(externalConfirmedAmount(x),paidA);assert.equal(externalConfirmedAmount(y),0);assert.equal(pendingAmount(x)+pendingAmount(y),0);
  assert.ok(payableAmount(x)===0||payableAmount(y)===0);
  assert.equal(confirmedAmount(x)+confirmedAmount(y),paidA+expected*2);
 }
});

test('backfill is read-only by default, silent on email and idempotent on confirm',async t=>{
 const {db,pair,debt}=await setup(t,'offset_backfill');const [a,b]=await pair();await debt(a,b,50000);await debt(b,a,20000);
 const names=['users','bills','debts','events','mutual_offsets','email_outbox'];const before=await Promise.all(names.map(n=>db.many(n)));
 const preview=await backfillMutualOffsets(db);assert.equal(preview.offsets,1);assert.equal(preview.offsetPaisa,20000);assert.deepEqual(await Promise.all(names.map(n=>db.many(n))),before);
 const applied=await backfillMutualOffsets(db,{confirm:true,clock});assert.equal(applied.offsets,1);assert.equal((await db.many('events')).length,2);assert.equal((await db.many('email_outbox')).length,0);
 assert.equal((await db.many('mutual_offsets'))[0].trigger,'backfill');assert.equal((await backfillMutualOffsets(db,{confirm:true})).offsets,0);
});
