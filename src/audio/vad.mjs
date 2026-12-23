// Who is speaking right now? A light detector on 20 ms frames: loudness against a background level
// that it keeps learning. No model, so it costs the laptop nothing.
import { decodeSample, FRAME_MS } from './mulaw.mjs';

/** Loudness of a µ-law frame in dB below full scale (0 = loudest, about -80 = silence). */
export function loudness(frame) {
  let sum = 0;
  let mean = 0;
  for (let i = 0; i < frame.length; i++) mean += decodeSample(frame[i]);
  mean /= frame.length || 1;
  for (let i = 0; i < frame.length; i++) { const v = decodeSample(frame[i]) - mean; sum += v * v; }
  const rms = Math.sqrt(sum / (frame.length || 1));
  return 20 * Math.log10(Math.max(rms, 1) / 32768);
}

export class VoiceDetector {
  constructor({ marginDb = 11, minDb = -46, overlapExtraDb = 5, startMs = 60 } = {}) {
    Object.assign(this, { marginDb, minDb, overlapExtraDb, startMs });
    this.noiseDb = -60;
    this.recent = []; // loudness of the last 1.5 s, to learn the background
    this.silenceMs = Infinity; // time since the last voiced frame
    this.speechMs = 0; // voiced time in this stretch of speech
    this.spanMs = 0; // from the start of this stretch until its last voiced frame
    this.active = false;
    this.run = 0;
  }

  /**
   * Feed one frame. agentSpeaking raises the bar a little, because the phone may return
   * a faint echo of the agent's own voice.
   * Returns { voiced, started, silenceMs, speechMs, spanMs, active }.
   */
  push(frame, { agentSpeaking = false } = {}) {
    const ms = frame.length / 8 || FRAME_MS;
    const db = loudness(frame);
    this.recent.push(db);
    if (this.recent.length > 75) this.recent.shift();
    // Background = quiet part of the last 1.5 s. It rises slowly and falls quickly.
    const sorted = [...this.recent].sort((a, b) => a - b);
    const quiet = sorted[Math.floor(sorted.length * 0.15)];
    this.noiseDb += (quiet - this.noiseDb) * (quiet < this.noiseDb ? 0.3 : this.active ? 0.002 : 0.03);
    this.noiseDb = Math.max(-75, Math.min(-32, this.noiseDb));

    const bar = Math.max(this.minDb, this.noiseDb + this.marginDb) + (agentSpeaking ? this.overlapExtraDb : 0);
    const voiced = db > bar;
    let started = false;
    if (voiced) {
      this.run += ms;
      if (!this.active && this.run >= this.startMs) {
        this.active = true;
        started = true;
        this.speechMs = this.run - ms;
        this.spanMs = this.run - ms;
      }
      if (this.active) { this.speechMs += ms; this.spanMs += (this.silenceMs === Infinity ? 0 : this.silenceMs) + ms; }
      if (this.active || this.run >= this.startMs) this.silenceMs = 0;
    } else {
      this.run = 0;
      if (this.silenceMs !== Infinity) this.silenceMs += ms;
    }
    return { voiced, started, db, silenceMs: this.silenceMs, speechMs: this.speechMs, spanMs: this.spanMs, active: this.active };
  }

  /** The turn is over (or was only noise): the next voiced frames start a new stretch. */
  endStretch() {
    this.active = false;
    this.run = 0;
    this.speechMs = 0;
    this.spanMs = 0;
    this.silenceMs = Infinity;
  }
}
