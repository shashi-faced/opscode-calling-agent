// What every phone company adapter offers.
//   placeCall({ to, answerUrl, streamUrl, statusUrl, maxSeconds, ringSeconds }) → { callId }
//   hangup(callId)
//   answer({ streamUrl }) → { type, body }   instructions the company fetches when the phone is picked up
//   verifyHttp({ url, method, params, headers }) , verifyWs({ url, headers }) → boolean
//   status(params) → { state, reason }       state: ringing | answered | ended
//   stream(ws) → Stream                      the live sound
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { ProviderError, statusHint } from '../socket.mjs';

export class Stream extends EventEmitter {
  constructor(ws) {
    super();
    this.ws = ws;
    this.streamId = null;
    this.callId = null;
    ws.on('message', (d) => { let m; try { m = JSON.parse(d.toString()); } catch { return; } this.onMessage(m); });
    ws.on('close', () => this.#closed());
    ws.on('error', () => this.#closed());
  }
  #closed() { if (!this.isClosed) { this.isClosed = true; this.emit('closed'); } }
  out(obj) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }
  close() { try { this.ws.close(); } catch { /* closed */ } }
}

export const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

export const xml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

/** One request to a phone company's API, with plain-language errors. */
export async function api(name, url, { method = 'POST', auth, json, form, okStatuses = [] }) {
  const headers = { authorization: `Basic ${Buffer.from(auth).toString('base64')}` };
  let body;
  if (json) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
  let res;
  try { res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(15_000) }); } catch { throw new ProviderError(name, 'cannot connect.'); }
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
  if (!res.ok && !okStatuses.includes(res.status)) {
    const msg = data.error?.message || data.error || data.message || data.RestException?.Message || '';
    throw new ProviderError(name, res.status === 401 ? 'the account id or token was not accepted. Check them in the agent settings.' : msg ? String(typeof msg === 'string' ? msg : JSON.stringify(msg)).slice(0, 200) : statusHint(res.status), { status: res.status });
  }
  return data;
}
