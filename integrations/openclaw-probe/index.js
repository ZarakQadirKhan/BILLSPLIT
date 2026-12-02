// Dedicated relay Gateway only. Never include message content or phone IDs in logs.
const unavailable = 'Paisay Dou is unavailable. Please try again later.';
const marker = /^PD PROBE ([a-f0-9]{16})$/;
const silent = Object.freeze({ handled: true });

function isApprovedSender(sender, approved) {
  if (!approved || typeof sender !== 'string') return false;
  if (sender === approved) return true;
  // These are equivalent phone-number addresses. Never reinterpret a LID as a number.
  if (!/^\+[1-9][0-9]{6,14}$/.test(approved)) return false;
  return sender === approved.slice(1) + '@s.whatsapp.net';
}

export function createProbe(env, fetcher = fetch, audit = () => {}) {
  const record = (event) => { try { audit(event); } catch { /* Logging cannot release a claim. */ } };
  return async (event, ctx) => {
    try {
      if (ctx?.channelId !== 'whatsapp' || !env.PD_PROBE_ACCOUNT ||
          ctx.accountId !== env.PD_PROBE_ACCOUNT || event?.isGroup !== false ||
          !isApprovedSender(ctx.senderId, env.PD_PROBE_SENDER) ||
          !isApprovedSender(ctx.conversationId?.replace(/^whatsapp:/, ''), env.PD_PROBE_SENDER) ||
          (event.senderId && event.senderId !== ctx.senderId)) {
        record('unapproved-claimed');
        return silent;
      }
      const match = marker.exec(event.content?.trim());
      if (!match) {
        record('non-probe-claimed');
        return { handled: true, text: 'Send PD PROBE followed by the test code.' };
      }
      // Only a synthetic challenge is permitted across this first-milestone boundary.
      const endpoint = new URL(env.PD_PROBE_URL);
      if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
          endpoint.search || endpoint.hash || !/^[a-f0-9]{64}$/.test(env.PD_PROBE_KEY || '')) {
        throw new Error('Invalid probe configuration');
      }
      const response = await fetcher(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2500),
        headers: { authorization: 'Bearer ' + env.PD_PROBE_KEY, 'x-pd-challenge': match[1] }
      });
      // Bounded, header-only response. The server echoes only the synthetic test tag.
      const reply = response.headers.get('x-pd-reply');
      if (response.status !== 204 || response.headers.get('x-pd-challenge') !== match[1] ||
          reply !== 'Paisay Dou received your test. ' + match[1]) {
        throw new Error('Probe unavailable');
      }
      record('backend-claimed');
      return { handled: true, text: reply };
    } catch {
      record('unavailable-claimed');
      return { handled: true, text: unavailable };
    }
  };
}

export default {
  id: 'paisay-dou-probe',
  register(api) {
    const audit = (event) => api.logger.info('paisay-probe ' + event);
    api.on('before_dispatch', createProbe(process.env, fetch, audit), { priority: 10000, timeoutMs: 8000 });
    // Defense and tripwire on the dedicated probe host. Any hit fails the live gate.
    api.on('before_agent_run', () => {
      audit('FAIL-agent-path');
      return { outcome: 'block', reason: 'dedicated-relay', message: unavailable };
    });
    api.on('before_model_request', () => {
      audit('FAIL-model-path');
      throw new Error('Model submission disabled on relay');
    });
  }
};
