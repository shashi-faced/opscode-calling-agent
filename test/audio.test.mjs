import test from 'node:test';
import assert from 'node:assert/strict';
import { mulawToPcm, pcmToMulaw, silence, bufferToPcm, pcmToBuffer, FRAME_BYTES } from '../src/audio/mulaw.mjs';
import { Resampler } from '../src/audio/resample.mjs';
import { VoiceDetector, loudness } from '../src/audio/vad.mjs';
import { wavBytes } from '../src/audio/wav.mjs';
import { Playout } from '../src/engine/playout.mjs';

const tone = (ms, hz, loud, rate = 8000) => Int16Array.from({ length: (ms * rate) / 1000 }, (_, i) => loud * Math.sin((2 * Math.PI * hz * i) / rate));
const frames = (buf) => Array.from({ length: Math.floor(buf.length / FRAME_BYTES) }, (_, i) => buf.subarray(i * FRAME_BYTES, (i + 1) * FRAME_BYTES));

test('µ-law: known values and small error', () => {
  assert.equal(pcmToMulaw(Int16Array.of(0))[0], 0xff);
  assert.equal(mulawToPcm(Buffer.from([0x80]))[0], 32124);
  assert.equal(mulawToPcm(Buffer.from([0x00]))[0], -32124);
  const p = tone(100, 440, 12000);
  const q = mulawToPcm(pcmToMulaw(p));
  p.forEach((v, i) => assert.ok(Math.abs(v - q[i]) <= Math.max(16, Math.abs(v) * 0.05)));
  assert.deepEqual([...bufferToPcm(pcmToBuffer(p))], [...p]);
});

test('resampling in pieces keeps pitch, length and has no seams', () => {
  for (const [from, to] of [[48000, 8000], [44100, 8000], [22050, 8000], [16000, 8000], [8000, 16000]]) {
    const p = tone(1000, 300, 10000, from);
    const r = new Resampler(from, to);
    const out = [];
    for (let i = 0; i < p.length; i += 777) out.push(...r.push(p.subarray(i, i + 777)));
    assert.ok(Math.abs(out.length - to) < 20, `${from}→${to}: ${out.length}`);
    let cross = 0; let jump = 0;
    for (let i = 1; i < out.length; i++) { if ((out[i] >= 0) !== (out[i - 1] >= 0)) cross++; jump = Math.max(jump, Math.abs(out[i] - out[i - 1])); }
    assert.ok(Math.abs(cross / 2 - 300) < 4);
    assert.ok(jump < (2 * Math.PI * 300 * 10000) / to * 1.3, `seam in ${from}→${to}: ${jump}`);
  }
});

test('voice detector: speech yes, silence and steady line noise no', () => {
  const v = new VoiceDetector();
  const hiss = (ms, loud) => pcmToMulaw(Int16Array.from({ length: ms * 8 }, () => (Math.random() * 2 - 1) * loud));
  let r;
  for (const f of frames(silence(500))) { r = v.push(f); assert.equal(r.voiced, false); }
  for (const f of frames(hiss(3000, 120))) r = v.push(f);
  assert.equal(r.active, false, 'hiss is not speech');
  let started = 0;
  for (const f of frames(pcmToMulaw(tone(400, 300, 6000)))) { r = v.push(f); if (r.started) started++; }
  assert.equal(started, 1);
  assert.ok(r.active && r.speechMs >= 380);
  for (const f of frames(hiss(200, 120))) r = v.push(f);
  assert.equal(r.silenceMs, 200);
  v.endStretch();
  assert.equal(v.push(frames(hiss(20, 120))[0]).active, false);
  assert.ok(loudness(silence(20)) < -70);
});

test('one click does not start speech', () => {
  const v = new VoiceDetector();
  for (const f of frames(silence(400))) v.push(f);
  assert.equal(v.push(pcmToMulaw(tone(20, 900, 20000))).started, false);
  for (const f of frames(silence(100))) assert.equal(v.push(f).started, false);
});

test('WAV header', () => { const b = wavBytes([tone(10, 300, 100), tone(10, 300, 100)]); assert.equal(b.toString('ascii', 0, 4), 'RIFF'); assert.equal(b.readUInt16LE(22), 2); assert.equal(b.length, 44 + 80 * 4); });

function player(o = {}) {
  let t = 0;
  const sent = []; let clears = 0;
  const p = new Playout({ sendAudio: (b) => sent.push(b), clear: () => { clears++; } }, { now: () => t, ...o });
  return { p, sent, go: (ms) => { for (let i = 0; i < ms; i += 20) { t += 20; p.tick(); } }, get clears() { return clears; } };
}

test('playback: never more than the lead ahead, finishes after the last sound was heard', () => {
  const x = player();
  let end = null; x.p.on('finished', (e) => { end = e; });
  x.p.begin('a'); x.p.push('a', Buffer.alloc(8000)); // 1 s
  assert.ok(x.p.aheadMs() <= 260 && x.p.aheadMs() >= 240);
  x.p.end('a');
  x.go(980); assert.equal(end, null);
  x.go(60); assert.deepEqual(end, { id: 'a', heardMs: 1000 });
  assert.equal(Buffer.concat(x.sent).length, 8000);
});

test('playback: pause and resume loses nothing and repeats nothing', () => {
  const x = player();
  const src = Buffer.from(Array.from({ length: 8000 }, (_, i) => (i / 160) | 0));
  x.p.begin('a'); x.p.push('a', src); x.p.end('a');
  x.go(400);
  const before = x.sent.length;
  const heard = x.p.pause();
  assert.equal(x.clears, 1);
  assert.equal(heard, 400);
  assert.equal(x.p.speaking, false); assert.equal(x.p.busy, true);
  x.go(500); assert.equal(x.sent.length, before);
  x.p.resume(); x.go(800);
  const after = Buffer.concat(x.sent.slice(before));
  assert.equal(after[0], 20, 'continues with the frame that was not heard');
  assert.equal(after.length, 8000 - 3200);
  assert.equal(x.p.busy, false);
});

test('playback: interruption reports what was heard, late sound is dropped', () => {
  const x = player();
  x.p.begin('a'); x.p.push('a', Buffer.alloc(16000)); x.go(600);
  const r = x.p.cancel();
  assert.equal(r.heardMs, 600); assert.equal(r.droppedMs, 1400);
  assert.equal(x.p.push('a', Buffer.alloc(160)), false);
});

test('playback: gaps in the supply do not count as heard', () => {
  const x = player();
  x.p.begin('a'); x.p.push('a', Buffer.alloc(1600)); x.go(1000);
  assert.equal(x.p.heardMs(), 200); assert.equal(x.p.busy, true);
  x.p.push('a', Buffer.alloc(1600)); x.p.end('a'); x.go(100);
  assert.equal(x.p.heardMs(), 300);
});
