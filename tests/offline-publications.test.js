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
