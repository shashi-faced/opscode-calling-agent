// Exotel: for companies that already have an account. Its sound is 16-bit PCM instead of µ-law, sent in
// pieces of 100 ms. https://developer.exotel.com/docs/agentstream , read 24 Dec 2026
import { Stream, api } from './base.mjs';
import { bufferToPcm, mulawToPcm, pcmToBuffer, pcmToMulaw } from '../audio/mulaw.mjs';

class ExotelStream extends Stream {
  constructor(ws) { super(ws); this.pending = []; this.bytes = 0; }
  onMessage(m) {
    if (m.event === 'start') { this.streamId = m.stream_sid || m.start?.stream_sid; this.callId = m.start?.call_sid; this.emit('ready'); }
    else if (m.event === 'media') this.emit('audio', pcmToMulaw(bufferToPcm(Buffer.from(m.media.payload, 'base64'))));
    else if (m.event === 'mark') this.emit('mark', m.mark?.name);
    else if (m.event === 'dtmf') this.emit('dtmf', m.dtmf?.digit);
    else if (m.event === 'stop') this.close();
  }
  sendAudio(b) {
    this.pending.push(pcmToBuffer(mulawToPcm(b)));
    this.bytes += b.length * 2;
    clearTimeout(this.timer);
    // 100 ms pieces; the last short piece goes out as soon as nothing follows.
    if (this.bytes >= 1600) this.#flush(); else this.timer = setTimeout(() => this.#flush(), 45);
  }
  #flush() {
    if (!this.bytes) return;
    let all = Buffer.concat(this.pending);
    this.pending = [];
    this.bytes = 0;
    if (all.length % 320) all = Buffer.concat([all, Buffer.alloc(320 - (all.length % 320))]);
    this.out({ event: 'media', stream_sid: this.streamId, media: { payload: all.toString('base64') } });
  }
  mark(name) { this.#flush(); this.out({ event: 'mark', stream_sid: this.streamId, mark: { name } }); }
  clear() { clearTimeout(this.timer); this.pending = []; this.bytes = 0; this.out({ event: 'clear', stream_sid: this.streamId }); }
}

export class Exotel {
  constructor({ sid, apiKey, apiToken, from, base = 'https://api.in.exotel.com' }) { Object.assign(this, { sid, apiKey, apiToken, from, base, name: 'Exotel', needsNoAnswerUrl: true }); }
  get #auth() { return `${this.apiKey}:${this.apiToken}`; }

  async placeCall({ to, streamUrl, statusUrl, maxSeconds, ringSeconds = 40 }) {
    const r = await api('Exotel', `${this.base}/v1/Accounts/${encodeURIComponent(this.sid)}/Calls/connect.json`, { auth: this.#auth, form: { From: to, CallerId: this.from, StreamUrl: `${streamUrl}?sample-rate=8000`, StreamType: 'bidirectional', TimeLimit: String(maxSeconds), TimeOut: String(ringSeconds), StatusCallback: statusUrl } });
    return { callId: r.Call?.Sid };
  }
  /** Exotel has no hang-up request in the pages read; closing the sound stream ends the call. */
  async hangup() { return {}; }
  check() { return api('Exotel', `${this.base}/v1/Accounts/${encodeURIComponent(this.sid)}/Calls.json?PageSize=1`, { method: 'GET', auth: this.#auth }); }
  answer() { return { type: 'text/plain', body: '' }; }
  // Exotel does not sign its requests. The address itself is the secret: 128 random bits, used for one call.
  verifyHttp() { return true; }
  verifyWs() { return true; }
  status(p) {
    const s = String(p.Status || p.CallStatus || '').toLowerCase();
    if (s === 'in-progress') return { state: 'answered' };
    const e = { completed: [null, null], failed: ['failed', 'Exotel could not connect the call.'], busy: ['busy', 'The line was busy.'], 'no-answer': ['no_answer', 'Nobody answered.'], canceled: ['stopped', 'The call was cancelled.'] }[s];
    return e ? { state: 'ended', outcome: e[0], reason: e[1] } : { state: null };
  }
  stream(ws) { return new ExotelStream(ws); }
}
