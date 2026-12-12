import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {offlineServer} from './helpers/offline-server.js';
import {reminderText} from '../server/admin.js';

const key='a'.repeat(64);
const phone=index=>'1555000'+String(index).padStart(4,'0');
const hash=text=>createHash('sha256').update(text).digest('hex');
const cli=promisify(execFile);

test('admin authorization, private ledger, preview, last-minute changes and one-shot relay handoffs',async t=>{
  let now=new Date();
  const recipients=[1,2,3,4,5,6,8].map(phone);
  const app=await offlineServer({clock:()=>now,whatsapp:{config:{transport:'openclaw',key,recipients}}});
  t.after(()=>app.close());
  const {db,call}=app;
  const role=(op,selector,value)=>cli(process.execPath,['scripts/admin-role.mjs',op,selector,value],
    {env:{...process.env,MONGODB_URI:app.uri,MONGODB_DB:'isolated_offline_test'}});
  async function relay(path,body={},token=key){
    const response=await fetch(app.base+'/api/whatsapp/relay/reminders/'+path,{method:'POST',headers:{
      'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)});
    return {status:response.status,data:response.headers.get('content-type')?.includes('json')?await response.json():null};
  }
  for(const id of ['admin','alice','bob','pending','changed','late','off','unlinked','outside','optout','extra'])await app.user(id,{linked:['admin','bob'].includes(id)});
  await db.insert('guests',{id:'guest-private',name:'Visitor',owner_id:'admin'});
  for(const [path,body] of [['/admin/ledger'],['/admin/history'],['/admin/reminder-recipients'],['/admin/preview',{}],['/admin/batches/test'],['/admin/batches/test/confirm',{}]]){
    assert.equal((await call(path,'bob',body)).status,403);
    assert.equal((await call(path,'anonymous',body)).status,401);
  }
  await assert.rejects(role('grant','--verified-email','missing@example.test'));
  await role('grant','--verified-email','admin@example.test');
  assert.equal((await call('/state','admin')).data.user.isAdmin,true);
  assert.equal((await relay('next',{},'wrong')).status,401);
  await app.link('admin','alice');
  const bill=await app.publish('admin','alice',10000);
  await db.update('debts',{bill_id:bill.id},{$set:{status:'marked_paid',paid_amount:4000,offset_amount:1000,pending_amount:1000}});
  const {data:ledger}=await call('/admin/ledger?q=Alice&status=published&payment=pending','admin');
  assert.equal(ledger.count,1);
  const row=ledger.bills[0];
  assert.deepEqual([row.total,row.payable,row.pending,row.settled,row.offset],[10000,5000,1000,4000,1000]);
  assert.deepEqual(row.debts,[{from:'Alice (@alice)',to:'admin (@admin)',amount:10000,payable:5000,pending:1000,settled:4000,offset:1000}]);
  assert.deepEqual(ledger.balances,row.debts.map(({amount,...balance})=>balance));
  assert.ok(!/recovery|payment_details|@example.test/i.test(JSON.stringify(ledger)));
  assert.equal((await call('/admin/ledger?q=missing','admin')).data.count,0);

  for(const [i,id] of ['alice','bob','changed','late','optout','off','outside','extra'].entries()){
    if(id==='bob')await db.remove('wa_links',{userId:id});
    await db.insert('wa_links',{id:hash(phone(i+1)),userId:id,binding:'binding-'+id,last4:phone(i+1).slice(-4)});
    if(id==='off')continue;
    const profile=(await call('/whatsapp/link',id)).data;
    assert.equal(profile.remindersAllowed,false);
    assert.equal((await call('/whatsapp/link',id,{action:'allow-reminders',attempt:'stale'})).status,409);
    assert.equal((await call('/whatsapp/link',id,{action:'allow-reminders',attempt:profile.reminderBinding})).status,200);
  }
  for(const id of ['bob','changed','late','optout','off','outside','pending','guest-private','unlinked','extra']){
    await db.insert('debts',{id:'debt-'+id,bill_id:'bill-'+id,creditor_id:'admin',debtor_id:id,amount:20000,
      status:id==='pending'?'marked_paid':'assigned'});
  }
  const directory=(await call('/admin/reminder-recipients','admin')).data.rows;
  assert.ok(directory.some(r=>r.user==='alice'&&!r.reason));
  assert.equal(directory.find(r=>r.user==='off').reason,'WhatsApp reminders are off');
  assert.ok(!JSON.stringify(directory).includes('binding-'));
  const targeted=(await call('/admin/preview','admin',{recipients:['alice','alice','off']})).data;
  assert.equal(targeted.counts.eligible,1);
  assert.equal(targeted.counts.skipped,1);
  assert.deepEqual(targeted.rows.map(r=>r.user).sort(),['alice','off']);
  assert.equal((await db.many('reminder_jobs')).length,0);
  assert.equal((await call('/admin/preview','admin',{recipients:[]})).status,400);
  assert.equal((await call('/admin/preview','admin',{recipients:['unknown']})).status,400);
  const preview=(await call('/admin/preview','admin',{})).data;
  assert.equal(preview.counts.eligible,6);
  for(const reason of ['WhatsApp reminders are off','WhatsApp is unlinked','Guest','Awaiting payment confirmation','Outside active relay pilot','Nothing payable'])
    assert.ok(preview.rows.some(r=>r.reason===reason),reason);
  assert.ok(!JSON.stringify(preview).includes('binding-'));
  const confirm=()=>call('/admin/batches/'+preview.id+'/confirm','admin',{});
  const confirmed=await Promise.all([confirm(),confirm()]);
  assert.ok(confirmed.every(r=>r.status===200&&r.data.counts.queued===6));
  assert.equal((await db.many('reminder_jobs')).length,6);
  const second=(await call('/admin/preview','admin',{})).data;
  assert.equal(second.counts.eligible,0);
  await db.update('debts',{bill_id:bill.id},{$set:{paid_amount:5000}});
  await db.update('debts',{debtor_id:'extra'},{$set:{status:'confirmed',paid_amount:20000}});
  await db.update('debts',{debtor_id:'bob'},{$set:{status:'confirmed',paid_amount:20000}});
  await db.update('wa_links',{userId:'changed'},{$set:{binding:'replacement'}});
  await call('/whatsapp/link','optout',{action:'stop-reminders',attempt:'binding-optout'});
  const handle=async user=>{
    const job=await db.one('reminder_jobs',{user});
    return (await relay('take',{id:job.id})).data;
  };
  assert.ok((await relay('next')).data.job);
  const results=await Promise.all([handle('alice'),handle('alice')]);
  assert.equal(results.filter(r=>r.done===true).length,1);
  const packet=results.find(r=>r.receipt);
  assert.equal(packet.to,'+'+phone(1));
  assert.match(packet.text,/Hi Alice,/);assert.match(packet.text,/Still to pay: Rs\s*40\.00/);
  assert.match(packet.text,/admin \(@admin\)/);assert.match(packet.text,/I’ve paid/);
  assert.doesNotMatch(packet.text,/Bob|Visitor|@example/);
  for(const who of ['bob','changed','optout','extra'])assert.equal((await handle(who)).done,true);
  assert.ok((await handle('late')).receipt);
  const ack={id:packet.id,receipt:packet.receipt,status:'accepted',outboundId:'gateway-reference'};
  assert.equal((await relay('result',{...ack,receipt:'wrong'})).status,404);
  for(let i=0;i<2;i++)assert.equal((await relay('result',ack)).status,204);
  now=new Date(now.getTime()+121000);
  assert.equal((await relay('next')).data.job,null);
  const final=(await call('/admin/batches/'+preview.id,'admin')).data;
  assert.equal(final.counts.accepted,1);assert.equal(final.counts.delivered,0);assert.equal(final.counts.uncertain,1);
  assert.equal(final.rows.find(r=>r.name.startsWith('Bob')).status,'skipped');
  assert.equal(final.rows.find(r=>r.name.startsWith('changed')).reason,'WhatsApp link changed');
  assert.equal(final.rows.find(r=>r.name.startsWith('optout')).reason,'WhatsApp reminders are off');
  assert.ok((await db.many('admin_audit',{action:'relay accepted'})).length===1);
  assert.equal((await db.many('email_outbox',{kind:'reminder'})).length,0);
  // A new, explicit batch on a later day uses new ledger values and fresh consent.
  now=new Date(now.getTime()+25*3600000);
  const tomorrow=(await call('/admin/preview','admin',{})).data;
  assert.equal((await call('/admin/batches/'+tomorrow.id+'/confirm','admin',{})).status,200);
  const again=async user=>{
    const j=await db.one('reminder_jobs',{batch:tomorrow.id,user});
    return (await relay('take',{id:j.id})).data;
  };
  await db.update('debts',{debtor_id:'alice'},{$set:{pending_amount:5000}});
  await db.update('debts',{debtor_id:'changed'},{$inc:{amount:1000}});
  assert.equal((await again('alice')).done,true);
  assert.equal((await again('changed')).done,true);
  const failed=await again('late');
  assert.equal((await relay('result',{id:failed.id,receipt:failed.receipt,status:'failed'})).status,204);
  const later=(await call('/admin/batches/'+tomorrow.id,'admin')).data;
  assert.equal(later.counts.failed,1);
  assert.ok(later.rows.some(r=>r.reason==='Balance increased. Preview the new amount.'));
  assert.equal(later.rows.find(r=>r.name.startsWith('Alice')).reason,'Awaiting payment confirmation');
  assert.equal((await db.many('email_outbox',{kind:'reminder'})).length,0);
  now=new Date(now.getTime()+25*3600000);
  const single=(await call('/admin/preview','admin',{recipients:['late']})).data;
  assert.equal((await call('/admin/batches/'+single.id+'/confirm','admin',{})).data.counts.queued,1);
  assert.deepEqual((await db.many('reminder_jobs',{batch:single.id})).map(j=>j.user),['late']);
  await role('revoke','--id','admin');
  assert.equal((await call('/admin/ledger','admin')).status,403);
});

test('large creditor breakdown fits one private WhatsApp message',()=>{
  const groups=Array.from({length:150},(_,i)=>({name:'Long name '.repeat(7)+i,amount:100}));
  const text=reminderText('Debtor',15000,groups,0);
  assert.ok(text.length<=3500);
  assert.match(text,/more in Paisay Dou/);assert.match(text,/Already transferred/);
});
