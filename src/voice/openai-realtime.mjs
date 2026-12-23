// OpenAI Realtime (gpt-realtime-2.1), used when a key has no access to GPT-Live. The service decides when the
// person has finished; we play the answer, cut it off on interruption and tell the service how much was heard.
// https://developers.openai.com/api/docs/guides/realtime-conversations , .../realtime-vad, read 24 Dec 2026
import { EventEmitter } from 'node:events';
import { openSocket, closeSocket, send, parse, ProviderError, statusHint } from '../socket.mjs';
import { msOf } from '../audio/mulaw.mjs';
import { heardPart } from '../engine/phrases.mjs';
import { speechProblem } from '../guard/speech.mjs';

export const REALTIME_MODELS = ['gpt-realtime-2.1', 'gpt-realtime-2.1-mini'];

const END_TOOL = {
  type: 'function', name: 'end_call', description: 'Hang up the phone. Call this only after you have said goodbye.',
  parameters: { type: 'object', properties: { do_not_call: { type: 'boolean', description: 'true if the person asked never to be called again' } }, required: ['do_not_call'] },
};

export class OpenAiRealtime extends EventEmitter {
  constructor({ apiKey, model = 'gpt-realtime-2.1', voice = 'marin', eagerness = 'high', base = 'wss://api.openai.com', playout, metrics, vad, system, lines, log = () => {}, now = () => performance.now(), onUserTurn = () => null }) {
    super();
    Object.assign(this, { apiKey, model, voice, eagerness, base, playout, metrics, vad, system, lines, log, now, onUserTurn });
    this.closed = false;
    this._listenOnly = true;
    this.item = null; // the reply being played: { id, text, ms, done }
    this.fixed = null;
    playout.on('started', () => { const m = this.metrics.finish(this.now()); if (m) this.emit('turn', m); });
    playout.on('finished', () => this.#replyOver(false, Infinity));
  }

  get listenOnly() { return this._listenOnly; }
  set listenOnly(v) { this._listenOnly = v; if (this.ws) this.#turnDetection(); }

  #turnDetection() { send(this.ws, { type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: this.#detection() } } } }); }
  #detection() { return { type: 'semantic_vad', eagerness: this.eagerness, create_response: !this._listenOnly, interrupt_response: true }; }

  async connect() {
    this.ws = await openSocket('OpenAI', `${this.base}/v1/realtime?model=${encodeURIComponent(this.model)}`, { headers: { Authorization: `Bearer ${this.apiKey}` } });
    const ready = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new ProviderError('OpenAI', 'the voice session did not start.')), 10_000);
      this.once('ready', () => { clearTimeout(t); resolve(); });
      this.once('failed', (e) => { clearTimeout(t); reject(e); });
    });
    this.ws.on('message', (d) => { const m = parse(d); if (m) this.#message(m); });
    this.ws.on('close', (code) => { if (!this.closed) this.#fail(new ProviderError('OpenAI', `the voice connection closed (${code}).`)); });
    send(this.ws, { type: 'session.update', session: {
      type: 'realtime', model: this.model, instructions: this.system, output_modalities: ['audio'],
      audio: {
        input: { format: { type: 'audio/pcmu' }, turn_detection: this.#detection(), transcription: { model: 'gpt-live-transcribe', languages: ['hi', 'en'] } },
        output: { format: { type: 'audio/pcmu' }, voice: this.voice },
      },
      tools: [END_TOOL], tool_choice: 'auto',
    } });
    await ready;
  }

  #fail(e) { this.emit('failed', e); if (!this.closed && this.listenerCount('error')) this.emit('error', e); }

  frame(buf, v) {
    if (this.closed) return;
    if (v.voiced && v.active) { this.lastVoiced = this.now(); this.speaking = true; } else if (v.active && v.silenceMs > 700) { this.speaking = false; this.vad.endStretch(); }
    send(this.ws, { type: 'input_audio_buffer.append', audio: buf.toString('base64') });
  }

  #interrupt() {
    if (!this.playout.busy || !this.item) return;
    const { heardMs } = this.playout.cancel();
    this.metrics.interruptions.push(Math.round(this.now() - (this.speechAt || this.now())) + 200);
    send(this.ws, { type: 'conversation.item.truncate', item_id: this.item.id, content_index: 0, audio_end_ms: Math.round(heardMs) });
    this.#replyOver(true, heardMs);
  }

  #replyOver(interrupted, heardMs) {
    const it = this.item;
    this.item = null;
    if (!it) return;
    const text = interrupted ? heardPart(it.text, heardMs / Math.max(1, it.ms)) : it.text;
    this.emit('agent', { text: text.trim(), interrupted });
    const f = this.fixed;
    if (f) { this.fixed = null; f.resolve({ interrupted, said: true }); }
    const problem = speechProblem(it.text);
    if (problem && !f) { this.log('correction_requested', { problem }); this.say(problem === 'human' ? this.lines.iAmAi : this.lines.noSecrets); return; }
    if (this.ending && !interrupted) { const e = this.ending; this.ending = null; this.emit('end_call', e); }
  }

  say(text) {
    if (this.closed) return Promise.resolve({ interrupted: true });
    if (this.playout.busy) this.playout.cancel();
    if (this.active) send(this.ws, { type: 'response.cancel' });
    this.fixed?.resolve({ interrupted: true });
    return new Promise((resolve) => {
      this.fixed = { text, resolve };
      send(this.ws, { type: 'response.create', response: { instructions: `Say exactly the following, word for word, and nothing else: ${text}`, tool_choice: 'none' } });
    });
  }

  note(text) { send(this.ws, { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] } }); }

  get busy() { return this.playout.busy || !!this.active || !!this.fixed; }
  get userSpeaking() { return !!this.speaking; }

  #message(m) {
    switch (m.type) {
      case 'session.updated': this.emit('ready'); break;
      case 'input_audio_buffer.speech_started': this.speechAt = this.now(); this.#interrupt(); break;
      case 'input_audio_buffer.speech_stopped': if (!this._listenOnly) { const x = this.metrics.begin(this.lastVoiced || this.now()); x.stages.confirmed = Math.round(this.now() - x.userEnd); } break;
      case 'response.created': this.active = m.response?.id || true; break;
      case 'response.output_audio.delta': {
        if (this.item?.id !== m.item_id) { this.item = { id: m.item_id, text: '', ms: 0 }; this.playout.begin(m.item_id); }
        const b = Buffer.from(m.delta, 'base64');
        this.item.ms += msOf(b.length);
        this.playout.push(m.item_id, b);
        break;
      }
      case 'response.output_audio_transcript.delta': if (this.item) this.item.text += m.delta; else this.early = (this.early || '') + m.delta; break;
      case 'response.output_audio_transcript.done': if (this.item?.id === m.item_id) this.item.text = m.transcript; break;
      case 'response.output_audio.done': this.playout.end(m.item_id); break;
      case 'response.function_call_arguments.done': {
        let dnc = false;
        try { dnc = JSON.parse(m.arguments).do_not_call === true; } catch { /* default */ }
        if (this.playout.busy) this.ending = { doNotCall: dnc }; else this.emit('end_call', { doNotCall: dnc });
        break;
      }
      case 'response.done': {
        this.active = null;
        if (m.response?.status === 'failed') this.#fail(new ProviderError('OpenAI', m.response.status_details?.error?.message || 'the reply failed.'));
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const text = (m.transcript || '').trim();
        if (text) { this.emit('user', { text, open: this._listenOnly }); this.onUserTurn(text); }
        break;
      }
      case 'error': {
        const code = `${m.error?.code || ''} ${m.error?.type || ''}`;
        const status = /api_key|auth/.test(code) ? 401 : /quota|billing/.test(code) ? 402 : /model_not_found/.test(code) ? 404 : null;
        if (status) this.#fail(new ProviderError('OpenAI', statusHint(status), { status }));
        else this.log('voice_warning', { message: String(m.error?.message || '').slice(0, 200) });
        break;
      }
      default:
    }
  }

  close() { if (this.closed) return; this.closed = true; this.fixed?.resolve({ interrupted: true }); this.fixed = null; closeSocket(this.ws); }
}
