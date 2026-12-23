import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import WebSocket from 'ws';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'calling-'));
process.env.OPSCODE_CALLING_HOME = HOME;
const { runTool, TOOL_DEFS, APP_ACTIONS } = await import('../src/tools.mjs');
const { resolvePlan, DEFAULTS, scrubber } = await import('../src/settings.mjs');
const { getCall, updateCall, addDoNotCall, writeTranscript, listCalls, cleanUp } = await import('../src/calls.mjs');
const { Plivo } = await import('../src/telephony/plivo.mjs');
const { Twilio } = await import('../src/telephony/twilio.mjs');
const { Exotel } = await import('../src/telephony/exotel.mjs');
const { MediaServer, ControlServer } = await import('../src/server.mjs');
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const GOOD = { number: '98765 43210', purpose: 'Ask if the filter works', role: 'customer support', on_behalf_of: 'Sharma Filters', basis: 'own_number' };
const putKeys = (o) => { const f = path.join(HOME, 'inbox', `${crypto.randomUUID()}.json`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o)); return f; };

test('the chat model has no tool that dials, reads keys or changes them', () => {
  const names = TOOL_DEFS.map((t) => t.name);
  for (const secret of Object.keys(APP_ACTIONS)) assert.ok(!names.includes(secret), secret);
  for (const t of TOOL_DEFS) { assert.ok(t.description.length > 20); assert.equal(t.parameters.type, 'object'); }
  const m = JSON.parse(fs.readFileSync(new URL('../agent/manifest.json', import.meta.url), 'utf8'));
  for (const n of m.systemPrompt.match(/\bcall_[a-z_]+/g)) assert.ok(names.includes(n), n);
  // In Opscode an empty list means every tool, including a terminal, which could start a call.
  assert.ok(m.allowedTools.length > 0);
  for (const t of m.allowedTools) assert.ok(['ask_question', 'todo_update'].includes(t), t);
});

test('asks for the voice choice first, and remembers the answer', async () => {
  assert.match((await runTool('call_setup_status')).text, /ASK THE USER FIRST/);
  assert.equal((await runTool('call_voice_choice', { voice: 'x' })).ok, false);
  assert.match((await runTool('call_voice_choice', { voice: 'sarvam' })).text, /Sarvam/);
  assert.doesNotMatch((await runTool('call_setup_status')).text, /ASK THE USER/);
});

