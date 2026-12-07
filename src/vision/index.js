// Pick the vision provider from VISION_PROVIDER. Adding another one means
// writing a class with readList(buffer, mimeType) -> [{item, qty, unit}].

import { CloudflareVision } from './cloudflare.js';
import { OpenAICompatibleVision } from './openai.js';

export function makeVision(env = process.env) {
  const provider = (env.VISION_PROVIDER || 'cloudflare').toLowerCase();
  switch (provider) {
    case 'cloudflare':
      return new CloudflareVision({ accountId: env.CF_ACCOUNT_ID, apiToken: env.CF_API_TOKEN, model: env.VISION_MODEL || undefined });
    case 'openai':
      return new OpenAICompatibleVision({ baseUrl: env.VISION_BASE_URL, apiKey: env.VISION_API_KEY, model: env.VISION_MODEL });
    case 'none':
      { const off = async () => { throw new Error('photo reading is switched off'); }; return { readList: off, readRecipe: off }; }
    default:
      throw new Error(`Unknown VISION_PROVIDER "${provider}" (use cloudflare, openai or none)`);
  }
}
