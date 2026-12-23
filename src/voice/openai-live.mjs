// GPT-Live: one model that listens and speaks at the same time. It decides by itself when to talk, when to
// stop and when "haan" means "go on". We carry the sound, keep the safeguards and hang up.
// https://developers.openai.com/api/docs/guides/live , .../live-conversations , .../live-delegation, read 24 Dec 2026
import { EventEmitter } from 'node:events';
import { openSocket, closeSocket, send, parse, ProviderError, statusHint } from '../socket.mjs';
import { msOf, silence } from '../audio/mulaw.mjs';
import { isGoodbye } from '../engine/phrases.mjs';
import { speechProblem } from '../guard/speech.mjs';

export const LIVE_VOICES = [
  { id: 'nira', label: 'Nira, Hindi', gender: 'female', language: 'hindi' },
  { id: 'aabha', label: 'Aabha, Indian English', gender: 'female', language: 'english' },
  { id: 'marin', label: 'Marin', gender: 'female' },
  { id: 'meridian', label: 'Meridian', gender: 'male' },
  { id: 'stone', label: 'Stone', gender: 'male' },
  { id: 'vesper', label: 'Vesper', gender: 'male' },
];

const CUSHION_MS = 60; // against uneven arrival
const OVER_MS = 320; // longer than "haan"
const GAP_MS = 350; // this long without sound = the model has finished speaking

