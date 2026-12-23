// One phone call, in its own background process. Order matters: everything that can fail for free is tried
// before the phone company is asked to dial.
import path from 'node:path';
import { loadSettings, loadSecrets, resolvePlan, resolveCarrier, scrubber } from './settings.mjs';
import { getCall, updateCall, addLog, writeTranscript, addDoNotCall, callDir, listCalls, doNotCallList } from './calls.mjs';
import { makeCarrier, makeLlm, endpoints } from './build.mjs';
import { connectCall } from './connect.mjs';
import { MediaServer, ControlServer } from './server.mjs';
import { openTunnel, checkTunnel } from './tunnel.mjs';
import { Recorder } from './recorder.mjs';
import { hoursProblem, historyProblem } from './guard/policy.mjs';
import { summaryPrompt } from './engine/prompts.mjs';
import { mask } from './guard/speech.mjs';

export async function summarise({ plan, secrets, call, transcript }) {
  const spoken = transcript.filter((t) => !t.backchannel);
  if (!spoken.some((t) => t.who === 'person')) return null;
  const llm = makeLlm(plan, secrets);
  try {
    const text = spoken.map((t) => `${t.who === 'agent' ? 'AI assistant' : 'Person'}: ${t.text}${t.interrupted ? ' (interrupted)' : ''}`).join('\n').slice(0, 60_000);
    const r = await llm.stream({ system: summaryPrompt(call), messages: [{ role: 'user', content: `<transcript>\n${text}\n</transcript>` }], maxTokens: 500, signal: AbortSignal.timeout(30_000) });
    return mask(r.text.trim()) || null;
  } finally { llm.close(); }
}

