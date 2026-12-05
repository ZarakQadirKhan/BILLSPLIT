import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {offlineServer} from './helpers/offline-server.js';

test('retrying an explicit save creates one server draft and cannot overwrite changed work',async t=>{
  const app=await offlineServer();t.after(()=>app.close());
  const a=await app.user('alice'),b=await app.user('bob');await app.link(a,b);
  const bill=app.bill(a,b),draftKey=randomUUID();
  const save=()=>app.call('/bills',a,{bill,draftKey});
  const responses=await Promise.all([save(),save()]);
  assert.ok(responses.every(r=>r.status===201&&r.data.id===draftKey&&r.data.version===1));
  assert.equal((await app.call('/bills',a,{bill:{...bill,title:'Changed'},draftKey})).status,409);
  assert.equal((await app.call('/bills',b,{bill:app.bill(b,a),draftKey})).status,409);
  assert.equal((await app.db.many('bills')).length,1);
  assert.equal((await app.db.many('debts')).length,0);
});

test('discard checks the owner and version, tolerates retries and preserves published debts',async t=>{
  const app=await offlineServer();
  t.after(()=>app.close());
  const alice=await app.user('alice'),bob=await app.user('bob');
  await app.link(alice,bob);
  const draftKey=randomUUID(),bill=app.bill(alice,bob);
  const save=()=>app.call('/bills',alice,{bill,draftKey});
  assert.equal((await save()).status,201);
  const discard=(user,version)=>app.call('/bills/'+draftKey+'/discard',user,{version});
  assert.equal((await discard('invalid-session',1)).status,401);
  assert.equal((await discard(bob,1)).status,404);
  assert.equal((await discard(alice,2)).status,409);
  assert.ok(await app.db.one('bills',{id:draftKey}));
  const results=await Promise.all([discard(alice,1),discard(alice,1)]);
  assert.deepEqual(results.map(r=>r.status),[200,200]);
  assert.equal(await app.db.one('bills',{id:draftKey}),null);
  assert.equal((await save()).status,409);
  assert.equal((await app.db.many('discarded_drafts')).length,1);
  const published=await app.publish(alice,bob,12000);
  assert.equal((await app.call('/bills/'+published.id+'/discard',alice,{version:published.version})).status,409);
  assert.equal((await app.db.one('bills',{id:published.id})).status,'published');
  assert.equal((await app.db.one('debts',{bill_id:published.id})).amount,12000);
});
