// The WhatsApp line Basil posts after filling the Tesco basket.

/** One line for WhatsApp. */
export function summary(res, total, shopper = 'Rich') {
  const n = res.added.length;
  const parts = [`🛒 Tesco basket: added ${n} of ${total}.`];
  if (res.notFound.length) parts.push(`Not found: ${res.notFound.join(', ')}.`);
  if (res.failed.length) parts.push(`Couldn't add: ${res.failed.join(', ')}.`);
  parts.push(n ? `${shopper}, check the trolley and check out at tesco.com when ready.` : `${shopper}, have a look at tesco.com.`);
  return parts.join(' ');
}
