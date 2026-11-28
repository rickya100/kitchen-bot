// Pure text helpers: turning "2 milk, 500g mince and eggs" into items,
// and merging items into the list. No I/O here so it is easy to test.

const UNITS = {
  g: 'g', gram: 'g', grams: 'g',
  kg: 'kg', kilo: 'kg', kilos: 'kg',
  ml: 'ml', l: 'l', litre: 'l', litres: 'l', liter: 'l', liters: 'l',
  pint: 'pint', pints: 'pint',
  pack: 'pack', packs: 'pack', packet: 'pack', packets: 'pack',
  tin: 'tin', tins: 'tin', can: 'tin', cans: 'tin',
  jar: 'jar', jars: 'jar',
  bottle: 'bottle', bottles: 'bottle',
  bag: 'bag', bags: 'bag',
  box: 'box', boxes: 'box',
  loaf: 'loaf', loaves: 'loaf',
  dozen: 'dozen',
};

const WORD_NUMBERS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };

/** Split free text into item phrases on commas, newlines, "and", "&", "+", bullets. */
export function splitItems(text) {
  return text
    .split(/\n|,|;|\s+and\s+|\s*&\s*|\s+\+\s+/i)
    .map((s) => s.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
}

/** Parse one phrase: "2 x milk", "500g mince", "milk x2", "a dozen eggs", "eggs". */
export function parseItem(phrase) {
  let s = phrase.trim().replace(/\s+/g, ' ');
  let qty = '';
  let unit = '';

  // trailing "x2" / "x 2" / "(2)"
  const trail = s.match(/^(.*?)\s*(?:x\s*(\d+(?:\.\d+)?)|\((\d+(?:\.\d+)?)\))$/i);
  if (trail && trail[1]) {
    s = trail[1];
    qty = trail[2] || trail[3];
  }

  // leading number, optionally glued to a unit: "500g", "2 x", "2 tins of"
  const lead = s.match(/^(\d+(?:\.\d+)?|[a-z]+)\s*([a-z]+)?\s*(?:x\s+)?(?:of\s+)?(.*)$/i);
  if (lead) {
    const [, n, maybeUnit, rest] = lead;
    const num = /^\d/.test(n) ? n : WORD_NUMBERS[n.toLowerCase()];
    if (num !== undefined && rest !== undefined) {
      const u = maybeUnit && UNITS[maybeUnit.toLowerCase()];
      if (u && rest) {
        qty = String(num);
        unit = u;
        s = rest;
      } else if (maybeUnit && maybeUnit.toLowerCase() === 'x' && rest) {
        qty = String(num);
        s = rest;
      } else if (/^\d/.test(n) || (WORD_NUMBERS[n.toLowerCase()] && maybeUnit)) {
        qty = String(num);
        s = [maybeUnit, rest].filter(Boolean).join(' ');
      }
    }
  }
  if (unit === 'dozen') {
    qty = String(Number(qty || 1) * 12);
    unit = '';
  }
  s = s.replace(/^of\s+/i, '').trim();
  return { item: tidy(s), qty, unit };
}

export function parseItems(text) {
  return splitItems(text).map(parseItem).filter((i) => i.item);
}

function tidy(s) {
  s = s.replace(/[.!?]+$/, '').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim()
  .replace(/(?<=\w{3})(es|s)$/, '');

/**
 * Merge new items into the existing list. Same item + same unit adds the
 * quantities; otherwise a new row is appended. Returns a new array.
 * Row shape: { item, qty, unit, source, by, at }
 */
export function mergeItems(list, items, meta) {
  const out = list.map((r) => ({ ...r }));
  for (const it of items) {
    const existing = out.find((r) => norm(r.item) === norm(it.item) && (r.unit || '') === (it.unit || ''));
    if (existing) {
      if (existing.qty !== '' && it.qty !== '' && !isNaN(existing.qty) && !isNaN(it.qty)) {
        existing.qty = String(Number(existing.qty) + Number(it.qty));
      } else if (existing.qty === '' && it.qty !== '') {
        existing.qty = String(it.qty);
      }
      const src = it.source || meta.source;
      if (src && !String(existing.source).split(', ').includes(src)) {
        existing.source = [existing.source, src].filter(Boolean).join(', ');
      }
    } else {
      out.push({
        item: it.item,
        qty: it.qty === undefined ? '' : String(it.qty),
        unit: it.unit || '',
        source: it.source || meta.source || '',
        by: meta.by || '',
        at: meta.at || '',
      });
    }
  }
  return out;
}

/** Find a list row by number ("3") or by name (exact, then contains). Returns index or -1. */
export function findRow(list, query) {
  const q = query.trim();
  if (/^\d+$/.test(q)) {
    const i = Number(q) - 1;
    return i >= 0 && i < list.length ? i : -1;
  }
  const nq = norm(q);
  let i = list.findIndex((r) => norm(r.item) === nq);
  if (i === -1) i = list.findIndex((r) => norm(r.item).includes(nq) || nq.includes(norm(r.item)));
  return i;
}

export function formatItem(r) {
  const amount = [r.qty, r.unit].filter(Boolean).join(r.unit && r.unit.length <= 2 ? '' : ' ');
  return amount ? `${r.item} (${amount})` : r.item;
}

export function numbered(list) {
  return list.map((r, i) => `${i + 1}. ${formatItem(r)}`).join('\n');
}
