# Paisay Dou WhatsApp interception test

This is milestone one. It proves a short, synthetic round trip before anyone sends a bill or grants permission for notifications. Use a dedicated relay Gateway and an explicitly consenting test recipient. The Vercel probe accepts only a 16-character hexadecimal test tag. It has no database, assistant, payment, publication, media, or send capability. Repeating the HTTP challenge is side-effect free. The existing Meta transport is separate. Keep real bill traffic on its existing path until a verified cutover.

## What the 2026.12.1 packages show

The released `openclaw` package documents the claim in `docs/plugins/hooks/messages.md`. Its `dist/dispatch-from-config-*.mjs` checks the handled result, sends the final text through the inbound dispatcher, and completes before ordinary agent execution. Hook exceptions and configured hook timeouts can continue dispatch. Host policy can skip inbound handlers entirely. This is why a mock alone cannot pass this gate. [Message hook contract](https://docs.openclaw.ai/plugins/hooks/messages) and [hook failure semantics](https://docs.openclaw.ai/plugins/hooks/reference).

The [published WhatsApp adapter](https://www.npmjs.com/package/@openclaw/whatsapp/v/2026.12.1) constructs direct-chat identity separately from its linked account and has an early audio-transcription path in `dist/.setup/monitor-*.mjs`. The core `before_dispatch` call site in this release passes text and IDs but does not pass the staged attachment array. An observer or an owned-conversation hook may expose media facts. Both real media deliveries and secure file staging still need separate verification. Keep phone photos and voice notes out of this first test.

## Install the challenge endpoint

From the repo on the Mac, run the two commands below in the linked Vercel project. Use a new random 64-character lowercase hex secret (32 random bytes). For example, generate it privately with `openssl rand -hex 32 | tr -d '\n' | pbcopy`. Enter the same private value in the Vercel prompt and in the Ubuntu environment file below. Keep it out of chat, command arguments, Git and logs. The probe needs no OpenAI, WhatsApp Cloud or database credentials.

```sh
vercel env add PD_PROBE_KEY preview
vercel deploy
```

Set the Ubuntu URL to the resulting HTTPS deployment plus `/api/whatsapp/relay-probe`. The URL must reach this function from Ubuntu. On a protected preview, Vercel may challenge the request before the function. Use an already authorized, publicly reachable staging deployment, or, if deliberately opting to install the diagnostic on the linked production project, use `vercel env add PD_PROBE_KEY production` followed by `vercel deploy --prod`. The full transport does not go live with this endpoint.

## Inspect the installed Gateway first

From the Mac, copy the plugin using the normal authorized SSH connection. From the Ubuntu commands onward use the same Unix user/profile and the same service environment as the running Gateway. These commands assume the standard user systemd unit.

```sh
scp -r integrations/openclaw-probe ubuntu@54.85.254.93:~/paisay-dou-probe
ssh ubuntu@54.85.254.93
openclaw --version
openclaw plugins inspect whatsapp --runtime --json | jq '{id,version,status,source}'
openclaw gateway status
ss -ltn 'sport = :18789'
openclaw gateway call health
```

Record both versions and the active WhatsApp account ID privately. Proceed with these instructions only for the inspected 2026.12.1 pair and a listener bound to loopback. If plugin inspection omits the WhatsApp version, check the `package.json` belonging to its reported source. An empty version or an inactive adapter leaves this gate open. If SSH times out, use your existing trusted Ubuntu console or VPN and check SSH ingress for your own IP. No public Gateway rule is needed.

## Configure the dedicated test host

The probe blocks *all* ordinary agent runs on its host. Use the dedicated relay instance with model credentials, authenticated model profiles, local model services and CLI model backends absent. Check for existing bindings, per-account overrides or scheduled agent jobs that could take this chat elsewhere. Use the ordinary direct-chat route with no ACP binding. Disable automatic media processing before enabling WhatsApp test traffic.

Prepare a private file for the Gateway service. Use the real linked account ID for A (often `default`), and B's approved E.164 number for the sender. Use a number belonging to a different phone than A. A WhatsApp LID is an opaque ID. The probe refuses a sender or conversation it cannot match.

```sh
umask 077
mkdir -p ~/.config/paisay-dou
touch ~/.config/paisay-dou/probe.env
chmod 600 ~/.config/paisay-dou/probe.env
nano ~/.config/paisay-dou/probe.env
```

```dotenv
PD_PROBE_ACCOUNT=default
PD_PROBE_SENDER=+REPLACE_WITH_APPROVED_B
PD_PROBE_URL=https://YOUR-DEPLOYMENT/api/whatsapp/relay-probe
PD_PROBE_KEY=REPLACE_WITH_SHARED_64_HEX_SECRET
```

On Ubuntu, load this trusted file and connect it to the service. Stop here if this Gateway serves other users. The following allowlist intentionally admits only B on A.

```sh
. ~/.config/paisay-dou/probe.env
mkdir -p ~/.config/systemd/user/openclaw-gateway.service.d
printf '[Service]\nEnvironmentFile=%s/.config/paisay-dou/probe.env\n' "$HOME" > ~/.config/systemd/user/openclaw-gateway.service.d/paisay-probe.conf
systemctl --user daemon-reload
openclaw config set "channels.whatsapp.accounts.$PD_PROBE_ACCOUNT.enabled" false --strict-json
openclaw plugins install "$HOME/paisay-dou-probe" --no-enable
openclaw config set "channels.whatsapp.accounts.$PD_PROBE_ACCOUNT.dmPolicy" allowlist
openclaw config set "channels.whatsapp.accounts.$PD_PROBE_ACCOUNT.allowFrom" "$(jq -cn --arg b "$PD_PROBE_SENDER" '[$b]')" --strict-json
openclaw config set "channels.whatsapp.accounts.$PD_PROBE_ACCOUNT.groupPolicy" disabled
openclaw config set "channels.whatsapp.accounts.$PD_PROBE_ACCOUNT.selfChatMode" false --strict-json
openclaw config set tools.media.audio.enabled false --strict-json
openclaw config set tools.media.image.enabled false --strict-json
openclaw config set tools.media.video.enabled false --strict-json
openclaw config set plugins.entries.paisay-dou-probe.hooks.allowConversationAccess true --strict-json
openclaw config set plugins.entries.paisay-dou-probe.hooks.allowModelRequest true --strict-json
openclaw config set plugins.entries.paisay-dou-probe.hooks.timeouts.before_dispatch 8000 --strict-json
openclaw plugins enable paisay-dou-probe --accept-capabilities
systemctl --user restart openclaw-gateway.service
openclaw gateway call health
openclaw plugins inspect paisay-dou-probe --runtime --json
ss -ltn 'sport = :18789'
```

Check the runtime inspection for the loaded plugin and three registrations (`before_dispatch`, `before_agent_run`, `before_model_request`). Resolve startup warnings before admitting B. A configured plugin allowlist must include both the installed WhatsApp adapter and the probe. Once the hooks are loaded, enable only the linked test account and verify the active account before B sends anything.

```sh
openclaw config set "channels.whatsapp.accounts.$PD_PROBE_ACCOUNT.enabled" true --strict-json
systemctl --user restart openclaw-gateway.service
openclaw channels status
openclaw plugins inspect paisay-dou-probe --runtime --json
```

## Live test in order

1. After B has agreed to receive the one test, run the commands below on Ubuntu. The first command stores a random test ID locally. Reuse the same file for any retry of this test. `gateway call send` uses the running Gateway and its existing session. The call uses the local CLI's existing authentication. Never expose port 18789. Record a success as **accepted** until B confirms receipt on their phone. A timeout is **unknown**. Check B's phone and the Gateway logs before retrying.
2. B should send the exact `PD PROBE …` text shown in that message back to A in a direct chat. B should receive `Paisay Dou received your test.` followed by the same tag. Verify the successful Vercel function invocation and the Ubuntu `backend-claimed` marker.
3. Exercise a real outage without taking down Paisay Dou. Temporarily edit **only** the probe's Ubuntu `PD_PROBE_URL` to `https://127.0.0.1:1/unavailable`, restart the same service and verify the plugin is loaded again. B sends a **new WhatsApp message** with the same test text. B must receive `Paisay Dou is unavailable. Please try again later.`, and the service must record `unavailable-claimed`. Restore the original URL, restart and repeat the healthy check.
4. Across both inbound runs, inspect the Gateway's dispatch/agent activity for the test window. A successful claim has `before_dispatch_handled` where dispatch auditing is available. There must be **zero agent runs, provider calls or FAIL markers** associated with the probes. Any missing observation, extra reply, skipped hook or tripwire hit leaves the gate open. If the installed host cannot reliably claim, stop here.

```sh
. ~/.config/paisay-dou/probe.env
test -s ~/.config/paisay-dou/test-id || openssl rand -hex 8 > ~/.config/paisay-dou/test-id
probe_id=$(cat ~/.config/paisay-dou/test-id)
openclaw gateway call send --params "$(jq -cn --arg a "$PD_PROBE_ACCOUNT" --arg b "$PD_PROBE_SENDER" --arg id "$probe_id" '{channel:"whatsapp",accountId:$a,to:$b,message:("Paisay Dou connection test. Reply exactly: PD PROBE "+$id),idempotencyKey:("paisay-probe-"+$id)}')"
journalctl --user -u openclaw-gateway.service --since '15 minutes ago' --no-pager | grep -F 'paisay-probe '
```

Gateway operational logs are available with `openclaw logs --follow`; Vercel function invocations appear in the deployment's Runtime Logs. Keep private log details on the hosts. The probe itself records only fixed outcome names. Automated unit tests use synthetic identities and never send a WhatsApp message.

Only after live steps 1–3 pass should the full transport be built and tested with real media, bill review, two senders, and an opted-in notification retry. This probe exposes no Ubuntu HTTPS endpoint. Notifications remain disabled. Before retiring it, quiesce inbound WhatsApp traffic on A so removing the hook cannot expose messages to ordinary dispatch. Remove the staged Vercel secret and redeploy the relevant environment to disable the endpoint.
