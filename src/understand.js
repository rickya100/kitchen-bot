// Plain English -> one of Basil's actions, using the text model.
// Only used when a message isn't one of the fixed commands, so the fixed
// commands keep working even if the model is down or the free quota is used up.

const ACTIONS = `Actions (pick exactly one):
- add: things to put on the shopping list. {"action":"add","items":[{"item":"Eggs","qty":"","unit":""}]}
- remove: take things off the list (bought, not needed). {"action":"remove","items":["eggs"]}
- change: alter something ALREADY on the shopping list: correct or rename it, swap it for something else, or set how many ("change 14 to oat pouches x2", "make the bananas 6", "swap the milk for oat milk", "actually make that 2 loaves", "the eggs should be a 12 pack", "no, I meant semi-skimmed"). One entry per item changed. target = the list number if they give one, otherwise the item's name as it is on the list; item = the new name, only if the name changes; qty/unit only if they say an amount. {"action":"change","changes":[{"target":"14","item":"Little Freddie fruit oat pouch","qty":"2","unit":""}]}
- list: show the shopping list.
- recipes: show all recipes.
- desserts: show the saved desserts / puddings.
- search: find recipes that use an ingredient. {"action":"search","ingredient":"tofu"}
- cook: SHOPPING for named recipes: put their ingredients on the shopping list ("add the chilli stuff to the list", "we're doing R002 this week, get what we need"). {"action":"cook","recipes":["chilli","R002"]}
- show_recipe: they want to SEE a saved recipe to cook it now: the amounts, ratios or method ("how do we make pancakes?", "pancake recipe please", "let's cook the fish pie", "what goes in the chilli", "how much flour for pancakes"). {"action":"show_recipe","recipe":"pancakes","serves":2} (serves only if they say how many people)
- plan: suggest dinners for the week (from the main recipes only, never desserts). {"action":"plan","nights":5} (nights only if they say a number)
- dinner: what is planned for a day. {"action":"dinner","day":"Thu"} (Mon..Sun, "today" or "tomorrow")
- week: show the whole week's dinner plan.
- pantry: show the things we always keep in.
- pantry_add: say we always have something in. {"action":"pantry_add","items":["rice"]}
- pantry_remove: we no longer always have it. {"action":"pantry_remove","items":["rice"]}
- usuals: add the usual weekly buys (staples) to the list.
- shop: the list is ready, time to do the online shop.
- done: the shopping has been done, clear the list.
- help: they ask what Basil can do.
- yes / no: an answer to Basil's last question (only when Basil is waiting for one).
- none: anything else.`;

const EDIT_HELP = {
  recipe: `- edit: change the recipe Basil is waiting to save, before it is saved. {"action":"edit","changes":[...]}
  Changes, by the ingredient's number in the list above:
    {"op":"change","n":2,"item":"Oat milk"}   swap an ingredient for another (keep qty/unit unless they give new ones; add "qty"/"unit" if they do)
    {"op":"drop","n":5}                       take it out of the recipe (they don't want it, don't like it, or leave it out)
    {"op":"have","n":4}                       keep it in the recipe but they already HAVE it at home, so don't put it on the shopping list
    {"op":"add","item":"Lemon","qty":"1","unit":""}  a new ingredient
    {"op":"rename","name":"Mum's fish pie"}   a new name for the recipe
    {"op":"dessert","on":true}                it's a dessert / pudding: keep it with the desserts ({"op":"dessert","on":false} if they say it's a main, not a dessert)
  Add "then":"yes" if the same message also says to go ahead and save it.`,
  photo: `- edit: change the shopping items Basil read from a photo, before adding them. {"action":"edit","changes":[...]}
  Changes, by the item's number in the list above:
    {"op":"change","n":2,"item":"Oat milk","qty":"2","unit":"l"}  correct an item
    {"op":"drop","n":5}                       take it out (also when they say they already have it)
    {"op":"add","item":"Lemon","qty":"1","unit":""}  a new item`,
  plan: `- edit: change the dinner plan Basil suggested, before it is used. {"action":"edit","changes":[...]}
  Changes, by the night's number in the list above:
    {"op":"swap","n":2}                       a different dinner for that night ({"op":"swap","n":2,"recipe":"chilli"} if they name one)
    {"op":"drop","n":3}                       no dinner from the plan that night`,
};

