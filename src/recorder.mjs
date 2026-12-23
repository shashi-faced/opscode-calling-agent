// Recording, only when the user turned it on (then the opening line says so). Person left, agent right.
import { mulawToPcm } from './audio/mulaw.mjs';
import { writeWav } from './audio/wav.mjs';

export class Recorder {
  constructor(now = () => performance.now()) { this.now = now; this.start = null; this.a = []; this.b = []; this.endA = 0; this.endB = 0; }
  #at() { this.start ??= this.now(); return Math.round((this.now() - this.start) * 8); }
  person(buf) { const at = Math.max(this.endA, this.#at() - 800); this.a.push([at, buf]); this.endA = at + buf.length; }
  agent(buf) { const at = Math.max(this.endB, this.#at()); this.b.push([at, buf]); this.endB = at + buf.length; }
  /** An interruption: what was sent ahead was never heard. */
  cleared() { const now = this.#at(); while (this.b.length && this.b[this.b.length - 1][0] > now) this.b.pop(); this.endB = Math.min(this.endB, now); }
  save(file) {
    const n = Math.max(this.endA, this.endB);
    const mix = (list) => { const o = new Int16Array(n); for (const [at, buf] of list) o.set(mulawToPcm(buf).subarray(0, Math.max(0, n - at)), at); return o; };
    writeWav(file, [mix(this.a), mix(this.b)]);
  }
}
