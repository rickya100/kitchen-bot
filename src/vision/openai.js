// Any OpenAI-compatible chat API with vision: Cloudflare's own /ai/v1 endpoint,
// Google Gemini's OpenAI endpoint, OpenRouter, a local Ollama, and so on.
// Set VISION_BASE_URL, VISION_API_KEY and VISION_MODEL.

import { LIST_PROMPT, RECIPE_PROMPT, parseListOrRecipe, dataUrl } from './prompt.js';
import { parseJsonReply } from '../ai.js';

export class OpenAICompatibleVision {
  constructor({ baseUrl, apiKey, model }) {
    if (!baseUrl || !model) throw new Error('VISION_BASE_URL and VISION_MODEL are required for the openai provider');
    this.url = baseUrl.replace(/\/$/, '') + '/chat/completions';
    this.key = apiKey;
    this.model = model;
  }

  async readList(buffer, mimeType) {
    return parseListOrRecipe(await this.ask(LIST_PROMPT, buffer, mimeType));
  }

  async readRecipe(buffer, mimeType) {
    return parseJsonReply(await this.ask(RECIPE_PROMPT, buffer, mimeType, 1500));
  }

  async ask(prompt, buffer, mimeType, maxTokens = 800) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(this.key ? { Authorization: `Bearer ${this.key}` } : {}) },
      body: JSON.stringify({
        model: this.model,
        temperature: 0.1,
        max_tokens: maxTokens,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: dataUrl(buffer, mimeType) } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error?.message || `HTTP ${res.status}`);
    return json.choices?.[0]?.message?.content;
  }
}
