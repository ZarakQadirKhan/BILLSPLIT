import { createHash, randomUUID, ECDH } from 'node:crypto';
import { setImmediate as yieldTurn, setTimeout as sleep } from 'node:timers/promises';
import { pushDefaults, pushCategories } from '../shared/push.js';
import { isGuestId } from '../shared/guests.js';

const digest = (s) => createHash('sha256').update(s).digest('base64url');
const providers = new Set([
  'fcm.googleapis.com',
  'web.push.apple.com',
  'updates.push.services.mozilla.com',
]);
function invalid() {
  throw Object.assign(Error('Invalid browser subscription.'), { status: 400 });
}
function deviceId(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) invalid();
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    invalid();
  }
  if (
    url.protocol !== 'https:' ||
    !providers.has(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname.length < 2 ||
    url.href !== endpoint
  )
    invalid();
  return digest(endpoint);
}
function subscription(input) {
  const endpoint = input?.endpoint,
    id = deviceId(endpoint);
  const { p256dh, auth } = input?.keys || {};
  const valid = (value, size) =>
    typeof value === 'string' &&
    value.length < 100 &&
    /^[\w-]+$/.test(value) &&
    Buffer.from(value, 'base64url').length === size;
  if (!valid(auth, 16) || !valid(p256dh, 65)) invalid();
  try {
    ECDH.convertKey(Buffer.from(p256dh, 'base64url'), 'prime256v1');
  } catch {
    invalid();
  }
  return { id, subscription: { endpoint, keys: { auth, p256dh } } };
}

const titles = {
  bills: 'Bill update',
  payments: 'Payment update',
  reminders: 'Payment review due',
  friends: 'Friend update',
  settlements: 'Settlement update',
};
function payload(event, device) {
  return {
    owner: event.user_id,
    tag: digest(event.id),
    category: event.category,
    title: titles[event.category],
    body: device.preferences.details ? event.message.slice(0, 320) : undefined,
    target: event.group_plan_id
      ? { group: event.group_plan_id }
      : event.offset_id
        ? { offset: event.offset_id }
        : event.friend_request_id
          ? { friends: true }
          : event.bill_id
            ? { bill: event.bill_id }
            : { activity: true },
  };
}

