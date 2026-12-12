// Google Sheet store. Uses a service account that the sheet is shared with
// (Editor). Owns two tabs, created on first run if missing:
//   Next Shop: Item | Qty | Unit | From | Added by | Added at
//   History:   Shopped | Item | Qty | Unit | From | Added by
//   Pantry:    Item   (things always in the cupboard, skipped from recipes)
//   Desserts:  same columns as Recipes, IDs D001... (puddings, cakes, bakes).
//              Their ingredients go in Ingredients like any recipe's. Kept
//              apart so the weekly dinner plan never picks a dessert.
// Reads the Recipes, Ingredients, This Week and Staples tabs, and writes only
// their plain-value columns (never a formula column) when saving a recipe or a
// week's plan. Recipes column G holds the method, one step per line.

const METHOD_COL = 'G';

import { readFileSync } from 'node:fs';
import { sheets as sheetsApi, auth as gauth } from '@googleapis/sheets';

const NEXT = 'Next Shop';
const HIST = 'History';
const NEXT_HEADERS = ['Item', 'Qty', 'Unit', 'From', 'Added by', 'Added at'];
const HIST_HEADERS = ['Shopped', 'Item', 'Qty', 'Unit', 'From', 'Added by'];
const PANTRY = 'Pantry';
const DESSERTS = 'Desserts';
const DESSERT_HEADERS = ['Dessert ID', 'Dessert', 'Serves', 'Tags', 'Link or notes', 'Notes', 'Method (one step per line)'];
// Things nearly every kitchen has in; the household can change the tab.
const PANTRY_SEED = ['Salt', 'Black pepper', 'Olive oil', 'Vegetable oil', 'Water'];

const q = (tab) => `'${tab.replace(/'/g, "''")}'`;

export class SheetStore {
  constructor({ spreadsheetId, keyFile }) {
    this.id = spreadsheetId;
    const key = JSON.parse(readFileSync(keyFile, 'utf8')); // the service account JSON key
    const auth = new gauth.JWT({
      email: key.client_email,
      key: key.private_key,
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });
    this.api = sheetsApi({ version: 'v4', auth });
  }

  async init() {
    const { data } = await this.api.spreadsheets.get({ spreadsheetId: this.id, fields: 'properties.title,sheets.properties.title' });
    const titles = data.sheets.map((s) => s.properties.title);
    const requests = [];
    for (const t of [NEXT, HIST, PANTRY, DESSERTS]) if (!titles.includes(t)) requests.push({ addSheet: { properties: { title: t, gridProperties: { frozenRowCount: 1 } } } });
    const newPantry = !titles.includes(PANTRY);
    if (requests.length) {
      await this.api.spreadsheets.batchUpdate({ spreadsheetId: this.id, requestBody: { requests } });
    }
    const methodHead = titles.includes('Recipes') ? await this.get(`Recipes!${METHOD_COL}1`).catch(() => [['?']]) : [['?']];
    await this.api.spreadsheets.values.batchUpdate({
      spreadsheetId: this.id,
      requestBody: {
        valueInputOption: 'RAW',
        data: [
          { range: `${q(NEXT)}!A1:F1`, values: [NEXT_HEADERS] },
          { range: `${q(HIST)}!A1:F1`, values: [HIST_HEADERS] },
          { range: `${q(PANTRY)}!A1`, values: [['Item (always in, so never added from recipes)']] },
          { range: `${q(DESSERTS)}!A1:G1`, values: [DESSERT_HEADERS] },
          ...(newPantry ? [{ range: `${q(PANTRY)}!A2`, values: PANTRY_SEED.map((x) => [x]) }] : []),
          ...(!methodHead[0]?.[0] ? [{ range: `Recipes!${METHOD_COL}1`, values: [['Method (one step per line)']] }] : []),
        ],
      },
    });
    return data.properties.title;
  }

  async get(range) {
    const { data } = await this.api.spreadsheets.values.get({ spreadsheetId: this.id, range });
    return data.values || [];
  }

  async getList() {
    const rows = await this.get(`${q(NEXT)}!A2:F`);
    return rows
      .filter((r) => r[0] && String(r[0]).trim())
      .map(([item, qty = '', unit = '', source = '', by = '', at = '']) => ({ item, qty: String(qty), unit, source, by, at }));
  }

