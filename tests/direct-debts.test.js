import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineServer} from './helpers/offline-server.js';
import {sanitizeState} from '../src/offline/storage.js';
import {payableAmount,offsetAmount} from '../shared/payments.js';

test('direct debts use the existing ledger, reject unauthorized participants, and publish once per request',async()=>{
  const app=await offlineServer();
  try{
    for(const user of ['alice','bob','stranger'])await app.user(user);
    await app.link('alice','bob');
    const create=(overrides={})=>app.call('/direct-debts','alice',{
      personId:'bob',direction:'they_owe',amountCents:240000,note:'Doomsday ticket',requestId:crypto.randomUUID(),...overrides
    });
    assert.equal((await create({personId:'alice'})).status,400);
    assert.equal((await create({personId:'stranger'})).status,403);
    assert.equal((await create({amountCents:0})).status,400);
    assert.equal((await create({direction:'both'})).status,400);
    assert.equal((await app.db.many('bills')).length,0);
    const requestId=crypto.randomUUID();
    const duplicate=await Promise.all([create({requestId}),create({requestId})]);
    assert.ok(duplicate.every(r=>r.status===200),JSON.stringify(duplicate));
    const bill=duplicate[0].data;
    assert.equal(duplicate[1].data.id,bill.id);
    assert.equal((await create({requestId,amountCents:100})).status,409);
    assert.equal(bill.status,'published');assert.equal(bill.directDebt,true);assert.equal(bill.title,'Doomsday ticket');
    const state=async user=>(await app.call('/state',user)).data;
    const bob=await state('bob');
    assert.ok(bob.events.some(e=>e.bill_id===bill.id&&e.message.includes('Debt recorded')));
    assert.ok(sanitizeState(bob).bills.find(b=>b.id===bill.id).directDebt);
    assert.equal((await state('stranger')).bills.length,0);
    assert.equal((await app.db.many('email_outbox')).length,0);
    const [debt]=bob.debts;
    assert.equal(bob.debts.length,1);
    assert.equal(debt.debtor_id,'bob');assert.equal(debt.creditor_id,'alice');
    assert.equal(payableAmount(debt),240000);
    assert.equal((await app.call('/debts/'+debt.id+'/action','bob',{action:'dispute',note:'Checking the ticket'})).status,200);
    const report=await app.call('/repayments','bob',{debtIds:[debt.id],amountCents:100000,requestId:crypto.randomUUID()});
    assert.equal(report.data.status,'pending');
    assert.equal((await app.call('/repayments/'+encodeURIComponent(report.data.id)+'/action','alice',{action:'confirm'})).status,200);
    assert.equal(payableAmount((await state('alice')).debts[0]),140000);
    const reverse=await create({direction:'i_owe',amountCents:40000,note:''});
    assert.equal(reverse.status,200);
    const updated=(await state('alice')).debts;
    const before=updated.find(d=>d.id===debt.id),after=updated.find(d=>d.bill_id===reverse.data.id);
    assert.equal(after.debtor_id,'alice');assert.equal(after.creditor_id,'bob');
    assert.equal(payableAmount(after),0);assert.equal(offsetAmount(after),40000);
    assert.equal(payableAmount(before),100000);assert.equal(offsetAmount(before),40000);
  }finally{await app.close();}
});
