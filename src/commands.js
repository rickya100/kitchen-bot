// The bot's brain: takes a message, talks to the store (Google Sheet), the
// vision provider and the text model, and returns the reply text (or null to
// stay quiet). No WhatsApp code in here, so it can be tested with fakes.
//
// Fixed commands are matched first (fast, free, always work). Anything else
// goes to the text model, which says whether the message is for Basil and what
// to do; if the model is off or fails, the bot just stays quiet as before.

import { summary as tescoSummary } from './tesco/summary.js';
import { parseItems, mergeItems, findRow, numbered, formatItem, norm, splitItems, parseItem } from './parse.js';
import { understand, dayName } from './understand.js';
import { findUrl, recipeFromUrl, cleanRecipe, methodFromUrl } from './recipe.js';
import { WEEK, recentRecipeIds, pickDinners, swapOne, inPantry } from './plan.js';

const PENDING_TTL_MS = 3 * 60 * 60 * 1000; // a question ("right?") stays open for 3 hours
const DEFAULT_NIGHTS = 5;
const DAY_LONG = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };

export const HELP = `Basil, at your service 🌿 Just talk to me normally ("we're out of eggs", "what's for dinner Thursday?"), or use these:
• *list*: show the shopping list
• *add* milk, 2 tins tomatoes, 500g mince
• *remove* milk (or remove 3)
• *change* 3 to oat milk x2 (or "make the bananas 6", "swap milk for oat milk")
• *plan this week*: I suggest 5 dinners from your recipes
• *week*: this week's dinners
• *recipes*: show recipe IDs (*desserts* for just the puddings)
• *recipes with* tofu: recipes that use an ingredient
• *cook* pancakes (or "how do we make pancakes?"): show the recipe and method, nothing added to the list. *cook pancakes for 2* scales it
• *this week* R003 R007: add those recipes' ingredients to the list
• Desserts: send a link or photo with "dessert" or "pudding" and I'll keep it with the desserts. I'll make them for you any time, but never plan one as a dinner
• *usuals*: add the ticked usual buys
• *pantry*: things you always have in (I skip them from recipes)
• *shop*: fill the Tesco basket from the list (you check out)
• *done*: after the shop, clear the list (saved to History)
Send a photo of the fridge note, a recipe link, or a cookbook photo with the caption "recipe".`;

const QUESTIONS = {
  photo: 'Shall I add these to the shopping list?',
  plan: 'Shall I use these dinners for the week?',
  recipe: 'Shall I save this recipe?',
  done: 'Shall I clear the shopping list?',
  cook: "Shall I put the recipe's ingredients on the shopping list?",
};

const NOT_SURE = "I'm afraid that one's beyond me. Say *help* to see what I can do.";
const SMALL_TALK_RESET_MS = 60 * 60 * 1000; // after an hour's quiet, small talk starts afresh

const RECENT_MAX = 8; // group messages kept for context when asking the text model

const YES = /^(y|yes|yep|yeah|yup|ok|okay|correct|right|perfect|spot on|go for it|go ahead|do it|sounds good|lovely|great|please do|yes please|👍|✅)[.!]*$/i;
const NO = /^(n|no|nope|cancel|ignore( it)?|scrap( it| that)?|forget it|no thanks|nah)[.!]*$/i;

