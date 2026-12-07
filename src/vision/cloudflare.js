// Cloudflare Workers AI (free tier: 10,000 neurons a day; one photo uses well under 100).
// Default model: Meta Llama 3.2 11B Vision, the model whose image input Cloudflare
// documents. Other vision models (e.g. @cf/meta/llama-4-scout-17b-16e-instruct) are
// sent the image as an OpenAI-style message part instead; set VISION_MODEL to try one.
// REST API, so nothing to deploy on Cloudflare: just an account ID and an API token
// with the "Workers AI" read permission.

import { LIST_PROMPT, RECIPE_PROMPT, parseListOrRecipe, dataUrl } from './prompt.js';
import { parseJsonReply } from '../ai.js';

export class CloudflareVision {
  constructor({ accountId, apiToken, model = '@cf/meta/llama-3.2-11b-vision-instruct' }) {
    if (!accountId || !apiToken) throw new Error('CF_ACCOUNT_ID and CF_API_TOKEN are required for the cloudflare provider');
    this.url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
    this.token = apiToken;
    this.model = model;
    this.agreed = false;
  }

  async run(body) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) {
      const msg = json.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return json.result;
  }

  async readList(buffer, mimeType) {
    return parseListOrRecipe(await this.ask(LIST_PROMPT, buffer, mimeType));
  }

  /** A cookbook photo -> { name, serves, ingredients } (raw; the bot tidies it). */
  async readRecipe(buffer, mimeType) {
    return parseJsonReply(await this.ask(RECIPE_PROMPT, buffer, mimeType, 1500));
  }

  async ask(prompt, buffer, mimeType, maxTokens = 800) {
    const body = /llama-3\.2-11b-vision/.test(this.model)
      ? { prompt, image: Array.from(buffer), max_tokens: maxTokens, temperature: 0.1 }
      : this.messagesBody(prompt, buffer, mimeType, maxTokens);
    let result;
    try {
      result = await this.run(body);
    } catch (err) {
      // Meta's Llama 3.2 Vision needs a one-off "agree" to its licence.
      if (!this.agreed && /agree/i.test(err.message)) {
        await this.run({ prompt: 'agree' });
        this.agreed = true;
        result = await this.run(body);
      } else {
        throw err;
      }
    }
    return result?.response ?? result?.choices?.[0]?.message?.content;
  }

  /** Cheap test that the account ID, token and model work (no photo needed). */
  async ping() {
    if (/llama-3\.2-11b-vision/.test(this.model)) {
      await this.run({ prompt: 'agree' }); // also accepts Meta's licence, once
      this.agreed = true;
    } else {
      await this.run({ messages: [{ role: 'user', content: 'Say OK' }], max_tokens: 5 });
    }
  }

  messagesBody(prompt, buffer, mimeType, maxTokens) {
    return {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: dataUrl(buffer, mimeType) } },
          ],
        },
      ],
      max_tokens: maxTokens,
      temperature: 0.1,
    };
  }
}
