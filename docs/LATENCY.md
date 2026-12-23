# Latency: budget, targets and how they are met

## The number that matters

**From the last sound the person makes to the first sound of the reply.** People leave about 0.2 s between turns when talking to each other. Around 0.8 s still feels attentive. Beyond 1.5 s people say "hello?".

It is measured in two places:

- **At the media server** (this laptop): last voiced 20 ms frame in, to first reply frame out. Available on every call.
- **At the phone** (simulation only): when the pretend phone's owner stopped speaking, to when the reply starts playing in their ear.

## Targets

| Mode | Median | 95th percentile |
|---|---|---|
| Voice-to-voice | 700 ms | 1,100 ms |
| Pipeline | 800 ms | 1,300 ms |
| Stop talking when interrupted | 250 ms | 400 ms |

## Simulated result, 24 December 2026

52 simulated calls, all passed. **The providers' delays are assumptions** (listed in TESTING.md), so this shows what our own code adds, not how fast a real call will be. It contains 30 ms each way between the phone company and the laptop, but not the mobile network, which adds roughly 100 to 300 ms.

| Setup | Replies | Median at the ear | 95% | Slowest | Median at the laptop | 95% | Silent after an interruption |
|---|---|---|---|---|---|---|---|
| Sarvam + Claude | 30 | 850 ms | 1,156 ms | 1,198 ms | 779 ms | 1,084 ms | 199 ms |
| ElevenLabs v4 + Claude | 15 | 857 ms | 1,156 ms | 1,156 ms | 795 ms | 1,082 ms | 212 ms |
| ElevenLabs Flash + Claude | 15 | 862 ms | 1,156 ms | 1,156 ms | 795 ms | 1,085 ms | 198 ms |
| OpenAI, step by step | 15 | 861 ms | 1,161 ms | 1,161 ms | 796 ms | 1,085 ms | 182 ms |
| GPT-Live | 30 | 760 ms | 1,022 ms | 1,399 ms | 687 ms | 958 ms | 227 ms |
| GPT-Realtime mini (fallback) | 15 | 602 ms | 937 ms | 937 ms | 528 ms | 862 ms | 274 ms |

Against the targets: at the laptop all medians and slow cases are met. At the ear the slow cases are met, but the median misses by about 60 ms for the pipeline and for GPT-Live. Going silent when interrupted is met, except the fallback model (274 instead of 250 ms). A busy laptop added 6.6 ms (99% of frames).

If a real provider test misses the pipeline median by more than half (over 1.2 s), the agent's settings test says so and recommends another setup.

## Measured from this laptop, 24 December 2026

No key was used; these are plain connection times.

| Service | Round trip to where the work happens | Note |
|---|---|---|
| Sarvam | about 25 ms | India |
| ElevenLabs, India endpoint | about 28 ms | `api.in.residency.elevenlabs.io`; needs a plan with India residency |
| ElevenLabs, default endpoint | about 280 ms | United States |
| Claude | about 230 ms | United States |
| OpenAI | not visible without a key | the edge answers in 5 ms, the model is further away |
| Plivo | about 25 ms | India |
| Twilio | about 50 ms | nearest region offered for streams is not India |

Does a connection stay open between two replies? Asked without a key, so the answer is only "not allowed":

| | First request | Again at once | After 35 s of quiet |
|---|---|---|---|
| Claude | 521 ms | 273 ms | 308 ms |
| OpenAI | 516 ms | 417 ms | 1,415 ms (one sample; the same connection was used) |

So one connection lasts through a long sentence, and opening a new one would cost about 250 ms.

## Pipeline budget

Done in the obvious way (wait for silence, transcribe, wait for the whole answer, synthesise it, play) the stages add up:

    silence 700 + transcript 300 + Claude's full reply 1200 + voice 400 = 2,600 ms

Overlapping them:

| Stage | Time | Runs in parallel with |
|---|---|---|
| Notice a pause (energy detector, 20 ms frames) | 80 ms | |
| Partial transcript already there from streaming | 0 to 150 ms | the pause |
| Model's first words (short prompt, no thinking) | 350 to 550 ms | deciding whether the turn is over |
| First phrase complete (4 to 8 words) | 40 to 80 ms | same |
| Voice's first sound | 100 to 250 ms | same |
| **Ready to play** | **about 610 to 1,150 ms after the last sound** | |
| Turn confirmed as over | 320 to 480 ms | the work above |

The reply plays at whichever is later: "ready" or "turn confirmed". So the wait for silence costs almost nothing.

## The techniques

1. **Everything streams.** No stage waits for the previous one to finish.
2. **Head start (speculation).** After 80 ms of quiet, the reply is started from the partial transcript and its audio is held back. If the person continues, it is thrown away. If the final transcript says the same, the held audio plays at once. Only another spelling or a word without meaning ("ji", "hai", "please") may differ; for anything else the reply is redone. Cost: a few discarded replies, fractions of a paisa each on a small model.
3. **Smart end of turn.** Silence needed depends on the words:

   | What was said | Silence needed |
   |---|---|
   | A full question or sentence | 320 ms |
   | Short answer: "haan", "yes", "theek hai" | 340 ms |
   | Unclear | 480 ms |
   | Ends in "and", "lekin", "matlab", "um", or digits being read out | 1,000 ms |

   The transcriber is asked for its final text after 200 ms of quiet (ElevenLabs 280 ms), so it usually arrives while we are still waiting.
4. **First phrase, not first paragraph.** Speech starts at the first natural break after three words.
5. **Short spoken replies.** One or two sentences. Quicker to start and easier to interrupt.
6. **Warm connections.** Every socket is open and the prompt is cached before the phone rings. The opening line is already rendered. Node closes idle web connections after 4 seconds, which would cost a new connection (about 250 ms) after every long sentence; ours stay open for minutes. For the same reason a discarded draft is left to finish unheard instead of being cut off, which would close its connection.
7. **Phone audio end to end.** Providers are asked for 8 kHz µ-law, so nothing is converted on the way.
8. **Small playback lead.** At most 240 ms of audio is ahead at the carrier, so an interruption takes effect at once.
9. **Region.** Sarvam is in India. For Claude and OpenAI the distance is part of every reply; that is why only one trip per turn is allowed, with no tool calls while talking.
10. **A spare "hmm".** If nothing is ready 1,100 ms after the turn ended, a short "जी…" or "hmm…" rendered earlier plays, at most once in three turns. The report counts the real reply separately, so this cannot hide a slow setup.

## Voice-to-voice budget

GPT-Live decides by itself when to speak, so there is one stage: network there, model, network back. Phone audio passes through unchanged. Our share is under 10 ms per frame plus a 60 ms jitter cushion.

When the person speaks over it for 180 ms, the phone goes quiet at once. If it was only a short sound ("haan", a cough), or if the model carries on, the rest plays after all.

## What gets reported

For every turn: pause noticed, turn confirmed, final transcript, model's first word, first phrase, voice's first sound, first frame sent, whether the head start was used, whether a "hmm" played. Per call: median, 95th percentile and slowest. Stored in the call's folder and shown on the call card.
