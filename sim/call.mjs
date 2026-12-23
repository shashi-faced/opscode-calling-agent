// Runs one simulated call through the real code: settings → parts → media server → carrier adapter → session.
// Only the addresses differ from a real call.
import { DEFAULTS, resolvePlan } from '../src/settings.mjs';
import { voiceMaker } from '../src/build.mjs';
import { Plivo } from '../src/telephony/plivo.mjs';
import { MediaServer } from '../src/server.mjs';
import { CallSession } from '../src/engine/session.mjs';
import { startProviders, KEYS } from './providers.mjs';
import { startPhone, ACCOUNT } from './phone.mjs';

export const SETUPS = {
  'sarvam+claude': { settings: { voiceProvider: 'sarvam' }, keys: ['anthropic', 'sarvam'] },
  'elevenlabs+claude': { settings: { voiceProvider: 'elevenlabs' }, keys: ['anthropic', 'elevenlabs'] },
  'elevenlabs-flash+claude': { settings: { voiceProvider: 'elevenlabs', elevenModel: 'eleven_flash_v2_5' }, keys: ['anthropic', 'elevenlabs'] },
  'openai-steps': { settings: { voiceProvider: 'default', mode: 'pipeline', llm: 'openai' }, keys: ['openai'] },
  'gpt-live': { settings: { voiceProvider: 'default' }, keys: ['openai'] },
  'gpt-realtime': { settings: { voiceProvider: 'default', voiceModel: 'gpt-realtime-2.1' }, keys: ['openai'] },
};

export async function simulate({ setup = 'sarvam+claude', script, replies, act, seed = 1, options = {}, phonePlan, trouble, times, background, ringMs }) {
  const { settings, keys } = SETUPS[setup];
  const secrets = Object.fromEntries(keys.map((k) => [k, KEYS[k]]));
  const plan = resolvePlan({ ...DEFAULTS, ...settings }, secrets);
  if (!plan.ok) throw new Error(plan.missing.join('; '));
  const providers = await startProviders({ script, replies, seed, trouble, ...(times ? { times } : {}) });
  const phone = await startPhone({ script, act, plan: phonePlan, seed, background, ringMs });
  const logs = [];
  const t0 = performance.now();
  const log = (event, d) => logs.push({ at: Math.round(performance.now() - t0), event, ...d });
  const before = process.env.OPSCODE_CALLING_ENDPOINTS;
  process.env.OPSCODE_CALLING_ENDPOINTS = JSON.stringify(providers.endpoints);
  const call = { purpose: 'Ask whether the new water filter works well.', role: 'customer support', onBehalfOf: 'Sharma Filters', agentName: 'Asha', basis: 'existing_customer', facts: '', opening: '', recording: false };
  const { make, lines } = voiceMaker({ plan, secrets, call, log });
  const session = new CallSession({ makeVoice: make, lines, options, log });
  if (before === undefined) delete process.env.OPSCODE_CALLING_ENDPOINTS; else process.env.OPSCODE_CALLING_ENDPOINTS = before;
  const carrier = new Plivo({ authId: ACCOUNT.plivoAuthId, authToken: ACCOUNT.plivoAuthToken, from: '+918000000000', base: phone.base });
  const server = new MediaServer({ carrier, log });
  const done = () => { server.close(); providers.close(); phone.close(); };
  try {
    await session.connect();
    const port = await server.start(0);
    server.publicBase = `http://127.0.0.1:${port}`;
    const picked = new Promise((r) => { server.once('stream', (stream) => r({ stream })); });
    const ended = new Promise((r) => { server.on('status', (s) => { if (s.state === 'ended') r({ ended: s }); }); });
    await carrier.placeCall({ to: '+919800000000', answerUrl: server.url('answer'), statusUrl: server.url('status'), maxSeconds: 330 });
    const first = await Promise.race([picked, ended]);
    if (first.ended) { session.finish('stopped', 'agent'); return { status: first.ended, person: phone.person, logs, session }; }
    const result = await session.run(first.stream);
    first.stream.close();
    await carrier.hangup('call-1').catch(() => {});
    await Promise.race([phone.person.over, new Promise((r) => { setTimeout(r, 1000); })]);
    if (phone.person.error) throw phone.person.error;
    if (providers.stats.protocolError) throw new Error(`A stand-in service refused a message: ${providers.stats.protocolError}`);
    return { result, person: phone.person, stats: providers.stats, logs, lines, session };
  } finally { session.finish('stopped', 'agent'); done(); }
}
