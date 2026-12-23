// Speech-to-text, common part. We decide where an utterance starts and ends (voice detector + word rules);
// the service streams partial words meanwhile and one final text per utterance.
//
//   start(uid, preroll)   the person began to speak; preroll = the last 300 ms, so no first syllable is lost
//   push(frame)           every 20 ms frame of the call
//   end(uid)              the person paused: finish this utterance now
//   events: partial { uid, text }, final { uid, text }, error
import { EventEmitter } from 'node:events';
import { openSocket, closeSocket, parse, ProviderError, statusHint } from '../socket.mjs';

export class Stt extends EventEmitter {
  constructor({ name, log = () => {} }) {
    super();
    this.name = name;
    this.log = log;
    this.ws = null;
    this.closing = false;
    this.current = null; // uid being spoken
    this.lastText = new Map(); // uid -> newest partial
    this.timers = new Map();
  }

  /** ms of quiet after which the pipeline asks for the final text. */
  get finalizeMs() { return 200; }

  async connect(url, headers) {
    this.ws = await openSocket(this.name, url, { headers });
    this.ws.on('message', (d) => { const m = parse(d); if (m) this.onMessage(m); });
    this.ws.on('close', (code, reason) => {
      if (this.closing) return;
      this.emit('error', new ProviderError(this.name, `the connection closed (${code}${reason?.length ? `, ${String(reason).slice(0, 120)}` : ''}).`));
    });
  }

  partial(uid, text) {
    if (!uid || !text?.trim()) return;
    this.lastText.set(uid, text.trim());
    this.emit('partial', { uid, text: text.trim() });
  }

  final(uid, text) {
    if (!uid) return;
    clearTimeout(this.timers.get(uid));
    this.timers.delete(uid);
    this.lastText.delete(uid);
    this.emit('final', { uid, text: (text || '').trim() });
  }

  /** If a final never comes, settle for the last partial. */
  expectFinal(uid, ms = 1500) {
    this.timers.set(uid, setTimeout(() => { this.log('stt_final_missing', { service: this.name }); this.final(uid, this.lastText.get(uid) || ''); }, ms));
  }

  fail(message, { status = null, fatal = true } = {}) {
    const hint = status && status !== 1000 ? statusHint(status, message) : message;
    if (fatal) this.emit('error', new ProviderError(this.name, hint, { status }));
    else this.log('stt_warning', { service: this.name, message });
  }

  close() {
    this.closing = true;
    clearInterval(this.keepAlive);
    for (const t of this.timers.values()) clearTimeout(t);
    closeSocket(this.ws);
  }
}
