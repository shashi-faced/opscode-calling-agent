// The two small servers of a running call, both on this laptop only:
// - the media server, which the tunnel makes reachable for the phone company during the call;
// - the control server (hang up, status), which the tunnel never reaches.
import http from 'node:http';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { WebSocketServer } from 'ws';
import { safeEqual } from './telephony/base.mjs';

const listen = (server, port) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve(server.address().port)); });
const readBody = (req, max = 64_000) => new Promise((resolve, reject) => {
  let n = 0;
  const parts = [];
  req.on('data', (d) => { n += d.length; if (n > max) { reject(new Error('too large')); req.destroy(); } else parts.push(d); });
  req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
  req.on('error', reject);
});

export class MediaServer extends EventEmitter {
  constructor({ carrier, log = () => {} }) {
    super();
    this.carrier = carrier;
    this.log = log;
    this.token = crypto.randomBytes(16).toString('hex'); // made for this call only
    this.publicBase = null; // https://… , known once the tunnel is up
    this.stream = null;
    this.http = http.createServer((req, res) => this.#request(req, res).catch(() => { if (!res.headersSent) res.writeHead(400); res.end(); }));
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false });
    this.http.on('upgrade', (req, socket, head) => this.#upgrade(req, socket, head));
  }

  async start(port = 0) { this.port = await listen(this.http, port); return this.port; }
  url(what) { return `${this.publicBase}/c/${this.token}/${what}`; }
  get streamUrl() { return this.url('stream').replace(/^http/, 'ws'); }

  #part(req) {
    const m = /^\/c\/([a-f0-9]{32})\/([a-z]+)(?:\?.*)?$/.exec(req.url || '');
    return m && safeEqual(m[1], this.token) ? m[2] : null;
  }

  async #request(req, res) {
    const part = this.#part(req);
    if (part === 'ping') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(this.token.slice(0, 8)); return; }
    if (part !== 'answer' && part !== 'status') { res.writeHead(404); res.end(); return; }
    const body = req.method === 'POST' ? await readBody(req) : '';
    let params = {};
    if (/json/.test(req.headers['content-type'] || '')) { try { params = JSON.parse(body); } catch { /* stays empty */ } } else params = Object.fromEntries(new URLSearchParams(body));
    if (!this.carrier.verifyHttp({ url: this.url(part), method: req.method, params, headers: req.headers })) {
      this.log('refused_request', { part });
      res.writeHead(403); res.end(); return;
    }
    if (part === 'answer') {
      this.emit('answered', params);
      const a = this.carrier.answer({ streamUrl: this.streamUrl });
      res.writeHead(200, { 'content-type': a.type });
      res.end(a.body);
      return;
    }
    const s = this.carrier.status(params);
    if (s.state) this.emit('status', s);
    res.writeHead(200); res.end();
  }

  #upgrade(req, socket, head) {
    const no = (code) => { socket.write(`HTTP/1.1 ${code} No\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (this.#part(req) !== 'stream') { no(404); return; }
    if (this.stream) { this.log('second_stream_refused', {}); no(409); return; }
    if (!this.carrier.verifyWs({ url: this.streamUrl, headers: req.headers })) { this.log('refused_stream', {}); no(403); return; }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      socket.setNoDelay(true);
      this.stream = this.carrier.stream(ws);
      this.stream.once('ready', () => this.emit('stream', this.stream));
      this.stream.once('closed', () => this.emit('stream_closed'));
    });
  }

  close() { for (const c of this.wss.clients) c.terminate(); this.wss.close(); this.http.close(); this.http.closeAllConnections?.(); }
}

export class ControlServer {
  constructor({ onHangUp, getState }) {
    this.token = crypto.randomBytes(24).toString('hex');
    this.http = http.createServer((req, res) => {
      // The browser cannot call this by accident or by a hostile page: the token is required in a header.
      if (!safeEqual(req.headers['x-call-token'], this.token)) { res.writeHead(403); res.end(); return; }
      if (req.method === 'POST' && req.url === '/hangup') { onHangUp(); res.writeHead(200); res.end('{"ok":true}'); return; }
      if (req.method === 'GET' && req.url === '/state') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(getState())); return; }
      res.writeHead(404); res.end();
    });
  }
  async start() { this.port = await listen(this.http, 0); return { port: this.port, token: this.token }; }
  close() { this.http.close(); this.http.closeAllConnections?.(); }
}
