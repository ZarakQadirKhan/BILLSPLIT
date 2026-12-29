import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { generateRequestDetails } from 'web-push';
import { offlineServer } from './helpers/offline-server.js';
import { pushDefaults } from '../shared/push.js';

const sub = (host, id) => ({
  endpoint: 'https://' + host + '/send/' + id,
  keys: {
    p256dh: createECDH('prime256v1').generateKeys('base64url'),
    auth: randomBytes(16).toString('base64url'),
  },
});
async function setup(t, send) {
  const app = await offlineServer({ push: { subject: 'https://example.test', send, retryMs: 1 } });
  t.after(() => app.close());
  for (const id of ['alice', 'bob']) await app.user(id);
  await app.link('alice', 'bob');
  app.push = async (user, path, body = {}, method = 'POST') => {
    const res = await fetch(app.base + '/api/push/' + path, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + user },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return app;
}

test('push is authenticated and device scoped, with encrypted Android and Apple requests outside sync and publication', async (t) => {
  const sent = [],
    started = Promise.withResolvers(),
    gate = Promise.withResolvers();
  const app = await setup(t, async (device, payload, options) => {
    const request = generateRequestDetails(device, payload, options);
    sent.push({ device, payload: JSON.parse(payload), request });
    started.resolve();
    await gate.promise;
  });
  const ios = sub('web.push.apple.com', 'apple'),
    android = sub('fcm.googleapis.com', 'android');
  assert.equal((await app.push('invalid', 'status')).status, 401);
  for (const bad of ['localhost', 'web.push.apple.com.fake.test', '127.0.0.1'])
    assert.equal((await app.push('bob', 'subscribe', { subscription: sub(bad, 'bad') })).status, 400);
  const cfg = await app.push('bob', 'status');
  assert.ok(cfg.body.publicKey);
  assert.equal(cfg.body.privateKey, undefined);
  for (const device of [ios, android, android]) {
    const saved = await app.push('bob', 'subscribe', { subscription: device });
    assert.deepEqual(saved.body.preferences, pushDefaults);
  }
  assert.equal((await app.push('alice', 'subscribe', { subscription: ios })).status, 409);
  assert.equal((await app.push('alice', 'status', { endpoint: ios.endpoint })).body.preferences, null);
  const prefs = { endpoint: ios.endpoint, preferences: { ...pushDefaults, details: true } };
  assert.equal((await app.push('alice', 'preferences', prefs, 'PATCH')).status, 404);
  assert.equal((await app.push('bob', 'preferences', prefs, 'PATCH')).status, 200);
  const timer = setTimeout(() => {
    started.reject(Error('Push did not start'));
    gate.resolve();
  }, 6000);
  try {
    await app.publish('alice', 'bob');
    await started.promise;
    const { data } = await app.call('/state', 'bob');
    assert.ok(data.bills.length);
    assert.equal(data.events[0].push, undefined);
    assert.ok(!JSON.stringify(data).includes(ios.endpoint));
    assert.equal(sent.length, 1, 'state returned while first provider was blocked');
  } finally {
    clearTimeout(timer);
    gate.resolve();
  }
  await app.db.drainBackground();
  assert.equal(sent.length, 2);
  for (const { device, payload, request } of sent) {
    assert.equal(payload.owner, 'bob');
    assert.ok(payload.target.bill);
    assert.equal(request.headers['Content-Encoding'], 'aes128gcm');
    assert.ok(!request.body.includes('Offline dinner'));
    if (device.endpoint === ios.endpoint) assert.match(payload.body, /Offline dinner/);
    else assert.equal(payload.body, undefined);
  }
  assert.equal((await app.push('alice', 'test', { endpoint: ios.endpoint })).status, 404);
  assert.equal((await app.push('bob', 'test', { endpoint: ios.endpoint })).body.accepted, true);
  assert.equal(sent.length, 3);
  assert.equal(sent[2].payload.title, 'Test notification');
  await app.push('bob', 'subscribe', { endpoint: ios.endpoint }, 'DELETE');
  await app.push(
    'bob',
    'preferences',
    { endpoint: android.endpoint, preferences: { ...pushDefaults, bills: false } },
    'PATCH',
  );
  await app.publish('alice', 'bob');
  await app.db.drainBackground();
  assert.equal(sent.length, 3);
});

test('only committed events send, retries skip successful devices and expired endpoints are removed', async (t) => {
  const calls = [];
  const app = await setup(t, async (device) => {
    const id = device.endpoint.split('/').at(-1);
    calls.push(id);
    if (id === 'expired') throw Object.assign(Error('gone'), { statusCode: 410 });
    if (id === 'retry' && calls.filter((s) => s === id).length === 1)
      throw Object.assign(Error('busy'), { statusCode: 503 });
  });
  for (const id of ['good', 'retry', 'expired'])
    await app.push('bob', 'subscribe', { subscription: sub('fcm.googleapis.com', id) });
  const event = {
    id: 'n1',
    user_id: 'bob',
    message: 'Test',
    created_at: new Date().toISOString(),
    category: 'payments',
  };
  await assert.rejects(
    app.db.transaction(async () => {
      await app.db.insert('events', event);
      throw Error('cancel');
    }),
  );
  await app.db.drainBackground();
  assert.equal(calls.length, 0);
  await app.db.transaction(() => app.db.insert('events', event));
  await app.db.drainBackground();
  assert.deepEqual(calls.sort(), ['expired', 'good', 'retry', 'retry']);
  assert.equal((await app.db.many('push_devices')).length, 2);
  assert.equal((await app.db.one('events', { id: event.id })).push, undefined);
});

test('only admins can confirm a current broadcast to enabled devices',async t=>{
  const sent=[];
  const app=await setup(t,async(device,payload)=>{
    sent.push(JSON.parse(payload));
    if(device.endpoint.endsWith('/expired'))throw Object.assign(Error(),{statusCode:410});
    if(device.endpoint.endsWith('/failed'))throw Object.assign(Error(),{statusCode:503});
  });
  await app.db.update('users',{id:'alice'},{$set:{is_admin:true}});
  const path='/admin/push-test';
  assert.equal((await app.call(path,'bob')).status,403);
  assert.equal((await app.call(path,'bob',{confirm:true})).status,403);
  const preview=async()=> (await app.call(path,'alice')).data;
  assert.equal((await preview()).devices,0);
  const add=async(user,host,id)=>{
    const subscription=sub(host,id);
    assert.equal((await app.push(user,'subscribe',{subscription})).status,200);
    return subscription.endpoint;
  };
  await add('alice','web.push.apple.com','ios');
  const stale=await preview();
  await add('bob','fcm.googleapis.com','android');
  await add('bob','fcm.googleapis.com','expired');
  await add('bob','fcm.googleapis.com','failed');
  const endpoint=await add('bob','fcm.googleapis.com','muted');
  await app.push('bob','preferences',{endpoint,preferences:Object.fromEntries(Object.keys(pushDefaults).map(k=>[k,k==='details']))},'PATCH');
  const send=p=>app.call(path,'alice',{confirm:true,audience:p.audience});
  assert.equal((await send(stale)).status,409);
  const current=await preview();
  assert.equal(current.people,2);
  assert.equal(current.devices,4);
  assert.equal((await app.call(path,'alice',{audience:current.audience})).status,409);
  assert.equal(sent.length,0);
  assert.deepEqual((await send(current)).data,{people:2,devices:4,accepted:2,failed:1,expired:1});
  assert.equal(sent.length,4);
  assert.ok(sent.every(p=>p.title==='Test notification' && p.target.activity));
  assert.equal((await preview()).devices,3);
  assert.equal((await send(await preview())).status,429);
});
