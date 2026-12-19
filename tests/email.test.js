import {linkTestProfiles} from './helpers/linked-profiles.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import { createApi } from '../server/api.js';
import { newRideBill } from '../shared/calculations.js';
import { emailDiagnostic, createEmailService } from '../server/email.js';

test('email diagnostics only expose allowlisted codes, never SMTP text or credentials', async () => {
  const error = Object.assign(Error('secret password and recipient@example.test'), { code: 'EAUTH', responseCode: 535, response: 'private SMTP response', command: 'AUTH secret' });
  assert.deepEqual(emailDiagnostic(error), { category: 'authentication', code: 'EAUTH', responseCode: 535 });
  assert.deepEqual(emailDiagnostic({ code: 'secret', responseCode: 'secret' }), { category: 'delivery_failed', code: 'UNKNOWN', responseCode: null });
  const reports = [];
  const mail = createEmailService({}, { enabled: true, from: 'sender@example.test', baseUrl: 'https://app.example.test', report: (...args) => reports.push(args), transport: { async verify() { throw error; }, async sendMail() { assert.fail('diagnostic must not send messages'); } } });
  await mail.verifySender();
  assert.equal(reports[0][0], 'sender_check_failed');
  assert.ok(!JSON.stringify(reports).includes('secret'));
  assert.ok(!JSON.stringify(reports).includes('@'));
});

