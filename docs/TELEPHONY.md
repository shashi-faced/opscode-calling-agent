# Phone carriers

Read on 24 December 2026. The carrier must dial an Indian mobile and stream the audio **both ways, live**, to our program.

## Comparison

| | **Plivo** | Twilio | Exotel |
|---|---|---|---|
| To an Indian mobile | ₹0.38/min, streaming included | $0.0496 + $0.0044/min (about ₹4.90) | on request |
| Number shown | Indian fixed line (022/080) | foreign number only | Indian ExoPhone |
| Number rent | ₹200/month | from about $1.15/month (US) | on request |
| Sign-up | Aadhaar via DigiLocker for individuals; reviewed in minutes | e-mail and card; no Indian KYC | company KYC |
| Free credit | ₹1,000 | trial credit | trial |
| Audio | µ-law 8 kHz, or 16-bit 8/16 kHz | µ-law 8 kHz | 16-bit PCM 8/16/24 kHz |
| Stop playback | `clearAudio` | `clear` | `clear` |
| Know what was heard | `checkpoint` → `playedStream` | `mark` | `mark` |
| Answering machine detection | free | $0.0075/call | not used |
| Distance from this laptop | about 25 ms | about 50 ms, media in another country | India |

**Recommendation: Plivo.** Cheapest, Indian number, open to individuals, fastest link.

**Twilio** is the quick test route if KYC is a problem. The person sees a foreign number, which many will not answer.

**Exotel** suits a company that already has an account.

All three sit behind one small interface (`src/telephony/`), so changing later is a setting.

## Plivo: what to know

- Create the account in the **India** data region. It cannot be changed later.
- Individual KYC: Aadhaar, up to 5 fixed-line numbers, ₹5,000 a month usage, 5 calls at once. Plivo's terms say business use.
- Trial accounts can call only numbers verified in the console. Good for your own phone.
- Price page says 30 s steps; the API reference mentions 60 s minimum. Expect to pay for a full minute.
- Both ends of the media must be in India, or the call is cut (hang-up code 2070). The laptop is in India; a foreign server would break this.
- Fixed-line numbers: service and transactional calls only. Promotion needs the 140 series and business KYC.
- **Tell Plivo in writing that calls from this number are automated / AI calls.** See INDIA-RULES.md.

## How the carrier reaches this laptop

The carrier fetches call instructions over `https://` and then opens a `wss://` connection for the audio. The laptop has no public address, so during a call one of these is used:

| Way | Cost | Good for |
|---|---|---|
| **Cloudflare quick tunnel** (`cloudflared`) | free, no account | first tests; new address each time; Cloudflare says not for production |
| ngrok | free: 1 GB and 20,000 requests a month | about 25 hours of talk a month; needs an account |
| Your own address (named tunnel or a server) | depends | regular use |

A minute of µ-law audio both ways is about 1.6 MB with the text wrapping.

The media server listens on this laptop only, and only while a call is being made. Every address contains a random 128-bit token made for that call, requests are checked against the carrier's signature, and one stream is accepted. The controls (hang up, status) are on a different port that the tunnel does not reach.

## Message formats

| | Plivo | Twilio | Exotel |
|---|---|---|---|
| Start a call | `POST /v1/Account/{id}/Call/` JSON | `POST /2010-04-01/Accounts/{sid}/Calls.json` form | `POST /v1/Accounts/{sid}/Calls/connect.json` form |
| Instructions | `<Response><Stream bidirectional="true" keepCallAlive="true">` | `<Response><Connect><Stream>` | `StreamUrl`, `StreamType=bidirectional` in the request |
| Audio to the phone | `playAudio` | `media` | `media`, multiples of 320 bytes |
| Signature | `X-Plivo-Signature-V3`, HMAC-SHA256 with nonce | `X-Twilio-Signature`, HMAC-SHA1 | none; secret address |
| End the call | `DELETE /Call/{uuid}/` | `Status=completed` | closing the stream |

Sources: [Plivo streaming](https://plivo.com/docs/voice/concepts/audio-streaming), [Plivo India](https://plivo.com/docs/voice/concepts/india), [Twilio Media Streams](https://www.twilio.com/docs/voice/media-streams/websocket-messages), [Exotel AgentStream](https://developer.exotel.com/docs/agentstream/stream-voicebot-applet).
