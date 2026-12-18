#!/usr/bin/env bash
# Runs the development build the way the desktop entry does. The entry
# points here so it never has to change: edit this file instead. See
# dev-desktop-entry.sh for why the sandbox is off.
app="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export SLANDR_INSTANCE="${SLANDR_INSTANCE:-http://localhost:5173}"
export ELECTRON_DISABLE_SANDBOX=1
# A trace for "it won't launch": who ran it, with what.
echo "$(date -Is) dev-launch.sh pid $$ ppid $PPID args: $*" >> "${XDG_RUNTIME_DIR:-/tmp}/slandr-dev-launch.log"
unset ELECTRON_RUN_AS_NODE
exec "$app/node_modules/.bin/electron" "$app" --no-sandbox "$@"
