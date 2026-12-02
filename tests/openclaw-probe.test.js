import test from 'node:test';
import assert from 'node:assert/strict';
import plugin, { createProbe } from '../integrations/openclaw-probe/index.js';
import { probeResponse } from '../api/wa-relay-probe.js';

const challenge = 'fe01abcd2ac4c293';
const sender = '+15550101111';
const env = {
  PD_PROBE_ACCOUNT: 'default', PD_PROBE_SENDER: sender,
  PD_PROBE_URL: 'https://example.invalid/api/whatsapp/relay-probe', PD_PROBE_KEY: 'a'.repeat(64)
};
const event = { content: 'PD PROBE ' + challenge, isGroup: false, senderId: sender };
const ctx = { channelId: 'whatsapp', accountId: 'default', senderId: sender, conversationId: 'whatsapp:' + sender };

test('approved inbound DM returns the exact backend reply, sharing only the probe tag', async () => {
  let calls = 0;
  const handler = createProbe(env, async (url, options) => {
    const request = new Request(url, options);
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(request.body, null);
    assert.equal(request.headers.get('x-pd-challenge'), challenge);
    assert.ok(!JSON.stringify(options.headers).includes(sender));
    calls++;
    return probeResponse(request, env.PD_PROBE_KEY);
  });
  const expected = { handled: true, text: 'Paisay Dou received your test. ' + challenge };
  assert.deepEqual(await handler(event, ctx), expected);
  assert.deepEqual(await handler(event, ctx), expected); // side-effect-free diagnostic replay
  assert.equal(calls, 2);
});

test('outage, abort, wrong token, or unexpected backend reply still claim the inbound', async () => {
  for (const send of [
    async () => { throw new Error('connection refused'); },
    async () => { throw new DOMException('deadline', 'TimeoutError'); },
    async () => new Response(null, { status: 503 }),
    async () => new Response(null, { status: 204, headers: { 'x-pd-challenge': challenge } }),
    async (url, options) => probeResponse(new Request(url, options), 'b'.repeat(64))
  ]) {
    const result = await createProbe(env, send, () => { throw new Error('log failed'); })(event, ctx);
    assert.deepEqual(result, { handled: true, text: 'Paisay Dou is unavailable. Please try again later.' });
  }
});

test('other senders, account, chat, LID lookalike, and groups are silently claimed', async () => {
  let calls = 0;
  const handler = createProbe(env, () => { calls++; });
  const other = '+15550102222';
  for (const [incoming, context] of [
    [event, { ...ctx, accountId: 'different' }], [event, { ...ctx, senderId: other }],
    [event, { ...ctx, senderId: sender.slice(1) + '@lid' }], [event, { ...ctx, conversationId: other }],
    [{ ...event, isGroup: true }, ctx], [{ ...event, senderId: other }, ctx],
    [{ ...event, isGroup: undefined }, ctx]
  ]) assert.deepEqual(await handler(incoming, context), { handled: true });
  assert.equal((await handler({ ...event, content: 'personal bill 100' }, ctx)).handled, true);
  assert.equal(calls, 0);
});

test('backend is disabled without the probe key and limits accepted input', () => {
  const call = (method, headers = {}, body, key = env.PD_PROBE_KEY) =>
    probeResponse(new Request(env.PD_PROBE_URL, { method, headers, body }), key).status;
  const auth = { authorization: 'Bearer ' + env.PD_PROBE_KEY, 'x-pd-challenge': challenge };
  assert.equal(call('POST', {}, undefined, ''), 404);
  assert.equal(call('GET'), 405);
  assert.equal(call('POST'), 401);
  assert.equal(call('POST', { ...auth, 'x-pd-challenge': 'not a tag' }), 400);
  assert.equal(call('POST', auth, 'private content'), 400);
});

test('registers an actual claim and trips both independent agent/model safeguards', () => {
  const hooks = new Map();
  const log = [];
  plugin.register({ on: (name, fn) => hooks.set(name, fn), logger: { info: value => log.push(value) } });
  assert.equal(typeof hooks.get('before_dispatch'), 'function');
  assert.equal(hooks.get('before_agent_run')().outcome, 'block');
  assert.throws(() => hooks.get('before_model_request')(), /disabled/);
  assert.deepEqual(log, ['paisay-probe FAIL-agent-path', 'paisay-probe FAIL-model-path']);
});

test('a stalled backend is aborted by the probe before its host hook budget', async () => {
  const stalled = (_url, { signal }) => new Promise((_resolve, reject) => {
    const watchdog = setTimeout(() => reject(new Error('application deadline did not fire')), 6000);
    signal.addEventListener('abort', () => {
      clearTimeout(watchdog);
      reject(signal.reason);
    }, { once: true });
  });
  let wasAborted = false;
  const handler = createProbe(env, async (...args) => {
    try { return await stalled(...args); }
    finally { wasAborted = args[1].signal.aborted; }
  });
  assert.deepEqual(await handler(event, ctx), { handled: true, text: 'Paisay Dou is unavailable. Please try again later.' });
  assert.equal(wasAborted, true);
});
