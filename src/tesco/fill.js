// Fill the Tesco trolley from the Next Shop list, in Chrome on Basil's phone.
// Never checks out, books a slot or types a password: if Tesco wants a sign-in
// it stops and says so. A person checks out and pays.

import { ensureChrome } from './adb.js';
import { Tab } from './cdp.js';
import { norm } from '../parse.js';

const SEARCH = 'https://www.tesco.com/groceries/en-GB/search?query=';
const TROLLEY = 'https://www.tesco.com/groceries/en-GB/trolley';
const MAX_CHOICES = 8;
const PRODUCT = 'https://www.tesco.com/shop/en-GB/products/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SignedOut extends Error {
  name = 'SignedOut';
}

// ---- Functions that run inside the Tesco page (keep them self-contained) ----

function pageState() {
  if (/\/account\/|\/login/i.test(location.pathname)) return 'signed-out';
  if (document.querySelector('[data-testid="sign-in"]')) return 'signed-out';
  if (document.readyState !== 'complete') return '';
  return 'ok';
}

function readTiles(max) {
  const tiles = [...document.querySelectorAll('li[data-testid]')].filter((li) => /^\d+$/.test(li.dataset.testid) && li.querySelector('h2 a, h3 a'));
  if (!tiles.length) {
    const text = document.body.innerText || '';
    return /no results|0 results|couldn.t find|didn.t find/i.test(text) ? [] : null;
  }
  return tiles.slice(0, max).map((li) => {
    const add = [...li.querySelectorAll('button')].find((b) => /^add\b/i.test(b.getAttribute('aria-label') || b.textContent.trim()));
    const texts = [...li.querySelectorAll('p')].map((p) => p.textContent.trim());
    const prices = texts.filter((t) => /^\(?(£\d+(\.\d+)?|\d+p)(\/[\w ]+)?\)?$/.test(t));
    const offer = texts.find((t) => /clubcard|any \d|for £/i.test(t)) || '';
    return {
      id: li.dataset.testid,
      name: li.querySelector('h2 a, h3 a').textContent.trim(),
      price: prices[0] || '',
      unitPrice: prices[1] || '',
      offer,
      canAdd: Boolean(add) && !add.disabled && li.dataset.autoAvailable !== 'false',
    };
  });
}

function tileQty(id) {
  const li = document.querySelector(`li[data-testid="${id}"]`);
  if (!li) return -1;
  const input = li.querySelector('input');
  if (input && /^\d+$/.test(input.value)) return Number(input.value);
  const m = (li.innerText || '').match(/(\d+)\s+in (?:trolley|basket)/i);
  if (m) return Number(m[1]);
  // The "Add" button is replaced by - / + once something is in the trolley.
  const hasAdd = [...li.querySelectorAll('button')].some((b) => /^add\b/i.test(b.getAttribute('aria-label') || b.textContent.trim()));
  return hasAdd ? 0 : 1;
}

function clickAdd(id, more) {
  const li = document.querySelector(`li[data-testid="${id}"]`);
  if (!li) return false;
  const buttons = [...li.querySelectorAll('button')];
  const label = (b) => (b.getAttribute('aria-label') || b.textContent || '').trim();
  const btn = more
    ? buttons.find((b) => /increase|^add\b|^\+$|plus/i.test(label(b)) && !/decrease|remove|minus/i.test(label(b)))
    : buttons.find((b) => /^add\b/i.test(label(b)));
  if (!btn || btn.disabled) return false;
  btn.click();
  return true;
}

// ---- Choosing a product -----------------------------------------------------

const PICK_SYSTEM = `You pick products for a family's Tesco online shop.
Given one shopping-list item and numbered Tesco search results, choose the result that best matches what a UK family means: the plain, everyday version, a sensible standard pack, Tesco own brand or a mainstream brand at a middling price. If the item says what we like (e.g. "we like: semi-skimmed"), follow that first.
Avoid multipacks, party sizes, baby or pet products, and anything that's clearly a different thing.
Then say how many of that product to add so the list quantity is covered (usually 1; e.g. "6 eggs" with a 6-pack = 1, "2 tins" = 2, "500 g mince" with a 500 g pack = 1).
Reply with JSON only: {"pick": <number of the result, or 0 if none fit>, "count": <1-6>}`;

