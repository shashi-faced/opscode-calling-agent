// Small language rules for calls, in English, Hindi (Devanagari) and Roman Hindi.
// They decide when a turn is over, whether "haan" was an interruption, and how a reply is cut for the voice.

export const normalise = (s) => String(s || '').toLowerCase().normalize('NFC')
  .replace(/[“”"'’‘`´]/g, '').replace(/[.,!?;:।…\-–—()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim();
export const wordsOf = (s) => (normalise(s) ? normalise(s).split(' ') : []);

const BACKCHANNEL = new Set((
  'haan han ha haa haanji hanji ji hmm hm hmmm mm mmm mhm mmhmm uh huh uhhuh ok okay k accha acha achha theek thik hai sahi right yeah yep yes ya sure i see got it oh '
  + 'हाँ हां हा हांजी जी हम्म हूँ हूं हम ओके अच्छा ठीक है सही यस येस ओह'
).split(' '));
/** Only listening noises ("haan ji", "ok ok", "I see")? */
export function isBackchannel(text) {
  const w = wordsOf(text);
  return w.length > 0 && w.length <= 4 && w.every((x) => BACKCHANNEL.has(x));
}

const SHORT_ANSWER = new Set((
  'yes yeah yep no nope nahi nahin naa na haan han ji okay ok sure fine correct right accha theek thik hai bilkul thanks thank you bye hello hi namaste '
  + 'हाँ हां जी नहीं नही ना ठीक है बिल्कुल बिलकुल अच्छा सही ओके धन्यवाद शुक्रिया हेलो हैलो नमस्ते नमस्कार'
).split(' '));
const TRAILING = new Set((
  'and but or so because if then that the a an to of for with my is are was i we uh um umm like actually '
  + 'aur lekin magar ya kyunki kyuki toh to agar jab matlab mera meri mere ki ka ke ko se mein main woh wo yeh ye par '
  + 'और लेकिन मगर या क्योंकि तो अगर जब मतलब मेरा मेरी मेरे कि की का के को से में मैं वो वह ये यह पर अम्म उम्म'
).split(' '));
const NUMBER_WORD = /^(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|double|triple|oh|ek|do|teen|char|chaar|paanch|panch|chhe|che|saat|aath|nau|shunya|एक|दो|तीन|चार|पांच|पाँच|छह|छः|छे|सात|आठ|नौ|शून्य|ज़ीरो|जीरो|डबल|ट्रिपल|वन|टू|थ्री|फोर|फाइव|सिक्स|सेवन|एट|नाइन)$/;

/**
 * How long must the person be quiet before we answer (ms)?
 * text: what they said so far.
 */
export function endpointDelay(text) {
  const w = wordsOf(text);
  if (!w.length) return 1200;
  const last = w[w.length - 1];
  const ends = /[.?!।]\s*$/.test(String(text).trim());
  let ms;
  if (w.length >= 2 && NUMBER_WORD.test(last) && NUMBER_WORD.test(w[w.length - 2])) ms = 1000; // reading a number out
  else if (TRAILING.has(last) && !(ends && w.length > 3) && !(w.length <= 2 && SHORT_ANSWER.has(last))) ms = 1000;
  else if (w.length <= 3 && w.every((x) => SHORT_ANSWER.has(x))) ms = 340;
  else if (ends) ms = 320;
  else ms = 480;
  return ms;
}

// Words that may come or go between two versions of the same transcript without changing what was said.
const EMPTY_WORD = new Set('जी हूँ हूं है हैं हो तो ji hoon hun hai hain ho toh the a an please um uh hmm'.split(' '));

/** The same word in another spelling ("thank"/"thanks", "लगेगा"/"लगेगी"), not another word ("Monday"/"Sunday"). */
function sameWord(a, b) {
  if (a === b) return true;
  const long = Math.max(a.length, b.length);
  if (long < 4 || Math.abs(a.length - b.length) > 1 || a[0] !== b[0]) return false;
  return editCost([...a], [...b], (x, y) => (x === y ? 0 : 1), () => 1) <= 1;
}

function editCost(x, y, change, drop) {
  let row = [0];
  for (const w of y) row.push(row.at(-1) + drop(w));
  for (const v of x) {
    const next = [row[0] + drop(v)];
    y.forEach((w, j) => next.push(Math.min(row[j + 1] + drop(v), next[j] + drop(w), row[j] + change(v, w))));
    row = next;
  }
  return row.at(-1);
}

/**
 * Does the final transcript say the same as the text a draft reply was built on? Strict on purpose: a wrong "yes"
 * answers something the person did not say, a wrong "no" only costs a few hundred milliseconds.
 */
export function sameMeaning(a, b) {
  const x = wordsOf(a);
  const y = wordsOf(b);
  if (x.join(' ') === y.join(' ')) return true;
  if (!x.length || !y.length) return false;
  const digits = (s) => (normalise(s).match(/\d+/g) || []).join(' ');
  if (digits(a) !== digits(b)) return false;
  const negative = /^(no|not|nahi|nahin|mat|dont|didnt|cant|wont|never|नहीं|नही|मत|ना)$/;
  if (x.filter((t) => negative.test(t)).length !== y.filter((t) => negative.test(t)).length) return false;
  const cost = editCost(x, y, (v, w) => (v === w ? 0 : sameWord(v, w) ? 1 : Infinity), (w) => (EMPTY_WORD.has(w) ? 0.5 : Infinity));
  return cost <= Math.max(0.5, Math.floor(Math.max(x.length, y.length) * 0.18));
}

/**
 * Cuts a streaming reply into pieces for the voice. The first piece is short, so the voice can start early;
 * later pieces are whole sentences, so it sounds natural.
 * Control words in [[DOUBLE BRACKETS]] are taken out and reported.
 */
export class PhraseSplitter {
  constructor({ firstMinWords = 3, firstMaxWords = 10, laterMinChars = 40, laterMaxChars = 180 } = {}) {
    Object.assign(this, { firstMinWords, firstMaxWords, laterMinChars, laterMaxChars });
    this.buf = '';
    this.first = true;
    this.controls = [];
  }

  push(text) {
    this.buf += text;
    return this.#drain(false);
  }

  finish() { return this.#drain(true); }

  #drain(end) {
    this.buf = this.buf.replace(/\[\[\s*([A-Z_]+)\s*\]\]/g, (_, c) => { this.controls.push(c); return ''; });
    let hold = '';
    if (!end) {
      const open = this.buf.search(/\[\[?[^\]]*\]?$/); // maybe the start of a control word
      if (open >= 0) { hold = this.buf.slice(open); this.buf = this.buf.slice(0, open); }
    }
    const out = [];
    for (;;) {
      const cut = this.#cut();
      if (cut <= 0) break;
      const piece = this.buf.slice(0, cut);
      this.buf = this.buf.slice(cut);
      if (piece.trim()) { out.push(tidy(piece)); this.first = false; }
    }
    if (end) {
      if (/[\p{L}\p{N}]/u.test(this.buf)) out.push(tidy(this.buf));
      this.buf = '';
    } else this.buf += hold;
    return out;
  }

  #cut() {
    const s = this.buf;
    const re = /([.?!।…]+["')]*)(\s)|([,;:—–])(\s)/g;
    let m;
    while ((m = re.exec(s))) {
      const at = m.index + (m[1] || m[3]).length + 1;
      const piece = s.slice(0, at);
      const sentence = !!m[1] && !/\b(mr|mrs|ms|dr|rs|no|st|vs|etc)\.\s$/i.test(piece) && !/\d\.\s$/.test(piece);
      if (this.first ? (wordsOf(piece).length >= this.firstMinWords || (sentence && wordsOf(piece).length >= 1)) : (sentence && piece.length >= this.laterMinChars) || piece.length >= this.laterMaxChars * 0.6) return at;
    }
    if (this.first) {
      const w = s.match(/\S+\s+/g) || [];
      if (w.length >= this.firstMaxWords) return w.slice(0, this.firstMaxWords).join('').length;
    } else if (s.length > this.laterMaxChars) {
      const at = s.lastIndexOf(' ', this.laterMaxChars);
      if (at > 0) return at + 1;
    }
    return 0;
  }
}

/** Remove what a voice would read out badly: markdown, bullets, emojis, stage directions. */
export function tidy(s) {
  return String(s)
    .replace(/\*\*?|__|`+|#{1,6}\s/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\((?:laughs|smiles|pause|sighs)[^)]*\)/gi, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The part of a text that was heard, cut at a word. ratio 0..1. */
export function heardPart(text, ratio) {
  const t = String(text);
  if (ratio >= 0.98) return t;
  if (ratio <= 0) return '';
  const at = Math.floor(t.length * ratio);
  const cut = t.lastIndexOf(' ', at);
  return cut > 0 ? t.slice(0, cut) : '';
}

const has = (re) => (t) => re.test(normalise(t));
const B = '(?:^|\\s)';
const E = '(?=\\s|$)';
/** The person asks not to be called again. */
export const asksNotToCall = has(new RegExp([
  'do ?n[o]?t (?:ever )?call (?:me |us |this number )?(?:again|anymore|any more)', 'stop calling', 'never call', 'remove (?:me|my number)', 'do not call me',
  '(?:dobara|dubara|phir se|aage se|fir se)(?: \\S+){0,3} (?:mat|na|nahi)(?=\\s|$)', '(?:call|phone|fon) mat (?:karna|karo|kariye|kijiye|kijiyega)',
  '(?:दोबारा|दुबारा|फिर से|आगे से)(?: \\S+){0,3} (?:मत|न|नहीं)(?=\\s|$)', '(?:कॉल|काल|फोन|फ़ोन) मत (?:करना|करो|करिए|कीजिए|कीजिएगा)',
].join('|')));
/** A goodbye from either side. */
export const isGoodbye = has(new RegExp(`${B}(?:bye|goodbye|good bye|bye bye|alvida|have a (?:nice|good|great) day|take care|phir milenge|rakhta hoon|rakhti hoon|rakhta hu|rakhti hu|phone rakh|aapka din shubh|बाय|गुडबाय|अलविदा|फिर मिलेंगे|रखता हूँ|रखती हूँ|रखता हूं|रखती हूं|फोन रख|आपका दिन शुभ|दिन शुभ हो)${E}`));
/** A recorded announcement or voicemail greeting. */
export const isVoicemail = has(new RegExp([
  'leave (?:a|your|me a) (?:message|voicemail)', 'after the (?:tone|beep)', 'voice ?mail', 'record your message', 'at the tone',
  '(?:number|person|subscriber|customer|user) you (?:are|have|re) (?:calling|called|dialled|dialed|trying)', 'is (?:currently )?(?:switched off|not reachable|unavailable|not available|busy)', 'out of (?:the )?coverage',
  'आप जिस (?:व्यक्ति|नंबर|ग्राहक|सब्सक्राइबर)', 'aap jis (?:vyakti|number|grahak)', 'संपर्क क्षेत्र से बाहर', 'स्विच्ड? ऑफ', 'पहुंच से बाहर', 'पहुँच से बाहर', 'संदेश छोड़', 'संदेश रिकॉर्ड',
].join('|')));
/** The person asks whether this is a machine. */
export const asksIfAi = has(/(are you|is this|am i (?:talking|speaking) (?:to|with)).{0,20}(robot|bot|ai|machine|human|real person|recording|computer)|(robot|bot|ai|machine|insaan|insan|computer) (ho|hai|hain|bol)|(रोबोट|एआई|मशीन|इंसान|कंप्यूटर|रिकॉर्डिंग)(?: से)? (हो|है|हैं|बोल|बात)/u);