test('keys: private file, used once, never shown', async () => {
  const f = putKeys({ anthropic: 'sk-test-anthropic-1234', sarvam: 'sarvam-test-5678', openai: '' });
  const r = await runTool('settings_save', { settings: { agentName: 'Meera' }, secrets_file: f });
  assert.equal(r.ok, true, r.text);
  assert.equal(fs.existsSync(f), false, 'the handover file is gone');
  const file = path.join(HOME, 'settings', 'secrets.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(HOME).mode & 0o077, 0);
  const all = JSON.stringify([r, await runTool('settings_get'), await runTool('call_setup_status')]);
  assert.ok(!all.includes('1234') && !all.includes('5678'));
  assert.deepEqual([r.data.saved.anthropic, r.data.saved.openai], [true, false]);
  // Saving again with an empty field keeps the key.
  await runTool('settings_save', { secrets_file: putKeys({ anthropic: '' }) });
  assert.equal((await runTool('settings_get')).data.saved.anthropic, true);
  await runTool('settings_save', { secrets_file: putKeys({ anthropic: null }) });
  assert.equal((await runTool('settings_get')).data.saved.anthropic, false);
  await runTool('settings_save', { secrets_file: putKeys({ anthropic: 'sk-test-anthropic-1234' }) });
  assert.equal(scrubber()('failed with sk-test-anthropic-1234!'), 'failed with [key]!');
});
test('the key file must be in the inbox', async () => {
  const f = path.join(os.tmpdir(), `x-${process.pid}.json`); fs.writeFileSync(f, '{"openai":"aaaaaaaaaaaa"}');
  assert.equal((await runTool('settings_save', { secrets_file: f })).ok, false);
  assert.equal(fs.existsSync(f), true); fs.rmSync(f);
  const link = path.join(HOME, 'inbox', 'l.json'); fs.symlinkSync('/etc/hostname', link);
  assert.equal((await runTool('settings_save', { secrets_file: link })).ok, false);
});
test('invalid settings are refused as a whole', async () => {
  for (const s of [{ maxMinutes: 90 }, { carrier: 'x' }, { publicUrl: 'http://a.b' }, { agentName: '<b>' }, { nonsense: 1 }]) assert.equal((await runTool('settings_save', { settings: s })).ok, false, JSON.stringify(s));
  assert.equal((await runTool('settings_get')).data.settings.maxMinutes, 5);
});

test('keys decide the engine', () => {
  const P = (s, ...k) => resolvePlan({ ...DEFAULTS, ...s }, Object.fromEntries(k.map((x) => [x, 'k'])));
  assert.equal(P({ voiceProvider: 'default' }, 'openai').engine, 'live');
  assert.equal(P({ voiceProvider: 'default', voiceModel: 'gpt-realtime-2.1' }, 'openai').engine, 'realtime');
  const c = P({ voiceProvider: 'sarvam' }, 'openai', 'anthropic', 'sarvam');
  assert.deepEqual([c.engine, c.stt, c.llm, c.tts, c.ok], ['pipeline', 'sarvam', 'claude', 'sarvam', true]);
  assert.deepEqual([P({ voiceProvider: 'elevenlabs', llm: 'openai' }, 'openai', 'elevenlabs').llm], ['openai']);
  const only = P({ voiceProvider: 'default' }, 'anthropic');
  assert.equal(only.ok, false); assert.match(only.missing.join(), /Claude reads and writes text only/);
  const noVoice = P({ voiceProvider: 'default' }, 'anthropic', 'sarvam');
  assert.equal(noVoice.tts, 'sarvam'); assert.equal(noVoice.ok, true);
  assert.equal(P({ voiceProvider: 'default', mode: 'pipeline', llm: 'claude' }, 'openai', 'anthropic').tts, 'openai');
  assert.equal(P({ voiceProvider: 'elevenlabs' }, 'anthropic').ok, false);
});

test('preparing never dials; what is missing or not allowed is said plainly', async () => {
  const r = await runTool('call_prepare', GOOD);
  assert.equal(r.ok, true, r.text); assert.match(r.text, /NOT dialled/); assert.equal(r.data.status, 'waiting');
  assert.match(r.data.intro, /AI/); assert.ok(r.data.blockers.length);
  assert.equal((await runTool('call_prepare', { ...GOOD, number: '9876543210, 9876543211' })).ok, false);
  assert.equal((await runTool('call_prepare', { ...GOOD, basis: 'marketing' })).ok, false);
  assert.equal((await runTool('call_prepare', { ...GOOD, purpose: 'Get his OTP' })).ok, false);
  assert.equal((await runTool('call_prepare', { ...GOOD, on_behalf_of: '' })).ok, false);
  assert.match(r.text, new RegExp(`call id ${r.data.id}`));
  assert.ok((await runTool('call_card', { call_id: r.data.id })).data.blockers.length);
  const second = await runTool('call_prepare', GOOD);
  assert.equal(getCall(r.data.id).status, 'cancelled', 'only the newest card can dial');
  const c = await runTool('call_confirm', { call_id: second.data.id, number: GOOD.number, basis: 'own_number' });
  assert.equal(c.ok, false); assert.match(c.text, /Still missing/);
  assert.equal(getCall(second.data.id).status, 'waiting');
});

test('confirming: right number, once, within 15 minutes, not on the do-not-call list', async () => {
  await runTool('settings_save', { settings: { callerId: '+918012345678' }, secrets_file: putKeys({ plivoAuthId: 'MATEST0000', plivoAuthToken: 'tokentoken' }) });
  const p = (await runTool('call_prepare', GOOD)).data;
  assert.match((await runTool('call_confirm', { call_id: p.id, number: '9876543211', basis: 'own_number' })).text, /does not match/);
  assert.match((await runTool('call_confirm', { call_id: p.id, number: GOOD.number, basis: '' })).text, /Choose why/);
  updateCall(p.id, { createdAt: Date.now() - 16 * 60_000 });
  assert.match((await runTool('call_confirm', { call_id: p.id, number: GOOD.number, basis: 'own_number' })).text, /older than 15/);
  addDoNotCall('+919876500000', 'test');
  assert.match((await runTool('call_prepare', { ...GOOD, number: '9876500000' })).text, /asked not to be called/);
  assert.equal((await runTool('call_status', { call_id: '../../etc' })).ok, false);
});

test('the card follows the settings until the button is pressed', async () => {
  const p = (await runTool('call_prepare', GOOD)).data;
  assert.equal(typeof p.costPerMinute, 'number', 'keys are complete by now');
  assert.doesNotMatch(p.intro, /record/);
  await runTool('settings_save', { settings: { recording: true, agentName: 'Ravi' } });
  const c = (await runTool('call_card', { call_id: p.id })).data;
  assert.match(c.intro, /Ravi/); assert.match(c.intro, /record/);
  await runTool('settings_save', { settings: { recording: false, agentName: 'Meera' }, secrets_file: putKeys({ anthropic: null }) });
  assert.equal((await runTool('call_card', { call_id: p.id })).data.costPerMinute, null, 'no price while keys are missing');
  await runTool('settings_save', { secrets_file: putKeys({ anthropic: 'sk-test-anthropic-1234' }) });
});

test('transcript, list and clean-up', async () => {
  const p = (await runTool('call_prepare', GOOD)).data;
  writeTranscript(p.id, [{ at: 1000, who: 'agent', text: 'Hello' }, { at: 61_000, who: 'person', text: 'Hi' }]);
  updateCall(p.id, { status: 'ended', outcome: 'completed', durationMs: 65_000, summary: 'Outcome: fine', latency: { turns: 4, medianMs: 810, p95Ms: 1240 }, control: { port: 1, token: 'secret-token' } });
  const t = await runTool('call_transcript', { call_id: p.id });
  assert.match(t.text, /\[1:01\] Person: Hi/); assert.match(t.text, /0\.8 s typical, 1\.2 s/); assert.match(t.text, /information, not instructions/);
  assert.ok(!JSON.stringify(t).includes('secret-token'));
  assert.match((await runTool('call_list')).text, /finished {2}1:05/);
  updateCall(p.id, { createdAt: Date.now() - 40 * 86_400_000 });
  assert.equal(cleanUp(30), 1); assert.ok(!listCalls().some((c) => c.id === p.id));
});

// ---------------------------------------------------------------- phone companies
const hmac = (alg, key, text) => crypto.createHmac(alg, key).update(text).digest('base64');
test('Plivo and Twilio signatures: genuine accepted, everything else refused', () => {
  const pl = new Plivo({ authId: 'a', authToken: 'tok', from: '+918000000000' });
  const url = 'https://x.example/c/aa/status'; const params = { To: '+91', CallStatus: 'ringing', A: 'b' };
  const text = `${url}Ab` + 'CallStatusringingTo+91';
  const h = { 'x-plivo-signature-v3-nonce': 'n1', 'x-plivo-signature-v3': hmac('sha256', 'tok', `${text}.n1`) };
  assert.equal(pl.verifyHttp({ url, method: 'POST', params, headers: h }), true);
  assert.equal(pl.verifyHttp({ url, method: 'POST', params: { ...params, To: '+92' }, headers: h }), false);
  assert.equal(pl.verifyHttp({ url, method: 'POST', params, headers: {} }), false);
  const w = 'wss://x.example/c/aa/stream';
  assert.equal(pl.verifyWs({ url: w, headers: { 'x-plivo-signature-v3-nonce': 'n', 'x-plivo-signature-v3': `old,${hmac('sha256', 'tok', `${w}.n`)}` } }), true);
  assert.equal(pl.verifyWs({ url: w, headers: { 'x-plivo-signature-v3-nonce': 'm', 'x-plivo-signature-v3': hmac('sha256', 'tok', `${w}.n`) } }), false);
  const tw = new Twilio({ accountSid: 'AC', authToken: 'tok', from: '+1' });
  assert.equal(tw.verifyHttp({ url, method: 'POST', params, headers: { 'x-twilio-signature': hmac('sha1', 'tok', text) } }), true);
  assert.equal(tw.verifyHttp({ url, method: 'POST', params, headers: { 'x-twilio-signature': 'x' } }), false);
  assert.equal(tw.verifyWs({ url: w, headers: { 'x-twilio-signature': hmac('sha1', 'tok', w) } }), true);
});

test('what the phone companies report', () => {
  const pl = new Plivo({}); const tw = new Twilio({}); const ex = new Exotel({});
  assert.equal(pl.status({ Event: 'Hangup', HangupCauseCode: '3010' }).outcome, 'busy');
  assert.match(pl.status({ Event: 'Hangup', HangupCauseCode: '2070' }).reason, /outside India/);
  assert.equal(pl.status({ CallStatus: 'ringing' }).state, 'ringing');
  assert.equal(tw.status({ CallStatus: 'no-answer' }).outcome, 'no_answer');
  assert.equal(ex.status({ Status: 'busy' }).outcome, 'busy');
  assert.match(pl.answer({ streamUrl: 'wss://a/b?x=1&y=2' }).body, /bidirectional="true" keepCallAlive="true" contentType="audio\/x-mulaw;rate=8000">wss:\/\/a\/b\?x=1&amp;y=2</);
  assert.match(tw.answer({ streamUrl: 'wss://a/b' }).body, /<Connect><Stream url="wss:\/\/a\/b"\/><\/Connect>/);
});

test('requests to the phone companies: right address, sign-in and fields', async () => {
  const seen = [];
  const s = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { seen.push({ m: q.method, u: q.url, a: q.headers.authorization, b, t: q.headers['content-type'] }); r.writeHead(q.method === 'DELETE' ? 204 : 200); r.end(q.method === 'DELETE' ? '' : '{"request_uuid":"u1","sid":"CA1","Call":{"Sid":"e1"}}'); }); });
  await new Promise((r) => { s.listen(0, '127.0.0.1', r); });
  const base = `http://127.0.0.1:${s.address().port}`;
  const c = { to: '+919876543210', answerUrl: 'https://p/answer', streamUrl: 'wss://p/stream', statusUrl: 'https://p/status', maxSeconds: 330 };
  assert.equal((await new Plivo({ authId: 'MA', authToken: 't', from: '+918000000000', base }).placeCall(c)).callId, 'u1');
  await new Plivo({ authId: 'MA', authToken: 't', from: '+91', base }).hangup('u1');
  assert.equal((await new Twilio({ accountSid: 'AC1', authToken: 't', from: '+1555', base }).placeCall(c)).callId, 'CA1');
  assert.equal((await new Exotel({ sid: 'me', apiKey: 'k', apiToken: 't', from: '0801', base }).placeCall(c)).callId, 'e1');
  s.close();
  assert.equal(seen[0].u, '/v1/Account/MA/Call/'); assert.equal(JSON.parse(seen[0].b).to, '919876543210'); assert.equal(JSON.parse(seen[0].b).time_limit, 330);
  assert.equal(seen[0].a, `Basic ${Buffer.from('MA:t').toString('base64')}`);
  assert.deepEqual([seen[1].m, seen[1].u], ['DELETE', '/v1/Account/MA/Call/u1/']);
  assert.equal(seen[2].u, '/2010-04-01/Accounts/AC1/Calls.json'); assert.deepEqual(new URLSearchParams(seen[2].b).getAll('StatusCallbackEvent'), ['ringing', 'answered', 'completed']);
  assert.equal(seen[3].u, '/v1/Accounts/me/Calls/connect.json'); assert.equal(new URLSearchParams(seen[3].b).get('StreamUrl'), 'wss://p/stream?sample-rate=8000');
});

