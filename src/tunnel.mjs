// Makes the media server reachable for the phone company while a call runs. Never installs anything.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Where a program is, or null. Also looks in ~/.local/bin, which a desktop app may not have in its PATH. */
export function findProgram(name) {
  const dirs = [...(process.env.PATH || '').split(path.delimiter), path.join(process.env.HOME || '', '.local', 'bin'), '/usr/local/bin'];
  for (const d of dirs) { const p = path.join(d, name); try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ } }
  return null;
}

const HOW = {
  cloudflared: 'The connection program "cloudflared" is not installed on this laptop. The phone company cannot reach the agent without it.',
  ngrok: 'The program "ngrok" is not installed on this laptop.',
};

export async function openTunnel({ kind, port, publicUrl, timeoutMs = 25_000 }) {
  if (kind === 'own') {
    if (!publicUrl) throw new Error('Your own public address is missing in the agent settings.');
    return { url: publicUrl.replace(/\/$/, ''), close() {} };
  }
  const bin = findProgram(kind);
  if (!bin) throw new Error(HOW[kind]);
  const args = kind === 'ngrok' ? ['http', String(port), '--log', 'stdout', '--log-format', 'logfmt'] : ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`];
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const close = () => { if (child.exitCode === null) child.kill('SIGTERM'); };
  const pattern = kind === 'ngrok' ? /url=(https:\/\/[^\s"]+)/ : /(https:\/\/[a-z0-9-]+\.trycloudflare\.com)/;
  return new Promise((resolve, reject) => {
    let seen = '';
    const t = setTimeout(() => { close(); reject(new Error(`${kind} did not open a public address in time.`)); }, timeoutMs);
    const look = (d) => { seen = (seen + d).slice(-20_000); const m = pattern.exec(seen); if (m) { clearTimeout(t); resolve({ url: m[1], close, child }); } };
    child.stdout.on('data', look);
    child.stderr.on('data', look);
    child.once('error', (e) => { clearTimeout(t); reject(new Error(`${kind} could not be started: ${e.message}`)); });
    child.once('exit', (code) => { clearTimeout(t); reject(new Error(`${kind} stopped (${code}). ${/authtoken/i.test(seen) ? 'It needs your ngrok account token first.' : ''}`.trim())); });
  });
}

/** Fetches our own address from outside until it answers. Returns the round trip in ms (best of three). */
export async function checkTunnel(pingUrl, expect, { timeoutMs = 30_000, firstWaitMs = 0 } = {}) {
  const until = Date.now() + timeoutMs;
  if (firstWaitMs) await new Promise((r) => { setTimeout(r, firstWaitMs); }); // a new name needs a moment to become known
  let last = 'no answer';
  while (Date.now() < until) {
    try {
      const r = await fetch(pingUrl, { signal: AbortSignal.timeout(5000), cache: 'no-store' });
      if (r.ok && (await r.text()) === expect) {
        let best = Infinity;
        for (let i = 0; i < 3; i++) { const t = performance.now(); await (await fetch(pingUrl, { signal: AbortSignal.timeout(5000) })).text(); best = Math.min(best, performance.now() - t); }
        return Math.round(best);
      }
      last = `status ${r.status}`;
    } catch (e) { last = e.cause?.code || e.name; }
    await new Promise((r) => { setTimeout(r, 1000); });
  }
  throw new Error(`The public address does not lead back to this laptop (${last}). No call was made.`);
}
