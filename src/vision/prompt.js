// Shared prompt and response parsing for every vision provider.

export const LIST_PROMPT = `This photo should show a handwritten or printed shopping list (often a note on a fridge).
Read every item on it. Skip anything crossed out or ticked off.
Reply with ONLY a JSON array, no other text, like:
[{"item":"Milk","qty":"2","unit":"pint"},{"item":"Eggs","qty":"","unit":""}]
Use British spelling for items. Leave qty and unit as "" when the note doesn't give them.
If the photo shows a recipe or a cookbook page rather than a shopping list, reply with just the word RECIPE.
If the photo is not a shopping list, reply with [].`;

export const RECIPE_PROMPT = `This photo shows a recipe (often a cookbook page). Read its title, how many it serves, its ingredients and its method.
Reply with ONLY JSON, no other text, like:
{"name":"Veggie chilli","serves":"4","ingredients":[{"item":"Red onion","qty":"2","unit":""},{"item":"Chopped tomatoes","qty":"2","unit":"tin"}],"method":["Fry the onion for 5 mins.","Add the tomatoes and simmer for 20 mins."]}
method: the cooking steps in order, as written, or [] if the photo doesn't show them.
item: what you'd buy, British name, no preparation words. qty: a number as text or "". unit: g, kg, ml, l, tbsp, tsp, tin, pack, jar, bunch, clove, or "".
If there is no recipe in the photo, reply with {"name":"","ingredients":[]}.`;

/** The list prompt's answer when the photo is a recipe: an empty list marked isRecipe. */
export function parseListOrRecipe(reply) {
  if (typeof reply === 'string' && /^\W*RECIPE\W*$/i.test(reply.trim())) {
    const out = [];
    out.isRecipe = true;
    return out;
  }
  return parseListReply(reply);
}

/** Pull the JSON array out of a model reply, tolerating code fences and chatter. */
export function parseListReply(reply) {
  if (Array.isArray(reply)) return clean(reply);
  const text = String(reply ?? '');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end <= start) {
    throw new Error('the model did not return a list');
  }
  let arr;
  try {
    arr = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error('the model returned something I could not parse');
  }
  return clean(arr);
}

function clean(arr) {
  return arr
    .map((x) => (typeof x === 'string' ? { item: x } : x || {}))
    .map((x) => ({ item: String(x.item ?? x.name ?? '').trim(), qty: String(x.qty ?? x.quantity ?? '').trim(), unit: String(x.unit ?? '').trim() }))
    .filter((x) => x.item);
}

export const dataUrl = (buffer, mimeType = 'image/jpeg') => `data:${mimeType};base64,${buffer.toString('base64')}`;
