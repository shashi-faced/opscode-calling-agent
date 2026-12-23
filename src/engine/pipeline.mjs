// The pipeline voice: listen (STT) → think (LLM) → speak (TTS), overlapped so that the waiting times
// run next to each other instead of one after the other. See docs/LATENCY.md.
//
// Everything a voice engine offers the call (same for GPT-Live and Realtime):
//   connect()                   open everything, before the phone rings
//   frame(buf, v)               every 20 ms of the person's sound, with the voice detector's result
//   say(text, opts)             speak a fixed sentence; resolves when it was heard (or interrupted)
//   listenOnly                  true = write down what is said, do not answer yet
//   note(text)                  something the model should know from now on ("wrap up")
//   close()
// Events: user { text }, agent { text, interrupted }, end_call { doNotCall }, error
import { EventEmitter } from 'node:events';
import { endpointDelay, isBackchannel, sameMeaning, PhraseSplitter, heardPart, wordsOf } from './phrases.mjs';
import { speechProblem } from '../guard/speech.mjs';
import { msOf } from '../audio/mulaw.mjs';

const T = {
  pause: 80, // quiet before the head start begins
  barge: 160, // voice over the agent before it goes silent
  bargeShielded: 1200, // same during the opening line, so a second "hello?" does not cut off who is calling
  noiseWait: 500, // quiet without any words → it was noise
  shortSound: 700, // sounds shorter than this may be "haan"
  finalWait: 250, // extra wait for the final transcript when the turn is otherwise over
  filler: 1100, // nothing ready this long after the turn was confirmed → "hmm"
  preroll: 15, // frames kept from before the voice was noticed
};

