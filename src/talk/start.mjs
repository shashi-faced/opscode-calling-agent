// Starts the microphone page in the background and tells the app its address.
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dir, readJson, alive } from '../store.mjs';
import fs from 'node:fs';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'calling-agent.mjs');
export const talkFile = () => path.join(dir(), 'talk.json');

export async function startTalk() {
  const running = readJson(talkFile());
  if (running?.url && alive(running.pid)) return { ok: true, text: `Open ${running.url}`, data: { url: running.url } };
  fs.rmSync(talkFile(), { force: true });
  const child = spawn(process.execPath, [BIN, 'talk', '--no-open'], { detached: true, stdio: 'ignore', env: process.env });
  child.unref();
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => { setTimeout(r, 100); });
    const t = readJson(talkFile());
    if (t?.url && t.pid === child.pid) return { ok: true, text: `Open ${t.url}`, data: { url: t.url } };
  }
  return { ok: false, text: 'The microphone page did not start.' };
}
