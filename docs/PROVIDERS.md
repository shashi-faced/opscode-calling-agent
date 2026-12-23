# Providers: what each one offers today

Read from the providers' own pages on 24 December 2026. "Verified live" stays **no** until a real key has been used.

## Which key gives what

| Your keys | What the agent uses | Comment |
|---|---|---|
| OpenAI | GPT-Live voice-to-voice | Simplest and most natural turn-taking |
| Claude + Sarvam | Sarvam listens, Claude thinks, Sarvam speaks | Cheapest; Indian voices; hosted in India |
| Claude + ElevenLabs | ElevenLabs listens, Claude thinks, ElevenLabs speaks | Most expressive voices |
| Claude + OpenAI | OpenAI listens, Claude thinks, OpenAI speaks | Works, but voice-to-voice on the same key is better |
| OpenAI + Sarvam or ElevenLabs | Pipeline with that voice | If you prefer that voice to OpenAI's |
| Claude only | **Cannot call** | Claude has no speech input or output |

## Voice-to-voice

### OpenAI GPT-Live, `gpt-live-1.2`
- `wss://api.openai.com/v1/live/sessions`, first message `session.start`, then wait for `session.started`.
- Audio `{"type":"audio/pcmu","rate":8000}` in and out: exactly what the carrier sends.
- Listens while speaking; `speech_eagerness` low, medium or high.
- Voices used here: `nira` (Hindi), `aabha` (Indian English), `marin` (default).
- $0.05 a minute, billed per second. Backend work is billed separately; we use client delegation only as the "please hang up" signal, so there is none.
- `gpt-live-1` closes on 1 June 2027. Not used.
- Docs: [Live](https://developers.openai.com/api/docs/guides/live), [sessions](https://developers.openai.com/api/docs/guides/live-conversations), [WebSocket](https://developers.openai.com/api/docs/guides/voice-websockets)

### OpenAI Realtime, `gpt-realtime-2.1` (fallback)
- `wss://api.openai.com/v1/realtime?model=…`, `session.update` with `type: "realtime"`.
- `audio/pcmu` in and out; `semantic_vad` decides turns; we clear the carrier's buffer and send `conversation.item.truncate` on interruption.
- $32 / $64 per million audio tokens in / out; the `-mini` model is $10 / $20.
- Docs: [conversations](https://developers.openai.com/api/docs/guides/realtime-conversations), [turn detection](https://developers.openai.com/api/docs/guides/realtime-vad)

### Claude
No speech model or endpoint appears in Anthropic's [model overview](https://platform.claude.com/docs/en/about-claude/models/overview) or [feature list](https://platform.claude.com/docs/en/build-with-claude/overview). Claude is used through the Messages API as the text brain.

### ElevenLabs Realtime v1 Mini
Speech-to-speech at $0.08 a minute plus model use. ElevenLabs quotes 620 ms to first audio. Not used: dearer than GPT-Live without an advantage for us.

## Speech-to-text

| | Sarvam `saaras:v4` | ElevenLabs `scribe_v3_live` | OpenAI `gpt-live-transcribe` |
|---|---|---|---|
| Address | `wss://api.sarvam.ai/speech-to-text-realtime/ws` | `wss://api.elevenlabs.io/v1/speech-to-text/realtime` | `wss://api.openai.com/v1/realtime?intent=transcription` |
| Phone audio directly | yes, `mulaw` 8000 | yes, `ulaw_8000` | yes, `audio/pcmu` |
| Partial words | yes, `stream_type=fast` | yes, each with a turn probability | yes, `delay` setting |
| Who ends the turn | we do (`endpointing=manual`) | its turn prediction, plus us | we do (`commit`) |
| Hindi, English, mixed | 23 languages, auto detect | 90+ languages | yes, `languages` hint |
| Price | ₹0.49/min | $0.22/hour | $0.017/min |

Mixed speech: Sarvam's `codemix` output applies only to the final text, not to partials. Our head start compares partial with final, so we use `transcribe`, where both are written the same way. Claude and GPT read Devanagari-written English words without trouble.

`whisper-1` and the `gpt-4o-transcribe` family close on 26 February 2027. Not used.

## Text models

| Model | Price per million tokens in / out | Setting used |
|---|---|---|
| `claude-haiku-5-5` (default for Claude) | $0.10 / $0.50 | thinking off, effort low |
| `claude-sonnet-5-6` | $2 / $10 | effort low; thinking cannot be turned off |
| `claude-opus-5-6` | $4 / $20 | effort low; thinking cannot be turned off |
| `gpt-6-luna` (default for OpenAI) | $0.10 / $0.50 | reasoning none |

**Why not the strongest model by default?** Sonnet 5.6 and Opus 5.6 may think before the first word, which on a phone is silence. They can be selected for difficult conversations.

## Text-to-speech

| | Sarvam `bulbul:v4-flash` | ElevenLabs `eleven_v4_turbo` | ElevenLabs `eleven_flash_v2_5` | OpenAI `gpt-realtime-2.1-mini` reading text | Piper (local) |
|---|---|---|---|---|---|
| Address | `wss://api.sarvam.ai/text-to-speech/ws` | `…/v1/text-to-dialogue/stream-input` | `…/v1/text-to-speech/{voice}/multi-stream-input` | Realtime socket | process on this laptop |
| Phone audio directly | `mulaw`, 8000 | `ulaw_8000` | `ulaw_8000` | `audio/pcmu` | converted here |
| Quoted model delay | not published | about 100 ms | about 100 ms | not published | about 50 to 150 ms |
| Hindi / Hinglish | yes; `enhi` voices for mixed speech | yes | yes | yes | separate Hindi and English voices |
| Price | ₹2 per 1,000 characters | $0.04 per 1,000 characters | $0.04 per 1,000 characters | audio tokens | free |
| Naturalness | made for Indian call use | most expressive | plainer | good | robotic |

**OpenAI's `tts-1`, `tts-1-hd` and `gpt-4o-mini-tts` shut down on 6 January 2027** ([notice](https://developers.openai.com/api/docs/deprecations)). OpenAI names `gpt-realtime-2.1-mini` as the replacement and warns that it may not read a text word for word. We compare its transcript with the text and log differences.

**Piper** needs a voice file (about 60 MB each) that is not on this laptop. The agent asks before downloading. It is the only choice with no voice key, and it does not reach the "real person" bar.

ElevenLabs v4 Turbo has no contexts to cancel on one socket, and neither has Sarvam. For both we keep two sockets open: one speaks; if it is interrupted it is dropped and the spare takes over.

## Verified live

| Provider | Message format from docs | Checked with a real key |
|---|---|---|
| All of the above | yes | **no**, waiting for your keys |
