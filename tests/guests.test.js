import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {offlineServer} from './helpers/offline-server.js';
import {newGuestId,resolveParticipant,CREATE_GUEST} from '../shared/guests.js';
import {newRideBill,calculate} from '../shared/calculations.js';
import {createOfflineStore} from '../src/offline/storage.js';
import {withLocalGuests,queueGuest} from '../src/offline/guests.js';
import {enqueue} from '../src/offline/outbox.js';
import {syncOutbox} from '../src/offline/sync.js';
import {queueDailyReminders} from '../server/reminders.js';
import {receiptPatch} from '../server/assistant-drafts.js';
import {PUBLICATION_VERSION,publicationPayload} from '../shared/publication.js';
import {payableAmount,pendingAmount} from '../shared/payments.js';
import {balances,preparePayment} from '../server/assistant-ledger.js';

test('exact names resolve only when unique; similar names need a choice; receipt staff and shop labels cannot assign a share',()=>{
  const guest={id:newGuestId(),name:'Adeel',guest:true},friend={id:'adil',name:'Adil',username:'adil'};
  assert.equal(resolveParticipant('Adeel',[guest,friend]).id,guest.id);
  const result=resolveParticipant('Aadil',[guest,friend]);
  assert.ok(!result.id && result.options.some(([v])=>v===CREATE_GUEST) && result.options.some(([v])=>v===friend.id));
  assert.equal(resolveParticipant('Adeel',[guest,{...friend,name:'Adeel'}]).options.length,2);
  const patch=label=>receiptPatch({title:'Ali',items:[{name:'Tea',quantity:2,shareLabel:label}],charges:{}}).patch.items[0];
  for(const label of [null,'Ali','Server: Ahmed','For: Ali'])assert.equal(patch(label).servings,null);
  assert.deepEqual(patch('For: Adeel').servings,[[{person:'Adeel',quantity:2}]]);
});

test('private guest book, fractional items, fee allocation, creditor rules and idempotent external receipts',async()=>{
  const app=await offlineServer();
  try{
    await app.user('owner');await app.user('friend');await app.user('stranger');await app.link('owner','friend');
    const id=newGuestId(), name='Ali',add=(user,data)=>app.call('/guests',user,data);
    await Promise.all([add('owner',{id,name}),add('owner',{id,name})]);
    await add('owner',{id:newGuestId(),name});
    assert.equal((await app.db.many('guests',{owner_id:'owner'})).length,2);
    assert.equal(await app.db.one('users',{id}),null);
    assert.equal((await add('stranger',{id,name})).status,409);
    const bill=app.bill('owner',id,100000);
    bill.items[0].allocations=[{personId:'owner',quantity:.25},{personId:id,quantity:.75}];
    bill.participants.push('friend');
    Object.assign(bill,{discount:{...bill.discount,type:'percent',rate:10},deliveryCents:2000,tipCents:1000,serviceCents:3000,
      tax:{...bill.tax,type:'fixed',amountCents:4000},payments:[{personId:'owner',amountCents:50000},{personId:'friend',amountCents:50000}]});
    const calc=calculate(bill);assert.equal(calc.total,100000);assert.equal(calc.shares[id].total,73750);
    const saved=await app.call('/bills','owner',{bill});assert.equal(saved.status,201,JSON.stringify(saved.data));
    const publish=await app.call('/bills/'+saved.data.id+'/publish','owner',{version:saved.data.version});
    assert.equal(publish.status,200,JSON.stringify(publish.data));
    const state=async user=>(await app.call('/state',user)).data;
    const mine=await state('owner'),their=await state('friend'),outside=await state('stranger');
    assert.equal(mine.guests.length,2);assert.equal(their.guests.length,0);assert.deepEqual(their.billGuests.map(g=>g.id),[id]);
    assert.equal(outside.billGuests.length,0);assert.ok(!JSON.stringify(outside).includes(id));
    assert.equal((await app.call('/bills','friend',{bill:app.bill('friend',id)})).status,400);
    const debt=mine.debts.find(d=>d.creditor_id==='friend');
    assert.equal(mine.debts.reduce((s,d)=>s+d.amount,0),calc.shares[id].total);
    const receive=(user,amount,key)=>app.call('/repayments/received',user,{debtIds:[debt.id],amountCents:amount,requestId:key,note:'cash at dinner'});
    assert.equal((await receive('stranger',100,'outside-guest')).status,403);
    const both=await Promise.all([receive('owner',500,'first-guest-receipt'),receive('owner',500,'first-guest-receipt')]);
    assert.ok(both.every(r=>r.status===201),JSON.stringify(both));assert.equal(both[0].data.id,both[1].data.id);
    assert.equal(both[0].data.note,'cash at dinner');assert.equal(both[0].data.recorded_by,'owner');assert.equal(both[0].data.creditor_id,'friend');
    assert.equal((await receive('owner',501,'first-guest-receipt')).status,409);
    assert.equal((await receive('owner',debt.amount,'over-payment')).status,409);
    assert.equal((await receive('friend',debt.amount-500,'second-guest-receipt')).status,201);
    const settled=await app.db.one('debts',{id:debt.id});assert.equal(settled.paid_amount,debt.amount);assert.equal(settled.status,'confirmed');
    await queueDailyReminders(app.db,{now:new Date('2026-12-02T19:00:00Z')});
    for(const collection of ['events','email_outbox'])assert.equal((await app.db.many(collection,{user_id:id})).length,0);
    const ride={...newRideBill('owner'),participants:['owner',id],fareCents:50001,paidBy:id};
    const draft=await app.call('/bills','owner',{bill:ride});assert.equal(draft.status,201);
    const guestRide=await app.call('/bills/'+draft.data.id+'/publish','owner',{version:draft.data.version});
    assert.equal(guestRide.status,200);
    const rideDebt=await app.db.one('debts',{bill_id:draft.data.id,creditor_id:id});
    assert.equal(rideDebt.debtor_id,'owner');
    assert.equal(rideDebt.amount,calculate(ride).shares.owner.total);
    await app.user('Ali');assert.equal((await state('Ali')).debts.length,0);
  }finally{await app.close();}
});

