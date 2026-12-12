// Test Basil's Tesco connection on the phone (used by "kb tesco").
//
//   node scripts/tesco.js            connect to Chrome and say whether Tesco is signed in
//   node scripts/tesco.js milk eggs  also search for these and show what Basil would pick
//                                    (adds nothing to the trolley)

import { existsSync } from 'node:fs';
import { ensureChrome } from '../src/tesco/adb.js';
import { Tab } from '../src/tesco/cdp.js';
import { previewPicks } from '../src/tesco/fill.js';
import { makeText } from '../src/ai.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const port = Number(process.env.CHROME_DEBUG_PORT) || 9222;
const items = process.argv.slice(2);

try {
  await ensureChrome({ port, log: console.log });
  console.log('✓ Connected to Chrome on this phone.');
  const tab = await Tab.open(port);
  try {
    await tab.goto('https://www.tesco.com/groceries/en-GB/trolley');
    const state = await tab.waitFor(() => (/\/account\/|\/login/i.test(location.pathname) || document.querySelector('[data-testid="sign-in"]') ? 'signed-out' : document.readyState === 'complete' ? 'ok' : ''), 20_000);
    if (state === 'signed-out') console.log('✗ Tesco is signed out. Open Chrome, go to tesco.com, sign in and tick "remember me". Then run kb tesco again.');
    else if (state === 'ok') console.log('✓ Signed in to Tesco.');
    else console.log("? Couldn't tell whether Tesco is signed in (the page didn't load).");
  } finally {
    await tab.close();
  }
  if (items.length) {
    for (const p of await previewPicks({ items, ai: makeText(process.env), port })) console.log(`  ${p.item}: ${p.pick || 'nothing suitable found'}`);
  }
} catch (err) {
  console.log(`✗ ${err.message}`);
  process.exit(1);
}
