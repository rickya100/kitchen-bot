// Checks the setup without touching WhatsApp:
//   npm run check                 -> can the bot open the sheet? does the Cloudflare token work?
//   npm run check -- photo.jpg    -> also read a photo of a list with the vision model
import { existsSync, readFileSync } from 'node:fs';
import { SheetStore } from '../src/sheet.js';
import { makeVision } from '../src/vision/index.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const env = process.env;

const store = new SheetStore({ spreadsheetId: env.SHEET_ID, keyFile: env.GOOGLE_APPLICATION_CREDENTIALS });
const title = await store.init();
const list = await store.getList();
const recipes = await store.getRecipes();
console.log(`✓ Sheet "${title}": ${list.length} items on Next Shop, ${recipes.length} recipes.`);

const photo = process.argv[2];
let vision;
try {
  vision = makeVision(env);
} catch (err) {
  if (photo) throw err;
  console.log(`! Photo reading isn't set up yet: ${err.message}`);
}
if (!photo && vision?.ping) {
  await vision.ping();
  console.log('✓ Cloudflare photo reading: account and token work.');
}
if (photo) {
  const ext = photo.toLowerCase().split('.').pop();
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  const items = await vision.readList(readFileSync(photo), mime);
  console.log(`✓ Read ${items.length} items from ${photo}:`);
  for (const i of items) console.log(`  - ${i.item}${i.qty ? ` (${i.qty}${i.unit ? ' ' + i.unit : ''})` : ''}`);
}
