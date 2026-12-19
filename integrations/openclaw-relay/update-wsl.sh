#!/usr/bin/env bash
set -euo pipefail
umask 077
export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"

unit=openclaw-gateway.service
relay="$HOME/.local/share/paisay-dou-relay"
[[ -f "$relay/index.js" && -f "$HOME/.config/paisay-dou/relay.env" ]] || {
  echo 'Could not find the existing Paisay Dou relay and settings for this Windows installation.'
  exit 1
}

stage="$(mktemp -d "$(dirname "$relay")/paisay-relay-update.XXXXXX")"
stopped=false
cleanup() {
  if "$stopped"; then systemctl --user start "$unit" || true; fi
  rm -rf -- "$stage"
}
trap cleanup EXIT

tar -xz -C "$stage"
files=(index.js inbound.js queue.js worker.js reminder.js package.json openclaw.plugin.json)
for file in "${files[@]}"; do
  test -s "$stage/$file"
done
node --input-type=module -e 'const {default: plugin} = await import(process.argv[1]); if (plugin.id !== "paisay-dou-relay") process.exit(1)' "$stage/index.js"

# Keep the Gateway from loading a partially copied update.
systemctl --user stop "$unit"
stopped=true
for file in "${files[@]}"; do
  mv -- "$stage/$file" "$relay/$file"
done
systemctl --user start "$unit"
stopped=false
echo 'Paisay Dou relay updated. Run the OpenClaw channel status check to confirm WhatsApp is connected.'
