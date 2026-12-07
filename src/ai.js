// Text model for understanding plain English and tidying recipes.
// Cloudflare Workers AI, same account and token as photo reading, free tier
// (10,000 neurons a day; one chat message uses roughly 30, one recipe ~300).
// Off when TEXT_AI=off or Cloudflare isn't set up: the bot then only knows
// its fixed commands.

const DEFAULT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

export class CloudflareText {
  constructor({ accountId, apiToken, model = DEFAULT_MODEL }) {
    if (!accountId || !apiToken) throw new Error('CF_ACCOUNT_ID and CF_API_TOKEN are required');
    this.url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
    this.token = apiToken;
    this.model = model;
  }

  /** Ask for JSON; returns the parsed object (or throws). */
  async json(system, user, { maxTokens = 400 } = {}) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: maxTokens,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(45_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.success === false) {
      throw new Error(body.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`);
    }
    const out = body.result?.response ?? body.result?.choices?.[0]?.message?.content;
    return parseJsonReply(out);
  }
}

/** Pull the first JSON object out of a model reply, tolerating code fences and chatter. */
export function parseJsonReply(reply) {
  if (reply && typeof reply === 'object') return reply;
  const text = String(reply ?? '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('the model did not return JSON');
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error('the model returned JSON I could not parse');
  }
}

export function makeText(env = process.env) {
  const setting = (env.TEXT_AI || 'cloudflare').toLowerCase();
  if (setting === 'off' || setting === 'none') return null;
  if (!env.CF_ACCOUNT_ID || !env.CF_API_TOKEN) return null;
  return new CloudflareText({ accountId: env.CF_ACCOUNT_ID, apiToken: env.CF_API_TOKEN, model: env.TEXT_MODEL || undefined });
}
