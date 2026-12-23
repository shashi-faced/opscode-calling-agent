// A stand-in for Plivo and for the person holding the phone. Accepts the call request, fetches the instructions
// (signed, like the real service), opens the sound connection, sends 20 ms pieces in real time and plays what it
// gets back. All measurements are taken here, at the person's ear.
import http from 'node:http';
import crypto from 'node:crypto';
import WebSocket from 'ws';
import { isSound, noise, sentence, random } from './sound.mjs';

const ACCOUNT = { plivoAuthId: 'MATESTTESTTESTTEST', plivoAuthToken: 'test-plivo-token' };
export { ACCOUNT };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * plan: what happens when the phone rings: 'answer' | 'busy' | 'no_answer'
 * act: async (person) => {…} what the person does. script: their sentences. wayMs: one-way delay to the media server.
 */
export async function startPhone({ script, act, plan = 'answer', ringMs = 200, wayMs = 30, seed = 1, background = 0 }) {
  const rnd = random(seed + 99);
  const person = { turns: [], stops: [], heard: [], ended: null };
  let ws; let timer; let callbacks = {}; let over = false;
  const sign = (text, nonce) => crypto.createHmac('sha256', ACCOUNT.plivoAuthToken).update(`${text}.${nonce}`).digest('base64');
  const post = async (url, params) => {
    const nonce = crypto.randomBytes(8).toString('hex');
    const tail = Object.keys(params).sort().map((k) => k + params[k]).join('');
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-plivo-signature-v3': sign(url + tail, nonce), 'x-plivo-signature-v3-nonce': nonce }, body: new URLSearchParams(params) });
    return { status: r.status, text: await r.text() };
  };

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (x) => { body += x; });
    req.on('end', async () => {
      const want = `Basic ${Buffer.from(`${ACCOUNT.plivoAuthId}:${ACCOUNT.plivoAuthToken}`).toString('base64')}`;
      const reply = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(o ? JSON.stringify(o) : ''); };
      if (req.headers.authorization !== want) { reply(401, { error: 'not authorized' }); return; }
      if (req.method === 'DELETE') { person.hangupRequested = true; reply(204); hangUp('agent'); return; }
      if (req.method === 'GET') { reply(200, { account_type: 'standard' }); return; }
      callbacks = JSON.parse(body);
      person.dialled = callbacks;
      reply(201, { message: 'call fired', request_uuid: 'call-1' });
      ring().catch((e) => { person.error = e; });
    });
  });

  async function ring() {
    await sleep(50);
    await post(callbacks.ring_url, { CallStatus: 'ringing', Event: 'Ring', CallUUID: 'call-1' });
    await sleep(ringMs);
    if (plan !== 'answer') { over = true; await post(callbacks.hangup_url, { CallStatus: 'completed', Event: 'Hangup', HangupCauseCode: plan === 'busy' ? '3010' : '3000', HangupCause: 'x', CallUUID: 'call-1' }); person.resolve?.(); return; }
    if (over) return;
    const r = await post(callbacks.answer_url, { CallStatus: 'in-progress', CallUUID: 'call-1', Direction: 'outbound' });
    const url = /<Stream[^>]*bidirectional="true"[^>]*>([^<]+)<\/Stream>/.exec(r.text)?.[1];
    if (!url) throw new Error(`no stream in the answer: ${r.status} ${r.text}`);
    const nonce = crypto.randomBytes(8).toString('hex');
    ws = new WebSocket(url, { headers: { 'x-plivo-signature-v3': sign(url, nonce), 'x-plivo-signature-v3-nonce': nonce } });
    ws.on('message', (d) => { const m = JSON.parse(d.toString()); setTimeout(() => arrive(m), wayMs); });
    ws.on('close', () => hangUp('agent'));
    ws.on('error', (e) => { person.error = e; });
    await new Promise((ok, no) => { ws.once('open', ok); ws.once('error', no); });
    ws.send(JSON.stringify({ event: 'start', sequenceNumber: 1, start: { callId: 'call-1', streamId: 'stream-1', accountId: ACCOUNT.plivoAuthId, tracks: ['inbound'], mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 } } }));
    person.answeredAt = performance.now();
    run();
    act(person).then(() => person.actDone?.(), (e) => { person.error = e; hangUp('person'); });
  }

  // ---------------------------------------------------------------- the line, 20 ms at a time
  let mouth = []; // frames the person is about to say
  let ear = []; // frames waiting to be played to the person
  let frames = 0; let lastSaid = null; let lastHeard = null; let waiting = null; let overlap = null; let talking = false;
  function arrive(m) {
    if (m.event === 'playAudio') { const b = Buffer.from(m.media.payload, 'base64'); if (m.media.contentType !== 'audio/x-mulaw') person.error = new Error('wrong sound format'); for (let i = 0; i < b.length; i += 160) ear.push(b.subarray(i, i + 160)); } else if (m.event === 'clearAudio') { ear = []; person.clears = (person.clears || 0) + 1; } else if (m.event === 'checkpoint') ear.push({ name: m.name });
  }
  function run() {
    const t0 = performance.now();
    timer = setInterval(() => {
      const due = Math.floor((performance.now() - t0) / 20);
      while (frames < due && !over) { frames++; step(); }
    }, 5);
  }
  const quietFrame = () => (background ? noise(20, rnd, background) : Buffer.alloc(160, 0xff));
  function step() {
    const now = performance.now();
    const f = mouth.shift();
    const say = f || quietFrame();
    if (f) { talking = true; if (isSound(f)) lastSaid = now; } else if (talking) { talking = false; person.mouthEmpty?.(); }
    setTimeout(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ event: 'media', streamId: 'stream-1', media: { track: 'inbound', timestamp: String(Date.now()), chunk: frames, payload: say.toString('base64') } })); }, wayMs);
    const h = ear.shift();
    const sound = h && !h.name && isSound(h);
    if (sound) {
      if (lastHeard === null || now - lastHeard > 600) {
        person.heard.push({ from: now, to: now, afterSpeech: lastSaid && !talking ? now - lastSaid : null });
        if (waiting && !talking) { person.turns.push({ earMs: Math.round(now - lastSaid), text: waiting }); waiting = null; }
      }
      person.heard[person.heard.length - 1].to = now;
      lastHeard = now;
      if (overlap && talking) overlap.last = now;
    }
    if (overlap && lastHeard !== null && now - lastHeard > 300) { person.stops.push(Math.round((overlap.last || overlap.at) - overlap.at)); overlap = null; }
  }
  function hangUp(who) {
    if (over) return;
    over = true;
    clearInterval(timer);
    person.ended = { who, at: performance.now(), durationMs: person.answeredAt ? performance.now() - person.answeredAt : 0 };
    try { ws?.close(); } catch { /* closed */ }
    post(callbacks.hangup_url, { CallStatus: 'completed', Event: 'Hangup', HangupCauseCode: '4000', HangupCause: 'NORMAL_CLEARING', BillDuration: '60', TotalCost: '0.004', CallUUID: 'call-1' }).catch(() => {});
    person.resolve?.();
  }

  // ---------------------------------------------------------------- what the person can do
  const until = async (cond, ms = 20_000) => { const t = performance.now(); while (!cond()) { if (over) return false; if (performance.now() - t > ms) throw new Error('the person waited too long'); await sleep(10); } return true; };
  Object.assign(person, {
    get hearing() { return lastHeard !== null && performance.now() - lastHeard < 120; },
    /** Say sentence k; resolves when it has been said. */
    say(k, o) { waiting = script[k]; const s = sentence(k, script[k], o); for (let i = 0; i < s.length; i += 160) { const f = Buffer.alloc(160, 0xff); s.copy(f, 0, i, i + 160); mouth.push(f); } return new Promise((r) => { person.mouthEmpty = r; }); },
    /** Same, but over the agent's voice: how quickly does it go quiet? */
    async interrupt(k) { overlap = { at: performance.now(), last: null }; await person.say(k); },
    async murmur(k) { const w = waiting; await person.say(k); waiting = w; },
    cough(ms = 180) { const s = noise(ms, rnd, 9000); for (let i = 0; i < s.length; i += 160) mouth.push(s.subarray(i, i + 160)); },
    /** Wait until the agent has spoken and then been quiet for a moment. */
    async listen(quietMs = 350) { const n = person.heard.length; await until(() => person.heard.length > n || person.hearing); return until(() => performance.now() - lastHeard > quietMs); },
    /** Wait until the agent has been speaking for ms. */
    async during(ms) { const n = person.heard.length; await until(() => person.hearing || person.heard.length > n); const s = performance.now(); return until(() => performance.now() - s > ms); },
    wait: sleep,
    hangUp: () => hangUp('person'),
    over: new Promise((r) => { person.resolve = r; }),
    until,
  });

  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  return { person, base: `http://127.0.0.1:${server.address().port}`, close() { over = true; clearInterval(timer); try { ws?.terminate(); } catch { /* closed */ } server.close(); server.closeAllConnections(); } };
}
