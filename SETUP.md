# Kitchen bot setup guide

The bot runs on the **Samsung Galaxy A12** at home. That one phone holds the bot's SIM, runs WhatsApp Business, and runs the bot itself in an app called Termux. Running cost: £0 a month.

You'll set up five things, in this order. The accounts (1 to 4) take about half an hour and can be done before the phone arrives. The phone itself (5) takes about 10 minutes.

1. A phone number for the bot (giffgaff SIM + WhatsApp Business on the A12)
2. The "Kitchen" WhatsApp group
3. Google: a key that lets the bot edit the sheet
4. Cloudflare: free photo reading
5. The bot on the phone

After that: how to use it, how to look after the phone, and what it costs. Two other places it can run (a Google Cloud server, a Raspberry Pi) are at the end.

---

## 1. A number for the bot

The bot runs as a *linked device* of a normal WhatsApp account, the same way WhatsApp Web does. That account needs its own number. It can't be your number or your wife's.

1. Order a free giffgaff SIM (or eSIM) at giffgaff.com and activate it. giffgaff needs a top-up or a plan to activate. The cheapest top-up is enough, because the bot uses your home Wi-Fi, not mobile data.
2. Put the SIM in the **Samsung A12**. That phone stays at home: it holds the bot's number and runs the bot too. Install **WhatsApp Business** on it from the Play Store.
3. Register WhatsApp Business with the giffgaff number. Set the profile name to **Kitchen bot** and add a profile picture if you like.

> The bot uses an unofficial WhatsApp library (Baileys). WhatsApp could ban the number. You've accepted that risk. To keep the risk low, the bot only ever talks in one group, only replies when spoken to, and never messages anyone first. Don't add the bot number to other groups.

## 2. The Kitchen group

1. On **your own** WhatsApp, create a group called **Kitchen**.
2. Add your wife and the bot's giffgaff number.

The name matters. The bot looks for a group called "Kitchen" and ignores every other chat. If you'd rather use a group you already have (ours is **Meal planning**), set `GROUP_NAME` to its exact name with `kb settings`. If you rename the group later, change `GROUP_NAME` to match.

## 3. Google: a key that lets the bot edit the sheet

The phone needs no Google server, so there's no billing to set up for this. (Billing is only for the old Google Cloud server option in Appendix A.)

### 3a. Make a project

1. Go to https://console.cloud.google.com and sign in with your Google account. Accept the terms. If it asks for a card for a free trial, you can skip or close that.
2. Create a project: click the project picker at the top, **New project**, name it `kitchen-bot`, **Create**, then select it.

### 3b. Service account

1. Menu ☰ › **APIs & Services** › **Library**. Search for **Google Sheets API** and click **Enable**.
2. Menu ☰ › **IAM & Admin** › **Service accounts** › **Create service account**.
   - Name: `kitchen-bot`. Click **Create and continue**.
   - Skip the roles step (it needs none). Click **Done**.
3. Click the new service account › **Keys** tab › **Add key** › **Create new key** › **JSON** › **Create**. A `.json` file downloads. Keep it private: it's the bot's password for the sheet.
   - Setting up the phone **from your Mac** (5B): leave it in the Mac's **Downloads** folder.
   - Setting up **on the phone alone** (5C): do this step in Chrome on the A12, so it lands in the phone's Downloads. (Or email it to yourself and save it to Downloads on the phone.)
4. Open the JSON file in a text editor and copy the `client_email` (it looks like `kitchen-bot@kitchen-bot-123456.iam.gserviceaccount.com`).
5. Open the sheet **Meal plan and shopping list**, click **Share**, paste that email, choose **Editor**, untick "Notify people" and click **Share**.

## 4. Cloudflare (reads the fridge-note photos)