  async saveList(list) {
    await this.api.spreadsheets.values.clear({ spreadsheetId: this.id, range: `${q(NEXT)}!A2:F` });
    if (!list.length) return;
    await this.api.spreadsheets.values.update({
      spreadsheetId: this.id,
      range: `${q(NEXT)}!A2`,
      valueInputOption: 'RAW', // RAW so nothing typed in WhatsApp is run as a formula
      requestBody: { values: list.map((r) => [r.item, r.qty, r.unit, r.source, r.by, r.at]) },
    });
  }

  async archive(list, when) {
    await this.api.spreadsheets.values.append({
      spreadsheetId: this.id,
      range: `${q(HIST)}!A1`,
      valueInputOption: 'RAW',
      insertDataOption: 'INSERT_ROWS',
      requestBody: { values: list.map((r) => [when, r.item, r.qty, r.unit, r.source, r.by]) },
    });
  }

  /** Main recipes (the Recipes tab): the ones the weekly plan picks from. */
  async getRecipes() {
    return this.readRecipeTab('Recipes');
  }

  /** Desserts (the Desserts tab): found and cooked like recipes, never planned as dinners. */
  async getDesserts() {
    return (await this.readRecipeTab(q(DESSERTS)).catch(() => [])).map((r) => ({ ...r, dessert: true }));
  }

  async readRecipeTab(tab) {
    const rows = await this.get(`${tab}!A2:${METHOD_COL}`);
    return rows.filter((r) => r[0] && r[1]).map(([id, name, serves = '', , link = '', , method = '']) => ({
      id: String(id).trim(), name, serves: String(serves), link: String(link).trim(),
      method: String(method).split('\n').map((s) => s.trim()).filter(Boolean),
    }));
  }

  /** Save the method of a recipe already in the sheet (e.g. read later from its link). */
  async saveMethod(id, steps) {
    const tab = /^D/i.test(id) ? q(DESSERTS) : 'Recipes';
    const ids = await this.get(`${tab}!A2:A`);
    const i = ids.findIndex((r) => String(r[0] || '').trim().toUpperCase() === id.toUpperCase());
    if (i === -1) return;
    await this.api.spreadsheets.values.update({
      spreadsheetId: this.id,
      range: `${tab}!${METHOD_COL}${i + 2}`,
      valueInputOption: 'RAW',
      requestBody: { values: [[steps.join('\n')]] },
    });
  }

  async getIngredients() {
    const rows = await this.get('Ingredients!A2:E');
    return rows
      .filter((r) => r[0] && r[2])
      .map(([recipeId, , ingredient, qty = '', unit = '']) => ({ recipeId: String(recipeId).trim(), ingredient, qty: String(qty), unit: unit === 'each' ? '' : unit }));
  }

  /** Recipe IDs on recent History rows, e.g. for "don't suggest last week's dinners". */
  async getHistory() {
    const rows = await this.get(`${q(HIST)}!A2:F`);
    return rows.filter((r) => r[1]).map(([when = '', item, qty = '', unit = '', source = '', by = '']) => ({ when, item, qty: String(qty), unit, source, by }));
  }

  // ---- This Week: A day, B recipe ID (C, E, F are formulas) -----------------

  async getWeek() {
    const rows = await this.get(`'This Week'!A2:C8`);
    return rows.filter((r) => r[0]).map(([day, id = '', name = '']) => ({ day: String(day).trim(), id: String(id).trim(), name }));
  }

  /** ids: one recipe ID (or '') per row of the week, Mon..Sun. Only column B is written. */
  async setWeek(ids) {
    await this.api.spreadsheets.values.update({
      spreadsheetId: this.id,
      range: `'This Week'!B2:B${1 + ids.length}`,
      valueInputOption: 'RAW',
      requestBody: { values: ids.map((x) => [x || '']) },
    });
  }

  // ---- Pantry ---------------------------------------------------------------

  async getPantry() {
    const rows = await this.get(`${q(PANTRY)}!A2:A`);
    return rows.map((r) => String(r[0] || '').trim()).filter(Boolean);
  }

  async savePantry(items) {
    await this.api.spreadsheets.values.clear({ spreadsheetId: this.id, range: `${q(PANTRY)}!A2:A` });
    if (!items.length) return;
    await this.api.spreadsheets.values.update({
      spreadsheetId: this.id,
      range: `${q(PANTRY)}!A2`,
      valueInputOption: 'RAW',
      requestBody: { values: items.map((x) => [x]) },
    });
  }

