// OpenAI as the text brain: Responses API, streaming.
import { warmFetch, sseEvents } from '../http.mjs';
import { ProviderError, statusHint } from '../socket.mjs';

export const OPENAI_MODELS = ['gpt-6-luna'];

export class OpenAiLlm {
  constructor({ apiKey, model = 'gpt-6-luna', base = 'https://api.openai.com' }) {
    Object.assign(this, { apiKey, model, base });
    this.fetch = warmFetch();
  }

  async #post(body, signal) {
    let res;
    try {
      res = await this.fetch(`${this.base}/v1/responses`, { method: 'POST', signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` }, body: JSON.stringify(body) });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new ProviderError('OpenAI', 'cannot connect.');
    }
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      let msg = '';
      try { msg = JSON.parse(t).error?.message || ''; } catch { /* not JSON */ }
      throw new ProviderError('OpenAI', /quota|billing/i.test(msg) ? 'the account has no credit left.' : statusHint(res.status, msg), { status: res.status });
    }
    return res;
  }

  #body(system, messages, maxTokens) {
    return { model: this.model, instructions: system, input: messages.map((m) => ({ role: m.role, content: m.content })), reasoning: { effort: 'none' }, max_output_tokens: maxTokens, stream: true, store: false };
  }

  async warm({ system, connections = 3 }) {
    const one = async () => { const r = await this.#post(this.#body(system, [{ role: 'user', content: 'Hello' }], 16)); for await (const _ of sseEvents(r.body)); };
    await one();
    await Promise.all(Array.from({ length: connections - 1 }, one));
  }

  async stream({ system, messages, onText, maxTokens = 220, signal }) {
    let text = '';
    let refused = false;
    try {
      const res = await this.#post(this.#body(system, messages, maxTokens), signal);
      for await (const ev of sseEvents(res.body)) {
        if (ev.type === 'response.output_text.delta') { text += ev.delta; onText?.(ev.delta); }
        else if (ev.type === 'response.refusal.delta') refused = true;
        else if (ev.type === 'response.failed' || ev.type === 'error') throw new ProviderError('OpenAI', ev.response?.error?.message || ev.message || 'the reply failed.');
      }
      return { text, refused };
    } catch (e) {
      if (signal?.aborted) return { text, aborted: true };
      throw e;
    }
  }

  close() { this.fetch.close(); }
}
