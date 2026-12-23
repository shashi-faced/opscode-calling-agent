// HTTP connections that stay open. Node closes an idle connection after 4 seconds by default; on a call
// that would mean a new three-trip handshake (0.7 s to the United States) before almost every reply.
import { Agent, fetch as undiciFetch } from 'undici';

export function warmFetch({ keepAliveMs = 240_000, connections = 4 } = {}) {
  const dispatcher = new Agent({ keepAliveTimeout: keepAliveMs, keepAliveMaxTimeout: 600_000, keepAliveTimeoutThreshold: 2000, connections, connect: { timeout: 8000 }, headersTimeout: 20_000, bodyTimeout: 20_000 });
  const f = (url, init = {}) => undiciFetch(url, { ...init, dispatcher });
  f.close = () => dispatcher.destroy().catch(() => {});
  return f;
}

/** Server-sent events from a fetch response body, as parsed JSON. */
export async function* sseEvents(body) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true });
    let at;
    while ((at = buf.search(/\r?\n\r?\n/)) >= 0) {
      const block = buf.slice(0, at);
      buf = buf.slice(at + (buf[at] === '\r' ? 4 : 2));
      const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
      if (data && data !== '[DONE]') { try { yield JSON.parse(data); } catch { /* not JSON: ignore */ } }
    }
  }
}
