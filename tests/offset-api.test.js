import {linkTestProfiles} from './helpers/linked-profiles.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createHash} from 'node:crypto';
import {MongoMemoryReplSet} from 'mongodb-memory-server-core';
import {createApi} from '../server/api.js';
import {billWithTax as newBill} from './helpers/bills.js';
import {applyMutualOffset} from '../server/mutual-offsets.js';
import {payableAmount,offsetAmount,externalConfirmedAmount,validDebtAmounts,pendingAmount,confirmedAmount} from '../shared/payments.js';

async function setup(t){
 const replica=await MongoMemoryReplSet.create({replSet:{count:1}}),sent=[];
 let hour=0;const clock=()=>new Date(Date.parse('2026-11-01T00:00:00Z')+hour*3600000);
 const {api,db,mail}=await createApi(null,{uri:replica.getUri(),databaseName:'offset_api',clock,mail:{enabled:true,clock,from:'sender@example.test',baseUrl:'https://example.test',transport:{async sendMail(m){sent.push(m);}}}});
 const app=express();app.use('/api',api);const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 t.after(async()=>{await new Promise(r=>server.close(r));await db.close();await replica.stop();});
 let seq=0;const base=`http://127.0.0.1:${server.address().port}/api`;
 async function user(){const id=`test-${++seq}`;await db.insert('users',{id,name:id,username:id,claimed:true,email:`${id}@example.test`,email_verified:true});await db.insert('sessions',{id:createHash('sha256').update(id).digest('hex'),user_id:id});await linkTestProfiles(db,id);return id;}
 async function call(path,id,body){const r=await fetch(base+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${id}`,...body?{'Content-Type':'application/json'}:{}},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};}
 async function draft(a,b,amount,extra={}){await db.update('contacts',{owner_id:b,person_id:a},{$setOnInsert:{id:`${b}:${a}`,owner_id:b,person_id:a}},{upsert:true});const bill={...newBill(b),title:`Meal ${++seq}`,participants:[a,b],items:[{id:'meal',name:'Food',quantity:1,unitPriceCents:amount,allocations:[{personId:a,quantity:1}]}],...extra};const r=await call('/bills',b,{bill});assert.equal(r.status,201,JSON.stringify(r.data));return r.data;}
 async function publish(a,b,amount,extra){const d=await draft(a,b,amount,extra);const r=await call(`/bills/${d.id}/publish`,b,{version:d.version});assert.equal(r.status,200,JSON.stringify(r.data));return r.data;}
 async function debt(a,b,amount,fields={}){const id=`seed-${++seq}`;await db.insert('bills',{id,status:'published',participants:[a,b],creator_id:b,published_at:clock().toISOString(),data:{...newBill(b),title:id,participants:[a,b],items:[]}});await db.insert('debts',{id,bill_id:id,debtor_id:a,creditor_id:b,amount,status:'assigned',assigned_at:clock().toISOString(),...fields});return id;}
 return {db,mail,sent,clock,tick:n=>hour=n,user,call,draft,publish,debt,read:id=>db.one('debts',{id})};
}

test('publication offsets the exact Rs 500/200 example across outings; secured history, remaining payments and scoreboard',async t=>{
 const {db,call,user,publish,tick,sent}=await setup(t);const a=await user(),b=await user(),stranger=await user();
 for(const id of ['one','two'])await db.insert('outings',{id,members:[a,b,stranger],title:id});
 const bill500=await publish(a,b,50000,{outingId:'one'});tick(1);const bill200=await publish(b,a,20000,{outingId:'two'});
 const state=(await call('/state',a)).data;const da=state.debts.find(d=>d.bill_id===bill500.id),dbb=state.debts.find(d=>d.bill_id===bill200.id);
 assert.equal(payableAmount(da),30000);assert.equal(payableAmount(dbb),0);assert.equal(da.amount,50000);assert.equal(dbb.amount,20000);
 const history=await call('/offsets',a);assert.equal(history.status,200);assert.equal(history.data.items.length,1);const row=history.data.items[0];assert.equal(row.amount,20000);assert.ok(!JSON.stringify(row).includes('"_id"'));
 assert.equal((await call(`/offsets/${row.id}`,b)).status,200);
 const hidden=await call(`/offsets/${row.id}`,stranger),missing=await call('/offsets/nonexistent',stranger);assert.deepEqual(hidden,missing);assert.equal(hidden.status,404,'even another outing member cannot inspect a bilateral ledger');
 assert.equal((await call('/offsets',stranger)).data.items.length,0);
 assert.equal((await call('/offsets?before=invalid',a)).status,400);
 assert.equal((await call(`/offsets?debt=${da.id}`,a)).data.items.length,1);
 assert.equal((await call(`/offsets?friend=${b}`,a)).data.items.length,1);
 assert.equal(state.scoreboard.find(s=>s.personId===b).offsetSettledBills,1);assert.equal(state.scoreboard.find(s=>s.personId===b).averageMs,null);
 assert.equal(sent.filter(m=>m.to===b+'@example.test'&&/new bill share/.test(m.subject)).length,0,'fully offset new share never queues an owed email');
 assert.equal(state.events.filter(e=>e.offset_id===row.id).length,1);
 assert.equal((await call('/repayments',a,{debtIds:[da.id],amountCents:30001,requestId:'over-offset-remainder'})).status,409);
 tick(3);const p=await call('/repayments',a,{debtIds:[da.id],amountCents:30000,requestId:'final-external-payment'});assert.equal(p.status,201);
 tick(10);assert.equal((await call(`/repayments/${encodeURIComponent(p.data.id)}/action`,b,{action:'confirm'})).status,200);
 const done=(await call('/state',a)).data;assert.equal(done.scoreboard.find(s=>s.personId===a).averageMs,3*3600000);assert.equal(done.scoreboard.find(s=>s.personId===a).completedBills,1);
 const settled=done.debts.find(d=>d.id===da.id);assert.equal(externalConfirmedAmount(settled),30000);assert.equal(offsetAmount(settled),20000);
 assert.deepEqual(done.bills.find(x=>x.id===bill500.id),bill500,'original published bill unchanged');
 // If a referenced bill becomes unavailable, history cannot expose its contents.
 await db.update('bills',{id:bill200.id},{$set:{status:'cancelled'}});
 assert.equal((await call(`/offsets/${row.id}`,a)).status,404);assert.equal((await call('/offsets',a)).data.items.length,0);
});

test('all payment/dispute/claim triggers resume offsetting, with whole-pair pending protection',async t=>{
 const {db,call,user,publish,debt,read}=await setup(t);
 for(const action of ['confirm','reject']){
  const a=await user(),b=await user();const da=await debt(a,b,50000);
  const report=await call('/repayments',a,{debtIds:[da],amountCents:10000,requestId:`pending-${action}`});assert.equal(report.status,201);
  await publish(b,a,20000);assert.equal((await db.many('mutual_offsets',{user_a_id:a,user_b_id:b})).length,0);
  assert.equal((await call(`/repayments/${encodeURIComponent(report.data.id)}/action`,b,{action,note:'Not arrived'})).status,200);
  const d=await read(da);assert.equal(offsetAmount(d),20000);assert.equal(payableAmount(d),action==='confirm'?20000:30000);
  const row=await db.one('mutual_offsets',{'a_to_b_allocations.debtId':da});assert.equal(row.trigger,action==='confirm'?'payment_confirmed':'payment_rejected');
 }
 {const a=await user(),b=await user();const da=await debt(a,b,50000);await debt(b,a,20000);
  const r=await call('/repayments/received',b,{debtIds:[da],amountCents:10000,requestId:'received-trigger'});assert.equal(r.status,201);assert.equal(externalConfirmedAmount(await read(da)),10000);assert.equal(offsetAmount(await read(da)),20000);assert.equal(payableAmount(await read(da)),20000);}
 {const a=await user(),b=await user();const da=await debt(a,b,50000,{status:'disputed'});await publish(b,a,20000);assert.equal(offsetAmount(await read(da)),0);
  assert.equal((await call(`/debts/${da}/action`,a,{action:'accept'})).status,200);assert.equal(offsetAmount(await read(da)),20000);
  const history=await db.many('mutual_offsets');assert.equal((await call(`/debts/${da}/action`,a,{action:'dispute',note:'Check remaining food'})).status,200);assert.deepEqual(await db.many('mutual_offsets'),history,'dispute never reverses past offsets');}
 // Claim an existing placeholder into an existing joined account.
 {const owner=await user(),joined=await user();const invite=(await call('/friends',owner,{name:'Placeholder'})).data;
  const da=await debt(invite.person.id,owner,50000);await debt(owner,invite.person.id,20000);
  assert.equal((await call(`/invite/${invite.inviteToken}/claim`,joined,{})).status,200);assert.equal(offsetAmount(await read(da)),20000);}
 // Registering directly from an invitation also runs after claimed=true is saved.
 {const owner=await user();const invite=(await call('/friends',owner,{name:'New friend'})).data;const da=await debt(invite.person.id,owner,50000);await debt(owner,invite.person.id,20000);
  const result=await call('/register','unused-session',{name:'Joined new',username:'joined_new',inviteToken:invite.inviteToken});assert.equal(result.status,201);assert.equal(offsetAmount(await read(da)),20000);}
});

test('concurrent publications, pending reports and direct receipts conserve balances; multiple original payers work',async t=>{
 const {db,call,user,draft,publish,debt,read,mail,clock}=await setup(t);const a=await user(),b=await user(),c=await user();
 const d1=await draft(a,b,50000),d2=await draft(b,a,20000);
 const published=await Promise.all([call(`/bills/${d1.id}/publish`,b,{version:d1.version}),call(`/bills/${d2.id}/publish`,a,{version:d2.version})]);assert.ok(published.every(r=>r.status===200));
 const rows=await db.many('debts',{bill_id:{$in:[d1.id,d2.id]}});assert.equal(rows.reduce((s,d)=>s+offsetAmount(d),0),40000);
 for(const mode of ['report','received']){
  const x=await user(),y=await user(),dx=await debt(x,y,50000);await debt(y,x,20000);
  const both=await Promise.all([applyMutualOffset(db,x,y,{trigger:'bill_published',mail,clock}),call(mode==='report'?'/repayments':'/repayments/received',mode==='report'?x:y,{debtIds:[dx],amountCents:30000,requestId:`race-${mode}`})]);
  assert.equal(both[1].status,201);const d=await read(dx);assert.ok(validDebtAmounts(d));assert.ok(confirmedAmount(d)+pendingAmount(d)<=d.amount);
  if(mode==='received'){assert.equal(offsetAmount(d),20000);assert.equal(externalConfirmedAmount(d),30000);}else if(!offsetAmount(d))assert.equal(both[0],null);
 }
 await db.insert('contacts',{id:`${b}:${c}`,owner_id:b,person_id:c});
 await debt(b,c,10000);
 const multi=await publish(c,b,60000,{participants:[b,c,a],payments:[{personId:b,amountCents:30000},{personId:a,amountCents:30000}]});
 const multiDebts=await db.many('debts',{bill_id:multi.id});assert.equal(multiDebts.length,2);assert.equal(offsetAmount(multiDebts.find(d=>d.creditor_id===b)),10000);assert.ok(multiDebts.every(validDebtAmounts));
});

test('history has stable bounded pages and confirming concurrently with publication preserves value',async t=>{
 const {db,call,user,debt,draft,read,clock}=await setup(t);const a=await user(),b=await user();
 // Identical timestamps deliberately exercise the ID tie-breaker across pages.
 for(let i=0;i<23;i++){await debt(a,b,100);await debt(b,a,100);await applyMutualOffset(db,a,b,{trigger:'backfill',clock});}
 const first=(await call('/offsets',a)).data;assert.equal(first.items.length,20);assert.ok(first.nextCursor);
 const second=(await call(`/offsets?before=${first.nextCursor}`,a)).data;assert.equal(second.items.length,3);assert.equal(second.nextCursor,null);
 const ids=[...first.items,...second.items].map(r=>r.id);assert.equal(new Set(ids).size,23);assert.deepEqual(ids,[...ids].sort().reverse());
 assert.equal((await call(`/offsets?friend=${b}`,a)).data.items.length,20);
 const x=await user(),y=await user(),d=await debt(x,y,50000);
 const payment=await call('/repayments',x,{debtIds:[d],amountCents:10000,requestId:'confirmation-publication'});assert.equal(payment.status,201);
 const bill=await draft(y,x,20000);
 const result=await Promise.all([call(`/repayments/${encodeURIComponent(payment.data.id)}/action`,y,{action:'confirm'}),call(`/bills/${bill.id}/publish`,x,{version:bill.version})]);assert.ok(result.every(r=>r.status===200));
 const final=await read(d);assert.equal(externalConfirmedAmount(final),10000);assert.equal(offsetAmount(final),20000);assert.equal(payableAmount(final),20000);assert.ok(validDebtAmounts(final));
});
