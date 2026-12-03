# Kitchen bot

A WhatsApp bot for our "Kitchen" group. Send it a photo of the fridge note or type `add milk`, and it keeps the shopping list in the **Next Shop** tab of the "Meal plan and shopping list" Google Sheet. Say `shop` when it's time to order, and Claude fills the Tesco basket from that tab.

- WhatsApp: [Baileys](https://github.com/WhiskeySockets/Baileys) linked device, listening in one group only
- Sheet: Google Sheets API with a service account
- Photos: Cloudflare Workers AI (free tier), swappable for any OpenAI-compatible vision API
- Runs on an old Android phone at home (Samsung A12) in Termux, £0 a month. A Linux server or Raspberry Pi also works (systemd unit in `deploy/`)

**Setting it up:** follow [SETUP.md](SETUP.md).

## Code

| File | What it does |
|---|---|
| `src/index.js` | WhatsApp connection, group filter, replies |
| `src/commands.js` | Commands and the photo "right?" flow |
| `src/parse.js` | Turns "2 tins tomatoes, milk" into items; merges duplicates |
| `src/sheet.js` | Reads and writes the sheet; creates Next Shop and History tabs |
| `src/vision/` | Photo reading providers (`cloudflare`, `openai`) |
| `scripts/check.js` | `npm run check [photo.jpg]`: tests the sheet and photo reading without WhatsApp |
| `termux/install.sh` | One-command install on the phone, in Termux (safe to re-run) |
| `termux/from-mac.sh` | Sets the phone up from a Mac over USB (adb): installs Termux, battery settings, the bot, WhatsApp link |
| `termux/kb` | The `kb` command on the phone: start, stop, status, logs, update, pair, check |
| `termux/supervise.sh` | Keeps the bot running and restarts it; stops only when a person is needed |
| `termux/boot.sh` | Termux:Boot script: starts the bot when the phone turns on |

`npm test` runs the command and parsing tests (no network needed).
