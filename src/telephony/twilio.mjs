// Twilio: quick to sign up, but Indian phones see a foreign number. https://www.twilio.com/docs/voice/media-streams , read 24 Dec 2026
import crypto from 'node:crypto';
import { Stream, api, safeEqual, xml } from './base.mjs';

class TwilioStream extends Stream {
  onMessage(m) {
    if (m.event === 'start') { this.streamId = m.start?.streamSid || m.streamSid; this.callId = m.start?.callSid; this.emit('ready'); }
    else if (m.event === 'media') { if (m.media.track !== 'outbound') this.emit('audio', Buffer.from(m.media.payload, 'base64')); }
    else if (m.event === 'mark') this.emit('mark', m.mark?.name);
    else if (m.event === 'dtmf') this.emit('dtmf', m.dtmf?.digit);
    else if (m.event === 'stop') this.close();
  }
  sendAudio(b) { this.out({ event: 'media', streamSid: this.streamId, media: { payload: b.toString('base64') } }); }
  mark(name) { this.out({ event: 'mark', streamSid: this.streamId, mark: { name } }); }
  clear() { this.out({ event: 'clear', streamSid: this.streamId }); }
}

const ENDED = { busy: ['busy', 'The line was busy.'], 'no-answer': ['no_answer', 'Nobody answered.'], failed: ['failed', 'Twilio could not connect the call.'], canceled: ['stopped', 'The call was cancelled.'], completed: [null, null] };

export class Twilio {
  constructor({ accountSid, authToken, from, base = 'https://api.twilio.com' }) { Object.assign(this, { accountSid, authToken, from, base, name: 'Twilio' }); }
  get #auth() { return `${this.accountSid}:${this.authToken}`; }
  get #root() { return `${this.base}/2010-04-01/Accounts/${encodeURIComponent(this.accountSid)}`; }

  async placeCall({ to, answerUrl, statusUrl, maxSeconds, ringSeconds = 40 }) {
    const form = [['To', to], ['From', this.from], ['Url', answerUrl], ['Method', 'POST'], ['StatusCallback', statusUrl], ['StatusCallbackMethod', 'POST'], ['TimeLimit', String(maxSeconds)], ['Timeout', String(ringSeconds)], ...['ringing', 'answered', 'completed'].map((e) => ['StatusCallbackEvent', e])];
    const r = await api('Twilio', `${this.#root}/Calls.json`, { auth: this.#auth, form });
    return { callId: r.sid };
  }
  hangup(callId) { return api('Twilio', `${this.#root}/Calls/${encodeURIComponent(callId)}.json`, { auth: this.#auth, form: { Status: 'completed' }, okStatuses: [404] }); }
  check() { return api('Twilio', `${this.#root}.json`, { method: 'GET', auth: this.#auth }); }
  answer({ streamUrl }) { return { type: 'text/xml', body: `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><Stream url="${xml(streamUrl)}"/></Connect></Response>` }; }

  #sign(text) { return crypto.createHmac('sha1', this.authToken).update(text).digest('base64'); }
  verifyHttp({ url, method, params, headers }) {
    const tail = method === 'POST' ? Object.keys(params).sort().map((k) => k + params[k]).join('') : '';
    return safeEqual(headers['x-twilio-signature'], this.#sign(url + tail));
  }
  verifyWs({ url, headers }) { return [url, `${url}/`].some((u) => safeEqual(headers['x-twilio-signature'], this.#sign(u))); }

  status(p) {
    if (p.CallStatus === 'ringing' || p.CallStatus === 'initiated' || p.CallStatus === 'queued') return { state: 'ringing' };
    if (p.CallStatus === 'in-progress') return { state: 'answered' };
    const e = ENDED[p.CallStatus];
    return e ? { state: 'ended', outcome: e[0], reason: e[1], billedSeconds: Number(p.CallDuration) || null } : { state: null };
  }
  stream(ws) { return new TwilioStream(ws); }
}
