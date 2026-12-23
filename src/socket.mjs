// A WebSocket client with the two things every provider needs: a clear error when it cannot connect,
// and no key in any message.
import WebSocket from 'ws';

export class ProviderError extends Error {
  constructor(provider, message, { status = null, fatal = true } = {}) {
    super(`${provider}: ${message}`);
    this.provider = provider;
    this.status = status;
    this.fatal = fatal;
  }
}

const HINT = {
  401: 'the key was not accepted. Check it in the agent settings.',
  402: 'the account has no credit left.',
  403: 'the key is not allowed to use this service or model.',
  404: 'this model is not available to the key.',
  429: 'too many requests, or the account limit is reached.',
};
export const statusHint = (status, body = '') => HINT[status] || `the service answered ${status}${body ? ` (${String(body).replace(/\s+/g, ' ').slice(0, 160)})` : ''}.`;

export function openSocket(provider, url, { headers = {}, protocols, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocols, { headers, handshakeTimeout: timeoutMs, perMessageDeflate: false });
    let settled = false;
    const fail = (e) => { if (!settled) { settled = true; reject(e); try { ws.terminate(); } catch { /* closed */ } } };
    ws.once('open', () => { settled = true; ws._socket?.setNoDelay?.(true); resolve(ws); });
    ws.once('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (d) => { if (body.length < 400) body += d; });
      res.on('end', () => fail(new ProviderError(provider, statusHint(res.statusCode, body), { status: res.statusCode })));
      setTimeout(() => fail(new ProviderError(provider, statusHint(res.statusCode), { status: res.statusCode })), 1000).unref();
    });
    ws.on('error', (e) => fail(new ProviderError(provider, /handshake has timed out/i.test(e.message) ? 'no answer. Check the internet connection.' : `cannot connect (${e.code || e.message}).`)));
  });
}

export const send = (ws, obj) => { if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(obj)); return true; } return false; };
export const parse = (data) => { try { return JSON.parse(data.toString()); } catch { return null; } };
export const closeSocket = (ws) => { if (!ws) return; ws.removeAllListeners('message'); try { ws.close(); } catch { /* closed */ } setTimeout(() => { try { ws.terminate(); } catch { /* closed */ } }, 1500).unref(); };
