#!/usr/bin/env bash
# Copy a single-use sign-in link for the browser where Project Desk is open.
set -euo pipefail
cd "$(dirname "$0")/.."
desk_state="${XDG_DATA_HOME:-$HOME/Library/Application Support}/Crossthreads Project Desk"
export CROSSTHREADS_ADDR=127.0.0.1:48735
export CROSSTHREADS_LOCAL_KEY_FILE="$desk_state/local.key"
if [[ ! -x target/debug/crossthreads ]]; then
  echo "Open Open Project Desk.command first to build and start the local app." >&2
  exit 1
fi
link=$(target/debug/crossthreads open --print | tail -n 1)
if [[ ! "$link" =~ ^http://127\.0\.0\.1:48736/login#[0-9a-f]{48}$ ]]; then
  echo "Could not get a sign-in link for this Project Desk. Open Open Project Desk.command and try again." >&2
  exit 1
fi
printf '%s' "$link" | pbcopy
echo "Sign-in link copied. Paste it into the Project Desk tab within 60 seconds."