  // ---- Staples (usual buys): A item, B qty, C unit, F "add this week?" tick --

  async getStaples() {
    const rows = await this.get('Staples!A2:F');
    return rows
      .filter((r) => r[0] && String(r[0]).trim())
      .map(([item, qty = '', unit = '', , , ticked]) => ({ item: String(item).trim(), qty: String(qty), unit: unit === 'each' ? '' : unit, ticked: ticked === true || String(ticked).toUpperCase() === 'TRUE' }));
  }

  // ---- What to buy at Tesco ---------------------------------------------------
  // Tesco Products: A item, B Tesco product name, C link, D pack size, E pack unit.
  // Basil uses a saved product first, and saves new picks here so it learns.
  // Staples E and Ingredients G hold a "preferred product" hint (e.g. "Semi-skimmed").

  async getTescoProducts() {
    const rows = await this.get(`'Tesco Products'!A2:E`).catch(() => []);
    return rows
      .filter((r) => r[0] && String(r[0]).trim() && (r[1] || r[2]))
      .map(([item, product = '', link = '', packSize = '', packUnit = '']) => ({ item: String(item).trim(), product: String(product).trim(), link: String(link).trim(), packSize: String(packSize), packUnit: String(packUnit).trim() }));
  }

  async addTescoProducts(rows) {
    if (!rows.length) return;
    await this.api.spreadsheets.values.append({
      spreadsheetId: this.id,
      range: `'Tesco Products'!A1`,
      valueInputOption: 'RAW',
      insertDataOption: 'INSERT_ROWS',
      requestBody: { values: rows.map((r) => [r.item, r.product, r.link, r.packSize || '', r.packUnit || '']) },
    });
  }

  /** [{item, preferred}] from Staples column E and Ingredients column G. */
  async getPreferred() {
    const [st, ing] = await Promise.all([this.get('Staples!A2:E').catch(() => []), this.get('Ingredients!C2:G').catch(() => [])]);
    const out = [];
    for (const r of st) if (r[0] && r[4]) out.push({ item: String(r[0]).trim(), preferred: String(r[4]).trim() });
    for (const r of ing) if (r[0] && r[4]) out.push({ item: String(r[0]).trim(), preferred: String(r[4]).trim() });
    return out;
  }

  // ---- Saving a new recipe ----------------------------------------------------

  /**
   * Adds a recipe to Recipes (A ID, B name, C serves, E link) and its
   * ingredients to Ingredients (A ID, C ingredient, D qty, E unit). Column B of
   * Ingredients and the other grey columns are ARRAYFORMULAs, so they're left
   * empty. Returns the new ID (R006 after R005). A dessert goes in the
   * Desserts tab instead, as D001, D002...
   */
  async addRecipe({ name, serves = '', link = '', ingredients, method = [], dessert = false }) {
    const tab = dessert ? q(DESSERTS) : 'Recipes';
    const prefix = dessert ? 'D' : 'R';
    const [ids, ingA] = await Promise.all([this.get(`${tab}!A2:A`), this.get('Ingredients!A:A')]);
    const max = ids.map((r) => Number(String(r[0] || '').replace(/^[RD]/i, ''))).filter((n) => Number.isFinite(n)).reduce((a, b) => Math.max(a, b), 0);
    const id = prefix + String(max + 1).padStart(3, '0');
    const recipeRow = ids.length + 2;
    const ingRow = Math.max(ingA.length + 1, 2);
    const num = (x) => (x !== '' && !isNaN(x) ? Number(x) : x);
    await this.api.spreadsheets.values.batchUpdate({
      spreadsheetId: this.id,
      requestBody: {
        valueInputOption: 'RAW',
        data: [
          { range: `${tab}!A${recipeRow}:C${recipeRow}`, values: [[id, name, num(serves)]] },
          { range: `${tab}!E${recipeRow}`, values: [[link]] },
          { range: `${tab}!${METHOD_COL}${recipeRow}`, values: [[method.join('\n')]] },
          { range: `Ingredients!A${ingRow}:A${ingRow + ingredients.length - 1}`, values: ingredients.map(() => [id]) },
          {
            range: `Ingredients!C${ingRow}:E${ingRow + ingredients.length - 1}`,
            values: ingredients.map((i) => [i.item, num(i.qty), i.unit || (i.qty ? 'each' : '')]),
          },
        ],
      },
    });
    return id;
  }
}
