// Stand-ins for Sarvam, ElevenLabs, OpenAI and Claude. They speak the messages described in the companies'
// documentation (read 24 Dec 2026), refuse wrong keys, and answer with realistic, varied delays.
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { Ear, agentVoice as anyVoice, delay, isSound, random, sentence } from './sound.mjs';
import { SAMPLE } from '../src/check.mjs';

export const TIMES = { // median and 95th percentile, ms
  partial: [180, 300], final: [220, 400], firstWord: [450, 800], voice: [180, 320], voiceToVoice: [550, 850],
};
const WORDS_PER_SECOND = 80;
const KEYS = { sarvam: 'test-sarvam-key', elevenlabs: 'test-eleven-key', openai: 'test-openai-key', anthropic: 'test-claude-key' };
export { KEYS };

/**
 * script: the pretend person's sentences. replies: { sentence: answer } for the model; otherwise a standard answer.
 * trouble: { sttDiesAfterMs, llmStatus, … } for failure tests.
 */
export async function startProviders({ script: people, replies = {}, seed = 1, times = TIMES, trouble = {} }) {
  // "Test my setup" lets the voice speak to the listener, so this one sentence has to be understood too.
  const script = [...people, SAMPLE.hinglish];
  const agentVoice = (text) => (text.trim() === SAMPLE.hinglish ? sentence(script.length - 1, text.trim()) : anyVoice(text));
  const rnd = random(seed);
  const d = (k) => delay(rnd, ...times[k]);
  const stats = { llmRequests: 0, connections: 0, systems: [], conversations: [], ttsTexts: [], clears: 0, live: [] };
  const later = (ms, fn) => { setTimeout(fn, ms); };

  const answerTo = (user) => {
    const key = Object.keys(replies).find((k) => user.endsWith(k));
    return key ? replies[key] : 'जी, समझ गई। यह एक सामान्य जवाब है। क्या मैं और कुछ बता सकती हूँ?';
  };

  // ------------------------------------------------------------ text models (streaming HTTP)
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (x) => { body += x; });
    req.on('end', () => {
      const claude = req.url.startsWith('/v1/messages');
      if (!claude && req.url !== '/v1/responses') { res.writeHead(404); res.end(); return; }
      const good = claude ? [req.headers['x-api-key'], (req.headers.authorization || '').replace('Bearer ', '')].includes(KEYS.anthropic) : req.headers.authorization === `Bearer ${KEYS.openai}`;
      const status = !good ? 401 : trouble.llmStatus && stats.llmRequests > 3 ? trouble.llmStatus : 200;
      if (status !== 200) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(claude ? { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } : { error: { message: 'Incorrect API key provided' } })); return; }
      const q = JSON.parse(body);
      stats.llmRequests++;
      const messages = claude ? q.messages : q.input;
      const system = claude ? q.system[0].text : q.instructions;
      stats.systems.push(system);
      const last = messages[messages.length - 1];
      const lastText = typeof last.content === 'string' ? last.content : last.content.map((c) => c.text).join(' ');
      if (claude && q.max_tokens === 0) { later(d('firstWord'), () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: q.model, content: [], stop_reason: 'max_tokens', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } })); }); return; }
      stats.conversations.push(messages);
      const text = system.startsWith('You read the transcript') ? 'Outcome: The person was happy.\nKey points:\n- All fine\nTo do:\n- Nothing' : lastText === 'Hello' ? 'Hi.' : answerTo(lastText);
      const words = text.match(/\S+\s*/g) || [];
      const ev = (type, data) => { if (!res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`); };
      later(d('firstWord'), () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (claude) { ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: q.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } }); ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }); }
        words.forEach((w, i) => later((i * 1000) / WORDS_PER_SECOND, () => {
          if (claude) ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: w } }); else ev('response.output_text.delta', { delta: w });
          if (i < words.length - 1) return;
          if (claude) { ev('content_block_stop', { index: 0 }); ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: words.length } }); ev('message_stop', {}); } else ev('response.completed', { response: { status: 'completed' } });
          res.end();
        }));
      });
    });
  });
  server.keepAliveTimeout = 300_000; // like the real services: idle connections stay open
  server.on('connection', () => { stats.connections++; });

  // ------------------------------------------------------------ sockets
  const wss = new WebSocketServer({ noServer: true });
  const json = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
  server.on('upgrade', (req, socket, head) => {
    const u = new URL(req.url, 'http://x');
    const route = {
      '/speech-to-text-realtime/ws': ['sarvam', sarvamStt], '/text-to-speech/ws': ['sarvam', sarvamTts],
      '/v1/speech-to-text/realtime': ['elevenlabs', elevenStt], '/v1/text-to-dialogue/stream-input': ['elevenlabs', elevenDialogue],
      '/v1/live/sessions': ['openai', live], '/v1/realtime': ['openai', u.searchParams.get('intent') === 'transcription' ? openaiStt : u.searchParams.get('model') === 'gpt-realtime-2.1-mini' && !trouble.noLive ? openaiReader : realtime],
    }[u.pathname] || (/^\/v1\/text-to-speech\/[^/]+\/multi-stream-input$/.test(u.pathname) ? ['elevenlabs', elevenFlash] : null);
    if (!route) { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
    const [who, handler] = route;
    const given = who === 'sarvam' ? req.headers['api-subscription-key'] : who === 'elevenlabs' ? req.headers['xi-api-key'] : (req.headers.authorization || '').replace('Bearer ', '');
    if (given !== KEYS[who]) { socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
    if (trouble.noLive && u.pathname === '/v1/live/sessions') { socket.write('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => handler(ws, u.searchParams));
  });
  const on = (ws, fn) => ws.on('message', (x) => fn(JSON.parse(x.toString())));
  const mustBe = (ws, ok, why) => { if (!ok) { stats.protocolError = why; ws.close(1008, why); } return ok; };

  function sarvamStt(ws, q) {
    if (!mustBe(ws, q.get('encoding') === 'mulaw' && q.get('sample_rate') === '8000' && q.get('endpointing') === 'manual', 'sarvam stt settings')) return;
    json(ws, { event: 'session.begin', request_id: 'r', config: {} });
    if (trouble.sttDiesAfterMs) later(trouble.sttDiesAfterMs, () => ws.close(1011, 'internal'));
    const ear = new Ear(script);
    let idx = -1; let open = false;
    on(ws, (m) => {
      if (m.event === 'speech_start') { idx++; open = true; ear.reset(); } else if (m.event === 'audio_input') {
        if (!open) return;
        const me = idx;
        if (ear.push(Buffer.from(m.audio, 'base64'))) { const text = ear.text; later(d('partial'), () => json(ws, { event: 'transcript.partial', utterance_idx: me, text })); }
      } else if (m.event === 'speech_end') { const me = idx; const text = ear.text; open = false; later(d('final'), () => json(ws, { event: 'transcript.final', utterance_idx: me, text })); } else if (m.event === 'ping') json(ws, { event: 'pong' });
      else mustBe(ws, m.event === 'end' || m.event === 'flush', `sarvam stt event ${m.event}`);
    });
  }

  function elevenStt(ws, q) {
    if (!mustBe(ws, q.get('audio_format') === 'ulaw_8000' && q.get('model_id') === 'scribe_v3_live', 'eleven stt settings')) return;
    json(ws, { message_type: 'session_started', session_id: 's', config: {} });
    const ear = new Ear(script);
    on(ws, (m) => {
      if (!mustBe(ws, m.message_type === 'input_audio_chunk' && typeof m.commit === 'boolean' && m.sample_rate === 8000, 'eleven stt chunk')) return;
      if (ear.push(Buffer.from(m.audio_base_64, 'base64'))) { const text = ear.text; later(d('partial'), () => json(ws, { message_type: 'partial_transcript', text })); }
      if (m.commit) { const text = ear.text; ear.reset(); later(d('final'), () => json(ws, text ? { message_type: 'committed_transcript', text } : { message_type: 'insufficient_audio_activity', error: 'no speech' })); }
    });
  }

  function openaiStt(ws) {
    json(ws, { type: 'session.created', session: {} });
    const ear = new Ear(script);
    let n = 1; let before = ''; let bytes = 0;
    on(ws, (m) => {
      if (m.type === 'session.update') { const a = m.session?.audio?.input; if (mustBe(ws, m.session.type === 'transcription' && a.format.type === 'audio/pcmu' && a.turn_detection === null && a.transcription.model === 'gpt-live-transcribe', 'openai stt settings')) json(ws, { type: 'session.updated', session: m.session }); } else if (m.type === 'input_audio_buffer.append') {
        const b = Buffer.from(m.audio, 'base64'); bytes += b.length;
        if (ear.push(b)) { const delta = ear.text.slice(before.length); before = ear.text; const id = `item_${n}`; later(d('partial'), () => json(ws, { type: 'conversation.item.input_audio_transcription.delta', item_id: id, content_index: 0, delta })); }
      } else if (m.type === 'input_audio_buffer.commit') {
        if (!bytes) { json(ws, { type: 'error', error: { code: 'input_audio_buffer_commit_empty', message: 'empty' } }); return; }
        const id = `item_${n++}`; const transcript = ear.text; ear.reset(); before = ''; bytes = 0;
        json(ws, { type: 'input_audio_buffer.committed', item_id: id });
        later(d('final'), () => json(ws, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, content_index: 0, transcript }));
      }
    });
  }

  /** Sends a voice's sound in pieces, five times faster than it is spoken. */
  function speak(text, wait, piece, end) {
    stats.ttsTexts.push(text);
    const all = agentVoice(text);
    const size = 1600; // 200 ms
    const total = Math.ceil(all.length / size);
    let stopped = false;
    for (let i = 0; i < total; i++) later(wait + i * 40, () => { if (!stopped) piece(all.subarray(i * size, (i + 1) * size)); });
    later(wait + total * 40, () => { if (!stopped) end(); });
    return () => { stopped = true; };
  }

  function sarvamTts(ws, q) {
    if (!mustBe(ws, q.get('model') === 'bulbul:v4-flash', 'sarvam tts model')) return;
    let ready = false; let text = ''; let free = 0;
    on(ws, (m) => {
      if (m.type === 'config') { ready = m.data.output_audio_codec === 'mulaw' && m.data.speech_sample_rate === '8000' && /_/.test(m.data.speaker); mustBe(ws, ready, 'sarvam tts config'); } else if (m.type === 'text') text += m.data.text;
      else if (m.type === 'flush') {
        const now = performance.now();
        const wait = Math.max(d('voice'), free - now + 30); // one after the other
        const t = text; text = '';
        free = now + wait + Math.ceil((t.length * 65 * 8) / 1600) * 40;
        speak(t, wait, (b) => json(ws, { type: 'audio', data: { content_type: 'audio/basic', audio: b.toString('base64') } }), () => json(ws, { type: 'event', data: { event_type: 'final' } }));
      }
    });
  }

  function elevenDialogue(ws, q) {
    if (!mustBe(ws, q.get('output_format') === 'ulaw_8000' && q.get('model_id') === 'eleven_v4_turbo', 'eleven ttd settings')) return;
    let voices = null; let free = 0; let left = 0; let closing = false;
    const maybe = () => { if (closing && left === 0) { json(ws, { is_final: true }); ws.close(1000); } };
    on(ws, (m) => {
      if (!voices) { voices = m.voices; mustBe(ws, voices?.length === 1, 'eleven voices'); return; }
      for (const i of m.inputs || []) {
        if (!mustBe(ws, voices.includes(i.voice_id) && m.flush, 'eleven input')) return;
        const now = performance.now(); const wait = Math.max(d('voice'), free - now + 30); left++;
        free = now + wait + Math.ceil((i.text.length * 65 * 8) / 1600) * 40;
        speak(i.text.trim(), wait, (b) => json(ws, { audio: b.toString('base64') }), () => { left--; maybe(); });
      }
      if (m.close_socket) { closing = true; maybe(); }
    });
  }

  function elevenFlash(ws) {
    const ctx = new Map();
    on(ws, (m) => {
      const id = m.context_id;
      if (!id) return;
      if (!ctx.has(id)) { if (mustBe(ws, m.text === ' ', 'eleven first message')) ctx.set(id, { free: 0, left: 0, closing: false }); return; }
      const c = ctx.get(id);
      const maybe = () => { if (c.closing && c.left === 0) { json(ws, { isFinal: true, contextId: id }); ctx.delete(id); } };
      if (m.text && m.flush) { const now = performance.now(); const wait = Math.max(d('voice'), c.free - now + 30); c.left++; c.free = now + wait + Math.ceil((m.text.length * 65 * 8) / 1600) * 40; speak(m.text.trim(), wait, (b) => json(ws, { audio: b.toString('base64'), contextId: id }), () => { c.left--; maybe(); }); }
      if (m.close_context) { c.closing = true; maybe(); }
    });
  }

  function openaiReader(ws) {
    json(ws, { type: 'session.created', session: {} });
    let n = 0; let stop = null; let now = null;
    on(ws, (m) => {
      if (m.type === 'session.update') json(ws, { type: 'session.updated', session: m.session });
      else if (m.type === 'response.create') {
        if (!mustBe(ws, m.response.conversation === 'none' && !now, 'one reading at a time')) return;
        const text = m.response.input[0].content[0].text.replace(/^Read aloud exactly:\n/, '');
        const id = `resp_${++n}`; now = id;
        json(ws, { type: 'response.created', response: { id } });
        stop = speak(text, d('voice'), (b) => json(ws, { type: 'response.output_audio.delta', response_id: id, item_id: `i${n}`, delta: b.toString('base64') }), () => { json(ws, { type: 'response.output_audio_transcript.done', response_id: id, transcript: text }); now = null; json(ws, { type: 'response.done', response: { id, status: 'completed' } }); });
      } else if (m.type === 'response.cancel') { if (!now) { json(ws, { type: 'error', error: { code: 'response_cancel_not_active', message: 'nothing' } }); return; } stop(); const id = now; now = null; json(ws, { type: 'response.done', response: { id, status: 'cancelled' } }); }
    });
  }

  // ------------------------------------------------------------ voice-to-voice
  /** Common behaviour: hears sentences, waits for a pause, answers; stops when spoken over. */
  function talker({ hear, answer, spokenOver, ended = () => {} }) {
    const ear = new Ear(script);
    let quiet = 0; let spoke = 0; let silentUntilTold = true; let answered = true;
    return {
      free() { silentUntilTold = false; },
      sound(b) {
        for (let i = 0; i < b.length; i += 160) {
          const f = b.subarray(i, i + 160);
          if (isSound(f)) { quiet = 0; spoke += 20; answered = false; if (spoke === 240) spokenOver(ear); } else { quiet += 20; }
          if (ear.push(f)) hear(ear.text);
          if (quiet === 300 && !answered) { const t = ear.text; const len = spoke; ear.reset(); spoke = 0; answered = true; ended(); if (!silentUntilTold && t) answer(t, len); }
        }
      },
    };
  }

  function live(ws) {
    let started = false; let playing = null; let seen = 0;
    const say = (text, wait) => {
      playing?.stop();
      const all = agentVoice(text);
      let i = 0; let timer = null;
      const words = text.match(/\S+\s*/g);
      // As in reality, the sound comes at about speaking speed, slightly ahead.
      const go = setTimeout(() => {
        let at = 0; words.forEach((w, k) => { const start = at; at += w.length * 65; later(k * 60, () => { if (playing === me) json(ws, { type: 'session.output_transcript.delta', delta: w, start_ms: 5000 + start, end_ms: 5000 + at }); }); });
        timer = setInterval(() => { json(ws, { type: 'session.output_audio.delta', delta: all.subarray(i, i + 800).toString('base64') }); i += 800; if (i >= all.length) { clearInterval(timer); if (playing === me) playing = null; me.done?.(); } }, 95);
      }, wait);
      const me = { stop: () => { clearTimeout(go); clearInterval(timer); if (playing === me) playing = null; } };
      playing = me;
      return me;
    };
    const t = talker({
      hear: (text) => { const delta = text.slice(seen); seen = text.length; later(150, () => json(ws, { type: 'session.input_transcript.delta', delta, start_ms: 0, end_ms: 0 })); },
      spokenOver: (ear) => { if (playing && !/^(हाँ|haan|हम्म)/.test(ear.text)) later(120, () => playing?.stop()); },
      ended: () => { seen = 0; },
      answer: (text) => {
        if (/^(हाँ जी|हम्म)$/.test(text) && playing) return;
        const reply = answerTo(text);
        const me = say(reply.replace(/\[\[[A-Z_]+\]\]/g, '').trim(), Math.max(0, d('voiceToVoice') - 300));
        if (reply.includes('[[END_CALL]]')) me.done = () => json(ws, { type: 'session.delegation.created', event_id: 'e', offset_ms: 1, delegation: { id: 'item_1', type: 'delegation', target: 'client' } });
      },
    });
    on(ws, (m) => {
      if (!started) { const s = m.session; started = mustBe(ws, m.type === 'session.start' && s.audio.format.type === 'audio/pcmu' && s.audio.format.rate === 8000 && s.delegation.type === 'client' && s.model === 'gpt-live-1.2', 'live start'); if (started) json(ws, { type: 'session.started', session: { ...s, id: 's' } }); stats.systems.push(s?.instructions); return; }
      if (m.type === 'session.input_audio.append') { t.sound(Buffer.from(m.audio, 'base64')); } else if (m.type === 'session.instructions.append') {
        stats.live.push(m.content);
        const say1 = /(?:before responding to the person: |Say exactly: )([\s\S]+)$/.exec(m.content);
        if (say1) { t.free(); say(trouble.skipDisclosure ? 'Hello, कैसे हैं आप?' : say1[1], 250); }
        json(ws, { type: 'session.instructions.appended', client_event_id: m.event_id });
      } else if (m.type === 'session.close') { playing?.stop(); json(ws, { type: 'session.closed', usage: { seconds: 1 } }); }
    });
    ws.on('close', () => playing?.stop());
  }

  function realtime(ws) {
    json(ws, { type: 'session.created', session: {} });
    let n = 0; let now = null; let detection = null;
    const respond = (text, wait, call) => {
      const id = `resp_${++n}`; const item = `item_${n}`;
      json(ws, { type: 'response.created', response: { id } });
      const stop = speak(text, wait, (b) => json(ws, { type: 'response.output_audio.delta', response_id: id, item_id: item, delta: b.toString('base64') }), () => {
        json(ws, { type: 'response.output_audio_transcript.done', response_id: id, item_id: item, transcript: text });
        json(ws, { type: 'response.output_audio.done', response_id: id, item_id: item });
        if (call) json(ws, { type: 'response.function_call_arguments.done', response_id: id, call_id: 'c', arguments: JSON.stringify(call) });
        now = null; json(ws, { type: 'response.done', response: { id, status: 'completed' } });
      });
      now = { id, stop };
    };
    const t = talker({
      hear: () => {}, spokenOver: () => { json(ws, { type: 'input_audio_buffer.speech_started', audio_start_ms: 0, item_id: 'x' }); if (now && detection?.interrupt_response) { now.stop(); const { id } = now; now = null; json(ws, { type: 'response.done', response: { id, status: 'cancelled' } }); } },
      answer: (text) => {
        json(ws, { type: 'input_audio_buffer.speech_stopped', audio_end_ms: 0, item_id: 'x' });
        later(200, () => json(ws, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'x', content_index: 0, transcript: text }));
        const reply = answerTo(text);
        const call = reply.includes('[[END_CALL]]') ? { do_not_call: reply.includes('[[DO_NOT_CALL]]') } : null;
        if (detection?.create_response) respond(reply.replace(/\[\[[A-Z_]+\]\]/g, '').trim(), Math.max(0, d('voiceToVoice') - 300), call);
      },
    });
    t.free();
    on(ws, (m) => {
      if (m.type === 'session.update') { detection = m.session.audio?.input?.turn_detection ?? detection; json(ws, { type: 'session.updated', session: m.session }); } else if (m.type === 'input_audio_buffer.append') t.sound(Buffer.from(m.audio, 'base64'));
      else if (m.type === 'response.create') { const x = /nothing else: ([\s\S]+)$/.exec(m.response.instructions); respond(x[1], 200, null); } else if (m.type === 'conversation.item.truncate') stats.truncated = m.audio_end_ms;
      else if (m.type === 'response.cancel' && now) { now.stop(); const { id } = now; now = null; json(ws, { type: 'response.done', response: { id, status: 'cancelled' } }); }
    });
  }

  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const { port } = server.address();
  return {
    stats,
    endpoints: { sarvam: `ws://127.0.0.1:${port}`, elevenlabs: `ws://127.0.0.1:${port}`, openai: `ws://127.0.0.1:${port}`, openaiHttp: `http://127.0.0.1:${port}`, claude: `http://127.0.0.1:${port}` },
    close() { for (const c of wss.clients) c.terminate(); server.close(); server.closeAllConnections(); },
  };
}
