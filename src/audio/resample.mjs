// Streaming sample-rate conversion for the few places that cannot speak 8 kHz µ-law
// (local Piper voice, browser microphone). Averages when going down, interpolates between samples.
export class Resampler {
  constructor(from, to) {
    this.from = from;
    this.to = to;
    this.step = from / to;
    this.pos = 0;
    this.tail = new Int16Array(0);
    // Simple low-pass before going down, so high sounds do not fold back as hiss.
    this.window = Math.max(1, Math.round(this.step));
  }

  push(pcm) {
    if (this.from === this.to) return pcm;
    const all = new Int16Array(this.tail.length + pcm.length);
    all.set(this.tail);
    all.set(pcm, this.tail.length);
    const w = this.window;
    const last = all.length - w - 1;
    const out = [];
    let p = this.pos;
    for (; p <= last; p += this.step) {
      const i = Math.floor(p);
      const f = p - i;
      if (w === 1) out.push(all[i] * (1 - f) + all[i + 1] * f);
      else {
        let a = 0, b = 0;
        for (let k = 0; k < w; k++) { a += all[i + k]; b += all[i + k + 1]; }
        out.push((a * (1 - f) + b * f) / w);
      }
    }
    const keep = Math.min(all.length, Math.max(0, Math.floor(p)));
    this.tail = all.slice(keep);
    this.pos = p - keep;
    return Int16Array.from(out, (v) => Math.max(-32768, Math.min(32767, Math.round(v))));
  }
}

export const resample = (pcm, from, to) => new Resampler(from, to).push(pcm);
