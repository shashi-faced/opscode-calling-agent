// Speech-like sound for tests. Each sentence of the pretend person has its own pitch, and each word is one burst.
// The stand-in transcriber works out from the sound it receives which sentence it is and how many words were
// said, so lost, late or repeated sound shows up as wrong words.
import { pcmToMulaw, decodeSample } from '../src/audio/mulaw.mjs';

export const WORD_MS = 260;
export const GAP_MS = 60;
const FIRST_HZ = 300;
const STEP_HZ = 40;
export const pitchOf = (k) => FIRST_HZ + STEP_HZ * k;

export function random(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/** Delays as they occur in reality: mostly near the median, sometimes much longer. */
export function delay(rnd, median, p95) {
  const z = Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  return Math.min(median * 4, median * Math.exp((Math.log(p95 / median) / 1.645) * z));
}

/** One sentence as µ-law. pauses: { afterWord: ms }. */
export function sentence(k, text, { pauses = {}, loud = 6000 } = {}) {
  const n = text.split(/\s+/).length;
  const hz = pitchOf(k);
  const out = [];
  for (let w = 0; w < n; w++) {
    const len = WORD_MS * 8;
    for (let i = 0; i < len; i++) { const e = Math.min(1, i / 80, (len - i) / 80); out.push(loud * e * Math.sin((2 * Math.PI * hz * out.length) / 8000)); }
    const gap = w === n - 1 ? 0 : (pauses[w + 1] || GAP_MS) * 8;
    for (let i = 0; i < gap; i++) out.push(0);
  }
  return pcmToMulaw(Int16Array.from(out));
}
export function noise(ms, rnd, loud = 5000) { return pcmToMulaw(Int16Array.from({ length: ms * 8 }, () => (rnd() * 2 - 1) * loud)); }

/** The agent's voice: about 65 ms per letter, as real voices do. */
export function agentVoice(text, msPerChar = 65) {
  const n = Math.round(text.length * msPerChar * 8 / 160) * 160;
  const o = new Int16Array(n);
  for (let i = 0; i < n; i++) { const e = 0.35 + 0.65 * Math.abs(Math.sin((Math.PI * i) / 1600)); o[i] = 5000 * e * Math.sin((2 * Math.PI * 150 * i) / 8000); }
  return pcmToMulaw(o);
}

export const isSound = (frame) => { let p = 0; for (const b of frame) p = Math.max(p, Math.abs(decodeSample(b))); return p > 700; };

/** Recognises the test sentences in a stream of frames. */
export class Ear {
  constructor(script) { this.script = script; this.buf = []; this.said = new Map(); this.reset(); }
  reset() { this.words = 0; this.k = null; this.burst = 0; this.cross = 0; this.samples = 0; this.last = 0; this.quiet = 0; this.base = null; }
  /** Feed sound; returns true when a new word was recognised. */
  push(bytes) {
    let news = false;
    for (const b of bytes) {
      this.buf.push(b);
      if (this.buf.length < 80) continue; // 10 ms
      const f = this.buf; this.buf = [];
      if (!isSound(f)) {
        this.quiet += 10;
        if (this.burst >= 60 && this.quiet >= 20) this.burst = 0;
        else if (this.quiet >= 20) { this.burst = 0; this.cross = 0; this.samples = 0; }
        continue;
      }
      if (this.quiet >= 20 || this.burst === 0) { this.cross = 0; this.samples = 0; this.counted = false; }
      this.quiet = 0;
      this.burst += 10;
      // The word may begin in the middle of its first 10 ms, so those do not count for the pitch.
      for (const x of f) { const v = decodeSample(x); if (this.burst > 10) { if ((v >= 0) !== (this.last >= 0)) this.cross++; this.samples++; } this.last = v; }
      if (!this.counted && this.burst >= 120) {
        const hz = (this.cross / 2 / this.samples) * 8000;
        const k = Math.round((hz - pitchOf(0)) / STEP_HZ);
        this.counted = true;
        if (k >= 0 && k < this.script.length && Math.abs(hz - pitchOf(k)) < 15) {
          if (this.k !== k) { this.k = k; this.base = this.said.get(k) || 0; this.words = 0; }
          this.words++;
          this.said.set(k, this.base + this.words);
          news = true;
        }
      }
    }
    return news;
  }
  get text() { return this.k === null ? '' : this.script[this.k].split(/\s+/).slice(this.base, this.base + this.words).join(' '); }
}
