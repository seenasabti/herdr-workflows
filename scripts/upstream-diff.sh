#!/bin/sh
# Show how each companion mod differs from the Herdr built-in it was cloned
# from (see cloned_from in its mod.json). Run after upgrading Herdr Desktop to
# see which upstream changes to port. Files that exist only in the fork, such
# as colors.js, are listed rather than shown.
set -u
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
root=$(cd "$(dirname "$0")/.." && pwd)
for name in tabs agents pane; do
  upstream="$home/mods/$name"
  if [ ! -d "$upstream" ]; then echo "Skipping $name: $upstream not found." >&2; continue; fi
  echo "== $name → herdr-workflows-$name"
  diff -ru -x gpui-kit.d.ts -x mod.json -x jsconfig.json "$upstream" "$root/mods/herdr-workflows-$name"
done
exit 0
