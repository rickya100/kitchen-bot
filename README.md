# Kitchen bot

Basil, a WhatsApp bot for our meal-planning group. Send it a photo of the fridge note, type `add milk` or just "we're out of eggs", and it keeps the shopping list in the **Next Shop** tab of the "Meal plan and shopping list" Google Sheet. It suggests the week's dinners, saves recipes from links and cookbook photos (desserts go in their own **Desserts** tab, so they're never planned as dinners), skips pantry items, and nudges you on Sundays. Say `shop` when it's time to order, and Basil fills the Tesco basket from that tab in Chrome on its own phone (you check out).

- WhatsApp: [Baileys](https://github.com/WhiskeySockets/Baileys) linked device, listening in one group only
- Sheet: Google Sheets API with a service account
- Photos and plain English: Cloudflare Workers AI (free tier); photos are swappable for any OpenAI-compatible vision API
- Runs on an old Android phone at home (Samsung A12) in Termux, £0 a month. A Linux server or Raspberry Pi also works (systemd unit in `deploy/`)

**Setting it up:** follow [SETUP.md](SETUP.md).

## Code

| File | What it does |
|---|---|
| `src/index.js` | WhatsApp connection, group filter, replies |
| `src/commands.js` | Commands, plain English, the week's plan, pantry, and the "right?" flows for photos, plans and recipes |
| `src/understand.js` | Plain English -> an action, with the Cloudflare text model (`src/ai.js`) |
| `src/plan.js` | Picking dinners without repeats; spotting pantry items |
| `src/recipe.js` | Reading a recipe from a link (schema.org JSON-LD, or the text model) |
| `src/nudge.js` | When to send the Sunday "ready to shop?" message |
| `src/parse.js` | Turns "2 tins tomatoes, milk" into items; merges duplicates |
| `src/tesco/` | Fills the Tesco trolley in Chrome on the phone (adb to itself + DevTools); never checks out |
| `src/sheet.js` | Reads and writes the sheet; creates Next Shop, History, Pantry and Desserts tabs |
| `src/vision/` | Photo reading providers (`cloudflare`, `openai`) |
| `scripts/check.js` | `npm run check [photo.jpg \| "a message"]`: tests the sheet, photo reading and plain English without WhatsApp |
| `termux/install.sh` | One-command install on the phone, in Termux (safe to re-run) |
| `termux/from-mac.sh` | Sets the phone up from a Mac over USB (adb): installs Termux, battery settings, the bot, WhatsApp link |
| `termux/kb` | The `kb` command on the phone: start, stop, status, logs, update, pair, check |
| `termux/supervise.sh` | Keeps the bot running and restarts it; stops only when a person is needed |
| `termux/boot.sh` | Termux:Boot script: starts the bot when the phone turns on |

`npm test` runs the command and parsing tests (no network needed).
