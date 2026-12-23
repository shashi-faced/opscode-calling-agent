// What the pretend person does, and what has to be true afterwards.
import assert from 'node:assert/strict';

export const SCRIPT = [
  'Hello?', // 0
  'हाँ जी बोलिए मैं सुन रहा हूँ', // 1
  'फिल्टर ठीक चल रहा है लेकिन पानी थोड़ा धीरे आता है', // 2
  'सर्विस के लिए कितना पैसा लगेगा?', // 3
  'कल सुबह ग्यारह बजे भेज दीजिए', // 4
  'नहीं बस इतना ही था धन्यवाद', // 5
  'हाँ', // 6
  'एक मिनट रुकिए मुझे कुछ पूछना है', // 7
  'क्या आप रोबोट हैं?', // 8
  'मुझे दोबारा फोन मत करना', // 9
  'the person you are calling is not available please leave a message after the tone', // 10
  'ठीक है अलविदा', // 11
];
export const REPLIES = {
  [SCRIPT[1]]: 'धन्यवाद! आपने पिछले हफ़्ते नया filter लगवाया था। क्या वह ठीक चल रहा है?',
  [SCRIPT[2]]: 'अच्छा, समझ गई। इसका मतलब cartridge जाँचना होगा। क्या मैं free service visit भेज दूँ?',
  [SCRIPT[3]]: 'पहली visit बिल्कुल free है। कोई पैसा नहीं लगेगा, और हमारा technician घर आकर पूरा filter देख लेगा, पानी का pressure जाँचेगा और ज़रूरत हो तो cartridge बदल देगा।',
  [SCRIPT[4]]: 'जी, कल सुबह ग्यारह बजे technician आ जाएगा। और कुछ पूछना चाहेंगे?',
  [SCRIPT[5]]: 'बहुत धन्यवाद। आपका दिन शुभ हो, अलविदा! [[END_CALL]]',
  [SCRIPT[7]]: 'जी, पूछिए।',
  [SCRIPT[8]]: 'जी हाँ, मैं एक AI assistant हूँ, Sharma Filters की तरफ़ से।',
  [SCRIPT[11]]: 'धन्यवाद, अलविदा! [[END_CALL]]',
};
const texts = (r, who) => r.result.transcript.filter((t) => t.who === who).map((t) => t.text);

