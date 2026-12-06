import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {offlineServer} from './helpers/offline-server.js';
import {createOfflineStore} from '../src/offline/storage.js';
import {enqueue,retryQueued} from '../src/offline/outbox.js';
import {syncOutbox} from '../src/offline/sync.js';
import {publicationPayload,fingerprint} from '../shared/publication.js';
import {payableAmount,offsetAmount} from '../shared/payments.js';
const body=async(b,requestId=crypto.randomUUID(),base=null)=>{const payload=publicationPayload(b,base);return {requestId,schemaVersion:1,...payload,fingerprint:await fingerprint(payload)};};
async function fixture(t){const s=await offlineServer();t.after(()=>s.close());await s.user('alice');await s.user('bob');await s.user('stranger');await s.link('alice','bob');return s;}

test('lost committed response reconciles exactly once, including Smart Offset, emails and authoritative balances',async t=>{
 const s=await fixture(t);await s.publish('bob','alice',20000);
 const store=createOfflineStore({indexedDB:new IDBFactory()});t.after(()=>store.close());
 await store.bind((await s.call('/state','alice')).data,'alice');
 const before=(await s.call('/state','bob')).data;
 const row=await enqueue('alice',s.bill('alice','bob'),{store});
 assert.deepEqual((await s.call('/state','bob')).data,before,'a local queue cannot affect friends, balances, reminders, or scoreboard');
 let posts=0;
 const fetcher=async(path,opts)=>{const r=await fetch(s.base+path,opts);if(opts.method==='POST'){posts++;assert.equal(r.status,200);await r.json();throw Error('Connection lost after commit');}return r;};
 await syncOutbox({store,fetcher,locks:null});assert.equal((await store.get('outbox',row.id)).status,'retrying');
 const counts=async()=>Promise.all(['bills','debts','mutual_offsets','events','email_outbox','offline_publications'].map(async c=>(await s.db.many(c)).length));
 const committed=await counts();await retryQueued('alice',row.operationId,store);
 await syncOutbox({store,fetcher,locks:null});assert.equal(posts,1);const sent=await store.get('outbox',row.id);assert.equal(sent.status,'sent');assert.equal(sent.payload,null);assert.deepEqual(await counts(),committed);
 const debts=await s.db.many('debts',{bill_id:sent.serverBillId});assert.equal(debts.length,1);assert.equal(offsetAmount(debts[0]),20000);assert.equal(payableAmount(debts[0]),30000);assert.equal((await s.db.many('mutual_offsets')).length,1);
 assert.ok(s.sent.length>0);const mailCount=s.sent.length;
 const original=await body(s.bill('alice','bob'),row.requestId);
 const results=await Promise.all(Array.from({length:5},()=>s.call('/offline-publications','alice',original)));
 assert.ok(results.every(r=>r.status===200&&r.data.bill.id===sent.serverBillId));assert.deepEqual(await counts(),committed);assert.equal(s.sent.length,mailCount);
 const changed=await body({...s.bill('alice','bob'),title:'Changed'},row.requestId);assert.equal((await s.call('/offline-publications','alice',changed)).status,409);
 assert.deepEqual(await s.call('/offline-publications/'+row.requestId,'bob'),await s.call('/offline-publications/'+crypto.randomUUID(),'bob'));
 assert.equal((await s.call('/offline-publications/'+row.requestId,'stranger')).status,404);
});

test('concurrent first requests serialize, while stale friends, outings, recipients and draft versions are durable rejections',async t=>{
 const s=await fixture(t);const b=await body(s.bill('alice','bob'));
 const results=await Promise.all([s.call('/offline-publications','alice',b),s.call('/offline-publications','alice',b)]);
 assert.ok(results.every(r=>r.status===200),JSON.stringify(results));assert.equal(results[0].data.bill.id,results[1].data.bill.id);assert.equal((await s.db.many('bills')).length,1);assert.equal((await s.db.many('debts')).length,1);
 const cases=[['friend_changed',s.bill('alice','stranger')],['outing_changed',{...s.bill('alice','bob'),outingId:'removed'}]];
 await s.user('unjoined');await s.link('alice','unjoined');await s.db.update('users',{id:'unjoined'},{$set:{claimed:false}});
 cases.push(['recipient_unjoined',{...s.bill('alice','bob'),paidBy:'unjoined',participants:['alice','bob','unjoined']}]);
 for(const [code,bill] of cases){const req=await body(bill),r=await s.call('/offline-publications','alice',req);assert.equal(r.data.code,code);assert.equal(r.data.status,'rejected');assert.equal((await s.call('/offline-publications/'+req.requestId,'alice')).data.status,'rejected');assert.equal((await s.call('/offline-publications','alice',req)).data.status,'rejected');}
 const saved=(await s.call('/bills','alice',{bill:s.bill('alice','bob')})).data;
 const stale=await body({...saved,title:'Offline edit'},undefined,{id:saved.id,version:saved.version});await s.db.update('bills',{id:saved.id},{$inc:{version:1}});
 assert.equal((await s.call('/offline-publications','alice',stale)).data.code,'draft_conflict');assert.equal((await s.db.one('bills',{id:saved.id})).status,'draft');
 assert.equal((await s.db.many('bills',{status:'published'})).length,1);
 const obsolete={...b,requestId:crypto.randomUUID(),schemaVersion:999};assert.equal((await s.call('/offline-publications','alice',obsolete)).data.status,'rejected');assert.equal((await s.call('/offline-publications/'+obsolete.requestId,'alice')).data.code,'schema_version');
});

