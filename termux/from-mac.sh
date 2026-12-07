#!/usr/bin/env bash
# Set the bot up on the Android phone from a Mac, over a USB cable.
#
#   bash termux/from-mac.sh
#
# Before running: on the phone, turn on Developer options and USB debugging
# (SETUP.md section 5, "From your Mac"), plug it in, and tap "Allow" on the
# "Allow USB debugging?" pop-up. The script then:
#   1. installs Termux and Termux:Boot on the phone
#   2. switches off battery limits that would stop the bot in the background
#   3. copies your settings and the Google key across, and installs everything
#   4. links WhatsApp (you type an 8-character code on the phone)
#
# Reads these if set, otherwise asks: BOT_NUMBER, CF_ACCOUNT_ID, CF_API_TOKEN,
# KEY_FILE (the Google service-account .json; default: newest one in ~/Downloads),
# TERMUX_APK and BOOT_APK (use these APK files instead of downloading).
# Works with macOS's built-in bash 3.2. Also works from Linux.
set -euo pipefail

REPO_SSH="git@github.com:rickya100/kitchen-bot.git"
REPO_DIR_ON_PHONE="kitchen-bot"           # i.e. ~/kitchen-bot inside Termux
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="${TMPDIR:-/tmp}/kitchen-bot-phone"; mkdir -p "$WORK"
SSH_KEY="$HOME/.ssh/kitchen_phone"
PORT=8022
DL=/sdcard/Download

say()  { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!!  %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31mXX  %s\033[0m\n' "$*"; exit 1; }
ask()  { # ask VAR "question" [secret]  (skips if already set; "secret" hides what's typed)
  eval "local cur=\${$1:-}"
  if [ -z "$cur" ]; then
    [ -t 0 ] || die "$1 is not set and there's no keyboard to ask on."
    local ans
    if [ "${3:-}" = secret ]; then read -r -s -p "$2 (it won't show as you paste) " ans; echo; else read -r -p "$2 " ans; fi
    eval "$1=\$ans"
  fi
}
a()    { adb shell "$@" 2>/dev/null | tr -d '\r'; }
TTY=-T; [ -t 0 ] && [ -t 1 ] && TTY=-t     # interactive terminal, or run by a script/Claude
# phone [ssh options] [command]: ssh options must come before the host, the command after it.
phone(){
  local o=()
  while case "${1:-}" in -o) o+=("$1" "$2"); shift 2 ;; -?*) o+=("$1"); shift ;; *) false ;; esac; do :; done
  ssh -i "$SSH_KEY" -p "$PORT" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR ${o[@]+"${o[@]}"} localhost "$@"
}

# ----------------------------------------------------------------- adb
say "Looking for the phone"
if ! command -v adb >/dev/null; then
  if command -v brew >/dev/null; then brew install --cask android-platform-tools
  else die "adb isn't installed. Install Homebrew (https://brew.sh) then run: brew install --cask android-platform-tools"; fi
fi
adb start-server >/dev/null
for i in $(seq 1 60); do
  state="$(adb get-state 2>/dev/null || true)"
  [ "$state" = device ] && break
  if [ "$i" = 1 ]; then echo "Waiting for the phone... (plug it in, unlock it, and tap Allow on \"Allow USB debugging?\")"; fi
  sleep 2
done
[ "$(adb get-state 2>/dev/null || true)" = device ] || die "No phone found. Check the cable, USB debugging, and the Allow pop-up. 'adb devices' shows what's connected."
echo "Found: $(a getprop ro.product.model), Android $(a getprop ro.build.version.release), $(a getprop ro.product.cpu.abi)"
sdk="$(a getprop ro.build.version.sdk)"

# ---------------------------------------------------- 1. Termux + Termux:Boot
latest_apk() { # repo, grep pattern -> download URL of the newest matching asset
  curl -fsSL "https://api.github.com/repos/$1/releases/latest" \
    | grep -o '"browser_download_url": *"[^"]*"' | cut -d'"' -f4 | grep -E "$2" | head -1
}
install_app() { # package, repo, pattern, override-file
  if a pm list packages "$1" | grep -qx "package:$1"; then echo "$1 is already installed."; return; fi
  local apk="$4"
  if [ -z "$apk" ]; then
    local url; url="$(latest_apk "$2" "$3" || true)"
    [ -n "$url" ] || die "Couldn't find the $1 download on github.com/$2/releases. Download the APK yourself and run again with ${5}=/path/to/file.apk"
    apk="$WORK/$(basename "$url")"
    echo "Downloading $(basename "$url")"
    curl -fsSL -o "$apk" "$url"
  fi
  adb install -r "$apk" || die "Installing $1 failed. If it's already on the phone from the Play Store, uninstall it first (Termux and Termux:Boot must come from the same place)."
}
say "Installing Termux and Termux:Boot"
# Both from Termux's GitHub releases, so they're signed with the same key (they must match).
install_app com.termux      termux/termux-app  'universal\.apk$' "${TERMUX_APK:-}" TERMUX_APK
install_app com.termux.boot termux/termux-boot '\.apk$'           "${BOOT_APK:-}"   BOOT_APK