export function defaultCount(row) {
  const n = Number(row.qty);
  if (!row.unit && Number.isInteger(n) && n >= 1 && n <= 6) return n;
  if (/^(tins?|cans?|packs?|packets?|bottles?|jars?|bags?|boxes?|loaf|loaves|tubs?|cartons?)$/i.test(row.unit) && Number.isInteger(n) && n >= 1 && n <= 6) return n;
  return 1;
}

async function choose(ai, row, tiles) {
  const fallback = { index: tiles.findIndex((t) => t.canAdd), count: defaultCount(row) };
  if (!ai) return fallback;
  const want = [row.qty, row.unit, row.item].filter(Boolean).join(' ') + (row.preferred ? ` (we like: ${row.preferred})` : '');
  const options = tiles.map((t, i) => `${i + 1}. ${t.name} — ${t.price}${t.unitPrice ? ` (${t.unitPrice})` : ''}${t.offer ? ` [${t.offer}]` : ''}${t.canAdd ? '' : ' [unavailable]'}`).join('\n');
  try {
    const r = await ai.json(PICK_SYSTEM, `List item: ${want}\n\nResults:\n${options}`, { maxTokens: 60 });
    const pick = Number(r.pick);
    if (pick === 0) return { index: -1, count: 0 };
    const index = pick - 1;
    if (!tiles[index]?.canAdd) return fallback;
    return { index, count: Math.min(6, Math.max(1, Math.round(Number(r.count)) || 1)) };
  } catch {
    return fallback;
  }
}

// ---- What we usually buy ----------------------------------------------------

/** The entry for this list item in rows of {item, ...}, matching loosely ("Eggs" = "egg"). */
export function lookup(rows, item) {
  const n = norm(item);
  return (rows || []).find((r) => norm(r.item) === n) || null;
}

/** What to type in Tesco's search box: the preferred product if it names the item, else both. */
export function searchQuery(item, preferred) {
  if (!preferred) return item;
  const p = norm(preferred);
  const words = norm(item).split(' ').filter((w) => w.length > 2);
  return words.length && words.every((w) => p.includes(w)) ? preferred : `${preferred} ${item}`;
}

const BASE = { g: ['g', 1], kg: ['g', 1000], ml: ['ml', 1], l: ['ml', 1000], litre: ['ml', 1000], '': ['', 1], each: ['', 1] };

/** How many packs of a saved product cover the list quantity. */
export function packCount(row, saved) {
  const n = Number(row.qty);
  const size = Number(saved?.packSize);
  const a = BASE[String(row.unit || '').toLowerCase()];
  const b = BASE[String(saved?.packUnit || '').toLowerCase()];
  if (n > 0 && size > 0 && a && b && a[0] === b[0]) return Math.min(6, Math.max(1, Math.ceil((n * a[1]) / (size * b[1]) - 1e-9)));
  return defaultCount(row);
}

// ---- The run ----------------------------------------------------------------

/**
 * @param {object} o
 * @param {Array<{item,qty,unit}>} o.list
 * @param {Array<{item,product,link,packSize,packUnit}>} [o.known] - Tesco Products tab: what we bought before
 * @param {Array<{item,preferred}>} [o.preferred] - "preferred product" hints from Staples and Ingredients
 * @param {object} [o.ai] - json(system, user) for choosing products; null = first result
 * @returns {Promise<{added: string[], notFound: string[], failed: string[], learned: object[]}>}
 *   learned = new picks to save in the Tesco Products tab
 * @throws {SignedOut} when Tesco wants a sign-in; Error (with advice) when Chrome can't be reached
 */
