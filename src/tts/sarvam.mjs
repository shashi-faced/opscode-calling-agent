// Sarvam Bulbul v4 Flash: Indian voices, phone audio directly.
// https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/streaming-api/web-socket, read 24 Dec 2026
import { PooledTts, Line } from './base.mjs';
import { openSocket, closeSocket, send, parse, ProviderError, statusHint } from '../socket.mjs';

// Persona names from Sarvam's voice page: <name>_<language>_<style>. "enhi" = mixed English and Hindi.
export const SARVAM_VOICES = [
  { id: 'simran_enhi_customer', label: 'Simran, Hinglish', gender: 'female', language: 'hinglish' },
  { id: 'ishita_enhi_customer', label: 'Ishita, Hinglish', gender: 'female', language: 'hinglish' },
  { id: 'shalini_enhi_customer', label: 'Shalini, Hinglish', gender: 'female', language: 'hinglish' },
  { id: 'sunny_enhi_customer', label: 'Sunny, Hinglish', gender: 'male', language: 'hinglish' },
  { id: 'aparna_hi_customer', label: 'Aparna, Hindi', gender: 'female', language: 'hindi' },
  { id: 'ritu_hi_customer', label: 'Ritu, Hindi', gender: 'female', language: 'hindi' },
  { id: 'shubh_hi_customer', label: 'Shubh, Hindi', gender: 'male', language: 'hindi' },
  { id: 'simran_en_customer', label: 'Simran, Indian English', gender: 'female', language: 'english' },
  { id: 'ishita_en_customer', label: 'Ishita, Indian English', gender: 'female', language: 'english' },
];

class SarvamLine extends Line {
  constructor(o) { super(); this.o = o; this.flushes = 0; this.ended = false; }

  async open() {
    const { base, model, apiKey, language, voice, pace } = this.o;
    this.ws = await openSocket('Sarvam', `${base}/text-to-speech/ws?model=${encodeURIComponent(model)}&send_completion_event=true`, { headers: { 'Api-Subscription-Key': apiKey } });
    send(this.ws, { type: 'config', data: { language_code: language, speaker: voice, speech_sample_rate: '8000', output_audio_codec: 'mulaw', min_buffer_size: 30, max_chunk_length: 200, pace } });
    this.ws.on('message', (d) => { const m = parse(d); if (m) this.#message(m); });
    this.ws.on('close', () => this.#die(new ProviderError('Sarvam', 'the voice connection closed.')));
    this.ping = setInterval(() => send(this.ws, { type: 'ping' }), 20_000);
    this.ping.unref?.();
    return this;
  }

  #message(m) {
    if (this.ended || this.draining) this.#watch();
    if (m.type === 'audio') { if (this.busy && !this.draining) this.emit('audio', Buffer.from(m.data.audio, 'base64')); }
    else if (m.type === 'event' && m.data?.event_type === 'final') {
      this.flushes = Math.max(0, this.flushes - 1);
      if (this.flushes === 0 && (this.ended || this.draining)) { clearTimeout(this.idle); this.ended = false; this.finished(); }
    } else if (m.type === 'error') {
      const status = m.data?.status_code || m.data?.code || null;
      this.#die(new ProviderError('Sarvam', typeof status === 'number' ? statusHint(status, m.data?.message) : (m.data?.message || 'voice error'), { status: typeof status === 'number' ? status : null }));
    }
  }

  /** Should fewer "final" events come than phrases were sent, quiet on the line also means finished. */
  #watch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => { if (this.dead || !(this.ended || this.draining)) return; this.flushes = 0; this.ended = false; this.finished(); }, 1500);
  }

  // Each phrase is flushed, so the voice starts on it at once instead of waiting for more text.
  text(t) { this.flushes++; send(this.ws, { type: 'text', data: { text: t } }); send(this.ws, { type: 'flush' }); }
  end() { this.ended = true; if (this.flushes === 0) { this.ended = false; this.finished(); } else this.#watch(); }
  cancel() {
    if (this.flushes === 0) { this.busy = false; this.ended = false; return; }
    this.draining = true;
    this.busy = false;
    this.ended = false;
    this.drainTimer = setTimeout(() => this.#die(null), 4000);
  }
  #die(e) { if (this.dead) return; this.dead = true; clearInterval(this.ping); clearTimeout(this.idle); clearTimeout(this.drainTimer); closeSocket(this.ws); this.emit('dead', e); }
  close() { this.dead = true; clearInterval(this.ping); clearTimeout(this.idle); clearTimeout(this.drainTimer); closeSocket(this.ws); }
}

export class SarvamTts extends PooledTts {
  constructor({ apiKey, voice = 'simran_enhi_customer', language = 'hi-IN', model = 'bulbul:v4-flash', pace = 1.0, base = 'wss://api.sarvam.ai', log }) {
    super({ name: 'Sarvam', log, lines: 3 });
    this.o = { apiKey, voice, language, model, pace, base };
  }
  makeLine() { return new SarvamLine(this.o).open(); }
}
