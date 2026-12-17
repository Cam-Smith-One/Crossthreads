#!/usr/bin/env bash
# Install Kyutai's standalone macOS server on first use and keep it on loopback.
set -euo pipefail
umask 077
desk_voice="${XDG_DATA_HOME:-$HOME/Library/Application Support}/Crossthreads Project Desk/pocket-tts"
local_endpoint="http://127.0.0.1:18744"
if status="$(curl --noproxy '*' --max-time 2 --silent --fail "$local_endpoint/health")" && [[ "$status" == *healthy* ]]; then
  page="$(curl --noproxy '*' --max-time 2 --silent --fail "$local_endpoint/" || true)"
  if [[ "$page" == *"<title>Pocket TTS"* && "$page" == *"kyutai/tts-voices"* ]]; then
    echo "Pocket TTS is already running. Select Preview voice in Crossthreads to hear it."
    exit 0
  fi
fi
mkdir -p "$desk_voice"
if [[ ! -x "$desk_voice/pocket-tts" ]]; then
  case "$(uname -m)" in
    arm64) target=aarch64; checksum=ee9ca6c7c000ee72c5846e3a8ba01d08f56636d94a614d2259c3f12b8fd69afa ;;
    x86_64) target=x86_64; checksum=f04baa94d4fc47a689cc9f11ca2b0ba869dc002f9e78e15d387c6ecaeb1d654b ;;
    *) echo "Choose a macOS release for this CPU from Kyutai's Pocket TTS repository."; exit 1 ;;
  esac
  release="pocket-tts-3.3.0-${target}-apple-darwin"
  staging="$(mktemp -d "$desk_voice/install.XXXXXX")"
  trap 'rm -rf "$staging"' EXIT
  curl --fail --location --retry 2 --proto '=https' --proto-redir '=https' \
    "https://github.com/kyutai-labs/pocket-tts/releases/download/v4.0.1/${release}.tar.gz" -o "$staging/release.tgz"
  (cd "$staging" && echo "$checksum  release.tgz" | shasum -a 256 -c -)
  tar -xzf "$staging/release.tgz" -C "$staging" "$release/pocket-tts" "$release/LICENSE"
  chmod 700 "$staging/$release/pocket-tts"
  mv "$staging/$release/LICENSE" "$desk_voice/LICENSE"
  mv "$staging/$release/pocket-tts" "$desk_voice/pocket-tts"
  rm -rf "$staging"
  trap - EXIT
fi
export HF_HOME="$desk_voice/models"
echo "Starting local voice on this Mac. The first run downloads the speech model."
echo "Leave this window open during calls. Press Control-C to stop the voice server."
exec "$desk_voice/pocket-tts" serve --host 127.0.0.1 --port 18744
