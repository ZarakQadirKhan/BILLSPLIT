import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createOfflineStore,sanitizeState} from '../src/offline/storage.js';
import {enqueue,editQueued,cancelQueued,retryQueued} from '../src/offline/outbox.js';
import {syncOutbox,retryDelay,retryAfterMs} from '../src/offline/sync.js';
import {loadState} from '../src/offline/client.js';
import {billWithTax} from './helpers/bills.js';
import {newRideBill} from '../shared/calculations.js';
const bill=()=>({...billWithTax('a'),title:'Offline meal',participants:['a','b'],items:[{id:'meal',name:'Meal',quantity:1,unitPriceCents:50000,allocations:[{personId:'b',quantity:1}]}]});
const state=()=>({user:{whatsAppLinked:true,id:'a',name:'Ali',claimed:true,recoveryCode:'SECRET',email:'SECRET',paymentDetails:'SECRET'},people:[{id:'a',name:'Ali',claimed:true},{id:'b',name:'B',claimed:true,email:'SECRET',paymentDetails:'SECRET'}],bills:[{...bill(),id:'old',status:'published',photo:'SECRET'}],debts:[{id:'debt',bill_id:'old',amount:100,reference:'SECRET',note:'SECRET'}],outings:[],events:[{message:'SECRET'}],emailDelivery:{body:'SECRET'}});
async function setup(){const indexedDB=new IDBFactory(),store=createOfflineStore({indexedDB});await store.bind(state(),'test-session');return {store,indexedDB};}
const response=(status,data,headers={})=>new Response(JSON.stringify(data),{status,headers});
const success=row=>response(200,{requestId:row.requestId,bill:{id:'published',status:'published'}});

test('offline snapshots isolate accounts, sanitize private values and never fall back on online auth errors',async()=>{
 const {store}=await setup();assert.ok(!JSON.stringify(sanitizeState(state())).includes('SECRET'));
 assert.equal((await store.cached('test-session')).state.user.id,'a');assert.equal(await store.cached('another-session'),null);
 const offline=await loadState({store,token:'test-session',request:async()=>{throw {network:true};}});assert.equal(offline.state.user.id,'a');
 const unavailable=await loadState({store,token:'test-session',request:async()=>{throw {status:503};}});
 assert.equal(unavailable.offline,true);assert.equal(unavailable.state.user.id,'a');
 await assert.rejects(loadState({store,token:'unknown-session',request:async()=>{throw {status:503};}}));
 for(const status of [401,403]){await store.bind(state(),'test-session');const result=await loadState({store,token:'test-session',request:async()=>{throw {status};}});assert.equal(result.state,null);assert.equal(result.authRequired,true);assert.equal(await store.cached('test-session'),null);}
 const fresh=await loadState({store,token:'new',request:async()=>{throw {network:true};}});assert.equal(fresh.connectOnce,true);
 await store.bind({...state(),user:{id:'b',name:'B',claimed:true}},'other');assert.equal(await store.cached('test-session'),null);assert.equal((await store.cached('other')).state.user.id,'b');await store.close();
});

