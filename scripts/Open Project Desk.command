#!/usr/bin/env bash
# Open the real first-run experience with its own local database and port.
# The normal desktop install also exposes Connect a project on Home.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
project_root="$PWD"
desk_state="${XDG_DATA_HOME:-$HOME/Library/Application Support}/Crossthreads Project Desk"
mkdir -p "$desk_state"
export CROSSTHREADS_ADDR=127.0.0.1:48735
export CROSSTHREADS_LOCAL_KEY_FILE="$desk_state/local.key"
export CROSSTHREADS_PHONE_CONFIG="$desk_state/phone.json"
export CROSSTHREADS_FED_CONFIG="$desk_state/devices.json"
export CROSSTHREADS_DB="$desk_state/project-desk.db"
# Terminal.app may start without the PATH used by a development shell.
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$HOME/.local/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
cargo build --locked -p ct-daemon -p ct-cli -p ct-mcp
if [[ ! -d ui/node_modules ]]; then npm --prefix ui ci; fi
npm --prefix ui run build

if "$project_root/target/debug/crossthreads" open --print >/dev/null 2>&1; then
  exec "$project_root/target/debug/crossthreads" open
fi
( "$project_root/target/debug/crossthreads" open --wait ) &
echo "Opening Project Desk. Leave this window open while using the app."
exec "$project_root/target/debug/crossthreadsd" --no-auto-index --http 127.0.0.1:48736 --ui "$project_root/ui/dist"
