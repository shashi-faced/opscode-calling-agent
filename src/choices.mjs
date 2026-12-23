// The models and voices that can be chosen. Kept apart from the adapters so that the settings and the call card
// do not load a single network library: the card asks for the state every second during a call.
export const CLAUDE_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'];
export const OPENAI_MODELS = ['gpt-6-luna'];
export const REALTIME_MODELS = ['gpt-realtime-2.1', 'gpt-realtime-2.1-mini'];
export const ELEVEN_MODELS = ['eleven_v4_turbo', 'eleven_flash_v2_5'];
export const ELEVEN_DEFAULT_VOICE = '21m00Tcm4TlvDq8ikWAM'; // the voice used in ElevenLabs' own examples

// Persona names from Sarvam's voice page: <name>_<language>_<style>. "enhi" = mixed English and Hindi.
export const SARVAM_VOICES = [
  { id: 'simran_enhi_customer', label: 'Simran, Hinglish', gender: 'female', language: 'hinglish' },
  { id: 'ishita_enhi_customer', label: 'Ishita, Hinglish', gender: 'female', language: 'hinglish' },
  { id: 'shalini_enhi_customer', label: 'Shalini, Hinglish', gender: 'female', language: 'hinglish' },
  { id: 'sunny_enhi_customer', label: 'Sunny, Hinglish', gender: 'male', language: 'hinglish' },
  { id: 'aparna_hi_customer', label: 'Aparna, Hindi', gender: 'female', language: 'hindi' },
  { id: 'ritu_hi_customer', label: 'Ritu, Hindi', gender: 'female', language: 'hindi' },
  { id: 'shubh_hi_customer', label: 'Shubh, Hindi', gender: 'male', language: 'hindi' },
  { id: 'simran_en_customer', label: 'Simran, Indian English', gender: 'female', language: 'english' },
  { id: 'ishita_en_customer', label: 'Ishita, Indian English', gender: 'female', language: 'english' },
];

export const OPENAI_READER_VOICES = [
  { id: 'marin', label: 'Marin', gender: 'female' },
  { id: 'cedar', label: 'Cedar', gender: 'male' },
];

export const LIVE_VOICES = [
  { id: 'nira', label: 'Nira, Hindi', gender: 'female', language: 'hindi' },
  { id: 'aabha', label: 'Aabha, Indian English', gender: 'female', language: 'english' },
  { id: 'marin', label: 'Marin', gender: 'female' },
  { id: 'meridian', label: 'Meridian', gender: 'male' },
  { id: 'stone', label: 'Stone', gender: 'male' },
  { id: 'vesper', label: 'Vesper', gender: 'male' },
];
