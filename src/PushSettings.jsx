import React, { useEffect, useRef, useState } from 'react';
import { BellRing } from 'lucide-react';
import { request, token } from './api.js';
import { offlineStore } from './offline/storage.js';
import { pushCategories } from '../shared/push.js';
import './push.css';

export function pushSupport(win = window) {
  const n = win.navigator;
  const apple = /iPhone|iPad|iPod/.test(n.userAgent) || (n.platform === 'MacIntel' && n.maxTouchPoints > 1);
  if (apple && !n.standalone && !win.matchMedia?.('(display-mode: standalone)').matches) return 'install';
  if (!win.isSecureContext || !n.serviceWorker || !win.PushManager || !win.Notification)
    return 'unsupported';
  return win.Notification.permission === 'denied' ? 'blocked' : 'available';
}

export function usePushOpen(user, nav, refresh) {
  const actions = useRef();
  actions.current = { nav, refresh };
  useEffect(() => {
    if (!user || !navigator.serviceWorker) return;
    let active = true;
    async function consume() {
      const entry = await offlineStore
        .transaction(['meta'], async (t, r) => {
          const store = t('meta');
          const next = await r(store.get('push-open'));
          if (next && active) await r(store.delete('push-open'));
          return next;
        })
        .catch(() => null);
      if (!active || entry?.userId !== user || Date.now() - entry.at > 120000) return;
      const target = entry.target || {};
      await actions.current.refresh({ sync: false });
      if (!active) return;
      const { nav } = actions.current;
      if (target.bill) nav.open({ screen: 'bill', id: target.bill });
      else if (target.friends) nav.open({ screen: 'friends' });
      else if (target.offset) nav.openModal({ type: 'offsets', offsetId: target.offset });
      else if (target.group) nav.openModal({ type: 'groupReview', planId: target.group });
      else nav.openModal({ type: 'activity' });
    }
    const receive = (e) => {
      if (e.data?.type === 'open-push') void consume();
    };
    navigator.serviceWorker.addEventListener('message', receive);
    void consume();
    return () => {
      active = false;
      navigator.serviceWorker.removeEventListener('message', receive);
    };
  }, [user]);
}

const help = {
  install:
    'On iPhone or iPad with iOS 16.4 or later, open Safari, tap Share → Add to Home Screen, then open Paisay Dou from that icon to enable alerts.',
  unsupported:
    'Notifications need a supported browser and a secure connection. You can still see updates in Activity.',
  blocked:
    'Notifications are blocked. Allow notifications for Paisay Dou in your browser or phone settings, then reopen the app.',
};

export default function PushSettings({ userId, offer = false }) {
  const support = pushSupport();
  const seen = 'pd-push-offer:' + userId;
  const [hidden, hide] = useState(() => offer && !!localStorage.getItem(seen));
  const [config, set] = useState(null),
    [busy, wait] = useState(false),
    [error, warn] = useState('');
  useEffect(() => {
    if (hidden || support !== 'available') return;
    let active = true;
    const controller = new AbortController();
    async function load() {
      try {
        const registration = await navigator.serviceWorker.ready;
        const sub = await registration.pushManager.getSubscription();
        if (!active) return;
        const status = await request('/push/status', {
          method: 'POST',
          body: { endpoint: sub?.endpoint },
          signal: controller.signal,
        });
        if (!active) return;
        if (!status.enabled) {
          warn('Phone notifications are unavailable right now.');
          return;
        }
        if (sub && !status.preferences) await sub.unsubscribe();
        if (status.preferences)
          await offlineStore.put('meta', {
            id: 'push-device',
            userId,
            details: status.preferences.details,
          });
        if (active) set({ ...status, registration, sub: status.preferences ? sub : null });
      } catch {
        if (active) warn('Could not check phone notifications. Reopen Profile to try again.');
      } finally {
        clearTimeout(timeout);
      }
    }
    const timer = setTimeout(load, offer ? 1600 : 0);
    const timeout = setTimeout(() => {
      if (active) {
        active = false;
        controller.abort();
        warn('Phone notification setup timed out. Reopen Profile and try again.');
      }
    }, 15000);
    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(timeout);
      controller.abort();
    };
  }, [support, userId, hidden, offer]);
  function dismiss() {
    localStorage.setItem(seen, '1');
    if (offer) hide(true);
  }
  async function update(action, preferences) {
    if (busy) return;
    const session = token();
    wait(true);
    warn('');
    try {
      let sub = config.sub;
      if (action === 'test') {
        await request('/push/test', { method: 'POST', body: { endpoint: sub.endpoint } });
        warn('The push service accepted the test. Check this phone’s notification centre.');
        return;
      }
      if (action === 'enable') {
        // Call from the tap itself, while Safari still has user activation.
        const key = Uint8Array.from(atob(config.publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
          c.charCodeAt(0),
        );
        sub = await config.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        });
        if (session !== token()) return;
        ({ preferences } = await request('/push/subscribe', {
          method: 'POST',
          body: { subscription: sub.toJSON() },
        }));
      } else if (action === 'disable') {
        await request('/push/subscribe', { method: 'DELETE', body: { endpoint: sub.endpoint } });
        await sub.unsubscribe().catch(() => {});
        sub = null;
        preferences = null;
      } else {
        ({ preferences } = await request('/push/preferences', {
          method: 'PATCH',
          body: { endpoint: sub.endpoint, preferences },
        }));
      }
      if (session !== token()) return;
      await offlineStore.put('meta', {
        id: 'push-device',
        userId: sub ? userId : null,
        details: !!preferences?.details,
      });
      set({ ...config, sub, preferences });
      dismiss();
    } catch (e) {
      warn(
        e.name === 'NotAllowedError'
          ? 'Notifications were not allowed. You can enable them later from Profile.'
          : e.name === 'AbortError'
            ? 'Your phone could not register for notifications. Try again.'
            : e.message,
      );
    } finally {
      wait(false);
    }
  }
  const prefs = config?.preferences;
  if (hidden || (offer && (prefs || (support !== 'install' && !config)))) return null;
  return (
    <section className={offer ? 'push-settings push-offer' : 'push-settings profile-recovery'}>
      <h3>
        <BellRing size={19} /> {offer ? 'Stay on top of payments' : 'Phone notifications'}
      </h3>
      {help[support] ? (
        <p>{help[support]}</p>
      ) : prefs ? (
        <>
          <p>Choose alerts for this device.</p>
          {Object.entries({ ...pushCategories, details: 'Show names and amounts on the lock screen' }).map(
            ([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={prefs[key]}
                  disabled={busy}
                  onChange={(e) => update('preferences', { ...prefs, [key]: e.target.checked })}
                />
                {label}
              </label>
            ),
          )}
          <button type="button" className="button full" disabled={busy} onClick={() => update('test')}>
            Send test notification
          </button>
          <button type="button" className="text-button" disabled={busy} onClick={() => update('disable')}>
            Turn off on this device
          </button>
        </>
      ) : (
        <>
          <p>
            Get alerts about bills and payments even when the app is closed. Names and amounts stay hidden
            by default.
          </p>
          <button
            className="button primary"
            type="button"
            disabled={!config || busy}
            onClick={() => update('enable')}
          >
            {busy ? 'Enabling…' : 'Enable notifications'}
          </button>
        </>
      )}
      {error && <p role="status">{error}</p>}
      {offer && (
        <button type="button" className="text-button" disabled={busy} onClick={dismiss}>
          Maybe later
        </button>
      )}
    </section>
  );
}
