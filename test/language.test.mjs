import test from 'node:test';
import assert from 'node:assert/strict';
import { asksIfAi, asksNotToCall, endpointDelay, heardPart, isBackchannel, isGoodbye, isVoicemail, PhraseSplitter, sameMeaning, tidy } from '../src/engine/phrases.mjs';
import { lines, systemPrompt } from '../src/engine/prompts.mjs';
import { median, percentile, TurnMetrics } from '../src/engine/metrics.mjs';
import { speechProblem } from '../src/guard/speech.mjs';

test('listening noises are not interruptions', () => {
  for (const t of ['haan', 'Haan ji', 'हाँ', 'हाँ जी', 'hmm', 'Okay okay', 'ठीक है', 'अच्छा', 'I see']) assert.equal(isBackchannel(t), true, t);
  for (const t of ['nahi', 'नहीं', 'ruko', 'haan lekin kab', 'stop', 'हाँ मगर कितना', '', 'ek minute']) assert.equal(isBackchannel(t), false, t);
});

test('end of turn depends on the words', () => {
  assert.equal(endpointDelay('सर्विस के लिए कितना पैसा लगेगा?'), 320);
  assert.equal(endpointDelay('haan ji'), 340);
  assert.equal(endpointDelay('kal subah bhej dijiye'), 480);
  assert.equal(endpointDelay('mujhe chahiye lekin'), 1000);
  assert.equal(endpointDelay('मेरा नंबर है नौ आठ सात'), 1000);
  assert.equal(endpointDelay('it is 98 76'), 1000);
  assert.equal(endpointDelay('yes'), 340);
  assert.ok(endpointDelay('') > 1000);
});

test('head start is kept only when nothing important changed', () => {
  assert.equal(sameMeaning('कल सुबह भेज दीजिए', 'कल सुबह भेज दीजिए।'), true);
  assert.equal(sameMeaning('please send it tomorrow morning if you can thanks', 'please send it tomorrow morning if you can thank'), true);
  assert.equal(sameMeaning('send 2 pieces to my home address please today', 'send 3 pieces to my home address please today'), false);
  assert.equal(sameMeaning('i want to buy the bigger one today', 'i dont want to buy the bigger one today'), false);
  assert.equal(sameMeaning('haan', 'nahi'), false);
  // One other word is another meaning, however long the sentence is.
  assert.equal(sameMeaning('please send the new filter to my home on monday', 'please send the new filter to my home on tuesday'), false);
  assert.equal(sameMeaning('please send the new filter to my home on monday', 'please send the new filter to my home on sunday'), false);
  assert.equal(sameMeaning('नहीं बस इतना ही था', 'नहीं बस इतना ही था धन्यवाद'), false);
  assert.equal(sameMeaning('हाँ जी बोलिए मैं सुन रहा', 'हाँ जी बोलिए मैं सुन रहा हूँ'), true);
  assert.equal(sameMeaning('कल सुबह', 'कल सुबह ग्यारह बजे'), false);
});

const split = (text, size = 4) => { const s = new PhraseSplitter(); const out = []; for (let i = 0; i < text.length; i += size) out.push(...s.push(text.slice(i, i + size))); out.push(...s.finish()); return { out, controls: s.controls }; };
test('first piece early, later pieces whole sentences, nothing lost', () => {
  const t = 'जी बिल्कुल, आपका order कल शाम तक पहुँच जाएगा। अगर कोई दिक़्क़त हो तो मुझे बताइए, मैं देख लूँगी। धन्यवाद!';
  const { out } = split(t);
  assert.ok(out[0].split(' ').length <= 10, out[0]);
  assert.equal(out.join(' '), t);
  assert.ok(out.length >= 2);
  assert.equal(split('The price is Rs. 2.5 lakh. Dr. Rao agrees.').out.join(' '), 'The price is Rs. 2.5 lakh. Dr. Rao agrees.');
});
test('control words never reach the voice, even in pieces', () => {
  for (const size of [1, 3, 50]) { const r = split('ठीक है, धन्यवाद। अलविदा! [[DO_NOT_CALL]] [[END_CALL]]', size); assert.deepEqual(r.controls, ['DO_NOT_CALL', 'END_CALL']); assert.ok(!r.out.join().includes('['), r.out.join('|')); }
});
test('markdown and emojis are not read out', () => assert.equal(tidy('**Hello** 😊 `code`\n- one'), 'Hello code one'));
test('the heard part ends at a word', () => { assert.equal(heardPart('one two three four', 0.5), 'one two'); assert.equal(heardPart('one two', 1), 'one two'); assert.equal(heardPart('one two', 0), ''); });

test('do not call again, goodbye, voicemail, robot question', () => {
  for (const t of ['मुझे दोबारा फोन मत करना', 'Dobara call mat karna', 'please stop calling me', "Don't call me again!", 'phir se call mat karo', 'remove my number', 'आगे से कॉल मत कीजिए']) assert.equal(asksNotToCall(t), true, t);
  for (const t of ['कल दोबारा फोन करना', 'you can call me again tomorrow', 'main phone nahi utha paya', 'please call me again']) assert.equal(asksNotToCall(t), false, t);
  for (const t of ['ठीक है अलविदा', 'Okay bye', 'Have a nice day!', 'रखता हूँ']) assert.equal(isGoodbye(t), true, t);
  for (const t of ['नमस्ते', 'bytes', 'hello']) assert.equal(isGoodbye(t), false, t);
  for (const t of ['The person you are calling is not available', 'आप जिस व्यक्ति से संपर्क करना चाहते हैं', 'Please leave your message after the tone', 'the number you have dialled is switched off']) assert.equal(isVoicemail(t), true, t);
  assert.equal(isVoicemail('hello who is calling'), false);
  for (const t of ['क्या आप रोबोट हैं?', 'Are you a robot?', 'is this a recording', 'aap insaan ho ya machine ho', 'am I talking to a real person?']) assert.equal(asksIfAi(t), true, t);
});

test('the opening line always says AI and for whom, in every language', () => {
  for (const language of ['english', 'hindi', 'hinglish']) for (const gender of ['female', 'male']) {
    const l = lines({ language, gender, agentName: 'Asha', onBehalfOf: 'Sharma Filters', recording: true });
    assert.match(l.opening, /AI/); assert.match(l.opening, /Sharma Filters/); assert.match(l.opening, /record|रिकॉर्ड/);
    for (const s of Object.values(l).flat()) { assert.equal(speechProblem(s), null, s); assert.ok(!s.includes('undefined')); }
    if (language !== 'english') assert.ok(l.opening.includes(gender === 'male' ? 'रहा हूँ' : 'रही हूँ'));
  }
  const p = systemPrompt({ onBehalfOf: 'X', role: 'support', purpose: 'Ask' });
  assert.match(p, /say plainly that you are an AI assistant/); assert.match(p, /Never ask for or repeat an OTP/);
});

test('reply times', () => {
  assert.equal(median([3, 1, 2]), 2); assert.equal(percentile([1, 2, 3, 4], 95), 4); assert.equal(median([]), null);
  const m = new TurnMetrics(); m.begin(1000, 'a b'); m.mark('firstWord', 1400); m.mark('firstWord', 1500); const t = m.finish(1700);
  assert.equal(t.replyMs, 700); assert.equal(t.stages.firstWord, 400); assert.equal(m.summary().medianMs, 700);
});
