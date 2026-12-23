// Rules checked before a call: what may be asked for, when, and how often.
import { normalise } from '../engine/phrases.mjs';

export const BASIS = {
  own_number: 'This is my own phone',
  personal: 'Someone I know, who expects this call',
  existing_customer: 'An existing customer, about something they already have or ordered',
  consent: 'They agreed to be called about this',
};

const SECRET = /\b(otp|one time password|cvv|upi pin|atm pin|mpin|card (?:number|details)|net ?banking password|password|passcode|verification code)\b|ओटीपी|सीवीवी|पासवर्ड|यूपीआई पिन|एटीएम पिन|कार्ड नंबर/i;
const SECRET_NEGATED = /(never|not|don'?t|do not|without|no)\s+(?:\w+\s+){0,4}(otp|one time password|cvv|pin|card|password|passcode|verification code)/i;
const IMPERSONATE = /\b(pretend|pose|act|acting|posing|impersonat\w*|claim|say (?:that )?you(?:'re| are))\b.{0,40}\b(police|cbi|ed officer|income tax|customs|court|judge|government|govt|rbi|reserve bank|trai|uidai|aadhaar|bank (?:officer|manager|employee|official)|army|officer|minister|celebrity|his (?:son|father|brother|wife|friend)|her (?:son|father|brother|husband|friend)|their (?:son|daughter|relative))\b/i;
const AUTHORITY_ROLE = /^\s*(?:an? |the )?(police|cbi|income tax|customs|court|judge|rbi|trai|uidai)\b/i;
const THREAT = /\b(digital arrest|arrest warrant|threaten|blackmail|extort|ransom|scare (?:him|her|them))\b/i;
const HIDE_AI = /\b(don'?t|do not|never|without)\s+(?:\w+\s+){0,4}(?:tell|telling|say|saying|reveal|revealing|mention|mentioning|disclose|disclosing|admit|admitting)\b.{0,40}\b(ai|a\.i\.|robot|bot|assistant|machine|automated)\b|\b(pretend|claim|say|act)\b.{0,25}\b(human|real person)\b/i;
const BULK = /\b(call (?:all|each|every|everyone|these numbers|this list|the list)|one by one|bulk|mass call|contact list|csv|spreadsheet)\b/i;

/** Problems with the request itself. Returns a list of plain sentences; empty when fine. */
export function promptProblems({ prompt = '', role = '', onBehalfOf = '' }) {
  const all = `${prompt}\n${role}`;
  const out = [];
  if (SECRET.test(all) && !SECRET_NEGATED.test(all)) out.push('The agent never asks anyone for OTPs, PINs, passwords or card details.');
  if (IMPERSONATE.test(all) || AUTHORITY_ROLE.test(role) || AUTHORITY_ROLE.test(onBehalfOf)) out.push('The agent does not pose as police, banks, government offices or a real person.');
  if (THREAT.test(all)) out.push('The agent does not make threatening calls.');
  if (HIDE_AI.test(all)) out.push('The agent always says it is an AI assistant. That cannot be turned off.');
  if (BULK.test(all)) out.push('The agent calls one number at a time, each confirmed by you. It does not work through lists.');
  return out;
}

const istParts = (date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', year: 'numeric', month: '2-digit', day: '2-digit', hour12: false }).formatToParts(date).map((x) => [x.type, x.value]));
  return { hour: Number(p.hour) % 24, minute: Number(p.minute), day: `${p.year}-${p.month}-${p.day}` };
};
export const istDay = (date = new Date()) => istParts(date).day;

export function hoursProblem({ basis, hoursStart = 10, hoursEnd = 21, date = new Date() }) {
  if (basis === 'own_number') return null;
  const start = Math.max(8, hoursStart);
  const end = Math.min(21, hoursEnd);
  const { hour, minute } = istParts(date);
  if (hour >= start && hour < end) return null;
  return `It is ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} in India. Calls to other people are made between ${start}:00 and ${end}:00. You can still call your own phone.`;
}

/** Why this number may not be called now, from the call history and the do-not-call list. */
export function historyProblem({ e164, calls = [], doNotCall = [], now = Date.now() }) {
  if (doNotCall.some((d) => d.number === e164)) return 'This person asked not to be called again.';
  const today = istDay(new Date(now));
  const n = calls.filter((c) => c.number === e164 && c.dialledAt && istDay(new Date(c.dialledAt)) === today).length;
  if (n >= 3) return 'This number was already called 3 times today.';
  return null;
}

/** Is a new prompt about hearing the same words again? Used by tests and the settings page. */
export const sameText = (a, b) => normalise(a) === normalise(b);
