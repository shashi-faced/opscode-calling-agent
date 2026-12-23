// Claude as the text brain, through the official SDK, streaming.
import Anthropic from '@anthropic-ai/sdk';
import { warmFetch } from '../http.mjs';
import { ProviderError, statusHint } from '../socket.mjs';

export const CLAUDE_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'];

export class ClaudeLlm {
  // The address is always given: otherwise the SDK would take one, or another sign-in, from the environment.
  constructor({ apiKey, model = 'claude-haiku-5-5', base = 'https://api.anthropic.com' }) {
    this.model = model;
    this.fetch = warmFetch();
    this.client = new Anthropic({ apiKey, authToken: null, baseURL: base, fetch: this.fetch, maxRetries: 0, timeout: 20_000 });
  }

  #params(system, messages, maxTokens) {
    const p = {
      model: this.model,
      max_tokens: maxTokens,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages,
      output_config: { effort: 'low' },
    };
    // Thinking before the first word is silence on a phone. Haiku can switch it off; Sonnet and Opus 5.6 cannot.
    if (this.model.startsWith('claude-haiku')) p.thinking = { type: 'disabled' };
    return p;
  }

  #stream(p, options) {
    if (this.model.startsWith('claude-haiku')) return this.client.messages.stream(p, options);
    // If a safety check declines a turn, another model answers it instead of leaving silence on the line.
    return this.client.beta.messages.stream({ ...p, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, options);
  }

  /** Opens connections and stores the instructions in the provider's cache before the phone rings. */
  async warm({ system, connections = 3 }) {
    const p = { ...this.#params(system, [{ role: 'user', content: 'Hello' }], 0) };
    try {
      await this.client.messages.create(p);
      await Promise.all(Array.from({ length: connections - 1 }, () => this.client.messages.create(p)));
    } catch (e) { throw this.#explain(e); }
  }

  /** Streams a reply. Calls onText for each piece. Resolves { text, refused }. */
  async stream({ system, messages, onText, maxTokens = 220, signal }) {
    let text = '';
    try {
      const s = this.#stream(this.#params(system, messages, maxTokens), { signal });
      for await (const ev of s) {
        if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') { text += ev.delta.text; onText?.(ev.delta.text); }
      }
      const m = await s.finalMessage();
      return { text, refused: m.stop_reason === 'refusal', usage: m.usage };
    } catch (e) {
      if (signal?.aborted) return { text, aborted: true };
      throw this.#explain(e);
    }
  }

  #explain(e) {
    if (e instanceof Anthropic.APIError && e.status) {
      const credit = /credit balance/i.test(e.message);
      return new ProviderError('Claude', credit ? 'the account has no credit left.' : statusHint(e.status, e.error?.error?.message || ''), { status: e.status });
    }
    return e instanceof Anthropic.APIConnectionError ? new ProviderError('Claude', 'cannot connect.') : e;
  }

  close() { this.fetch.close(); }
}
