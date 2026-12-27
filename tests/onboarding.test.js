import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineServer} from './helpers/offline-server.js';

test('public availability exposes only a boolean, registration remains authoritative and separately limited',async t=>{
  const s=await offlineServer();
  t.after(()=>s.close());
  const check=username=>s.call('/username-availability','',{username});
  assert.equal((await check('bad name')).status,400);
  assert.deepEqual((await check('Maya_123')).data,{available:true});
  const profile={name:'Maya',username:'maya_123'};
  assert.equal((await s.call('/register','',profile)).status,201);
  assert.deepEqual((await check('MAYA_123')).data,{available:false});
  assert.equal((await s.call('/register','',profile)).status,409);
  for(let i=0;i<28;i++)await check('user_'+i);
  assert.equal((await check('another')).status,429);
  assert.equal((await s.call('/register','',{...profile,username:'new_maya'})).status,201);
});
