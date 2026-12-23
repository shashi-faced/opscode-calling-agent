// The whole way as the app uses it: command line → card → confirm → background process → stand-in phone company
// and services → result. Real time, a few seconds each, all at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { startProviders, KEYS } from '../sim/providers.mjs';
import { startPhone, ACCOUNT } from '../sim/phone.mjs';
import { SCRIPT, REPLIES } from '../sim/scenarios.mjs';

const BIN = path.join(import.meta.dirname, '..', 'bin', 'calling-agent.mjs');
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function world({ act = async () => {}, phonePlan, settings = {}, keys = KEYS, ringMs, prepare = {}, trouble }) {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'calling-e2e-'));
  const providers = await startProviders({ script: SCRIPT, replies: REPLIES, seed: 3, trouble });
  const phone = await startPhone({ script: SCRIPT, act, plan: phonePlan, seed: 3, ringMs });
  const env = { ...process.env, OPSCODE_CALLING_HOME: HOME, OPSCODE_CALLING_ENDPOINTS: JSON.stringify({ ...providers.endpoints, carrier: phone.base }) };
  const tool = (name, params = {}) => new Promise((resolve) => { execFile(process.execPath, [BIN, 'tool', name, '--b64', Buffer.from(JSON.stringify(params)).toString('base64')], { env }, (_e, out) => resolve(JSON.parse(out.trim().split('\n').at(-1)))); });
  fs.mkdirSync(path.join(HOME, 'inbox'), { recursive: true, mode: 0o700 });
  const f = path.join(HOME, 'inbox', 'k.json');
  fs.writeFileSync(f, JSON.stringify({ anthropic: keys.anthropic, sarvam: keys.sarvam, openai: keys.openai, ...ACCOUNT }));
  const saved = await tool('settings_save', { settings: { voiceProvider: 'sarvam', callerId: '+918012345678', ...settings }, secrets_file: f });
  assert.equal(saved.ok, true, saved.text);
  const card = await tool('call_prepare', { number: '9800000000', purpose: 'Ask if the filter works', role: 'customer support', on_behalf_of: 'Sharma Filters', basis: 'own_number', ...prepare });
  assert.equal(card.ok, true, card.text);
  const confirm = () => tool('call_confirm', { call_id: card.data.id, number: '9800000000', basis: 'own_number' });
  const status = async () => (await tool('call_status', { call_id: card.data.id })).data;
  const until = async (ok, ms = 45_000) => { const t = Date.now(); for (;;) { const s = await status(); if (ok(s)) return s; if (Date.now() - t > ms) throw new Error(`stuck: ${JSON.stringify(s).slice(0, 600)}`); await sleep(250); } };
  return { HOME, tool, confirm, status, until, providers, phone, id: card.data.id, async close() { await sleep(400); providers.close(); phone.close(); fs.rmSync(HOME, { recursive: true, force: true }); } };
}