export async function fillTesco({ list, known = [], preferred: preferred_ = [], ai = null, port = 9222, log = () => {}, urls = { search: SEARCH, trolley: TROLLEY } }) {
  await ensureChrome({ port, log });
  const tab = await Tab.open(port);
  const out = { added: [], notFound: [], failed: [], learned: [] };
  try {
    await tab.goto(urls.trolley);
    const state = await tab.waitFor(pageState, 20_000);
    if (state === 'signed-out') throw new SignedOut('Tesco wants a sign-in');

    const learnedNames = new Set();
    for (const row of list) {
      const label = row.item;
      let pendingLearn = null;
      try {
        const search = async (query) => {
          await tab.goto(urls.search + encodeURIComponent(query));
          if ((await tab.eval(pageState)) === 'signed-out') throw new SignedOut('Tesco wants a sign-in');
          return (await tab.waitFor(readTiles, 15_000, MAX_CHOICES)) || [];
        };
        const saved = lookup(known, row.item);
        const preferred = lookup(preferred_, row.item)?.preferred || '';
        let t = null;
        let count = 1;
        let note = '';
        if (saved) {
          // The product we bought before: find it by its id (from the link), else its exact name.
          const id = (saved.link.match(/products\/(\d+)/) || [])[1];
          const tiles = await search(saved.product || row.item);
          const hit = tiles.find((x) => id && x.id === id) || tiles.find((x) => saved.product && x.name.toLowerCase() === saved.product.toLowerCase());
          if (hit?.canAdd) { t = hit; count = packCount(row, saved); }
          else if (hit) note = ' (usual one unavailable, picked another)';
        }
        if (!t) {
          const tiles = await search(searchQuery(row.item, preferred));
          if (!tiles.length) { out.notFound.push(label); continue; }
          const c = await choose(ai, { ...row, preferred }, tiles);
          if (c.index < 0) { out.notFound.push(label); continue; }
          t = tiles[c.index];
          count = c.count;
          if (!saved && !learnedNames.has(norm(row.item))) {
            learnedNames.add(norm(row.item));
            pendingLearn = { item: row.item, product: t.name, link: PRODUCT + t.id };
          }
        }
        let have = await tab.eval(tileQty, t.id);
        if (have > 0 && have >= count) { out.added.push(`${label} (already in)`); if (pendingLearn) out.learned.push(pendingLearn); continue; }
        let ok = true;
        for (let i = Math.max(0, have); i < count && ok; i++) {
          ok = await tab.eval(clickAdd, t.id, i > 0);
          if (!ok) break;
          const before = have;
          // Wait for the trolley to take it (or for Tesco to ask for a sign-in).
          let changed = false;
          for (let w = 0; w < 12; w++) {
            await sleep(500);
            if ((await tab.eval(pageState).catch(() => '')) === 'signed-out') throw new SignedOut('Tesco wants a sign-in');
            have = await tab.eval(tileQty, t.id).catch(() => have);
            if (have > before) { changed = true; break; }
          }
          ok = changed;
        }
        if (ok) out.added.push((count > 1 ? `${label} ×${count}` : label) + note);
        else out.failed.push(label);
        if (ok && pendingLearn) out.learned.push(pendingLearn);
        log(`Tesco: ${label} -> ${t.name} x${count} ${ok ? 'added' : 'FAILED'}${saved && !note ? ' (usual)' : ''}`);
      } catch (err) {
        if (err instanceof SignedOut) throw err;
        log(`Tesco: ${label} failed: ${err.message}`);
        out.failed.push(label);
      }
    }
    return out;
  } finally {
    await tab.close();
  }
}

/** For "kb tesco milk eggs": what Basil would pick for each item, adding nothing. */
export async function previewPicks({ items, ai = null, port = 9222 }) {
  const tab = await Tab.open(port);
  const out = [];
  try {
    for (const item of items) {
      await tab.goto(SEARCH + encodeURIComponent(item));
      const tiles = await tab.waitFor(readTiles, 15_000, MAX_CHOICES);
      if (!tiles?.length) { out.push({ item, pick: '' }); continue; }
      const { index, count } = await choose(ai, { item, qty: '', unit: '' }, tiles);
      out.push({ item, pick: index < 0 ? '' : `${tiles[index].name} ${tiles[index].price} ×${count}` });
    }
  } finally {
    await tab.close();
  }
  return out;
}

// For tests only.
export const _page = { pageState, readTiles, tileQty, clickAdd };
