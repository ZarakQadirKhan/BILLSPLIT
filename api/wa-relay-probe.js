import { timingSafeEqual } from 'node:crypto';

// Inert until enabled in the test deployment. A repeated challenge has no side effects.
export function probeResponse(request, key = process.env.PD_PROBE_KEY) {
  const empty = (status, headers) => new Response(null, {
    status, headers: { 'cache-control': 'no-store', ...headers }
  });
  if (!/^[a-f0-9]{64}$/.test(key || '')) return empty(404);
  if (request.method !== 'POST') return empty(405, { allow: 'POST' });
  const expected = Buffer.from('Bearer ' + key);
  const supplied = Buffer.from(request.headers.get('authorization') || '');
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return empty(401);
  const challenge = request.headers.get('x-pd-challenge') || '';
  if (!/^[a-f0-9]{16}$/.test(challenge) || request.body !== null) return empty(400);
  return empty(204, { 'x-pd-challenge': challenge, 'x-pd-reply': 'Paisay Dou received your test. ' + challenge });
}

export default { fetch: (request) => probeResponse(request) };
