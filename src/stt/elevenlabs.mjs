// ElevenLabs Scribe v3 Live. Phone audio as it is; we commit at the end of each utterance.
// https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime, read 24 Dec 2026
import { Stt } from './base.mjs';
import { send } from '../socket.mjs';

const FATAL = new Set(['auth_error', 'quota_exceeded', 'unaccepted_terms', 'session_time_limit_exceeded', 'error', 'transcriber_error', 'input_error', 'resource_exhausted', 'rate_limited', 'queue_overflow']);
const STATUS = { auth_error: 401, quota_exceeded: 402, rate_limited: 429, resource_exhausted: 429 };

export class ElevenLabsStt extends Stt {
  constructor({ apiKey, language = 'hi', model = 'scribe_v3_live', base = 'wss://api.elevenlabs.io', log }) {
    super({ name: 'ElevenLabs', log });
    Object.assign(this, { apiKey, language, model, base });
    this.waiting = []; // uids committed, final not here yet
  }

  /** Commits close together make this model worse, so wait a little longer before asking. */
  get finalizeMs() { return 280; }

  async open() {
    const q = new URLSearchParams({ model_id: this.model, audio_format: 'ulaw_8000', commit_strategy: 'manual' });
    if (this.language) q.set('language_code', this.language);
    await this.connect(`${this.base}/v1/speech-to-text/realtime?${q}`, { 'xi-api-key': this.apiKey });
  }

  #chunk(audio, commit = false) { send(this.ws, { message_type: 'input_audio_chunk', audio_base_64: audio.toString('base64'), commit, sample_rate: 8000 }); }

  start(uid) { this.current = uid; }
  // Sound flows all the time: the service needs two seconds of it before it starts working.
  push(frame) { this.#chunk(frame); }

  end(uid) {
    if (this.current !== uid) return;
    this.current = null;
    this.waiting.push(uid);
    this.#chunk(Buffer.alloc(0), true);
    this.expectFinal(uid);
  }

  onMessage(m) {
    switch (m.message_type) {
      case 'partial_transcript': this.partial(this.waiting[0] || this.current, m.text); break;
      case 'committed_transcript': this.final(this.waiting.shift(), m.text); break;
      case 'commit_throttled':
      case 'insufficient_audio_activity': { const uid = this.waiting.shift(); this.final(uid, this.lastText.get(uid) || ''); break; }
      default: if (FATAL.has(m.message_type)) this.fail(m.error || m.message_type, { status: STATUS[m.message_type] });
    }
  }
}
