// One scenario with all details: node sim/try.mjs <scenario> [setup] [seed]
import { simulate } from './call.mjs';
import { SCENARIOS, SCRIPT, REPLIES } from './scenarios.mjs';
const [name = 'conversation', setup = 'sarvam+claude', seed = '1'] = process.argv.slice(2);
const s = SCENARIOS[name];
const r = await simulate({ setup, script: SCRIPT, replies: REPLIES, seed: Number(seed), act: s.act, options: s.options, trouble: s.trouble });
for (const l of r.logs) console.log(JSON.stringify(l));
for (const t of r.result.transcript) console.log(`${String(t.at).padStart(6)} ${t.who}${t.interrupted ? ' [cut]' : ''}${t.backchannel ? ' [bc]' : ''}: ${t.text}`);
for (const t of r.result.turns) console.log(JSON.stringify(t));
console.log({ ...r.result, transcript: undefined, turns: undefined });
console.log('ear', r.person.turns, 'stops', r.person.stops, 'clears', r.person.clears, 'http connections', r.stats.connections, 'llm', r.stats.llmRequests);
try { s.check(r); console.log('PASS'); } catch (e) { console.log('FAIL', e.message); }
process.exit(0);