export class Pipeline extends EventEmitter {
  constructor({ stt, llm, tts, playout, metrics, vad, system, lines, log = () => {}, now = () => performance.now(), onUserTurn = () => null, fillers = true }) {
    super();
    Object.assign(this, { stt, llm, tts, playout, metrics, vad, system, lines, log, now, onUserTurn, fillersOn: fillers });
    this.history = [];
    this.notes = [];
    this.listenOnly = true;
    this.shield = false;
    this.closed = false;
    this.n = 0;
    this.cache = new Map(); // fixed sentence -> sound
    this.ring = [];
    this.turn = null; // what the person is saying: { segs: Map(uid → {text, final}), quiet, lastSound, textAt }
    this.reply = null; // the agent's current or prepared answer
    this.fixed = null; // a fixed sentence being spoken
    this.barge = null; // an interruption being judged
    this.sinceFiller = 99;

    stt.on('partial', (e) => this.#heard(e, false));
    stt.on('final', (e) => this.#heard(e, true));
    stt.on('error', (e) => this.#fail(e));
    tts.on('audio', (id, b) => this.#voiceAudio(id, b));
    tts.on('done', (id) => this.#voiceDone(id));
    tts.on('error', (e) => this.#fail(e));
    playout.on('started', (id) => this.#playStarted(id));
    playout.on('finished', ({ id }) => this.#playFinished(id));
  }

  async connect() {
    const { opening, fillers, technical } = this.lines;
    await Promise.all([this.stt.open(), this.tts.open(), this.llm.warm({ system: this.system })]);
    // These are made now: the opening and the "hmm" play without delay, and the apology still works if a service fails.
    for (const t of [opening, technical, ...(this.fillersOn ? fillers.slice(0, 2) : [])]) this.cache.set(t, await this.tts.render(t));
  }

  #fail(e) { if (!this.closed) this.emit('error', e); }
  #id(kind) { return `${kind}${++this.n}`; }

  // ---------------------------------------------------------------- listening

  frame(buf, v) {
    if (this.closed) return;
    const t = this.now();
    if (v.started) this.#soundStarts(t);
    const turn = this.turn;
    if (turn?.open) {
      this.stt.push(buf);
      if (v.voiced) { turn.lastSound = t; turn.quiet = 0; } else turn.quiet += msOf(buf.length);
    } else {
      this.stt.push(buf); // services that want continuous sound use it, others ignore it
      this.ring.push(buf);
      if (this.ring.length > T.preroll) this.ring.shift();
      if (turn) turn.quiet += msOf(buf.length);
    }
    if (turn) this.#listen(turn, v, t);
  }

  #soundStarts(t) {
    const uid = this.#id('u');
    if (!this.turn) this.turn = { segs: new Map(), quiet: 0, lastSound: t, startedAt: t - this.vad.startMs };
    this.turn.segs.set(uid, { text: '', final: false });
    this.turn.open = uid;
    this.turn.quiet = 0;
    this.turn.lastSound = t;
    this.turn.resumedAt = t;
    this.stt.start(uid, Buffer.concat(this.ring));
    this.ring = [];
  }

  #text(turn = this.turn) { return [...turn.segs.values()].map((s) => s.text).filter(Boolean).join(' '); }

  #heard({ uid, text }, final) {
    const seg = this.turn?.segs.get(uid);
    if (!seg) { this.#lateFinal(uid, text, final); return; }
    seg.text = text || seg.text;
    seg.final = seg.final || final;
    if (this.turn.quiet > 0) this.#listen(this.turn, { voiced: false, speechMs: 0 }, this.now());
  }

  /** The final text came after we had already started to answer. */
  #lateFinal(uid, text, final) {
    const r = this.reply;
    if (!final || !text || !r?.segs?.has(uid)) return;
    r.segs.get(uid).text = text;
    const full = [...r.segs.values()].map((s) => s.text).filter(Boolean).join(' ');
    if (sameMeaning(full, r.basis)) { if (r.userEntry) r.userEntry.content = full; return; }
    this.log('late_correction', { played: r.started });
    if (r.userEntry) r.userEntry.content = full;
    if (!r.started && !this.playout.busy) { this.#dropReply(); this.#answer(full, r.segs, r.userEntry); }
  }

  /** Called every 20 ms while someone is, or just was, speaking. */
  #listen(turn, v, t) {
    const speakingOver = this.playout.busy || this.fixed;
    if (speakingOver && !this.#judgeOverlap(turn, v, t)) return;

    // They went on talking after a pause: a prepared or just-starting answer no longer fits.
    if (turn.open && v.voiced && v.speechMs >= 100 && this.reply && !this.reply.started) this.#takeBack(turn);

    if (v.voiced) return;
    if (turn.open && turn.quiet >= this.stt.finalizeMs) {
      this.stt.end(turn.open);
      turn.open = null;
      this.vad.endStretch();
    }
    const text = this.#text(turn);
    if (!text) {
      if (turn.quiet >= 1500) { this.turn = null; this.vad.endStretch(); } // a cough, a door
      return;
    }
    if (this.listenOnly) {
      if (turn.quiet >= 500) { this.turn = null; this.history.push({ role: 'user', content: text }); this.emit('user', { text, open: true }); }
      return;
    }
    const need = endpointDelay(text);
    // Head start: prepare the answer now, play it once the turn is really over.
    if (turn.quiet >= T.pause && need < 900 && !(this.reply && sameMeaning(this.reply.basis, text))) {
      if (this.reply && !this.reply.started) this.#dropReply();
      if (!this.reply && (turn.drafts = (turn.drafts || 0) + 1) <= 8) this.#prepare(text);
    }
    const complete = [...turn.segs.values()].every((s) => s.final);
    if (turn.quiet >= need && (complete || turn.quiet >= need + T.finalWait)) this.#turnOver(turn, text, t);
  }

  /** Someone speaks while the agent speaks. Returns true once it counts as a real turn. */
  #judgeOverlap(turn, v, t) {
    const b = this.barge;
    if (!b) {
      if (!v.voiced || v.speechMs < (this.shield ? T.bargeShielded : T.barge)) {
        if (!turn.open && turn.quiet > 1000) this.turn = null; // a click during speech
        else if (turn.open && turn.quiet >= this.stt.finalizeMs) { this.stt.end(turn.open); turn.open = null; this.vad.endStretch(); }
        return false;
      }
      this.barge = { at: t, from: turn.resumedAt - this.vad.startMs };
      this.playout.pause();
      this.log('paused_for_voice', { afterMs: Math.round(t - this.barge.from) });
      return false;
    }
    const text = this.#text(turn);
    const long = turn.lastSound - b.from >= T.shortSound;
    const real = text && !isBackchannel(text) && (wordsOf(text).length >= 2 || turn.quiet >= T.pause);
    if (long || real) { this.#interrupted(t); return true; }
    if (turn.quiet >= this.stt.finalizeMs && turn.open) { this.stt.end(turn.open); turn.open = null; this.vad.endStretch(); }
    if (isBackchannel(text) && turn.quiet >= 200) {
      // "...do you have two minutes?" "haan" - spoken over the last word, but it is the answer.
      if (this.#nearlyDone()) { this.#interrupted(t); return true; }
      this.#carryOn('backchannel', text);
    }
    else if (!text && turn.quiet >= T.noiseWait) this.#carryOn('noise');
    return false;
  }

  #nearlyDone() {
    const f = this.fixed || this.reply;
    const text = f?.text ?? '';
    const total = this.fixed ? f.ms : f?.voiceMs;
    const complete = this.fixed ? f.done : f?.voiceDone;
    return !!complete && total - this.playout.heardMs() < 900 && /\?\s*$/.test(this.fixed ? text : f.phrases.join(' '));
  }

  /** It was only "haan" or a noise: go on where the voice stopped. */
  #carryOn(why, text) {
    this.log('carried_on', { why });
    this.metrics.backchannels = (this.metrics.backchannels || 0) + 1;
    if (text) this.emit('user', { text, backchannel: true });
    this.barge = null;
    this.turn = null;
    this.vad.endStretch();
    this.playout.resume();
  }

  #interrupted(t) {
    this.metrics.interruptions.push(Math.round(this.barge.at - this.barge.from));
    this.barge = null;
    const { heardMs } = this.playout.cancel();
    if (this.fixed) {
      const f = this.fixed;
      this.fixed = null;
      this.tts.cancel(f.id);
      const heard = heardPart(f.text, f.done ? heardMs / Math.max(1, f.ms) : Math.min(1, heardMs / (f.text.length * 65)));
      this.#wrote(heard, true);
      f.resolve({ interrupted: true });
    } else if (this.reply?.started) this.#endReply(this.reply, { heardMs, interrupted: true });
    this.log('interrupted', { at: Math.round(t) });
  }

  // ---------------------------------------------------------------- answering

  #turnOver(turn, text, t) {
    this.turn = null;
    this.vad.endStretch();
    this.emit('user', { text });
    const order = this.onUserTurn(text); // the call may take over ("don't call me again")
    if (order) { this.#dropReply(); this.history.push({ role: 'user', content: text }); this.metrics.drop(); return; }
    const m = this.metrics.begin(turn.lastSound, text);
    m.stages.confirmed = Math.round(t - turn.lastSound);
    this.sinceFiller++;
    const r = this.reply;
    const entry = { role: 'user', content: text };
    this.history.push(entry);
    if (r && !r.started && sameMeaning(r.basis, text)) {
      this.metrics.set('headStart', true);
      Object.assign(m.stages, Object.fromEntries(Object.entries(r.stages).map(([k, at]) => [k, Math.round(at - turn.lastSound)])));
      Object.assign(r, { segs: turn.segs, userEntry: entry, turn });
      this.#release(r);
    } else {
      this.#dropReply();
      this.#answer(text, turn.segs, entry, turn);
    }
    this.#armFiller();
  }

  /** The person continues the sentence we were about to answer: put it back together. */
  #takeBack(turn) {
    const r = this.reply;
    if (r.released && r.userEntry) {
      this.history = this.history.filter((h) => h !== r.userEntry);
      turn.segs = new Map([...r.segs, ...turn.segs]);
      turn.startedAt = r.turn?.startedAt ?? turn.startedAt;
      this.metrics.drop();
      this.emit('user_continues');
    }
    this.#dropReply();
  }

  #messages(extraUser) {
    const m = [...this.history];
    if (extraUser) m.push({ role: 'user', content: extraUser });
    if (m[0]?.role !== 'user') m.unshift({ role: 'user', content: '(The call was answered.)' });
    // Two entries of the same side in a row are joined.
    const out = [];
    for (const x of m) {
      const last = out[out.length - 1];
      if (last && last.role === x.role) last.content += ` ${x.content}`; else out.push({ role: x.role, content: x.content });
    }
    return out;
  }

  #prepare(text) {
    const id = this.#id('r');
    const r = { id, basis: text, held: [], heldMs: 0, released: false, started: false, stages: {}, text: '', phrases: [], voiceMs: 0, voiceDone: false, llmDone: false, controls: [] };
    this.reply = r;
    this.tts.begin(id);
    const split = new PhraseSplitter();
    const speak = (phrases) => {
      for (let p of phrases) {
        const problem = speechProblem(p);
        if (problem) { this.log('sentence_replaced', { problem }); p = problem === 'human' ? this.lines.iAmAi : this.lines.noSecrets; }
        if (!r.phrases.length) this.#stage(r, 'firstPhrase');
        r.phrases.push(p);
        this.tts.text(id, p);
      }
    };
    const system = this.notes.length ? `${this.system}\n\n# Right now\n${this.notes.join('\n')}` : this.system;
    this.llm.stream({ system, messages: this.#messages(text), onText: (x) => {
      // A dropped answer is not aborted, only ignored: aborting would close the warm connection.
      if (this.reply !== r || this.closed) return;
      if (!r.text) this.#stage(r, 'firstWord');
      r.text += x;
      speak(split.push(x));
    } }).then((res) => {
      if (this.reply !== r || this.closed) return;
      speak(split.finish());
      r.controls = split.controls;
      if (res.refused && !r.phrases.length) speak([this.lines.cannot]);
      if (!r.phrases.length && !r.controls.length) speak([this.lines.repeat]);
      r.llmDone = true;
      if (r.phrases.length) this.tts.end(id);
      else { this.tts.cancel(id); r.voiceDone = true; if (r.released) this.#endReply(r, { heardMs: 0 }); }
    }, (e) => { if (this.reply === r) this.#fail(e); });
    return r;
  }

  #answer(text, segs, userEntry, turn) {
    // The user's words are already in the history, so they are not added again.
    const h = this.history;
    this.history = h.filter((x) => x !== userEntry);
    const r = this.#prepare(text);
    this.history = h;
    Object.assign(r, { segs, userEntry, turn });
    this.#release(r);
    return r;
  }

  #stage(r, name) {
    const t = this.now();
    r.stages[name] = t;
    if (r.released) this.metrics.mark(name, t);
  }

  /** The turn is over: play what is ready, and what still comes directly. */
  #release(r) {
    r.released = true;
    if (r.voiceDone && !r.phrases.length) { this.#endReply(r, { heardMs: 0 }); return; }
    if (this.playout.busy) return; // a "hmm" is playing; #playFinished continues
    this.#play(r);
  }

  #play(r) {
    r.playing = true;
    this.playout.begin(r.id);
    for (const b of r.held) this.playout.push(r.id, b);
    r.held = [];
    if (r.voiceDone) this.playout.end(r.id);
  }

  #voiceAudio(id, b) {
    if (this.fixed?.id === id) { this.fixed.ms += msOf(b.length); this.playout.push(id, b); return; }
    const r = this.reply;
    if (r?.id !== id) return;
    if (!r.voiceMs) this.#stage(r, 'firstSound');
    r.voiceMs += msOf(b.length);
    if (r.playing) this.playout.push(id, b); else r.held.push(b);
  }