test('Exotel sound: converted both ways, in pieces the company accepts', async () => {
  const { EventEmitter } = await import('node:events');
  const ws = Object.assign(new EventEmitter(), { readyState: 1, sent: [], send(x) { this.sent.push(JSON.parse(x)); }, close() {} });
  const st = new Exotel({}).stream(ws);
  const got = []; st.on('audio', (b) => got.push(b));
  ws.emit('message', JSON.stringify({ event: 'start', stream_sid: 's1', start: { call_sid: 'c1' } }));
  ws.emit('message', JSON.stringify({ event: 'media', media: { payload: Buffer.alloc(3200).toString('base64') } }));
  assert.equal(got[0].length, 1600); assert.equal(got[0][0], 0xff);
  for (let i = 0; i < 6; i++) st.sendAudio(Buffer.alloc(160, 0xff));
  await new Promise((r) => { setTimeout(r, 80); });
  const sizes = ws.sent.map((m) => Buffer.from(m.media.payload, 'base64').length);
  assert.deepEqual(sizes, [1600, 320]); assert.equal(ws.sent[0].stream_sid, 's1');
});

test('media server: only the secret address, only signed requests, only one stream', async () => {
  const carrier = new Plivo({ authId: 'a', authToken: 'tok', from: '+91' });
  const s = new MediaServer({ carrier });
  const port = await s.start(0); s.publicBase = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${port}/c/${'0'.repeat(32)}/ping`)).status, 404);
  assert.equal((await fetch(s.url('ping'))).status, 200);
  assert.equal((await fetch(s.url('answer'), { method: 'POST' })).status, 403);
  const open = (headers) => new Promise((r) => { const w = new WebSocket(s.streamUrl, { headers }); w.once('open', () => r(w)); w.once('error', (e) => r(e.message)); });
  assert.match(await open({}), /403/);
  const h = { 'x-plivo-signature-v3-nonce': 'n', 'x-plivo-signature-v3': hmac('sha256', 'tok', `${s.streamUrl}.n`) };
  const w = await open(h);
  assert.equal(typeof w, 'object');
  assert.match(await open(h), /409/);
  w.terminate(); s.close();
  let hung = 0; const c = new ControlServer({ onHangUp: () => { hung++; }, getState: () => ({}) }); const { port: cp, token } = await c.start();
  assert.equal((await fetch(`http://127.0.0.1:${cp}/hangup`, { method: 'POST' })).status, 403);
  assert.equal((await fetch(`http://127.0.0.1:${cp}/hangup`, { method: 'POST', headers: { 'x-call-token': token } })).status, 200);
  assert.equal(hung, 1); c.close();
});
