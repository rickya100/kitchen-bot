// Reading a recipe from a web page. Most recipe sites (BBC Good Food, Tesco
// Real Food, Jamie Oliver, blogs on WordPress recipe plugins) put the recipe in
// the page as schema.org JSON-LD for Google, so no AI is needed to find it.
// The text model only tidies the ingredient lines into item / qty / unit, and
// reads pages without JSON-LD.

const MAX_BYTES = 3_000_000;

export function findUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"]+/i);
  return m ? m[0].replace(/[).,!?]+$/, '') : null;
}

export async function fetchPage(url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error('not a web link');
  // Don't let a link poke at things on the home network.
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[?::1|0\.)/i.test(u.hostname)) throw new Error('not a public web page');
  const res = await fetch(u, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-GB,en;q=0.9',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`the site said ${res.status}`);
  const type = res.headers.get('content-type') || '';
  if (!/html/i.test(type)) throw new Error('that link is not a web page');
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    chunks.push(value);
    if (size > MAX_BYTES) { reader.cancel().catch(() => {}); break; }
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The schema.org Recipe object in a page's JSON-LD, or null. */
export function findJsonLdRecipe(html) {
  const re = /<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let data;
    try {
      data = JSON.parse(m[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, ''));
    } catch {
      continue;
    }
    const found = walk(data);
    if (found) return found;
  }
  return null;
}

function walk(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const f = walk(n, depth + 1);
      if (f) return f;
    }
    return null;
  }
  const t = node['@type'];
  if ((Array.isArray(t) ? t : [t]).some((x) => String(x).toLowerCase() === 'recipe') && node.recipeIngredient) return node;
  for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) {
    const f = walk(node[k], depth + 1);
    if (f) return f;
  }
  return null;
}

/** Recipe JSON-LD -> { name, serves, lines (ingredient lines), method (steps) } */
export function fromJsonLd(r) {
  const yieldText = [].concat(r.recipeYield || []).map(String).join(' ');
  const serves = (yieldText.match(/\d+/) || [''])[0];
  return {
    name: decode(String(r.name || '').trim()),
    serves,
    lines: [].concat(r.recipeIngredient || []).map((x) => decode(String(x)).replace(/\s+/g, ' ').trim()).filter(Boolean),
    method: methodSteps(r.recipeInstructions),
  };
}

/**
 * schema.org recipeInstructions -> ["Heat the oven...", ...]. It can be one
 * string, a list of strings, HowToStep objects, or HowToSections of steps.
 */
export function methodSteps(x, depth = 0) {
  if (!x || depth > 4) return [];
  if (typeof x === 'string') {
    const text = stripHtml(x);
    // One long string: split on new lines, or on "1." style numbering.
    const parts = text.split(/\n+|(?:^|\s)(?=\d{1,2}[.)]\s)/).map(tidyStep).filter(Boolean);
    return parts.length ? parts : [];
  }
  if (Array.isArray(x)) return x.flatMap((y) => methodSteps(y, depth + 1));
  if (typeof x === 'object') {
    if (x.itemListElement) return methodSteps(x.itemListElement, depth + 1);
    const t = x.text || x.name || x.description;
    return t ? [tidyStep(stripHtml(String(t)))].filter(Boolean) : [];
  }
  return [];
}

function stripHtml(s) {
  return decode(String(s).replace(/<br\s*\/?>|<\/(p|li|div)>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ');
}

function tidyStep(s) {
  return String(s || '').replace(/^\s*(?:step\s*)?\d{1,2}\s*[.):-]?\s+/i, '').replace(/\s+/g, ' ').trim();
}

/** Steps from a model's answer: a list of strings, or one string. */
export function cleanMethod(m) {
  return methodSteps(Array.isArray(m) ? m.map(String) : m ? String(m) : '').slice(0, 40).map((s) => s.slice(0, 600));
}

/** Visible text of a page, roughly, for the model to read when there's no JSON-LD. */
export function pageText(html, max = 12_000) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [, ''])[1];
  const body = html
    .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|li|div|h\d|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decode(`${title}\n${body}`).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, max);
}

function decode(s) {
  return s
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;|&#x27;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&frac12;/g, '½').replace(/&frac14;/g, '¼').replace(/&frac34;/g, '¾')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

// ---- Ingredient lines without AI -------------------------------------------

const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 0.33, '⅔': 0.67, '⅛': 0.125 };
const UNIT_WORDS = {
  g: 'g', gram: 'g', grams: 'g', kg: 'kg', ml: 'ml', l: 'l', litre: 'l', litres: 'l',
  tbsp: 'tbsp', tablespoon: 'tbsp', tablespoons: 'tbsp', tsp: 'tsp', teaspoon: 'tsp', teaspoons: 'tsp',
  tin: 'tin', tins: 'tin', can: 'tin', cans: 'tin', pack: 'pack', packs: 'pack', packet: 'pack', jar: 'jar',
  bunch: 'bunch', bunches: 'bunch', clove: 'clove', cloves: 'clove', pinch: 'pinch', handful: 'handful',
  cup: 'cup', cups: 'cup', oz: 'oz', lb: 'lb', pint: 'pint', pints: 'pint',
};