export class KitchenBot {
  /**
   * @param {object} deps
   * @param {object} deps.store   - getList, saveList, archive, getRecipes, getIngredients,
   *                                getWeek, setWeek, getPantry, savePantry, getStaples, getHistory, addRecipe
   * @param {object} deps.vision  - readList(buffer, mimeType) -> [{item, qty, unit}], readRecipe(buffer, mimeType)
   * @param {object} [deps.ai]    - json(system, user) -> object; null to only use fixed commands
   * @param {string} [deps.shopperName] - who fills the basket (shown on "shop")
   * @param {object} [deps.tesco] - fill(list, {known, preferred}) -> {added, notFound, failed, learned}: Basil fills the Tesco trolley
   *                                 in Chrome on the phone (src/tesco). null = Rich asks Claude instead
   * @param {(text: string) => Promise} [deps.announce] - post to the group later (the basket result)
   * @param {() => Date} [deps.now]
   * @param {() => number} [deps.rand]
   */
  constructor({ store, vision, ai = null, tesco = null, announce = async () => {}, shopperName = 'Rich', now = () => new Date(), rand = Math.random, log = () => {} }) {
    this.store = store;
    this.vision = vision;
    this.ai = ai;
    this.shopperName = shopperName;
    this.tesco = tesco;
    this.announce = announce;
    this.tescoRun = null; // the running basket fill, if any
    this.now = now;
    this.rand = rand;
    this.log = log;
    this.pending = null; // { kind: photo|recipe|plan|done|cook, items, by, at, ... }
    this.recent = []; // the last few group messages (both people and Basil), for context
    this.smallTalk = { n: 0, at: 0 }; // Basil's small-talk replies in a row, so he steers back to food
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

  /**
   * @param {string} text
   * @param {string} sender
   * @param {object} [opts]
   * @param {boolean} [opts.toBasil] - the message is a WhatsApp reply to one of Basil's messages
   */
  handleText(text, sender, opts = {}) {
    return this.serial(async () => {
      const recent = this.recent.slice();
      this.remember(sender, text);
      return this.remembered(await this._handleText(text, sender, { ...opts, recent }));
    });
  }

  handleImage(buffer, mimeType, caption, sender) {
    return this.serial(async () => {
      this.remember(sender, `[photo]${caption ? ' ' + caption : ''}`);
      return this.remembered(await this._handleImage(buffer, mimeType, caption, sender));
    });
  }

  nudge() {
    return this.serial(async () => this.remembered(await this._nudge()));
  }

  remember(who, text) {
    if (!text) return;
    this.recent.push({ who, text: String(text) });
    if (this.recent.length > RECENT_MAX) this.recent.shift();
  }

  remembered(reply) {
    if (reply) this.remember('Basil', reply);
    return reply;
  }

  async _handleText(raw, sender, { toBasil = false, recent = [] } = {}) {
    const addressed = toBasil || /\bbasil\b/i.test(raw);
    // Strip an @mention of the bot or a "bot," / "Basil," prefix.
    const text = raw.trim().replace(/^@\S+\s*/, '').replace(/^(?:bot|basil)\s*[,:!-]?\s*/i, '').trim();
    if (!text) return addressed ? 'At your service. Say *help* to see what I can do.' : null;
    const lower = text.toLowerCase();

    // A question of Basil's (a photo, a plan, a recipe) is waiting for an answer.
    if (this.pendingActive()) {
      const r = await this.handlePendingReply(text, lower, sender);
      if (r !== undefined) return r;
    }

    // A link first, so "recipe dessert <link>" isn't read as "recipe <name>".
    const url = findUrl(text);
    if (url) return this.importRecipeLink(url, text, sender);

    const fixed = await this.fixedCommand(text, lower, sender);
    if (fixed !== undefined) return fixed;

    return this.plainEnglish(text, sender, addressed, recent);
  }

  /** The fixed commands. Returns undefined if the text isn't one. */
  async fixedCommand(text, lower, sender) {
    let m;
    if (/^(help|\?|commands|what can you do\??)$/i.test(lower)) return HELP;

    if (/^(list|ls|show( list)?|what('s| is) on the list\??)$/i.test(lower)) return this.showList();

    if ((m = text.match(/^(?:add|need|get|buy|\+)\s*:?\s+(.+)$/is))) {
      if (/^(?:the\s+)?(?:usuals?|staples)$/i.test(m[1].trim())) return this.addUsuals(sender);
      const items = parseItems(m[1].replace(/\s+(?:on|to|onto)\s+(?:the\s+)?(?:shopping\s+)?list\s*[.!]*\s*$/i, ''));
      if (!items.length) return null;
      return this.addToList(items, { source: 'text', by: sender });
    }

    if ((m = text.match(/^(?:remove|rm|delete|del|got|-)\s*:?\s+(.+)$/is))) {
      return this.removeFromList(m[1]);
    }

    const edit = listEdit(text);
    if (edit) {
      const r = await this.changeOnList([edit], { quietIfMissing: !/^\d+$/.test(edit.target) });
      if (r !== undefined) return r;
    }

    if (/^(?:(?:show|list|see|all|our)(?:\s+(?:me|us))?\s+)?(?:(?:all|the|our)\s+)?recipes?$/i.test(lower)) return this.showRecipes();
    if (/^(?:(?:show|list|see|all|our)(?:\s+(?:me|us))?\s+)?(?:(?:all|the|our)\s+)?(?:desserts?|puddings?|puds)$/i.test(lower)) return this.showDesserts();

    const q = ingredientQuery(text);
    if (q) return this.searchRecipes(q);

    if (/^(?:(?:show|what'?s|what is)\s+)?(?:(?:this|the)\s+)?(?:week|week'?s plan|weekly plan|menu|meal plan|dinners)\??$/i.test(lower)) return this.showWeek();

    if ((m = text.match(/^(?:this week|week|recipes?)\s*:?\s+(.+)$/is))) {
      return this.addRecipes(m[1], sender);
    }

    const cook = cookQuery(text);
    if (cook) {
      const r = await this.showRecipe(cook.name, cook.serves, { quietIfMissing: !cook.sure });
      if (r !== undefined) return r;
    }

    if ((m = lower.match(/^plan(?:\s+(?:me|us))?(?:\s+(\d))?(?:\s+(?:this|the|next|our))?(?:\s+(?:week|week's|weeks|dinners|meals|teas))*\s*(?:please)?[.!?]*$/)) ||
        (m = lower.match(/^(?:suggest|pick)(?:\s+(?:me|us))?(?:\s+(\d))?(?:\s+(?:some|this|the|next|our))?(?:\s+week'?s?)?\s+(?:dinners|meals|teas)(?:\s+for\s+(?:this|the|next)\s+week)?\s*(?:please)?[.!?]*$/))) {
      return this.suggestPlan(m[1] ? Number(m[1]) : DEFAULT_NIGHTS, sender);
    }

    if ((m = lower.match(/^what(?:'s|s| is)\s+(?:for|on for)\s+(?:dinner|tea|supper)(?:\s+(?:on\s+)?([a-z]+))?\s*\??$/))) {
      return this.dinnerOn(m[1] || 'today');
    }

    if (/^pantry$/i.test(lower)) return this.showPantry();
    if ((m = text.match(/^pantry\s+(?:add|\+)\s*:?\s+(.+)$/is))) return this.pantryAdd(splitItems(m[1]));
    if ((m = text.match(/^pantry\s+(?:remove|rm|delete|-)\s*:?\s+(.+)$/is))) return this.pantryRemove(splitItems(m[1]));

    if (/^(?:the\s+)?(?:usuals?|staples)$/i.test(lower)) return this.addUsuals(sender);

    if (/^shop$/i.test(lower)) return this.shop();

    if (/^(done|shopped|clear( list)?)$/i.test(lower)) return this.clearList();

    return undefined;
  }

  /** Anything that isn't a fixed command: ask the text model what was meant. */
  async plainEnglish(text, sender, addressed, recent = []) {
    if (!this.ai) return null;
    let intent;
    const waiting = this.pendingActive();
    try {
      intent = await understand(this.ai, text, {
        now: this.now(),
        waitingFor: waiting ? QUESTIONS[this.pending.kind] : null,
        recent,
        pending: waiting ? this.pendingForModel() : null,
        addressed,
        smallTalk: this.smallTalkCount(),
      });
    } catch (err) {
      this.log(`Text model failed: ${err.message}`);
      return addressed ? 'Forgive me, my wits have wandered off for a moment. The usual commands still work: say *help*.' : null;
    }
    this.log(`Understood: ${JSON.stringify(intent)}`);
    if (intent.action === 'chat' && intent.smallTalk && addressed) this.smallTalk = { n: this.smallTalkCount() + 1, at: this.now().getTime() };
    else if (intent.action !== 'none') this.smallTalk = { n: 0, at: 0 };
    switch (intent.action) {
      case 'add': return this.addToList(intent.items, { source: 'text', by: sender });
      case 'remove': return this.removeFromList(intent.items.join(', '));
      case 'change': return (await this.changeOnList(intent.changes, { quietIfMissing: !addressed })) ?? null;
      case 'list': return this.showList();
      case 'recipes': return this.showRecipes();
      case 'desserts': return this.showDesserts();
      case 'search': return this.searchRecipes(intent.ingredient);
      case 'cook': return this.addRecipes(intent.recipes.join(', '), sender);
      case 'show_recipe': return this.showRecipe(intent.recipe, intent.serves);
      case 'plan': return this.suggestPlan(intent.nights || DEFAULT_NIGHTS, sender);
      case 'dinner': return this.dinnerOn(intent.day);
      case 'week': return this.showWeek();
      case 'pantry': return this.showPantry();
      case 'pantry_add': return this.pantryAdd(intent.items);
      case 'pantry_remove': return this.pantryRemove(intent.items);
      case 'usuals': return this.addUsuals(sender);
      case 'shop': return this.shop();
      case 'done': return this.askToClear(sender);
      case 'help': return HELP;
      case 'edit':
        if (this.pendingActive() && ['recipe', 'photo', 'plan'].includes(this.pending.kind)) return this.applyEdits(intent.changes, intent.then === 'yes', sender);
        return addressed ? NOT_SURE : null;
      case 'chat':
        return addressed ? intent.reply : null;
      case 'yes':
      case 'no':
        if (this.pendingActive()) return this.handlePendingReply(intent.action, intent.action, sender);
        return addressed ? NOT_SURE : null;
      default:
        return addressed ? "Forgive me, I didn't quite catch that. Say *help* to see what I can do." : null;
    }
  }

  /** Small-talk replies Basil has made in a row; a quiet hour starts afresh. */
  smallTalkCount() {
    const { n, at } = this.smallTalk;
    return n && this.now().getTime() - at < SMALL_TALK_RESET_MS ? n : 0;
  }

  // ---- The shopping list -----------------------------------------------------

  async showList() {
    const list = await this.store.getList();
    return list.length ? `🛒 Next shop (${list.length}):\n${numbered(list)}` : 'The list is empty.';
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

  /**
   * Change rows already on the list: a new name, a new amount, or both.
   * Each change: { target: "14" or "bananas", item?, qty?, unit? } (undefined = keep).
   * With quietIfMissing, returns undefined when no named item is found, so ordinary
   * chat that happens to start with "change" isn't answered.
   */
  async changeOnList(changes, { quietIfMissing = false } = {}) {
    const list = await this.store.getList();
    const done = [];
    const missing = [];
    for (const c of changes) {
      const target = String(c.target || '').trim();
      const i = /^\d+$/.test(target) ? Number(target) - 1 : findByName(list, target);
      if (i < 0 || i >= list.length) {
        missing.push(target);
        continue;
      }
      const old = list[i];
      const row = { ...old };
      if (c.item) row.item = c.item;
      if (c.qty !== undefined) {
        row.qty = c.qty;
        row.unit = c.unit !== undefined ? c.unit : (c.item || !KEEP_UNITS.has(old.unit) ? '' : old.unit);
      } else if (c.unit !== undefined) {
        row.unit = c.unit;
      }
      list[i] = row;
      done.push(`${i + 1}. ${formatItem(old)} is now ${formatItem(row)}`);
    }
    if (!done.length && quietIfMissing) return undefined;
    if (done.length) await this.store.saveList(list);
    const parts = [];
    if (done.length) parts.push(`Changed: ${done.join('; ')}.`);
    if (missing.length) {
      const nums = missing.filter((t) => /^\d+$/.test(t));
      const names = missing.filter((t) => !/^\d+$/.test(t));
      if (nums.length) parts.push(`There's no ${nums.join(' or ')} on the list (it has ${list.length}).`);
      if (names.length) parts.push(`Couldn't find: ${names.join(', ')}.`);
      parts.push('Say "list" to see the numbers.');
    }
    return parts.join(' ');
  }

  async shop() {
    const list = await this.store.getList();
    if (!list.length) return 'The list is empty, nothing to shop for yet.';
    const ready = `✅ List is ready: ${list.length} item${list.length === 1 ? '' : 's'}.`;
    if (!this.tesco) return `${ready}\n${this.shopperName}, open the Claude project and say "fill the Tesco basket from Next Shop". Claude fills the basket, you check out.`;
    if (this.tescoRun) return "🛒 I'm already filling the Tesco basket. I'll say here when it's done.";
    this.tescoRun = this.fillTesco(list).finally(() => { this.tescoRun = null; });
    const mins = Math.max(2, Math.round(list.length * 0.4));
    return `${ready}\n🛒 Filling the Tesco basket now. It takes about ${mins} minutes, and I'll post here when it's done. ${this.shopperName} checks out and pays.`;
  }

  /** Runs in the background after "shop"; posts the result to the group. */
  async fillTesco(list) {
    let text;
    try {
      const [known, preferred] = await Promise.all([
        this.store.getTescoProducts ? this.store.getTescoProducts().catch(() => []) : [],
        this.store.getPreferred ? this.store.getPreferred().catch(() => []) : [],
      ]);
      const res = await this.tesco.fill(list, { known, preferred });
      if (res.learned?.length && this.store.addTescoProducts) {
        await this.store.addTescoProducts(res.learned).catch((e) => { this.log('Could not save Tesco picks:', e.message); res.learned = []; });
      }
      text = tescoSummary(res, list.length, this.shopperName);
    } catch (err) {
      this.log('Tesco basket failed:', err.message);
      text = err.name === 'SignedOut' || /sign-in/i.test(err.message)
        ? `🛒 Tesco has signed me out, so the basket isn't filled. ${this.shopperName}, open Chrome on the Basil phone, sign in at tesco.com (tick "remember me"), then say *shop* again.`
        : `🛒 I couldn't fill the Tesco basket: ${err.message}. ${this.shopperName} can ask Claude in the project instead.`;
    }
    this.remember('Basil', text);
    await this.announce(text);
  }

  async clearList() {
    const list = await this.store.getList();
    if (!list.length) return 'The list is already empty.';
    await this.store.archive(list, this.stamp());
    await this.store.saveList([]);
    return `🧾 Done. ${list.length} item${list.length === 1 ? '' : 's'} saved to History and the list is clear.`;
  }

  /** "We've done the shop" in plain English: check before clearing. */
  async askToClear(sender) {
    const list = await this.store.getList();
    if (!list.length) return 'The list is already empty.';
    this.pending = { kind: 'done', by: sender, at: this.now().getTime() };
    return `Shall I clear the list (${list.length} item${list.length === 1 ? '' : 's'}) and save it to History? Reply *yes* or *no*.`;
  }

  /** The ticked rows of the Staples tab ("usual buys"), skipping what's already on the list. */
  async addUsuals(sender) {
    const [staples, list] = await Promise.all([this.store.getStaples(), this.store.getList()]);
    if (!staples.length) return 'There are no usual buys in the Staples tab yet.';
    const ticked = staples.filter((s) => s.ticked);
    if (!ticked.length) return `None of the usuals are ticked in the Staples tab. They are: ${staples.map((s) => s.item).join(', ')}. Say e.g. "add ${staples[0].item.toLowerCase()}".`;
    const onList = new Set(list.map((r) => norm(r.item)));
    const items = ticked.filter((s) => !onList.has(norm(s.item))).map(({ item, qty, unit }) => ({ item, qty, unit }));
    if (!items.length) return 'The ticked usuals are already on the list.';
    return this.addToList(items, { source: 'usual', by: sender });
  }

  // ---- Recipes ---------------------------------------------------------------

  /** Desserts (never planned as dinners), or [] if the store has none. */
  async getDesserts() {
    return this.store.getDesserts ? (await this.store.getDesserts()).map((r) => ({ ...r, dessert: true })) : [];
  }

  /** Main recipes and desserts together, for finding and cooking (not for planning). */
  async allRecipes() {
    const [mains, desserts] = await Promise.all([this.store.getRecipes(), this.getDesserts()]);
    return mains.concat(desserts);
  }

  async showRecipes() {
    const [recipes, desserts] = await Promise.all([this.store.getRecipes(), this.getDesserts()]);
    if (!recipes.length && !desserts.length) return 'No recipes in the sheet yet. Send me a recipe link to add one.';
    let out = recipes.length ? 'Recipes:\n' + recipes.map((r) => `${r.id} ${r.name}`).join('\n') : 'No main recipes yet.';
    if (desserts.length) out += '\n\n🍰 Desserts:\n' + desserts.map((r) => `${r.id} ${r.name}`).join('\n');
    return out + '\n\nSay e.g. "this week R001 R003", or "cook" and a name to see how it\'s made.';
  }

  async showDesserts() {
    const desserts = await this.getDesserts();
    if (!desserts.length) return 'No desserts saved yet. Send me a link or a photo and say "dessert" or "pudding" with it, and I\'ll keep it with the desserts.';
    return '🍰 Desserts:\n' + desserts.map((r) => `${r.id} ${r.name}`).join('\n') + `\n\nSay e.g. "cook ${desserts[0].name.toLowerCase()}" for the recipe.`;
  }

  /** "recipes with tofu": list recipes whose ingredients (or name) mention every search term. */
  async searchRecipes(query) {
    const terms = splitItems(query).map(words).filter((t) => t.length);
    if (!terms.length) return null;
    const [recipes, ingredients] = await Promise.all([this.allRecipes(), this.store.getIngredients()]);
    const hits = recipes.filter((r) => {
      const id = r.id.toUpperCase();
      const texts = ingredients.filter((i) => i.recipeId.toUpperCase() === id).map((i) => i.ingredient);
      texts.push(r.name);
      return terms.every((t) => texts.some((x) => containsWords(words(x), t)));
    });
    const label = query.trim();
    if (!hits.length) return `No recipes with ${label} in the sheet. Say "recipes" to see them all.`;
    return `Recipes with ${label} (${hits.length}):\n` + hits.map((r) => `${r.id} ${r.name}${r.dessert ? ' 🍰' : ''}`).join('\n') +
      `\n\nSay e.g. "this week ${hits[0].id}" to add the ingredients.`;
  }

  async addRecipes(arg, sender) {
    const recipes = await this.allRecipes();
    const chosen = [];
    const unknown = [];
    const tokens = arg.split(/[\s,]+/).filter(Boolean);
    const allIds = tokens.every((t) => recipeId(t) || /^and$/i.test(t));
    if (allIds) {
      for (const t of tokens) {
        if (/^and$/i.test(t)) continue;
        const id = recipeId(t);
        const r = recipes.find((x) => x.id.toUpperCase() === id);
        r ? chosen.push(r) : unknown.push(t);
      }
    } else {
      for (const name of splitItems(arg)) {
        if (recipeId(name)) {
          const r = recipes.find((x) => x.id.toUpperCase() === recipeId(name));
          r ? chosen.push(r) : unknown.push(name);
          continue;
        }
        const n = norm(name);
        const r = recipes.find((x) => norm(x.name) === n) || recipes.find((x) => norm(x.name).includes(n));
        r ? chosen.push(r) : unknown.push(name);
      }
    }
    if (!chosen.length) return `I couldn't find ${unknown.join(', ')}. Say "recipes" to see the IDs.`;

    const { added, skipped, total } = await this.addIngredientsOf(chosen, sender);
    if (!added && !skipped.length) return `${chosen.map((r) => r.name).join(' and ')} ha${chosen.length > 1 ? 've' : 's'} no ingredients in the sheet yet.`;
    let reply = `Added ingredients for ${chosen.map((r) => `${r.name} (${r.id})`).join(', ')}: ${added} items. ${total} on the list.`;
    reply += skippedNote(skipped);
    if (unknown.length) reply += ` Couldn't find: ${unknown.join(', ')}.`;
    return reply;
  }

  /** Recipes matching a name or ID ("pancakes", "R006", "6"), best first. */
  findRecipes(recipes, query) {
    const q = query.trim();
    const id = recipeId(q);
    if (id) return recipes.filter((r) => r.id.toUpperCase() === id);
    const n = norm(q.replace(/^(?:the|our|my|some|a|an)\s+/i, ''));
    if (n.length < 2) return [];
    const exact = recipes.filter((r) => norm(r.name) === n);
    if (exact.length) return exact;
    const qw = words(n);
    return recipes.filter((r) => containsWords(words(r.name), qw) || (n.length >= 4 && norm(r.name).includes(n)));
  }

  /**
   * "cook pancakes": the recipe's amounts and method, to cook from. Nothing goes
   * on the shopping list. Recipes saved before methods were kept get theirs
   * read from their link the first time, and saved.
   * Returns undefined (so the message is treated as something else) when
   * quietIfMissing and no recipe matches.
   */
  async showRecipe(query, serves, { quietIfMissing = false } = {}) {
    const recipes = await this.allRecipes();
    const hits = this.findRecipes(recipes, query);
    if (!hits.length) {
      if (quietIfMissing) return undefined;
      return `I couldn't find a recipe called "${query}". Say *recipes* to see them all, or send me a link to save it.`;
    }
    if (hits.length > 1) {
      return `Which one?\n${hits.slice(0, 8).map((r) => `${r.id} ${r.name}`).join('\n')}\n\nSay e.g. "cook ${hits[0].id}".`;
    }
    const r = hits[0];
    const ingredients = (await this.store.getIngredients()).filter((i) => i.recipeId.toUpperCase() === r.id.toUpperCase());
    let method = r.method || [];
    const link = findUrl(r.link || '');
    if (!method.length && link) {
      try {
        method = await methodFromUrl(link, this.ai);
        if (method.length && this.store.saveMethod) await this.store.saveMethod(r.id, method);
      } catch (err) {
        this.log(`Method from ${link}: ${err.message}`);
      }
    }
    const base = Number(r.serves);
    const factor = serves && base > 0 ? serves / base : 1;
    const servesText = serves && base > 0 && serves !== base ? `, scaled for ${serves} (the recipe serves ${base})` : base > 0 ? `, serves ${base}` : '';
    if (serves && !(base > 0)) this.log(`Can't scale ${r.id}: no "serves" in the sheet`);

    const out = [`${r.dessert ? '🍰' : '🍳'} *${r.name}* (${r.id}${servesText})`];
    if (ingredients.length) {
      out.push('', '*You need:*', ...ingredients.map((i) => `• ${formatItem({ item: i.ingredient, qty: scaleQty(i.qty, factor), unit: i.unit })}`));
    } else out.push('', 'No ingredients saved for this one yet.');
    if (method.length) {
      out.push('', '*Method:*', ...method.map((s, i) => `${i + 1}. ${s}`));
    } else {
      out.push('', link ? `I couldn't read the method from the link, so here it is to follow: ${link}` : 'No method saved for this one. Send me a photo of the method with the caption "recipe" and I\'ll keep it, or follow your nose 🙂');
    }
    if (serves && !(base > 0)) out.push('', "(I couldn't scale it: the sheet doesn't say how many it serves.)");
    out.push('', `Nothing's been added to the shopping list. Say "this week ${r.id}" if you need to buy the ingredients.`);
    return out.join('\n');
  }

  /** Put recipes' ingredients on the list, leaving out pantry items. */
  async addIngredientsOf(chosen, sender, { have = [] } = {}) {
    const [ingredients, pantry] = await Promise.all([this.store.getIngredients(), this.getPantry()]);
    const items = [];
    const skipped = [];
    const haveNow = new Set(have.map(norm));
    const leftOut = [];
    for (const r of chosen) {
      for (const ing of ingredients.filter((i) => i.recipeId.toUpperCase() === r.id.toUpperCase())) {
        if (haveNow.has(norm(ing.ingredient))) {
          if (!leftOut.some((s) => norm(s) === norm(ing.ingredient))) leftOut.push(ing.ingredient);
          continue;
        }
        if (inPantry(ing.ingredient, pantry)) {
          if (!skipped.some((s) => norm(s) === norm(ing.ingredient))) skipped.push(ing.ingredient);
          continue;
        }
        items.push({ item: ing.ingredient, qty: ing.qty, unit: ing.unit, source: r.id });
      }
    }
    const list = await this.store.getList();
    if (!items.length) return { added: 0, skipped, leftOut, total: list.length };
    const next = mergeItems(list, items, { by: sender, at: this.stamp() });
    await this.store.saveList(next);
    return { added: items.length, skipped, leftOut, total: next.length };
  }

  // ---- The week's dinners ------------------------------------------------------

  async suggestPlan(nights, sender) {
    const n = Math.max(1, Math.min(7, nights || DEFAULT_NIGHTS));
    const [recipes, week, list, history] = await Promise.all([
      this.store.getRecipes(), this.store.getWeek(), this.store.getList(), this.store.getHistory(),
    ]);
    if (!recipes.length) return 'There are no recipes in the sheet yet. Send me a recipe link (or a cookbook photo with the caption "recipe") to add some.';
    const recent = recentRecipeIds({ week, list, history, now: this.now() });
    const picks = pickDinners(recipes, recent, n, this.rand);
    this.pending = { kind: 'plan', picks, recent: [...recent], by: sender, at: this.now().getTime() };
    let reply = this.planSummary('Dinner ideas for the week');
    if (picks.length < n) reply += `\n(Only ${recipes.length} recipes in the sheet so far.)`;
    return reply;
  }

  planSummary(title) {
    const { picks } = this.pending;
    const lines = picks.map((r, i) => `${i + 1}. ${WEEK[i]}: ${r.name} (${r.id})`).join('\n');
    return `🍽️ ${title}:\n${lines}\n\nReply *yes* to put them on the week and add the ingredients, *swap 2* for a different one, *drop 3* to skip a night, or *no*.`;
  }

  async acceptPlan(p, sender) {
    const ids = WEEK.map((_, i) => p.picks[i]?.id || '');
    await this.store.setWeek(ids);
    const { added, skipped, total } = await this.addIngredientsOf(p.picks, p.by || sender);
    return `👍 This week: ${p.picks.map((r, i) => `${WEEK[i]} ${r.name}`).join(', ')}. Added ${added} ingredients, ${total} on the list.${skippedNote(skipped)}`;
  }

  async showWeek() {
    const week = await this.store.getWeek();
    const names = await this.recipeNames(week);
    if (!week.some((w) => w.id)) return 'Nothing is planned this week yet. Say *plan this week* for ideas.';
    return '📅 This week:\n' + week.map((w) => `${w.day}: ${w.id ? names(w) : '-'}`).join('\n');
  }

  async dinnerOn(word) {
    const day = dayName(word, this.now());
    if (!day) return `Which day? e.g. "what's for dinner Thursday?"`;
    const week = await this.store.getWeek();
    const row = week.find((w) => w.day.slice(0, 3).toLowerCase() === day.toLowerCase());
    const label = word && /^(today|tonight|tomorrow)$/i.test(word.trim()) ? `${word.trim().toLowerCase()} (${DAY_LONG[day]})` : DAY_LONG[day];
    if (!row || !row.id) return `Nothing is planned for ${label} yet. Say *plan this week* for ideas.`;
    const names = await this.recipeNames(week);
    return `🍽️ Dinner ${label.startsWith('to') ? '' : 'on '}${label}: ${names(row)}.`;
  }

  /** The week's names come from a formula; fall back to the Recipes tab. */
  async recipeNames(week) {
    let recipes = null;
    if (week.some((w) => w.id && (!w.name || /not found/i.test(w.name)))) recipes = await this.store.getRecipes();
    return (w) => {
      const name = w.name && !/not found/i.test(w.name) ? w.name : recipes?.find((r) => r.id.toUpperCase() === w.id.toUpperCase())?.name;
      return name ? `${name} (${w.id})` : w.id;
    };
  }

  // ---- Pantry --------------------------------------------------------------------

  async getPantry() {
    return this.store.getPantry ? this.store.getPantry() : [];
  }

  async showPantry() {
    const pantry = await this.getPantry();
    if (!pantry.length) return 'The pantry list is empty. Say e.g. "pantry add salt, olive oil" and I\'ll leave those out when adding recipes.';
    return `🧂 Always in (I leave these out when adding recipes):\n${pantry.join(', ')}\n\n"pantry add rice" or "pantry remove rice" to change it.`;
  }

  async pantryAdd(names) {
    const pantry = await this.getPantry();
    const have = new Set(pantry.map(norm));
    const added = names.map((n) => parseItem(n).item).filter((n) => n && !have.has(norm(n)) && have.add(norm(n)));
    if (!added.length) return 'Those are already on the pantry list.';
    await this.store.savePantry(pantry.concat(added));
    return `🧂 Got it, you always have ${added.join(', ')}. I'll leave ${added.length > 1 ? 'them' : 'it'} out when adding recipes.`;
  }

  async pantryRemove(names) {
    const pantry = await this.getPantry();
    const removed = [];
    for (const n of names) {
      let i = pantry.findIndex((p) => norm(p) === norm(n));
      if (i < 0) i = pantry.findIndex((p) => norm(p).includes(norm(n)));
      if (i >= 0) removed.push(...pantry.splice(i, 1));
    }
    if (!removed.length) return `${names.join(', ')} ${names.length > 1 ? "aren't" : "isn't"} on the pantry list.`;
    await this.store.savePantry(pantry);
    return `Removed ${removed.join(', ')} from the pantry list. Recipes will add ${removed.length > 1 ? 'them' : 'it'} to the shopping list again.`;
  }

  // ---- New recipes from a link or a photo --------------------------------------

  async importRecipeLink(url, text, sender) {
    const dessert = isDessertWord(text.replace(url, ' '));
    const asked = dessert || /\brecipe|save|add\b/i.test(text) || text.trim() === url;
    let recipe;
    try {
      recipe = await recipeFromUrl(url, this.ai);
    } catch (err) {
      this.log(`Recipe link ${url}: ${err.message}`);
      return asked ? `Sorry, I couldn't get a recipe from that link (${err.message}). You can send a photo of it with the caption "recipe" instead.` : null;
    }
    return this.offerRecipe(recipe, sender, { dessert });
  }

  offerRecipe(recipe, sender, { dessert = false } = {}) {
    this.pending = { kind: 'recipe', items: recipe.ingredients, have: [], recipe: { name: recipe.name, serves: recipe.serves, link: recipe.link || '', method: recipe.method || [], dessert }, by: sender, at: this.now().getTime() };
    return this.recipeSummary(dessert ? '🍰 Found a dessert:' : '📖 Found');
  }

  recipeSummary(title) {
    const { recipe, items } = this.pending;
    const steps = recipe.method?.length ? `\n(Method: ${recipe.method.length} step${recipe.method.length === 1 ? '' : 's'}, saved with it. Say "cook ${recipe.name.toLowerCase()}" any time to see it.)` : '';
    const where = recipe.dessert
      ? 'Save it to the desserts? (It won\'t be planned as a dinner.) Reply *yes*, or just tell me what to change ("no nuts", "call it Gran\'s crumble", "it\'s a main, not a dessert")'
      : 'Save it to the recipes? Reply *yes*, or just tell me what to change ("oat milk instead", "no chives", "we\'ve got cheese", "call it Mum\'s pie", "it\'s a dessert")';
    return `${title} *${recipe.name}*${recipe.serves ? ` (serves ${recipe.serves})` : ''}:\n${this.pendingLines().map((l, i) => `${i + 1}. ${l}`).join('\n')}${steps}\n\n${where}, or *no*.`;
  }

  /** The waiting items as text, with "got it" on recipe ingredients they already have. */
  pendingLines() {
    const p = this.pending;
    if (p.kind === 'plan') return p.picks.map((r, i) => `${WEEK[i]}: ${r.name}`);
    const have = new Set((p.have || []).map(norm));
    return p.items.map((r) => formatItem(r) + (have.has(norm(r.item)) ? ' ✓ got it' : ''));
  }

  /** What Basil is waiting on, for the text model. */
  pendingForModel() {
    const p = this.pending;
    if (!['recipe', 'photo', 'plan'].includes(p.kind)) return null;
    return { kind: p.kind, title: p.recipe?.name, dessert: !!p.recipe?.dessert, lines: this.pendingLines() };
  }

  async saveRecipe(p, sender) {
    const id = await this.store.addRecipe({ ...p.recipe, ingredients: p.items });
    const have = (p.have || []).filter((h) => p.items.some((i) => norm(i.item) === norm(h)));
    this.pending = { kind: 'cook', recipe: { id, name: p.recipe.name }, have, by: sender, at: this.now().getTime() };
    const leaving = have.length ? ` I'll leave out ${joinAnd(have)} as you've got ${have.length > 1 ? 'them' : 'it'}.` : '';
    const saved = p.recipe.dessert ? `✅ Saved to the desserts as ${id} ${p.recipe.name}` : `✅ Saved as ${id} ${p.recipe.name}`;
    return `${saved} (${p.items.length} ingredients).\nShall I put the ingredients on the shopping list?${leaving} Reply *yes* or *no*.`;
  }

  async cookSaved(p, sender) {
    const { added, skipped, leftOut, total } = await this.addIngredientsOf([p.recipe], p.by || sender, { have: p.have });
    let reply = `🛒 Added ${added} ingredient${added === 1 ? '' : 's'} for ${p.recipe.name}. ${total} on the list.`;
    if (leftOut.length) reply += ` Left out (you've got): ${leftOut.join(', ')}.`;
    return reply + skippedNote(skipped);
  }

  // ---- Photos --------------------------------------------------------------

  async _handleImage(buffer, mimeType, caption, sender) {
    const dessert = isDessertWord(caption);
    if (dessert || /\brecipe\b/i.test(caption || '')) return this.readRecipePhoto(buffer, mimeType, sender, { dessert });
    let items;
    try {
      items = await this.vision.readList(buffer, mimeType);
    } catch (err) {
      return `Sorry, I couldn't read that photo (${err.message}). You can type it instead: add milk, eggs, bread`;
    }
    if (items.isRecipe && this.vision.readRecipe) return this.readRecipePhoto(buffer, mimeType, sender);
    if (caption && caption.trim()) {
      // A caption like "and cheese" adds to what was read.
      const extra = parseItems(caption.replace(/^(add|also|and)\s+/i, ''));
      if (!/^(list|shopping|fridge|note)\b/i.test(caption.trim())) items = items.concat(extra);
    }
    if (!items.length) return null; // probably just a photo, not a list
    this.pending = { kind: 'photo', items, by: sender, at: this.now().getTime() };
    return `Got it:\n${numbered(items)}\n\nRight? Reply *yes* to add them, or fix it first: "3 butter", "drop 2", "also cheese", "no" to cancel.`;
  }

  async readRecipePhoto(buffer, mimeType, sender, { dessert = false } = {}) {
    let recipe;
    try {
      recipe = cleanRecipe(await this.vision.readRecipe(buffer, mimeType));
    } catch (err) {
      return `Sorry, I couldn't read a recipe in that photo (${err.message}).`;
    }
    if (!recipe.ingredients.length) return "Sorry, I couldn't see a recipe's ingredients in that photo. Try a closer shot of the ingredients list.";
    return this.offerRecipe({ ...recipe, name: recipe.name || 'New recipe' }, sender, { dessert });
  }

  // ---- Answers to Basil's questions -----------------------------------------------

  pendingActive() {
    if (!this.pending) return false;
    if (this.now().getTime() - this.pending.at > PENDING_TTL_MS) {
      this.pending = null;
      return false;
    }
    return true;
  }

  /** Returns a reply, or undefined if the text isn't about the open question. */
  async handlePendingReply(text, lower, sender) {
    const p = this.pending;
    let m;
    if (YES.test(lower)) return this.acceptPending(sender);
    if (NO.test(lower)) {
      this.pending = null;
      return {
        photo: 'OK, ignored that photo.', plan: 'OK, no changes to the week.', recipe: "OK, I won't save it.", done: 'OK, the list stays as it is.',
        cook: `OK, it's saved for another time. Say "this week ${p.recipe?.id}" when you want it.`,
      }[p.kind];
    }
    if (p.kind === 'done' || p.kind === 'cook') return undefined;

    if (p.kind === 'plan') {
      if ((m = lower.match(/^(?:swap|change|replace|not)\s+(\d)$/))) {
        const i = Number(m[1]) - 1;
        if (i < 0 || i >= p.picks.length) return undefined;
        const recipes = await this.store.getRecipes();
        const next = swapOne(recipes, p.picks, new Set(p.recent), this.rand);
        if (!next) return 'There are no other recipes to swap in. Add more by sending me recipe links.';
        p.picks[i] = next;
        return this.planSummary('Now');
      }
      if ((m = lower.match(/^(?:drop|skip|remove)\s+(\d)$/))) {
        const i = Number(m[1]) - 1;
        if (i < 0 || i >= p.picks.length) return undefined;
        p.picks.splice(i, 1);
        if (!p.picks.length) {
          this.pending = null;
          return 'Nothing left, so no changes to the week.';
        }
        return this.planSummary('Now');
      }
      return undefined;
    }

    // photo and recipe: several fixes in one message, one per line ("no chives\nalso lemon")
    const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    if (lines.length > 1) {
      const changes = [];
      for (const line of lines) {
        const c = this.simpleEdit(line);
        if (!c) return undefined; // something only the text model can read
        changes.push(...c);
      }
      return this.applyEdits(changes, false, sender);
    }
    const one = this.simpleEdit(text);
    if (one) return this.applyEdits(one, false, sender);
    return undefined;
  }

  /** Accept whatever Basil is waiting on (a "yes"). */
  async acceptPending(sender) {
    const p = this.pending;
    this.pending = null;
    if (p.kind === 'plan') return this.acceptPlan(p, sender);
    if (p.kind === 'recipe') return this.saveRecipe(p, sender);
    if (p.kind === 'done') return this.clearList();
    if (p.kind === 'cook') return this.cookSaved(p, sender);
    return this.addToList(p.items, { source: 'photo', by: p.by || sender });
  }

  /**
   * One line of a fix to a waiting photo or recipe, as changes by number, or null
   * if it isn't one of the simple forms ("drop 2", "no chives", "3 is 2 lemons",
   * "also lemon", "call it Mum's chilli").
   */
  simpleEdit(text) {
    const p = this.pending;
    let m;
    if (p.kind === 'recipe' && /^(?:(?:it'?s|its|it is|this is|save it|put it|file it|keep it)\s+)?(?:(?:as|in|to|with|under)\s+)?(?:an?\s+|the\s+)?(?:desserts?|puddings?|pud|afters|sweet)(?:\s+(?:one|tab|recipe|please))?[.!]*$/i.test(text)) {
      return [{ op: 'dessert', on: true }];
    }
    if (p.kind === 'recipe' && /^(?:(?:it'?s|its|it is|this is|save it|put it|keep it)\s+)?(?:(?:as|in|to|with|under)\s+)?(?:an?\s+|the\s+)?(?:not an?\s+(?:dessert|pudding)|mains?|main meal|main course|dinner|tea)(?:,?\s+not an?\s+(?:dessert|pudding))?(?:\s+(?:one|recipe|please))?[.!]*$/i.test(text)) {
      return [{ op: 'dessert', on: false }];
    }
    if (p.kind === 'recipe' && (m = text.match(/^(?:call it|name it|rename(?: it)?(?: to)?|name|title)\s*:?\s+(.+)$/i))) {
      return [{ op: 'rename', name: m[1].trim().replace(/^["']|["']$/g, '') }];
    }
    if ((m = text.match(/^(?:drop|not|no|without|remove|skip)\s+((?:\d+[\s,]*(?:and\s+)?)+)$/i))) {
      return [...m[1].matchAll(/\d+/g)].map((x) => ({ op: 'drop', n: Number(x[0]) })).filter((c) => c.n >= 1 && c.n <= p.items.length);
    }
    if ((m = text.match(/^(?:drop|no|without|remove|skip)\s+(?:the\s+)?([a-z][a-z ]*?)[.!]*$/i))) {
      // Only an exact or partial ingredient name: "no chives", not "no flour as we have some".
      const q = norm(m[1]);
      let i = p.items.findIndex((r) => norm(r.item) === q);
      if (i === -1) i = p.items.findIndex((r) => q.length >= 3 && norm(r.item).split(' ').some((w) => w === q || norm(w) === q));
      if (i === -1) i = p.items.findIndex((r) => q.length >= 3 && norm(r.item).includes(q));
      return i === -1 ? null : [{ op: 'drop', n: i + 1 }];
    }
    if ((m = text.match(/^(?:(?:change|replace|swap|make|set)\s+)?(\d+)\s*(?:is|=|:|should be|->|to|with|for)?\s+(.+)$/i))) {
      const n = Number(m[1]);
      if (n >= 1 && n <= p.items.length) return [{ op: 'change', n, ...parseItem(m[2].replace(/^["'“‘]+|["'”’]+$/g, '')) }];
    }
    if ((m = text.match(/^(?:also|plus|and)\s+(.+)$/is))) {
      return parseItems(m[1]).map((it) => ({ op: 'add', ...it }));
    }
    return null;
  }

  /** Apply changes (numbers refer to the list as Basil last showed it), then show it again. */
  async applyEdits(changes, thenAccept, sender) {
    const p = this.pending;
    if (p.kind === 'plan') return this.applyPlanEdits(changes, thenAccept, sender);
    const items = p.items;
    p.have = p.have || [];
    const changed = [];
    const dropped = [];
    const have = [];
    const added = [];
    const drop = new Set();
    const notes = [];
    for (const c of changes) {
      const i = c.n - 1;
      const valid = Number.isInteger(i) && i >= 0 && i < items.length;
      if (c.op === 'rename' && p.kind === 'recipe') {
        p.recipe.name = c.name;
      } else if (c.op === 'dessert' && p.kind === 'recipe') {
        if (!!p.recipe.dessert !== c.on) notes.push(c.on ? 'moved it to the desserts' : 'made it a main recipe, not a dessert');
        p.recipe.dessert = c.on;
      } else if (c.op === 'change' && valid) {
        const before = items[i];
        const after = { item: c.item || before.item, qty: c.qty ?? before.qty ?? '', unit: c.unit ?? before.unit ?? '' };
        items[i] = after;
        if (norm(after.item) !== norm(before.item)) {
          changed.push(`${before.item} → ${after.item}`);
          p.have = p.have.filter((h) => norm(h) !== norm(before.item));
        } else changed.push(formatItem(after));
      } else if (c.op === 'drop' && valid) {
        drop.add(i);
      } else if (c.op === 'have' && valid) {
        if (p.kind === 'recipe') {
          if (!p.have.some((h) => norm(h) === norm(items[i].item))) p.have.push(items[i].item);
          have.push(items[i].item);
        } else drop.add(i);
      } else if (c.op === 'add' && c.item) {
        added.push({ item: c.item, qty: c.qty || '', unit: c.unit || '' });
      }
    }
    for (const i of [...drop].sort((a, b) => b - a)) {
      const [gone] = items.splice(i, 1);
      dropped.unshift(gone.item);
      p.have = p.have.filter((h) => norm(h) !== norm(gone.item));
    }
    items.push(...added);
    p.at = this.now().getTime(); // the question stays open while they're fixing it

    if (thenAccept && items.length) return this.acceptPending(sender);

    if (changed.length) notes.push(`changed ${changed.join(', ')}`);
    if (dropped.length) notes.push(`taken out ${joinAnd(dropped)}`);
    if (have.length) notes.push(`kept ${joinAnd(have)} in the recipe but you've got ${have.length > 1 ? 'them' : 'it'}, so ${have.length > 1 ? 'they' : 'it'} won't go on the shopping list`);
    if (added.length) notes.push(`added ${joinAnd(added.map((a) => a.item))}`);
    const done = notes.length ? `👍 I've ${joinAnd(notes)}.\n\n` : '';
    const summary = this.pendingSummary();
    return this.pending ? done + summary : summary;
  }

  async applyPlanEdits(changes, thenAccept, sender) {
    const p = this.pending;
    const recipes = await this.store.getRecipes();
    const drop = new Set();
    for (const c of changes) {
      const i = c.n - 1;
      if (!Number.isInteger(i) || i < 0 || i >= p.picks.length) continue;
      if (c.op === 'drop') drop.add(i);
      if (c.op === 'swap') {
        let next = null;
        if (c.recipe) {
          const n = norm(c.recipe);
          next = recipes.find((r) => norm(r.name) === n || r.id.toUpperCase() === c.recipe.toUpperCase()) || recipes.find((r) => norm(r.name).includes(n));
        }
        next = next || swapOne(recipes, p.picks, new Set(p.recent), this.rand);
        if (next) p.picks[i] = next;
      }
    }
    for (const i of [...drop].sort((a, b) => b - a)) p.picks.splice(i, 1);
    if (!p.picks.length) {
      this.pending = null;
      return 'Nothing left, so no changes to the week.';
    }
    p.at = this.now().getTime();
    if (thenAccept) return this.acceptPending(sender);
    return this.planSummary('Now');
  }

  pendingSummary() {
    if (!this.pending.items.length) {
      const kind = this.pending.kind;
      this.pending = null;
      return kind === 'recipe' ? "No ingredients left, so I won't save it." : 'Nothing left from that photo, so I\'ve dropped it.';
    }
    if (this.pending.kind === 'recipe') return this.recipeSummary('Now');
    return `Now:\n${numbered(this.pending.items)}\n\nRight? Reply *yes* to add them.`;
  }

  // ---- Sunday nudge ---------------------------------------------------------------

  async _nudge() {
    const list = await this.store.getList();
    const parts = [];
    if (list.length) parts.push(`👋 Sunday check: the list has ${list.length} item${list.length === 1 ? '' : 's'}. Ready to shop? Say *shop* when you are, or *list* to see it.`);
    else parts.push('👋 Sunday check: the shopping list is empty.');
    parts.push('Want dinner ideas for the week? Say *plan this week*.');
    return parts.join('\n');
  }
}

/** "R3", "r003", "3" -> "R003"; "D2" -> "D002"; anything else -> null. */
export function recipeId(t) {
  const m = String(t || '').trim().match(/^([rd])?(\d{1,4})$/i);
  return m ? (m[1] || 'R').toUpperCase() + m[2].padStart(3, '0') : null;
}

/** True if a caption or message says the recipe is a dessert ("recipe dessert", "pudding"). */
export function isDessertWord(text) {
  return /\b(?:desserts?|puddings?|puds?|afters)\b/i.test(String(text || '')) && !/\bnot\s+(?:an?\s+)?(?:dessert|pudding)/i.test(String(text || ''));
}

/** A quantity times a factor, rounded to something you can measure. */
export function scaleQty(qty, factor) {
  if (factor === 1 || qty === '' || qty == null || isNaN(qty)) return qty;
  const x = Number(qty) * factor;
  const r = x >= 10 ? Math.round(x) : Math.round(x * 4) / 4;
  return String(r || Math.round(x * 100) / 100);
}

/**
 * "cook pancakes", "how do we make pancakes?", "pancake recipe", "recipe for
 * the fish pie for 2" -> { name, serves, sure }. sure = they clearly asked for
 * a recipe (so "not found" gets a reply); otherwise only a real match counts.
 */
export function cookQuery(text) {
  let s = text.trim().replace(/[?.!]+$/, '').replace(/\s+please$/i, '').replace(/^(?:(?:can|could) you\s+)?(?:please\s+)?/i, '').trim();
  let serves;
  const f = s.match(/^(.*?)\s+for\s+(\d{1,2}|two|three|four|five|six|eight)(?:\s+(?:people|of us|portions|servings))?$/i);
  if (f) {
    s = f[1];
    serves = Number(f[2]) || { two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8 }[f[2].toLowerCase()];
  }
  const strip = (x) => x.replace(/^(?:the|our|my|some|a|an)\s+/i, '').replace(/\s+(?:recipe|method)$/i, '').trim();
  let m;
  if ((m = s.match(/^(?:cook|let'?s (?:cook|make|do)|(?:show|give|send)(?: me| us)? (?:the )?(?:recipe|method) for|(?:recipe|method|instructions) for|how (?:do|did|should|can) (?:i|we|you) (?:make|cook|do)|how to (?:make|cook))\s+(.+)$/i))) {
    return { name: strip(m[1]), serves, sure: true };
  }
  if ((m = s.match(/^(?:make|show(?: me| us)?(?: the)?|what'?s in(?: the)?|what goes in(?: the)?|ingredients for(?: the)?)\s+(.+)$/i))) {
    return { name: strip(m[1]), serves, sure: false };
  }
  if ((m = s.match(/^(.+?)\s+(?:recipe|method)$/i)) && m[1].split(/\s+/).length <= 5) {
    return { name: strip(m[1]), serves, sure: false };
  }
  return null;
}

/** "a", "a and b", "a, b and c" */
function joinAnd(xs) {
  return xs.length <= 1 ? (xs[0] || '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

function skippedNote(skipped) {
  if (!skipped.length) return '';
  return ` Left out (always in): ${skipped.join(', ')}. Say "add ${skipped[0].toLowerCase()}" if you're low.`;
}

// When only a number is given ("make the bread 2"), these units still make sense; g, kg, l etc. don't.
const KEEP_UNITS = new Set(['pack', 'tin', 'jar', 'bottle', 'bag', 'box', 'loaf', 'pint']);

/** A list row by name, matching whole words only ("pasta" finds "Fresh pasta", not "Pastry"). Index or -1. */
function findByName(list, query) {
  const q = words(String(query).replace(/^(?:the|our|that|those|these)\s+/i, ''));
  if (!q.length) return -1;
  let i = list.findIndex((r) => words(r.item).join(' ') === q.join(' '));
  if (i === -1) i = list.findIndex((r) => containsWords(words(r.item), q));
  return i;
}

const QTY_WORDS = { a: '1', an: '1', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', twelve: '12', dozen: '12' };

/**
 * What a list item should become: "oat milk x2" -> { item, qty }, "6" / "x2" /
 * "2 packs" -> just the amount. undefined fields mean "keep as it is".
 */
export function newValue(value) {
  const v = value.trim().replace(/^["'“‘]+|["'”’.!]+$/g, '').trim();
  const q = v.match(/^(?:x\s*)?(\d+(?:\.\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|dozen)(?:\s*x)?(?:\s*([a-z]+))?(?:\s+(?:of them|of those|please))?$/i);
  if (q) {
    const qty = /^\d/.test(q[1]) ? q[1] : QTY_WORDS[q[1].toLowerCase()];
    if (!q[2]) return { qty };
    if (/^dozen$/i.test(q[2])) return { qty: String(Number(qty) * 12) };
    const unit = parseItem(`1 ${q[2]} x`).unit; // known unit words only
    if (unit) return { qty, unit };
  }
  const it = parseItem(v);
  if (!it.item) return null;
  return { item: it.item, qty: it.qty || undefined, unit: it.unit || undefined };
}

/**
 * A plain change to the shopping list, or null:
 *   "change 14 to little Freddie fruit oat pouch x2", "replace the milk with oat milk",
 *   "swap pasta for rice", "make 3 x2", "make the bananas 6", "14 should be oat pouches",
 *   "rename 5 to Greek yoghurt", "set 2 to 3 packs".
 * Returns { target, item?, qty?, unit? }; target is the list number or a name.
 */
export function listEdit(text) {
  const s = text.trim().replace(/\s+/g, ' ').replace(/[.!]+$/, '').replace(/,?\s+(?:please|pls|plz|thanks|ta)$/i, '');
  const num = '(?:(?:item|number|no\\.?|#)\\s*)?';
  let m;
  if ((m = s.match(new RegExp(`^(change|replace|swap|switch|rename|update|edit|correct|amend|make|set)\\s+${num}(.+?)\\s+(?:to|with|for|into|=|->|→)\\s+(.+)$`, 'i')))) {
    const target = m[2].trim();
    // "make"/"set" only with a number: "make pasta with pesto" is cooking talk.
    if (/^(make|set)$/i.test(m[1]) && !/^\d+$/.test(target)) return null;
    const v = newValue(m[3]);
    return v ? { target, ...v } : null;
  }
  if ((m = s.match(new RegExp(`^${num}(\\d+)\\s+(?:should be|should say|needs to be|=|->|→)\\s+(.+)$`, 'i')))) {
    const v = newValue(m[2]);
    return v ? { target: m[1], ...v } : null;
  }
  // "make 3 x2", "make the bananas 6": just an amount, no "to".
  if ((m = s.match(/^(?:make|set)\s+(?:(?:item|number|#)\s*)?(\d+|(?:the|our)\s+[a-z][a-z ]*?)\s+((?:x\s*)?\d+(?:\.\d+)?(?:\s*[a-z]+)?)$/i))) {
    const v = newValue(m[2]);
    return v && v.qty !== undefined && !v.item ? { target: m[1], ...v } : null;
  }
  return null;
}

/** Lower-case words, each without a plural ending, so "Tomatoes" matches "tomato". */
function words(s) {
  return String(s || '').split(/\s+/).map(norm).filter(Boolean);
}

/** True if `needle` words appear in a row inside `hay` words. */
function containsWords(hay, needle) {
  for (let i = 0; i + needle.length <= hay.length; i++) {
    if (needle.every((w, j) => hay[i + j] === w)) return true;
  }
  return false;
}

/**
 * Pull the ingredient out of a search like "show recipes with tofu",
 * "any recipes using chickpeas?", "recipes tofu", "tofu recipes",
 * "what can we make with tofu". Returns null if it isn't a search.
 * "recipes R001" (IDs) is left for the add-to-week command.
 */
export function ingredientQuery(text) {
  let s = text.trim().replace(/[?.!]+$/, '').replace(/\s+please$/i, '').trim();
  s = s.replace(/^(?:(?:can|could) you\s+)?(?:please\s+)?/i, '');
  const lead = '(?:(?:show|find|search|list|give|get|send|any|got|are there|do we have|what)(?:\\s+me|\\s+us)?\\s+)?(?:(?:all|any|the|some)\\s+)?(?:(?:of\\s+)?(?:the|our)\\s+)?';
  let m;
  if ((m = s.match(new RegExp(`^${lead}(?:recipes?|meals?|dishes)\\s+(?:with|using|that use|which use|that have|with some|containing|including|that include|that contain|featuring)\\s+(.+)$`, 'i')))) return clean(m[1]);
  if ((m = s.match(/^(?:what|which)\s+(?:recipes?|meals?)?\s*(?:can|could)\s+(?:we|i)\s+(?:make|cook)\s+(?:with|using)\s+(.+)$/i))) return clean(m[1]);
  if ((m = s.match(new RegExp(`^${lead}(\\S+(?:\\s+\\S+){0,2}?)\\s+recipes$`, 'i'))) && !m[1].split(/\s+/).every((w) => /^(?:my|all|the|our|show|list|any|some|me|us|see|good|nice|new|easy|quick|other|more)$/i.test(w))) return clean(m[1]);
  if ((m = s.match(/^(?:search|find)\s+recipes?\s+(?:for\s+)?(.+)$/i))) return clean(m[1]);
  if ((m = s.match(/^recipes?\s+(.+)$/i))) {
    const tokens = m[1].split(/[\s,]+/).filter(Boolean);
    if (tokens.every((t) => /^r?\d{1,4}$/i.test(t) || /^and$/i.test(t))) return null;
    return clean(m[1]);
  }
  return null;
}

function clean(q) {
  return q.replace(/^(?:some|the|any)\s+/i, '').replace(/\s+in\s+(?:it|them)$/i, '').trim() || null;
}
