# Kitchen bot setup guide

This takes about an hour, start to finish. You'll set up five things, in this order:

1. A phone number for the bot (giffgaff SIM + WhatsApp Business)
2. The "Kitchen" WhatsApp group
3. Google Cloud: a £0 budget alert, a service account for the sheet, and a free server
4. Cloudflare: free photo reading
5. The bot on the server, linked to WhatsApp

At the end there's a section on keeping it running, and what it costs.

> **Running it on a Raspberry Pi at home instead?** Do sections 1, 2 and 4 as written. In section 3 do only **3b** plus step 3 of 3a (create the project). You can skip billing, the budget alert and the server (3c). Then follow **section 6** instead of section 5.

---

## 1. A number for the bot

The bot runs as a *linked device* of a normal WhatsApp account, the same way WhatsApp Web does. That account needs its own number. It can't be your number or your wife's.

1. Order a free giffgaff SIM (or eSIM) at giffgaff.com and activate it. giffgaff needs a top-up or a plan to activate. The cheapest top-up is enough, because the bot uses data on the server, not on the SIM.
2. Put the SIM in a phone that can stay at home:
   - **Dual-SIM phone (yours is fine):** install **WhatsApp Business** from the app store. It's a separate app from WhatsApp, so it can use the second SIM's number while your normal WhatsApp keeps yours.
   - **Old phone:** install WhatsApp Business (or normal WhatsApp) there.
3. Register WhatsApp Business with the giffgaff number. Set the profile name to **Kitchen bot** and add a profile picture if you like.

> The bot uses an unofficial WhatsApp library (Baileys). WhatsApp could ban the number. You've accepted that risk. To keep the risk low, the bot only ever talks in one group, only replies when spoken to, and never messages anyone first. Don't add the bot number to other groups.

## 2. The Kitchen group

1. On **your own** WhatsApp, create a group called **Kitchen**.
2. Add your wife and the bot's giffgaff number.

The name matters. The bot looks for a group called "Kitchen" and ignores every other chat. If you rename the group later, change `GROUP_NAME` in the bot's settings to match.

## 3. Google Cloud

### 3a. Account and £0 budget alert

