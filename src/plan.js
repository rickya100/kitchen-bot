// Choosing the week's dinners and spotting pantry items. Pure functions.

import { norm } from './parse.js';

export const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "07/12/2026, 21:30" (en-GB stamp in History) -> Date, or null. */
export function parseStamp(s) {
  const m = String(s || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (!m) return null;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[1])));
}

/** Recipe IDs cooked lately: on this week's plan, the current list, or History in the last `days`. */
export function recentRecipeIds({ week = [], list = [], history = [], now, days = 21 }) {
  const ids = new Set();
  const add = (s) => String(s || '').split(/[,\s]+/).filter((x) => /^R\d+$/i.test(x)).forEach((x) => ids.add(x.toUpperCase()));
  week.forEach((w) => add(w.id));
  list.forEach((r) => add(r.source));
  const cutoff = now.getTime() - days * 86_400_000;
  history.forEach((h) => {
    const d = parseStamp(h.when);
    if (d && d.getTime() >= cutoff) add(h.source);
  });
  return ids;
}

/** Shuffle a copy (rand returns 0..1). */
function shuffled(arr, rand) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Pick `n` recipes, fresh ones (not in `recent`) first, then the least
 * recent if there aren't enough. Never the same recipe twice.
 */
export function pickDinners(recipes, recent, n, rand = Math.random) {
  const fresh = shuffled(recipes.filter((r) => !recent.has(r.id.toUpperCase())), rand);
  const stale = shuffled(recipes.filter((r) => recent.has(r.id.toUpperCase())), rand);
  return fresh.concat(stale).slice(0, n);
}

/** One more recipe not already in `picked`, preferring fresh ones. */
export function swapOne(recipes, picked, recent, rand = Math.random) {
  const taken = new Set(picked.map((r) => r.id.toUpperCase()));
  const left = recipes.filter((r) => !taken.has(r.id.toUpperCase()));
  return pickDinners(left, recent, 1, rand)[0] || null;
}

// ---- Pantry ---------------------------------------------------------------

const DESCRIBERS = new Set(['sea', 'fine', 'flaky', 'rock', 'table', 'kosher', 'ground', 'freshly', 'fresh', 'cracked', 'extra', 'virgin',
  'light', 'mild', 'good', 'quality', 'cold', 'tap', 'boiling', 'warm', 'hot', 'of', 'a', 'some', 'pinch', 'splash', 'drizzle', 'to', 'taste', 'for', 'frying', 'season', 'seasoning']);

function core(s) {
  return norm(s).split(' ').filter((w) => w && !DESCRIBERS.has(w)).join(' ');
}

/**
 * True if an ingredient is something always in (e.g. "Sea salt" or "Extra
 * virgin olive oil" when the pantry has "Salt" and "Olive oil"). "Salt and
 * pepper" counts if every part is in. "Red pepper" doesn't match "Black pepper".
 */
export function inPantry(ingredient, pantry) {
  const keys = new Set(pantry.map(core).filter(Boolean));
  if (!keys.size) return false;
  const parts = String(ingredient).split(/\s+and\s+|\s*&\s*|\s*\/\s*/i).map(core).filter(Boolean);
  if (!parts.length) return false;
  // "pepper" alone is a bell pepper, but in "salt and pepper" it's black pepper.
  const withSalt = parts.includes('salt');
  return parts.every((p) => keys.has(p) || (withSalt && p === 'pepper' && keys.has('black pepper')));
}
