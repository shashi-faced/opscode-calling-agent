// One folder per call: call.json (state), transcript.jsonl, log.jsonl. The running call is a separate process;
// the call card and the tools read these files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dir, readJson, writeJson, alive } from './store.mjs';

export const PENDING_MS = 15 * 60_000;
const ID = /^\d{8}-\d{6}-[a-f0-9]{4}$/;
export const FINAL = new Set(['ended', 'failed', 'expired', 'cancelled']);

export const callDir = (id) => { if (!ID.test(String(id))) throw new Error('Unknown call.'); return path.join(dir('calls'), id); };
const file = (id) => path.join(callDir(id), 'call.json');

export function createCall(data) {
  const t = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const id = `${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
  fs.mkdirSync(callDir(id), { recursive: true, mode: 0o700 });
  const call = { id, status: 'waiting', createdAt: t.getTime(), ...data };
  writeJson(file(id), call);
  return call;
}

/** The current state; a call whose process died, or that nobody confirmed, is reported as such. */
export function getCall(id) {
  const c = readJson(file(id));
  if (!c) throw new Error('Unknown call.');
  if (c.status === 'waiting' && Date.now() - c.createdAt > PENDING_MS) c.status = 'expired';
  if (!FINAL.has(c.status) && c.status !== 'waiting' && !alive(c.pid) && Date.now() - (c.confirmedAt || 0) > 8000) {
    c.status = 'failed';
    c.error ||= 'The call program stopped unexpectedly.';
    if (c.carrierCallId) c.error += ' If the phone is still connected, hang up there.';
  }
  return c;
}

export function updateCall(id, patch) {
  const c = { ...readJson(file(id)), ...patch, updatedAt: Date.now() };
  writeJson(file(id), c);
  return c;
}

export function listCalls(limit = 200) {
  let ids = [];
  try { ids = fs.readdirSync(dir('calls')).filter((x) => ID.test(x)).sort().reverse(); } catch { /* none yet */ }
  return ids.slice(0, limit).map((id) => { try { return getCall(id); } catch { return null; } }).filter(Boolean);
}

export const activeCall = () => listCalls(20).find((c) => !FINAL.has(c.status) && c.status !== 'waiting') || null;

/** Only one confirmation wins, even if the button is pressed twice. */
export function claim(id) {
  try { fs.closeSync(fs.openSync(path.join(callDir(id), 'confirmed'), 'wx', 0o600)); return true; } catch { return false; }
}

const append = (id, name, e) => fs.appendFileSync(path.join(callDir(id), name), `${JSON.stringify(e)}\n`, { mode: 0o600 });
export const addLog = (id, e) => append(id, 'log.jsonl', e);
export const writeTranscript = (id, entries) => fs.writeFileSync(path.join(callDir(id), 'transcript.jsonl'), entries.map((e) => `${JSON.stringify(e)}\n`).join(''), { mode: 0o600 });
export function readTranscript(id) {
  try { return fs.readFileSync(path.join(callDir(id), 'transcript.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}

/** Deletes calls older than the chosen number of days. The do-not-call list stays. */
export function cleanUp(keepDays) {
  const limit = Date.now() - keepDays * 86_400_000;
  let n = 0;
  for (const c of listCalls(5000)) if (c.createdAt < limit) { fs.rmSync(callDir(c.id), { recursive: true, force: true }); n++; }
  return n;
}

const dncFile = () => path.join(dir(), 'do-not-call.json');
export const doNotCallList = () => readJson(dncFile(), []);
export function addDoNotCall(number, reason) {
  const l = doNotCallList();
  if (!l.some((x) => x.number === number)) { l.push({ number, reason, at: Date.now() }); writeJson(dncFile(), l); }
}