1. Go to https://console.cloud.google.com and sign in with your Google account.
2. Accept the terms. You'll be asked for a card to set up billing. New accounts get a free trial ($300 credit for 90 days). The Always Free server you'll create keeps working after the trial, **but** when the trial ends, Google asks you to activate a full billing account. If you don't, the trial account closes and the server stops. Activating doesn't cost anything by itself. You only pay for usage above the free limits.
3. Create a project: click the project picker at the top, **New project**, name it `kitchen-bot`, **Create**, then select it.
4. Set a budget alert: menu ☰ › **Billing** › **Budgets & alerts** › **Create budget**.
   - Name: `Kitchen bot £0`
   - Scope: this project
   - Amount: **Specified amount, £1** (Google won't accept £0)
   - Alert thresholds: 1%, 50%, 100%, with email alerts to you
   - **Finish**

   A budget only *warns* you. It doesn't stop spending. If you ever get an alert email, look at **Billing › Reports** to see what's costing money.

### 3b. Service account (lets the bot edit the sheet)

1. Menu ☰ › **APIs & Services** › **Library**. Search for **Google Sheets API** and click **Enable**.
2. Menu ☰ › **IAM & Admin** › **Service accounts** › **Create service account**.
   - Name: `kitchen-bot`. Click **Create and continue**.
   - Skip the roles step (it needs none). Click **Done**.
3. Click the new service account › **Keys** tab › **Add key** › **Create new key** › **JSON** › **Create**. A `.json` file downloads. Keep it private: it's the bot's password for the sheet.
4. Open the JSON file in a text editor and copy the `client_email` (it looks like `kitchen-bot@kitchen-bot-123456.iam.gserviceaccount.com`).
5. Open the sheet **Meal plan and shopping list**, click **Share**, paste that email, choose **Editor**, untick "Notify people" and click **Share**.

### 3c. The free server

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

## 4. Cloudflare (reads the fridge-note photos)

1. Sign up for free at https://dash.cloudflare.com/sign-up. You don't need a domain.
2. Find your **Account ID**: on the dashboard home, click the **⋯** next to your account name and choose **Copy account ID**. It's also shown in the right-hand column of **Workers & Pages** overview. Save it somewhere.
3. Create an API token: click your profile icon › **My Profile** › **API Tokens** › **Create Token**. Use the **Workers AI** template, then **Continue to summary** › **Create Token**. Copy the token. Cloudflare only shows it once.

The free plan gives 10,000 "neurons" a day. One photo uses well under 100, so you'd need to send more than 100 photos a day to hit the limit. If you ever did, photo reading would stop until midnight UTC (typing items still works). You'd never be charged on the free plan.

The default model is Meta's **Llama 3.2 11B Vision**. The first time it's used, the bot automatically accepts Meta's licence for it on your Cloudflare account.

## 5. Put the bot on the server

### 5a. Connect to the server

In **Compute Engine › VM instances**, click **SSH** next to `kitchen-bot`. A terminal opens in your browser. Paste each block below into it and press Enter.

### 5b. Install Node.js, git and a swap file

The server only has 1 GB of memory, so add 1 GB of swap first:

```bash
sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
node --version   # should print v22.something
```

### 5c. Make a user for the bot and get the code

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

### 5d. Upload the service-account key

In the SSH window, click **Upload file** (the ⬆ button at the top) and choose the JSON key from step 3b. It uploads to your own home folder, so move it to the bot's folder. Type `exit` to get back to your own user first:

```bash
exit
sudo mv ~/*.json /home/kitchen/kitchen-bot/service-account.json
sudo chown kitchen:kitchen /home/kitchen/kitchen-bot/service-account.json
sudo chmod 600 /home/kitchen/kitchen-bot/service-account.json
sudo -iu kitchen
cd kitchen-bot
```

### 5e. Fill in the settings

```bash
nano .env
```

Change these lines (use the arrow keys to move around):

- `BOT_NUMBER`: the giffgaff number, digits only, starting 44 (e.g. `447700900123`)
- `CF_ACCOUNT_ID`: your Cloudflare account ID
- `CF_API_TOKEN`: your Cloudflare token

Leave `SHEET_ID` and `GOOGLE_APPLICATION_CREDENTIALS` as they are. Save with **Ctrl+O**, **Enter**, then exit with **Ctrl+X**.

### 5f. Check the sheet and photo reading

```bash
npm run check
```

You should see `✓ Sheet "Meal plan and shopping list"…`. This also adds the **Next Shop** and **History** tabs to the sheet. If you get a permission error, the sheet isn't shared with the service account's email (step 3b.5).

To test photo reading, upload a photo of a handwritten list (the **Upload file** button again, then `sudo mv ~/photo.jpg /home/kitchen/` from your own user), and run:

```bash
npm run check -- ~/photo.jpg
```

### 5g. Link WhatsApp

```bash
npm run pair
```

After a few seconds it prints a code like `ABCD-EFGH`. On the **bot phone**, open WhatsApp Business › **Settings** (or ⋮) › **Linked devices** › **Link a device** › **Link with phone number instead**, and type the code.

When the terminal says `Connected to WhatsApp` and `Listening only in "Kitchen"`, press **Ctrl+C** to stop it. (If it says it's not in a group called Kitchen, check step 2.)

Prefer a QR code? Run `npm start` instead and scan it from **Link a device**.

The login is saved in the `auth` folder on the server, so you only do this once.

### 5h. Run it for good

```bash
exit
sudo cp /home/kitchen/kitchen-bot/deploy/kitchen-bot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kitchen-bot
sudo systemctl status kitchen-bot     # should say "active (running)"
```

Now say `help` in the Kitchen group. The bot should reply within a few seconds.

To see what it's doing: `sudo journalctl -u kitchen-bot -f` (Ctrl+C to stop watching).

## 6. Option: a Raspberry Pi at home (instead of Google Cloud)

The SIM stays in the phone with WhatsApp Business. The Pi only runs the bot, over your home Wi-Fi.

**What you need:** a Raspberry Pi (a Zero 2 W is plenty; a Pi 4 or 5 also works), a microSD card of 16 GB or more, and a power supply that suits that Pi. If you buy a Zero 2 W, you don't need the version "with header".

### 6a. Set up the SD card

1. On your computer, install **Raspberry Pi Imager** from https://www.raspberrypi.com/software/.
2. Choose your Pi model, then **Raspberry Pi OS (other)** › **Raspberry Pi OS Lite (64-bit)**, then your SD card.
3. When it asks about OS customisation, click **Edit settings**:
   - Hostname: `kitchen-bot`
   - Username: `kitchen`, plus a password you'll remember
   - Wi-Fi: your network name and password, country **GB**
   - Time zone **Europe/London**
   - **Services** tab: tick **Enable SSH** (use password authentication)
4. Write the card, put it in the Pi and plug the Pi in. Give it about 5 minutes on first boot.

### 6b. Connect to the Pi

Open **Terminal** (Mac) or **PowerShell** (Windows) on your computer and run:

```bash
ssh kitchen@kitchen-bot.local
```

Type `yes` if it asks about trusting the host, then your Pi password. If `kitchen-bot.local` isn't found, look up the Pi's IP address on your router's device list and use `ssh kitchen@<that address>`.

### 6c. Install Node.js and git, and check swap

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

### 6d. Get the code

You're already logged in as the `kitchen` user, so there's no extra user to make:

```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519
cat ~/.ssh/id_ed25519.pub
```

Add that key to GitHub as a read-only deploy key, as in step 5c. Then:

```bash
git clone git@github.com:rickya100/kitchen-bot.git
cd kitchen-bot
npm ci --omit=dev      # takes a few minutes on a Zero
cp .env.example .env
```

### 6e. Copy the service-account key over

In a **second** Terminal/PowerShell window on your computer (not the Pi), run this, changing the file name to match your download:

```bash
scp ~/Downloads/kitchen-bot-xxxxxx.json kitchen@kitchen-bot.local:kitchen-bot/service-account.json
```

Back on the Pi: `chmod 600 ~/kitchen-bot/service-account.json`

### 6f. Settings, checks and linking

Do steps **5e, 5f and 5g** exactly as written, in the `~/kitchen-bot` folder on the Pi.

On a **Zero 2 W**, lower the bot's memory limit before installing the service:

```bash
sed -i 's/max-old-space-size=384/max-old-space-size=256/' deploy/kitchen-bot.service
```

Then install it as a service (the same as 5h, without the `exit`):

```bash
sudo cp ~/kitchen-bot/deploy/kitchen-bot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kitchen-bot
sudo systemctl status kitchen-bot
```

It starts by itself whenever the Pi powers up, for example after a power cut.

### 6g. Looking after the Pi

- Keep it plugged in somewhere with good Wi-Fi (or an Ethernet cable on a Pi 4/5).
- Every month or two: `sudo apt-get update && sudo apt-get -y upgrade`.
- If the SD card dies, the only files you can't download again are `.env` and `service-account.json`. Keep copies on your computer: `scp kitchen@kitchen-bot.local:kitchen-bot/{.env,service-account.json} ~/Documents/`. Rebuilding is just this section again, plus relinking WhatsApp (two minutes with `npm run pair`).

---

## Using it

In the Kitchen group:

| Say | What happens |
|---|---|
| *(photo of the fridge note)* | "Got it: 1. Milk 2. Eggs … right?" Reply **yes**, or fix it first: `3 butter`, `drop 2`, `also cheese`, or `no` to cancel |
| `add milk, 2 tins tomatoes, 500g mince` | Adds to the list. Same items add up |
| `remove milk` or `remove 3` | Takes it off |
| `list` | Shows the numbered list |
| `recipes` | Shows recipe IDs from the sheet |
| `this week R003 R007` | Adds those recipes' ingredients (names work too: `this week chilli`) |
| `shop` | Says the list is ready |
| `done` | After the shop: saves the list to History and clears it |
| `help` | Shows the commands |

Anything else you two say in the group is ignored.

**Doing the shop:** when the bot says the list is ready, open the Claude project and say **"fill the Tesco basket from Next Shop"**. Claude adds everything to your Tesco basket in the built-in browser, and you check out and pay yourself. Then say `done` in the group.

The list lives in the **Next Shop** tab of the sheet, so you can also edit it there.

## Keeping it running

- **Open WhatsApp Business on the bot phone at least once a week.** WhatsApp logs out linked devices if the main phone hasn't been online for about 14 days. The phone just needs to be switched on with signal or Wi-Fi now and then.
- **Use the giffgaff SIM every few months** (send a text or make a short call). giffgaff can take back numbers that haven't been used for a long time, and losing the number means losing the bot's WhatsApp account. Check giffgaff's current rules for how long that is.
- **If the bot stops replying:** run `sudo journalctl -u kitchen-bot -n 50` on the server. If it says "Logged out by WhatsApp", link it again:
  ```bash
  sudo systemctl stop kitchen-bot
  sudo -iu kitchen
  cd kitchen-bot && rm -rf auth && npm run pair
  # link on the phone, Ctrl+C when connected, then:
  exit
  sudo systemctl start kitchen-bot
  ```
- **Updating the code** after a change on GitHub:
  ```bash
  sudo -iu kitchen bash -c 'cd kitchen-bot && git pull && npm ci --omit=dev'
  sudo systemctl restart kitchen-bot
  ```

## What it costs

| Thing | Cost | Notes |
|---|---|---|
| Raspberry Pi (instead of Google Cloud) | One-off: from about £14 for a Zero 2 W board, plus SD card and power supply | A couple of watts, so electricity is pennies a month |
| Google Cloud e2-micro | £0 | Always Free: one e2-micro a month in us-west1, us-central1 or us-east1, 30 GB standard disk, 1 GB outbound data a month (the bot uses a small fraction of that). The external IP is the one thing to check (see 3c) |
| Cloudflare Workers AI | £0 | 10,000 neurons a day on the free plan, and no overage charges on the free plan |
| Google Sheets API | £0 | |
| giffgaff | Your first top-up | Plus keeping the number active |

Checked against Google's and Cloudflare's own pages on 28 November 2026. Google says it gives 30 days' notice before changing the free tier.

## Switching the photo model

Photo reading is behind a small interface, so you can swap providers by changing `.env` and restarting:

- Another Cloudflare model: set `VISION_MODEL`, e.g. `@cf/meta/llama-4-scout-17b-16e-instruct`.
- Any OpenAI-compatible API with vision (Google Gemini's free tier, OpenRouter, a local Ollama): set `VISION_PROVIDER=openai` plus `VISION_BASE_URL`, `VISION_API_KEY` and `VISION_MODEL`. There's an example in `.env.example`.
- `VISION_PROVIDER=none` switches photo reading off.
