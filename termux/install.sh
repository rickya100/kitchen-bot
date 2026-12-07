#!/usr/bin/env bash
# Kitchen bot: one-command install on an Android phone in Termux.
#
#   bash ~/kitchen-bot/termux/install.sh
#
# Safe to run again: it only does what's still missing. It:
#   1. installs Node.js and git from Termux's packages
#   2. installs the bot's code libraries (npm ci)
#   3. fills in .env (asks for anything missing)
#   4. copies the Google service-account key from Downloads
#   5. installs the "kb" command and the start-on-boot script
#   6. checks the sheet and photo reading
#
# Settings can also come from the environment (handy when run from a computer
# over adb/ssh): BOT_NUMBER, CF_ACCOUNT_ID, CF_API_TOKEN, KEY_FILE.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"
PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
DOWNLOADS=""
for d in "$HOME/storage/downloads" /sdcard/Download /storage/emulated/0/Download; do
  if [ -d "$d" ] && ls "$d" >/dev/null 2>&1; then DOWNLOADS="$d"; break; fi
done

say()  { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!!  %s\033[0m\n' "$*"; }
ask()  { # ask VAR "question" ; leaves VAR alone if already set or no keyboard
  local var="$1" q="$2" ans
  [ -n "${!var:-}" ] && return 0
  if [ -t 0 ]; then
    if [ "${3:-}" = secret ]; then read -r -s -p "$q (it won't show as you paste) " ans; echo; else read -r -p "$q " ans; fi
    printf -v "$var" '%s' "$ans"
  fi
}
# Set KEY=VALUE in .env, replacing an existing line or adding one.
set_env() {
  KEY="$1" VAL="$2" awk 'BEGIN{k=ENVIRON["KEY"]; v=ENVIRON["VAL"]}
    $0 ~ "^"k"=" {print k"="v; done=1; next} {print}
    END{if(!done) print k"="v}' .env > .env.tmp && mv .env.tmp .env
}
get_env() { grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- || true; }

# ---------------------------------------------------------------- 1. packages
if command -v pkg >/dev/null 2>&1; then
  say "Installing Node.js and git (a few minutes the first time)"
  pkg update -y -o Dpkg::Options::=--force-confnew
  pkg upgrade -y -o Dpkg::Options::=--force-confnew
  pkg install -y nodejs-lts git openssh nano
else
  warn "Not running in Termux (no pkg command), skipping package install."
fi
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<20 || (a===20 && b<12)) { console.error("Node.js "+process.versions.node+" is too old (need 20.12 or newer)"); process.exit(1) }'
echo "Node.js $(node --version), $(uname -m)"

# ----------------------------------------------------------- 2. npm packages
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  say "Installing the bot's libraries"
  npm ci --omit=dev --no-audit --no-fund
fi

# ------------------------------------------------------------------- 3. .env
[ -f .env ] || cp .env.example .env
if [ -n "$DOWNLOADS" ] && [ -f "$DOWNLOADS/kitchen-bot.env" ] && [ -z "$(get_env CF_API_TOKEN)" ]; then
  say "Using settings from $DOWNLOADS/kitchen-bot.env"
  cp "$DOWNLOADS/kitchen-bot.env" .env
fi
set_env GOOGLE_APPLICATION_CREDENTIALS "$DIR/service-account.json"

current_number="$(get_env BOT_NUMBER)"
if [ -z "${BOT_NUMBER:-}" ] && { [ -z "$current_number" ] || [ "$current_number" = 447700900123 ]; }; then
  say "Settings"
  ask BOT_NUMBER "The bot's giffgaff number, starting 44 (e.g. 447700900123):"
fi
[ -n "${BOT_NUMBER:-}" ] && set_env BOT_NUMBER "$(printf '%s' "$BOT_NUMBER" | tr -cd 0-9 | sed 's/^0/44/')"
if [ -z "$(get_env CF_ACCOUNT_ID)" ]; then ask CF_ACCOUNT_ID "Cloudflare account ID (long-press to paste):"; fi
[ -n "${CF_ACCOUNT_ID:-}" ] && set_env CF_ACCOUNT_ID "$(printf '%s' "$CF_ACCOUNT_ID" | tr -d '[:space:]')"
if [ -z "$(get_env CF_API_TOKEN)" ]; then ask CF_API_TOKEN "Cloudflare API token (long-press to paste):" secret; fi
[ -n "${CF_API_TOKEN:-}" ] && set_env CF_API_TOKEN "$(printf '%s' "$CF_API_TOKEN" | tr -d '[:space:]')"
chmod 600 .env

# --------------------------------------------------- 4. service-account key
if [ ! -s service-account.json ]; then
  if [ -z "${KEY_FILE:-}" ] && [ -n "$DOWNLOADS" ]; then
    # newest .json in Downloads that is a Google service-account key
    KEY_FILE="$(grep -l '"service_account"' "$DOWNLOADS"/*.json 2>/dev/null | xargs -r ls -t 2>/dev/null | head -1 || true)"
  fi
  if [ -n "${KEY_FILE:-}" ] && [ -f "$KEY_FILE" ]; then
    cp "$KEY_FILE" service-account.json
    say "Copied the Google key from $KEY_FILE"
  fi
fi
[ -f service-account.json ] && chmod 600 service-account.json

# ------------------------------------------- 5. kb command and boot script
say "Installing the kb command and start-on-boot"
if [ -d "$PREFIX/bin" ]; then
  printf '#!%s/bin/bash\nexec bash "%s/termux/kb" "$@"\n' "$PREFIX" "$DIR" > "$PREFIX/bin/kb"
  chmod 755 "$PREFIX/bin/kb"
fi
mkdir -p "$HOME/.termux/boot"
sed "s#@DIR@#$DIR#g; s#@PREFIX@#$PREFIX#g" termux/boot.sh > "$HOME/.termux/boot/kitchen-bot"
chmod 755 "$HOME/.termux/boot/kitchen-bot"

# ----------------------------------------------------------------- 6. checks
missing=()
[ -s service-account.json ] || missing+=("the Google key: put the .json file from Google Cloud in Downloads and run this again")
[ -n "$(get_env CF_API_TOKEN)" ] || missing+=("the Cloudflare token (photo reading): run  kb settings")
n="$(get_env BOT_NUMBER)"; { [ -n "$n" ] && [ "$n" != 447700900123 ]; } || missing+=("the bot's phone number: run  kb settings")

if [ -s service-account.json ]; then
  say "Checking the Google Sheet and photo reading"
  if node scripts/check.js; then ok=1; else ok=0; warn "The check failed. The message above says why; SETUP.md section 5 has fixes."; fi
fi

echo
if [ ${#missing[@]} -gt 0 ]; then
  warn "Still needed:"; for m in "${missing[@]}"; do echo "   - $m"; done
elif [ "${ok:-0}" = 1 ]; then
  if [ -f auth/creds.json ]; then
    say "All set. Starting the bot."; bash termux/kb restart
  else
    say "All set. Last step: link WhatsApp by typing   kb pair"
  fi
fi
