// ElevenLabs, two models:
// - eleven_v4_turbo (default, most expressive) over the text-to-dialogue socket: one reply per connection,
//   so a few connections are kept open and a new one is opened as soon as one is used up;
// - eleven_flash_v2_5 over the multi-context socket: one connection, one context per reply.
// https://elevenlabs.io/docs/api-reference/text-to-dialogue/ttd-websocket and
// https://elevenlabs.io/docs/api-reference/text-to-speech/v-1-text-to-speech-voice-id-multi-stream-input, read 24 Dec 2026
import { PooledTts, Line, Tts } from './base.mjs';
import { openSocket, closeSocket, send, parse, ProviderError, statusHint } from '../socket.mjs';

export const ELEVEN_MODELS = ['eleven_v4_turbo', 'eleven_flash_v2_5'];
export const ELEVEN_DEFAULT_VOICE = '21m00Tcm4TlvDq8ikWAM'; // the voice used in ElevenLabs' own examples

class DialogueLine extends Line {
  constructor(o) { super(); this.o = o; this.reusable = false; this.first = true; }

  async open() {
    const { base, apiKey, voice, language, model } = this.o;
    const q = new URLSearchParams({ model_id: model, output_format: 'ulaw_8000' });
    if (language) q.set('language_code', language);
    this.ws = await openSocket('ElevenLabs', `${base}/v1/text-to-dialogue/stream-input?${q}`, { headers: { 'xi-api-key': apiKey } });
    send(this.ws, { voices: [voice], voice_settings: { stability: 0.5 } });
    this.ws.on('message', (d) => {
      const m = parse(d);
      if (!m) return;
      if (m.audio && this.busy) this.emit('audio', Buffer.from(m.audio, 'base64'));
      if (m.is_final) this.#gone(null);
      if (m.error && m.message) this.#gone(new ProviderError('ElevenLabs', /quota/i.test(m.message + m.error) ? statusHint(402) : /auth|api.key/i.test(m.message + m.error) ? statusHint(401) : m.message));
    });
    this.ws.on('close', () => this.#gone(this.busy ? new ProviderError('ElevenLabs', 'the voice connection closed.') : null));
    this.ping = setInterval(() => { if (!this.busy) send(this.ws, { keep_alive: true }); }, 10_000); // closes after 20 s
    this.ping.unref?.();
    return this;
  }

  /** This connection is used up. e = null when it ended as planned. */
  #gone(e) {
    if (this.dead) return;
    this.dead = true;
    clearInterval(this.ping);
    closeSocket(this.ws);
    if (!e && this.busy) this.finished();
    this.emit('dead', e);
  }

  text(t) { send(this.ws, { inputs: [{ text: `${t} `, voice_id: this.o.voice, new_turn: this.first }], flush: true }); this.first = false; }
  end() { send(this.ws, { close_socket: true }); }
  cancel() { this.busy = false; if (this.first) return; this.#gone(null); }
  close() { this.dead = true; clearInterval(this.ping); closeSocket(this.ws); }
}

export class ElevenDialogueTts extends PooledTts {
  constructor({ apiKey, voice = ELEVEN_DEFAULT_VOICE, language = 'hi', model = 'eleven_v4_turbo', base = 'wss://api.elevenlabs.io', log }) {
    super({ name: 'ElevenLabs', log, lines: 4 }); // more spares: opening one takes three trips to the server
    this.o = { apiKey, voice, language, model, base };
  }
  makeLine() { return new DialogueLine(this.o).open(); }
}

export class ElevenFlashTts extends Tts {
  constructor({ apiKey, voice = ELEVEN_DEFAULT_VOICE, language = 'hi', model = 'eleven_flash_v2_5', base = 'wss://api.elevenlabs.io', log }) {
    super({ name: 'ElevenLabs', log });
    Object.assign(this, { apiKey, voice, language, model, base });
    this.live = new Set();
  }

  async open() {
    const q = new URLSearchParams({ model_id: this.model, output_format: 'ulaw_8000', auto_mode: 'true', inactivity_timeout: '180' });
    if (this.language) q.set('language_code', this.language);
    this.ws = await openSocket('ElevenLabs', `${this.base}/v1/text-to-speech/${encodeURIComponent(this.voice)}/multi-stream-input?${q}`, { headers: { 'xi-api-key': this.apiKey } });
    this.ws.on('message', (d) => {
      const m = parse(d);
      if (!m) return;
      const id = m.contextId;
      if (this.live.has(id)) {
        if (m.audio) this.emit('audio', id, Buffer.from(m.audio, 'base64'));
        if (m.isFinal) { this.live.delete(id); this.emit('done', id); }
      }
      if (m.error || m.code) this.emit('error', new ProviderError('ElevenLabs', String(m.message || m.error)));
    });
    this.ws.on('close', (code, reason) => { if (!this.closing) this.emit('error', new ProviderError('ElevenLabs', `the voice connection closed (${code} ${String(reason).slice(0, 100)}).`)); });
    // An unused connection is closed after the inactivity time; an empty text resets it.
    this.keep = setInterval(() => { for (const id of this.live) send(this.ws, { context_id: id, text: '' }); }, 15_000);
    this.keep.unref?.();
  }

  begin(id) { this.live.add(id); send(this.ws, { text: ' ', context_id: id, voice_settings: { stability: 0.5, similarity_boost: 0.8 } }); }
  text(id, t) { if (this.live.has(id)) send(this.ws, { text: `${t} `, context_id: id, flush: true }); }
  end(id) { if (this.live.has(id)) send(this.ws, { context_id: id, close_context: true }); }
  cancel(id) { if (this.live.delete(id)) send(this.ws, { context_id: id, close_context: true }); }
  close() { this.closing = true; clearInterval(this.keep); send(this.ws, { close_socket: true }); closeSocket(this.ws); }
}
