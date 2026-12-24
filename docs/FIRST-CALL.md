# Your first real call

Do the steps in this order. Steps 1 to 3 cost almost nothing and need no phone company; they show whether the voice is good enough before you sign up for anything.

## 1. Install the agent

Click the agent's name at the top of Opscode → **Agent Store** → **Agents** on the left → **Calling Agent** → **Download**. Then pick it from the same menu at the top.

## 2. Choose the voice and type your key

Open a chat with the Calling Agent → **Set up voice and keys** on the start page. The same window opens with **⚙️ Agent Settings** (first tab, **📞 Voice & calls**) and with **📞 Call settings** at the top.

| You have | Choose | What happens |
|---|---|---|
| an OpenAI (ChatGPT) API key | Default voice | OpenAI hears and speaks directly. Simplest |
| a Claude API key **and** a Sarvam key | Sarvam AI | Sarvam hears and speaks, Claude thinks. Cheapest, servers in India |
| a Claude or OpenAI key **and** an ElevenLabs key | ElevenLabs | most voices to choose from |
| only a Claude key | | not enough: Claude reads and writes text only |

A ChatGPT *subscription* is not an API key. API keys come from the developer pages of OpenAI, the Claude Console, Sarvam's dashboard and ElevenLabs' account page, and each account needs some credit.

Type the key into the form, never into a chat. Press **Save**, then **Test my setup**. It uses the real service for a few seconds (under ₹1), shows the real speed, and does not dial.

## 3. Talk to it

Press **Talk to it with the microphone**. A page opens in your browser; allow the microphone, use headphones. Judge it honestly:

- Does it answer quickly? The page shows each reply time. Around 1 second is good; over 1.5 seconds feels slow.
- Interrupt it. Does it stop at once?
- Say "haan" while it talks. Does it carry on?
- Pause in the middle of a sentence. Does it wait?
- Does the Hindi sound right?

If it is slow or the voice is poor, try another voice or provider here first. A real call adds the phone network on top (roughly 0.1 to 0.3 s), so it will not get better there.

## 4. The phone company (Plivo)

Only you can do these.

1. Create an account at plivo.com and choose the data region **India**. It cannot be changed later.
2. Identity check with Aadhaar through DigiLocker.
3. New accounts get ₹1,000 credit. Verify **your own mobile** in Plivo's console; a trial account can call only verified numbers.
4. Rent one fixed-line number (₹200 a month).
5. Before calling anyone else: write to Plivo support that calls from this number are made by an AI voice, and what they are for. Since September 2026 an undeclared automated call counts as spam. Suggested text:

   > Calls from my number +91… are automated calls with an AI voice agent. They are service calls to my own customers / people who agreed to be called, not promotion. Volume: a few calls a day. Please record this declaration and tell me if anything else is required.

6. In **📞 Call settings** → Phone company: Plivo Auth ID, Auth Token (both on Plivo's dashboard) and your number.

## 5. The way to this laptop

Plivo has to reach the laptop during a call. For that the small free program `cloudflared` from Cloudflare is needed. It is not installed yet. It runs only while a call runs.

## 6. Call your own phone

Type in the chat, for example:

> Call 98xxxxxx10, my own phone. You are customer support for my water filter shop. Ask if the new filter works and offer a free visit.

Check the card: number, who it speaks for, first words, price. Press **Call now**. The card shows the conversation live and has a **Hang up** button.

Afterwards the card shows the summary and the real reply times. Compare them with step 3.

## 7. Then someone else

Someone who knows about it and agreed, between 10:00 and 21:00. The agent says at the start that it is an AI assistant and for whom it calls. That cannot be switched off.

## If something goes wrong

| What you see | Usual reason |
|---|---|
| "the key was not accepted" | typing mistake, or the key was deleted at the provider |
| "the account has no credit left" | add credit at the provider. A ChatGPT or Claude subscription does not count |
| "cannot use GPT-Live" | your OpenAI account has no access yet; the earlier voice model is used instead |
| "The public address does not lead back to this laptop" | internet connection, or a company network that blocks tunnels. Nothing was dialled |
| It rings, you answer, silence, then it ends | Plivo's log shows the reason; code 2070 means the sound left India (a VPN, for example) |
| Phone never rings, "failed" | trial account and the number is not verified, or no credit |
| Replies slower than in step 3 | the card warns if the way to the laptop is slow. Use a cable instead of Wi-Fi |

Everything about a call is in `~/.opscode/calling-agent/calls/`, readable only by you, and deleted after 30 days.