test('transaction failure rolls back publication, debts, offsets, events and email outbox; retry can commit',async t=>{
 const s=await fixture(t);await s.publish('bob','alice',20000);
 const collections=['bills','debts','mutual_offsets','events','email_outbox','offline_publications'];
 const snapshot=()=>Promise.all(collections.map(c=>s.db.many(c)));const before=await snapshot(),insert=s.db.insert;
 s.db.insert=async(c,...args)=>{if(c==='offline_publications')throw Error('Injected transaction failure');return insert(c,...args);};
 const req=await body(s.bill('alice','bob'));const failed=await s.call('/offline-publications','alice',req);assert.equal(failed.status,503);assert.deepEqual(await snapshot(),before);
 s.db.insert=insert;assert.equal((await s.call('/offline-publications','alice',req)).status,200);assert.equal((await s.db.many('mutual_offsets')).length,1);
});

test('a creator paying for a friend has access and receives repayment without a share',async t=>{
  const s=await fixture(t);
  await s.db.update('users',{id:'alice'},{$set:{payment_details:'Local test transfer instructions'}});
  const bill={...s.bill('alice','bob'),participants:['bob'],serviceCents:11,tipCents:5};
  const response=await s.call('/offline-publications','alice',await body(bill));
  assert.equal(response.status,200);
  const billId=response.data.bill.id;
  const state=async who=>(await s.call('/state',who)).data;
  const bob=await state('bob');
  assert.deepEqual(bob.bills.find(b=>b.id===billId).participants,['bob']);
  assert.deepEqual(bob.debts.map(d=>[d.creditor_id,d.debtor_id,d.amount]),[['alice','bob',50016]]);
  assert.equal(bob.people.find(p=>p.id==='alice').paymentDetails,'Local test transfer instructions');
  assert.ok((await state('alice')).bills.some(b=>b.id===billId));
  assert.equal((await state('stranger')).bills.length,0);
  const rejected=await s.call('/offline-publications','alice',await body({...bill,paidBy:'stranger'}));
  assert.equal(rejected.data.code,'friend_changed');

  await s.user('carol');
  await s.link('alice','carol');
  const otherPayer=await s.call('/offline-publications','alice',await body({...bill,paidBy:'carol'}));
  assert.equal(otherPayer.status,200);
  const carol=await state('carol');
  assert.deepEqual(carol.bills.find(b=>b.id===otherPayer.data.bill.id).participants,['bob']);
  assert.equal(carol.debts.find(d=>d.bill_id===otherPayer.data.bill.id).creditor_id,'carol');
  assert.equal((await state('stranger')).bills.length,0);
});

test('a six-person bill survives an unavailable server and reconnects with one share per friend',async t=>{
  const s=await fixture(t);
  const friends=['bob','cara','dani','emil','farah'];
  for(const friend of friends.slice(1)){await s.user(friend,{linked:false});await s.link('alice',friend);}
  const participants=['alice',...friends];
  const bill=s.bill('alice','bob');
  bill.participants=participants;
  bill.items[0]={...bill.items[0],quantity:6,allocations:participants.map(personId=>({personId,quantity:1}))};
  const store=createOfflineStore({indexedDB:new IDBFactory()});
  t.after(()=>store.close());
  await store.bind((await s.call('/state','alice')).data,'alice');
  const row=await enqueue('alice',bill,{store});
  await syncOutbox({store,locks:null,fetcher:async()=>new Response(null,{status:503})});
  assert.ok((await store.get('outbox',row.id)).payload);
  const methods=[];
  await retryQueued('alice',row.operationId,store);
  await syncOutbox({store,locks:null,fetcher:(path,opts)=>{
    methods.push(opts.method);
    return fetch(s.base+path,opts);
  }});
  assert.deepEqual(methods,['GET','POST']);
  assert.equal((await store.get('outbox',row.id)).status,'sent');
  assert.equal((await s.db.many('bills',{status:'published'})).length,1);
  assert.deepEqual((await s.db.many('debts')).map(d=>d.debtor_id).sort(),friends);
  assert.deepEqual((await s.db.many('email_outbox',{kind:'owed',status:'sent'})).map(m=>m.user_id).sort(),friends);
});
