import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseItem, parseItems, mergeItems, findRow } from '../src/parse.js';
import { parseListReply } from '../src/vision/prompt.js';
import { KitchenBot, ingredientQuery, cookQuery, scaleQty, recipeId, isDessertWord, listEdit, newValue } from '../src/commands.js';

class FakeStore {
  constructor() {
    this.list = [];
    this.history = [];
    this.recipes = [{ id: 'R001', name: 'Spaghetti bolognese' }, { id: 'R003', name: 'Veggie chilli' }, { id: 'R004', name: 'Tofu stir fry' }, { id: 'R005', name: 'Thai curry' }];
    this.ingredients = [
      { recipeId: 'R001', ingredient: 'Onion', qty: '1', unit: '' },
      { recipeId: 'R001', ingredient: 'Beef mince', qty: '500', unit: 'g' },
      { recipeId: 'R003', ingredient: 'Onion', qty: '2', unit: '' },
      { recipeId: 'R003', ingredient: 'Kidney beans', qty: '2', unit: 'tin' },
      { recipeId: 'R004', ingredient: 'Firm tofu', qty: '1', unit: 'pack' },
      { recipeId: 'R004', ingredient: 'Spring onions', qty: '1', unit: 'bunch' },
      { recipeId: 'r005', ingredient: 'Smoked Tofu', qty: '200', unit: 'g' },
      { recipeId: 'R005', ingredient: 'Tomatoes', qty: '3', unit: '' },
    ];
  }
  async getList() { return this.list.map((r) => ({ ...r })); }
  async saveList(l) { this.list = l.map((r) => ({ ...r })); }
  async archive(l, when) { this.history.push(...l.map((r) => ({ ...r, when }))); }
  async getRecipes() { return this.recipes; }
  async getIngredients() { return this.ingredients; }
  week = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => ({ day, id: '', name: '' }));
  pantry = ['Salt', 'Black pepper', 'Olive oil'];
  staples = [{ item: 'Milk', qty: '2', unit: 'l', ticked: true }, { item: 'Bread', qty: '1', unit: '', ticked: true }, { item: 'Eggs', qty: '6', unit: '', ticked: false }];
  saved = [];
  async getWeek() { return this.week.map((w) => ({ ...w })); }
  async setWeek(ids) { ids.forEach((id, i) => { this.week[i].id = id; this.week[i].name = this.recipes.find((r) => r.id === id)?.name || ''; }); }
  async getPantry() { return this.pantry.slice(); }
  async savePantry(p) { this.pantry = p.slice(); }
  async getStaples() { return this.staples; }
  async getHistory() { return this.history.map((h) => ({ ...h, source: h.source || '' })); }
  async addRecipe(r) { this.saved.push(r); return 'R006'; }
  methods = {};
  async saveMethod(id, steps) { this.methods[id] = steps; }
}

const mk = (visionItems = [], { ai = null, rand = () => 0, recipe = null } = {}) => {
  const store = new FakeStore();
  const vision = {
    readList: async () => {
      const out = visionItems.map((x) => ({ ...x }));
      if (recipe) out.isRecipe = true;
      return out;
    },
    readRecipe: async () => recipe,
  };
  const bot = new KitchenBot({ store, vision, ai, rand, now: () => new Date('2026-12-07T19:00:00Z') });
  return { store, bot };
};

/** A fake text model that answers from a table of message -> intent. */
const fakeAI = (table) => ({ calls: 0, async json(system, user) { this.calls++; if (table[user] instanceof Error) throw table[user]; return table[user] || { action: 'none' }; } });

test('parseItem handles quantities and units', () => {
  assert.deepEqual(parseItem('2 milk'), { item: 'Milk', qty: '2', unit: '' });
  assert.deepEqual(parseItem('500g mince'), { item: 'Mince', qty: '500', unit: 'g' });
  assert.deepEqual(parseItem('2 tins of chopped tomatoes'), { item: 'Chopped tomatoes', qty: '2', unit: 'tin' });
  assert.deepEqual(parseItem('eggs x6'), { item: 'Eggs', qty: '6', unit: '' });
  assert.deepEqual(parseItem('a dozen eggs'), { item: 'Eggs', qty: '12', unit: '' });
  assert.deepEqual(parseItem('bin bags'), { item: 'Bin bags', qty: '', unit: '' });
  assert.deepEqual(parseItem('two loaves bread'), { item: 'Bread', qty: '2', unit: 'loaf' });
  assert.deepEqual(parseItem('3 x yoghurts'), { item: 'Yoghurts', qty: '3', unit: '' });
});

test('parseItems splits lists', () => {
  assert.deepEqual(parseItems('milk, eggs and bread').map((i) => i.item), ['Milk', 'Eggs', 'Bread']);
  assert.deepEqual(parseItems('- milk\n- 2 lemons').map((i) => i.item), ['Milk', 'Lemons']);
});

test('mergeItems sums same item and unit', () => {
  const l = mergeItems([{ item: 'Onion', qty: '1', unit: '', source: 'R001' }], [{ item: 'onions', qty: '2', unit: '', source: 'R003' }], {});
  assert.equal(l.length, 1);
  assert.equal(l[0].qty, '3');
  assert.equal(l[0].source, 'R001, R003');
});

test('findRow by number and name', () => {
  const l = [{ item: 'Milk' }, { item: 'Chopped tomatoes' }];
  assert.equal(findRow(l, '2'), 1);
  assert.equal(findRow(l, 'tomatoes'), 1);
  assert.equal(findRow(l, 'milk'), 0);
  assert.equal(findRow(l, 'cheese'), -1);
});

