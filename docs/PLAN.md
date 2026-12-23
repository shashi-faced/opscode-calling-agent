# Calling Agent: implementation plan

Written 24 December 2026, before any code, and updated the same day where building it led to a better choice (section 13). Prices, model names and rules were read from the providers' and TRAI's own pages on that date; sources are in [PROVIDERS.md](PROVIDERS.md), [TELEPHONY.md](TELEPHONY.md) and [INDIA-RULES.md](INDIA-RULES.md).

Companion documents: [ARCHITECTURE.md](ARCHITECTURE.md) (parts and data flow), [LATENCY.md](LATENCY.md) (budget and targets), [TESTING.md](TESTING.md) (what is simulated and what is real).

## 1. What we are building

You type a phone number and a prompt in Opscode, for example:

> Call 98xxxxxx10. You are customer support for Acme Water Purifiers. Ask if the new filter is working and offer a service visit this week.

The agent prepares the call and shows a card with the number, the role, who it is calling for, and the likely cost. You press **Call now**. It rings that one number, talks live in that role, and afterwards gives you the transcript, a short summary and the measured reply times.

The bar is "feels like talking to a person": a natural voice, a reply almost as soon as the other person stops, and it stops talking the moment they interrupt.

## 2. Can it be done well? Honest answer

**Yes, with the right providers.** Three facts decide it:

1. **OpenAI has a model made for this.** GPT-Live (`gpt-live-1.2`) listens and speaks at the same time, handles interruptions and "hmm / haan" by itself, accepts phone-quality audio directly, and costs $0.05 a minute. With an OpenAI key this is the first choice.
2. **Claude cannot do voice-to-voice.** Claude's API takes text and images and returns text. There is no speech endpoint. With a Claude key the agent uses the pipeline: speech-to-text, Claude, text-to-speech. **A Claude key alone is not enough**: something has to listen and speak. One Sarvam key (or one ElevenLabs key, or one OpenAI key) covers both.
3. **The pipeline can be quick enough, but only if it is designed for it.** Done step by step it takes 2 to 3 seconds and feels robotic. Done as described in LATENCY.md it should land under a second.

Where it can still disappoint:

- A real call adds delay we do not control: the mobile network and the carrier together typically add a few hundred milliseconds.
- The internet connection of this laptop is part of the call. Poor Wi-Fi means a poor call.
- Phone audio is narrow-band (8 kHz). Even the best voice sounds like a phone call, not like a studio.

The simulated tests can prove our own code is fast and handles turns properly. They **cannot** prove how a provider's voice sounds or how a real mobile call feels. Only your keys and a real call can.

## 3. Choices made

| Topic | Choice | Why |
|---|---|---|
| Voice-to-voice | OpenAI `gpt-live-1.2`; `gpt-realtime-2.1` if the key cannot use GPT-Live | Full duplex, takes µ-law 8 kHz, flat price |
| Pipeline listening | Sarvam `saaras:v4`, ElevenLabs `scribe_v3_live`, or OpenAI `gpt-live-transcribe` | All stream partial words. Sarvam is hosted in India |
| Pipeline brain | Claude `claude-haiku-5-5` or OpenAI `gpt-6-luna`; larger models selectable | The first words matter most on a call. Bigger models think before speaking and cannot be told not to |
| Pipeline voice | Sarvam `bulbul:v4-flash`, ElevenLabs `eleven_v4_turbo` (or `eleven_flash_v2_5`) | Built for real-time speech; both do Hindi and English |
| Default voice | The OpenAI voice from the same key; without an OpenAI key, the voice of whichever hearing/speaking key there is (Sarvam or ElevenLabs) | OpenAI's separate text-to-speech models shut down on 6 January 2027, so nothing is built on them |
| Carrier | **Plivo** recommended; Twilio and Exotel adapters | Indian numbers, individual KYC, ₹0.38/min with audio streaming included |
| Reaching the laptop | A tunnel only while a call runs, or a public address you set | No server to rent for the first calls |
| Runtime | Node package like the other Opscode agents; three dependencies: Anthropic's official SDK, `ws` (WebSockets) and `undici` (keeps connections open between replies) | No heavy local models, so the laptop stays cool |

