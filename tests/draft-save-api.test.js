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
