// Turns the chosen plan into connected parts. Test runs point the parts at stand-in services through
// OPSCODE_CALLING_ENDPOINTS; nothing else can change where keys are sent.
import { Pipeline } from './engine/pipeline.mjs';
import { LANGUAGES, lines as fixedLines, systemPrompt } from './engine/prompts.mjs';
import { OpenAiLive } from './voice/openai-live.mjs';
import { OpenAiRealtime } from './voice/openai-realtime.mjs';
import { SarvamStt } from './stt/sarvam.mjs';
import { ElevenLabsStt } from './stt/elevenlabs.mjs';
import { OpenAiStt } from './stt/openai.mjs';
import { ClaudeLlm } from './llm/claude.mjs';
import { OpenAiLlm } from './llm/openai.mjs';
import { SarvamTts } from './tts/sarvam.mjs';
import { ElevenDialogueTts, ElevenFlashTts } from './tts/elevenlabs.mjs';
import { OpenAiTts } from './tts/openai.mjs';
import { Plivo } from './telephony/plivo.mjs';
import { Twilio } from './telephony/twilio.mjs';
import { Exotel } from './telephony/exotel.mjs';
import { BASIS } from './guard/policy.mjs';

export const endpoints = () => { try { return JSON.parse(process.env.OPSCODE_CALLING_ENDPOINTS || '{}'); } catch { return {}; } };

export function makeLlm(plan, secrets, ep = endpoints()) {
  const provider = plan.llm || 'openai';
  return provider === 'claude'
    ? new ClaudeLlm({ apiKey: secrets.anthropic, model: plan.model, ...(ep.claude ? { base: ep.claude } : {}) })
    : new OpenAiLlm({ apiKey: secrets.openai, model: plan.llm ? plan.model : 'gpt-6-luna', ...(ep.openaiHttp ? { base: ep.openaiHttp } : {}) });
}

export function makeStt(plan, secrets, { log, terms = [] } = {}, ep = endpoints()) {
  const l = LANGUAGES[plan.language];
  if (plan.stt === 'sarvam') return new SarvamStt({ apiKey: secrets.sarvam, language: l.code, keyterms: terms, log, ...(ep.sarvam ? { base: ep.sarvam } : {}) });
  if (plan.stt === 'elevenlabs') return new ElevenLabsStt({ apiKey: secrets.elevenlabs, language: l.iso, log, ...(ep.elevenlabs ? { base: ep.elevenlabs } : {}) });
  return new OpenAiStt({ apiKey: secrets.openai, languages: plan.language === 'english' ? ['en'] : ['hi', 'en'], keywords: terms, log, ...(ep.openai ? { base: ep.openai } : {}) });
}

export function makeTts(plan, secrets, { log } = {}, ep = endpoints()) {
  const l = LANGUAGES[plan.language];
  if (plan.tts === 'sarvam') return new SarvamTts({ apiKey: secrets.sarvam, voice: plan.voice, language: l.code, log, ...(ep.sarvam ? { base: ep.sarvam } : {}) });
  if (plan.tts === 'elevenlabs') {
    const C = plan.ttsModel === 'eleven_flash_v2_5' ? ElevenFlashTts : ElevenDialogueTts;
    return new C({ apiKey: secrets.elevenlabs, voice: plan.voice, language: l.iso, log, ...(ep.elevenlabs ? { base: ep.elevenlabs } : {}) });
  }
  return new OpenAiTts({ apiKey: secrets.openai, voice: plan.voice, languageLabel: l.label, log, ...(ep.openai ? { base: ep.openai } : {}) });
}

/** call: { purpose, role, onBehalfOf, facts, opening, basis, agentName, recording } */
export function voiceMaker({ plan, secrets, call, log }) {
  const lines = fixedLines({ language: plan.language, gender: plan.gender, agentName: call.agentName, onBehalfOf: call.onBehalfOf, opening: call.opening, recording: call.recording });
  const system = systemPrompt({ engine: plan.engine, language: plan.language, gender: plan.gender, agentName: call.agentName, onBehalfOf: call.onBehalfOf, role: call.role, purpose: call.purpose, facts: call.facts, basisText: BASIS[call.basis] });
  const ep = endpoints();
  const make = ({ playout, metrics, vad, onUserTurn }) => {
    const common = { playout, metrics, vad, system, lines, log };
    if (plan.engine === 'live') return new OpenAiLive({ ...common, apiKey: secrets.openai, model: plan.model, voice: plan.voice, ...(ep.openai ? { base: ep.openai } : {}) });
    if (plan.engine === 'realtime') return new OpenAiRealtime({ ...common, onUserTurn, apiKey: secrets.openai, model: plan.model, voice: plan.voice, ...(ep.openai ? { base: ep.openai } : {}) });
    const terms = [call.agentName, call.onBehalfOf].filter(Boolean);
    return new Pipeline({ ...common, onUserTurn, stt: makeStt(plan, secrets, { log, terms }, ep), llm: makeLlm(plan, secrets, ep), tts: makeTts(plan, secrets, { log }, ep) });
  };
  return { make, lines, system };
}

export function makeCarrier(settings, secrets, ep = endpoints()) {
  const base = ep.carrier ? { base: ep.carrier } : {};
  if (settings.carrier === 'twilio') return new Twilio({ accountSid: secrets.twilioAccountSid, authToken: secrets.twilioAuthToken, from: settings.callerId.replace(/[\s()-]/g, ''), ...base });
  if (settings.carrier === 'exotel') return new Exotel({ sid: secrets.exotelSid, apiKey: secrets.exotelApiKey, apiToken: secrets.exotelApiToken, from: settings.callerId.replace(/[\s()-]/g, ''), ...base });
  return new Plivo({ authId: secrets.plivoAuthId, authToken: secrets.plivoAuthToken, from: settings.callerId.replace(/[\s()-]/g, ''), ...base });
}
