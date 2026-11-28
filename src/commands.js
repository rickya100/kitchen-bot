// The bot's brain: takes a message, talks to the store (Google Sheet) and the
// vision provider, and returns the reply text (or null to stay quiet).
// No WhatsApp code in here, so it can be tested with fakes.

import { parseItems, mergeItems, findRow, numbered, formatItem, norm, splitItems, parseItem } from './parse.js';

const PENDING_TTL_MS = 3 * 60 * 60 * 1000; // a photo's "right?" stays open for 3 hours

export const HELP = `Kitchen bot commands:
• *list*: show the shopping list
• *add* milk, 2 tins tomatoes, 500g mince
• *remove* milk (or remove 3)
• *recipes*: show recipe IDs
• *this week* R003 R007: add those recipes' ingredients
• *shop*: tell Rich the list is ready for Tesco
• *done*: after the shop, clear the list (saved to History)
Or just send a photo of the fridge note.`;

export class KitchenBot {
  /**
   * @param {object} deps
   * @param {object} deps.store   - getList, saveList, archive, getRecipes, getIngredients
   * @param {object} deps.vision  - readList(buffer, mimeType) -> [{item, qty, unit}]
   * @param {string} [deps.shopperName] - who fills the basket (shown on "shop")
   * @param {() => Date} [deps.now]
   */
  constructor({ store, vision, shopperName = 'Rich', now = () => new Date() }) {
    this.store = store;
    this.vision = vision;
    this.shopperName = shopperName;
    this.now = now;
    this.pending = null; // { items, by, at }
    this.queue = Promise.resolve();
  }