1. Sign up for free at https://dash.cloudflare.com/sign-up. You don't need a domain.
2. Find your **Account ID**: on the dashboard home, click the **⋯** next to your account name and choose **Copy account ID**. It's also shown in the right-hand column of **Workers & Pages** overview. Save it somewhere.
3. Create an API token: click your profile icon › **My Profile** › **API Tokens** › **Create Token**. Use the **Workers AI** template, then **Continue to summary** › **Create Token**. Copy the token. Cloudflare only shows it once.

The free plan gives 10,000 "neurons" a day. One photo uses well under 100, so you'd need to send more than 100 photos a day to hit the limit. If you ever did, photo reading would stop until midnight UTC (typing items still works). You'd never be charged on the free plan.

The default model is Meta's **Llama 3.2 11B Vision**. The first time it's used, the bot automatically accepts Meta's licence for it on your Cloudflare account.

## 5. Put the bot on the phone

The bot runs inside **Termux**, a free app that gives Android a Linux command line. **Termux:Boot**, its add-on, starts the bot whenever the phone switches on. A small `kb` command looks after it (start, stop, update, relink).

### 5A. Get the phone ready

1. Charge it, connect it to your home Wi-Fi, and install any system updates (**Settings › Software update**).
2. Make sure WhatsApp Business is registered with the giffgaff number and the bot number is in the Kitchen group (sections 1 and 2).
3. Have your Cloudflare **account ID** and **API token** from section 4 to hand, and the Google key from 3b.

Then pick **one** of the two ways below. **5B (from your Mac) is easier**: the Mac does the typing, and you only tap a few things on the phone. You can ask Claude in the Claude desktop app to run it for you.

### 5B. From your Mac, over a USB cable (recommended)

**On the phone, once:** turn on USB debugging.

1. **Settings › About phone › Software information**. Tap **Build number** 7 times, until it says "Developer mode has been turned on". Enter your PIN if asked.
2. Back in **Settings**, scroll to the bottom: **Developer options** › turn on **USB debugging** › **OK**.
3. Plug the phone into the Mac. On the phone, tick **Always allow from this computer** and tap **Allow** on "Allow USB debugging?". If the phone asks what the USB connection is for, either choice is fine.

**On the Mac:** either ask Claude in the desktop app *"set up the kitchen bot on the phone with termux/from-mac.sh"*, or open **Terminal** and paste:

```bash
git clone https://github.com/rickya100/kitchen-bot.git ~/kitchen-bot
cd ~/kitchen-bot && bash termux/from-mac.sh
```