/** "2 tbsp olive oil, plus extra" -> {item:"Olive oil", qty:"2", unit:"tbsp"}. Good enough as a fallback. */
export function parseIngredientLine(line) {
  let s = line.replace(/\([^)]*\)/g, ' ').replace(/,.*$/, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/(\d)\s*([½¼¾⅓⅔⅛])/g, (_, a, f) => String(Number(a) + FRACTIONS[f]));
  s = s.replace(/[½¼¾⅓⅔⅛]/g, (f) => String(FRACTIONS[f]));
  s = s.replace(/\b(\d+)\/(\d+)\b/g, (_, a, b) => String(Math.round((a / b) * 100) / 100));
  let qty = '';
  let unit = '';
  const m = s.match(/^(\d+(?:\.\d+)?)(?:\s*-\s*\d+(?:\.\d+)?)?\s*([a-z]+)?\.?\s+(.*)$/i);
  if (m) {
    qty = m[1];
    const u = m[2] && UNIT_WORDS[m[2].toLowerCase()];
    if (u) { unit = u; s = m[3]; } else s = [m[2], m[3]].filter(Boolean).join(' ');
  }
  s = s.replace(/^(of|x)\s+/i, '').trim();
  return { item: s.charAt(0).toUpperCase() + s.slice(1), qty, unit };
}

// ---- With the text model -----------------------------------------------------

const TIDY_PROMPT = `You turn recipe ingredient lines into a shopping-friendly JSON list.
Reply with ONLY JSON like {"name":"Veggie chilli","serves":"4","ingredients":[{"item":"Red onion","qty":"2","unit":""},{"item":"Chopped tomatoes","qty":"2","unit":"tin"}]}
- item: what you'd buy, British name, capitalised, no preparation words ("finely chopped", "to serve").
- qty: a number as text ("0.5" for ½), or "" if none. unit: g, kg, ml, l, tbsp, tsp, tin, pack, jar, bunch, clove, or "".
- Keep every ingredient, in order. Keep the recipe name short.`;

const READ_PAGE_PROMPT = `Below is the text of a web page. If it contains a recipe, reply with ONLY JSON like
{"name":"Veggie chilli","serves":"4","ingredients":[{"item":"Red onion","qty":"2","unit":""}],"method":["Fry the onion for 5 mins.","Add the beans and simmer."]}
- method: the cooking steps in order, as written (shorten very long ones), or [] if there are none.
- item: what you'd buy, British name, capitalised, no preparation words. qty: number as text or "". unit: g, kg, ml, l, tbsp, tsp, tin, pack, jar, bunch, clove, or "".
If there is no recipe, reply with {"name":"","ingredients":[]}.`;

export function cleanRecipe(r, fallback = {}) {
  const ingredients = (Array.isArray(r?.ingredients) ? r.ingredients : [])
    .map((i) => (typeof i === 'string' ? parseIngredientLine(i) : i || {}))
    .map((i) => ({ item: String(i.item ?? i.name ?? '').trim(), qty: String(i.qty ?? i.quantity ?? '').trim(), unit: String(i.unit ?? '').trim() }))
    .filter((i) => i.item)
    .map((i) => ({ ...i, item: i.item.charAt(0).toUpperCase() + i.item.slice(1) }));
  const method = cleanMethod(r?.method ?? r?.steps ?? r?.instructions);
  return {
    name: String(r?.name || fallback.name || '').trim().slice(0, 80),
    serves: String(r?.serves || fallback.serves || '').match(/\d+/)?.[0] || '',
    ingredients,
    method: method.length ? method : fallback.method || [],
  };
}

/** Just the method of the recipe at a link (for recipes saved before methods were kept). [] if none. */
export async function methodFromUrl(url, ai) {
  const html = await fetchPage(url);
  const ld = findJsonLdRecipe(html);
  if (ld) return fromJsonLd(ld).method;
  if (!ai) return [];
  return cleanRecipe(await ai.json(READ_PAGE_PROMPT, pageText(html), { maxTokens: 3000 })).method;
}

/** A link -> { name, serves, link, ingredients, method } or throws with a reason a person can read. */
export async function recipeFromUrl(url, ai) {
  const html = await fetchPage(url);
  const ld = findJsonLdRecipe(html);
  let recipe;
  if (ld) {
    const base = fromJsonLd(ld);
    recipe = { name: base.name, serves: base.serves, ingredients: base.lines.map(parseIngredientLine), method: base.method };
    if (ai) {
      try {
        const tidy = cleanRecipe(await ai.json(TIDY_PROMPT, `Recipe: ${base.name}\nServes: ${base.serves}\n${base.lines.join('\n')}`, { maxTokens: 1500 }), base);
        if (tidy.ingredients.length >= Math.ceil(base.lines.length / 2)) recipe = { ...tidy, name: base.name || tidy.name, method: base.method };
      } catch {} // the plain parse above is fine
    }
  } else if (ai) {
    recipe = cleanRecipe(await ai.json(READ_PAGE_PROMPT, pageText(html), { maxTokens: 3000 }));
  } else {
    throw new Error("I couldn't find a recipe on that page");
  }
  if (!recipe.ingredients.length) throw new Error("I couldn't find a recipe on that page");
  return { ...recipe, name: recipe.name || 'New recipe', link: url };
}
