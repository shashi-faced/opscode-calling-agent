// "Test my setup": uses the real services for a few seconds and reports what works and how fast it is.
// It never dials. Costs well under one rupee.
import { loadSettings, loadSecrets, resolvePlan, resolveCarrier, scrubber } from './settings.mjs';
import { endpoints, makeCarrier, makeLlm, makeStt, makeTts, voiceMaker } from './build.mjs';
import { CallSession } from './engine/session.mjs';
import { PhraseSplitter } from './engine/phrases.mjs';
import { silence } from './audio/mulaw.mjs';
import { findProgram } from './tunnel.mjs';

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
export const SAMPLE = { hinglish: 'आपका order कल शाम तक पहुँच जाएगा।', hindi: 'आपका सामान कल शाम तक पहुँच जाएगा।', english: 'Your order will arrive by tomorrow evening.' };
const ASK = { hinglish: 'मेरा order कब आएगा?', hindi: 'मेरा सामान कब आएगा?', english: 'When will my order arrive?' };

async function pipelineChecks(plan, secrets, add) {
  let phraseMs = null; let soundMs = null; let sound = null; let finalMs = null;
  await add('Thinking (text model)', async () => {
    const llm = makeLlm(plan, secrets);
    try {
      const system = 'You are on a phone call for a small shop. Answer in one short sentence.';
      await llm.warm({ system, connections: 1 });
      const split = new PhraseSplitter();
      const t = performance.now();
      let first = null;
      await llm.stream({ system, messages: [{ role: 'user', content: ASK[plan.language] }], onText: (x) => { first ??= performance.now() - t; if (phraseMs === null && split.push(x).length) phraseMs = performance.now() - t; } });
      phraseMs ??= performance.now() - t;
      return `first word after ${Math.round(first)} ms, first phrase after ${Math.round(phraseMs)} ms`;
    } finally { llm.close(); }
  });
  await add('Speaking (voice)', async () => {
    const tts = makeTts(plan, secrets);
    try {
      await tts.open();
      const t = performance.now();
      tts.once('audio', () => { soundMs = performance.now() - t; });
      sound = await tts.render(SAMPLE[plan.language]);
      return `first sound after ${Math.round(soundMs)} ms, ${(sound.length / 8000).toFixed(1)} s of speech`;
    } finally { tts.close(); }
  });
  await add('Listening (speech to text)', async () => {
    const stt = makeStt(plan, secrets);
    let failure = null;
    stt.on('error', (e) => { failure = e; });
    try {
      await stt.open();
      if (!sound) return 'connected; not tested with speech because the voice did not work';
      // The voice's own sentence is played to the listener, in real time as on a call.
      for (let i = 0; i < 50; i++) { stt.push(silence(20)); await wait(20); }
      const got = new Promise((r) => { stt.once('final', (e) => r({ text: e.text, at: performance.now() })); });
      stt.start('test', Buffer.alloc(0));
      const t0 = performance.now();
      for (let i = 0; i * 160 < sound.length; i++) { stt.push(sound.subarray(i * 160, i * 160 + 160)); const due = t0 + (i + 1) * 20 - performance.now(); if (due > 0) await wait(due); }
      const end = performance.now();
      stt.end('test');
      const r = await Promise.race([got, wait(6000)]);
      if (failure) throw failure;
      if (!r) throw new Error('no text came back.');
      if (!r.text?.trim()) throw new Error(`it is connected, but understood nothing. Said: "${SAMPLE[plan.language]}"`);
      finalMs = r.at - end;
      return `text after ${Math.round(finalMs)} ms. Said: "${SAMPLE[plan.language]}" Heard: "${r.text}"`;
    } finally { stt.close(); }
  });
  if (phraseMs !== null && soundMs !== null) return Math.round(Math.max(340, 120 + phraseMs + soundMs));
  return null;
}

