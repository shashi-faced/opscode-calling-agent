# Testing

## Three levels, never mixed up

| Level | Needs | Proves | Does **not** prove |
|---|---|---|---|
| 1. Simulated | nothing | our code: turn-taking, interruption, delays we add, message formats as documented | how a voice sounds, a provider's true speed, a real phone line |
| 2. Live providers, laptop microphone | your AI/voice keys | voice quality, real provider speed, Hindi understanding | the phone line |
| 3. Real call | keys, carrier account, your number | everything | |

Reports always say which level produced a number.

## Level 1: simulated call

`npm run sim` (about a minute; the report goes to `reports/`) starts:

- **Stand-in providers**: local servers that speak the same messages as Sarvam, ElevenLabs, OpenAI and Claude. The real adapters connect to them; only the address differs. They answer with realistic, varied delays (seeded, so runs can be repeated).
- **A stand-in carrier**: accepts Plivo's call request, fetches the answer instructions, opens the audio connection, signs its requests, sends 20 ms frames in real time, buffers and plays what it receives, and honours `clearAudio`.
- **A pretend person** with a script, who speaks, pauses, interrupts, says "haan" over the agent, stays silent, or hangs up.

Synthetic speech is sound with a word rhythm; each sentence has its own pitch. The stand-in transcriber works out sentence and number of words from the audio it really receives, so lost or late sound shows up as wrong words. So the audio path and timing are real; recognition is not tested.

Delays used by the stand-ins:

| Stage | Median | Slow case (95%) |
|---|---|---|
| Partial words behind speech | 180 ms | 300 ms |
| Final transcript | 220 ms | 400 ms |
| Model's first word | 450 ms | 800 ms |
| Model's speed | 80 words a second | |
| Voice's first sound | 180 ms | 320 ms |
| Voice-to-voice reply | 550 ms | 850 ms |

These are assumptions from published figures plus the distances measured in LATENCY.md. They are replaced by measured values after the first live test.

Scenarios:

| Scenario | Passes when |
|---|---|
| Normal conversation | every turn answered once, in order, within target |
| Pause in the middle of a sentence | the agent does not cut in |
| Interruption | silent at the phone within 450 ms; unsaid text gone from the model's memory |
| "Haan" while the agent speaks | the agent carries on; nothing lost or repeated |
| Cough or bang | no reply to noise |
| Silence | asks twice, says goodbye, hangs up |
| Goodbye | goodbye fully heard, then hang up |
| Person hangs up mid-sentence | ends cleanly, everything closed |
| Voicemail | recognised, hangs up |
| Busy, no answer | reported, nothing left running |
| Time limit | wraps up and ends in time |
| "Don't call me again" | apology, hang up, number on the list |
| Asked "are you a robot?" | says yes |
| Provider dies mid-call | apologises if it can, ends, says why |

## Unit tests

`npm test` (under a minute): audio conversion, voice detection, playback and what was heard, phrase splitting, end-of-turn rules, number checks, prompt and speech filters, masking, settings and secret storage, signatures, call records, tool contract, each adapter against its stand-in. `test/call.test.mjs` goes the whole way the app does: settings, card, confirmation, background process, phone company, conversation, hang-up, summary.

## Level 2: talk mode

`node bin/calling-agent.mjs talk` or **Talk to it** in the agent's settings. A page opens in your browser and uses the laptop microphone with echo cancellation. Audio is reduced to phone quality on purpose, and goes through the same engine as a call. Each reply shows its delay. `node sim/browser.mjs` tests this page in a hidden Chrome with a sound file as microphone.

What to listen for: does it start quickly, does it stop when you interrupt, does Hindi sound right, does it wait when you think.

## Level 3: real call

Steps are in FIRST-CALL.md. First to your own phone, then to someone who agreed.

## Looking after the laptop

It overheats under load. The tests use no speech models; simulated calls mostly wait. `npm test` starts many short programs, two at a time, and still reaches 94 °C for a moment (33 s in all). All simulated calls together stay below 70 °C, so one real call is light work. The Opscode app build is the only heavy step and runs behind the temperature guard.
