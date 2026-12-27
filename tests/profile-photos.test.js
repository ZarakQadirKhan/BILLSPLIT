import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {offlineServer} from './helpers/offline-server.js';
import {normalizePhoto} from '../server/profile-photos.js';

const picture = (background='red') => sharp({create:{width:280,height:120,channels:3,background}})
  .withMetadata({orientation:6}).jpeg().toBuffer();

test('admins can rename profiles by ID without rewriting past bills, debts or repayments',async t=>{
  const s=await offlineServer();
  t.after(()=>s.close());
  for(const id of ['alice','bob','namesake'])await s.user(id);
  await s.db.update('users',{id:'namesake'},{$set:{name:'Bob'}});
  await s.link('alice','bob');
  const bill=await s.publish('alice','bob');
  const debt=await s.db.one('debts',{bill_id:bill.id});
  assert.equal((await s.call('/repayments/received','alice',{debtIds:[debt.id],amountCents:1000,requestId:'rename-test-payment'})).status,201);
  const financialRecords=()=>Promise.all([
    s.db.one('bills',{id:bill.id}),
    s.db.one('debts',{id:debt.id}),
    s.db.one('repayments',{debtor_id:'bob'})
  ]);
  const before=await financialRecords();
  const patch=async(path,user,body)=>{
    const response=await fetch(s.base+'/api'+path,{method:'PATCH',
      headers:{Authorization:'Bearer '+user,'Content-Type':'application/json'},body:JSON.stringify(body)});
    return {status:response.status,data:await response.json()};
  };
  const path='/admin/users/bob/username';
  const profile='/admin/users/bob/profile';
  assert.equal((await patch(path,'alice',{username:'new_bob'})).status,403);
  assert.equal((await patch(profile,'bob',{name:'Robert'})).status,403);
  await s.db.update('users',{id:'alice'},{$set:{is_admin:true}});
  assert.equal((await patch(path,'alice',{username:'invalid name'})).status,400);
  assert.equal((await patch(path,'alice',{username:'NAMESAKE'})).status,409);
  assert.equal((await patch('/admin/users/missing/username','alice',{username:'new_bob'})).status,404);
  assert.deepEqual(await patch(path,'alice',{username:' New_Bob '}),{status:200,data:{id:'bob',username:'new_bob'}});
  assert.equal((await patch(path,'alice',{username:'new_bob'})).status,200);
  assert.equal((await patch(profile,'alice',{name:' '})).status,400);
  assert.equal((await patch(profile,'alice',{id:'other-id',name:'Robert'})).status,400);
  assert.equal((await patch(profile,'alice',{name:'Unwanted name',username:'namesake'})).status,409);
  assert.equal((await s.db.one('users',{id:'bob'})).name,'Bob');
  assert.deepEqual(await patch(profile,'alice',{name:' Robert '}),{status:200,data:{id:'bob',name:'Robert',username:'new_bob'}});
  assert.equal((await patch('/profile','bob',{paymentDetails:'cash'})).status,200);
  for(const edit of [{name:'Bob'},{username:'free_handle'},{name:'Bob',username:'bob'}]){
    assert.equal((await patch('/profile','bob',{...edit,paymentDetails:'overwrite'})).status,403);
  }
  assert.equal((await s.db.one('users',{id:'bob'})).payment_details,'cash');
  const {user,bills,events}= (await s.call('/state','bob')).data;
  assert.equal(user.username,'new_bob');
  assert.equal(user.name,'Robert');
  assert.ok(bills.some(b=>b.id===bill.id));
  assert.equal(events.filter(e=>e.message==='An admin changed your username to @new_bob.').length,1);
  assert.equal(events.filter(e=>e.message==='An admin changed your display name to Robert.').length,1);
  assert.deepEqual(await financialRecords(),before);
  const ledger=await s.call('/admin/ledger?q=new_bob','alice');
  assert.equal(ledger.data.bills.find(b=>b.id===bill.id).debts[0].from,'Robert (@new_bob)');
  assert.equal((await s.db.one('users',{id:'namesake'})).username,'namesake');
  const audit=await s.db.many('admin_audit',{action:'username changed',subject:'bob'});
  assert.equal(audit.length,1);
  assert.equal(audit[0].previousUsername,'bob');
  assert.equal(audit[0].username,'new_bob');
  const search=await s.call('/admin/users?q=new_bob','alice');
  assert.deepEqual(search.data.users.map(u=>u.id),['bob']);
});