export async function runCall(id) {
  const call = getCall(id);
  const settings = { ...loadSettings(), language: call.language }; // as shown on the card
  const secrets = loadSecrets();
  const clean = scrubber(secrets);
  const t0 = Date.now();
  const log = (event, data = {}) => { try { addLog(id, JSON.parse(clean(JSON.stringify({ at: Date.now() - t0, event, ...data })))); } catch { /* logging never stops a call */ } };
  const save = (patch) => updateCall(id, patch);
  const state = { stop: false };
  let server; let control; let tunnel; let session; let carrier; let carrierCallId; let recorder; let finished = false;

  const cleanup = () => { server?.close(); control?.close(); tunnel?.close(); };
  const fail = (error, outcome = 'failed') => {
    if (finished) return;
    finished = true;
    log('failed', { error: String(error) });
    session?.finish('error', 'agent');
    save({ status: 'failed', outcome, error: clean(mask(String(error))), endedAt: Date.now() });
  };
  const hangUp = () => {
    state.stop = true;
    if (session?.state && !['connecting', 'ready', 'ended'].includes(session.state)) session.hangUp();
    else state.cancel?.();
  };
  process.on('SIGTERM', hangUp);
  process.on('SIGINT', hangUp);

  try {
    save({ status: 'preparing', pid: process.pid });
    let plan = resolvePlan(settings, secrets);
    const phone = resolveCarrier(settings, secrets);
    if (!plan.ok) throw new Error(`Missing: ${plan.missing.join('; ')}.`);
    if (!phone.ok) throw new Error(`Missing: ${phone.missing.join('; ')}.`);

    control = new ControlServer({ onHangUp: hangUp, getState: () => getCall(id) });
    save({ control: await control.start(), engine: plan.summary });

    // 1. AI and voice
    const voice = await connectCall({ plan, secrets, call, log, options: { maxMs: call.maxMinutes * 60_000 }, onSession: (s) => { session = s; } });
    const warnings = [];
    if (voice.note) { plan = voice.plan; warnings.push(voice.note); save({ engine: plan.summary, warning: voice.note }); }
    log('voice_ready');

    // 2. a way for the phone company to reach us
    carrier = makeCarrier(settings, secrets);
    server = new MediaServer({ carrier, log });
    const port = await server.start(settings.tunnel === 'own' ? settings.localPort : 0);
    // The stand-in phone company of the tests runs on this laptop and needs no tunnel.
    tunnel = endpoints().carrier ? { url: `http://127.0.0.1:${port}`, close() {} } : await openTunnel({ kind: settings.tunnel, port, publicUrl: settings.publicUrl });
    server.publicBase = tunnel.url;
    const roundTrip = await checkTunnel(server.url('ping'), server.token.slice(0, 8), { firstWaitMs: settings.tunnel === 'cloudflared' && !endpoints().carrier ? 2500 : 0 });
    log('tunnel_ready', { roundTrip });
    if (roundTrip > 250) warnings.push(`The way from the phone company to this laptop is slow (${roundTrip} ms). Replies will feel later than usual.`);
    save({ tunnelMs: roundTrip, warning: warnings.join(' ') || undefined });

    // 3. the last check of the rules, then dial
    const no = hoursProblem({ basis: call.basis }) || historyProblem({ e164: call.number, calls: listCalls(), doNotCall: doNotCallList() });
    if (no) throw new Error(no);
    if (voice.earlyError()) throw voice.earlyError();
    if (state.stop) { finished = true; save({ status: 'cancelled', outcome: 'stopped', endedAt: Date.now() }); return; }

    const answered = new Promise((resolve) => { server.once('stream', (s) => resolve({ stream: s })); });
    const ended = new Promise((resolve) => {
      server.on('status', (s) => {
        log('carrier_status', { state: s.state, outcome: s.outcome });
        if (s.state === 'ringing') save({ status: 'ringing' });
        if (s.cost || s.billedSeconds) save({ carrierCost: s.cost, billedSeconds: s.billedSeconds });
        if (s.state === 'ended') resolve({ ended: s });
      });
    });
    const cancelled = new Promise((resolve) => { state.cancel = () => resolve({ cancelled: true }); });
    const ringSeconds = 40;
    const timeout = new Promise((resolve) => { setTimeout(() => resolve({ timeout: true }), (ringSeconds + 20) * 1000).unref(); });

    save({ status: 'dialling', dialledAt: Date.now() });
    ({ callId: carrierCallId } = await carrier.placeCall({ to: call.number, answerUrl: server.url('answer'), streamUrl: server.streamUrl, statusUrl: server.url('status'), maxSeconds: Math.round(call.maxMinutes * 60 + 30), ringSeconds }));
    save({ carrierCallId });
    log('dialling');
    // Pressed "Hang up" while the request was on its way: the phone must not keep ringing.
    const first = state.stop ? { cancelled: true } : await Promise.race([answered, ended, cancelled, timeout]);

    if (first.cancelled || first.timeout) {
      await carrier.hangup(carrierCallId).catch((e) => log('hangup_failed', { error: e.message }));
      finished = true;
      save({ status: 'ended', outcome: first.cancelled ? 'stopped' : 'no_answer', reason: first.cancelled ? 'You stopped the call.' : 'Nobody answered.', endedAt: Date.now() });
      return;
    }
    if (first.ended) {
      finished = true;
      const failed = first.ended.outcome === 'failed';
      save({ status: failed ? 'failed' : 'ended', outcome: first.ended.outcome || 'no_answer', ...(failed ? { error: first.ended.reason } : { reason: first.ended.reason || 'The call was not answered.' }), endedAt: Date.now() });
      return;
    }

    // 4. the conversation
    const { stream } = first;
    save({ status: 'talking', answeredAt: Date.now() });
    if (call.recording) {
      recorder = new Recorder();
      stream.on('audio', (b) => recorder.person(b));
      const { sendAudio, clear } = stream;
      stream.sendAudio = (b) => { recorder.agent(b); sendAudio.call(stream, b); };
      stream.clear = () => { recorder.cleared(); clear.call(stream); };
    }
    const writeAll = () => writeTranscript(id, session.transcript);
    session.on('transcript', writeAll);
    session.on('transcript_changed', writeAll);
    session.on('do_not_call', () => addDoNotCall(call.number, 'Asked during a call'));
    session.on('turn', (m) => { log('turn', m); save({ latency: session.metrics.summary() }); });
    const result = await session.run(stream);

    // 5. hang up and tidy up
    stream.close();
    await carrier.hangup(carrierCallId).catch((e) => log('hangup_failed', { error: e.message }));
    finished = true;
    writeAll();
    save({ status: 'ended', outcome: result.outcome, endedBy: result.endedBy, durationMs: result.durationMs, latency: result.latency, turns: result.turns, doNotCall: result.doNotCall, endedAt: Date.now(), summaryPending: true, ...(result.error ? { error: clean(mask(result.error)) } : {}) });
    if (recorder) { recorder.save(path.join(callDir(id), 'recording.wav')); save({ recording: path.join(callDir(id), 'recording.wav') }); }
    const summary = await summarise({ plan, secrets, call, transcript: result.transcript }).catch((e) => { log('summary_failed', { error: e.message }); return null; });
    // The bill arrives a moment after hanging up.
    if (!getCall(id).billedSeconds) await Promise.race([ended, new Promise((r) => { setTimeout(r, 3000); })]);
    save({ summary, summaryPending: false });
  } catch (e) {
    if (carrierCallId) await carrier.hangup(carrierCallId).catch(() => {});
    fail(e.message);
  } finally {
    cleanup();
    setTimeout(() => process.exit(0), 300);
  }
}