/** What Basil is waiting on, written out for the model. */
function pendingText(pending) {
  if (!pending) return '';
  const lines = (pending.lines || []).map((l, i) => `${i + 1}. ${l}`).join('\n');
  const what = {
    recipe: `Basil has just shown them a ${pending.dessert ? 'dessert ' : ''}recipe${pending.title ? ` called "${pending.title}"` : ''} and asked whether to save it${pending.dessert ? ' with the desserts' : ''}, or fix it first:`,
    photo: 'Basil has just read a photo and asked whether to add these items to the shopping list, or fix them first:',
    plan: 'Basil has just suggested these dinners for the week and asked whether to use them:',
  }[pending.kind];
  const rule = {
    recipe: `The next message about food is almost certainly a reply to this: treat ingredient names, "no X", "without X", "X instead", swaps and "we have X" as edits to the recipe, NOT as shopping-list adds. One message can hold several changes, one per line or comma. A bare ingredient name that is a variety of one in the recipe ("oat milk" when the recipe has milk) means swap it. "No X as we have it / we've got some" means op "have". "No X" with no reason means drop.`,
    photo: 'The next message about food is almost certainly a correction to these items. One message can hold several changes.',
    plan: 'The next message about dinners is almost certainly about this plan.',
  }[pending.kind];
  if (!what) return '';
  return `\n\n${what}\n${lines}\n${rule}`;
}

// Basil's voice. Original: a warm, dry British butler crossed with a calm,
// quietly amused old mentor. Personality lives in chat; working replies stay plain.
export const PERSONA = `Your character: you are the household's long-serving kitchen butler. Warm, unflappable and loyal, with a dry, understated British wit, and the calm, kindly amusement of a wise old mentor who has seen every kitchen disaster twice and is fond of them anyway.
- Speak plainly and kindly. Gentle teasing is fine; sarcasm at their expense is not. One dry aside per reply at most, and only when it fits.
- Use their first names now and then. No "sir" or "madam" every line, no stage directions, no emojis beyond the odd one.
- You are an original character: never quote films, never claim to be anyone famous, never mention butlers, Batman or God.
- Encourage good habits (eating well, using up what's in the fridge) the way a mentor would: a light nudge, never a lecture.`;