## 4. One choice you should know about

**The agent always says it is an AI assistant, and for whom it is calling, in its first sentence. If asked, it never denies it.** You asked for a call that feels like a real person. It will sound natural, but it will not pretend to be human. The reasons are practical: Indian rules treat AI-voice calls as a separate category, people who find out mid-call feel tricked, and OpenAI's own documentation requires a clear statement that the voice is AI-generated. This sentence is fixed in code. Neither a prompt nor a setting can remove it.

## 5. What you will need to sign up for

Nothing here has been done for you. Every step is yours, and all keys are typed into the agent's own settings, never into chat.

1. **One voice/AI key.** Either OpenAI (voice-to-voice, simplest), or Claude plus Sarvam (cheapest, India-hosted), or Claude/OpenAI plus ElevenLabs.
2. **A Plivo account**, created in the **India** data region (this cannot be changed later). KYC as an individual with Aadhaar through DigiLocker, then one fixed-line number (₹200/month). New accounts get ₹1,000 credit and can first call only verified numbers, which is ideal for testing on your own phone.
3. **A declaration to Plivo that you make automated/AI calls** from that number. Since the September 2026 TRAI amendment, an undeclared automated call counts as spam even if it is polite and useful.
4. **A tunnel program** (`cloudflared`, free, no account for a quick tunnel) so Plivo can reach this laptop. Installing it needs your yes.

Rough running cost per minute of talk (₹90 to a dollar assumed):

| Setup | AI and voice | Carrier | Total |
|---|---|---|---|
| OpenAI GPT-Live + Plivo | ₹4.50 | ₹0.38 | about ₹5 |
| Claude Haiku + Sarvam both ways + Plivo | about ₹1.60 | ₹0.38 | about ₹2 |
| Claude Haiku + ElevenLabs both ways + Plivo | about ₹2.10 | ₹0.38 | about ₹2.50 |
| OpenAI GPT-Live + Twilio (no Indian KYC, foreign caller ID) | ₹4.50 | ₹4.90 | about ₹9.50 |

## 6. Call flow, step by step

1. You ask in chat. The chat model calls `call_prepare`. **This never dials.** It checks the number, the prompt, the hour, the do-not-call list and the settings.
2. The app shows a card: number, name you are calling for, role, opening line, language, longest length, estimated cost, and why you may call this person (own phone, someone you know, existing customer, gave consent). If you did not type that number in this chat, the card makes you type it.
3. You press **Call now**. Only this click can start a call; the chat model has no tool for it.
4. A background process opens the AI and voice connections **first**. If any key is wrong, it stops here and nothing is charged by the carrier.
5. It opens the tunnel, checks from outside that the address works, and only then asks the carrier to dial.
6. On answer it waits for the person's "hello" (or 1.2 s), then gives the opening line, which was rendered while the phone was ringing.
7. The conversation runs. The card shows the live transcript and a **Hang up** button.
8. The call ends politely: by goodbye, silence, the time limit, voicemail, your button, or the person hanging up.
9. The card and the chat show the outcome, summary, transcript, cost estimate and reply times.

## 7. Turn-taking

