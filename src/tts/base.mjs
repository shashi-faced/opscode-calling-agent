// Text-to-speech, common part. One reply = begin(id), text(id, phrase) for each phrase, end(id).
// Events: audio(id, µ-law bytes), done(id), error(e). cancel(id) stops a reply; nothing more arrives for it.
//
// Most services speak one thing per connection and cannot be told to stop. So a few connections are kept
// open ("lines"): one speaks, the others wait. A cancelled line is ignored until it has finished talking
// to itself, then it goes back into use.
import { EventEmitter } from 'node:events';

export class Tts extends EventEmitter {
  constructor({ name, log = () => {} }) { super(); this.name = name; this.log = log; }

  /** Render a fixed sentence completely. Used for the opening line before the phone rings. */
  render(text, timeoutMs = 12_000) {
    const id = `render-${Math.random().toString(36).slice(2)}`;
    return new Promise((resolve, reject) => {
      const parts = [];
      const stop = () => { clearTimeout(t); this.off('audio', onAudio); this.off('done', onDone); this.off('error', onError); };
      const onAudio = (i, b) => { if (i === id) parts.push(b); };
      const onDone = (i) => { if (i === id) { stop(); resolve(Buffer.concat(parts)); } };
      const onError = (e) => { stop(); reject(e); };
      const t = setTimeout(() => { stop(); this.cancel(id); reject(new Error(`${this.name}: no sound came back.`)); }, timeoutMs);
      this.on('audio', onAudio); this.on('done', onDone); this.on('error', onError);
      this.begin(id); this.text(id, text); this.end(id);
    });
  }
}

/** Shared by services with one voice stream per connection. Subclass gives makeLine(). */
export class PooledTts extends Tts {
  constructor(opts) {
    super(opts);
    this.size = opts.lines || 2;
    this.lines = [];
    this.byId = new Map();
    this.waiting = []; // replies that found no free line
    this.closing = false;
  }

  async open() {
    this.lines = await Promise.all(Array.from({ length: this.size }, () => this.#add()));
  }

  async #add() {
    const line = await this.makeLine();
    line.on('audio', (b) => { if (line.id !== null) this.emit('audio', line.id, b); });
    line.on('done', () => {
      const id = line.id;
      line.id = null;
      if (id !== null) { this.byId.delete(id); this.emit('done', id); }
      if (!line.reusable) line.close();
      this.#next();
    });
    line.on('dead', (e) => {
      const id = line.id;
      this.lines = this.lines.filter((l) => l !== line);
      if (this.closing) return;
      if (id !== null) { this.byId.delete(id); this.emit('error', e); return; }
      if (e?.fatal && e.status) { this.emit('error', e); return; }
      this.#add().then((l) => { if (this.closing) l.close(); else { this.lines.push(l); this.#next(); } }, (err) => this.emit('error', err));
    });
    return line;
  }

  #next() {
    while (this.waiting.length) {
      const line = this.lines.find((l) => l.free);
      if (!line) return;
      const w = this.waiting.shift();
      this.#assign(w.id, line);
      for (const t of w.texts) line.text(t);
      if (w.ended) line.end();
    }
  }

  #assign(id, line) { line.begin(); line.id = id; this.byId.set(id, line); }

  begin(id) {
    const line = this.lines.find((l) => l.free);
    if (line) this.#assign(id, line);
    else { this.log('tts_no_free_line', { service: this.name }); this.waiting.push({ id, texts: [], ended: false }); }
  }
  text(id, phrase) {
    const w = this.waiting.find((x) => x.id === id);
    if (w) w.texts.push(phrase); else this.byId.get(id)?.text(phrase);
  }
  end(id) {
    const w = this.waiting.find((x) => x.id === id);
    if (w) w.ended = true; else this.byId.get(id)?.end();
  }
  cancel(id) {
    this.waiting = this.waiting.filter((x) => x.id !== id);
    const line = this.byId.get(id);
    if (!line) return;
    this.byId.delete(id);
    line.id = null;
    line.cancel();
    this.#next();
  }
  close() { this.closing = true; for (const l of this.lines) l.close(); this.lines = []; }
}

/** One connection. States: free → busy → (done) free, or busy → draining → free. */
export class Line extends EventEmitter {
  constructor() { super(); this.id = null; this.busy = false; this.draining = false; this.reusable = true; this.dead = false; }
  get free() { return !this.busy && !this.draining && !this.dead; }
  begin() { this.busy = true; }
  finished() { this.busy = false; const was = this.draining; this.draining = false; clearTimeout(this.drainTimer); this.emit('done'); return was; }
}
