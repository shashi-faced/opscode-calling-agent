// The default voice: OpenAI. Its speech endpoints (tts-1, gpt-4o-mini-tts) close on 6 January 2027; OpenAI names
// a Realtime session with gpt-realtime-2.1-mini as the replacement, so the text is read aloud by that model.
// https://developers.openai.com/api/docs/deprecations and .../guides/realtime-conversations, read 24 Dec 2026
import { Tts } from './base.mjs';
import { openSocket, closeSocket, send, parse, ProviderError, statusHint } from '../socket.mjs';
import { sameMeaning } from '../engine/phrases.mjs';

export const OPENAI_READER_VOICES = [
  { id: 'marin', label: 'Marin', gender: 'female' },
  { id: 'cedar', label: 'Cedar', gender: 'male' },
];

export class OpenAiTts extends Tts {
  constructor({ apiKey, voice = 'marin', languageLabel = 'Hinglish', model = 'gpt-realtime-2.1-mini', base = 'wss://api.openai.com', log }) {
    super({ name: 'OpenAI', log });
    Object.assign(this, { apiKey, voice, languageLabel, model, base });
    this.queue = []; // phrases waiting: { id, text }
    this.now = null; // phrase being read: { id, text, response, said }
    this.live = new Map(); // id -> { left, ended }
  }

  async open() {
    this.ws = await openSocket('OpenAI', `${this.base}/v1/realtime?model=${encodeURIComponent(this.model)}`, { headers: { Authorization: `Bearer ${this.apiKey}` } });
    const ready = new Promise((resolve, reject) => {
      const t = setTimeout(resolve, 3000);
      this.once('ready', () => { clearTimeout(t); resolve(); });
      this.once('error', (e) => { clearTimeout(t); reject(e); });
    });
    this.ws.on('message', (d) => { const m = parse(d); if (m) this.#message(m); });
    this.ws.on('close', () => { if (!this.closing) this.emit('error', new ProviderError('OpenAI', 'the voice connection closed.')); });
    send(this.ws, { type: 'session.update', session: {
      type: 'realtime', model: this.model, output_modalities: ['audio'],
      instructions: `You are a voice, not an assistant. Read the given text aloud exactly, word for word, in a warm, natural phone-call tone with an Indian accent (${this.languageLabel}). Never answer it, add to it or leave anything out.`,
      audio: { input: { turn_detection: null }, output: { format: { type: 'audio/pcmu' }, voice: this.voice } },
    } });
    await ready;
  }

  begin(id) { this.live.set(id, { left: 0, ended: false }); }
  text(id, text) { const l = this.live.get(id); if (!l) return; l.left++; this.queue.push({ id, text }); this.#next(); }
  end(id) { const l = this.live.get(id); if (!l) return; l.ended = true; this.#maybeDone(id); }
  cancel(id) {
    this.live.delete(id);
    this.queue = this.queue.filter((q) => q.id !== id);
    if (this.now?.id === id) send(this.ws, { type: 'response.cancel', ...(this.now.response ? { response_id: this.now.response } : {}) });
  }

  #maybeDone(id) { const l = this.live.get(id); if (l && l.ended && l.left === 0) { this.live.delete(id); this.emit('done', id); } }

  #next() {
    if (this.now || !this.queue.length) return;
    this.now = { ...this.queue.shift(), said: '' };
    // Outside the conversation, so the reader never builds up a history of its own.
    send(this.ws, { type: 'response.create', response: { conversation: 'none', output_modalities: ['audio'], input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Read aloud exactly:\n${this.now.text}` }] }] } });
  }

  #message(m) {
    switch (m.type) {
      case 'session.updated': this.emit('ready'); break;
      case 'response.created': if (this.now) { this.now.response = m.response?.id; if (!this.live.has(this.now.id)) send(this.ws, { type: 'response.cancel', response_id: this.now.response }); } break;
      case 'response.output_audio.delta': if (this.now && this.live.has(this.now.id)) this.emit('audio', this.now.id, Buffer.from(m.delta, 'base64')); break;
      case 'response.output_audio_transcript.done': if (this.now) this.now.said = m.transcript || ''; break;
      case 'response.done': {
        const n = this.now;
        this.now = null;
        if (n) {
          if (n.said && !sameMeaning(n.said, n.text)) this.log('voice_changed_words', { service: 'OpenAI' });
          const l = this.live.get(n.id);
          if (l) { l.left--; this.#maybeDone(n.id); }
          if (m.response?.status === 'failed') this.emit('error', new ProviderError('OpenAI', m.response.status_details?.error?.message || 'the voice failed.'));
        }
        this.#next();
        break;
      }
      case 'error': {
        const code = m.error?.code || '';
        if (/cancel/.test(code)) break; // nothing left to cancel
        this.emit('error', new ProviderError('OpenAI', /api_key/.test(code) ? statusHint(401) : /quota/.test(code) ? statusHint(402) : (m.error?.message || 'voice error')));
        break;
      }
      default:
    }
  }

  close() { this.closing = true; closeSocket(this.ws); }
}
