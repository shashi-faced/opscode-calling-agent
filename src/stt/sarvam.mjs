// Sarvam Saaras v4, realtime. Takes phone audio as it is; made for Indian languages and mixed speech.
// https://docs.sarvam.ai/api  (speech-to-text-realtime/ws), read 24 Dec 2026
import { Stt } from './base.mjs';
import { send } from '../socket.mjs';
import { silence } from '../audio/mulaw.mjs';

export class SarvamStt extends Stt {
  constructor({ apiKey, language = 'hi-IN', model = 'saaras:v4', keyterms = [], base = 'wss://api.sarvam.ai', log }) {
    super({ name: 'Sarvam', log });
    Object.assign(this, { apiKey, language, model, keyterms, base });
    this.started = []; // uid per utterance, in the order the service counts them
  }

  async open() {
    const q = new URLSearchParams({ model: this.model, language_code: this.language, stream_type: 'fast', mode: 'transcribe', endpointing: 'manual', encoding: 'mulaw', sample_rate: '8000' });
    if (this.keyterms.length) q.set('keyterms', this.keyterms.slice(0, 50).join(','));
    await this.connect(`${this.base}/speech-to-text-realtime/ws?${q}`, { 'Api-Subscription-Key': this.apiKey });
    // The service hangs up after 60 s without sound, and a long reply can last longer than that.
    this.keepAlive = setInterval(() => { if (!this.current) { send(this.ws, { event: 'audio_input', audio: silence(20).toString('base64') }); send(this.ws, { event: 'ping' }); } }, 15_000);
    this.keepAlive.unref?.();
  }

  start(uid, preroll) {
    this.current = uid;
    this.started.push(uid);
    send(this.ws, { event: 'speech_start' });
    if (preroll.length) send(this.ws, { event: 'audio_input', audio: preroll.toString('base64') });
  }

  push(frame) { if (this.current) send(this.ws, { event: 'audio_input', audio: frame.toString('base64') }); }

  end(uid) {
    if (this.current !== uid) return;
    this.current = null;
    send(this.ws, { event: 'speech_end' });
    this.expectFinal(uid);
  }

  onMessage(m) {
    const uid = this.started[m.utterance_idx];
    if (m.event === 'transcript.partial') this.partial(uid, m.text);
    else if (m.event === 'transcript.final') this.final(uid, m.text);
    else if (m.event === 'error') this.fail(m.message || m.code, { status: m.status_code, fatal: m.is_fatal });
  }
}
