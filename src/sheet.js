// Google Sheet store. Uses a service account that the sheet is shared with
// (Editor). Owns two tabs, created on first run if missing:
//   Next Shop: Item | Qty | Unit | From | Added by | Added at
//   History:   Shopped | Item | Qty | Unit | From | Added by
// Reads the existing Recipes and Ingredients tabs.

import { readFileSync } from 'node:fs';
import { sheets as sheetsApi, auth as gauth } from '@googleapis/sheets';

const NEXT = 'Next Shop';
const HIST = 'History';
const NEXT_HEADERS = ['Item', 'Qty', 'Unit', 'From', 'Added by', 'Added at'];
const HIST_HEADERS = ['Shopped', 'Item', 'Qty', 'Unit', 'From', 'Added by'];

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
    for (const t of [NEXT, HIST]) if (!titles.includes(t)) requests.push({ addSheet: { properties: { title: t, gridProperties: { frozenRowCount: 1 } } } });
    if (requests.length) {
      await this.api.spreadsheets.batchUpdate({ spreadsheetId: this.id, requestBody: { requests } });
    }
    await this.api.spreadsheets.values.batchUpdate({
      spreadsheetId: this.id,
      requestBody: {
        valueInputOption: 'RAW',
        data: [
          { range: `${q(NEXT)}!A1:F1`, values: [NEXT_HEADERS] },
          { range: `${q(HIST)}!A1:F1`, values: [HIST_HEADERS] },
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

  async getRecipes() {
    const rows = await this.get('Recipes!A2:C');
    return rows.filter((r) => r[0] && r[1]).map(([id, name, serves]) => ({ id: String(id).trim(), name, serves }));
  }

  async getIngredients() {
    const rows = await this.get('Ingredients!A2:E');
    return rows
      .filter((r) => r[0] && r[2])
      .map(([recipeId, , ingredient, qty = '', unit = '']) => ({ recipeId: String(recipeId).trim(), ingredient, qty: String(qty), unit: unit === 'each' ? '' : unit }));
  }
}