  #voiceDone(id) {
    if (this.fixed?.id === id) { this.fixed.done = true; this.playout.end(id); return; }
    const r = this.reply;
    if (r?.id !== id) return;
    r.voiceDone = true;
    if (r.playing) this.playout.end(id);
  }

  #playStarted(id) {
    const r = this.reply;
    if (r?.id === id) {
      r.started = true;
      clearTimeout(this.fillerTimer);
      const m = this.metrics.finish(this.now());
      if (m) this.emit('turn', m);
    }
  }

  #playFinished(id) {
    if (this.fixed?.id === id) {
      const f = this.fixed;
      this.fixed = null;
      this.#wrote(f.text, false);
      f.resolve({ interrupted: false });
      return;
    }
    const r = this.reply;
    if (r?.id === id) { this.#endReply(r, { heardMs: Infinity }); return; }
    if (r?.released && !r.playing) this.#play(r); // the "hmm" is over
  }

  #dropReply() {
    const r = this.reply;
    clearTimeout(this.fillerTimer);
    if (!r) return;
    this.reply = null;
    this.tts.cancel(r.id);
    if (this.playout.reply?.id === r.id) this.playout.cancel();
  }

  /** The reply is over, fully or cut off. Only what was heard stays in the memory. */
  #endReply(r, { heardMs, interrupted = false }) {
    this.reply = null;
    clearTimeout(this.fillerTimer);
    const full = r.phrases.join(' ');
    let heard = full;
    if (interrupted) {
      this.tts.cancel(r.id);
      const ratio = r.voiceDone ? heardMs / Math.max(1, r.voiceMs) : heardMs / Math.max(1, full.length * 65);
      heard = heardPart(full, Math.min(1, ratio));
    }
    this.#wrote(heard, interrupted);
    if (!interrupted && r.controls.includes('DO_NOT_CALL')) this.emit('end_call', { doNotCall: true });
    else if (!interrupted && r.controls.includes('END_CALL')) this.emit('end_call', { doNotCall: false });
  }

  #wrote(text, interrupted) {
    if (text) this.history.push({ role: 'assistant', content: interrupted ? `${text} — (interrupted here)` : text });
    this.emit('agent', { text, interrupted });
  }

  #armFiller() {
    clearTimeout(this.fillerTimer);
    if (!this.fillersOn || this.sinceFiller < 3) return;
    const ready = this.lines.fillers.map((f) => this.cache.get(f)).filter(Boolean);
    if (!ready.length) return;
    this.fillerTimer = setTimeout(() => {
      const r = this.reply;
      if (!r || r.playing || r.voiceMs || this.playout.busy || this.turn?.open) return;
      this.sinceFiller = 0;
      const t = this.now();
      if (this.metrics.current) { this.metrics.set('filler', true); this.metrics.set('firstSoundMs', Math.round(t - this.metrics.current.userEnd)); }
      const id = this.#id('h');
      this.playout.begin(id);
      this.playout.push(id, ready[this.n % ready.length]);
      this.playout.end(id);
    }, T.filler);
  }

  // ---------------------------------------------------------------- the call speaks

  /** Fixed sentences: opening line, "are you there?", goodbye. */
  say(text) {
    if (this.closed) return Promise.resolve({ interrupted: true });
    this.#dropReply();
    if (this.fixed) { const f = this.fixed; this.fixed = null; this.tts.cancel(f.id); f.resolve({ interrupted: true }); }
    if (this.playout.busy) this.playout.cancel();
    this.barge = null;
    const id = this.#id('s');
    return new Promise((resolve) => {
      this.fixed = { id, text, resolve, ms: 0, done: false };
      this.playout.begin(id);
      const ready = this.cache.get(text);
      if (ready) { this.fixed.ms = msOf(ready.length); this.fixed.done = true; this.playout.push(id, ready); this.playout.end(id); } else { this.tts.begin(id); this.tts.text(id, text); this.tts.end(id); }
    });
  }

  note(text) { this.notes.push(text); }

  /** Is a reply being prepared or spoken? */
  get busy() { return !!(this.reply || this.fixed || this.playout.busy); }
  get userSpeaking() { return !!this.turn; }

  close() {
    this.closed = true;
    clearTimeout(this.fillerTimer);
    this.fixed?.resolve({ interrupted: true });
    this.fixed = null;
    this.stt.close();
    this.tts.close();
    this.llm.close();
  }
}