test('verification and new share emails still send, while retired notifications are canceled', async t => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const sent = []; let failSending = false;
  const transport = { async sendMail(message) { if (failSending) throw Error('Simulated SMTP outage'); sent.push(message); return { messageId: message.messageId }; } };
  const { api, db, mail } = await createApi(undefined, { uri: replica.getUri(), databaseName: 'email_test', mail: { enabled: true, from: 'sender@example.test', baseUrl: 'https://bill.example.test', transport } });
  const app = express(); app.use('/api', api);
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await db.close(); await replica.stop(); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  async function call(route, token, body, method = body ? 'POST' : 'GET') {
    const response = await fetch(base + route, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json() };
  }
  const retired=['reminder','approval','confirmed','offset'];
  await db.insertMany('email_outbox',retired.map((kind,index)=>({id:kind,kind,status:['pending','failed','sending'][index%3],text:'Old queued email'})));
  const a = (await call('/register', null, { name: 'Ali', username: 'ali', email: 'ali@example.test' })).data;
  for(const kind of retired){
    const stopped=await db.one('email_outbox',{id:kind});
    assert.equal(stopped.status,'canceled');assert.equal(stopped.text,undefined);
  }
  assert.equal(sent.length,1);
  await linkTestProfiles(db,a.user.id);
  assert.equal(a.user.emailVerified, false);
  const codeA = sent.at(-1).text.match(/code is (\d{6})/)[1];
  assert.equal((await call('/email/resend', a.token, {})).status, 429, 'resend cooldown prevents mail spam');
  assert.equal((await call('/email/verify', a.token, { code: 'wrong' })).status, 400);
  assert.equal((await db.one('users', { id: a.user.id })).email_code_attempts, 1, 'invalid attempt is committed');
  assert.equal((await call('/email/verify', a.token, { code: codeA })).data.user.emailVerified, true);
  const b = (await call('/register', null, { name: 'Sara', username: 'sara', email: 'sara@example.test' })).data;
  await linkTestProfiles(db,b.user.id);
  const codeB = sent.at(-1).text.match(/code is (\d{6})/)[1];
  assert.equal((await call('/email/verify', b.token, { code: codeB })).status, 200);
  const friend = (await call('/friends', a.token, { name: 'Sara' })).data;
  assert.equal((await call(`/invite/${friend.inviteToken}/claim`, b.token, {})).status, 200);
  await call('/profile', a.token, { name: 'Ali', username: 'ali', paymentDetails: 'Pay outside the app' }, 'PATCH');
  const ride = newRideBill(a.user.id); ride.participants = [a.user.id, b.user.id]; ride.fareCents = 100000;
  const saved = (await call('/bills', a.token, { bill: ride })).data;
  failSending = true;
  assert.equal((await call(`/bills/${saved.id}/publish`, a.token, { version: saved.version })).status, 200, 'SMTP failure cannot undo the bill');
  const queued = (await db.many('email_outbox', { kind: 'owed' }))[0];
  assert.equal(queued.status, 'pending');
  assert.equal(queued.last_error.category, 'delivery_failed');
  assert.equal((await call('/state', b.token)).data.emailDelivery.issue, 'delivery_failed');
  failSending = false;
  await db.update('email_outbox', { id: queued.id }, { $set: { retry_at: new Date(0) } });
  await Promise.all([mail.flush(), mail.flush()]);
  assert.equal(sent.filter(m => m.subject.includes('new bill share')).length, 1, 'concurrent flushes cannot double-send');
  assert.equal(sent.at(-1).to, 'sara@example.test'); assert.match(sent.at(-1).text, /500\.00/);
  assert.equal((await db.one('email_outbox', { id: queued.id })).last_error, undefined, 'successful retry clears stale failure');
  assert.match(sent.at(-1).text, new RegExp(`#bill=${saved.id}`));
  const state = (await call('/state', b.token)).data, debt = state.debts[0];
  assert.equal(debt.paymentStatus, 'unpaid');
  assert.ok(state.people.every(p => !('email' in p) && !('email_code_hash' in p)), 'friends cannot see private email data');
  const countBefore = sent.length;
  assert.equal((await call(`/debts/${debt.id}/action`, a.token, { action: 'paid' })).status, 403);
  assert.equal((await call(`/debts/${debt.id}/action`, b.token, { action: 'paid' })).data.paymentStatus, 'pending_confirmation');
  assert.equal(sent.length,countBefore);
  assert.equal((await call(`/debts/${debt.id}/action`, b.token, { action: 'confirm' })).status, 403);
  assert.equal((await call(`/debts/${debt.id}/action?confirm=true`, a.token)).status, 404, 'GET links never approve payments');
  assert.equal((await call(`/debts/${debt.id}/action`, a.token, { action: 'confirm' })).data.paymentStatus, 'paid');
  for (const token of [a.token, b.token]) assert.equal((await call('/state', token)).data.debts[0].paymentStatus, 'paid');
  assert.equal((await call(`/debts/${debt.id}/action`, a.token, { action: 'confirm' })).status, 409);
  assert.equal(sent.length,countBefore);
  assert.equal((await db.many('email_outbox',{kind:{$in:retired}})).length,retired.length);
  // Changing an address revokes verification; a queued debt email to the old address is canceled.
  const another=(await call('/bills',a.token,{bill:{...ride,title:'Another ride'}})).data;
  failSending=true;
  await call(`/bills/${another.id}/publish`,a.token,{version:another.version});
  failSending=false;
  await db.updateMany('email_outbox',{kind:'owed',bill_id:another.id},{$set:{retry_at:new Date(0)}});
  await db.update('users', { id: b.user.id }, { $set: { email_code_sent: new Date(0) } });
  const changed = await call('/profile', b.token, { name: 'Sara', username: 'sara', email: 'new@example.test' }, 'PATCH');
  assert.equal(changed.data.emailVerified, false);
  assert.equal((await db.one('email_outbox',{kind:'owed',bill_id:another.id})).status,'canceled');
  const newCode = sent.at(-1).text.match(/code is (\d{6})/)[1];
  for (let i = 0; i < 5; i++) await call('/email/verify', b.token, { code: 'wrong' });
  assert.equal((await call('/email/verify', b.token, { code: newCode })).status, 400, 'five failed attempts invalidate the code');
  assert.ok((await db.many('email_outbox', { status: 'sent' })).every(m => !m.text), 'sent verification content is removed');
  // Global sending budget is atomic across simultaneous workers.
  const reservations = await Promise.all(Array.from({ length: 105 }, () => db.reserveEmailAttempt(100)));
  assert.ok(reservations.filter(Boolean).length < 100, 'previous sends count toward the rolling cap');
  assert.equal(await db.reserveEmailAttempt(100), false);
});
