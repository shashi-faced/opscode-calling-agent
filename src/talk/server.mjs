// "Talk to it": the same conversation engine as a phone call, with the laptop's microphone instead of a phone.
// The page runs in the browser, because browsers remove the loudspeaker's echo from the microphone.
// Sound is brought down to phone quality on purpose, so that it sounds as it would on a call.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { safeEqual } from '../telephony/base.mjs';
import { loadSettings, loadSecrets, resolvePlan, scrubber } from '../settings.mjs';
import { voiceMaker } from '../build.mjs';
import { CallSession } from '../engine/session.mjs';
import { Resampler } from '../audio/resample.mjs';
import { bufferToPcm, pcmToMulaw } from '../audio/mulaw.mjs';
import { promptProblems } from '../guard/policy.mjs';
import { mask } from '../guard/speech.mjs';
import { summarise } from '../runner.mjs';
import { OUTCOME } from '../tools.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

class BrowserStream extends EventEmitter {
  constructor(ws, rate) {
    super();
    this.ws = ws;
    this.down = new Resampler(rate, 8000);
    ws.on('close', () => this.emit('closed'));
  }
  sound(b) { this.emit('audio', pcmToMulaw(this.down.push(bufferToPcm(b)))); }
  sendAudio(b) { if (this.ws.readyState === 1) this.ws.send(b); }
  clear() { if (this.ws.readyState === 1) this.ws.send('{"type":"clear"}'); }
  mark() {}
  close() {}
}

export async function startTalkServer({ port = 0, idleMs = 10 * 60_000, onIdle = () => {} } = {}) {
  const token = crypto.randomBytes(16).toString('hex');
  const page = fs.readFileSync(path.join(HERE, 'page.html'));
  let clients = 0;
  let idle;
  const rest = () => { clearTimeout(idle); if (!clients) { idle = setTimeout(onIdle, idleMs); idle.unref?.(); } };

  const server = http.createServer((req, res) => {
    const m = /^\/t\/([a-f0-9]{32})\/$/.exec(req.url || '');
    if (!m || !safeEqual(m[1], token)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' blob:; worker-src blob:; connect-src 'self' ws:" });
    res.end(page);
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    const m = /^\/t\/([a-f0-9]{32})\/sound$/.exec(req.url || '');
    if (!m || !safeEqual(m[1], token)) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => { clients++; clearTimeout(idle); ws.on('close', () => { clients--; rest(); }); talk(ws); });
  });

  function talk(ws) {
    const settings = loadSettings();
    const secrets = loadSecrets();
    const clean = scrubber(secrets);
    const out = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
    let session = null;
    let stream = null;
    const plan = resolvePlan(settings, secrets);
    out({ type: 'setup', plan: { ok: plan.ok, summary: plan.summary, missing: plan.missing, notes: plan.notes }, language: settings.language, agentName: settings.agentName, onBehalfOf: settings.onBehalfOf, maxMinutes: settings.maxMinutes });

    ws.on('message', async (data, binary) => {
      if (binary) { stream?.sound(data); return; }
      let m;
      try { m = JSON.parse(data.toString()); } catch { return; }
      if (m.type === 'stop') { session?.hangUp(); return; }
      if (m.type !== 'start' || session) return;
      const t = (v, n) => String(v ?? '').trim().slice(0, n);
      const call = { purpose: t(m.purpose, 4000), role: t(m.role, 200), onBehalfOf: t(m.onBehalfOf, 80) || 'Opscode', facts: '', opening: '', basis: 'own_number', agentName: settings.agentName, recording: false };
      const problems = promptProblems({ prompt: call.purpose, role: call.role, onBehalfOf: call.onBehalfOf });
      if (problems.length) { out({ type: 'error', text: problems.join(' ') }); return; }
      const p = { ...plan, language: ['hinglish', 'hindi', 'english'].includes(m.language) ? m.language : plan.language };
      if (!p.ok) { out({ type: 'error', text: `Missing: ${p.missing.join('; ')}.` }); return; }
      const { make, lines } = voiceMaker({ plan: p, secrets, call, log: (event, x) => out({ type: 'log', event, ...x }) });
      session = new CallSession({ makeVoice: make, lines, options: { maxMs: settings.maxMinutes * 60_000, detectVoicemail: false, helloWaitMs: 600 } });
      try { await session.connect(); } catch (e) { out({ type: 'error', text: clean(e.message) }); session = null; return; }
      if (ws.readyState !== 1) { session.finish('stopped', 'you'); return; }
      session.on('transcript', (e) => out({ type: 'line', ...e }));
      session.on('transcript_changed', () => out({ type: 'lines', lines: session.transcript }));
      session.on('turn', (x) => out({ type: 'turn', turn: x, summary: session.metrics.summary() }));
      stream = new BrowserStream(ws, Number(m.rate) || 48_000);
      out({ type: 'live' });
      const r = await session.run(stream);
      stream = null;
      session = null;
      out({ type: 'over', outcome: OUTCOME[r.outcome] || r.outcome, error: r.error ? clean(mask(r.error)) : null, latency: r.latency, durationMs: r.durationMs });
      const summary = await summarise({ plan: p, secrets, call, transcript: r.transcript }).catch(() => null);
      out({ type: 'summary', summary });
    });
    ws.on('close', () => session?.finish('completed', 'person'));
  }

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  rest();
  return { url: `http://localhost:${server.address().port}/t/${token}/`, close() { clearTimeout(idle); for (const c of wss.clients) c.terminate(); server.close(); server.closeAllConnections?.(); } };
}
