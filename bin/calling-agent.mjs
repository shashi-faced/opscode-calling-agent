#!/usr/bin/env node
// Opscode Calling Agent CLI. Same contract as the other Opscode package agents:
//   agent-manifest            manifest + tool definitions for the Agent Store
//   tools                     tool definitions
//   tool <name> '<json>'      run a tool (also --b64 <base64 json>, @file), prints one JSON line { ok, text, data }
//   doctor                    what is set up and what is missing
// and for the calls themselves: run-call <id> (started by the app), talk, sim.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const cmd = argv[0];
const flags = {};
const pos = [];
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    flags[k] = v ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
  } else pos.push(a);
}
const done = (obj, code = 0) => { process.stdout.write(`${JSON.stringify(obj)}\n`, () => process.exit(code)); };
const progress = (p) => { if (typeof flags['progress-file'] === 'string') { try { fs.writeFileSync(flags['progress-file'], JSON.stringify({ ...p, at: Date.now() })); } catch { /* ignore */ } } };

const HELP = `opscode-calling-agent: phones one number you confirm and talks

Commands:
  agent-manifest              Manifest + tools for the Opscode Agent Store
  tools                       Tool definitions (JSON)
  tool <name> '<json>'        Run a tool (or --b64 <base64 json>, or @file.json)
  doctor                      What is set up and what is missing
  talk                        Talk to the agent with this laptop's microphone (no phone)
  sim                         Simulated calls with stand-in services, and a reply-time report`;

async function main() {
  switch (cmd) {
    case 'agent-manifest': {
      const { TOOL_DEFS } = await import('../src/tools.mjs');
      const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'agent', 'manifest.json'), 'utf8'));
      return done({ ok: true, manifest: { ...manifest, package: { installDir: ROOT, entry: 'bin/calling-agent.mjs', runtime: 'node', nodePath: process.execPath, tools: TOOL_DEFS } } });
    }
    case 'tools': return done({ ok: true, tools: (await import('../src/tools.mjs')).TOOL_DEFS });
    case 'tool': {
      const { runTool } = await import('../src/tools.mjs');
      let params = {};
      const raw = pos[1] ?? flags.params;
      if (typeof flags.b64 === 'string') params = JSON.parse(Buffer.from(flags.b64, 'base64').toString('utf8'));
      else if (typeof raw === 'string') params = raw.startsWith('@') ? JSON.parse(fs.readFileSync(raw.slice(1), 'utf8')) : JSON.parse(raw);
      const r = await runTool(pos[0], params, { onProgress: progress });
      return done(r, r.ok ? 0 : 1);
    }
    case 'doctor': {
      const { runTool } = await import('../src/tools.mjs');
      const r = await runTool('call_setup_status');
      return done({ ...r, node: process.version });
    }
    case 'run-call': { const { runCall } = await import('../src/runner.mjs'); return runCall(pos[0]); }
    case 'talk': {
      const { startTalkServer } = await import('../src/talk/server.mjs');
      const { talkFile } = await import('../src/talk/start.mjs');
      const { writeJson } = await import('../src/store.mjs');
      const quit = () => { fs.rmSync(talkFile(), { force: true }); process.exit(0); };
      const t = await startTalkServer({ onIdle: quit });
      writeJson(talkFile(), { url: t.url, pid: process.pid });
      process.on('SIGTERM', quit);
      process.on('SIGINT', quit);
      if (!flags['no-open']) {
        process.stdout.write(`Open this page in your browser: ${t.url}\nPress Ctrl+C to stop.\n`);
        spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [t.url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
      }
      return undefined;
    }
    case 'sim': return import('../sim/run.mjs');
    case undefined: case 'help': case '--help': case '-h':
      process.stdout.write(`${HELP}\n`);
      return done({ ok: true, root: ROOT });
    default: return done({ ok: false, text: `Unknown command "${cmd}".` }, 1);
  }
}
main().catch((e) => done({ ok: false, text: e.message }, 1));
