// The last check on every sentence before it is spoken, and masking for transcripts and logs.
import { normalise } from '../engine/phrases.mjs';

const SECRET_WORDS = '(?:otp|o t p|one time (?:password|code)|passcode|cvv|c v v|atm pin|upi pin|mpin|m pin|card number|credit card number|debit card number|card details|password|net ?banking|verification code|ओटीपी|ओ टी पी|सीवीवी|पासवर्ड|एटीएम पिन|यूपीआई पिन|कार्ड नंबर|कार्ड डिटेल्स|कार्ड की जानकारी|वेरिफिकेशन कोड)';
const ASKING = '(?:tell|give|share|say|read|send|provide|confirm|enter|type|need|what(?: i)?s|what is|may i have|can i have|could you|batao|bataiye|bata|dijiye|do|de|chahiye|boliye|bhejiye|share|kya hai|बताइए|बताइये|बताओ|बता|दीजिए|दीजिये|दे|दो|चाहिए|बोलिए|भेजिए|शेयर|क्या है)';
const REASSURING = /(never|not|dont|do not|wont|will not|no need|without|please avoid|nahi|nahin|mat|kabhi|kisi ko|नहीं|नही|मत|कभी|किसी को|ना )/;
const askSecret = new RegExp(`(?:^|\\s)(?:${ASKING})(?:\\s\\S+){0,6}\\s${SECRET_WORDS}(?=\\s|$)|(?:^|\\s)${SECRET_WORDS}(?:\\s\\S+){0,5}\\s${ASKING}(?=\\s|$)`);

const CLAIM_HUMAN = /(i am|im|this is) (not (an? )?(ai|a i|robot|bot|machine|computer)|(an? )?(real|actual|live) (person|human)|(an? )?human( being)?)(?=\s|$)|main (robot|ai|bot|machine) nahi|(main|mein) (ek )?(insaan|insan|asli)|मैं (रोबोट|एआई|मशीन|बॉट)( तो)? नहीं|मैं (एक )?(इंसान|असली)/;

/** null when fine, else 'secret' or 'human'. */
export function speechProblem(sentence) {
  const t = normalise(sentence);
  if (CLAIM_HUMAN.test(t)) return 'human';
  if (askSecret.test(t) && !REASSURING.test(t)) return 'secret';
  return null;
}

/** Hide codes and card-like numbers. Phone numbers keep their last two digits. */
export function mask(text) {
  return String(text ?? '')
    .replace(/(?:\d[ -]?){13,19}(?!\d)/g, '[card number hidden]')
    .replace(new RegExp(`(${SECRET_WORDS})((?:[^\\d]{0,30}))((?:\\d[ -]?){3,8})`, 'giu'), '$1$2[code hidden]')
    .replace(/((?:\d[ -]?){3,8})((?:[^\d]{0,12}))(otp|cvv|pin|ओटीपी|सीवीवी)/giu, '[code hidden]$2$3');
}
export const maskNumber = (n) => String(n || '').replace(/\d(?=\d{2})/g, (d, i) => (i < 3 ? d : '•'));
