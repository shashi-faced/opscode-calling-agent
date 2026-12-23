// Sends the agent's voice to the phone a little ahead of real time (never more than leadMs), so that
// - an interruption takes effect at once, because almost nothing is queued at the carrier;
// - we know which part of the reply the person has really heard.
import { EventEmitter } from 'node:events';
import { FRAME_BYTES, FRAME_MS, msOf, bytesOf } from '../audio/mulaw.mjs';

export class Playout extends EventEmitter {
  /** sink: { sendAudio(buf), clear() } */
  constructor(sink, { leadMs = 240, now = () => performance.now() } = {}) {
    super();
    this.sink = sink;
    this.leadMs = leadMs;
    this.now = now;
    this.queue = []; // Buffers not sent yet
    this.queuedBytes = 0;
    this.reply = null; // { id, sent: Buffer[], sentBytes, ended }
    this.clockStart = null; // when the audio sent so far started playing
    this.clockBytes = 0; // bytes sent since clockStart
    this.paused = false;
    this.timer = null;
  }

  start() { if (!this.timer) { this.timer = setInterval(() => this.tick(), FRAME_MS); this.timer.unref?.(); } }
  stop() { clearInterval(this.timer); this.timer = null; }

  /** Start a new reply. Its audio arrives through push(), then end(). */
  begin(id) {
    this.queue = [];
    this.queuedBytes = 0;
    this.paused = false;
    this.reply = { id, sent: [], sentBytes: 0, ended: false, startedAt: null };
  }

  push(id, buf) {
    if (!this.reply || this.reply.id !== id || !buf.length) return false;
    this.queue.push(buf);
    this.queuedBytes += buf.length;
    this.tick();
    return true;
  }

  end(id) {
    if (this.reply?.id === id) { this.reply.ended = true; this.tick(); }
  }

  /** How much of what was sent has not been played yet (ms). */
  aheadMs() {
    if (this.clockStart === null) return 0;
    return Math.max(0, msOf(this.clockBytes) - (this.now() - this.clockStart));
  }

  /** Is the person hearing the agent now (or about to)? */
  get speaking() { return !!this.reply && !this.paused && (this.queuedBytes > 0 || this.aheadMs() > 0); }
  /** Is there a reply that has not been fully heard? */
  get busy() { return !!this.reply; }

  /** Milliseconds of the current reply that were heard. */
  heardMs() { return this.reply ? Math.max(0, msOf(this.reply.sentBytes) - this.aheadMs()) : 0; }

  tick() {
    const r = this.reply;
    if (!r || this.paused) return;
    while (this.queuedBytes > 0 && this.aheadMs() < this.leadMs) {
      // A short last piece is only sent once we know nothing follows; otherwise wait for a full frame.
      if (this.queuedBytes < FRAME_BYTES && !r.ended) break;
      const frame = this.#take(FRAME_BYTES);
      if (this.aheadMs() === 0) { this.clockStart = this.now(); this.clockBytes = 0; }
      this.clockBytes += frame.length;
      r.sent.push(frame);
      r.sentBytes += frame.length;
      const first = r.startedAt === null;
      if (first) r.startedAt = this.now();
      this.sink.sendAudio(frame);
      if (first) this.emit('started', r.id);
    }
    if (r.ended && this.queuedBytes === 0 && this.aheadMs() === 0) {
      this.reply = null;
      this.emit('finished', { id: r.id, heardMs: msOf(r.sentBytes) });
    }
  }

  #take(n) {
    const parts = [];
    let need = n;
    while (need > 0 && this.queue.length) {
      const b = this.queue[0];
      if (b.length <= need) { parts.push(b); need -= b.length; this.queue.shift(); } else {
        parts.push(b.subarray(0, need));
        this.queue[0] = b.subarray(need);
        need = 0;
      }
    }
    const out = parts.length === 1 ? parts[0] : Buffer.concat(parts);
    this.queuedBytes -= out.length;
    return out;
  }

  /** Go silent now, but keep the rest of the reply in case the person only said "haan". */
  pause() {
    const r = this.reply;
    if (!r || this.paused) return 0;
    const unheard = Math.min(r.sentBytes, Math.floor(bytesOf(this.aheadMs()) / FRAME_BYTES) * FRAME_BYTES);
    this.paused = true;
    this.sink.clear();
    if (unheard > 0) {
      const all = Buffer.concat(r.sent);
      const back = all.subarray(all.length - unheard);
      r.sent = [all.subarray(0, all.length - unheard)];
      r.sentBytes -= unheard;
      this.queue.unshift(back);
      this.queuedBytes += unheard;
    }
    this.clockStart = null;
    this.clockBytes = 0;
    return msOf(r.sentBytes);
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.tick();
  }

  /** Drop the rest of the reply. Returns how much was heard. */
  cancel() {
    const r = this.reply;
    if (!r) return { id: null, heardMs: 0, droppedMs: 0 };
    if (!this.paused) this.pause();
    const res = { id: r.id, heardMs: msOf(r.sentBytes), droppedMs: msOf(this.queuedBytes) };
    this.queue = [];
    this.queuedBytes = 0;
    this.reply = null;
    this.paused = false;
    return res;
  }
}
