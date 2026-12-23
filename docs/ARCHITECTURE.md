# Architecture

## The parts

```
Opscode app                       this package                                    outside
-----------                       ------------                                    -------
chat model ── call_prepare ─────► tools.mjs ─► calls.mjs (record: waiting)
call card  ── "Call now" ───────► call_confirm ─► starts runner.mjs (background)
                                                     │
                                  1 open AI/voice ───┼──────────────────────────► providers
                                  2 media server + tunnel ◄──────────────────────  carrier
                                  3 ask the carrier to dial ─────────────────────► carrier ─► phone
                                                     │
                                  CallSession ◄── 20 ms µ-law frames ──► stream adapter
                                     ├ VoiceDetector     who is speaking
                                     ├ Playout           what is being heard
                                     ├ Voice             GPT-Live │ Realtime │ Pipeline
                                     └ metrics, transcript, safeguards
call card  ◄── call.json, transcript.jsonl ──┘
```

Tools in Opscode are short-lived processes. A call is not, so it runs in its own background process and leaves its state in `~/.opscode/calling-agent/calls/<id>/`. The card reads that. **Hang up** goes to a small local control port.

## Files

| Path | Job |
|---|---|
| `bin/calling-agent.mjs` | command line: `agent-manifest`, `tools`, `tool`, `doctor`, `talk`, `sim`, `run-call` |
| `src/tools.mjs` | tools the chat model sees, and separate app-only actions |
| `src/choices.mjs` | the models and voices that can be chosen |
| `src/settings.mjs` | choices and keys; decides which engine the keys allow, in plain words |
| `src/calls.mjs` | call records, one-at-a-time lock, history limits |
| `src/runner.mjs` | the background process for one call |
| `src/build.mjs`, `src/connect.mjs` | build the chosen engine and open it; fall back when a key cannot use GPT-Live |
| `src/check.mjs` | "Test my setup" |
| `src/recorder.mjs` | optional recording, two channels |
| `src/store.mjs` | folders and files readable only by you |
| `src/http.mjs`, `src/socket.mjs` | connections that stay open; errors in plain words |
| `src/server.mjs` | carrier-facing HTTP and WebSocket server; separate control port |
| `src/tunnel.mjs` | cloudflared, ngrok or your own address |
| `src/audio/` | µ-law, resampling, voice detection, WAV |
| `src/engine/session.mjs` | one conversation: silence, limits, goodbye, voicemail, safeguards |
| `src/engine/playout.mjs` | paced playback; knows what was heard |
| `src/engine/pipeline.mjs` | listen, think, speak, overlapped |
| `src/engine/phrases.mjs` | first-phrase splitting, end-of-turn rules, "haan" detection |
| `src/engine/prompts.mjs` | instructions, opening line and fixed sentences in three languages |
| `src/voice/` | GPT-Live and Realtime |
| `src/stt/`, `src/llm/`, `src/tts/` | pipeline adapters |
| `src/telephony/` | Plivo, Twilio, Exotel |
| `src/guard/` | numbers, prompts, hours, speech filter, masking |
| `src/talk/` | microphone page |
| `sim/` | stand-in providers and carrier, scenarios, report |

## Interfaces

**Stream** (carrier or browser): emits `audio(µ-law)`, `mark(name)`, `dtmf`, `closed`; has `sendAudio(µ-law)`, `mark(name)`, `clear()`, `close()`. Everything inside the engine is µ-law, 8 kHz, one channel.

**Voice** (any engine): `connect()`, `pushAudio(frame, vad)`, `greet(text)`, `say(text)`, `instruct(text)`, `interrupted(heard)`, `close()`. Emits `audio`, `reply_done`, `user_text`, `agent_text`, `flush`, `end_call`, `metric`, `error`.

**Stt**: `open()`, `speechStart(preroll)`, `push(frame)`, `speechEnd()`, `close()`. Emits `partial`, `final`.

**Llm**: `stream({system, messages, signal, onText})`, `warm()`.

**Tts**: `open()`, `begin(id)`, `text(id, phrase)`, `end(id)`, `cancel(id)`, `close()`. Emits `audio(id, µ-law)`, `done(id)`.

**Carrier**: `placeCall()`, `hangup()`, `answer()`, `verifyHttp()`, `verifyWs()`, `parseStatus()`, `stream(ws)`.

## One turn in the pipeline

```
person speaking ──────────┤ silence
frames ► STT ► partials   │
                          ├─ 80 ms   pause: draft reply starts from the partial text
                          ├─ 200 ms  STT told to finish
                          │          model ► phrase splitter ► TTS ► held audio
                          ├─ 320+ ms turn confirmed (rules above)
                          │          same words?  yes ► release held audio
                          │                       no  ► new draft from the final text
                          └─► first frame to the phone
person speaks again before release ► draft thrown away, words are joined
```

## Interruption

1. Voice for 160 ms while the agent is speaking (1.2 s during the opening line, so a second "hello?" does not cut off who is calling): playback **pauses**, the carrier's buffer is cleared. The person hears silence at once.
2. Then one of:
   - under 700 ms and only "haan / hmm / ok / ji", or no words at all: playback **resumes** from the word where it stopped.
   - otherwise: the reply is **cancelled**. The heard part is worked out from what was played, and the model's history keeps only that, marked as interrupted.

GPT-Live decides for itself whether it was interrupted. We silence the phone after 180 ms of speech and play the rest if the sound was short or the model carries on. The Realtime fallback uses OpenAI's own detection.

## Nothing is charged unless it can work

Order in the background process: open voice engine → start server → open tunnel → fetch our own address from outside → check hours and do-not-call list once more → dial. A failure before the last step costs nothing at the carrier.

## Keys

`~/.opscode/calling-agent/settings/secrets.json`, readable only by you (0600, folder 0700). The app writes new keys to a private file that the package reads and deletes, so they never appear in the process list. `settings_get` returns only "saved" or "not saved". Every log line passes a mask that knows the saved keys. The chat model has no tool that reads or writes keys.

## Who can dial

Only the **Call now** button, through `call_confirm`, which is not in the tool list the chat model gets. The agent's manifest allows just two of the app's general tools (asking a question, the to-do list), because an empty list would mean all of them, including a terminal. Any *other* agent to which you give terminal access could in principle run this package's command line, as it could run anything else on your computer; the limits on numbers, hours, daily calls and content still apply then.
