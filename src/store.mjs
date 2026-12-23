// Files of this agent: ~/.opscode/calling-agent, readable only by the user.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const home = () => process.env.OPSCODE_CALLING_HOME || path.join(os.homedir(), '.opscode', 'calling-agent');
export const dir = (...p) => { const d = path.join(home(), ...p); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return d; };

export function readJson(file, fallback = null) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
/** Written to a second file first and then moved, so a crash never leaves half a file. */
export function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
export const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