test('guest payers can receive partial and full repayments recorded once by the actual debtor',async()=>{
  const app=await offlineServer();
  try{
    await app.user('owner');await app.user('friend');await app.link('owner','friend');
    const guest=newGuestId();
    await app.call('/guests','owner',{id:guest,name:'Nadia'});
    const bill={...app.bill('owner','friend',100000),title:'Guest paid for dinner',participants:['owner','friend',guest],paidBy:guest};
    const sent=await app.call('/offline-publications','owner',{
      ...publicationPayload(bill),schemaVersion:PUBLICATION_VERSION,requestId:crypto.randomUUID()
    });
    assert.equal(sent.status,200,JSON.stringify(sent.data));
    const debt=await app.db.one('debts',{bill_id:sent.data.bill.id});
    assert.equal(debt.creditor_id,guest);assert.equal(debt.debtor_id,'friend');assert.equal(debt.amount,100000);
    assert.match(app.sent.find(m=>m.to==='friend@example.test').text,/Nadia · Guest/);
    assert.match((await balances(app.db,'friend',{view:'I owe',friend:'Nadia'})).rows[0].person,/Nadia · Guest/);
    assert.equal((await app.call(`/debts/${debt.id}/action`,'friend',{action:'accept'})).status,200);
    const {summary}=await preparePayment(app.db,'friend',{recipient:'Nadia',bills:[bill.title],amountCents:30000});
    assert.equal(summary.recipientId,guest);
    const record=(actor,amountCents,requestId,note='Cash')=>app.call('/repayments',actor,{debtIds:[debt.id],amountCents,requestId,note});
    assert.equal((await record('owner',30000,'wrong-debtor')).status,403);
    assert.equal((await record('friend',100001,'overpaid-guest')).status,409);
    const retries=await Promise.all([record('friend',30000,'partial-guest'),record('friend',30000,'partial-guest')]);
    assert.ok(retries.every(r=>r.status===201&&r.data.status==='confirmed'&&r.data.recorded_by_debtor));
    assert.equal(retries[0].data.id,retries[1].data.id);
    assert.equal(retries[0].data.note,'Cash');
    const partial=await app.db.one('debts',{id:debt.id});
    assert.equal(payableAmount(partial),70000);assert.equal(pendingAmount(partial),0);
    assert.equal((await record('friend',30000,'partial-guest','Different note')).status,409);
    const final=await record('friend',70000,'final-guest');
    assert.equal(final.status,201);assert.equal(final.data.status,'confirmed');
    const settled=await app.db.one('debts',{id:debt.id});
    assert.equal(settled.status,'confirmed');assert.equal(payableAmount(settled),0);assert.equal(pendingAmount(settled),0);
    assert.equal((await app.db.many('repayments',{creditor_id:guest})).length,2);
    assert.equal((await app.call('/repayments/'+encodeURIComponent(final.data.id)+'/action','friend',{action:'undo'})).status,200);
    assert.equal(payableAmount(await app.db.one('debts',{id:debt.id})),70000);
    for(const collection of ['events','email_outbox'])assert.equal((await app.db.many(collection,{user_id:guest})).length,0);
    assert.equal(await app.db.one('wa_links',{userId:guest}),null);
  }finally{await app.close();}
});

