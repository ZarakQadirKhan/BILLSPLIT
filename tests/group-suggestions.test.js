import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {offlineServer} from './helpers/offline-server.js';
import {candidates,discoverGroups} from '../server/group-suggestions.js';

const members=['alice','bob','cara'];
async function setup(t,options={}) {
  const app=await offlineServer({cronSecret:'test-cron',...options});
  t.after(()=>app.close());
  for (const id of [...members,'dave']) await app.user(id);
  for (const [i,id] of members.entries()) await app.link(id,members[(i+1)%3]);
  await app.publish('alice','bob',1000);
  await app.publish('bob','cara',1000);
  return app;
}
async function pending(app) {
  for(let i=0;i<100;i++) {
    const plan=await app.db.one('group_plans',{status:'pending'});
    if(plan) return plan;
    await delay(30);
  }
  assert.fail('Expected an automatic plan');
}
const review=(app,p,id,action='approve')=>app.call('/group-plans/'+p.id,id,{action});
const sweep=app=>app.call('/cron/payment-reviews','test-cron');

test('automatic discovery notifies all and only members, no writes on sync or before unanimous approval', async t=>{
  const app=await setup(t);
  const p=await pending(app);
  assert.equal(p.automatic,true);
  assert.deepEqual(p.approved,[]);
  const before=await app.db.many('debts');
  const hook=app.db.afterCommit;
  let scheduled=0;
  app.db.afterCommit=(written,users)=>{scheduled++;hook(written,users);};
  for(const id of [...members,'dave']){
    const {data}=await app.call('/state',id);
    const expected=id==='dave'?0:1;
    assert.equal(data.events.filter(e=>e.group_plan_id===p.id).length,expected);
    assert.equal(data.groupPlans.length,expected);
    if(expected){
      const plan=data.groupPlans[0];
      assert.equal(plan.originalTransfers,2);
      assert.equal(plan.replacementTransfers,1);
      assert.ok([...plan.before,...plan.after].every(l=>[l.from,l.to].includes(id)));
    }
  }
  assert.equal(scheduled,0);
  assert.equal((await review(app,p,'dave')).status,404);
  for(const id of ['alice','alice','bob']) assert.equal((await review(app,p,id)).data.status,'pending');
  assert.deepEqual(await app.db.many('debts'),before);
  for(const result of await Promise.all([review(app,p,'cara'),review(app,p,'cara')]))
    assert.equal(result.data.status,'applied');
  const open=await app.db.many('debts',{status:{$ne:'confirmed'}});
  assert.deepEqual(open.map(d=>[d.debtor_id,d.creditor_id,d.amount]),[['cara','alice',1000]]);
});

test('declines suppress repeats and concurrent sweeps cannot create duplicates',async t=>{
  const app=await setup(t),p=await pending(app);
  assert.equal((await review(app,p,'bob','decline')).data.status,'declined');
  await sweep(app);
  assert.equal(await app.db.one('group_plans',{status:'pending'}),null);
  const d=await app.db.one('debts',{creditor_id:'alice'});
  await app.db.update('debts',{id:d.id},{$set:{paid_amount:100}});
  await app.db.update('debts',{creditor_id:'bob'},{$set:{paid_amount:100}});
  const run=()=>discoverGroups(app.db,async()=>{});
  await Promise.all([run(),run()]);
  assert.equal((await app.db.many('group_plans',{status:'pending'})).length,1);
  const next=await pending(app);
  await review(app,next,'alice');
  await app.db.update('debts',{id:d.id},{$set:{status:'disputed'}});
  await sweep(app);
  assert.equal((await review(app,next,'bob')).data.status,'expired');
  assert.equal(await app.db.one('group_plans',{status:'pending'}),null);
  assert.equal((await app.db.many('debts')).length,2);
});

test('expired suggestions cannot apply or immediately reappear',async t=>{
  let time=Date.now();
  const app=await setup(t,{clock:()=>new Date(time)}),p=await pending(app);
  time+=86400001;
  await sweep(app);
  assert.equal((await review(app,p,'alice')).data.status,'expired');
  assert.equal(await app.db.one('group_plans',{status:'pending'}),null);
});

test('mutual friends only, exclude pending and disputed debts, prefer larger savings', async()=>{
  const contacts=members.flatMap(owner_id=>members.map(person_id=>({owner_id,person_id})));
  const debts=members.map((debtor_id,i)=>({debtor_id,creditor_id:members[(i+1)%3],status:'assigned',amount:500}));
  assert.deepEqual(await candidates(debts,contacts),[{members,saved:3}]);
  assert.deepEqual(await candidates(debts,contacts.filter(c=>c.owner_id!=='cara')),[]);
  for(const status of ['marked_paid','disputed'])
    assert.deepEqual(await candidates([{...debts[0],status},...debts.slice(1)],contacts),[]);
});

test('a blocked detector cannot hold up publication or signed-in state sync',async t=>{
  const app=await offlineServer();
  t.after(()=>app.close());
  for(const id of members) await app.user(id);
  for(const [i,id] of members.entries()) await app.link(id,members[(i+1)%3]);
  await app.publish('alice','bob',1200);
  await app.db.drainBackground();
  const many=app.db.many;
  const entered=Promise.withResolvers(), gate=Promise.withResolvers();
  app.db.many=async(name,filter,...args)=>{
    if(name==='group_plans' && filter.status==='pending'){
      entered.resolve();
      await gate.promise;
    }
    return many(name,filter,...args);
  };
  const alarm=setTimeout(()=>{entered.reject(Error('Detector did not start')); gate.resolve();},4000);
  try {
    await app.publish('bob','cara',1200);
    await entered.promise;
    const state=await app.call('/state','bob');
    assert.equal(state.status,200);
    assert.equal(state.data.groupPlans.length,0);
    assert.equal(state.data.debts.length,2);
    assert.ok(app.db.drainBackground(), "Discovery should still be waiting");
  } finally {
    clearTimeout(alarm);
    gate.resolve();
    app.db.many=many;
  }
  await app.db.drainBackground();
  assert.equal((await app.call('/state','bob')).data.groupPlans.length,1);
});
