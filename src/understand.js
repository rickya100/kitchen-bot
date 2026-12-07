// Plain English -> one of Basil's actions, using the text model.
// Only used when a message isn't one of the fixed commands, so the fixed
// commands keep working even if the model is down or the free quota is used up.

const ACTIONS = `Actions (pick exactly one):
- add: things to put on the shopping list. {"action":"add","items":[{"item":"Eggs","qty":"","unit":""}]}
- remove: take things off the list (bought, not needed). {"action":"remove","items":["eggs"]}
- list: show the shopping list.
- recipes: show all recipes.
- search: find recipes that use an ingredient. {"action":"search","ingredient":"tofu"}
- cook: add named recipes' ingredients to the list. {"action":"cook","recipes":["chilli","R002"]}
- plan: suggest dinners for the week. {"action":"plan","nights":5} (nights only if they say a number)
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

export function systemPrompt({ today, waitingFor }) {
  return `You are Basil, a helpful kitchen assistant in a WhatsApp group shared by a couple in the UK.
They mostly chat to each other in the group. Decide whether a message is meant for you and, if so, what to do.
Today is ${today}.${waitingFor ? `\nYou just asked them: "${waitingFor}". A reply like "go for it" or "sounds good" is yes; "nah" or "forget it" is no.` : ''}

${ACTIONS}

Rules:
- Use "add" when someone says the household needs something, has run out, or is low ("we're out of eggs", "need loo roll", "can you add oat milk"). Use British item names, capitalised, singular quantities as numbers ("2 tins of chickpeas" -> {"item":"Chickpeas","qty":"2","unit":"tin"}). Units: g, kg, ml, l, pint, pack, tin, jar, bottle, bag, box, loaf, or "".
- Use "none" for chat between the two of them, plans, feelings, questions not about food shopping, recipes or meals, and for someone saying THEY will buy something themselves ("I'll grab milk on the way home").
- If unsure, use "none".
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
    case 'search':
      return str(r.ingredient) ? { action, ingredient: str(r.ingredient) } : { action: 'recipes' };
    case 'cook': {
      const recipes = list(r.recipes).map(str).filter(Boolean);
      return recipes.length ? { action, recipes } : { action: 'none' };
    }
    case 'plan': {
      const n = Number(r.nights);
      return { action, nights: Number.isInteger(n) && n >= 1 && n <= 7 ? n : undefined };
    }
    case 'dinner':
      return { action, day: str(r.day) || 'today' };
    case 'list': case 'recipes': case 'week': case 'pantry': case 'usuals':
    case 'shop': case 'done': case 'help': case 'yes': case 'no':
      return { action };
    default:
      return { action: 'none' };
  }
}

export async function understand(ai, text, { now, waitingFor }) {
  const r = await ai.json(systemPrompt({ today: todayText(now), waitingFor }), text, { maxTokens: 300 });
  return normalise(r);
}
