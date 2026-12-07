// The bot's brain: takes a message, talks to the store (Google Sheet), the
// vision provider and the text model, and returns the reply text (or null to
// stay quiet). No WhatsApp code in here, so it can be tested with fakes.
//
// Fixed commands are matched first (fast, free, always work). Anything else
// goes to the text model, which says whether the message is for Basil and what
// to do; if the model is off or fails, the bot just stays quiet as before.

import { parseItems, mergeItems, findRow, numbered, formatItem, norm, splitItems, parseItem } from './parse.js';
import { understand, dayName } from './understand.js';
import { findUrl, recipeFromUrl, cleanRecipe } from './recipe.js';
import { WEEK, recentRecipeIds, pickDinners, swapOne, inPantry } from './plan.js';

const PENDING_TTL_MS = 3 * 60 * 60 * 1000; // a question ("right?") stays open for 3 hours
const DEFAULT_NIGHTS = 5;
const DAY_LONG = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };

export const HELP = `Hi, I'm Basil 🌿 Just talk to me normally ("we're out of eggs", "what's for dinner Thursday?"), or use these:
• *list*: show the shopping list
• *add* milk, 2 tins tomatoes, 500g mince
• *remove* milk (or remove 3)
• *plan this week*: I suggest 5 dinners from your recipes
• *week*: this week's dinners
• *recipes*: show recipe IDs
• *recipes with* tofu: recipes that use an ingredient
• *this week* R003 R007: add those recipes' ingredients
• *usuals*: add the ticked usual buys
• *pantry*: things you always have in (I skip them from recipes)
• *shop*: tell Rich the list is ready for Tesco
• *done*: after the shop, clear the list (saved to History)
Send a photo of the fridge note, a recipe link, or a cookbook photo with the caption "recipe".`;