export function createPush(db, options) {
  const config = options.push || {};
  const subject =
    config.subject ||
    process.env.VAPID_SUBJECT ||
    process.env.APP_BASE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL && 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL);
  const enabled = !!subject && /^(https:\/\/|mailto:)/.test(subject) && process.env.PUSH_DISABLED !== '1';
  const clock = options.clock || (() => new Date());
  let keyPromise;
  async function getKeys() {
    const publicKey = process.env.VAPID_PUBLIC_KEY,
      privateKey = process.env.VAPID_PRIVATE_KEY;
    if (publicKey || privateKey) {
      if (!publicKey || !privateKey) throw Error('Incomplete push configuration.');
      return { publicKey, privateKey, subject };
    }
    // First opt-in setup, shared by every server instance. Never send the private key to a client.
    const filter = { id: 'vapid' };
    let row = await db.one('push_config', filter);
    if (!row) {
      const { generateVAPIDKeys } = await import('web-push');
      try {
        await db.insert('push_config', { ...filter, ...generateVAPIDKeys() });
      } catch (err) {
        if (err.code !== 11000) throw err;
      }
      row = await db.one('push_config', filter);
    }
    return { subject, publicKey: row.publicKey, privateKey: row.privateKey };
  }
  const keys = () =>
    (keyPromise ??= getKeys().catch((err) => {
      keyPromise = null;
      throw err;
    }));
  async function sendDevice(device, message, ttl) {
    const vapidDetails = await keys();
    if (device.publicKey !== vapidDetails.publicKey)
      throw Object.assign(Error('Key changed'), { statusCode: 410 });
    deviceId(device.subscription.endpoint);
    const send = config.send || (await import('web-push')).sendNotification;
    return send(device.subscription, JSON.stringify(message), {
      TTL: ttl,
      timeout: 6000,
      vapidDetails,
      topic: message.tag.slice(0, 32),
    });
  }

  async function adminTest(req,res) {
    if(!enabled) return res.status(503).json({error:'Phone notifications are unavailable.'});
    const {publicKey}=await keys();
    const devices=await db.many('push_devices',{
      publicKey, $or:Object.keys(pushCategories).map(key=>({['preferences.'+key]:true}))
    },{sort:{id:1}});
    const audience=digest(JSON.stringify(devices.map(d=>[d.id,d.binding,d.user])));
    const counts={people:new Set(devices.map(d=>d.user)).size,devices:devices.length};
    if(req.method!=='POST') return res.json({...counts,audience});
    if(req.body?.confirm!==true || req.body.audience!==audience || !devices.length)
      return res.status(409).json({error:'Review the current recipients before sending.'});
    if((await db.rateLimit('admin-push-broadcast')).count>1)
      return res.status(429).json({error:'A test was recently sent. Wait a minute before testing again.'});

    const tag=digest(randomUUID());
    const result={...counts,accepted:0,expired:0,failed:0};
    const queue=devices.values();
    async function worker(){
      for(const device of queue){
        try{
          await sendDevice(device,{owner:device.user,tag,title:'Test notification',
            body:'This is a test from Paisay Dou. No action needed.',target:{activity:true}},120);
          result.accepted++;
        }catch(err){
          if([404,410].includes(err.statusCode)){
            result.expired++;
            await db.remove('push_devices',{id:device.id,binding:device.binding})
              .catch(()=>console.warn('Expired push subscription cleanup failed'));
          }else result.failed++;
        }
      }
    }
    await Promise.all(Array.from({length:Math.min(10,devices.length)},worker));
    res.json(result);
  }

  function mount(api, limited) {
    api.post('/push/test', limited, async (req, res) => {
      const device = await db.one('push_devices', { id: deviceId(req.body?.endpoint), user: req.user.id });
      if (!enabled || !device)
        return res.status(404).json({ error: 'Enable notifications on this device first.' });
      if ((await db.rateLimit('push-test:' + req.user.id)).count > 3)
        return res.status(429).json({ error: 'Wait a minute before testing again.' });
      try {
        await sendDevice(
          device,
          {
            owner: req.user.id,
            tag: digest(randomUUID()),
            title: 'Test notification',
            target: { activity: true },
          },
          120,
        );
        res.json({ accepted: true });
      } catch (err) {
        if ([404, 410].includes(err.statusCode)) {
          await db.remove('push_devices', { id: device.id, binding: device.binding });
          return res
            .status(410)
            .json({ error: 'Subscription expired. Reopen Profile to enable notifications again.' });
        }
        res
          .status(502)
          .json({ error: 'The notification provider did not confirm acceptance. Check your phone.' });
      }
    });
    api.post('/push/status', async (req, res) => {
      if (!enabled || !req.user.claimed) return res.json({ enabled: false });
      const { publicKey } = await keys();
      const device =
        req.body?.endpoint &&
        (await db.one('push_devices', {
          id: deviceId(req.body.endpoint),
          user: req.user.id,
          publicKey,
        }));
      res.json({ enabled: true, publicKey, preferences: device?.preferences || null });
    });
    api.post('/push/subscribe', limited, async (req, res) => {
      if (!enabled || !req.user.claimed)
        return res.status(400).json({ error: 'Notifications are unavailable.' });
      const { id, subscription: sub } = subscription(req.body?.subscription);
      const { publicKey } = await keys();
      const existing = await db.one('push_devices', { id });
      if (existing && existing.user !== req.user.id)
        return res.status(409).json({ error: 'Remove the previous browser subscription and try again.' });
      const preferences = existing?.preferences || pushDefaults;
      await db.update(
        'push_devices',
        { id, user: req.user.id },
        {
          $set: { subscription: sub, publicKey },
          $setOnInsert: { preferences, created: clock(), binding: randomUUID() },
        },
        { upsert: true },
      );
      res.json({ preferences });
    });
    api.patch('/push/preferences', limited, async (req, res) => {
      const preferences = req.body?.preferences;
      if (!preferences || Object.keys(pushDefaults).some((k) => typeof preferences[k] !== 'boolean'))
        invalid();
      const saved = Object.fromEntries(Object.keys(pushDefaults).map((k) => [k, preferences[k]]));
      const r = await db.update(
        'push_devices',
        { id: deviceId(req.body.endpoint), user: req.user.id },
        { $set: { preferences: saved } },
      );
      if (!r.matchedCount)
        return res.status(404).json({ error: 'Enable notifications again on this device.' });
      res.json({ preferences: saved });
    });
    api.delete('/push/subscribe', limited, async (req, res) => {
      await db.remove('push_devices', { id: deviceId(req.body?.endpoint), user: req.user.id });
      res.json({ ok: true });
    });
  }

  // Activity itself is the durable outbox. The marker costs no extra ledger writes.
  function prepare(row) {
    const category =
      row.category ||
      (row.offset_id || row.group_plan_id ? 'settlements' : row.friend_request_id ? 'friends' : null);
    if (!enabled || !Object.hasOwn(pushCategories, category) || isGuestId(row.user_id)) return row;
    return { ...row, category, push: { due: clock(), attempt: 0, done: [] } };
  }

  async function deliver(event) {
    const now = clock(),
      lease = randomUUID();
    const claim = await db.update(
      'events',
      { id: event.id, 'push.due': event.push.due, 'push.attempt': event.push.attempt },
      { $set: { 'push.lease': lease, 'push.due': new Date(+now + 90000) }, $inc: { 'push.attempt': 1 } },
    );
    if (!claim.modifiedCount) return;
    const filter = { id: event.id, 'push.lease': lease };
    const remaining = Math.floor((Date.parse(event.created_at) + 86400000 - now) / 1000);
    let retry = false;
    if (!event.is_read && remaining > 0 && event.push.attempt < 4) {
      const devices = await db.many('push_devices', {
        user: event.user_id,
        created: { $lte: new Date(event.created_at) },
        binding: { $nin: event.push.done },
        ['preferences.' + event.category]: true,
      });
      for (const device of devices) {
        try {
          await sendDevice(device, payload(event, device), remaining);
        } catch (err) {
          if ([404, 410].includes(err.statusCode)) {
            await db.remove('push_devices', { id: device.id, binding: device.binding });
          } else if (!err.statusCode || err.statusCode === 429 || err.statusCode >= 500) {
            retry = true;
            continue;
          } else console.warn('Push provider rejected notification', err.statusCode);
        }
        await db.update('events', filter, { $addToSet: { 'push.done': device.binding } });
      }
    }
    if (retry && event.push.attempt < 3) {
      const delay = config.retryMs ?? [2000, 10000, 60000][event.push.attempt];
      await db.update('events', filter, { $set: { 'push.due': new Date(+clock() + delay) } });
      return delay;
    }
    await db.update('events', filter, { $unset: { push: 1 } });
  }

  let running,
    dirty = false;
  function schedule() {
    if (!enabled) return;
    dirty = true;
    if (!running)
      running = yieldTurn()
        .then(async () => {
          const retries = new Set();
          while (dirty || retries.size) {
            if (!dirty) {
              // Wake for new activity during backoff without polling MongoDB.
              const next = Math.min(...retries);
              await sleep(Math.min(1000, Math.max(0, next - Date.now())));
              for (const time of retries)
                if (time <= Date.now()) {
                  retries.delete(time);
                  dirty = true;
                }
              if (!dirty) continue;
            }
            dirty = false;
            const events = await db.many(
              'events',
              { 'push.due': { $lte: clock() } },
              { sort: { 'push.due': 1 }, limit: 25 },
            );
            for (const event of events) {
              const delay = await deliver(event);
              if (delay !== undefined) retries.add(Date.now() + delay);
            }
            if (events.length === 25) dirty = true;
          }
        })
        .catch((e) => console.error('Push delivery deferred', e.name))
        .finally(() => {
          running = null;
        });
    try {
      options.background?.(running);
    } catch {
      console.warn('Push background task unavailable');
    }
    return running;
  }
  return { mount, adminTest, prepare, schedule, drain: () => running, enabled };
}