# --------------------------------------------------- 2. permissions + battery
say "Allowing Termux to run in the background"
for p in android.permission.READ_EXTERNAL_STORAGE android.permission.WRITE_EXTERNAL_STORAGE; do a pm grant com.termux "$p" || true; done
[ "${sdk:-0}" -ge 33 ] && a pm grant com.termux android.permission.POST_NOTIFICATIONS || true
for pkg in com.termux com.termux.boot; do
  a dumpsys deviceidle whitelist +$pkg >/dev/null || true          # no battery optimisation
  a cmd appops set $pkg RUN_ANY_IN_BACKGROUND allow || true
  a cmd appops set $pkg RUN_IN_BACKGROUND allow || true
done
if [ "${sdk:-0}" -ge 31 ]; then                                      # Android 12+: "phantom process killer"
  a device_config set_sync_disabled_for_tests persistent || true
  a device_config put activity_manager max_phantom_processes 2147483647 || true
  a settings put global settings_enable_monitor_phantom_procs false || true
fi

# ------------------------------------------------------ settings and the key
say "Settings"
if [ -z "${KEY_FILE:-}" ]; then
  KEY_FILE="$(grep -l '"service_account"' "$HOME"/Downloads/*.json 2>/dev/null | xargs ls -t 2>/dev/null | head -1 || true)"
fi
[ -n "${KEY_FILE:-}" ] && [ -f "$KEY_FILE" ] || die "Couldn't find the Google service-account key (.json) in ~/Downloads. Download it (SETUP.md 3b) or run with KEY_FILE=/path/to/key.json"
echo "Google key: $KEY_FILE"
ask BOT_NUMBER    "The bot's giffgaff number, starting 44 (e.g. 447700900123):"
ask CF_ACCOUNT_ID "Cloudflare account ID:"
ask CF_API_TOKEN  "Cloudflare API token:" secret
BOT_NUMBER="$(printf '%s' "$BOT_NUMBER" | tr -cd 0-9 | sed 's/^0/44/')"
sed -e "s|^BOT_NUMBER=.*|BOT_NUMBER=$BOT_NUMBER|" \
    -e "s|^CF_ACCOUNT_ID=.*|CF_ACCOUNT_ID=$(printf '%s' "$CF_ACCOUNT_ID" | tr -d '[:space:]')|" \
    -e "s|^CF_API_TOKEN=.*|CF_API_TOKEN=$(printf '%s' "$CF_API_TOKEN" | tr -d '[:space:]')|" \
    "$HERE/.env.example" > "$WORK/kitchen-bot.env"

[ -f "$SSH_KEY" ] || ssh-keygen -q -t ed25519 -N "" -C "mac-to-kitchen-phone" -f "$SSH_KEY"

cat > "$WORK/kb-bootstrap.sh" <<'BOOT'
# Typed into Termux by from-mac.sh: lets the Mac log in over the USB cable.
touch /sdcard/Download/kb-started
yes | pkg update -y -o Dpkg::Options::=--force-confnew
pkg upgrade -y -o Dpkg::Options::=--force-confnew
pkg install -y openssh git
mkdir -p ~/.ssh && chmod 700 ~/.ssh
cat /sdcard/Download/kb-mac.pub >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys
[ -f ~/.ssh/id_ed25519 ] || ssh-keygen -q -t ed25519 -N "" -C kitchen-phone -f ~/.ssh/id_ed25519
mkdir -p ~/.termux/boot
printf '#!/data/data/com.termux/files/usr/bin/sh\nsshd\n' > ~/.termux/boot/00-sshd && chmod 755 ~/.termux/boot/00-sshd
sshd
touch /sdcard/Download/kb-ready
echo; echo "Done here. Carry on on the Mac."
BOOT
a rm -f $DL/kb-started $DL/kb-ready
adb push "$WORK/kb-bootstrap.sh" "$DL/kb-bootstrap.sh" >/dev/null
adb push "$SSH_KEY.pub" "$DL/kb-mac.pub" >/dev/null

# ---------------------------------------------------------- 3. start Termux
if [ "$(phone -o ConnectTimeout=3 echo ok 2>/dev/null || true)" != ok ]; then
  adb forward tcp:$PORT tcp:$PORT >/dev/null