test('add, list, remove, done', async () => {
  const { store, bot } = mk();
  assert.match(await bot.handleText('add milk, 2 tins tomatoes', 'Rich'), /Added: Milk, Tomatoes \(2 tin\)/);
  assert.match(await bot.handleText('list', 'Rich'), /1\. Milk\n2\. Tomatoes \(2 tin\)/);
  assert.match(await bot.handleText('remove 1', 'Rich'), /Removed: Milk/);
  assert.equal(store.list.length, 1);
  assert.match(await bot.handleText('remove cheese', 'Rich'), /Couldn't find: cheese/);
  assert.match(await bot.handleText('done', 'Rich'), /1 item saved to History/);
  assert.equal(store.list.length, 0);
  assert.equal(store.history.length, 1);
});

test('ordinary chat is ignored', async () => {
  const { bot } = mk();
  assert.equal(await bot.handleText('what time are you home?', 'Wife'), null);
  assert.equal(await bot.handleText('yes', 'Wife'), null);
});

test('this week pulls recipe ingredients and merges', async () => {
  const { store, bot } = mk();
  const r = await bot.handleText('this week R001 R3', 'Rich');
  assert.match(r, /Spaghetti bolognese \(R001\), Veggie chilli \(R003\)/);
  const onion = store.list.find((x) => x.item === 'Onion');
  assert.equal(onion.qty, '3');
  assert.match(await bot.handleText('this week chilli', 'Rich'), /Veggie chilli/);
  assert.match(await bot.handleText('this week R009', 'Rich'), /couldn't find R009/i);
});

test('recipes lists IDs', async () => {
  const { bot } = mk();
  assert.match(await bot.handleText('recipes', 'Rich'), /R001 Spaghetti bolognese/);
});

test('photo flow: confirm with corrections', async () => {
  const { store, bot } = mk([{ item: 'Milk', qty: '', unit: '' }, { item: 'Bred', qty: '', unit: '' }, { item: 'Eggs', qty: '6', unit: '' }]);
  assert.match(await bot.handleImage(Buffer.from('x'), 'image/jpeg', '', 'Wife'), /Got it:\n1\. Milk\n2\. Bred\n3\. Eggs \(6\)/);
  assert.match(await bot.handleText('2 bread', 'Rich'), /2\. Bread/);
  assert.match(await bot.handleText('drop 1', 'Rich'), /1\. Bread/);
  assert.match(await bot.handleText('also cheese', 'Rich'), /3\. Cheese/);
  assert.equal(store.list.length, 0);
  assert.match(await bot.handleText('yes', 'Rich'), /Added: Bread, Eggs \(6\), Cheese/);
  assert.equal(store.list.length, 3);
  assert.equal(store.list[0].source, 'photo');
  assert.equal(store.list[0].by, 'Wife');
});

test('photo flow: no cancels; commands still work while pending', async () => {
  const { store, bot } = mk([{ item: 'Milk' }]);
  await bot.handleImage(Buffer.from('x'), 'image/jpeg', '', 'Wife');
  assert.match(await bot.handleText('add butter', 'Rich'), /Added: Butter/);
  assert.match(await bot.handleText('no', 'Rich'), /ignored/);
  assert.deepEqual(store.list.map((x) => x.item), ['Butter']);
});

test('photo that is not a list stays quiet; vision errors are reported', async () => {
  const { bot } = mk([]);
  assert.equal(await bot.handleImage(Buffer.from('x'), 'image/jpeg', '', 'Wife'), null);
  const bad = new KitchenBot({ store: new FakeStore(), vision: { readList: async () => { throw new Error('quota used up'); } } });
  assert.match(await bad.handleImage(Buffer.from('x'), 'image/jpeg', '', 'Wife'), /quota used up/);
});

test('shop and empty-list messages', async () => {
  const { bot } = mk();
  assert.match(await bot.handleText('shop', 'Rich'), /empty/);
  await bot.handleText('add milk', 'Rich');
  assert.match(await bot.handleText('Shop', 'Rich'), /List is ready: 1 item/);
});

test('parseListReply tolerates fences and chatter', () => {
  assert.deepEqual(parseListReply('Sure!\n```json\n[{"item":"Milk","qty":2}]\n```'), [{ item: 'Milk', qty: '2', unit: '' }]);
  assert.deepEqual(parseListReply('[]'), []);
  assert.deepEqual(parseListReply(['Eggs']), [{ item: 'Eggs', qty: '', unit: '' }]);
  assert.throws(() => parseListReply('no idea'));
});

test('ingredientQuery spots searches and leaves other chat alone', () => {
  const cases = {
    'Show recipes with tofu': 'tofu',
    'recipes with tofu': 'tofu',
    'recipes tofu': 'tofu',
    'any recipes using chickpeas?': 'chickpeas',
    'tofu recipes': 'tofu',
    'Can you show me the recipes that have spring onions please': 'spring onions',
    'what can we make with tofu?': 'tofu',
    'meals with tofu and tomatoes': 'tofu and tomatoes',
    'find recipes for tofu': 'tofu',
  };
  for (const [text, want] of Object.entries(cases)) assert.equal(ingredientQuery(text), want, text);
  for (const text of ['recipes', 'recipes R001 R3', 'I\'ll do the dishes', 'meals for the week', 'show me recipes', 'show me all the recipes', 'any good recipes', 'find my keys', 'this week R001'])
    assert.equal(ingredientQuery(text), null, text);
});

test('recipes with an ingredient lists matching recipes', async () => {
  const { store, bot } = mk();
  const r = await bot.handleText('Show recipes with tofu', 'Alexandra');
  assert.match(r, /Recipes with tofu \(2\)/);
  assert.match(r, /R004 Tofu stir fry/);
  assert.match(r, /R005 Thai curry/);
  assert.doesNotMatch(r, /R001/);
  assert.equal(store.list.length, 0, 'a search never changes the list');
  assert.match(await bot.handleText('recipes onion', 'Rich'), /\(3\)/); // Onion (x2 recipes) + Spring onions
  assert.match(await bot.handleText('recipes with tomato', 'Rich'), /R005 Thai curry/);
  const both = await bot.handleText('recipes with tofu and tomatoes', 'Rich');
  assert.match(both, /\(1\):\nR005/);
  assert.match(await bot.handleText('recipes with halloumi', 'Rich'), /No recipes with halloumi/);
  assert.match(await bot.handleText('show me recipes', 'Rich'), /^Recipes:/);
  assert.match(await bot.handleText('recipes R4', 'Rich'), /Added ingredients for Tofu stir fry/);
});

test('add strips "to the list"', async () => {
  const { store, bot } = mk();
  await bot.handleText('Add porridge to the list', 'Alexandra');
  assert.equal(store.list[0].item, 'Porridge');
});

// ---- New features ------------------------------------------------------------

import { normalise, dayName, systemPrompt } from '../src/understand.js';
import { inPantry, pickDinners, recentRecipeIds } from '../src/plan.js';
import { findJsonLdRecipe, fromJsonLd, parseIngredientLine, findUrl, cleanRecipe } from '../src/recipe.js';
import { parseNudge, nudgeDue } from '../src/nudge.js';
import { parseJsonReply } from '../src/ai.js';
import { parseListOrRecipe } from '../src/vision/prompt.js';

test('plain English goes to the text model only when no command matches', async () => {
  const ai = fakeAI({
    "we're out of eggs": { action: 'add', items: [{ item: 'eggs', qty: '', unit: '' }] },
    'what time are you home?': { action: 'none' },
    'Basil can you sing': { action: 'none' },
    'we got the cheese': { action: 'remove', items: ['cheese'] },
  });
  const { store, bot } = mk([], { ai });
  assert.match(await bot.handleText("we're out of eggs", 'Alexandra'), /Added: Eggs/);
  assert.equal(store.list[0].by, 'Alexandra');
  assert.equal(await bot.handleText('what time are you home?', 'Rich'), null);
  assert.match(await bot.handleText('Basil can you sing', 'Rich'), /didn't quite catch that/);
  await bot.handleText('list', 'Rich');
  assert.equal(ai.calls, 3, 'fixed commands never call the model');
});

test('model failure: quiet unless Basil was named', async () => {
  const ai = fakeAI({ 'hmm': new Error('quota'), 'basil hmm': new Error('quota') });
  const { bot } = mk([], { ai });
  assert.equal(await bot.handleText('hmm', 'Rich'), null);
  assert.match(await bot.handleText('Basil, hmm', 'Rich'), /wits have wandered off/);
});

test('plain-English "done" asks before clearing', async () => {
  const ai = fakeAI({ "we've done the shop": { action: 'done' }, 'go on then': { action: 'yes' } });
  const { store, bot } = mk([], { ai });
  await bot.handleText('add milk', 'Rich');
  assert.match(await bot.handleText("we've done the shop", 'Rich'), /Shall I clear the list \(1 item\)/);
  assert.equal(store.list.length, 1);
  assert.match(await bot.handleText('go on then', 'Rich'), /saved to History/);
  assert.equal(store.list.length, 0);
});

test('normalise keeps the model to known actions', () => {
  assert.deepEqual(normalise({ action: 'rm -rf' }), { action: 'none' });
  assert.deepEqual(normalise({ action: 'add', items: [] }), { action: 'none' });
  assert.deepEqual(normalise({ action: 'add', items: ['oat milk'] }), { action: 'add', items: [{ item: 'Oat milk', qty: '', unit: '' }] });
  assert.deepEqual(normalise({ action: 'plan', nights: 40 }), { action: 'plan', nights: undefined });
  assert.deepEqual(normalise({ action: 'search' }), { action: 'recipes' });
  assert.deepEqual(parseJsonReply('```json\n{"action":"list"}\n```'), { action: 'list' });
});

test('dayName', () => {
  const sun = new Date('2026-12-06T12:00:00Z'); // a Sunday
  assert.equal(dayName('today', sun), 'Sun');
  assert.equal(dayName('tomorrow', sun), 'Mon');
  assert.equal(dayName('Thursday', sun), 'Thu');
  assert.equal(dayName('blah', sun), null);
});

test('plan this week: suggest, swap, accept', async () => {
  const { store, bot } = mk();
  const r = await bot.handleText('plan this week', 'Alexandra');
  assert.match(r, /Dinner ideas for the week:\n1\. Mon: /);
  assert.equal((r.match(/^\d\. /gm) || []).length, 4, 'only 4 recipes in the sheet');
  assert.match(r, /Only 4 recipes/);
  assert.match(await bot.handleText('drop 4', 'Rich'), /Now:\n1\. Mon/);
  assert.match(await bot.handleText('swap 1', 'Rich'), /1\. Mon: /);
  const done = await bot.handleText('yes', 'Rich');
  assert.match(done, /This week: Mon /);
  assert.equal(store.week.filter((w) => w.id).length, 3);
  assert.ok(store.list.length > 0);
  assert.match(await bot.handleText("what's for dinner Tuesday?", 'Rich'), /Dinner on Tuesday: .+ \(R00\d\)/);
  assert.match(await bot.handleText("what's for dinner sunday?", 'Rich'), /Nothing is planned for Sunday/);
  assert.match(await bot.handleText('week', 'Rich'), /This week:\nMon: .+\n.*\n.*\nThu: -/);
});

test('plan regexes do not catch ordinary chat', async () => {
  const { bot } = mk();
  for (const t of ['pick', 'suggest', 'plan to be home at 6', 'planning is hard']) assert.equal(await bot.handleText(t, 'Rich'), null, t);
  assert.match(await bot.handleText('suggest some dinners', 'Rich'), /Dinner ideas/);
  await bot.handleText('no', 'Rich');
  assert.match(await bot.handleText('plan 3 dinners', 'Rich'), /3\. Wed/);
});

test('pickDinners avoids recent recipes and repeats', () => {
  const recipes = ['R001', 'R002', 'R003', 'R004'].map((id) => ({ id, name: id }));
  const recent = recentRecipeIds({
    week: [{ id: 'R001' }], list: [{ source: 'R002, text' }],
    history: [{ when: '01/12/2026, 10:00', source: 'R003' }, { when: '01/01/2026, 10:00', source: 'R004' }],
    now: new Date('2026-12-07T12:00:00Z'),
  });
  assert.deepEqual([...recent].sort(), ['R001', 'R002', 'R003']);
  assert.equal(pickDinners(recipes, recent, 1)[0].id, 'R004');
  assert.equal(new Set(pickDinners(recipes, recent, 4).map((r) => r.id)).size, 4);
});

test('pantry items are left out of recipes', async () => {
  const { store, bot } = mk();
  store.ingredients.push({ recipeId: 'R001', ingredient: 'Extra virgin olive oil', qty: '2', unit: 'tbsp' }, { recipeId: 'R001', ingredient: 'Salt and pepper', qty: '', unit: '' });
  const r = await bot.handleText('this week R001', 'Rich');
  assert.match(r, /Left out \(always in\): Extra virgin olive oil, Salt and pepper/);
  assert.ok(!store.list.some((x) => /oil|salt/i.test(x.item)));
  assert.match(await bot.handleText('pantry', 'Rich'), /Salt, Black pepper, Olive oil/);
  assert.match(await bot.handleText('pantry add rice, olive oil', 'Rich'), /always have Rice\./);
  assert.match(await bot.handleText('pantry remove olive oil', 'Rich'), /Removed Olive oil/);
  assert.deepEqual(store.pantry, ['Salt', 'Black pepper', 'Rice']);
});

test('inPantry', () => {
  const p = ['Salt', 'Black pepper', 'Olive oil', 'Water'];
  assert.ok(inPantry('Sea salt', p));
  assert.ok(inPantry('Boiling water', p));
  assert.ok(inPantry('Salt & pepper', p));
  assert.ok(!inPantry('Red pepper', p));
  assert.ok(!inPantry('Pepper', p));
  assert.ok(!inPantry('Salted butter', p));
});

test('usuals adds ticked staples not already on the list', async () => {
  const { store, bot } = mk();
  await bot.handleText('add bread', 'Rich');
  assert.match(await bot.handleText('add the usuals', 'Rich'), /Added: Milk \(2l\)\./);
  assert.equal(store.list.length, 2);
  assert.match(await bot.handleText('usuals', 'Rich'), /already on the list/);
});

test('recipe from a cookbook photo: edit, rename, save', async () => {
  const recipe = { name: 'Chickpea curry', serves: '4', ingredients: [{ item: 'Chickpeas', qty: '2', unit: 'tin' }, { item: 'onion', qty: '1' }, 'Coconut milk'] };
  const { store, bot } = mk([], { recipe });
  const r = await bot.handleImage(Buffer.from('x'), 'image/jpeg', '', 'Alexandra');
  assert.match(r, /Found \*Chickpea curry\* \(serves 4\):\n1\. Chickpeas \(2 tin\)\n2\. Onion \(1\)\n3\. Coconut milk/);
  assert.match(await bot.handleText('call it Easy chickpea curry', 'Rich'), /\*Easy chickpea curry\*/);
  assert.match(await bot.handleText('drop 3', 'Rich'), /1\. Chickpeas/);
  assert.match(await bot.handleText('yes', 'Rich'), /Saved as R006 Easy chickpea curry \(2 ingredients\)/);
  assert.equal(store.saved[0].ingredients.length, 2);
  assert.equal(store.list.length, 0, 'saving a recipe does not touch the list');
});

test('a list photo still works with the RECIPE prompt change', () => {
  assert.equal(parseListOrRecipe('RECIPE').isRecipe, true);
  assert.equal(parseListOrRecipe(' "Recipe." ').isRecipe, true);
  assert.deepEqual(parseListOrRecipe('[{"item":"Milk"}]'), [{ item: 'Milk', qty: '', unit: '' }]);
});

test('recipe pages: JSON-LD and ingredient lines', () => {
  const html = `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":["Recipe"],"name":"Veggie chilli &amp; rice","recipeYield":"Serves 4","recipeIngredient":["1 tbsp olive oil","2 red onions, finely chopped","2 x 400g tins kidney beans","½ tsp chilli powder","1½ kg potatoes","salt and pepper"]}]}</script></head></html>`;
  const r = fromJsonLd(findJsonLdRecipe(html));
  assert.equal(r.name, 'Veggie chilli & rice');
  assert.equal(r.serves, '4');
  assert.equal(r.lines.length, 6);
  assert.deepEqual(parseIngredientLine('1 tbsp olive oil'), { item: 'Olive oil', qty: '1', unit: 'tbsp' });
  assert.deepEqual(parseIngredientLine('2 red onions, finely chopped'), { item: 'Red onions', qty: '2', unit: '' });
  assert.deepEqual(parseIngredientLine('½ tsp chilli powder'), { item: 'Chilli powder', qty: '0.5', unit: 'tsp' });
  assert.deepEqual(parseIngredientLine('1½ kg potatoes'), { item: 'Potatoes', qty: '1.5', unit: 'kg' });
  assert.equal(findJsonLdRecipe('<p>no recipe</p>'), null);
  assert.equal(findUrl('try this https://www.bbcgoodfood.com/recipes/chilli.'), 'https://www.bbcgoodfood.com/recipes/chilli');
  assert.equal(cleanRecipe({ ingredients: ['2 tins tomatoes'] }).ingredients[0].unit, 'tin');
});

test('a link that is not a recipe stays quiet unless it asked', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<html><title>News</title><p>hello</p></html>', { headers: { 'content-type': 'text/html' } });
  try {
    const { bot } = mk();
    assert.equal(await bot.handleText('lol look https://example.com/news', 'Rich'), null);
    assert.match(await bot.handleText('https://example.com/news', 'Rich'), /couldn't get a recipe/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a recipe link offers the recipe', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<script type="application/ld+json">{"@type":"Recipe","name":"Pancakes","recipeYield":["8"],"recipeIngredient":["100g plain flour","2 eggs","300ml milk"]}</script>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  try {
    const { bot, store } = mk();
    const r = await bot.handleText('ooh https://www.bbcgoodfood.com/recipes/pancakes', 'Alexandra');
    assert.match(r, /Found \*Pancakes\* \(serves 8\):\n1\. Plain flour \(100g\)\n2\. Eggs \(2\)\n3\. Milk \(300ml\)/);
    await bot.handleText('yes', 'Rich');
    assert.equal(store.saved[0].link, 'https://www.bbcgoodfood.com/recipes/pancakes');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Sunday nudge timing and text', async () => {
  const cfg = parseNudge(undefined);
  assert.deepEqual(cfg, { day: 0, minutes: 600 });
  assert.equal(parseNudge('off'), null);
  assert.deepEqual(parseNudge('Sat 18:30'), { day: 6, minutes: 1110 });
  assert.equal(nudgeDue(cfg, new Date('2026-12-13T09:59:00Z'), ''), null);
  assert.equal(nudgeDue(cfg, new Date('2026-12-13T10:00:00Z'), ''), '2026-12-13');
  assert.equal(nudgeDue(cfg, new Date('2026-12-13T11:30:00Z'), '2026-12-13'), null, 'only once');
  assert.equal(nudgeDue(cfg, new Date('2026-12-13T13:00:00Z'), ''), null, 'not hours late');
  assert.equal(nudgeDue(cfg, new Date('2026-12-14T10:00:00Z'), ''), null, 'Monday');
  assert.equal(nudgeDue(cfg, new Date('2026-06-14T09:05:00Z'), ''), '2026-06-14', 'BST: 10:05 London');
  const { bot } = mk();
  assert.match(await bot.nudge(), /list is empty/);
  await bot.handleText('add milk, eggs', 'Rich');
  assert.match(await bot.nudge(), /the list has 2 items\. Ready to shop\?/);
});

const FISH_PIE = { name: 'Easy fish pie', serves: '4', ingredients: [
  { item: 'Maris Piper potatoes', qty: '1', unit: 'kg' }, { item: 'Milk', qty: '400', unit: 'ml' }, { item: 'Butter', qty: '25', unit: 'g' },
  { item: 'Plain flour', qty: '25', unit: 'g' }, { item: 'Spring onions', qty: '4', unit: '' }, { item: 'Fish pie mix', qty: '', unit: 'pack' },
  { item: 'Chives', qty: '0.5', unit: 'pack' }, { item: 'Cheddar', qty: '', unit: 'handful' },
] };

test('a message right after a recipe edits the recipe, not the shopping list', async () => {
  const msg = 'Oat milk\nNo flour as well have some\nNo doing onion\nNo chives\nNo cheese as we have it';
  const ai = fakeAI({
    [msg]: { action: 'edit', changes: [{ op: 'change', n: 2, item: 'oat milk' }, { op: 'have', n: 4 }, { op: 'drop', n: 5 }, { op: 'drop', n: 7 }, { op: 'have', n: 8 }] },
  });
  let system = '';
  const realJson = ai.json;
  ai.json = async function (s, u) { system = s; return realJson.call(this, s, u); };
  const { store, bot } = mk([], { ai, recipe: FISH_PIE });
  await bot.handleImage(Buffer.from('x'), 'image/jpeg', 'recipe', 'Rich');
  const r = await bot.handleText(msg, 'Rich');
  assert.match(system, /4\. Plain flour \(25g\)/, 'the model sees the waiting recipe');
  assert.match(system, /Rich: \[photo\] recipe/, 'and the recent chat');
  assert.match(r, /changed Milk → Oat milk/);
  assert.match(r, /taken out Spring onions and Chives/);
  assert.match(r, /kept Plain flour and Cheddar in the recipe but you've got them/);
  assert.match(r, /2\. Oat milk \(400ml\)/);
  assert.match(r, /4\. Plain flour \(25g\) ✓ got it/);
  assert.equal(store.list.length, 0, 'nothing went on the shopping list');

  const saved = await bot.handleText('yes', 'Rich');
  assert.match(saved, /Saved as R006 Easy fish pie \(6 ingredients\)/);
  assert.match(saved, /leave out Plain flour and Cheddar/);
  assert.deepEqual(store.saved[0].ingredients.map((i) => i.item), ['Maris Piper potatoes', 'Oat milk', 'Butter', 'Plain flour', 'Fish pie mix', 'Cheddar']);

  store.recipes.push({ id: 'R006', name: 'Easy fish pie' });
  store.ingredients.push(...store.saved[0].ingredients.map((i) => ({ recipeId: 'R006', ingredient: i.item, qty: i.qty, unit: i.unit })));
  const cooked = await bot.handleText('yes please', 'Alexandra');
  assert.match(cooked, /Added 4 ingredients for Easy fish pie/);
  assert.match(cooked, /Left out \(you've got\): Plain flour, Cheddar/);
  assert.deepEqual(store.list.map((i) => i.item), ['Maris Piper potatoes', 'Oat milk', 'Butter', 'Fish pie mix']);
});

test('several simple fixes on separate lines work without the model', async () => {
  const { store, bot } = mk([], { recipe: FISH_PIE });
  await bot.handleImage(Buffer.from('x'), 'image/jpeg', 'recipe', 'Rich');
  const r = await bot.handleText('no chives\ndrop 5\nalso lemon', 'Rich');
  assert.match(r, /taken out Spring onions and Chives/);
  assert.match(r, /7\. Lemon/);
  assert.match(await bot.handleText('no thanks', 'Rich'), /won't save/);
  assert.equal(store.saved.length, 0);
});

test('edit and save in one go; saying no to the list keeps it saved', async () => {
  const ai = fakeAI({ 'oat milk instead and save it': { action: 'edit', changes: [{ op: 'change', n: 2, item: 'Oat milk' }], then: 'yes' } });
  const { store, bot } = mk([], { ai, recipe: FISH_PIE });
  await bot.handleImage(Buffer.from('x'), 'image/jpeg', 'recipe', 'Rich');
  assert.match(await bot.handleText('oat milk instead and save it', 'Rich'), /Saved as R006/);
  assert.equal(store.saved[0].ingredients[1].item, 'Oat milk');
  assert.match(await bot.handleText('no', 'Rich'), /saved for another time\. Say "this week R006"/);
  assert.equal(store.list.length, 0);
});

test('plain-English plan edits', async () => {
  const ai = fakeAI({ "let's have the chilli on Tuesday instead and drop Wednesday": { action: 'edit', changes: [{ op: 'swap', n: 2, recipe: 'chilli' }, { op: 'drop', n: 3 }] } });
  const { bot } = mk([], { ai });
  await bot.handleText('plan 4', 'Rich');
  const r = await bot.handleText("let's have the chilli on Tuesday instead and drop Wednesday", 'Rich');
  assert.match(r, /2\. Tue: Veggie chilli/);
  assert.doesNotMatch(r, /4\. Thu/);
});

test('Basil answers chat only when talked to', async () => {
  const ai = fakeAI({ 'how long do jacket potatoes take?': { action: 'chat', reply: 'About an hour at 200C.' } });
  const { bot } = mk([], { ai });
  assert.equal(await bot.handleText('how long do jacket potatoes take?', 'Rich'), null);
  assert.equal(await bot.handleText('how long do jacket potatoes take?', 'Rich', { toBasil: true }), 'About an hour at 200C.');
});

test('normalise checks edit changes', () => {
  assert.deepEqual(normalise({ action: 'edit', changes: [{ op: 'drop', n: '3' }, { op: 'explode' }, { op: 'drop' }] }), { action: 'edit', changes: [{ op: 'drop', n: 3 }] });
  assert.deepEqual(normalise({ action: 'edit', changes: [] }), { action: 'none' });
  assert.deepEqual(normalise({ action: 'chat' }), { action: 'none' });
});

const PANCAKES = { id: 'R006', name: 'Fluffy pancakes', serves: '4', link: '', method: ['Whisk the flour, eggs and milk.', 'Fry ladlefuls for 1 min each side.'] };
const pancakeStore = (store) => {
  store.recipes.push(PANCAKES);
  store.ingredients.push(
    { recipeId: 'R006', ingredient: 'Plain flour', qty: '100', unit: 'g' },
    { recipeId: 'R006', ingredient: 'Eggs', qty: '2', unit: '' },
    { recipeId: 'R006', ingredient: 'Milk', qty: '300', unit: 'ml' },
  );
};

test('cookQuery spots "show me a recipe to cook" and leaves chat alone', () => {
  assert.deepEqual(cookQuery('cook pancakes'), { name: 'pancakes', serves: undefined, sure: true });
  assert.deepEqual(cookQuery('How do we make the pancakes?'), { name: 'pancakes', serves: undefined, sure: true });
  assert.deepEqual(cookQuery('recipe for fish pie for 2 please'), { name: 'fish pie', serves: 2, sure: true });
  assert.deepEqual(cookQuery('pancake recipe'), { name: 'pancake', serves: undefined, sure: false });
  assert.deepEqual(cookQuery("let's cook R6 for six"), { name: 'R6', serves: 6, sure: true });
  assert.equal(cookQuery('make sure you lock the door').sure, false);
  assert.equal(cookQuery('see you later'), null);
  assert.equal(scaleQty('100', 0.5), '50');
  assert.equal(scaleQty('2', 0.5), '1');
  assert.equal(scaleQty('3', 0.5), '1.5');
  assert.equal(scaleQty('', 2), '');
});

test('cook shows amounts and method without touching the list', async () => {
  const { store, bot } = mk();
  pancakeStore(store);
  const r = await bot.handleText('cook pancakes', 'Alexandra');
  assert.match(r, /🍳 \*Fluffy pancakes\* \(R006, serves 4\)/);
  assert.match(r, /• Plain flour \(100g\)\n• Eggs \(2\)\n• Milk \(300ml\)/);
  assert.match(r, /1\. Whisk the flour, eggs and milk\.\n2\. Fry ladlefuls/);
  assert.equal(store.list.length, 0);
  assert.match(await bot.handleText('how do we make pancakes for 2?', 'Alexandra'), /scaled for 2 \(the recipe serves 4\)[\s\S]*Plain flour \(50g\)[\s\S]*Eggs \(1\)/);
  assert.match(await bot.handleText('cook lasagne', 'Rich'), /couldn't find a recipe called "lasagne"/);
  assert.equal(await bot.handleText('make sure you lock up', 'Rich'), null, 'no recipe, no model: stays quiet');
  assert.match(await bot.handleText('this week R006', 'Rich'), /Added ingredients for Fluffy pancakes/);
});

test('cook asks which when several match; plain English show_recipe', async () => {
  const ai = fakeAI({ 'what ratio of flour to milk for pancakes again?': { action: 'show_recipe', recipe: 'pancakes' } });
  const { store, bot } = mk([], { ai });
  pancakeStore(store);
  store.recipes.push({ id: 'R007', name: 'Banana pancakes' });
  assert.match(await bot.handleText('cook pancakes', 'Rich'), /Which one\?\nR006 Fluffy pancakes\nR007 Banana pancakes/);
  ai.json = async () => ({ action: 'show_recipe', recipe: 'fluffy pancakes' });
  assert.match(await bot.handleText('what ratio of flour to milk for pancakes again?', 'Rich'), /Fluffy pancakes[\s\S]*Milk \(300ml\)/);
});

test('older recipes get their method from the link once, and keep it', async () => {
  const realFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = async () => { fetches++; return new Response('<script type="application/ld+json">{"@type":"Recipe","name":"Chilli","recipeIngredient":["1 onion"],"recipeInstructions":[{"@type":"HowToSection","itemListElement":[{"@type":"HowToStep","text":"<p>Fry the onion.</p>"},{"@type":"HowToStep","text":"Simmer for 20 mins."}]}]}</script>', { headers: { 'content-type': 'text/html' } }); };
  try {
    const { store, bot } = mk();
    store.recipes[1] = { ...store.recipes[1], link: 'https://www.bbcgoodfood.com/recipes/chilli', serves: '4' };
    const r = await bot.handleText('cook veggie chilli', 'Rich');
    assert.match(r, /1\. Fry the onion\.\n2\. Simmer for 20 mins\./);
    assert.deepEqual(store.methods.R003, ['Fry the onion.', 'Simmer for 20 mins.']);
    assert.equal(fetches, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a recipe link keeps the method when saved', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<script type="application/ld+json">{"@type":"Recipe","name":"Pancakes","recipeYield":"8","recipeIngredient":["100g plain flour","2 eggs"],"recipeInstructions":"1. Whisk it all. 2. Fry."}</script>', { headers: { 'content-type': 'text/html' } });
  try {
    const { store, bot } = mk();
    assert.match(await bot.handleText('https://www.bbcgoodfood.com/recipes/pancakes', 'Rich'), /Method: 2 steps/);
    await bot.handleText('yes', 'Rich');
    assert.deepEqual(store.saved[0].method, ['Whisk it all.', 'Fry.']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Basil chats for a bit, then is told to steer back to food', async () => {
  const systems = [];
  const ai = { async json(system, user) { systems.push(system); return { action: 'chat', reply: `Reply to ${user}`, small_talk: user !== 'how long for rice?' }; } };
  let t = new Date('2026-12-07T19:00:00Z').getTime();
  const store = new FakeStore();
  const bot = new KitchenBot({ store, vision: {}, ai, now: () => new Date(t) });
  assert.equal(await bot.handleText('Basil how are you?', 'Alexandra'), 'Reply to how are you?');
  assert.match(systems[0], /No need to mention food yet/);
  assert.match(systems[0], /addressed to YOU/);
  await bot.handleText('Basil any plans for the weekend?', 'Alexandra');
  assert.match(systems[1], /already made one small-talk reply/);
  await bot.handleText('Basil tell me a joke', 'Rich');
  assert.match(systems[2], /2 small-talk replies in a row.*steer back to food/s);
  // A food question resets it.
  await bot.handleText('how long for rice?', 'Rich', { toBasil: true });
  await bot.handleText('Basil how was your day?', 'Rich');
  assert.match(systems[4], /No need to mention food yet/);
  // So does an hour's quiet.
  await bot.handleText('Basil nice weather', 'Rich');
  t += 2 * 60 * 60 * 1000;
  await bot.handleText('Basil still here?', 'Rich');
  assert.match(systems[6], /No need to mention food yet/);
});

test('the prompt gives Basil his character but keeps working replies plain', () => {
  const s = systemPrompt({ today: 'Wednesday 9 December 2026' });
  assert.match(s, /dry, understated British wit/);
  assert.match(s, /never quote films/);
  assert.doesNotMatch(s, /addressed to YOU/);
  assert.deepEqual(normalise({ action: 'chat', reply: 'Hello', small_talk: true }), { action: 'chat', reply: 'Hello', smallTalk: true });
  assert.deepEqual(normalise({ action: 'chat', reply: 'Hello', small_talk: false }), { action: 'chat', reply: 'Hello' });
});

// ---- Desserts ----------------------------------------------------------------

const withDesserts = (opts = {}) => {
  const made = mk([], opts);
  const { store } = made;
  store.desserts = [{ id: 'D001', name: 'Blueberry muffins', serves: '12', link: '', method: ['Mix.', 'Bake 20 mins at 200C.'] }];
  store.ingredients.push({ recipeId: 'D001', ingredient: 'Blueberries', qty: '150', unit: 'g' }, { recipeId: 'D001', ingredient: 'Self-raising flour', qty: '300', unit: 'g' });
  store.getDesserts = async () => store.desserts;
  store.addRecipe = async (r) => { store.saved.push(r); return r.dessert ? 'D002' : 'R006'; };
  return made;
};

test('recipeId and isDessertWord', () => {
  assert.equal(recipeId('3'), 'R003');
  assert.equal(recipeId('r12'), 'R012');
  assert.equal(recipeId('d2'), 'D002');
  assert.equal(recipeId('muffins'), null);
  assert.ok(isDessertWord('recipe dessert'));
  assert.ok(isDessertWord('Pudding!'));
  assert.ok(isDessertWord('one for afters'));
  assert.ok(!isDessertWord('recipe'));
  assert.ok(!isDessertWord("it's not a dessert"));
});

test('a link sent as "recipe dessert" is saved to the desserts', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<script type="application/ld+json">{"@type":"Recipe","name":"Brownies","recipeYield":"16","recipeIngredient":["200g dark chocolate","3 eggs"]}</script>', { headers: { 'content-type': 'text/html' } });
  try {
    const { bot, store } = withDesserts();
    const r = await bot.handleText('recipe dessert https://example.com/brownies', 'Alexandra');
    assert.match(r, /Found a dessert: \*Brownies\*/);
    assert.match(r, /Save it to the desserts\?/);
    const saved = await bot.handleText('yes', 'Alexandra');
    assert.equal(store.saved[0].dessert, true);
    assert.match(saved, /Saved to the desserts as D002 Brownies/);
    // "pudding" works too, and a plain link is a main recipe.
    assert.match(await bot.handleText('pudding https://example.com/brownies', 'Rich'), /desserts\?/);
    await bot.handleText('no', 'Rich');
    assert.match(await bot.handleText('https://example.com/brownies', 'Rich'), /Save it to the recipes\?/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a photo captioned "pudding" is read as a dessert recipe', async () => {
  const { bot, store } = withDesserts({ recipe: { name: 'Sticky toffee pudding', serves: '6', ingredients: [{ item: 'Dates', qty: '200', unit: 'g' }] } });
  const r = await bot.handleImage(Buffer.from(''), 'image/jpeg', 'pudding', 'Alexandra');
  assert.match(r, /Found a dessert: \*Sticky toffee pudding\*/);
  await bot.handleText('yes', 'Alexandra');
  assert.equal(store.saved[0].dessert, true);
});

test('"it\'s a dessert" / "it\'s a main" moves a waiting recipe', async () => {
  const { bot, store } = withDesserts({ recipe: { name: 'Muffins', ingredients: [{ item: 'Flour', qty: '300', unit: 'g' }] } });
  assert.match(await bot.handleImage(Buffer.from(''), 'image/jpeg', 'recipe', 'Rich'), /Save it to the recipes\?/);
  const r = await bot.handleText("it's a dessert", 'Rich');
  assert.match(r, /moved it to the desserts/);
  assert.match(r, /Save it to the desserts\?/);
  assert.match(await bot.handleText("it's a main, not a dessert", 'Rich'), /Save it to the recipes\?/);
  await bot.handleText('dessert', 'Rich');
  await bot.handleText('yes', 'Rich');
  assert.equal(store.saved[0].dessert, true);
});

test('the weekly plan never picks a dessert', async () => {
  const { bot, store } = withDesserts();
  const r = await bot.handleText('plan 7', 'Rich');
  assert.doesNotMatch(r, /muffin|D00/i);
  await bot.handleText('yes', 'Rich');
  assert.ok(store.week.every((w) => !/^D/.test(w.id)));
  assert.ok(!store.list.some((i) => i.item === 'Blueberries'));
});

test('desserts can still be found, listed and cooked', async () => {
  const { bot, store } = withDesserts();
  const cook = await bot.handleText('how do I make muffins?', 'Alexandra');
  assert.match(cook, /🍰 \*Blueberry muffins\* \(D001, serves 12\)/);
  assert.match(cook, /Blueberries \(150g\)/);
  assert.match(cook, /2\. Bake 20 mins/);
  assert.equal(store.list.length, 0);
  assert.match(await bot.handleText('recipes', 'Rich'), /🍰 Desserts:\nD001 Blueberry muffins/);
  assert.match(await bot.handleText('desserts', 'Rich'), /D001 Blueberry muffins/);
  assert.match(await bot.handleText('recipes with blueberries', 'Rich'), /D001 Blueberry muffins 🍰/);
  assert.match(await bot.handleText('cook d1', 'Rich'), /Blueberry muffins/);
  // Buying for a dessert is fine; it just isn't planned as a dinner.
  await bot.handleText('this week D001', 'Rich');
  assert.ok(store.list.some((i) => i.item === 'Blueberries'));
});

test('the model can mark a waiting recipe as a dessert', () => {
  assert.deepEqual(normalise({ action: 'edit', changes: [{ op: 'dessert', on: true }] }), { action: 'edit', changes: [{ op: 'dessert', on: true }] });
  assert.deepEqual(normalise({ action: 'edit', changes: [{ op: 'dessert', on: 'false' }] }).changes[0], { op: 'dessert', on: false });
  assert.deepEqual(normalise({ action: 'desserts' }), { action: 'desserts' });
});

test('listEdit reads plain changes to the list and leaves chat alone', () => {
  assert.deepEqual(listEdit('Change 14 to "little Freddie fruit oat pouch X2"'), { target: '14', item: 'Little Freddie fruit oat pouch', qty: '2', unit: undefined });
  assert.deepEqual(listEdit('replace the milk with oat milk'), { target: 'the milk', item: 'Oat milk', qty: undefined, unit: undefined });
  assert.deepEqual(listEdit('swap pasta for 2 bags of rice'), { target: 'pasta', item: 'Rice', qty: '2', unit: 'bag' });
  assert.deepEqual(listEdit('make 3 x2'), { target: '3', qty: '2' });
  assert.deepEqual(listEdit('make the bananas 6'), { target: 'the bananas', qty: '6' });
  assert.deepEqual(listEdit('change 2 to 3 packs'), { target: '2', qty: '3', unit: 'pack' });
  assert.deepEqual(listEdit('14 should be oat pouches'), { target: '14', item: 'Oat pouches', qty: undefined, unit: undefined });
  assert.deepEqual(listEdit('rename #5 to Greek yoghurt'), { target: '5', item: 'Greek yoghurt', qty: undefined, unit: undefined });
  assert.equal(listEdit('make pasta with pesto'), null);
  assert.equal(listEdit('what time are you home?'), null);
  assert.equal(listEdit('make it nice'), null);
  assert.deepEqual(newValue('x2'), { qty: '2' });
  assert.deepEqual(newValue('a dozen'), { qty: '12' });
});

test('change an item on the list by number, by name, or just its amount', async () => {
  const { store, bot } = mk();
  store.list = [
    { item: 'Bread', qty: '', unit: '', source: 'text', by: 'Rich', at: '' },
    { item: 'Little Freddie fruit', qty: '', unit: '', source: 'text', by: 'Alexandra', at: '' },
    { item: 'Milk', qty: '2', unit: 'l', source: 'text', by: 'Rich', at: '' },
    { item: 'Tomatoes', qty: '2', unit: 'tin', source: 'text', by: 'Rich', at: '' },
  ];
  assert.match(await bot.handleText('Change 2 to "little Freddie fruit oat pouch X2"', 'Alexandra'),
    /Changed: 2\. Little Freddie fruit is now Little Freddie fruit oat pouch \(2\)/);
  assert.deepEqual([store.list[1].item, store.list[1].qty, store.list[1].by], ['Little Freddie fruit oat pouch', '2', 'Alexandra']);
  assert.match(await bot.handleText('replace the milk with oat milk', 'Rich'), /Milk \(2l\) is now Oat milk \(2l\)/);
  assert.match(await bot.handleText('make the tomatoes 4', 'Rich'), /Tomatoes \(4 tin\)/);
  assert.match(await bot.handleText('make 3 1l', 'Rich'), /Oat milk \(1l\)/);
  assert.match(await bot.handleText('make 1 x2', 'Rich'), /Bread \(2\)/);
  assert.match(await bot.handleText('change 9 to cheese', 'Rich'), /There's no 9 on the list \(it has 4\)/);
  assert.equal(store.list.length, 4);
  // A name that isn't on the list: just chat, stay quiet (no model here).
  assert.equal(await bot.handleText('change the plan to Friday', 'Rich'), null);
});

test('plain-English list changes from the text model', async () => {
  const ai = fakeAI({
    'actually make that 2 loaves': { action: 'change', changes: [{ target: 'bread', item: '', qty: '2', unit: 'loaf' }] },
    'swap the milk for oat milk pls': { action: 'change', changes: [{ target: 'milk', item: 'oat milk', qty: '', unit: '' }] },
    'oh and the cheese should be cheddar': { action: 'change', changes: [{ target: 'cheese', item: 'cheddar' }] },
  });
  const { store, bot } = mk([], { ai });
  await bot.handleText('add bread, 2l milk', 'Rich');
  assert.match(await bot.handleText('actually make that 2 loaves', 'Rich'), /Bread is now Bread \(2 loaf\)/);
  assert.match(await bot.handleText('swap the milk for oat milk pls', 'Alexandra'), /Milk \(2l\) is now Oat milk \(2l\)/);
  assert.equal(await bot.handleText('oh and the cheese should be cheddar', 'Rich'), null, 'not on the list and not addressed: quiet');
  assert.equal(store.list.length, 2);
  assert.deepEqual(normalise({ action: 'change', changes: [{ target: '#3', item: '', qty: '' }] }), { action: 'none' });
  assert.deepEqual(normalise({ action: 'change', changes: [{ n: 3, item: 'oat milk' }] }), { action: 'change', changes: [{ target: '3', item: 'Oat milk' }] });
});

test('"change 2 to ..." still edits a waiting photo, not the list', async () => {
  const { store, bot } = mk([{ item: 'Milk', qty: '', unit: '' }, { item: 'Bred', qty: '', unit: '' }]);
  await bot.handleImage(Buffer.from('x'), 'image/jpeg', '', 'Rich');
  assert.match(await bot.handleText('change 2 to bread', 'Rich'), /Bread/);
  assert.equal(store.list.length, 0);
});

test('"shop" fills the Tesco basket in the background and posts the result', async () => {
  const store = new FakeStore();
  store.list = [{ item: 'Milk', qty: '2', unit: 'l' }, { item: 'Tahini', qty: '', unit: '' }];
  const posted = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const tesco = { calls: 0, async fill(list) { this.calls++; await gate; return { added: [list[0].item], notFound: ['Tahini'], failed: [] }; } };
  const bot = new KitchenBot({ store, vision: {}, tesco, announce: async (t) => posted.push(t) });
  assert.match(await bot.handleText('shop', 'Alexandra'), /Filling the Tesco basket now/);
  assert.match(await bot.handleText('shop', 'Rich'), /already filling/);
  assert.equal(tesco.calls, 1);
  release();
  await bot.tescoRun;
  assert.equal(posted.length, 1);
  assert.match(posted[0], /added 1 of 2\. Not found: Tahini\. Rich, check the trolley/);
  assert.equal(bot.tescoRun, null);
});

test('"shop" says when Tesco has signed Basil out', async () => {
  const store = new FakeStore();
  store.list = [{ item: 'Milk', qty: '', unit: '' }];
  const posted = [];
  const err = Object.assign(new Error('Tesco wants a sign-in'), { name: 'SignedOut' });
  const bot = new KitchenBot({ store, vision: {}, tesco: { fill: async () => { throw err; } }, announce: async (t) => posted.push(t) });
  await bot.handleText('shop', 'Rich');
  await bot.tescoRun;
  assert.match(posted[0], /signed me out.*sign in at tesco\.com/);
});

test('Tesco pack counts from the list quantity', async () => {
  const { defaultCount } = await import('../src/tesco/fill.js');
  assert.equal(defaultCount({ qty: '2', unit: '' }), 2);
  assert.equal(defaultCount({ qty: '2', unit: 'tin' }), 2);
  assert.equal(defaultCount({ qty: '500', unit: 'g' }), 1);
  assert.equal(defaultCount({ qty: '', unit: '' }), 1);
  assert.equal(defaultCount({ qty: '12', unit: '' }), 1);
});

test('Tesco preferences: saved products, preferred hints and pack counts', async () => {
  const { lookup, searchQuery, packCount } = await import('../src/tesco/fill.js');
  assert.equal(lookup([{ item: 'Eggs', product: 'X' }], 'egg').product, 'X');
  assert.equal(lookup([{ item: 'Eggs' }], 'milk'), null);
  assert.equal(searchQuery('Milk', 'Semi-skimmed'), 'Semi-skimmed Milk');
  assert.equal(searchQuery('Beef mince', '5% fat beef mince'), '5% fat beef mince');
  assert.equal(searchQuery('Milk', ''), 'Milk');
  assert.equal(packCount({ qty: '2', unit: 'l' }, { packSize: '2.272', packUnit: 'l' }), 1);
  assert.equal(packCount({ qty: '1', unit: 'kg' }, { packSize: '500', packUnit: 'g' }), 2);
  assert.equal(packCount({ qty: '6', unit: '' }, { packSize: '6', packUnit: 'each' }), 1);
  assert.equal(packCount({ qty: '2', unit: 'tin' }, { packSize: '400', packUnit: 'g' }), 2);
});

test('"shop" passes saved products and preferences to Tesco and saves new picks', async () => {
  const store = new FakeStore();
  store.list = [{ item: 'Milk', qty: '2', unit: 'l' }];
  store.getTescoProducts = async () => [{ item: 'Bread', product: 'Hovis', link: '', packSize: '', packUnit: '' }];
  store.getPreferred = async () => [{ item: 'Milk', preferred: 'Semi-skimmed' }];
  store.addTescoProducts = async (rows) => { store.savedProducts = rows; };
  const posted = [];
  let got;
  const tesco = { async fill(list, prefs) { got = prefs; return { added: ['Milk'], notFound: [], failed: [], learned: [{ item: 'Milk', product: 'Tesco Semi Skimmed Milk', link: 'https://www.tesco.com/shop/en-GB/products/1' }] }; } };
  const bot = new KitchenBot({ store, vision: {}, tesco, announce: async (t) => posted.push(t) });
  await bot.handleText('shop', 'Rich');
  await bot.tescoRun;
  assert.equal(got.known[0].product, 'Hovis');
  assert.equal(got.preferred[0].preferred, 'Semi-skimmed');
  assert.equal(store.savedProducts[0].product, 'Tesco Semi Skimmed Milk');
  assert.match(posted[0], /saved 1 new pick in the Tesco Products tab/);
});
