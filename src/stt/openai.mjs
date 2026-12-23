// OpenAI gpt-live-transcribe over a Realtime transcription session.
// https://developers.openai.com/api/docs/guides/realtime-transcription, read 24 Dec 2026
import { Stt } from './base.mjs';
import { send } from '../socket.mjs';

export class OpenAiStt extends Stt {
  constructor({ apiKey, languages = ['hi', 'en'], model = 'gpt-live-transcribe', prompt = '', keywords = [], base = 'wss://api.openai.com', log }) {
    super({ name: 'OpenAI', log });
    Object.assign(this, { apiKey, languages, model, prompt, keywords, base });
    this.started = []; // uids that have no item yet
    this.items = new Map(); // item_id -> uid
    this.text = new Map(); // uid -> joined deltas
  }

  async open() {
    await this.connect(`${this.base}/v1/realtime?intent=transcription`, { Authorization: `Bearer ${this.apiKey}` });
    const transcription = { model: this.model, languages: this.languages, delay: 'low' };
    if (this.prompt) transcription.prompt = this.prompt;
    if (this.keywords.length) transcription.keywords = this.keywords.slice(0, 50);
    const ready = new Promise((resolve, reject) => {
      const t = setTimeout(resolve, 3000);
      this.once('ready', () => { clearTimeout(t); resolve(); });
      this.once('error', (e) => { clearTimeout(t); reject(e); });
    });
    send(this.ws, { type: 'session.update', session: { type: 'transcription', audio: { input: { format: { type: 'audio/pcmu' }, transcription, turn_detection: null } } } });
    await ready;
  }

  start(uid, preroll) {
    this.current = uid;
    this.started.push(uid);
    if (preroll.length) this.push(preroll);
  }

  push(frame) { if (this.current) send(this.ws, { type: 'input_audio_buffer.append', audio: frame.toString('base64') }); }

  end(uid) {
    if (this.current !== uid) return;
    this.current = null;
    send(this.ws, { type: 'input_audio_buffer.commit' });
    this.expectFinal(uid);
  }

  #uid(item) {
    if (!this.items.has(item)) this.items.set(item, this.started.shift());
    return this.items.get(item);
  }

  onMessage(m) {
    switch (m.type) {
      case 'session.updated': this.emit('ready'); break;
      case 'conversation.item.input_audio_transcription.delta': {
        const uid = this.#uid(m.item_id);
        this.text.set(uid, (this.text.get(uid) || '') + m.delta);
        this.partial(uid, this.text.get(uid));
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': { const uid = this.#uid(m.item_id); this.text.delete(uid); this.final(uid, m.transcript); break; }
      case 'conversation.item.input_audio_transcription.failed': { const uid = this.#uid(m.item_id); this.final(uid, this.text.get(uid) || ''); break; }
      case 'input_audio_buffer.committed': this.#uid(m.item_id); break;
      case 'error': {
        const code = m.error?.code || '';
        const status = /api_key|auth/.test(code) ? 401 : /quota|billing/.test(code) ? 402 : null;
        this.fail(m.error?.message || 'error', { status, fatal: !/commit_empty|buffer/.test(code) });
        break;
      }
      default:
    }
  }
}
