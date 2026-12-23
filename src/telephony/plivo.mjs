// Plivo: recommended for Indian mobiles. https://plivo.com/docs/voice , read 24 Dec 2026
import crypto from 'node:crypto';
import { Stream, api, safeEqual, xml } from './base.mjs';

class PlivoStream extends Stream {
  onMessage(m) {
    if (m.event === 'start') { this.streamId = m.start?.streamId; this.callId = m.start?.callId; this.emit('ready'); }
    else if (m.event === 'media') this.emit('audio', Buffer.from(m.media.payload, 'base64'));
    else if (m.event === 'playedStream') this.emit('mark', m.name);
    else if (m.event === 'dtmf') this.emit('dtmf', m.dtmf?.digit);
  }
  sendAudio(b) { this.out({ event: 'playAudio', media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload: b.toString('base64') } }); }
  mark(name) { this.out({ event: 'checkpoint', streamId: this.streamId, name }); }
  clear() { this.out({ event: 'clearAudio', streamId: this.streamId }); }
}

const HANGUP = {
  1010: ['failed', 'The Plivo account has no credit left.'],
  2070: ['failed', 'Plivo stopped the call because one end of the audio is outside India.'],
  3000: ['no_answer', 'Nobody answered.'],
  3010: ['busy', 'The line was busy.'],
  3020: ['rejected', 'The call was declined.'],
  6010: ['no_answer', 'Nobody answered.'],
  7011: ['failed', 'Plivo could not reach this laptop.'],
  9100: ['voicemail', 'An answering machine picked up.'],
};

export class Plivo {
  constructor({ authId, authToken, from, base = 'https://api.plivo.com' }) { Object.assign(this, { authId, authToken, from, base, name: 'Plivo' }); }
  get #auth() { return `${this.authId}:${this.authToken}`; }
  get #calls() { return `${this.base}/v1/Account/${encodeURIComponent(this.authId)}/Call/`; }

  async placeCall({ to, answerUrl, statusUrl, maxSeconds, ringSeconds = 40 }) {
    const r = await api('Plivo', this.#calls, { auth: this.#auth, json: {
      from: this.from.replace(/^\+/, ''), to: to.replace(/^\+/, ''), answer_url: answerUrl, answer_method: 'POST',
      ring_url: statusUrl, ring_method: 'POST', hangup_url: statusUrl, hangup_method: 'POST',
      time_limit: maxSeconds, ring_timeout: ringSeconds,
    } });
    return { callId: r.request_uuid };
  }
  hangup(callId) { return api('Plivo', `${this.#calls}${encodeURIComponent(callId)}/`, { method: 'DELETE', auth: this.#auth, okStatuses: [404] }); }
  /** Cheap check that the account id and token work. */
  check() { return api('Plivo', `${this.base}/v1/Account/${encodeURIComponent(this.authId)}/`, { method: 'GET', auth: this.#auth }); }

  answer({ streamUrl }) {
    return { type: 'text/xml', body: `<?xml version="1.0" encoding="UTF-8"?><Response><Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">${xml(streamUrl)}</Stream></Response>` };
  }

  #sign(text, nonce) { return crypto.createHmac('sha256', this.authToken).update(`${text}.${nonce}`).digest('base64'); }
  #matches(headers, text) {
    const nonce = headers['x-plivo-signature-v3-nonce'];
    if (!nonce) return false;
    const want = this.#sign(text, nonce);
    return [headers['x-plivo-signature-v3'], headers['x-plivo-signature-ma-v3']].flatMap((h) => String(h || '').split(',')).some((s) => safeEqual(s.trim(), want));
  }
  verifyHttp({ url, method, params, headers }) {
    // The docs' example puts a dot between address and parameters only when the address has a query; ours has none,
    // and Plivo's own SDKs add "?" for a POST without a query, so all forms are accepted.
    const tail = method === 'POST' ? Object.keys(params).sort().map((k) => k + params[k]).join('') : '';
    return [url + tail, `${url}?${tail}`, `${url}.${tail}`, `${url}?.${tail}`].some((t) => this.#matches(headers, t));
  }
  verifyWs({ url, headers }) { return this.#matches(headers, url); }

  status(p) {
    if (p.CallStatus === 'ringing' || p.Event === 'Ring') return { state: 'ringing' };
    if (p.HangupCause || p.HangupCauseCode || p.Event === 'Hangup' || p.CallStatus === 'completed') {
      const known = HANGUP[Number(p.HangupCauseCode)];
      return { state: 'ended', outcome: known?.[0] || null, reason: known?.[1] || null, cost: p.TotalCost ? `$${p.TotalCost}` : null, billedSeconds: Number(p.BillDuration) || null };
    }
    if (p.CallStatus === 'in-progress') return { state: 'answered' };
    return { state: null };
  }
  stream(ws) { return new PlivoStream(ws); }
}
