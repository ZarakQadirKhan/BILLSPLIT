import test from 'node:test';
import assert from 'node:assert/strict';
import {stateResponse} from '../server/state-sync.js';
import {expandState} from '../src/offline/state-sync.js';
import {pilotConfig} from '../server/whatsapp/pilot.js';
import {offlineServer} from './helpers/offline-server.js';
import {reachable} from '../src/offline/connection.js';

test('sync handles removals, reordered bills, changed payments and cold instances',()=>{
  const state={user:{id:'a'},bills:[{id:1},{id:2},{id:3}],debts:[{paid:0}],events:[]};
  const first=stateResponse(state,'start');
  const prior={state,cursor:first.cursor};
  const unchanged=stateResponse(state,first.cursor);
  assert.deepEqual(unchanged.fields,{});
  assert.deepEqual(unchanged.arrays,{});
  const changed={...state,bills:[{id:3},{id:1}],debts:[{paid:10}]};
  const next=stateResponse(changed,first.cursor);
  assert.deepEqual(next.arrays.bills,[2,0]);
  assert.deepEqual(expandState(next,prior),changed);
  assert.throws(()=>expandState(next,null));
  assert.deepEqual(expandState(stateResponse(changed,'missing'),null),changed);
  assert.equal(stateResponse({...state,user:{id:'b'}},first.cursor).base,null);
});

test('authenticated incremental reads match full ledger and isolate optional services',async t=>{
  const s=await offlineServer();
  t.after(()=>s.close());
  await s.user('alice');await s.user('bob');await s.link('alice','bob');
  await s.publish('alice','bob');
  async function read(cursor){
    const response=await fetch(s.base+'/api/state',{headers:{Authorization:'Bearer alice','X-Paisay-Sync':cursor,'X-Paisay-Scores':'1'}});
    assert.equal(response.status,200);
    assert.match(response.headers.get('server-timing'),/^ledger;dur=/);
    return response.json();
  }
  assert.equal((await fetch(s.base+'/api/state/activity')).status,401);
  const first=await read('start');
  const state=expandState(first);
  assert.equal(state.events,null);
  const activity=(await s.call('/state/activity','alice')).data;
  const full=(await s.call('/state','alice')).data;
  assert.deepEqual(activity.events,full.events);
  assert.deepEqual(state.bills,full.bills);
  assert.deepEqual(state.debts,full.debts);
  const next=await read(first.cursor);
  assert.equal(next.arrays.bills,undefined);
  assert.equal(next.fields.bills,undefined);
  assert.deepEqual(expandState(next,{state,cursor:first.cursor}),full);
  const {many,one}=s.db;
  s.db.many=(name,...args)=>['events','email_outbox'].includes(name)?Promise.reject(Error('unavailable')):many(name,...args);
  s.db.one=(name,...args)=>name==='wa_links'?Promise.reject(Error('unavailable')):one(name,...args);
  const partial=expandState(await read(next.cursor),{state:full,cursor:next.cursor});
  assert.deepEqual(partial.debts,full.debts);
  assert.equal(partial.events,null);
  assert.equal(partial.user.whatsAppLinked,null);
});

test('server probe requires an actual healthy response',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true}));
  assert.equal(await reachable(),true);
  fetch.mock.mockImplementation(async()=>new Response('captive portal'));
  assert.equal(await reachable(),false);
});

test('extra OpenClaw recipients are additive, normalized and unique',()=>{
  const env=process.env;
  try{
    process.env={...env,WHATSAPP_TRANSPORT:'openclaw',PD_RELAY_RECIPIENTS:'12025550101',PD_RELAY_EXTRA_RECIPIENTS:'+12025550102, +12025550101'};
    assert.deepEqual(pilotConfig().recipients,['12025550101','12025550102']);
  }finally{process.env=env;}
});

test('large launches stream active bills first and restore complete history in order',async()=>{
  const {sendState}=await import('../server/state-sync.js');
  const {receiveLaunch}=await import('../src/offline/state-sync.js');
  const bills=Array.from({length:30},(_,id)=>({id,title:'کھانا',status:id===27?'draft':'published'}));
  const state={user:{id:'owner'},bills,debts:[{bill_id:25,status:'assigned'}]};
  let prefix,history,preview;
  sendState({type(){},write:s=>prefix=s,end:s=>history=s},state,'start',true);
  const bytes=new TextEncoder().encode(prefix+history);
  const body=new ReadableStream({start(c){
    for(let i=0;i<bytes.length;i+=23)c.enqueue(bytes.slice(i,i+23));
    c.close();
  }});
  const full=expandState(await receiveLaunch(new Response(body),s=>preview=s));
  assert.deepEqual(preview.bills.map(b=>b.id),[...bills.slice(0,20).map(b=>b.id),25,27]);
  assert.deepEqual(full,state);
  await assert.rejects(receiveLaunch(new Response(prefix)));
});
