// One conversation, from "hello?" to hanging up. Works the same for a phone call and for the laptop microphone,
// and with every voice engine. It owns what must not depend on a model: the opening line, silence, the time
// limit, voicemail, "don't call me again", ending politely, and the transcript.
import { EventEmitter } from 'node:events';
import { VoiceDetector } from '../audio/vad.mjs';
import { FRAME_BYTES } from '../audio/mulaw.mjs';
import { Playout } from './playout.mjs';
import { TurnMetrics } from './metrics.mjs';
import { asksNotToCall, isGoodbye, isVoicemail, wordsOf } from './phrases.mjs';
import { mask } from '../guard/speech.mjs';

const SAYS_AI = /\b(a\.?\s?i\.?|artificial intelligence)\b|एआई|ए\.?\s?आई|(^|\s)AI(\s|$)/i;

export const DEFAULTS = {
  maxMs: 5 * 60_000,
  wrapUpMs: 25_000, // before the limit
  silenceMs: 7000, // then "are you there?", twice, then goodbye
  helloWaitMs: 1200, // the person says nothing after answering
  goodbyeWaitMs: 1200, // between the goodbye and hanging up
  detectVoicemail: true,
};

export class CallSession extends EventEmitter {
  /**
   * stream: phone or microphone (see src/telephony). makeVoice({ playout, metrics, vad, onUserTurn }) → engine.
   */
  constructor({ makeVoice, lines, options = {}, log = () => {}, now = () => performance.now() }) {
    super();
    this.o = { ...DEFAULTS, ...options };
    this.lines = lines;
    this.log = log;
    this.now = now;
    this.stream = null;
    this.metrics = new TurnMetrics();
    this.vad = new VoiceDetector();
    // Sound produced before the phone is answered goes nowhere.
    this.playout = new Playout({ sendAudio: (b) => this.stream?.sendAudio(b), clear: () => this.stream?.clear() }, { now });
    this.voice = makeVoice({ playout: this.playout, metrics: this.metrics, vad: this.vad, onUserTurn: () => this.takenOver });
    this.transcript = [];
    this.state = 'connecting';
    this.takenOver = false;
    this.disclosed = false;
    this.agentLines = 0;
    this.silences = 0;
    this.rest = Buffer.alloc(0);
    const v = this.voice;
    v.on('user', (e) => this.#user(e));
    v.on('agent', (e) => this.#agent(e));
    v.on('partial', ({ text }) => { if (this.#early() && isVoicemail(text)) this.#voicemail(); });
    v.on('user_continues', () => { for (let i = this.transcript.length - 1; i >= 0; i--) if (this.transcript[i].who === 'person') { this.transcript.splice(i, 1); this.emit('transcript_changed'); break; } });
    v.on('end_call', (e) => { if (e.doNotCall) this.#doNotCall(); this.#beginEnding(e.doNotCall ? 'do_not_call' : 'completed'); });
    v.on('turn', (m) => this.emit('turn', m));
    v.on('error', (e) => this.#broken(e));
  }

  /** Open the AI and voice connections. Throws a clear error; nothing has been dialled yet. */
  async connect() { await this.voice.connect(); if (this.state === 'connecting') this.state = 'ready'; }

  /** The phone was answered (or the microphone opened). Resolves when the conversation is over. */
  run(stream) {
    this.stream = stream;
    this.startedAt = this.now();
    this.lastActive = this.startedAt;
    this.state = 'greeting';
    this.heardHello = false;
    stream.on('audio', (b) => this.#sound(b));
    stream.on('closed', () => this.finish(this.ending ? this.ending.outcome : 'completed', this.ending ? 'agent' : 'person'));
    this.playout.start();
    this.timer = setInterval(() => this.#tick(), 50);
    return new Promise((resolve) => { this.resolve = resolve; });
  }

  get elapsed() { return this.startedAt ? this.now() - this.startedAt : 0; }
  #early() { return this.o.detectVoicemail && this.elapsed < 15_000; }

  #sound(buf) {
    if (this.state === 'ended') return;
    let b = this.rest.length ? Buffer.concat([this.rest, buf]) : buf;
    while (b.length >= FRAME_BYTES) {
      const f = b.subarray(0, FRAME_BYTES);
      b = b.subarray(FRAME_BYTES);
      const v = this.vad.push(f, { agentSpeaking: this.playout.speaking });
      this.last = v;
      if (v.voiced && v.speechMs >= 120) { this.heardHello = true; this.helloAt ??= this.now(); this.quietSince = null; } else if (this.heardHello) this.quietSince ??= this.now();
      this.voice.frame(f, v);
    }
    this.rest = Buffer.from(b);
  }

  // ---------------------------------------------------------------- time

  #tick() {
    const t = this.now();
    if (this.state === 'greeting') this.#maybeGreet(t);
    if (this.state !== 'talking') return;
    const v = this.voice;
    if (v.busy || v.userSpeaking) this.lastActive = t;

    if (this.ending) { this.#tickEnding(t); return; }
    const left = this.o.maxMs - this.elapsed;
    if (left <= 0) { this.#sayAndEnd(this.lines.goodbyeLimit, 'time_limit'); return; }
    if (left <= this.o.wrapUpMs && !this.wrapping) { this.wrapping = true; v.note('The time for this call is almost over. Finish in one or two sentences, say goodbye and end the call.'); }
    const quiet = t - this.lastActive;
    if (this.saidGoodbye && quiet > 2500) { this.#beginEnding('completed'); return; }
    if (quiet > this.o.silenceMs) {
      this.lastActive = t;
      const line = this.lines.stillThere[this.silences++];
      if (line) v.say(line); else this.#sayAndEnd(this.lines.goodbyeSilence, 'no_reply');
    }
  }

  #maybeGreet(t) {
    const waited = t - this.startedAt;
    if (!this.heardHello) { if (waited < this.o.helloWaitMs) return; } else {
      const quiet = this.quietSince ? t - this.quietSince : 0;
      const long = t - this.helloAt > 3000 && this.o.detectVoicemail; // nobody says "hello" for three seconds
      if (quiet < (long ? 900 : 300) && waited < 9000) return;
    }
    this.#greet();
  }

  async #greet() {
    this.state = 'talking';
    this.lastActive = this.now();
    this.greetedAt = this.now();
    this.emit('greeting');
    this.voice.listenOnly = false;
    this.voice.shield = true;
    const r = await this.voice.say(this.lines.opening, { must: [SAYS_AI] });
    this.voice.shield = false;
    if (this.state === 'ended') return;
    if (r.said === false) { this.log('disclosure_missing', {}); this.finish('error', 'agent', 'The voice did not say that it is an AI assistant, so the call was ended.'); return; }
    if (!this.disclosed) this.voice.note(`The person has not yet heard who is calling. Begin your next reply with: ${this.lines.iAmAi}`);
  }

  // ---------------------------------------------------------------- what was said

  #write(who, text, extra = {}) {
    const e = { at: Math.round(this.elapsed), who, text: mask(text), ...extra };
    this.transcript.push(e);
    this.emit('transcript', e);
  }

  #user({ text, backchannel = false }) {
    if (this.state === 'ended') return;
    this.lastActive = this.now();
    this.#write('person', text, backchannel ? { backchannel } : {});
    if (backchannel) return;
    this.silences = 0;
    this.saidGoodbye = false;
    if (this.#early() && isVoicemail(text)) { this.#voicemail(); return; }
    if (asksNotToCall(text)) {
      this.takenOver = true;
      this.#doNotCall();
      this.#sayAndEnd(this.lines.goodbyeDnc, 'do_not_call');
      return;
    }
    if (this.ending && !this.ending.final && !isGoodbye(text) && wordsOf(text).length >= 3) { this.log('ending_cancelled', {}); this.ending = null; }
    this.userGoodbye = isGoodbye(text);
  }

  #agent({ text, interrupted }) {
    if (this.state === 'ended' || !text) return;
    this.lastActive = this.now();
    this.#write('agent', text, interrupted ? { interrupted } : {});
    if (SAYS_AI.test(text)) this.disclosed = true;
    if (++this.agentLines >= 2 && !this.disclosed && !this.ending) { this.disclosed = true; this.voice.say(this.lines.iAmAi); return; }
    if (!interrupted && isGoodbye(text)) {
      this.saidGoodbye = true;
      if (this.userGoodbye) this.#beginEnding('completed');
    }
  }

  // ---------------------------------------------------------------- ending

  #doNotCall() { if (!this.dnc) { this.dnc = true; this.emit('do_not_call'); } }

  #voicemail() { this.finish('voicemail', 'agent'); }

  async #sayAndEnd(line, outcome) {
    if (this.ending?.final) return;
    this.ending = { outcome, since: this.now(), final: true, speaking: true };
    const r = Promise.race([this.voice.say(line), new Promise((ok) => { setTimeout(ok, 12_000).unref?.(); })]);
    await r;
    if (this.ending) { this.ending.speaking = false; this.ending.idle = null; }
  }

  #beginEnding(outcome) { if (!this.ending) this.ending = { outcome, since: this.now(), final: false, idle: null }; }

  /** End the call from outside (the "Hang up" button) or because of a limit. */
  hangUp() { this.finish('stopped', 'you'); }

  #tickEnding(t) {
    const e = this.ending;
    const busy = e.speaking || this.playout.busy || (!e.final && (this.voice.busy || this.voice.userSpeaking));
    if (busy && t - e.since < 15_000) { e.idle = null; return; }
    e.idle ??= t;
    if (t - e.idle >= this.o.goodbyeWaitMs) this.finish(e.outcome, 'agent');
  }

  /** A service failed in the middle of the call: apologise if the voice still can, then end. */
  async #broken(error) {
    if (this.state === 'ended' || this.failed) return;
    this.failed = error;
    this.log('service_failed', { message: mask(error.message) });
    if (this.state !== 'talking' && this.state !== 'greeting') { this.finish('error', 'agent', error.message); return; }
    this.state = 'failing';
    const clip = this.voice.cache?.get(this.lines.technical);
    if (clip) {
      if (this.playout.busy) this.playout.cancel();
      const done = new Promise((ok) => { this.playout.on('finished', ({ id }) => { if (id === 'sorry') ok(); }); setTimeout(ok, 9000).unref?.(); });
      this.playout.begin('sorry');
      this.playout.push('sorry', clip);
      this.playout.end('sorry');
      await done;
      if (this.state === 'ended') return;
      this.#write('agent', this.lines.technical);
    }
    this.finish('error', 'agent', error.message);
  }

  finish(outcome, by, error = null) {
    if (this.state === 'ended') return;
    this.state = 'ended';
    clearInterval(this.timer);
    this.playout.stop();
    this.voice.close();
    this.result = { outcome, endedBy: by, error, durationMs: Math.round(this.elapsed), doNotCall: !!this.dnc, transcript: this.transcript, latency: this.metrics.summary(), turns: this.metrics.turns };
    this.emit('ended', this.result);
    this.resolve?.(this.result);
  }
}
