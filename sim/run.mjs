// Simulated calls: every scenario, and a reply-time report. No phone, no key, no cost.
//   node sim/run.mjs                 everything (about a minute)
//   node sim/run.mjs --only pause    one scenario; --setup gpt-live   one setup; --runs 3  conversations per setup
import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { simulate, SETUPS } from './call.mjs';
import { SCENARIOS, SCRIPT, REPLIES } from './scenarios.mjs';
import { median, percentile } from '../src/engine/metrics.mjs';
import { TIMES } from './providers.mjs';

const me = fileURLToPath(import.meta.url);
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };

export async function runJob({ name, setup, seed }) {
  const s = SCENARIOS[name];
  const out = { name, setup, seed, title: s.title, ok: false };
  try {
    const r = await simulate({ setup, script: SCRIPT, replies: REPLIES, seed, act: s.act, options: s.options, trouble: s.trouble, phonePlan: s.phonePlan });
    Object.assign(out, { ear: r.person.turns.map((t) => t.earMs), stops: r.person.stops, server: r.result?.turns?.map((t) => t.replyMs) || [], headStart: r.result?.turns?.filter((t) => t.headStart).length || 0, fillers: r.result?.turns?.filter((t) => t.filler).length || 0, transcript: r.result?.transcript, warnings: r.logs.filter((l) => /missing|warning|no_free|failed/.test(l.event)).map((l) => l.event) });
    s.check(r);
    out.ok = true;
  } catch (e) { out.error = e.message.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 4).join(' '); }
  return out;
}

if (process.send) {
  process.on('message', async (jobs) => {
    const h = monitorEventLoopDelay({ resolution: 5 });
    h.enable();
    const results = await Promise.all(jobs.map(async (j, i) => { await new Promise((r) => { setTimeout(r, i * 40); }); return runJob(j); }));
    process.send({ results, lag: h.percentile(99) / 1e6 }, () => process.exit(0));
  });
} else {
  const only = arg('only'); const oneSetup = arg('setup'); const runs = Number(arg('runs', 8));
  const jobs = [];
  const main = 'sarvam+claude';
  for (const name of Object.keys(SCENARIOS)) if ((!only || only === name) && (!oneSetup || oneSetup === main) && name !== 'conversation') jobs.push({ name, setup: main, seed: 7 });
  // The behaviours that depend on the engine are repeated with the others.
  const elsewhere = { 'gpt-live': ['interruption', 'backchannel', 'noise', 'donotcall', 'hangup', 'voicemail'], 'gpt-realtime': ['interruption', 'donotcall', 'hangup'], 'elevenlabs+claude': ['interruption', 'pause', 'backchannel'], 'elevenlabs-flash+claude': ['interruption', 'backchannel'], 'openai-steps': ['interruption', 'pause', 'backchannel'] };
  for (const [setup, names] of Object.entries(elsewhere)) for (const name of names) if ((!only || only === name) && (!oneSetup || oneSetup === setup)) jobs.push({ name, setup, seed: 7 });
  for (const setup of Object.keys(SETUPS)) if ((!only || only === 'conversation') && (!oneSetup || oneSetup === setup)) { const n = setup === main || setup === 'gpt-live' ? runs : Math.ceil(runs / 2); for (let i = 0; i < n; i++) jobs.push({ name: 'conversation', setup, seed: 100 + i }); }
  const workers = Math.min(4, Math.ceil(jobs.length / 4));
  const lots = Array.from({ length: workers }, (_, w) => jobs.filter((_j, i) => i % workers === w));
  const t0 = Date.now();
  const parts = await Promise.all(lots.map((lot) => new Promise((resolve, reject) => { const c = fork(me, [], { silent: false }); c.once('message', resolve); c.once('exit', (code) => { if (code) reject(new Error(`worker stopped (${code})`)); }); c.send(lot); })));
  const all = parts.flatMap((p) => p.results);
  const lag = Math.max(...parts.map((p) => p.lag));
  console.log(`${all.length} simulated calls in ${Math.round((Date.now() - t0) / 1000)} s\n`);
  for (const r of all.filter((x) => x.name !== 'conversation')) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.setup.padEnd(24)} ${r.title}${r.stops?.length ? ` (silent after ${r.stops[0]} ms)` : ''}${r.error ? `: ${r.error}` : ''}`);
  const rows = [];
  for (const setup of Object.keys(SETUPS)) {
    const rs = all.filter((x) => x.name === 'conversation' && x.setup === setup);
    if (!rs.length) continue;
    const bad = rs.filter((r) => !r.ok);
    // The answer to "hello?" is the prepared opening line, so it is left out of the reply times.
    const ear = rs.flatMap((r) => (r.ear || []).slice(1)); const srv = rs.flatMap((r) => r.server || []);
    const stops = all.filter((x) => x.setup === setup).flatMap((x) => x.stops || []);
    rows.push({ setup, calls: rs.length, turns: ear.length, earMedian: median(ear), earP95: percentile(ear, 95), earMax: Math.max(...ear), serverMedian: median(srv), serverP95: percentile(srv, 95), stop: median(stops), headStart: rs.reduce((n, r) => n + (r.headStart || 0), 0), fillers: rs.reduce((n, r) => n + (r.fillers || 0), 0), failed: bad.length });
    for (const b of bad) console.log(`FAIL ${setup} conversation (seed ${b.seed}): ${b.error}`);
  }
  const R = (x) => (Number.isFinite(x) ? Math.round(x) : '-');
  const table = ['| Setup | Calls | Replies | Median at the ear | 95% | Slowest | Median at the laptop | 95% | Silent after interruption |', '|---|---|---|---|---|---|---|---|---|', ...rows.map((r) => `| ${r.setup} | ${r.calls} | ${r.turns} | **${R(r.earMedian)} ms** | ${R(r.earP95)} ms | ${R(r.earMax)} ms | ${R(r.serverMedian)} ms | ${R(r.serverP95)} ms | ${R(r.stop)} ms |`)];
  console.log(`\n${table.join('\n')}\n`);
  const warn = [...new Set(all.flatMap((r) => (r.warnings || []).map((w) => `${r.setup}/${r.name}: ${w}`)))];
  if (warn.length) console.log(`Notes: ${warn.join(', ')}`);
  console.log(`Delay added by a busy computer: ${lag.toFixed(1)} ms (99%).`);
  const failed = all.filter((r) => !r.ok).length;
  if (!only && !oneSetup) {
    const dir = path.join(path.dirname(me), '..', 'reports');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'simulated-calls.json'), JSON.stringify({ at: new Date().toISOString(), kind: 'simulated', delays: TIMES, rows, lag, results: all }, null, 1));
    fs.writeFileSync(path.join(dir, 'simulated-calls.md'), `# Simulated calls\n\n${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. **Simulated**: stand-in services with assumed delays, no real provider and no real phone line.\n\n${table.join('\n')}\n\nAssumed delays (median / 95%), ms: ${Object.entries(TIMES).map(([k, v]) => `${k} ${v.join('/')}`).join(', ')}. Phone company to laptop: 30 ms each way.\n\nThe ear is where the pretend person listens; a real mobile network adds roughly 100 to 300 ms that is not simulated.\n\n## Behaviour\n\n${all.filter((x) => x.name !== 'conversation').map((r) => `- ${r.ok ? 'passed' : '**FAILED**'}: ${r.title} (${r.setup})${r.error ? `: ${r.error}` : ''}`).join('\n')}\n`);
    console.log('Report: reports/simulated-calls.md');
  }
  console.log(failed ? `${failed} FAILED` : 'All passed.');
  process.exit(failed ? 1 : 0);
}
