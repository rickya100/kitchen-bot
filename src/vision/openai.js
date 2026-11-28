// Any OpenAI-compatible chat API with vision: Cloudflare's own /ai/v1 endpoint,
// Google Gemini's OpenAI endpoint, OpenRouter, a local Ollama, and so on.
// Set VISION_BASE_URL, VISION_API_KEY and VISION_MODEL.

import { LIST_PROMPT, parseListReply, dataUrl } from './prompt.js';

export class OpenAICompatibleVision {
  constructor({ baseUrl, apiKey, model }) {
    if (!baseUrl || !model) throw new Error('VISION_BASE_URL and VISION_MODEL are required for the openai provider');
    this.url = baseUrl.replace(/\/$/, '') + '/chat/completions';
    this.key = apiKey;
    this.model = model;
  }

  async readList(buffer, mimeType) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(this.key ? { Authorization: `Bearer ${this.key}` } : {}) },
      body: JSON.stringify({
        model: this.model,
        temperature: 0.1,
        max_tokens: 800,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: LIST_PROMPT },
              { type: 'image_url', image_url: { url: dataUrl(buffer, mimeType) } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error?.message || `HTTP ${res.status}`);
    return parseListReply(json.choices?.[0]?.message?.content);
  }
}