  /** Run handlers one at a time so two quick messages can't overwrite each other's sheet writes. */
  serial(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  stamp() {
    return this.now().toLocaleString('en-GB', { timeZone: 'Europe/London', dateStyle: 'short', timeStyle: 'short' });
  }

  handleText(text, sender) {
    return this.serial(() => this._handleText(text, sender));
  }

  handleImage(buffer, mimeType, caption, sender) {
    return this.serial(() => this._handleImage(buffer, mimeType, caption, sender));
  }

  async _handleText(raw, sender) {
    // Strip an @mention of the bot or a "bot," prefix.
    const text = raw.trim().replace(/^@\S+\s*/, '').replace(/^bot[,:]?\s+/i, '').trim();
    if (!text) return null;
    const lower = text.toLowerCase();

    // A photo is waiting for "right?" confirmation.
    if (this.pendingActive()) {
      const r = await this.handlePendingReply(text, lower, sender);
      if (r !== undefined) return r;
    }

    let m;
    if (/^(help|\?|commands)$/i.test(lower)) return HELP;

    if (/^(list|ls|show( list)?|what('s| is) on the list\??)$/i.test(lower)) {
      const list = await this.store.getList();
      return list.length ? `🛒 Next shop (${list.length}):\n${numbered(list)}` : 'The list is empty.';
    }

    if ((m = text.match(/^(?:add|need|get|buy|\+)\s*:?\s+(.+)$/is))) {
      const items = parseItems(m[1]);
      if (!items.length) return null;
      return this.addToList(items, { source: 'text', by: sender });
    }

    if ((m = text.match(/^(?:remove|rm|delete|del|got|-)\s*:?\s+(.+)$/is))) {
      return this.removeFromList(m[1]);
    }

    if (/^recipes?$/i.test(lower)) {
      const recipes = await this.store.getRecipes();
      if (!recipes.length) return 'No recipes in the sheet yet.';
      return 'Recipes:\n' + recipes.map((r) => `${r.id} ${r.name}`).join('\n') + '\n\nSay e.g. "this week R001 R003".';
    }

    if ((m = text.match(/^(?:this week|week|cook|recipes?)\s*:?\s+(.+)$/is))) {
      return this.addRecipes(m[1], sender);
    }

    if (/^shop$/i.test(lower)) {
      const list = await this.store.getList();
      if (!list.length) return 'The list is empty, nothing to shop for yet.';
      return `✅ List is ready: ${list.length} item${list.length === 1 ? '' : 's'}.\n${this.shopperName}, open the Claude project and say "fill the Tesco basket from Next Shop". Claude fills the basket, you check out.`;
    }

    if (/^(done|shopped|clear( list)?)$/i.test(lower)) {
      const list = await this.store.getList();
      if (!list.length) return 'The list is already empty.';
      await this.store.archive(list, this.stamp());
      await this.store.saveList([]);
      return `🧾 Done. ${list.length} item${list.length === 1 ? '' : 's'} saved to History and the list is clear.`;
    }

    return null; // ordinary chat between the two of you: stay quiet
  }

  async addToList(items, meta) {
    const list = await this.store.getList();
    const next = mergeItems(list, items, { ...meta, at: this.stamp() });
    await this.store.saveList(next);
    return `Added: ${items.map(formatItem).join(', ')}. ${next.length} on the list.`;
  }

  async removeFromList(arg) {
    const list = await this.store.getList();
    const removed = [];
    const missing = [];
    // Remove highest numbers first so earlier numbers stay valid.
    const queries = splitItems(arg).map((q) => q.trim()).filter(Boolean);
    const idx = [];
    for (const q of queries) {
      const i = findRow(list, q);
      if (i === -1 || idx.includes(i)) missing.push(q);
      else idx.push(i);
    }
    idx.sort((a, b) => b - a).forEach((i) => removed.unshift(list.splice(i, 1)[0]));
    if (removed.length) await this.store.saveList(list);
    const parts = [];
    if (removed.length) parts.push(`Removed: ${removed.map((r) => r.item).join(', ')}.`);
    if (missing.length) parts.push(`Couldn't find: ${missing.join(', ')}. Say "list" to see the numbers.`);
    return parts.join(' ');
  }

  async addRecipes(arg, sender) {
    const recipes = await this.store.getRecipes();
    const chosen = [];
    const unknown = [];
    const tokens = arg.split(/[\s,]+/).filter(Boolean);
    const allIds = tokens.every((t) => /^r?\d{1,4}$/i.test(t) || /^and$/i.test(t));
    if (allIds) {
      for (const t of tokens) {
        if (/^and$/i.test(t)) continue;
        const id = 'R' + t.replace(/^r/i, '').padStart(3, '0');
        const r = recipes.find((x) => x.id.toUpperCase() === id);
        r ? chosen.push(r) : unknown.push(t);
      }
    } else {
      for (const name of splitItems(arg)) {
        const n = norm(name);
        const r = recipes.find((x) => norm(x.name) === n) || recipes.find((x) => norm(x.name).includes(n));
        r ? chosen.push(r) : unknown.push(name);
      }
    }
    if (!chosen.length) return `I couldn't find ${unknown.join(', ')}. Say "recipes" to see the IDs.`;

    const ingredients = await this.store.getIngredients();
    const items = [];
    for (const r of chosen) {
      for (const ing of ingredients.filter((i) => i.recipeId.toUpperCase() === r.id.toUpperCase())) {
        items.push({ item: ing.ingredient, qty: ing.qty, unit: ing.unit, source: r.id });
      }
    }
    if (!items.length) return `${chosen.map((r) => r.name).join(' and ')} ha${chosen.length > 1 ? 've' : 's'} no ingredients in the sheet yet.`;
    const list = await this.store.getList();
    const next = mergeItems(list, items, { by: sender, at: this.stamp() });
    await this.store.saveList(next);
    let reply = `Added ingredients for ${chosen.map((r) => `${r.name} (${r.id})`).join(', ')}: ${items.length} items. ${next.length} on the list.`;
    if (unknown.length) reply += ` Couldn't find: ${unknown.join(', ')}.`;
    return reply;
  }

  // ---- Photos --------------------------------------------------------------

  async _handleImage(buffer, mimeType, caption, sender) {
    let items;
    try {
      items = await this.vision.readList(buffer, mimeType);
    } catch (err) {
      return `Sorry, I couldn't read that photo (${err.message}). You can type it instead: add milk, eggs, bread`;
    }
    if (caption && caption.trim()) {
      // A caption like "and cheese" adds to what was read.
      const extra = parseItems(caption.replace(/^(add|also|and)\s+/i, ''));
      if (!/^(list|shopping|fridge|note)\b/i.test(caption.trim())) items = items.concat(extra);
    }
    if (!items.length) return null; // probably just a photo, not a list
    this.pending = { items, by: sender, at: this.now().getTime() };
    return `Got it:\n${numbered(items)}\n\nRight? Reply *yes* to add them, or fix it first: "3 butter", "drop 2", "also cheese", "no" to cancel.`;
  }

  pendingActive() {
    if (!this.pending) return false;
    if (this.now().getTime() - this.pending.at > PENDING_TTL_MS) {
      this.pending = null;
      return false;
    }
    return true;
  }

  /** Returns a reply, or undefined if the text isn't about the pending photo. */
  async handlePendingReply(text, lower, sender) {
    const p = this.pending;
    let m;
    if (/^(y|yes|yep|yeah|yup|ok|okay|correct|right|perfect|spot on|👍|✅)[.!]*$/i.test(lower)) {
      this.pending = null;
      return this.addToList(p.items, { source: 'photo', by: p.by || sender });
    }
    if (/^(n|no|nope|cancel|ignore( it)?|scrap( it|that)?)[.!]*$/i.test(lower)) {
      this.pending = null;
      return 'OK, ignored that photo.';
    }
    if ((m = text.match(/^(?:drop|not|no)\s+((?:\d+[\s,]*(?:and\s+)?)+)$/i))) {
      const nums = [...m[1].matchAll(/\d+/g)].map((x) => Number(x[0]) - 1).sort((a, b) => b - a);
      for (const i of nums) if (i >= 0 && i < p.items.length) p.items.splice(i, 1);
      return this.pendingSummary();
    }
    if ((m = text.match(/^(\d+)\s*(?:is|=|:|should be|->|to)?\s+(.+)$/i))) {
      const i = Number(m[1]) - 1;
      if (i >= 0 && i < p.items.length) {
        p.items[i] = parseItem(m[2]);
        return this.pendingSummary();
      }
    }
    if ((m = text.match(/^(?:also|plus|and)\s+(.+)$/is))) {
      p.items.push(...parseItems(m[1]));
      return this.pendingSummary();
    }
    return undefined;
  }

  pendingSummary() {
    if (!this.pending.items.length) {
      this.pending = null;
      return 'Nothing left from that photo, so I\'ve dropped it.';
    }
    return `Now:\n${numbered(this.pending.items)}\n\nRight? Reply *yes* to add them.`;
  }
}