fi
if [ "$(phone -o ConnectTimeout=3 echo ok 2>/dev/null || true)" != ok ]; then
  say "Starting Termux on the phone (keep the phone unlocked)"
  a monkey -p com.termux.boot -c android.intent.category.LAUNCHER 1 >/dev/null || true   # open once so it runs at boot
  sleep 2
  a input keyevent KEYCODE_WAKEUP || true
  a am start -n com.termux/.app.TermuxActivity >/dev/null
  echo "Termux sets itself up the first time it opens. Waiting 40s..."
  sleep 40
  for try in 1 2 3; do
    a am start -n com.termux/.app.TermuxActivity >/dev/null
    sleep 2
    a input text "bash%s$DL/kb-bootstrap.sh"
    a input keyevent KEYCODE_ENTER
    sleep 15
    a ls $DL/kb-started | grep -q kb-started && break
    warn "Termux didn't pick up the command yet (try $try of 3)."
    [ "$try" = 2 ] && echo "If the phone shows a pop-up, tap Allow. Make sure Termux is on screen."
    sleep 10
  done
  a ls $DL/kb-started | grep -q kb-started || die "Couldn't type into Termux. Open Termux on the phone, type:  bash $DL/kb-bootstrap.sh  then run this script again."
  echo "Termux is installing its tools (a few minutes; you can watch on the phone)..."
  for i in $(seq 1 120); do a ls $DL/kb-ready | grep -q kb-ready && break; sleep 5; done
  a ls $DL/kb-ready | grep -q kb-ready || die "Termux's setup didn't finish. Look at the Termux screen for an error."
  adb forward tcp:$PORT tcp:$PORT >/dev/null
  sleep 2
fi
[ "$(phone -o ConnectTimeout=5 echo ok 2>/dev/null || true)" = ok ] || die "Couldn't log in to Termux over the cable. In Termux, type  sshd  and run this script again."
echo "Connected to Termux over the cable."

# --------------------------------------------- GitHub access for the phone
say "Giving the phone read-only access to the code on GitHub"
phone_key="$(phone cat .ssh/id_ed25519.pub)"
if phone "GIT_SSH_COMMAND='ssh -o StrictHostKeyChecking=accept-new' git ls-remote $REPO_SSH HEAD" >/dev/null 2>&1; then
  echo "Already has access."
else
  added=0
  if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
    gh api "repos/rickya100/kitchen-bot/keys" -f title="Kitchen phone (A12)" -f key="$phone_key" -F read_only=true >/dev/null && added=1 || true
  fi
  if [ "$added" = 0 ]; then
    echo "Add this as a deploy key: github.com/rickya100/kitchen-bot > Settings > Deploy keys > Add deploy key."
    echo "Title: Kitchen phone. Leave \"Allow write access\" unticked."
    echo; echo "$phone_key"; echo
    printf '%s' "$phone_key" | pbcopy 2>/dev/null && echo "(It's on your clipboard.)" || true
    [ -t 0 ] && read -r -p "Press Enter once it's added... " _ || die "Add the deploy key above, then run this again."
  fi
fi

# ------------------------------------------------- copy code, settings, key
say "Getting the code onto the phone"
phone "if [ -d $REPO_DIR_ON_PHONE/.git ]; then cd $REPO_DIR_ON_PHONE && git pull --ff-only; else GIT_SSH_COMMAND='ssh -o StrictHostKeyChecking=accept-new' git clone $REPO_SSH $REPO_DIR_ON_PHONE; fi"
if [ -n "${BRANCH:-}" ]; then phone "cd $REPO_DIR_ON_PHONE && git fetch origin $BRANCH && git checkout $BRANCH"; fi
phone "test -s $REPO_DIR_ON_PHONE/service-account.json" || phone "cat > $REPO_DIR_ON_PHONE/service-account.json && chmod 600 $REPO_DIR_ON_PHONE/service-account.json" < "$KEY_FILE"
phone "test -f $REPO_DIR_ON_PHONE/.env" || phone "cat > $REPO_DIR_ON_PHONE/.env && chmod 600 $REPO_DIR_ON_PHONE/.env" < "$WORK/kitchen-bot.env"
a rm -f $DL/kb-bootstrap.sh $DL/kb-mac.pub $DL/kb-started $DL/kb-ready
rm -f "$WORK/kitchen-bot.env"

say "Installing (a few minutes)"
phone $TTY "bash $REPO_DIR_ON_PHONE/termux/install.sh"

# ------------------------------------------------------------ 4. WhatsApp
if phone "test -f $REPO_DIR_ON_PHONE/auth/creds.json"; then
  say "WhatsApp is already linked."; phone "bash $REPO_DIR_ON_PHONE/termux/kb restart"
else
  say "Link WhatsApp"
  echo "A code like ABCD-EFGH appears below. On the phone: WhatsApp Business > ⋮ > Linked devices >"
  echo "Link a device > \"Link with phone number instead\", then type the code."
  phone $TTY "bash $REPO_DIR_ON_PHONE/termux/kb pair"
fi

say "Done"
phone "bash $REPO_DIR_ON_PHONE/termux/kb status" || true
cat <<'NEXT'

Three things to tap on the phone (SETUP.md 5d has pictures in words):
  1. Settings > Apps > Termux > Battery > Unrestricted. Same for Termux:Boot.
  2. Settings > Battery > Background usage limits: turn off "Put unused apps to sleep".
  3. Settings > Battery > More battery settings > Protect battery: on (it's plugged in all the time).
Then say "help" in the Kitchen group. You can unplug the phone.
NEXT