async function voiceChecks(plan, secrets, add) {
  await add('Voice-to-voice', async () => {
    const call = { purpose: 'A short sound test.', role: 'test caller', onBehalfOf: 'Opscode', agentName: loadSettings().agentName, basis: 'own_number' };
    const { make, lines } = voiceMaker({ plan, secrets, call, log: () => {} });
    const s = new CallSession({ makeVoice: make, lines });
    let ms = 0;
    try {
      const t = performance.now();
      await s.connect();
      const connected = performance.now() - t;
      s.playout.start();
      const t1 = performance.now();
      const started = new Promise((r) => { s.playout.once('started', () => r(performance.now() - t1)); });
      s.voice.listenOnly = false;
      s.voice.say(lines.opening, {});
      ms = await Promise.race([started, wait(9000)]);
      if (!ms) throw new Error('the voice did not speak.');
      return `connected in ${Math.round(connected)} ms, spoke ${Math.round(ms)} ms after being asked`;
    } finally { s.playout.stop(); s.voice.close(); }
  });
  return null;
}

export async function runChecks({ part = 'all' } = {}, { onProgress = () => {} } = {}) {
  const settings = loadSettings();
  const secrets = loadSecrets();
  const clean = scrubber(secrets);
  const plan = resolvePlan(settings, secrets);
  const phone = resolveCarrier(settings, secrets);
  const checks = [];
  const add = async (name, fn) => {
    onProgress({ message: `Testing: ${name}` });
    try { checks.push({ name, ok: true, detail: clean(await fn()) }); } catch (e) { checks.push({ name, ok: false, detail: clean(e.message) }); }
  };
  let expected = null;
  if (part !== 'phone') {
    if (!plan.ok) checks.push({ name: 'Voice', ok: false, detail: `Missing: ${plan.missing.join('; ')}.` });
    else expected = plan.engine === 'pipeline' ? await pipelineChecks(plan, secrets, add) : await voiceChecks(plan, secrets, add);
  }
  if (part !== 'voice') {
    if (!phone.ok) checks.push({ name: `Phone company (${phone.name})`, ok: false, detail: `Missing: ${phone.missing.join('; ')}.` });
    else await add(`Phone company (${phone.name})`, async () => { await makeCarrier(settings, secrets).check(); return 'the account details are accepted'; });
    if (settings.tunnel !== 'own') { const p = findProgram(settings.tunnel); checks.push({ name: 'Phone connection', ok: !!p, detail: p ? `${settings.tunnel} is installed` : `${settings.tunnel} is not installed on this laptop` }); }
  }
  let verdict = '';
  if (expected) verdict = `Expected time until the agent answers: about ${(expected / 1000).toFixed(1)} s, plus the phone network.${expected > 1200 ? ' That is too slow for a natural conversation. Try voice-to-voice with an OpenAI key, or Sarvam with Claude Haiku.' : ''}`;
  const good = checks.every((c) => c.ok);
  return { ok: good, text: [...checks.map((c) => `${c.ok ? 'OK' : 'PROBLEM'}  ${c.name}: ${c.detail}`), verdict].filter(Boolean).join('\n'), data: { checks, verdict, expectedMs: expected } };
}

/** The user's ElevenLabs voices, to choose from in the settings. */
export async function elevenVoices() {
  const key = loadSecrets().elevenlabs;
  if (!key) return { ok: false, text: 'Save an ElevenLabs key first.' };
  const base = (endpoints().elevenlabs || 'https://api.elevenlabs.io').replace(/^ws/, 'http');
  const r = await fetch(`${base}/v1/voices`, { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(12_000) }).catch(() => null);
  if (!r) return { ok: false, text: 'ElevenLabs cannot be reached.' };
  if (!r.ok) return { ok: false, text: r.status === 401 ? 'ElevenLabs did not accept the key.' : `ElevenLabs answered ${r.status}.` };
  const voices = ((await r.json()).voices || []).map((v) => ({ id: v.voice_id, label: v.name, gender: v.labels?.gender === 'male' ? 'male' : 'female', accent: v.labels?.accent || '' }));
  return { ok: true, text: `${voices.length} voices`, data: { voices } };
}