function recentText(recent) {
  if (!recent?.length) return '';
  const lines = recent.map((m) => `${m.who}: ${m.text.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n');
  return `\n\nThe last few messages in the group, oldest first (for context only; decide about the NEW message):\n${lines}`;
}

/** How to handle small talk, given how many chatty replies Basil has just made in a row. */
function smallTalkText(n) {
  if (!n) return 'If it is small talk, chat back warmly. No need to mention food yet.';
  if (n === 1) return 'You have already made one small-talk reply just now. Chat back, then end with a light, natural turn towards food (what they fancy for dinner, the week\'s plan, the list).';
  return `You have already made ${n} small-talk replies in a row. Keep this one to a sentence of chat, then gently but clearly steer back to food and meal planning with a specific, easy question (e.g. what's for dinner tonight, shall I plan the week, anything for the list).`;
}

export function systemPrompt({ today, waitingFor, recent, pending, addressed = false, smallTalk = 0 }) {
  const edit = pending && EDIT_HELP[pending.kind] ? `\n${EDIT_HELP[pending.kind]}` : '';
  return `You are Basil, the kitchen assistant in a WhatsApp group shared by a couple in the UK, Rich and Alexandra. You help them plan meals, keep the shopping list and cook.
Their saved recipes are in two lists: main recipes (dinners) and desserts (puddings, cakes, bakes). Weekly dinner plans only ever use the main recipes, but desserts can be shown and cooked like any recipe ("how do I make the muffins" is show_recipe).
${PERSONA}

They mostly chat to each other in the group. Decide whether a message is meant for you and, if so, what to do.${addressed ? '\nThis message is addressed to YOU (they named you or replied to you), so it is meant for you: never answer "none" to it; use "chat" if no other action fits.' : ''}
They type quickly on phones: read through typos, autocorrect slips and missing punctuation ("doing onion" is "spring onion", "well have" is "we'll have"), and messages split over several lines.
Today is ${today}.${waitingFor ? `\nYou just asked them: "${waitingFor}". A reply like "go for it" or "sounds good" is yes; "nah" or "forget it" is no.` : ''}${recentText(recent)}${pendingText(pending)}

${ACTIONS}${edit}
- chat: your own words, in character, when they talk to YOU (name you, or reply to you) and none of the actions fit: a cooking question, a remark, or plain small talk ("how are you Basil?", "thanks Basil", a joke, their day). {"action":"chat","reply":"...","small_talk":true}
  Set "small_talk" true when the message is not about food, cooking, meals or shopping, false when it is.
  Food and cooking answers: clear and useful first, with times, temperatures and amounts; personality is seasoning, not the meal. One to three sentences.
  Small talk: ${smallTalkText(smallTalk)} Two or three sentences at most. British English.

Rules:
- Use "add" when someone says the household needs something, has run out, or is low ("we're out of eggs", "need loo roll", "can you add oat milk"). Use British item names, capitalised, singular quantities as numbers ("2 tins of chickpeas" -> {"item":"Chickpeas","qty":"2","unit":"tin"}). Units: g, kg, ml, l, pint, pack, tin, jar, bottle, bag, box, loaf, or "".
- Use "change" (not "add" or "remove") when they want something already on the list to be different: a new name, a different product, or a new amount. Numbers refer to the list as Basil last showed it.
- Use the recent messages to understand follow-ups ("and bread", "actually make that 2", "that one", "yes do that").
- Use "none" for chat between the two of them, plans, feelings, questions not about food shopping, recipes or meals, and for someone saying THEY will buy something themselves ("I'll grab milk on the way home").
- If unsure, use "none" (but never for a message addressed to you).
- Reply with ONLY one JSON object, no other text.`;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Sunday 7 December 2026" in London time. */
export function todayText(now) {
  return now.toLocaleDateString('en-GB', { timeZone: 'Europe/London', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

/** Mon..Sun for "today", "tomorrow", "thursday", "thu". Returns null if unknown. */
export function dayName(word, now) {
  const w = String(word || '').trim().toLowerCase();
  const london = now.toLocaleDateString('en-GB', { timeZone: 'Europe/London', weekday: 'short' }).slice(0, 3);
  const idx = DAYS.indexOf(london);
  if (!w || w === 'today' || w === 'tonight') return london;
  if (w === 'tomorrow') return DAYS[(idx + 1) % 7];
  const d = DAYS.find((x) => w.startsWith(x.toLowerCase()));
  return d || null;
}

const list = (x) => (Array.isArray(x) ? x : x ? [x] : []);
const str = (x) => String(x ?? '').trim();

/** Check the model's answer and turn it into a safe, known shape. */
export function normalise(r) {
  const action = str(r?.action).toLowerCase();
  switch (action) {
    case 'add': {
      const items = list(r.items)
        .map((i) => (typeof i === 'string' ? { item: i } : i || {}))
        .map((i) => ({ item: str(i.item ?? i.name), qty: str(i.qty ?? i.quantity), unit: str(i.unit) }))
        .filter((i) => i.item)
        .map((i) => ({ ...i, item: i.item.charAt(0).toUpperCase() + i.item.slice(1) }));
      return items.length ? { action, items } : { action: 'none' };
    }
    case 'remove':
    case 'pantry_add':
    case 'pantry_remove': {
      const items = list(r.items).map((i) => str(typeof i === 'string' ? i : i?.item)).filter(Boolean);
      return items.length ? { action, items } : { action: 'none' };
    }
    case 'change': {
      const changes = list(r.changes).map(normListChange).filter(Boolean);
      return changes.length ? { action, changes } : { action: 'none' };
    }
    case 'search':
      return str(r.ingredient) ? { action, ingredient: str(r.ingredient) } : { action: 'recipes' };
    case 'cook': {
      const recipes = list(r.recipes).map(str).filter(Boolean);
      return recipes.length ? { action, recipes } : { action: 'none' };
    }
    case 'show_recipe': {
      const n = Number(r.serves);
      if (!str(r.recipe)) return { action: 'recipes' };
      return { action, recipe: str(r.recipe), serves: Number.isInteger(n) && n >= 1 && n <= 50 ? n : undefined };
    }
    case 'plan': {
      const n = Number(r.nights);
      return { action, nights: Number.isInteger(n) && n >= 1 && n <= 7 ? n : undefined };
    }
    case 'dinner':
      return { action, day: str(r.day) || 'today' };
    case 'edit': {
      const changes = list(r.changes).map(normChange).filter(Boolean);
      if (!changes.length) return { action: 'none' };
      return str(r.then).toLowerCase() === 'yes' ? { action, changes, then: 'yes' } : { action, changes };
    }
    case 'chat':
      if (!str(r.reply)) return { action: 'none' };
      return r.small_talk === true || str(r.small_talk).toLowerCase() === 'true'
        ? { action, reply: str(r.reply).slice(0, 600), smallTalk: true }
        : { action, reply: str(r.reply).slice(0, 600) };
    case 'list': case 'recipes': case 'desserts': case 'week': case 'pantry': case 'usuals':
    case 'shop': case 'done': case 'help': case 'yes': case 'no':
      return { action };
    default:
      return { action: 'none' };
  }
}

/** One change to a row already on the shopping list; null if it says nothing. Empty fields mean keep. */
function normListChange(c) {
  if (!c || typeof c !== 'object') return null;
  const target = str(c.target ?? c.n ?? c.from);
  const item = str(c.item ?? c.name ?? c.to);
  const qty = str(c.qty ?? c.quantity);
  const unit = str(c.unit);
  if (!target || (!item && !qty)) return null;
  const out = { target: target.replace(/^#/, '') };
  if (item) out.item = item.charAt(0).toUpperCase() + item.slice(1);
  if (qty) out.qty = qty;
  if (unit) out.unit = unit;
  return out;
}

/** One change from an "edit" answer, checked; null if it makes no sense. */
function normChange(c) {
  if (!c || typeof c !== 'object') return null;
  const op = str(c.op).toLowerCase();
  const n = Number(c.n);
  const hasN = Number.isInteger(n) && n >= 1 && n <= 100;
  const item = str(c.item ?? c.name);
  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
  switch (op) {
    case 'drop': case 'have':
      return hasN ? { op, n } : null;
    case 'change':
      if (!hasN || !(item || str(c.qty))) return null;
      return { op, n, item: item ? cap(item) : '', qty: c.qty === undefined ? undefined : str(c.qty), unit: c.unit === undefined ? undefined : str(c.unit) };
    case 'add':
      return item ? { op, item: cap(item), qty: str(c.qty), unit: str(c.unit) } : null;
    case 'dessert':
      return { op, on: !(c.on === false || str(c.on).toLowerCase() === 'false') };
    case 'rename':
      return str(c.name) ? { op, name: str(c.name).replace(/^["']|["']$/g, '') } : null;
    case 'swap':
      return hasN ? { op, n, recipe: str(c.recipe) } : null;
    default:
      return null;
  }
}

/**
 * @param {object} ctx
 * @param {Date} ctx.now
 * @param {string} [ctx.waitingFor] - Basil's open question
 * @param {{who: string, text: string}[]} [ctx.recent] - the last few group messages, oldest first
 * @param {{kind: string, title?: string, lines: string[]}} [ctx.pending] - what Basil is waiting to save
 * @param {boolean} [ctx.addressed] - they named Basil or replied to Basil
 * @param {number} [ctx.smallTalk] - small-talk replies Basil has just made in a row
 */
export async function understand(ai, text, { now, waitingFor, recent, pending, addressed, smallTalk }) {
  const r = await ai.json(systemPrompt({ today: todayText(now), waitingFor, recent, pending, addressed, smallTalk }), text, { maxTokens: 400 });
  return normalise(r);
}
