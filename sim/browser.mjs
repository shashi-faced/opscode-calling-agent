// The microphone page in a real (hidden) Chrome with a sound file as microphone, against the stand-in services.
//   node sim/browser.mjs [setup] [screenshot.png]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { startProviders, KEYS } from './providers.mjs';
import { SCRIPT, REPLIES } from './scenarios.mjs';
import { SETUPS } from './call.mjs';
import { sentence } from './sound.mjs';
import { mulawToPcm, silence } from '../src/audio/mulaw.mjs';
import { writeWav } from '../src/audio/wav.mjs';

const [setup = 'sarvam+claude', shot] = process.argv.slice(2);
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'calling-page-'));
process.env.OPSCODE_CALLING_HOME = HOME;
const { saveSettings, saveSecrets } = await import('../src/settings.mjs');
const { startTalkServer } = await import('../src/talk/server.mjs');
const providers = await startProviders({ script: SCRIPT, replies: REPLIES, seed: 5 });
process.env.OPSCODE_CALLING_ENDPOINTS = JSON.stringify(providers.endpoints);
saveSettings(SETUPS[setup].settings);
saveSecrets(Object.fromEntries(SETUPS[setup].keys.map((k) => [k, KEYS[k]])));
const talk = await startTalkServer();

// The "microphone": quiet while the opening line plays, then sentences with room for the answers.
const wav = path.join(HOME, 'mic.wav');
const track = Buffer.concat([silence(12_000), sentence(1, SCRIPT[1], { loud: 9000 }), silence(7500), sentence(5, SCRIPT[5], { loud: 9000 }), silence(20_000)]);
writeWav(wav, [mulawToPcm(track)], 8000);

const chrome = spawn('google-chrome', ['--headless=new', '--no-first-run', '--disable-gpu', '--mute-audio', `--user-data-dir=${path.join(HOME, 'chrome')}`, '--remote-debugging-port=0', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`, '--autoplay-policy=no-user-gesture-required', '--window-size=900,1100', 'about:blank'], { env: { ...process.env, HOME, XDG_DATA_HOME: HOME, XDG_CONFIG_HOME: HOME }, stdio: ['ignore', 'ignore', 'pipe'] });
const stop = (code) => { chrome.kill('SIGTERM'); talk.close(); providers.close(); setTimeout(() => { fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 5 }); process.exit(code); }, 700); };
const browser = await new Promise((resolve, reject) => { let e = ''; chrome.stderr.on('data', (d) => { e += d; const m = /DevTools listening on (ws:\S+)/.exec(e); if (m) resolve(m[1]); }); setTimeout(() => reject(new Error('Chrome did not start')), 20_000); });
const port = new URL(browser).port;
const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((r) => { ws.once('open', r); });
let n = 0; const wait = new Map(); const complaints = [];
ws.on('message', (d) => { const m = JSON.parse(d); if (m.id) wait.get(m.id)?.(m.result); if (m.method === 'Runtime.exceptionThrown') complaints.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') complaints.push(m.params.entry.text); });
const cdp = (method, params = {}) => new Promise((r) => { const id = ++n; wait.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const js = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
await cdp('Runtime.enable'); await cdp('Log.enable'); await cdp('Page.enable');
await cdp('Page.navigate', { url: talk.url });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
await sleep(800);
console.log('engine:', await js("document.getElementById('engine').textContent"));
await js("document.getElementById('start').click()");
let shotTaken = false; let state;
for (let i = 0; i < 110; i++) {
  await sleep(500);
  state = await js("({lines:[...document.querySelectorAll('#lines li')].map(l=>l.className+': '+l.lastChild.textContent),msg:document.getElementById('msg').textContent,last:document.getElementById('last').textContent,typical:document.getElementById('typical').textContent,summary:document.getElementById('summary').textContent,state:document.getElementById('state').textContent,sources:sources.length})");
  if (shot && !shotTaken && state.lines.length >= 3) { fs.writeFileSync(shot, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64')); shotTaken = true; }
  if (state.summary || /stopped|lost|cannot|did not|Missing/.test(state.msg)) break;
}
console.log(JSON.stringify(state, null, 1));
if (complaints.length) console.log('page errors:', complaints);
const ok = state.lines.some((l) => l.startsWith('person: ')) && state.lines.some((l) => /AI assistant/.test(l)) && /finished/.test(state.msg) && !!state.summary && !complaints.length;
console.log(ok ? 'PASS' : 'FAIL');
stop(ok ? 0 : 1);