test('migration is allowlisted, transactional, idempotent and preserves incomplete food and ride drafts across reopens',async()=>{
 const {store,indexedDB}=await setup(),values=new Map(),storage={getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
 const dirty={...bill(),title:'',photo:'SECRET',items:[{...bill().items[0],name:'',ocr:'SECRET'}]};
 values.set('tab-together-drafts:a',JSON.stringify([{id:'draft',bill:dirty,updatedAt:1},{id:'bad',bill:{items:null},updatedAt:2}]));
 await store.migrateDrafts('a',storage);assert.equal(values.size,0);await store.migrateDrafts('a',storage);assert.equal((await store.list('drafts','a')).length,1);assert.ok(!JSON.stringify(await store.list('drafts','a')).includes('SECRET'));
 await store.saveDraft('a','ride',{...newRideBill('a'),title:'Offline ride',fareCents:90000,participants:['a','b']});
 await store.close();const reopened=createOfflineStore({indexedDB});assert.equal((await reopened.list('drafts','a')).length,2);assert.equal((await reopened.list('drafts','b')).length,0);
 values.set('tab-together-drafts:a','not json');await reopened.migrateDrafts('a',storage);assert.equal(values.get('tab-together-drafts:a'),'not json');
 await reopened.close();
});

test('durable queue edits replace one operation, cancellation only precedes transmission, and sent metadata expires safely',async()=>{
 const {store,indexedDB}=await setup();let row=await enqueue('a',bill(),{store});row=await editQueued('a',row.operationId,{...bill(),title:'Edited'},store);assert.equal((await store.list('outbox','a')).length,1);assert.equal(row.payload.bill.title,'Edited');
 await store.close();const reopened=createOfflineStore({indexedDB});assert.equal((await reopened.list('outbox','a'))[0].fingerprint,row.fingerprint);
 await syncOutbox({store:reopened,locks:null,fetcher:async()=>{throw Error('Unknown network outcome SECRET');}});
 const retry=await reopened.get('outbox',row.id);assert.equal(retry.status,'retrying');assert.equal(retry.transmissionStarted,true);assert.equal(retry.lastError,'network');assert.ok(!JSON.stringify(retry).includes('SECRET'));
 await assert.rejects(editQueued('a',row.operationId,bill(),reopened),/Sending already/);await assert.rejects(cancelQueued('a',row.operationId,reopened),/may have reached/);
 await retryQueued('a',row.operationId,reopened);let calls=0;await syncOutbox({store:reopened,locks:null,fetcher:async(path,options)=>{calls++;assert.equal(options.method,'GET');return success(row);}});assert.equal(calls,1);assert.equal((await reopened.get('outbox',row.id)).status,'sent');assert.equal((await reopened.get('outbox',row.id)).payload,null);
 const cancel=await enqueue('a',bill(),{store:reopened});await cancelQueued('a',cancel.operationId,reopened);assert.equal((await reopened.get('outbox',cancel.id)).status,'cancelled');
 const unsent=await enqueue('a',bill(),{store:reopened});await reopened.put('outbox',{...unsent,status:'needs_attention'});
 await syncOutbox({store:reopened,locks:null,now:()=>Date.now()+31*86400000,fetcher:async()=>assert.fail('No pending retry expected')});assert.equal(await reopened.get('outbox',row.id),undefined);assert.equal(await reopened.get('outbox',cancel.id),undefined);assert.ok(await reopened.get('outbox',unsent.id));
 await reopened.close();
});

test('sync handles concurrent tabs, expired leases, stable order, bounded backoff, retry-after, auth and permanent failures',async()=>{
 const {store,indexedDB}=await setup(),second=createOfflineStore({indexedDB});const row=await enqueue('a',bill(),{store});let sends=0;
 const fetcher=async()=>{sends++;await new Promise(r=>setTimeout(r,10));return success(row);};await Promise.all([syncOutbox({store,fetcher,locks:null}),syncOutbox({store:second,fetcher,locks:null})]);assert.equal(sends,1);
 await store.lease('crashed',0,1);const next=await enqueue('a',bill(),{store});await syncOutbox({store,locks:null,fetcher:async()=>response(429,{private:'SECRET'},{'Retry-After':'12'})});const pending=await store.get('outbox',next.id);assert.equal(pending.lastError,'temporary');assert.ok(pending.nextRetryAt>Date.now()+10000);
 assert.ok(retryDelay(99,()=>1)<=375000);assert.equal(retryAfterMs('999999999'),3600000);
 await retryQueued('a',next.operationId,store);assert.equal((await store.get('outbox',next.id)).nextRetryAt,pending.nextRetryAt);
 await syncOutbox({store,locks:null,now:()=>pending.nextRetryAt+1,fetcher:async()=>response(401,{private:'SECRET'})});assert.equal(await store.get('auth','current'),undefined);assert.equal((await store.get('outbox',next.id)).lastError,'auth');assert.ok((await store.get('outbox',next.id)).payload);
 await store.bind(state(),'test-session');await syncOutbox({store,locks:null,now:()=>pending.nextRetryAt+1,fetcher:async()=>response(200,{status:'rejected',code:'outing_changed'})});assert.equal((await store.get('outbox',next.id)).status,'needs_attention');assert.equal((await store.get('outbox',next.id)).definitelyRejected,true);
 let repeated=0;await syncOutbox({store,locks:null,fetcher:async()=>{repeated++;}});assert.equal(repeated,0);
 await store.clear('a');assert.ok(await store.get('outbox',next.id));await store.clear('a',true);assert.equal((await store.list('outbox','a')).length,0);assert.equal(await store.get('auth','current'),undefined);
 await second.close();await store.close();
});

test('a crash between durable enqueue and editor cleanup cannot resurrect or resend the source draft',async()=>{
 const {store,indexedDB}=await setup(),b={...bill(),_localDraftId:'source-draft'};
 await store.saveDraft('a','source-draft',b);const first=await enqueue('a',b,{store});assert.equal((await store.list('drafts','a')).length,0);
 await store.close();const reopened=createOfflineStore({indexedDB});await reopened.saveDraft('a','source-draft',b);assert.equal((await reopened.list('drafts','a')).length,0);
 const second=await enqueue('a',b,{store:reopened});assert.equal(second.requestId,first.requestId);assert.equal((await reopened.list('outbox','a')).length,1);
 await assert.rejects(enqueue('a',{...b,title:'Changed after queue'},{store:reopened}),/already queued/);await reopened.close();
});

test('queued bills wait for a verified phone and survive a link being removed',async()=>{
 const {store}=await setup();
 try{
  const row=await enqueue('a',bill(),{store});
  await store.markWhatsAppUnlinked('different-session');
  assert.equal((await store.cached('test-session')).state.user.whatsAppLinked,true);
  await store.markWhatsAppUnlinked('test-session');
  const locked=(await store.cached('test-session')).state;
  assert.equal(locked.user.whatsAppLinked,false);
  assert.deepEqual(locked.bills,[]);
  for(const user of [{id:'a'}, locked.user]){
   await store.bind({user},'test-session');
   let requests=0;
   await syncOutbox({store,locks:null,fetcher:async()=>{requests++;return success(row);}});
   assert.equal(requests,0);
   assert.equal((await store.get('outbox',row.id)).status,'queued');
  }
  await store.bind(state(),'test-session');
  await syncOutbox({store,locks:null,fetcher:async()=>response(428,{code:'whatsapp_link_required'})});
  assert.equal((await store.get('outbox',row.id)).status,'retrying');
  assert.ok((await store.get('outbox',row.id)).payload);
  assert.equal((await store.get('outbox',row.id)).lastError,'whatsapp_link_required');
  assert.equal((await store.cached('test-session')).state.user.whatsAppLinked,false);
  await syncOutbox({store,locks:null,fetcher:()=>assert.fail('Wait for verified linking')});
  await store.bind(state(),'test-session');
  await syncOutbox({store,locks:null,fetcher:async()=>success(row)});
  assert.equal((await store.get('outbox',row.id)).status,'sent');
 }finally{await store.close();}
});

test('the saved profile thumbnail survives an offline reopen and stays scoped to the current account and version',async()=>{
 const {store,indexedDB}=await setup();
 const snapshot=state();
 snapshot.user.photoVersion='first';
 snapshot.people[1].photoVersion='other';
 await store.bind(snapshot,'test-session');
 const blob=new Blob(['thumbnail'],{type:'image/jpeg'});
 await store.savePhoto('b','other','test-session',blob);
 await store.savePhoto('a','first','test-session',blob);
 assert.equal(await (await store.profilePhoto('b','other','test-session')).text(),'thumbnail');
 await store.savePhoto('stranger','unknown','test-session',blob);
 assert.equal(await store.profilePhoto('stranger','unknown','test-session'),null);
 assert.equal(await store.profilePhoto('a','first','another-session'),null);
 const cached=(await store.cached('test-session')).state;
 assert.equal(cached.user.photoVersion,'first');
 assert.equal(cached.people[1].photoVersion,'other');
 assert.equal(Object.values(cached.user).some(value=>value instanceof Blob),false);

 await store.close();
 const reopened=createOfflineStore({indexedDB});
 try{
  assert.equal(await (await reopened.profilePhoto('a','first','test-session')).text(),'thumbnail');
  await reopened.bind({...snapshot,user:{...snapshot.user,photoVersion:'second'}},'test-session');
  await reopened.savePhoto('a','first','test-session',blob); // Late response for a retired version.
  assert.equal(await reopened.profilePhoto('a','first','test-session'),null);
  assert.deepEqual((await reopened.list('meta','a')).filter(row=>row.blob).map(row=>row.personId),['b']);
  await reopened.savePhoto('a','second','test-session',blob);
  await reopened.bind({...snapshot,user:{...snapshot.user,photoVersion:null}},'test-session');
  assert.equal(await reopened.profilePhoto('a','second','test-session'),null);
  await reopened.bind({...snapshot,people:[]},'test-session');
  assert.equal(await reopened.profilePhoto('b','other','test-session'),null);
  assert.deepEqual((await reopened.list('meta','a')).filter(row=>row.blob),[]);
 }finally{await reopened.close();}
});
