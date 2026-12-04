#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
unit=openclaw-gateway.service
export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"
# Input arrives through stdin only. Do not print the secret or put it in argv.
IFS= read -r endpoint
IFS= read -r secret
endpoint="${endpoint%$'\r'}"
secret="${secret%$'\r'}"
[[ "$secret" =~ ^[a-f0-9]{64}$ ]] || { echo 'A shared 64-character lowercase hex secret is required.'; exit 1; }
[[ "$endpoint" =~ ^https://[A-Za-z0-9.-]+/api/whatsapp/relay$ ]] || { echo 'Enter the deployed HTTPS relay URL.'; exit 1; }
# Verify the deployed backend before activating the plugin.
command -v openclaw >/dev/null
node --input-type=module -e "import {DatabaseSync} from 'node:sqlite'; new DatabaseSync(':memory:').close()"
systemctl --user is-active --quiet "$unit"
openclaw --version | grep -F '2026.12.1' >/dev/null
openclaw plugins inspect whatsapp --runtime --json | node -e '
let s="";process.stdin.on("data",x=>s+=x).on("end",()=>{
const p=JSON.parse(s),v=p.plugin??p;
if(v.id!=="whatsapp" || v.version!=="2026.12.1")throw Error("Check installed WhatsApp package/version before continuing");
})'
check_listener(){
  local listeners
  listeners="$(ss -Hltn 'sport = :18789' | awk '{print $4}')"
  test -n "$listeners" && ! grep -Ev '^(127\.0\.0\.1|\[::1\]):18789$' <<< "$listeners" | grep -q .
}
check_listener || { echo 'Check Gateway loopback binding on port 18789.'; exit 1; }
check_channel(){
  openclaw gateway call channels.status --params '{}' --json | node -e '
    let s="";process.stdin.on("data",x=>s+=x).on("end",()=>{
    if(!JSON.parse(s).channelAccounts?.whatsapp?.some(a=>a.accountId==="default"&&a.running&&a.connected))process.exitCode=1;
    })'
}
check_channel || { echo 'Wait for the default WhatsApp account to connect, then rerun.'; exit 1; }
pilot_number="$(openclaw config get channels.whatsapp --json | node -e '
let s="";process.stdin.on("data",x=>s+=x).on("end",()=>{
  const c=JSON.parse(s),a=c.accounts?.default??{},list=a.allowFrom??c.allowFrom;
  if(!Array.isArray(list)||list.length!==6||!list.every(n=>/^\+[1-9]\d{6,14}$/.test(n)))throw Error("Expected the existing six approved numbers");
  const test=list.filter(n=>n.endsWith("5495"));
  if(test.length!==1)throw Error("Expected one approved number ending in 5495");
  process.stdout.write(test[0]);
})')"
envdir="$HOME/.config/paisay-dou"
mkdir -p "$envdir"
tmpfile="$(mktemp "$envdir/relay.XXXXXX")"
trap 'rm -f "$tmpfile"' EXIT
printf 'PD_RELAY_KEY=%s\nPD_RELAY_URL=%s\nPD_RELAY_TEST_SENDER=%s\n' "$secret" "$endpoint" "$pilot_number" > "$tmpfile"
node --env-file="$tmpfile" --input-type=module -e '
const r=await fetch(process.env.PD_RELAY_URL+"/health",{headers:{authorization:"Bearer "+process.env.PD_RELAY_KEY},redirect:"error",signal:AbortSignal.timeout(12000)});
if(r.status!==200 || (await r.json()).transport!=="openclaw")throw Error("Backend health check failed; deploy and configure the backend before installing");
'
mv "$tmpfile" "$envdir/relay.env"
unset secret
mkdir -p "$HOME/.config/systemd/user/$unit.d"
printf '[Service]\nEnvironmentFile=%s/relay.env\n' "$envdir" > "$HOME/.config/systemd/user/$unit.d/paisay-relay.conf"
systemctl --user daemon-reload
openclaw plugins install "$PWD" --link --no-enable --accept-capabilities
openclaw config set plugins.entries.paisay-dou-relay.hooks.allowConversationAccess true --strict-json
openclaw config set plugins.entries.paisay-dou-relay.hooks.allowModelRequest true --strict-json
for modality in image audio video; do openclaw config set "tools.media.$modality.enabled" false --strict-json; done
openclaw config set messages.inbound.byChannel.whatsapp 0 --strict-json
if openclaw plugins inspect paisay-dou-probe --json >/dev/null 2>&1; then openclaw plugins disable paisay-dou-probe; fi
openclaw plugins enable paisay-dou-relay --accept-capabilities
systemctl --user restart "$unit"
for attempt in $(seq 1 40); do
  if check_channel 2>/dev/null; then
    check_listener || exit 1
    openclaw plugins inspect paisay-dou-relay --runtime --json | node -e '
    let s="";process.stdin.on("data",v=>s+=v).on("end",()=>{const info=JSON.parse(s),p=info.plugin??info;
    if(p.status!=="loaded")throw Error("Verify that the relay plugin loaded");})'
    echo 'Gateway connected. Test from the approved phone ending in 5495.'
    exit 0
  fi
  sleep 5
done
echo 'Gateway still starting. Check openclaw channels status and the user service journal.'
exit 1
