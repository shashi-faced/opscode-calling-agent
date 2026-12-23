// Reply times. For each turn: when each stage happened, counted from the last sound the person made.
export const percentile = (values, p) => {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1))];
};
export const median = (values) => {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

export class TurnMetrics {
  constructor() { this.turns = []; this.interruptions = []; this.current = null; }

  /** The person has stopped; at = time of their last sound. Kept until the reply starts. */
  begin(at, text = '') {
    this.current = { n: this.turns.length + 1, userEnd: at, words: text ? text.split(/\s+/).length : 0, stages: {} };
    return this.current;
  }
  /** Record a stage once (the first time wins). */
  mark(stage, at) {
    if (this.current && this.current.stages[stage] === undefined) this.current.stages[stage] = Math.round(at - this.current.userEnd);
  }
  set(key, value) { if (this.current) this.current[key] = value; }
  /** Reply audio has started. */
  finish(at) {
    const c = this.current;
    if (!c) return null;
    c.replyMs = Math.round(at - c.userEnd);
    if (c.firstSoundMs === undefined) c.firstSoundMs = c.replyMs;
    delete c.userEnd;
    this.turns.push(c);
    this.current = null;
    return c;
  }
  drop() { this.current = null; }

  summary() {
    const r = this.turns.map((t) => t.replyMs);
    const round = (x) => (x === null ? null : Math.round(x));
    return {
      turns: this.turns.length,
      medianMs: round(median(r)),
      p95Ms: round(percentile(r, 95)),
      slowestMs: r.length ? Math.max(...r) : null,
      firstSoundMedianMs: round(median(this.turns.map((t) => t.firstSoundMs))),
      headStartUsed: this.turns.filter((t) => t.headStart).length,
      fillers: this.turns.filter((t) => t.filler).length,
      interruptions: this.interruptions.length,
      stopMedianMs: round(median(this.interruptions)),
    };
  }
}
