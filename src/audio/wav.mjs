// WAV files: 16-bit PCM, any number of channels.
import fs from 'node:fs';
import { pcmToBuffer, bufferToPcm } from './mulaw.mjs';

export function wavBytes(channels, rate = 8000) {
  const n = Math.max(...channels.map((c) => c.length), 0);
  const inter = new Int16Array(n * channels.length);
  channels.forEach((c, k) => { for (let i = 0; i < c.length; i++) inter[i * channels.length + k] = c[i]; });
  const data = pcmToBuffer(inter);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels.length, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2 * channels.length, 28);
  h.writeUInt16LE(2 * channels.length, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
export const writeWav = (file, channels, rate = 8000) => fs.writeFileSync(file, wavBytes(channels, rate), { mode: 0o600 });

export function readWav(file) {
  const b = fs.readFileSync(file);
  let p = 12, rate = 8000, channels = 1;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4);
    const size = b.readUInt32LE(p + 4);
    if (id === 'fmt ') { channels = b.readUInt16LE(p + 10); rate = b.readUInt32LE(p + 12); }
    if (id === 'data') return { rate, channels, pcm: bufferToPcm(b.subarray(p + 8, Math.min(b.length, p + 8 + size))) };
    p += 8 + size + (size & 1);
  }
  throw new Error('No sound data in this WAV file.');
}
