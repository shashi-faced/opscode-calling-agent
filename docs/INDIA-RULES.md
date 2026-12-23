# Rules for AI calls in India

A working summary, not legal advice. Checked 24 December 2026. If this will be used for a business beyond a handful of calls, have a lawyer read it.

## What changed in 2026

TRAI's [Third Amendment](https://www.trai.gov.in/sites/default/files/2026-09/Regulation_18092026.pdf) of 18 September 2026 names calls like ours. An "Application-to-Person" (A2P) call is any call started by software without a person dialling, **including artificial voices**.

| Rule | What it means here |
|---|---|
| Every sender must declare A2P calls to its telecom provider **in advance**, with the numbers used | Tell Plivo before the first call to anyone but yourself, and keep the reply |
| An undeclared A2P call **counts as spam**, whatever it says | One complaint can cost you the number |
| TRAI states this applies to **all** A2P calls, not only commercial ones | "But it was only a reminder" is not a defence |
| Networks may charge up to ₹0.05/min extra for A2P calls | Small; may appear on the bill |

The clause takes effect 60 days after publication at the latest, so it applies now.

You press the button for each call here. A lawyer might argue that this is "human dialling". The voice is artificial and software places the call, so this project treats every call as A2P.

## Which kind of call is it?

| Kind | Example | Consent | Number series |
|---|---|---|---|
| Your own phone | testing | not needed | any |
| Service call | "Is your new filter working?" to someone who bought it | not needed | normal fixed line, or 1600 for banks, insurers and government |
| Helping an ongoing purchase | "You asked about the filter yesterday" | explicit, valid 7 days | normal fixed line |
| Transactional | "Your delivery is at the gate", within 30 minutes of the customer's action | not needed | normal fixed line |
| **Promotional** | "We have a sale" | explicit and registered | **140 series only**, registered on DLT |

**This agent does not support promotional calls.** They need a business registration, DLT templates and a 140 number. The call card asks why you may call this person, and stores the answer with the call.

## Calling hours

In TRAI's 2018 framework, customers' preferences for 21:00 to 10:00 are off by default, so promotional calls are not allowed then. (Read in the [May 2018 draft](https://www.trai.gov.in/sites/default/files/2024-09/DraftUCCRegulation29052018.pdf); the final text was not reachable. Exotel's guide says 9:00 to 21:00.) Service and transactional calls are not limited by law.

**We use 10:00 to 21:00 for everyone**, except your own phone.

## Do not disturb

- The national preference register blocks promotional calls. There is no public lookup for individuals; carriers check it for registered senders.
- Our own list is separate and always applies. "Don't call me again", in Hindi or English, adds the number at once.

## Recording and personal data

- Recording is **off**. If you turn it on, the first sentence says that the call is recorded. If the person objects, the agent offers to end the call.
- Transcripts are personal data. They stay on this laptop and are deleted after 30 days (setting). The speech itself passes through the providers you chose.
- The Digital Personal Data Protection Act's notice and consent duties start in **May 2027**. A business should prepare: say why you call, keep only what is needed, delete on request.

## Built into the agent

| Rule | Where |
|---|---|
| Says it is an AI and for whom it calls, first sentence | fixed in code |
| Never claims to be human | output filter and instructions |
| No OTP, PIN, CVV, password or card requests | prompt check, output filter, instructions |
| No posing as banks, police, government or named real people | prompt check and the call card's confirmation |
| 10:00 to 21:00 IST | checked when preparing **and** when confirming |
| One number, one click, no lists | no tool can dial; bulk input is refused |
| At most 3 calls a day per number | call history |
| Do-not-call list | checked when preparing and confirming |

## Only you can do these

1. Declare AI/automated calling to the carrier.
2. Have permission to speak for the business you name.
3. Know that the person falls in the category you choose on the card.
