// G.711 µ-law, the sound format of phone lines: 8,000 samples a second, one byte each.
const BIAS = 0x84;
const CLIP = 32635;

export const FRAME_MS = 20;
export const FRAME_BYTES = 160; // 20 ms at 8 kHz
export const SILENCE_BYTE = 0xff;

const DECODE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  const magnitude = (((mantissa << 3) + BIAS) << exponent) - BIAS;
  DECODE[i] = sign ? -magnitude : magnitude;
}

export function encodeSample(sample) {
  let s = sample;
  let sign = 0;
  if (s < 0) { s = -s; sign = 0x80; }
  if (s > CLIP) s = CLIP;
  s += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; exponent--, mask >>= 1);
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

export const decodeSample = (byte) => DECODE[byte];

/** µ-law bytes to 16-bit samples. */
export function mulawToPcm(buf) {
  const out = new Int16Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = DECODE[buf[i]];
  return out;
}

/** 16-bit samples to µ-law bytes. */
export function pcmToMulaw(pcm) {
  const out = Buffer.allocUnsafe(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = encodeSample(pcm[i]);
  return out;
}

export const silence = (ms) => Buffer.alloc(Math.round(ms * 8), SILENCE_BYTE);
export const msOf = (bytes) => bytes / 8;
export const bytesOf = (ms) => Math.round(ms * 8);

/** Little-endian 16-bit buffer <-> samples. */
export function bufferToPcm(buf) {
  const n = buf.length >> 1;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2);
  return out;
}
export function pcmToBuffer(pcm) {
  const out = Buffer.allocUnsafe(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) out.writeInt16LE(pcm[i], i * 2);
  return out;
}