test('photo processing rejects invalid formats and oversized dimensions, and outputs a metadata-free square',async()=>{
  const original = await picture();
  assert.equal((await sharp(original).metadata()).orientation,6);
  const result = await sharp(await normalizePhoto(original,'image/jpeg')).metadata();
  assert.equal(result.width,192);
  assert.equal(result.height,192);
  assert.equal(result.orientation,undefined);
  assert.equal(result.exif,undefined);
  await assert.rejects(normalizePhoto(original,'image/png'));
  await assert.rejects(normalizePhoto(Buffer.from('a fake JPEG'),'image/jpeg'));
  const large = await sharp({create:{width:2100,height:2100,channels:3,background:'red'}}).jpeg().toBuffer();
  await assert.rejects(normalizePhoto(large,'image/jpeg'));
});

test('profile pictures are private, versioned and changed by account ID with an audit and notification',async t=>{
  const s = await offlineServer();
  t.after(()=>s.close());
  for (const id of ['alice','bob','namesake','stranger']) await s.user(id);
  await s.db.update('users',{id:'namesake'},{$set:{name:'Bob'}});
  await s.link('alice','bob');
  const send = (path,user,method='GET',body,type='image/jpeg') => fetch(s.base+'/api'+path,{
    method,headers:{...(user ? {Authorization:'Bearer '+user} : {}),...(body ? {'Content-Type':type} : {})},body
  });
  const photo = (id,v) => '/people/'+id+'/photo/'+v;
  const original = await picture();
  const editBob = '/admin/users/bob/photo';
  assert.equal((await send('/profile/photo',null,'PUT',original)).status,401);
  assert.equal((await send('/admin/users','alice')).status,403);
  assert.equal((await send(editBob,'alice','PUT',original)).status,403);
  assert.equal((await send(editBob,'alice','DELETE')).status,403);

  const upload = await send('/profile/photo','bob','PUT',original);
  assert.equal(upload.status,200);
  const first = (await upload.json()).photoVersion;
  assert.equal((await send(photo('bob',first),'stranger')).status,404);
  const visible = await send(photo('bob',first),'alice');
  assert.equal(visible.status,200);
  assert.equal(visible.headers.get('cache-control'),'private, no-store');
  assert.equal((await sharp(Buffer.from(await visible.arrayBuffer())).metadata()).width,192);
  assert.equal((await send('/profile/photo','bob','PUT',Buffer.alloc(257*1024))).status,413);
  assert.equal((await send('/profile/photo','bob','PUT',Buffer.from('bad'))).status,400);
  assert.equal((await send(photo('bob',first),'bob')).status,200);

  await s.db.update('users',{id:'alice'},{$set:{is_admin:true}});
  const list = await s.call('/admin/users?q=Bob','alice');
  assert.deepEqual(list.data.users.map(u=>u.id).sort(),['bob','namesake']);
  assert.equal((await s.call('/admin/users?q=%5B','alice')).status,200);
  const changed = await send(editBob,'alice','PUT',await picture('blue'));
  assert.equal(changed.status,200);
  const second = (await changed.json()).photoVersion;
  assert.notEqual(second,first);
  assert.equal((await send(photo('bob',first),'bob')).status,404);
  assert.equal((await s.db.one('users',{id:'namesake'})).photo_version,undefined);
  const {user,people,events} = (await s.call('/state','bob')).data;
  assert.equal(user.photoVersion,second);
  assert.equal(people.find(p=>p.id==='bob').photoVersion,second);
  assert.ok(events.some(e=>e.message==='An admin updated your profile picture.'));
  assert.equal((await s.db.one('admin_audit',{subject:'bob',action:'profile photo replaced'})).actor,'alice');
  await s.publish('bob','alice');
  await s.db.remove('contacts',{owner_id:'alice',person_id:'bob'});
  assert.equal((await send(photo('bob',second),'alice')).status,200,'shared bill visibility remains');
  const remove = await send('/profile/photo','bob','DELETE');
  assert.equal(remove.status,200);
  assert.equal((await remove.json()).photoVersion,null);
  assert.equal((await send(photo('bob',second),'bob')).status,404);
  assert.deepEqual(await s.db.many('profile_photos'),[]);
  const assign = await send(editBob,'alice','PUT',original);
  assert.equal(assign.status,200);
  assert.equal((await send(editBob,'alice','DELETE')).status,200);
  assert.ok((await s.call('/state','bob')).data.events.some(e=>e.message==='An admin removed your profile picture.'));
});