export class OpenAiLive extends EventEmitter {
  constructor({ apiKey, model = 'gpt-live-1.2', voice = 'nira', eagerness = 'high', base = 'wss://api.openai.com', playout, metrics, vad, system, lines, log = () => {}, now = () => performance.now() }) {
    super();
    Object.assign(this, { apiKey, model, voice, eagerness, base, playout, metrics, vad, system, lines, log, now });
    this.listenOnly = true;
    this.closed = false;
    this.n = 0;
    this.lastDelta = 0;
    this.held = [];
    this.heldMs = 0;
    this.userText = '';
    this.agentText = '';
    this.agentWords = []; // pieces with their place in time, to know what was heard before an interruption
    this.agentRecent = '';
    this.saying = null; // a fixed sentence we asked for: { text, resolve, said, tries }
    // The model reacts to an interruption by itself, so as little sound as possible may wait at the phone company.
    playout.leadMs = 160;
    playout.on('finished', (e) => this.#finished(e));
    playout.on('started', () => this.#started());
  }

  async connect() {
    this.ws = await openSocket('OpenAI', `${this.base}/v1/live/sessions`, { headers: { Authorization: `Bearer ${this.apiKey}` } });
    const ready = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new ProviderError('OpenAI', 'the voice session did not start.')), 10_000);
      this.once('ready', () => { clearTimeout(t); resolve(); });
      this.once('failed', (e) => { clearTimeout(t); reject(e); });
    });
    this.ws.on('message', (d) => { const m = parse(d); if (m) this.#message(m); });
    this.ws.on('close', (code) => { if (!this.closed) this.#fail(new ProviderError('OpenAI', `the voice connection closed (${code}).`)); });
    send(this.ws, { type: 'session.start', session: {
      model: this.model, instructions: this.system, store: false,
      input: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'The phone is still ringing. Stay silent until you are told what to say first.' }] }],
      audio: { format: { type: 'audio/pcmu', rate: 8000 }, output: { voice: this.voice } },
      speech_eagerness: this.eagerness, delegation: { type: 'client' },
    } });
    await ready;
    // The model expects sound all the time, also while the phone is ringing.
    this.idle = setInterval(() => { if (this.now() - (this.lastFrame || 0) > 200) this.#append(silence(100)); }, 100);
    this.gap = setInterval(() => this.#checkGap(), 50);
  }

  #append(b) { send(this.ws, { type: 'session.input_audio.append', audio: b.toString('base64') }); }
  #fail(e) { this.emit('failed', e); if (!this.closed && this.listenerCount('error')) this.emit('error', e); }

  frame(buf, v) {
    if (this.closed) return;
    this.lastFrame = this.now();
    this.#append(buf);
    if (v.voiced && v.active) this.lastVoiced = this.now();
    if (v.started) this.overSince = this.now() - this.vad.startMs;
    if (v.active && v.silenceMs >= 500) this.vad.endStretch(); // the next sound counts from zero
    // The model decides whether it was interrupted, but its decision needs time to travel here. So the phone goes
    // quiet at once; if the model keeps talking ("haan" was not an interruption), the rest is played after all.
    if (v.voiced && v.speechMs >= OVER_MS && this.playout.busy && !this.playout.paused && !this.saying) {
      this.playout.pause();
      this.pausedAt = this.now();
    }
    this.over = v.voiced && v.speechMs >= 240 && this.playout.busy ? this.now() : this.over;
  }

  #sound(b) {
    this.lastDelta = this.now();
    if (this.playout.busy) { this.playout.push(this.id, b); return; }
    this.held.push(b);
    this.heldMs += msOf(b.length);
    if (this.heldMs >= CUSHION_MS) this.#startPlaying();
  }

  #startPlaying() {
    this.id = `l${++this.n}`;
    const v = this.lastVoiced;
    // A reply time only makes sense when the person had stopped (not when the model says "hmm" over them).
    if (v && !this.measured && this.now() - v > 60) { this.metrics.begin(v, this.userText); this.measured = true; }
    this.#flushUser();
    this.playout.begin(this.id);
    for (const b of this.held) this.playout.push(this.id, b);
    this.held = [];
    this.heldMs = 0;
  }

  #started() { if (this.metrics.current) { const m = this.metrics.finish(this.now()); if (m) this.emit('turn', m); } }

  #checkGap() {
    const quiet = this.now() - this.lastDelta;
    if (this.playout.paused) {
      if (quiet > 250) { const { heardMs } = this.playout.cancel(); this.metrics.interruptions.push(Math.round(this.pausedAt - this.overSince)); this.#agentDone(true, heardMs); } else if (this.now() - this.pausedAt > 600) this.playout.resume();
      return;
    }
    if (!this.playout.busy && this.held.length && quiet > 120) this.#startPlaying();
    if (this.playout.busy && quiet > GAP_MS && this.playout.queuedBytes < 160) this.playout.end(this.id);
    if (!this.playout.busy && this.userText && this.now() - (this.lastVoiced || 0) > 1500) this.#flushUser();
  }

  #finished({ id, heardMs }) {
    if (id !== this.id) return;
    // Someone was speaking over it when it stopped: the model broke off.
    const cut = !!this.over && this.now() - this.over < 900;
    if (cut) this.metrics.interruptions.push(Math.round(this.now() - this.overSince));
    else this.lastVoiced = null;
    this.measured = false;
    this.#agentDone(cut, heardMs);
  }

  #flushUser() {
    const text = this.userText.trim();
    this.userText = '';
    if (text) this.emit('user', { text });
  }

  #agentDone(interrupted, heardMs = Infinity) {
    this.measured = false;
    this.over = null;
    const from = this.agentWords[0]?.at ?? 0;
    const heard = interrupted ? this.agentWords.filter((w) => w.at - from < heardMs).map((w) => w.text).join('') : this.agentText;
    const text = heard.trim();
    this.agentText = '';
    this.agentWords = [];
    if (text) {
      this.agentRecent = `${this.agentRecent} ${text}`.slice(-600);
      this.agentAt = this.now();
      this.emit('agent', { text, interrupted });
      const problem = speechProblem(text);
      if (problem) {
        this.log('correction_requested', { problem });
        this.instruct(`Immediately correct yourself. Say exactly: ${problem === 'human' ? this.lines.iAmAi : this.lines.noSecrets}`);
      }
    }
    const s = this.saying;
    if (!s) return;
    if (this.#saidIt(s, text)) { this.saying = null; s.resolve({ interrupted, said: true }); } else if (s.tries < 2) this.#ask(s);
    else { this.saying = null; s.resolve({ interrupted, said: false }); }
  }

  /** The opening line must contain that it is an AI and for whom it calls. */
  #saidIt(s, text) {
    if (!s.must) return true;
    s.said = `${s.said} ${text}`;
    return s.must.every((re) => re.test(s.said));
  }

  #ask(s) {
    s.tries++;
    this.instruct(`Immediately say the following exactly and in full before responding to the person: ${s.text}`);
    clearTimeout(s.timer);
    s.timer = setTimeout(() => { if (this.saying !== s) return; if (this.playout.busy) return; if (s.tries < 2) this.#ask(s); else { this.saying = null; s.resolve({ interrupted: false, said: false }); } }, 6000);
  }

  /** Fixed sentences. must: patterns that have to appear in what was really said. */
  say(text, { must = null } = {}) {
    if (this.closed) return Promise.resolve({ interrupted: true });
    if (this.saying) { const s = this.saying; clearTimeout(s.timer); s.resolve({ interrupted: true }); }
    return new Promise((resolve) => {
      this.saying = { text, must, said: '', tries: 0, resolve: (r) => { clearTimeout(this.saying?.timer); resolve(r); } };
      this.#ask(this.saying);
    });
  }

  instruct(text) { send(this.ws, { type: 'session.instructions.append', event_id: `i${++this.n}`, delegation_id: null, content: text }); }
  note(text) { this.instruct(text); }

  get busy() { return this.playout.busy || !!this.saying || this.held.length > 0; }
  get userSpeaking() { return !!this.lastVoiced && this.now() - this.lastVoiced < 700; }

  #message(m) {
    switch (m.type) {
      case 'session.started': this.emit('ready'); break;
      case 'session.output_audio.delta': if (!this.closed) this.#sound(Buffer.from(m.delta, 'base64')); break;
      case 'session.output_transcript.delta': this.agentText += m.delta; this.agentWords.push({ text: m.delta, at: Number(m.start_ms) || 0 }); break;
      case 'session.input_transcript.delta': this.userText += m.delta; this.emit('partial', { text: this.userText }); break;
      case 'session.delegation.created': {
        // Delegation is used for one thing only: "please hang up".
        const id = m.delegation?.id;
        const recent = `${this.agentRecent} ${this.agentText}`.slice(-300);
        if (isGoodbye(recent)) this.emit('end_call', { doNotCall: false });
        else send(this.ws, { type: 'session.thinking.append', event_id: `t${++this.n}`, delegation_id: id, content: 'Nothing was looked up. Answer from what you already know, or say that you do not know.' });
        break;
      }
      case 'session.closed': this.usage = m.usage; this.emit('session_closed'); break;
      case 'error': {
        const code = `${m.error?.code || ''} ${m.error?.type || ''}`;
        const status = /api_key|auth/.test(code) ? 401 : /quota|billing/.test(code) ? 402 : /model_not_found|not_found/.test(code) ? 404 : null;
        const e = new ProviderError('OpenAI', status ? statusHint(status) : (m.error?.message || 'voice error'), { status });
        if (status || !this.idle) this.#fail(e); else this.log('voice_warning', { message: String(m.error?.message || '').slice(0, 200) });
        break;
      }
      default:
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.idle);
    clearInterval(this.gap);
    this.saying?.resolve({ interrupted: true });
    this.saying = null;
    send(this.ws, { type: 'session.close' });
    // Wait a moment for the final usage message, then let go.
    const t = setTimeout(() => closeSocket(this.ws), 3000);
    t.unref?.();
    this.once('session_closed', () => { clearTimeout(t); closeSocket(this.ws); });
  }
}