test('offline guest creation, draft reload, lost response and worker replay publish the ride once',async()=>{
  const app=await offlineServer(),indexedDB=new IDBFactory();
  let store=createOfflineStore({indexedDB});
  try{
    await app.user('owner');
    const state=(await app.call('/state','owner')).data;
    await store.bind(state,'owner');
    const guest=await queueGuest('owner','Passenger',store);
    const ride={...newRideBill('owner'),fareCents:50001,participants:['owner',guest.id]};
    await store.saveDraft('owner','ride-draft',ride);
    await store.close();store=createOfflineStore({indexedDB});
    assert.equal((await withLocalGuests(state,store)).guests[0].pending,true);
    const bill=(await store.list('drafts','owner'))[0].bill;
    const row=await enqueue('owner',bill,{store});let lost=true;
    const fetcher=async(path,options)=>{
      const response=await fetch(app.base+path,options);
      if(path==='/api/guests'&&lost){lost=false;throw Error('Lost response');}
      return response;
    };
    await syncOutbox({store,fetcher,locks:null});
    assert.equal((await store.get('outbox',row.id)).transmissionStarted,false);
    assert.equal((await app.db.many('bills')).length,0);
    await syncOutbox({store,fetcher,locks:null});await syncOutbox({store,fetcher,locks:null});
    assert.equal((await store.get('outbox',row.id)).status,'sent');
    assert.equal((await app.db.many('guests')).length,1);assert.equal((await app.db.many('bills')).length,1);
    const debt=await app.db.one('debts',{debtor_id:guest.id});assert.equal(debt.amount,25000);
    await store.bind((await app.call('/state','owner')).data,'owner');assert.equal((await store.list('guest_queue','owner')).length,0);
    await assert.rejects(queueGuest('other','Passenger',store),/Reopen your profile/);
  }finally{await store.close();await app.close();}
});

test('only the owner can delete a guest, with existing drafts and repayments preserved',async()=>{
  const app=await offlineServer();
  try{
    await app.user('owner');await app.user('stranger');
    const id=newGuestId(),sameName=newGuestId(),name='Ali';
    await app.call('/guests','owner',{id,name});
    await app.call('/guests','owner',{id:sameName,name});
    const published=await app.publish('owner',id,10000);
    const bill=app.bill('owner',id,15000);
    const saved=await app.call('/bills','owner',{bill});
    assert.equal(saved.status,201);
    const deleteAs=actor=>fetch(app.base+'/api/guests/'+id,{method:'DELETE',headers:{Authorization:'Bearer '+actor}});
    const debts=await app.db.many('debts',{bill_id:published.id});
    assert.equal((await deleteAs('stranger')).status,404);
    assert.equal((await deleteAs('owner')).status,200);
    assert.equal((await deleteAs('owner')).status,200);
    assert.equal((await app.call('/guests','owner',{id,name})).data.removed,true);
    const {data:state}=await app.call('/state','owner');
    assert.deepEqual(state.guests.map(g=>g.id),[sameName]);
    assert.deepEqual(state.billGuests.map(g=>[g.id,g.name]),[[id,name]]);
    assert.deepEqual(await app.db.many('debts',{bill_id:published.id}),debts);
    assert.equal((await app.call('/bills','owner',{bill})).status,400);
    const queued=await app.call('/offline-publications','owner',{
      ...publicationPayload(bill,{id:saved.data.id,version:saved.data.version}),schemaVersion:PUBLICATION_VERSION,requestId:crypto.randomUUID()
    });
    assert.equal(queued.status,200,JSON.stringify(queued.data));
    assert.equal(queued.data.bill.status,'published');
    const paid=await app.call('/repayments/received','owner',{debtIds:[debts[0].id],amountCents:2000,requestId:crypto.randomUUID()});
    assert.equal(paid.status,201);
  }finally{await app.close();}
});