(If `git clone` asks for a GitHub sign-in you don't have set up, open the repo on github.com, click **Code › Download ZIP**, unzip it, then `cd` into that folder and run `bash termux/from-mac.sh`.)

The script asks for the bot's number and the two Cloudflare values, then does the rest. It takes about 10 minutes. Here's what you'll see, and the only things you do:

| The script… | You… |
|---|---|
| installs `adb` (Android's USB tool) with Homebrew if it's missing | nothing (you need [Homebrew](https://brew.sh)) |
| installs **Termux** and **Termux:Boot** from Termux's GitHub page | if Play Protect pops up on the phone, tap **More details › Install anyway** |
| opens Termux on the phone and types into it | keep the phone **unlocked** and leave it alone until the Mac says to carry on. Tap **Allow** on any pop-up |
| shows a key for GitHub (unless the Mac has the `gh` tool signed in) | add it: github.com/rickya100/kitchen-bot › **Settings › Deploy keys › Add deploy key**, title `Kitchen phone`, **don't** tick write access. It's on your clipboard. Then press Enter on the Mac |
| installs the bot and checks the sheet and Cloudflare | nothing |
| shows a code like `ABCD-EFGH` | on the phone: WhatsApp Business › **⋮ › Linked devices › Link a device** › **Link with phone number instead**, and type the code |

When it says **Done**, do the taps in **5D** and unplug the phone. You can leave USB debugging on, so Claude can help again later over the cable.

### 5C. On the phone alone (no computer)

Open this guide on the A12 in Chrome (sign in to GitHub there), so you can copy and paste the commands. To paste into Termux, long-press the screen and tap **Paste**.

1. **Install the two apps.** On the phone, open https://github.com/termux/termux-app/releases/latest and download the file ending `universal.apk`. Then open https://github.com/termux/termux-boot/releases/latest and download its `.apk`. Open each download and tap **Install** (allow Chrome to install apps when asked; if Play Protect warns you, tap **More details › Install anyway**). Both must come from GitHub. Don't mix them with the Play Store or F-Droid versions.
2. **Open Termux:Boot once** (it shows a short message, that's all). This is what lets the bot start when the phone turns on.
3. **Open Termux.** Wait for the `$` prompt, then paste this and press Enter. Tap **Allow** when it asks about files:
   ```bash
   termux-setup-storage; pkg update -y && pkg install -y git openssh && ssh-keygen -q -t ed25519 -N "" -f ~/.ssh/id_ed25519; cat ~/.ssh/id_ed25519.pub
   ```
   If it asks a question with `[Y/n]` or `[N/y]`, just press Enter.
4. **Give the phone read-only access to the code.** The last line starts `ssh-ed25519`. Long-press it, select the whole line, and tap **Copy**. In Chrome, open github.com/rickya100/kitchen-bot › **Settings › Deploy keys › Add deploy key**. Title `Kitchen phone`, paste the key, leave "Allow write access" **unticked**, and click **Add key**.
5. **Make sure the Google key is in Downloads** (the `.json` file from 3b).
6. **Install the bot.** Back in Termux, paste:
   ```bash
   GIT_SSH_COMMAND="ssh -o StrictHostKeyChecking=accept-new" git clone git@github.com:rickya100/kitchen-bot.git ~/kitchen-bot && bash ~/kitchen-bot/termux/install.sh
   ```
   It takes about 5 minutes. It asks for the bot's number and the two Cloudflare values (paste them), finds the Google key in Downloads by itself, and checks the sheet and Cloudflare.
7. **Link WhatsApp.** Type `kb pair` and press Enter. A code like `ABCD-EFGH` appears. Swipe over to WhatsApp Business › **⋮ › Linked devices › Link a device › Link with phone number instead**, and type it. Back in Termux, it says `Started` once it's linked.

Then do **5D**.

### 5D. Stop Samsung from putting the bot to sleep

Samsung phones are strict about apps running in the background. These taps keep the bot awake. (Route 5B already did the first one, but it does no harm to check.)

1. **Settings › Apps › Termux › Battery** › **Unrestricted**. Do the same for **Termux:Boot**.
2. **Settings › Battery** (or **Battery and device care › Battery**) › **Background usage limits**: turn **off** "Put unused apps to sleep". If Termux is listed under "Sleeping apps" or "Deep sleeping apps", remove it. Add **Termux** to **Never sleeping apps**.
3. **Settings › Battery › More battery settings › Protect battery**: turn **on**. It stops charging at 85%, which is kinder to a battery that's plugged in all the time.
4. Pull down the notification shade. There should be a Termux notification saying something like "1 session, wake lock held". Leave it there: that's what keeps the bot going. Don't swipe Termux away in the recent apps screen.
5. Keep the phone plugged in and on Wi-Fi.

### 5E. Test it

1. Say `help` in the Kitchen group. The bot should reply within a few seconds.
2. Send a photo of a handwritten list. It should reply "Got it: 1. … right?".
3. **Restart the phone** (hold the side key › **Restart**). Don't open anything. After a minute or so, say `help` again. If it replies, start-on-boot works.

## Using it

In the Kitchen group:

| Say | What happens |
|---|---|
| *(photo of the fridge note)* | "Got it: 1. Milk 2. Eggs … right?" Reply **yes**, or fix it first: `3 butter`, `drop 2`, `also cheese`, or `no` to cancel |
| `add milk, 2 tins tomatoes, 500g mince` | Adds to the list. Same items add up |
| `remove milk` or `remove 3` | Takes it off |
| `list` | Shows the numbered list |
| `recipes` | Shows recipe IDs from the sheet |
| `recipes with tofu` | Lists recipes that use an ingredient (also `tofu recipes`, `recipes tofu`, `recipes with tofu and rice`). Never changes the list |
| `this week R003 R007` | Adds those recipes' ingredients (names work too: `this week chilli`). Pantry items are left out |
| `cook pancakes` (or "how do we make pancakes?", "pancake recipe", `cook R006 for 2`) | Shows the recipe's amounts and method to cook from, scaled if you say how many. Nothing goes on the list. Older recipes get their method from their link the first time |
| `plan this week` (or `plan 3 dinners`, `suggest some dinners`) | Suggests dinners from your recipes, avoiding ones from the last three weeks. Reply **yes** to put them on the This Week tab and add the ingredients, `swap 2` for another, `drop 3` to skip a night, or `no` |
| `week` | Shows this week's dinners |
| `what's for dinner Thursday?` (or `tonight`, `tomorrow`) | Says what's planned |
| `usuals` | Adds the ticked items from the Staples tab, if they aren't on the list already |
| `pantry`, `pantry add rice`, `pantry remove rice` | Things you always have in (the **Pantry** tab; starts with salt, black pepper, olive oil, vegetable oil, water). Recipes never add these to the list |
| *(a recipe link)* | "Found Veggie chilli (serves 4): 1. … Save it?" Reply **yes** to save it as the next recipe ID, or fix it first: `3 garlic`, `drop 2`, `also lemon`, `call it Mum's chilli`, `no` |
| *(cookbook photo with the caption "recipe")* | The same, from the photo |
| `recipe dessert <link>`, `pudding <link>`, or a photo captioned "dessert" / "pudding" | Saved to the **Desserts** tab (IDs D001, D002...). `desserts` lists them, `cook muffins` shows one, but `plan this week` never picks a dessert. Say "it's a dessert" or "it's a main" before saving to move a recipe |
| `shop` | Fills the Tesco basket from the list (once set up, see below), or says the list is ready |
| `done` | After the shop: saves the list to History and clears it |
| `help` | Shows the commands |

**Plain English:** you don't have to use the exact words. Basil also understands things like "we're out of eggs", "can you take the cheese off", "any ideas for dinners this week?" or "what are we having tomorrow?". It uses a free Cloudflare text model for anything that isn't one of the commands above, and stays quiet when you two are just chatting. Say "Basil" in a message to make sure it answers. If it ever gets something wrong, the commands above always work. To switch plain English off, put `TEXT_AI=off` in the settings.

**Sunday nudge:** every Sunday at 10am Basil posts how many things are on the list and asks if you're ready to shop. Change the time with `NUDGE=sat 18:30` in the settings, or `NUDGE=off`.

Anything else you two say in the group is ignored.

**Doing the shop:** say `shop` in the group. Basil opens Chrome on its own phone, searches Tesco for each thing on the list, adds a sensible match and posts what it added and what it couldn't find. It never checks out or pays: you check the trolley at tesco.com (it's the same Tesco account, so it shows on your phone or computer too) and check out yourself. Then say `done` in the group.

**How Basil knows what you like:** for each item it first looks in the sheet's **Tesco Products** tab (item, Tesco product name, link, pack size, pack unit) and adds that exact product, enough packs to cover the list amount. If there's nothing saved, it uses the **Preferred product** column in Staples and Ingredients (e.g. "Semi-skimmed", "5% fat beef mince") to search and choose. Every new product it picks is saved in Tesco Products, so next time it buys the same thing. If it picked the wrong one, change or delete that row (paste the right product's tesco.com link in column C) and it'll use yours from then on.

Setting that up, once, on the Basil phone:

1. Open **Chrome**, go to **tesco.com**, sign in to your Tesco account and tick **Remember me**.
2. Connect the phone to your home Wi-Fi. In **Settings > Developer options**, check **USB debugging** is still on, then turn on **Wireless debugging**.
3. In Termux, type `kb tesco` and follow it. It asks for the pairing port and 6-digit code from **Wireless debugging > Pair device with pairing code** (split screen helps), checks Tesco is signed in, and turns the feature on.
4. Try `kb tesco milk eggs`: it shows what Basil would pick, without adding anything.

If the phone restarts or changes Wi-Fi, Android may switch wireless debugging off. Basil will say so in the group when you say `shop`; turn it back on and run `kb tesco`. If Tesco signs the phone out, Basil says that too: sign in again in Chrome. Without this set up, `shop` just tells you to ask Claude in the project to fill the basket.

Heads-up: this drives tesco.com the way a person would, but Tesco's terms don't allow automated use, and a change to their site can break it until the code is updated.

The list lives in the **Next Shop** tab of the sheet, so you can also edit it there.

## Looking after the phone

Open Termux and type `kb` to see the commands:

| Type | What it does |
|---|---|
| `kb status` | Is it running? Plus the last few lines of the log |
| `kb logs` | Watch the log live (Ctrl+C to stop; Ctrl is on the extra row of keys) |
| `kb restart` | Stop and start the bot |
| `kb update` | Get the latest version now. Normally not needed: the bot checks GitHub every hour and updates itself once nobody has used it for 15 minutes (set `AUTO_UPDATE_MINUTES` in `kb settings`, 0 = off). If a new version needs new packages, `kb status` says to run `kb update` |
| `kb pair` | Link WhatsApp again (if it says it was logged out) |
| `kb check` | Test the Google Sheet and Cloudflare |
| `kb check photo` | Read the newest photo from the camera, as a test |
| `kb settings` | Change settings (number, Cloudflare), then restart. In the editor: **Ctrl+O**, Enter to save, **Ctrl+X** to exit |

The bot restarts by itself if it crashes or loses Wi-Fi, and starts by itself when the phone turns on. It only stops for good when it needs you; then `kb status` says what to do (usually `kb pair`).

**If the bot stops replying:** open Termux and type `kb status`.
- *"WhatsApp logged the bot out"*: type `kb pair` and link it again (5C step 7).
- *"isn't running"*: type `kb start`, then check again in a minute. If it keeps stopping, `kb logs` shows why; send Claude a screenshot.
- Termux itself shows **[Process completed (signal 9)]**: Android killed it. Plug the phone into the Mac and run `bash termux/from-mac.sh` again (it switches off Android's "phantom process" limit and won't redo anything that's already done). Then check 5D.

**Other things to know:**
- **Use the giffgaff SIM every few months** (send a text or make a short call). giffgaff can take back numbers that haven't been used for a long time, and losing the number means losing the bot's WhatsApp account. Check giffgaff's current rules for how long that is.
- Because WhatsApp Business is on the same phone and the phone is always online, WhatsApp won't log the bot out for the phone being away.
- **Back up two files** in case the phone dies: `~/kitchen-bot/.env` and `~/kitchen-bot/service-account.json`. You already have them (your Cloudflare details and the Google download), so you can also just keep those safe. Rebuilding is section 5 again.
- From the Mac, after 5B, you can log in to the phone over the cable with `adb forward tcp:8022 tcp:8022 && ssh -i ~/.ssh/kitchen_phone -p 8022 localhost`. That's how Claude can help on the Mac.

---

## What it costs

| Thing | Cost | Notes |
|---|---|---|
| Samsung A12 | One-off, about £30 to £40 used | Charging a phone 24/7 is a few pence a month of electricity |
| Cloudflare Workers AI | £0 | 10,000 neurons a day on the free plan, and no overage charges on the free plan. A photo uses under 100, a plain-English message about 30, a recipe link about 300 |
| Google Sheets API | £0 | |
| giffgaff | Your first top-up | Plus keeping the number active |

Cloudflare and Google prices checked on 28 November 2026.

## Switching the photo model

Photo reading is behind a small interface, so you can swap providers by changing `.env` and restarting:

- Another Cloudflare model: set `VISION_MODEL`, e.g. `@cf/meta/llama-4-scout-17b-16e-instruct`.
- Any OpenAI-compatible API with vision (Google Gemini's free tier, OpenRouter, a local Ollama): set `VISION_PROVIDER=openai` plus `VISION_BASE_URL`, `VISION_API_KEY` and `VISION_MODEL`. There's an example in `.env.example`.
- `VISION_PROVIDER=none` switches photo reading off.

---

## Appendix A: running it on a Google Cloud server instead

This was the original plan. It's kept in case the phone doesn't work out. Google charges for the server's public IP address (around £2.30 to £3 a month), so it isn't free.

Do sections 1 to 4 first (for section 1, the SIM can be in any phone you keep at home; **open WhatsApp Business on it at least once a week**, because WhatsApp logs out linked devices if the main phone hasn't been online for about 14 days).

### A1. Billing and a £1 budget alert

1. In https://console.cloud.google.com, select the `kitchen-bot` project. Menu ☰ › **Billing**. You'll be asked for a card to set up billing. New accounts get a free trial ($300 credit for 90 days). The Always Free server you'll create keeps working after the trial, **but** when the trial ends, Google asks you to activate a full billing account. If you don't, the trial account closes and the server stops. Activating doesn't cost anything by itself. You only pay for usage above the free limits.
2. Set a budget alert: menu ☰ › **Billing** › **Budgets & alerts** › **Create budget**.
   - Name: `Kitchen bot £0`
   - Scope: this project
   - Amount: **Specified amount, £1** (Google won't accept £0)
   - Alert thresholds: 1%, 50%, 100%, with email alerts to you
   - **Finish**

   A budget only *warns* you. It doesn't stop spending. If you ever get an alert email, look at **Billing › Reports** to see what's costing money.

### A2. The server

1. Menu ☰ › **Compute Engine** › **VM instances**. Click **Enable** if it asks, and wait a minute.
2. Click **Create instance** and set **exactly** these (anything else can cost money):
   - Name: `kitchen-bot`
   - Region: **us-central1 (Iowa)**. Only `us-west1`, `us-central1` and `us-east1` are free.
   - Machine type: **E2** series, **e2-micro** (2 vCPU, 1 GB memory)
   - Under **OS and storage**, click **Change**:
     - Operating system: **Debian**, the default version
     - Boot disk type: **Standard persistent disk**. The default is *Balanced*, which is **not** free.
     - Size: **30 GB** or less
   - Under **Networking**, leave the network interface on its defaults (it needs an external IP to reach WhatsApp). You don't need HTTP/HTTPS firewall rules.
   - Under **Data protection** (if shown), choose **No backups**. Snapshots aren't free.
3. Click **Create**. The price estimate on the right shows the full price before the free allowance is taken off, so don't worry about that number.

> ⚠️ **Check after two days:** Google charges for in-use external IPv4 addresses ($0.005 an hour on standard VMs, about $3.60 a month). I couldn't confirm from Google's pages whether the Always Free allowance covers it on an e2-micro. After two days, open **Billing › Reports**, group by SKU, and look for an "External IP" line with a cost after credits. If there is one, tell Claude in the project. The fallback is a Hetzner server (around £4 a month, check the current price) that runs this same code.

### A3. Connect to the server

In **Compute Engine › VM instances**, click **SSH** next to `kitchen-bot`. A terminal opens in your browser. Paste each block below into it and press Enter.

### A4. Install Node.js, git and a swap file

The server only has 1 GB of memory, so add 1 GB of swap first:

```bash
sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
node --version   # should print v22.something
```

### A5. Make a user for the bot and get the code

```bash
sudo adduser --disabled-password --gecos "" kitchen
sudo -iu kitchen
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519
cat ~/.ssh/id_ed25519.pub
```

Copy the line that starts with `ssh-ed25519`. On GitHub, open the `kitchen-bot` repo › **Settings** › **Deploy keys** › **Add deploy key**. Title it `server`, paste the key, leave "Allow write access" **unticked**, and click **Add key**. Then, back in the server terminal:

```bash
git clone git@github.com:rickya100/kitchen-bot.git
cd kitchen-bot
npm ci --omit=dev
cp .env.example .env
```

(Type `yes` if git asks whether to trust github.com.)

### A6. Upload the service-account key

In the SSH window, click **Upload file** (the ⬆ button at the top) and choose the JSON key from section 3b. It uploads to your own home folder, so move it to the bot's folder. Type `exit` to get back to your own user first:

```bash
exit
sudo mv ~/*.json /home/kitchen/kitchen-bot/service-account.json
sudo chown kitchen:kitchen /home/kitchen/kitchen-bot/service-account.json
sudo chmod 600 /home/kitchen/kitchen-bot/service-account.json
sudo -iu kitchen
cd kitchen-bot
```

### A7. Fill in the settings

```bash
nano .env
```

Change these lines (use the arrow keys to move around):

- `BOT_NUMBER`: the giffgaff number, digits only, starting 44 (e.g. `447700900123`)
- `CF_ACCOUNT_ID`: your Cloudflare account ID
- `CF_API_TOKEN`: your Cloudflare token

Leave `SHEET_ID` and `GOOGLE_APPLICATION_CREDENTIALS` as they are. Save with **Ctrl+O**, **Enter**, then exit with **Ctrl+X**.

### A8. Check the sheet and photo reading

```bash
npm run check
```

You should see `✓ Sheet "Meal plan and shopping list"…`. This also adds the **Next Shop** and **History** tabs to the sheet. If you get a permission error, the sheet isn't shared with the service account's email (section 3b, step 5).

To test photo reading, upload a photo of a handwritten list (the **Upload file** button again, then `sudo mv ~/photo.jpg /home/kitchen/` from your own user), and run:

```bash
npm run check -- ~/photo.jpg
```

### A9. Link WhatsApp

```bash
npm run pair
```

After a few seconds it prints a code like `ABCD-EFGH`. On the **bot phone**, open WhatsApp Business › **Settings** (or ⋮) › **Linked devices** › **Link a device** › **Link with phone number instead**, and type the code.

When the terminal says `Connected to WhatsApp` and `Listening only in "Kitchen"`, it finishes by itself a few seconds later. (If it says it's not in a group called Kitchen, check step 2.)

Prefer a QR code? Run `npm start` instead and scan it from **Link a device**.

The login is saved in the `auth` folder on the server, so you only do this once.

### A10. Run it for good

```bash
exit
sudo cp /home/kitchen/kitchen-bot/deploy/kitchen-bot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kitchen-bot
sudo systemctl status kitchen-bot     # should say "active (running)"
```

Now say `help` in the Kitchen group. The bot should reply within a few seconds.

To see what it's doing: `sudo journalctl -u kitchen-bot -f` (Ctrl+C to stop watching).

### A11. Looking after the server

- **If the bot stops replying:** run `sudo journalctl -u kitchen-bot -n 50`. If it says it was logged out by WhatsApp, link it again:
  ```bash
  sudo systemctl stop kitchen-bot
  sudo -iu kitchen
  cd kitchen-bot && rm -rf auth && npm run pair
  # link on the phone; it finishes by itself. Then:
  exit
  sudo systemctl start kitchen-bot
  ```
- **Updating the code** after a change on GitHub:
  ```bash
  sudo -iu kitchen bash -c 'cd kitchen-bot && git pull && npm ci --omit=dev'
  sudo systemctl restart kitchen-bot
  ```

## Appendix B: a Raspberry Pi at home instead

Do sections 1 to 4 first. The SIM stays in a phone with WhatsApp Business (open it at least once a week). The Pi only runs the bot, over your home Wi-Fi.

**What you need:** a Raspberry Pi (a Zero 2 W is plenty; a Pi 4 or 5 also works), a microSD card of 16 GB or more, and a power supply that suits that Pi. If you buy a Zero 2 W, you don't need the version "with header".

### B1. Set up the SD card

1. On your computer, install **Raspberry Pi Imager** from https://www.raspberrypi.com/software/.
2. Choose your Pi model, then **Raspberry Pi OS (other)** › **Raspberry Pi OS Lite (64-bit)**, then your SD card.
3. When it asks about OS customisation, click **Edit settings**:
   - Hostname: `kitchen-bot`
   - Username: `kitchen`, plus a password you'll remember
   - Wi-Fi: your network name and password, country **GB**
   - Time zone **Europe/London**
   - **Services** tab: tick **Enable SSH** (use password authentication)
4. Write the card, put it in the Pi and plug the Pi in. Give it about 5 minutes on first boot.

### B2. Connect to the Pi

Open **Terminal** (Mac) or **PowerShell** (Windows) on your computer and run:

```bash
ssh kitchen@kitchen-bot.local
```

Type `yes` if it asks about trusting the host, then your Pi password. If `kitchen-bot.local` isn't found, look up the Pi's IP address on your router's device list and use `ssh kitchen@<that address>`.

### B3. Install Node.js and git, and check swap

```bash
sudo apt-get update && sudo apt-get -y upgrade
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
node --version   # should print v22.something
free -h          # look at the "Swap" line
```

If the Swap line shows less than 512M (a Zero 2 W only has 512 MB of memory, so swap matters), add a 1 GB swap file:

```bash
sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

### B4. Get the code

You're already logged in as the `kitchen` user, so there's no extra user to make:

```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519
cat ~/.ssh/id_ed25519.pub
```

Add that key to GitHub as a read-only deploy key, as in step A5. Then:

```bash
git clone git@github.com:rickya100/kitchen-bot.git
cd kitchen-bot
npm ci --omit=dev      # takes a few minutes on a Zero
cp .env.example .env
```

### B5. Copy the service-account key over

In a **second** Terminal/PowerShell window on your computer (not the Pi), run this, changing the file name to match your download:

```bash
scp ~/Downloads/kitchen-bot-xxxxxx.json kitchen@kitchen-bot.local:kitchen-bot/service-account.json
```

Back on the Pi: `chmod 600 ~/kitchen-bot/service-account.json`

### B6. Settings, checks and linking

Do steps **A7, A8 and A9** exactly as written, in the `~/kitchen-bot` folder on the Pi.

On a **Zero 2 W**, lower the bot's memory limit before installing the service:

```bash
sed -i 's/max-old-space-size=384/max-old-space-size=256/' deploy/kitchen-bot.service
```

Then install it as a service (the same as A10, without the `exit`):

```bash
sudo cp ~/kitchen-bot/deploy/kitchen-bot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kitchen-bot
sudo systemctl status kitchen-bot
```

It starts by itself whenever the Pi powers up, for example after a power cut.

### B7. Looking after the Pi

- Keep it plugged in somewhere with good Wi-Fi (or an Ethernet cable on a Pi 4/5).
- Every month or two: `sudo apt-get update && sudo apt-get -y upgrade`.
- If the SD card dies, the only files you can't download again are `.env` and `service-account.json`. Keep copies on your computer: `scp kitchen@kitchen-bot.local:kitchen-bot/{.env,service-account.json} ~/Documents/`. Rebuilding is just this appendix again, plus relinking WhatsApp (two minutes with `npm run pair`).
