// Choices and keys of this agent only. Choices are ordinary JSON; keys are in a separate file that only the
// user can read, and are never returned, printed or logged. The keys decide which way of talking is possible.
import fs from 'node:fs';
import path from 'node:path';
import { dir, home, readJson, writeJson } from './store.mjs';
import { CLAUDE_MODELS, ELEVEN_DEFAULT_VOICE, ELEVEN_MODELS, LIVE_VOICES, OPENAI_MODELS, OPENAI_READER_VOICES, REALTIME_MODELS, SARVAM_VOICES } from './choices.mjs';

export const SECRETS = {
  openai: 'OpenAI API key',
  anthropic: 'Claude API key',
  sarvam: 'Sarvam API key',
  elevenlabs: 'ElevenLabs API key',
  plivoAuthId: 'Plivo Auth ID',
  plivoAuthToken: 'Plivo Auth Token',
  twilioAccountSid: 'Twilio Account SID',
  twilioAuthToken: 'Twilio Auth Token',
  exotelSid: 'Exotel account SID',
  exotelApiKey: 'Exotel API key',
  exotelApiToken: 'Exotel API token',
};

const oneOf = (...v) => (x) => v.includes(x);
const text = (max) => (x) => typeof x === 'string' && x.length <= max;
const num = (lo, hi) => (x) => Number.isFinite(x) && x >= lo && x <= hi;
const FIELDS = {
  mode: ['auto', oneOf('auto', 'voice', 'pipeline')],
  voiceProvider: ['ask', oneOf('ask', 'default', 'elevenlabs', 'sarvam')],
  voiceModel: ['gpt-live-1.2', oneOf('gpt-live-1.2', ...REALTIME_MODELS)],
  llm: ['auto', oneOf('auto', 'claude', 'openai')],
  claudeModel: ['claude-haiku-5-5', oneOf(...CLAUDE_MODELS)],
  openaiModel: ['gpt-6-luna', oneOf(...OPENAI_MODELS)],
  stt: ['auto', oneOf('auto', 'sarvam', 'elevenlabs', 'openai')],
  elevenModel: ['eleven_v4_turbo', oneOf(...ELEVEN_MODELS)],
  liveVoice: ['', text(60)],
  openaiVoice: ['', text(60)],
  sarvamVoice: ['', text(60)],
  elevenVoice: ['', text(60)],
  elevenVoiceName: ['', text(80)],
  elevenGender: ['female', oneOf('female', 'male')],
  language: ['hinglish', oneOf('hinglish', 'hindi', 'english')],
  agentName: ['Asha', (x) => typeof x === 'string' && /^[\p{L}\p{M} .'-]{1,30}$/u.test(x)],
  onBehalfOf: ['', text(80)],
  carrier: ['plivo', oneOf('plivo', 'twilio', 'exotel')],
  callerId: ['', (x) => typeof x === 'string' && (x === '' || /^\+?[\d\s()-]{8,20}$/.test(x))],
  tunnel: ['cloudflared', oneOf('cloudflared', 'ngrok', 'own')],
  publicUrl: ['', (x) => typeof x === 'string' && (x === '' || /^https:\/\/[^\s/]+$/.test(x))],
  localPort: [8790, num(1024, 65535)],
  maxMinutes: [5, num(1, 20)],
  recording: [false, (x) => typeof x === 'boolean'],
  keepDays: [30, num(1, 365)],
  allowedCountries: [['91'], (x) => Array.isArray(x) && x.length <= 20 && x.every((c) => /^[1-9]\d{0,2}$/.test(String(c)))],
};
export const DEFAULTS = Object.fromEntries(Object.entries(FIELDS).map(([k, [d]]) => [k, d]));

const settingsFile = () => path.join(dir(), 'settings.json');
const secretsFile = () => path.join(dir('settings'), 'secrets.json');

export const loadSettings = () => ({ ...DEFAULTS, ...readJson(settingsFile(), {}) });
export const loadSecrets = () => readJson(secretsFile(), {});

/** Saves only known, valid values. Returns the list of problems. */
export function saveSettings(patch) {
  const problems = [];
  const next = readJson(settingsFile(), {});
  for (const [k, v] of Object.entries(patch || {})) {
    if (!FIELDS[k]) { problems.push(`Unknown setting: ${k}.`); continue; }
    if (!FIELDS[k][1](v)) { problems.push(`This value does not fit for ${k}.`); continue; }
    next[k] = typeof v === 'string' ? v.trim() : v;
  }
  if (!problems.length) writeJson(settingsFile(), next);
  return problems;
}

/** Empty = leave as it is. null = delete. */
export function saveSecrets(patch) {
  const next = loadSecrets();
  const problems = [];
  for (const [k, v] of Object.entries(patch || {})) {
    if (!SECRETS[k]) { problems.push('Unknown key name.'); continue; }
    if (v === null) { delete next[k]; continue; }
    const s = String(v ?? '').trim();
    if (!s) continue;
    if (/\s/.test(s) || s.length < 8 || s.length > 400) { problems.push(`${SECRETS[k]}: this does not look like a key.`); continue; }
    next[k] = s;
  }
  if (!problems.length) writeJson(secretsFile(), next);
  return problems;
}

/** The app hands over new keys in a private file, so that they never show up in the process list. */
export function takeSecretsFile(file) {
  const inbox = dir('inbox');
  const real = path.resolve(String(file));
  if (path.dirname(real) !== inbox) throw new Error('The key file must be in the agent\'s inbox folder.');
  try {
    const st = fs.lstatSync(real);
    if (!st.isFile() || st.size > 20_000) throw new Error('The key file cannot be used.');
    return JSON.parse(fs.readFileSync(real, 'utf8'));
  } finally { fs.rmSync(real, { force: true }); }
}

/** Replaces every saved key in a text by "[key]". For logs and error messages. */
export function scrubber(secrets = loadSecrets()) {
  const all = Object.values(secrets).filter((s) => typeof s === 'string' && s.length >= 8);
  return (s) => all.reduce((t, k) => t.split(k).join('[key]'), String(s));
}

const NAMES = { sarvam: 'Sarvam', elevenlabs: 'ElevenLabs', openai: 'OpenAI', claude: 'Claude' };
const voiceFor = (list, chosen, language) => list.find((v) => v.id === chosen) || list.find((v) => v.language === language) || list.find((v) => !v.language) || list[0];

/** Which engine will be used with these choices and keys, and what is missing. */
export function resolvePlan(settings = loadSettings(), secrets = loadSecrets()) {
  const s = settings;
  const has = { openai: !!secrets.openai, claude: !!secrets.anthropic, sarvam: !!secrets.sarvam, elevenlabs: !!secrets.elevenlabs };
  const missing = [];
  const notes = [];
  const provider = s.voiceProvider === 'ask' ? 'default' : s.voiceProvider;
  let mode = s.mode;
  if (provider === 'elevenlabs' || provider === 'sarvam') {
    if (mode === 'voice') notes.push(`${NAMES[provider]} speaks, so listening, thinking and speaking are separate steps. Voice-to-voice uses OpenAI's own voice.`);
    mode = 'pipeline';
  }
  if (mode === 'auto') mode = has.openai ? 'voice' : 'pipeline';

  const plan = { mode, needsVoiceChoice: s.voiceProvider === 'ask', missing, notes, language: s.language };
  if (mode === 'voice') {
    if (!has.openai) missing.push('an OpenAI API key (voice-to-voice works only with OpenAI)');
    plan.engine = s.voiceModel === 'gpt-live-1.2' ? 'live' : 'realtime';
    plan.model = s.voiceModel;
    const list = plan.engine === 'live' ? LIVE_VOICES : OPENAI_READER_VOICES;
    // Nira is OpenAI's Hindi voice; it is also the better choice for Hinglish.
    const v = voiceFor(list, plan.engine === 'live' ? s.liveVoice : s.openaiVoice, s.language === 'hinglish' ? 'hindi' : s.language);
    Object.assign(plan, { voice: v.id, gender: v.gender, summary: `Voice-to-voice with OpenAI ${s.voiceModel}, voice ${v.label}`, rupeesPerMinute: plan.engine === 'live' ? 4.5 : s.voiceModel.endsWith('mini') ? 3 : 9 });
    return { ...plan, ok: missing.length === 0 };
  }

  plan.engine = 'pipeline';
  const llm = s.llm === 'auto' ? (has.claude || !has.openai ? 'claude' : 'openai') : s.llm;
  if (!has[llm]) missing.push(llm === 'claude' ? (s.llm === 'auto' ? 'a Claude or OpenAI API key' : 'a Claude API key') : 'an OpenAI API key');
  const first = (...order) => order.find((p) => has[p]);
  let tts = provider === 'default' ? first('openai', 'sarvam', 'elevenlabs') : provider;
  let stt = s.stt === 'auto' ? (provider !== 'default' && has[provider] ? provider : first('sarvam', 'elevenlabs', 'openai')) : s.stt;
  if (tts && !has[tts]) missing.push(`a key for ${NAMES[tts]} (the voice you chose)`);
  if (stt && !has[stt]) missing.push(`a key for ${NAMES[stt]} (it listens)`);
  if (!stt && !tts) missing.push('a key for something that can hear and speak: Sarvam, ElevenLabs or OpenAI. Claude reads and writes text only');
  else if (!stt) missing.push('a key for something that can hear: Sarvam, ElevenLabs or OpenAI');
  if (provider === 'default' && tts && tts !== 'openai') notes.push(`There is no OpenAI key, so the default voice is ${NAMES[tts]}'s.`);
  let voice; let gender; let label;
  if (tts === 'sarvam') { const v = voiceFor(SARVAM_VOICES, s.sarvamVoice, s.language); ({ id: voice, gender, label } = v); }
  if (tts === 'openai') { const v = voiceFor(OPENAI_READER_VOICES, s.openaiVoice); ({ id: voice, gender, label } = v); }
  if (tts === 'elevenlabs') { voice = s.elevenVoice || ELEVEN_DEFAULT_VOICE; gender = s.elevenGender; label = s.elevenVoiceName || 'ElevenLabs example voice'; }
  const model = llm === 'claude' ? s.claudeModel : s.openaiModel;
  if (/sonnet|opus/.test(model)) notes.push('Sonnet and Opus may think before the first word, which is silence on the phone. Haiku answers faster.');
  const speak = { sarvam: 0.8, elevenlabs: 1.5, openai: 2 }[tts] || 0;
  const hear = { sarvam: 0.5, elevenlabs: 0.35, openai: 1.5 }[stt] || 0;
  Object.assign(plan, { stt, llm, model, tts, ttsModel: tts === 'elevenlabs' ? s.elevenModel : undefined, voice, gender, summary: `${NAMES[stt] || '?'} listens, ${llm === 'claude' ? 'Claude' : 'OpenAI'} (${model}) thinks, ${NAMES[tts] || '?'} speaks${label ? ` (${label})` : ''}`, rupeesPerMinute: Math.round((speak + hear + 0.1 + (/sonnet/.test(model) ? 0.8 : /opus/.test(model) ? 1.6 : 0)) * 10) / 10 });
  return { ...plan, ok: missing.length === 0 };
}

/** The same call when the key may not use GPT-Live: same gender, because the opening line depends on it, and never dearer. */
export function withoutLive(plan) {
  const v = OPENAI_READER_VOICES.find((x) => x.gender === plan.gender) || OPENAI_READER_VOICES[0];
  return { ...plan, engine: 'realtime', model: 'gpt-realtime-2.1-mini', voice: v.id, gender: v.gender, rupeesPerMinute: 3, summary: `Voice-to-voice with OpenAI gpt-realtime-2.1-mini, voice ${v.label}` };
}

const CARRIER = {
  plivo: { name: 'Plivo', keys: ['plivoAuthId', 'plivoAuthToken'], rupeesPerMinute: 0.38 },
  twilio: { name: 'Twilio', keys: ['twilioAccountSid', 'twilioAuthToken'], rupeesPerMinute: 4.9 },
  exotel: { name: 'Exotel', keys: ['exotelSid', 'exotelApiKey', 'exotelApiToken'], rupeesPerMinute: 1 },
};
export function resolveCarrier(settings = loadSettings(), secrets = loadSecrets()) {
  const c = CARRIER[settings.carrier];
  const missing = c.keys.filter((k) => !secrets[k]).map((k) => SECRETS[k]);
  if (!settings.callerId) missing.push(`your ${c.name} phone number`);
  return { id: settings.carrier, name: c.name, missing, ok: missing.length === 0, rupeesPerMinute: c.rupeesPerMinute };
}

/** For the settings page: which keys exist, never what they are. */
export function publicView() {
  const secrets = loadSecrets();
  return {
    settings: loadSettings(),
    saved: Object.fromEntries(Object.keys(SECRETS).map((k) => [k, !!secrets[k]])),
    plan: resolvePlan(),
    carrier: resolveCarrier(),
    choices: { liveVoices: LIVE_VOICES, openaiVoices: OPENAI_READER_VOICES, sarvamVoices: SARVAM_VOICES, claudeModels: CLAUDE_MODELS, openaiModels: OPENAI_MODELS, elevenModels: ELEVEN_MODELS, voiceModels: ['gpt-live-1.2', ...REALTIME_MODELS] },
    inbox: dir('inbox'),
    folder: home(),
  };
}