const QUESTIONS = {
  photo: 'Shall I add these to the shopping list?',
  plan: 'Shall I use these dinners for the week?',
  recipe: 'Shall I save this recipe?',
  done: 'Shall I clear the shopping list?',
};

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
   * @param {() => Date} [deps.now]
   * @param {() => number} [deps.rand]
   */
  constructor({ store, vision, ai = null, shopperName = 'Rich', now = () => new Date(), rand = Math.random, log = () => {} }) {
    this.store = store;
    this.vision = vision;
    this.ai = ai;
    this.shopperName = shopperName;
    this.now = now;
    this.rand = rand;
    this.log = log;
    this.pending = null; // { kind: photo|recipe|plan|done, items, by, at, ... }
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

  nudge() {
    return this.serial(() => this._nudge());
  }

  async _handleText(raw, sender) {
    const addressed = /\bbasil\b/i.test(raw);
    // Strip an @mention of the bot or a "bot," / "Basil," prefix.
    const text = raw.trim().replace(/^@\S+\s*/, '').replace(/^(?:bot|basil)\s*[,:!-]?\s*/i, '').trim();
    if (!text) return addressed ? 'Hi! Say *help* to see what I can do.' : null;
    const lower = text.toLowerCase();

    // A question of Basil's (a photo, a plan, a recipe) is waiting for an answer.
    if (this.pendingActive()) {
      const r = await this.handlePendingReply(text, lower, sender);
      if (r !== undefined) return r;
    }

    const fixed = await this.fixedCommand(text, lower, sender);
    if (fixed !== undefined) return fixed;

    const url = findUrl(text);
    if (url) return this.importRecipeLink(url, text, sender);

    return this.plainEnglish(text, sender, addressed);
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

    if (/^(?:(?:show|list|see|all|our)(?:\s+(?:me|us))?\s+)?(?:(?:all|the|our)\s+)?recipes?$/i.test(lower)) return this.showRecipes();

    const q = ingredientQuery(text);
    if (q) return this.searchRecipes(q);

    if (/^(?:(?:show|what'?s|what is)\s+)?(?:(?:this|the)\s+)?(?:week|week'?s plan|weekly plan|menu|meal plan|dinners)\??$/i.test(lower)) return this.showWeek();

    if ((m = text.match(/^(?:this week|week|cook|recipes?)\s*:?\s+(.+)$/is))) {
      return this.addRecipes(m[1], sender);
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
  async plainEnglish(text, sender, addressed) {
    if (!this.ai) return null;
    let intent;
    try {
      intent = await understand(this.ai, text, { now: this.now(), waitingFor: this.pendingActive() ? QUESTIONS[this.pending.kind] : null });
    } catch (err) {
      this.log(`Text model failed: ${err.message}`);
      return addressed ? 'Sorry, my brain is offline for a moment. The usual commands still work: say *help*.' : null;
    }
    this.log(`Understood: ${JSON.stringify(intent)}`);
    switch (intent.action) {
      case 'add': return this.addToList(intent.items, { source: 'text', by: sender });
      case 'remove': return this.removeFromList(intent.items.join(', '));
      case 'list': return this.showList();
      case 'recipes': return this.showRecipes();
      case 'search': return this.searchRecipes(intent.ingredient);
      case 'cook': return this.addRecipes(intent.recipes.join(', '), sender);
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
      case 'yes':
      case 'no':
        if (this.pendingActive()) return this.handlePendingReply(intent.action, intent.action, sender);
        return addressed ? "Sorry, I'm not sure what that's about. Say *help* to see what I can do." : null;
      default:
        return addressed ? "Sorry, I didn't catch that. Say *help* to see what I can do." : null;
    }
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

  async shop() {
    const list = await this.store.getList();
    if (!list.length) return 'The list is empty, nothing to shop for yet.';
    return `✅ List is ready: ${list.length} item${list.length === 1 ? '' : 's'}.\n${this.shopperName}, open the Claude project and say "fill the Tesco basket from Next Shop". Claude fills the basket, you check out.`;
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

  async showRecipes() {
    const recipes = await this.store.getRecipes();
    if (!recipes.length) return 'No recipes in the sheet yet. Send me a recipe link to add one.';
    return 'Recipes:\n' + recipes.map((r) => `${r.id} ${r.name}`).join('\n') + '\n\nSay e.g. "this week R001 R003".';
  }

  /** "recipes with tofu": list recipes whose ingredients (or name) mention every search term. */
  async searchRecipes(query) {
    const terms = splitItems(query).map(words).filter((t) => t.length);
    if (!terms.length) return null;
    const [recipes, ingredients] = await Promise.all([this.store.getRecipes(), this.store.getIngredients()]);
    const hits = recipes.filter((r) => {
      const id = r.id.toUpperCase();
      const texts = ingredients.filter((i) => i.recipeId.toUpperCase() === id).map((i) => i.ingredient);
      texts.push(r.name);
      return terms.every((t) => texts.some((x) => containsWords(words(x), t)));
    });
    const label = query.trim();
    if (!hits.length) return `No recipes with ${label} in the sheet. Say "recipes" to see them all.`;
    return `Recipes with ${label} (${hits.length}):\n` + hits.map((r) => `${r.id} ${r.name}`).join('\n') +
      `\n\nSay e.g. "this week ${hits[0].id}" to add the ingredients.`;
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
        if (/^r?\d{1,4}$/i.test(name)) {
          const r = recipes.find((x) => x.id.toUpperCase() === 'R' + name.replace(/^r/i, '').padStart(3, '0'));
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

  /** Put recipes' ingredients on the list, leaving out pantry items. */
  async addIngredientsOf(chosen, sender) {
    const [ingredients, pantry] = await Promise.all([this.store.getIngredients(), this.getPantry()]);
    const items = [];
    const skipped = [];
    for (const r of chosen) {
      for (const ing of ingredients.filter((i) => i.recipeId.toUpperCase() === r.id.toUpperCase())) {
        if (inPantry(ing.ingredient, pantry)) {
          if (!skipped.some((s) => norm(s) === norm(ing.ingredient))) skipped.push(ing.ingredient);
          continue;
        }
        items.push({ item: ing.ingredient, qty: ing.qty, unit: ing.unit, source: r.id });
      }
    }
    const list = await this.store.getList();
    if (!items.length) return { added: 0, skipped, total: list.length };
    const next = mergeItems(list, items, { by: sender, at: this.stamp() });
    await this.store.saveList(next);
    return { added: items.length, skipped, total: next.length };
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
    const asked = /\brecipe|save|add\b/i.test(text) || text.trim() === url;
    let recipe;
    try {
      recipe = await recipeFromUrl(url, this.ai);
    } catch (err) {
      this.log(`Recipe link ${url}: ${err.message}`);
      return asked ? `Sorry, I couldn't get a recipe from that link (${err.message}). You can send a photo of it with the caption "recipe" instead.` : null;
    }
    return this.offerRecipe(recipe, sender);
  }

  offerRecipe(recipe, sender) {
    this.pending = { kind: 'recipe', items: recipe.ingredients, recipe: { name: recipe.name, serves: recipe.serves, link: recipe.link || '' }, by: sender, at: this.now().getTime() };
    return this.recipeSummary('📖 Found');
  }

  recipeSummary(title) {
    const { recipe, items } = this.pending;
    return `${title} *${recipe.name}*${recipe.serves ? ` (serves ${recipe.serves})` : ''}:\n${numbered(items)}\n\nSave it to the recipes? Reply *yes*, fix it first ("3 garlic", "drop 2", "also lemon", "call it Mum's chilli"), or *no*.`;
  }

  async saveRecipe(p) {
    const id = await this.store.addRecipe({ ...p.recipe, ingredients: p.items });
    return `✅ Saved as ${id} ${p.recipe.name} (${p.items.length} ingredients). Say "this week ${id}" to add them to the list.`;
  }

  // ---- Photos --------------------------------------------------------------

  async _handleImage(buffer, mimeType, caption, sender) {
    if (/\brecipe\b/i.test(caption || '')) return this.readRecipePhoto(buffer, mimeType, sender);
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

  async readRecipePhoto(buffer, mimeType, sender) {
    let recipe;
    try {
      recipe = cleanRecipe(await this.vision.readRecipe(buffer, mimeType));
    } catch (err) {
      return `Sorry, I couldn't read a recipe in that photo (${err.message}).`;
    }
    if (!recipe.ingredients.length) return "Sorry, I couldn't see a recipe's ingredients in that photo. Try a closer shot of the ingredients list.";
    return this.offerRecipe({ ...recipe, name: recipe.name || 'New recipe' }, sender);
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
    if (YES.test(lower)) {
      this.pending = null;
      if (p.kind === 'plan') return this.acceptPlan(p, sender);
      if (p.kind === 'recipe') return this.saveRecipe(p);
      if (p.kind === 'done') return this.clearList();
      return this.addToList(p.items, { source: 'photo', by: p.by || sender });
    }
    if (NO.test(lower)) {
      this.pending = null;
      return { photo: 'OK, ignored that photo.', plan: 'OK, no changes to the week.', recipe: "OK, I won't save it.", done: 'OK, the list stays as it is.' }[p.kind];
    }
    if (p.kind === 'done') return undefined;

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

    // photo and recipe: edit the list of items
    if (p.kind === 'recipe' && (m = text.match(/^(?:call it|name it|rename(?: it)?(?: to)?|name|title)\s*:?\s+(.+)$/i))) {
      p.recipe.name = m[1].trim().replace(/^["']|["']$/g, '');
      return this.recipeSummary('Now');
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

function skippedNote(skipped) {
  if (!skipped.length) return '';
  return ` Left out (always in): ${skipped.join(', ')}. Say "add ${skipped[0].toLowerCase()}" if you're low.`;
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
