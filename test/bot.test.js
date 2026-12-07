import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseItem, parseItems, mergeItems, findRow } from '../src/parse.js';
import { parseListReply } from '../src/vision/prompt.js';
import { KitchenBot, ingredientQuery } from '../src/commands.js';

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
}

const mk = (visionItems = []) => {
  const store = new FakeStore();
  const bot = new KitchenBot({ store, vision: { readList: async () => visionItems.map((x) => ({ ...x })) } });
  return { store, bot };
};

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
