#!/usr/bin/env bash
# Gets the latest code from GitHub. Used by "kb update" and by the supervisor's
# auto-update. Doesn't stop or start the bot; the caller does that.
#   update.sh          pull whatever is new (installs packages if they changed)
#   update.sh --auto   same, but leave a package change for a person (kb update),
#                      because a half-finished install would break the bot
# Exit: 0 updated, 10 already up to date, 11 needs "kb update", 1 failed.
set -u
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR" || exit 1
auto=0; [ "${1:-}" = --auto ] && auto=1

git fetch -q origin || { echo "Couldn't reach GitHub."; exit 1; }
up="$(git rev-parse '@{u}')" || exit 1
[ "$(git rev-parse HEAD)" = "$up" ] && { echo "Already up to date."; exit 10; }

if [ "$auto" = 1 ] && [ "$(git rev-parse HEAD:package-lock.json)" != "$(git rev-parse "$up:package-lock.json")" ]; then
  echo "New version needs new packages: run kb update"
  exit 11
fi

old_lock="$(git rev-parse HEAD:package-lock.json 2>/dev/null || true)"
# Code edited by hand on the phone would block the update: put it aside (git stash).
# Settings live in .env (not tracked), so this never touches GROUP_NAME etc.
# --quiet HEAD also catches staged edits; -c gives git a name so stash works
# on a phone where none was ever set.
if ! git diff --quiet HEAD; then
  git -c user.name=kb -c user.email=kb@phone stash push -q -m "update $(date +%F)" \
    && echo "Put aside local code edits (see: git stash list)."
fi
if ! git merge -q --ff-only "$up"; then
  # Still blocked (e.g. a stray copy of a file GitHub now has): match GitHub exactly.
  # Ignored files (.env, auth/, logs/) are never touched by this.
  echo "Retrying by matching GitHub exactly..."
  git reset -q --hard "$up" || { echo "Update failed (see above). Nothing was changed."; exit 1; }
fi
if [ "$old_lock" != "$(git rev-parse HEAD:package-lock.json)" ]; then npm ci --omit=dev --no-audit --no-fund || exit 1; fi
# refresh the boot script in case it changed
PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
if [ -d "$HOME/.termux/boot" ]; then
  sed "s#@DIR@#$DIR#g; s#@PREFIX@#$PREFIX#g" termux/boot.sh > "$HOME/.termux/boot/kitchen-bot" 2>/dev/null || true
fi
echo "Now on: $(git log -1 --format='%h %s (%cd)' --date=short)"