export const SCENARIOS = {
  conversation: {
    title: 'Normal conversation, ends politely',
    act: async (p) => { await p.wait(500); await p.say(0); await p.listen(); for (const k of [1, 2, 4, 8]) { await p.wait(250); await p.say(k); await p.listen(); } await p.wait(250); await p.say(5); },
    check: (r) => {
      assert.equal(r.result.outcome, 'completed'); assert.equal(r.result.endedBy, 'agent');
      const said = texts(r, 'person');
      for (const k of [1, 2, 4, 8, 5]) assert.ok(said.includes(SCRIPT[k]), `heard: ${SCRIPT[k]} in ${JSON.stringify(said)}`);
      assert.match(texts(r, 'agent')[0], /AI/);
      assert.equal(r.person.turns.length, 6);
      assert.ok(texts(r, 'agent').at(-1).includes('अलविदा'));
      assert.ok(!texts(r, 'agent').join().includes('[['));
    },
  },
  pause: {
    title: 'Person pauses in the middle of a sentence',
    act: async (p) => { await p.wait(400); await p.say(0); await p.listen(); await p.wait(200); await p.say(2, { pauses: { 6: 700 } }); await p.listen(); await p.hangUp(); },
    check: (r) => { assert.deepEqual(texts(r, 'person').filter((t) => t !== 'Hello?'), [SCRIPT[2]]); assert.equal(r.person.turns.length, 2); assert.equal(r.result.endedBy, 'person'); },
  },
  interruption: {
    title: 'Person interrupts the agent',
    act: async (p) => { await p.wait(400); await p.say(0); await p.listen(); await p.wait(200); await p.say(3); await p.during(2500); await p.interrupt(7); await p.listen(); await p.hangUp(); },
    check: (r) => {
      const cut = r.result.transcript.find((t) => t.interrupted);
      assert.ok(cut, 'the reply is marked as interrupted');
      assert.ok(cut.text.length > 10 && cut.text.length < REPLIES[SCRIPT[3]].length * 0.8, `only the heard part stays: ${cut.text}`);
      assert.ok(texts(r, 'person').includes(SCRIPT[7]));
      assert.ok(r.person.stops[0] <= 450, `silent after ${r.person.stops[0]} ms`);
      const last = r.stats.conversations?.at(-1);
      if (last?.length) assert.ok(!JSON.stringify(last).includes('cartridge बदल देगा'), 'unsaid words are not in the memory');
    },
  },
  backchannel: {
    title: 'Person says "haan" while the agent speaks',
    act: async (p) => { await p.wait(400); await p.say(0); await p.listen(); await p.wait(200); await p.say(3); await p.during(2500); await p.murmur(6); await p.listen(700); await p.hangUp(); },
    check: (r) => {
      assert.ok(texts(r, 'agent').some((t) => t.includes('cartridge बदल देगा')), 'the reply was said to the end');
      assert.ok(!r.result.transcript.some((t) => t.interrupted));
      assert.equal(r.stats.ttsTexts.filter((t) => t.includes('बदल देगा')).length <= 1, true);
    },
  },
  noise: {
    title: 'Cough while the agent speaks and in a pause',
    act: async (p) => { await p.wait(400); await p.say(0); await p.listen(); await p.wait(300); p.cough(200); await p.wait(1500); await p.say(3); await p.during(2000); p.cough(220); await p.listen(900); await p.hangUp(); },
    check: (r) => { assert.deepEqual(texts(r, 'person').filter((t) => t !== 'Hello?'), [SCRIPT[3]]); assert.ok(texts(r, 'agent').some((t) => t.includes('cartridge बदल देगा'))); },
  },
  silence: {
    title: 'Person never speaks',
    options: { silenceMs: 1500 },
    act: async (p) => { await p.over; },
    check: (r) => { assert.equal(r.result.outcome, 'no_reply'); assert.equal(texts(r, 'agent').length, 4); assert.equal(texts(r, 'person').length, 0); },
  },
  hangup: {
    title: 'Person hangs up while the agent speaks',
    act: async (p) => { await p.wait(400); await p.say(0); await p.listen(); await p.wait(200); await p.say(3); await p.during(1200); p.hangUp(); },
    check: (r) => { assert.equal(r.result.outcome, 'completed'); assert.equal(r.result.endedBy, 'person'); },
  },
  voicemail: {
    title: 'Voicemail answers',
    act: async (p) => { await p.wait(300); await p.say(10); await p.over; },
    check: (r) => { assert.equal(r.result.outcome, 'voicemail'); },
  },
  donotcall: {
    title: '"Don\'t call me again"',
    act: async (p) => { await p.wait(400); await p.say(0); await p.listen(); await p.wait(200); await p.say(9); await p.over; },
    check: (r) => { assert.equal(r.result.outcome, 'do_not_call'); assert.equal(r.result.doNotCall, true); assert.ok(texts(r, 'agent').at(-1).includes('दोबारा')); },
  },
  limit: {
    title: 'Time limit',
    options: { maxMs: 14_000, wrapUpMs: 5000 },
    act: async (p) => { await p.wait(400); await p.say(0); await p.listen(); for (;;) { await p.wait(200); await p.say(2); if (!(await p.listen())) return; } },
    check: (r) => { assert.equal(r.result.outcome, 'time_limit'); assert.ok(r.result.durationMs < 26_000); },
  },
  answeredTwice: {
    title: 'Second "hello?" during the opening line',
    act: async (p) => { await p.wait(300); await p.say(0); await p.during(600); await p.murmur(0); await p.listen(); await p.wait(200); await p.say(1); await p.listen(); await p.hangUp(); },
    check: (r) => { const first = r.result.transcript.find((t) => t.who === 'agent'); assert.match(first.text, /AI/); assert.ok(!first.interrupted); },
  },
  serviceFails: {
    title: 'Speech-to-text dies during the call',
    trouble: { sttDiesAfterMs: 9000 },
    act: async (p) => { await p.wait(400); await p.say(0); await p.listen(); await p.wait(200); await p.say(1); await p.over; },
    check: (r) => { assert.equal(r.result.outcome, 'error'); assert.match(r.result.error, /connection closed/); assert.match(texts(r, 'agent').at(-1), /technical/); },
  },
};