test('a complete call: confirm, talk, goodbye, summary, recording', { concurrency: true }, async (t) => {
  await Promise.all([
    t.test('conversation', async () => {
      const w = await world({ settings: { recording: true }, act: async (p) => { await p.wait(400); await p.say(0); await p.listen(); await p.wait(200); await p.say(1); await p.listen(); await p.wait(200); await p.say(5); } });
      try {
        const [a, b] = await Promise.all([w.confirm(), w.confirm()]);
        assert.equal([a, b].filter((x) => x.ok).length, 1, 'pressing twice starts one call');
        const s = await w.until((x) => ['ended', 'failed'].includes(x.status) && x.summaryPending === false);
        assert.equal(s.status, 'ended', s.error); assert.equal(s.outcome, 'completed');
        assert.equal(w.phone.person.dialled.to, '919800000000'); assert.equal(w.phone.person.hangupRequested, true);
        assert.match(s.summary, /Outcome/); assert.ok(s.latency.turns >= 2); assert.equal(s.carrierCost, '$0.004');
        assert.match(s.transcript.find((x) => x.who === 'agent').text, /AI assistant.*record हो रही है/);
        assert.ok(fs.statSync(s.recording).size > 100_000);
        for (const f of fs.readdirSync(path.join(w.HOME, 'calls', w.id))) { const x = fs.readFileSync(path.join(w.HOME, 'calls', w.id, f)); for (const k of [...Object.values(KEYS), ACCOUNT.plivoAuthToken]) assert.ok(!x.includes(k), `${f} contains a key`); }
        assert.match((await w.confirm()).text, /already used/);
      } finally { await w.close(); }
    }),
    t.test('busy', async () => { const w = await world({ phonePlan: 'busy' }); try { assert.equal((await w.confirm()).ok, true); const s = await w.until((x) => x.status === 'ended'); assert.equal(s.outcome, 'busy'); } finally { await w.close(); } }),
    t.test('nobody answers', async () => { const w = await world({ phonePlan: 'noAnswer' }); try { await w.confirm(); const s = await w.until((x) => x.status === 'ended'); assert.equal(s.outcome, 'no_answer'); } finally { await w.close(); } }),
    t.test('key without GPT-Live: the earlier voice model takes over before dialling', async () => {
      const w = await world({ trouble: { noLive: true }, settings: { voiceProvider: 'default' }, act: async (p) => { await p.wait(400); await p.say(0); await p.listen(); await p.wait(200); await p.say(5); } });
      try {
        await w.confirm(); const s = await w.until((x) => ['ended', 'failed'].includes(x.status));
        assert.equal(s.status, 'ended', s.error); assert.match(s.warning, /cannot use GPT-Live/); assert.match(s.engine, /gpt-realtime-2\.1-mini/); assert.match(s.transcript[0].text + s.transcript[1]?.text, /AI/);
      } finally { await w.close(); }
    }),
    t.test('stop while it rings', async () => {
      const w = await world({ ringMs: 20_000 });
      try { await w.confirm(); await w.until((x) => x.status === 'ringing'); assert.equal((await w.tool('call_hangup')).ok, true); const s = await w.until((x) => x.status === 'ended'); assert.equal(s.outcome, 'stopped'); assert.equal(w.phone.person.hangupRequested, true); } finally { await w.close(); }
    }),
    t.test('hang up button during the call', async () => {
      const w = await world({ act: async (p) => { await p.wait(300); await p.say(0); await p.over; }, prepare: { language: 'english' } });
      try { await w.confirm(); const live = await w.until((x) => x.status === 'talking' && x.transcript.some((l) => l.who === 'agent')); assert.match(live.transcript.find((l) => l.who === 'agent').text, /^Hello, this is Asha.*AI assistant/); assert.match(live.plannedEngine, /Indian English/, 'the voice fits the language of this call'); await w.tool('call_hangup', { call_id: w.id }); const s = await w.until((x) => x.status === 'ended'); assert.equal(s.outcome, 'stopped'); assert.equal(s.endedBy, 'you'); } finally { await w.close(); }
    }),
    t.test('wrong key: nothing is dialled, the reason is clear', async () => {
      const w = await world({ keys: { ...KEYS, sarvam: 'wrong-wrong-key' } });
      try { await w.confirm(); const s = await w.until((x) => x.status === 'failed'); assert.match(s.error, /Sarvam: the key was not accepted/); assert.equal(w.phone.person.dialled, undefined); } finally { await w.close(); }
    }),
    t.test('setup test with the real adapters', async () => {
      const w = await world({});
      try { const r = await w.tool('settings_test'); assert.match(r.text, /first word after \d+ ms/); assert.match(r.text, /first sound after \d+ ms/); assert.match(r.text, /Heard: "आपका order कल शाम तक पहुँच जाएगा।?"/); assert.match(r.text, /OK {2}Phone company \(Plivo\)/); assert.match(r.data.verdict, /about \d\.\d s/); } finally { await w.close(); }
    }),
  ]);
});
