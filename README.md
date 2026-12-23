# Opscode Calling Agent

Phones **one** number you confirm and holds a live spoken conversation in the role you describe, in Hindi, English or Hinglish. A package agent for the Opscode app.

**State:** all code paths work in simulated calls. No real provider and no real phone has been used yet. See [what has been measured](#measured).

## Start here

- First call, step by step: [docs/FIRST-CALL.md](docs/FIRST-CALL.md)
- The plan and the choices made: [docs/PLAN.md](docs/PLAN.md)
- [Architecture](docs/ARCHITECTURE.md) · [Latency](docs/LATENCY.md) · [Testing](docs/TESTING.md) · [AI and voice providers](docs/PROVIDERS.md) · [Phone companies](docs/TELEPHONY.md) · [Rules in India](docs/INDIA-RULES.md)

## Ways to talk

| | Hears | Thinks | Speaks |
|---|---|---|---|
| Voice-to-voice | OpenAI GPT-Live, one model for everything | | |
| Sarvam | Sarvam | Claude or OpenAI | Sarvam |
| ElevenLabs | ElevenLabs | Claude or OpenAI | ElevenLabs |
| Default, step by step | OpenAI | Claude or OpenAI | OpenAI |

Phone companies: Plivo (recommended), Twilio, Exotel.

## Commands

```bash
npm install
npm test            # unit tests and complete simulated calls, under a minute
npm run sim         # all scenarios and the reply-time report, about a minute
node bin/calling-agent.mjs doctor   # what is set up, what is missing
node bin/calling-agent.mjs talk     # talk to it with the microphone
node sim/browser.mjs                # tests the microphone page in a hidden Chrome
```

Node 20.18.1 or newer.

## Measured

**Simulated**, with stand-in services whose delays are assumptions (listed in [docs/TESTING.md](docs/TESTING.md)). From the end of the person's sentence to the first sound of the reply in their ear, without the mobile network:

| Setup | Median | 95% | Silent after an interruption |
|---|---|---|---|
| Claude + Sarvam | 850 ms | 1,156 ms | 199 ms |
| Claude + ElevenLabs | 857 ms | 1,156 ms | 212 ms |
| GPT-Live | 760 ms | 1,022 ms | 227 ms |

The medians at the ear miss the targets (800 ms and 700 ms) by about 60 ms; details in [docs/LATENCY.md](docs/LATENCY.md).

**Real:** only connection times from this laptop, without a key (docs/LATENCY.md). Voice quality, real provider speed and the phone line are not measured yet.

## Rules in the code

It says at the start that it is an AI assistant and for whom it calls, and never denies it. One number, typed by you and confirmed on the card. No lists, no advertising, no OTPs, PINs or card details, no posing as real people or organisations. 10:00 to 21:00 except to your own phone, at most 3 calls a day to a number, and "don't call me again" is remembered. Keys are typed into the agent's settings, stored in a file only you can read, and never logged.