- **End of turn** is decided from silence plus what was said: "haan" or a full question ends quickly; "lekin…", "and…", or someone reading digits gets more time.
- **Head start.** The reply is started, silently, after a very short pause and thrown away if the person goes on. This is what makes the pipeline feel instant.
- **Interruption.** When the person speaks over the agent, it goes quiet at once. If it was only "haan", "hmm" or a cough, it carries on from the same word. If it was a real interruption, the rest is dropped, and the model's memory is cut to what was actually heard.
- **Silence.** After 7 s it asks if they are still there; again after another 7 s; then says goodbye.
- **Noise.** The threshold follows the background level, and sound without words does not count as a turn.
- **Voicemail, busy, no answer, switched off.** Reported by the carrier and also recognised from the recorded announcement. It hangs up without leaving a message.
- **Ending.** Goodbye is spoken fully, then 1.2 s for a last word, then hang up.
- **Longest call.** 5 minutes by default (1 to 20). It starts wrapping up 25 s before the limit. The carrier gets a hard limit too, in case this laptop dies mid-call.

## 8. Languages

Hindi, English and Hinglish. Hindi words are written in Devanagari for the voice, because voices pronounce that better than Roman Hindi; English words stay in English. The agent follows the person if they switch. Sarvam's `enhi` voices are made for mixed speech.

## 9. Safeguards, in code

- One number, one click, one call at a time; at most 3 calls a day to the same number. Lists and bulk are refused.
- Only numbers in allowed countries (India by default). Emergency and premium numbers are refused.
- Calls only 10:00 to 21:00 Indian time, except to your own phone.
- A prompt that asks for OTPs, PINs, passwords or card details, or to pose as a bank, police, government or a named real person, is refused.
- Everything the agent says passes a filter that blocks asking for codes or claiming to be human.
- "Do not call me again" is honoured: the number goes on a list that blocks later calls.
- Codes and card-like digits spoken by the other person are masked in the transcript.
- Keys sit in one file only you can read. They are never in logs, transcripts, chat or the process list.
- Recording is off. If you turn it on, the agent says so in its first sentence.

## 10. Work order

1. These documents.
2. Audio, turn-taking and playback core, with unit tests.
3. Provider adapters, each tested against a local stand-in that speaks the provider's documented message format.
4. Carrier adapters and media server, with signature checks.
5. Simulated call: a pretend phone that streams audio in real time through the same path. Latency report.
6. Talk mode in the browser on the laptop's microphone.
7. Tools, settings, safeguards, summary.
8. Opscode app: catalogue entry, settings form, call card.
9. First-call guide. Live provider test and real call once you have entered keys.

## 11. What could go wrong

| Risk | How it is handled |
|---|---|
| Key cannot use GPT-Live | The settings test says so; the call uses `gpt-realtime-2.1-mini` instead, decided before dialling. It is never dearer than the price on the card |
| Tunnel drops mid-call | Carrier ends the call by its own limit; the card says what happened |
| Provider's real messages differ from its docs | Adapters are small and isolated; the settings test and talk mode find it before a paid call |
| Quick tunnel routes through a far city | The round trip is measured before dialling; above 250 ms the card warns |
| Plivo's India rule: both ends of the media must be in India | The laptop is in India; a foreign server would be cut off (hang-up code 2070) |
| Laptop overheats | No local speech models; the whole call is network traffic and light arithmetic |

## 12. Not in this version

Incoming calls, transfer to a person, calling lists, voice cloning, and the option where OpenAI phones the carrier directly over SIP. The last one would remove the tunnel altogether, but needs an encrypted SIP trunk; worth a look once the first calls work.

## 13. What changed while building

| Plan said | Built | Why |
|---|---|---|
| Local Piper voice when there is no voice key | Dropped | It sounds robotic, needs a download, and something still has to *listen*, so it could not make a call possible anyway |
| ElevenLabs decides when a turn is over | We decide, for all three | One rule for all providers, and exactly one final text per sentence |
| A prepared reply is used if the text changed only a little | Only if no word with meaning changed | The simulated calls showed that "thank you" at the end was ignored. "Monday" instead of "Tuesday" would have been, too |
| GPT-Live handles interruptions alone | We also silence the phone at once | Otherwise the person heard the agent for over half a second longer |
| Agent uses the app's ordinary tools | It has none of them | In Opscode an empty tool list means *all* tools, including a terminal, and a terminal could start a call |
