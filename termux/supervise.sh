#!/usr/bin/env bash
# Keeps the bot running: restarts it whenever it stops, waiting longer if it
# keeps failing straight away (e.g. no Wi-Fi yet). Stops for good only when
# the bot says a person is needed (exit 2 = settings, 3 = logged out).
# Started and stopped by "kb start" / "kb stop"; don't run it by hand.
set -u
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR" || exit 1
mkdir -p logs run
LOG=logs/bot.log
echo $$ > run/supervisor.pid
rm -f run/needs-you

stamp() { echo "$(date '+%Y-%m-%d %H:%M:%S') supervisor: $*" >> "$LOG"; }
child=0
shutdown() {
  [ "$child" -ne 0 ] && kill -TERM "$child" 2>/dev/null && wait "$child" 2>/dev/null
  stamp "stopped"
  rm -f run/supervisor.pid
  exit 0
}
trap shutdown TERM INT

fails=0
while true; do
  # keep the log small: one 1 MB file plus one older one
  if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 1048576 ]; then mv -f "$LOG" "$LOG.old"; fi

  stamp "starting the bot"
  started=$(date +%s)
  NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=384}" node src/index.js >> "$LOG" 2>&1 &
  child=$!
  wait "$child"; code=$?
  child=0
  stamp "bot stopped (exit code $code)"

  case "$code" in
    2) echo "Settings are missing. Run: kb settings" > run/needs-you ;;
    3) echo "WhatsApp logged the bot out. Run: kb pair" > run/needs-you ;;
  esac
  if [ -f run/needs-you ]; then
    stamp "$(cat run/needs-you)"
    rm -f run/supervisor.pid
    exit "$code"
  fi

  # ran for a while = a one-off; failed fast = back off (10s, 20s, 40s ... 5 min)
  if [ $(( $(date +%s) - started )) -ge 120 ]; then fails=0; else fails=$((fails + 1)); fi
  if [ "$fails" -eq 0 ]; then delay=5
  else delay=$(( 10 * (1 << (fails > 6 ? 5 : fails - 1)) )); [ "$delay" -gt 300 ] && delay=300; fi
  stamp "restarting in ${delay}s"
  sleep "$delay" & child=$!
  wait "$child"; child=0
done
