# Windows WhatsApp relay for Paisay Dou

## Windows installation

Use the existing **OpenClawGateway** WSL distribution, Linux user **openclaw**, linked **default** WhatsApp account and user service **openclaw-gateway.service**. Keep the laptop awake and online during testing. Installation does not change its power settings.

1. Copy the supplied **Paisay-Dou-WhatsApp-Relay.zip** to Downloads on the Windows laptop. The archive contains only plugin code and setup scripts. Open **Windows PowerShell** as the Windows user who installed OpenClaw Companion.
2. Run the following commands. The installer reads the active account settings, checks both package versions and the connected channel, stages the files through stdin, and checks authenticated backend health before enabling the plugin.

```powershell
$Dir = Join-Path $env:LOCALAPPDATA "PaisayDouRelayInstaller"
Expand-Archive -LiteralPath "$env:USERPROFILE\Downloads\Paisay-Dou-WhatsApp-Relay.zip" -DestinationPath $Dir -Force
Unblock-File -LiteralPath "$Dir\Install-Relay.ps1"
& "$Dir\Install-Relay.ps1"
```

If the local PowerShell policy disallows running this reviewed local script, the account administrator can use the manual WSL setup or authorize script execution for this process. The script needs regular user rights.

3. Enter the deployed URL, normally `https://billsplit-one-beryl.vercel.app/api/whatsapp/relay`. At the hidden prompt enter the same **PD_RELAY_KEY** as the server, transferred privately in a password manager. The installer stores the key in `~/.config/paisay-dou/relay.env` with owner-only permissions and adds an EnvironmentFile to the existing systemd user service. No AI or Meta keys belong on the laptop.
4. Wait for **Gateway connected**. Send a new direct WhatsApp message **from the approved phone ending in 5495** to the linked WhatsApp account. Use the plain text `hello` first. An unlinked phone should receive linking guidance. To link, sign in to Paisay Dou, open **Profile → WhatsApp pilot**, generate the code, send that LINK message in the same chat, then refresh and approve the four digits in the profile. Read the media-processing notice before approving.
5. From that same phone, send a receipt image with a caption, then a short **native WhatsApp voice note** as a separate message. Check that the returned draft reflects the picture, caption and audio. Answer each bill question in the same chat. For a numbered choice, send **ANSWER** followed by the number. Send **CHANGE** to replace a pending edit. Once the bill is ready, its full review appears automatically. Use WhatsApp's **Reply** on the final review message and type **YES** to publish. The assistant replies with the bill name and total after publication. The original WhatsApp message ID ties confirmation to the displayed review. Quoting the last review page with **NEXT** works for longer reviews. The app performs transfers outside WhatsApp.

The test sends no broadcasts. `PD_RELAY_TEST_SENDER` is derived from the current effective allowlist and restricts the local plugin to the selected number. The six-entry OpenClaw allowlist and its pairing policy stay in place. Unsupported groups, self-originated messages and unauthorized senders do not enter the backend. The old diagnostic plugin must be disabled. Installation disables local automatic media understanding and WhatsApp text batching on this dedicated Gateway. It keeps the WhatsApp observer opt-in untouched.

## Backend configuration

Deploy this repository's normal Vercel app with these private server variables. Keep the existing MongoDB and Paisay Dou assistant configuration. Set **WHATSAPP_TRANSPORT** to **openclaw**, **PD_RELAY_KEY** to 32 random bytes encoded as 64 lowercase hexadecimal characters, and **PD_RELAY_RECIPIENTS** to the approved test phone's full international number. A comma-separated list is supported for a later rollout. During the single-phone test use only the agreed number. Store the key privately and use the same value on both machines. Select production only for the authorized cutover. A new deployment must load the changed variables.

For a manual deployment from the linked repository, use the Vercel dashboard to enter the three variables, then run `npx vercel deploy --prod`. The relay routes are served by the existing Express API on Vercel. The Meta webhook and Meta worker are inactive for new relay events in this mode. Existing signed-in linking, spending limits, bill calculations and explicit review remain shared with Paisay Dou.

## How it handles messages

The pinned adapter populates `RawBody`, sender, original destination and staged media on its finalized context. `reply_dispatch` receives that context before ordinary model dispatch. Its handler commits the inbound work to the plugin's SQLite queue, then returns handled. Only the worker contacts Paisay Dou. The claim does not wait for OCR, transcription or an HTTP timeout. Two additional hooks block agent and model execution on this dedicated instance. The plugin uses neither `message_received` nor any camera, microphone or desktop tool. [OpenClaw message hooks](https://docs.openclaw.ai/plugins/hooks/messages) and [WhatsApp channel](https://docs.openclaw.ai/channels/whatsapp).

- **POST /api/whatsapp/relay/event** accepts authenticated multipart with JSON field `event` and optional binary field `file`. Fields are `accountId`, `messageId`, `conversationId`, `sender`, `timestamp` (Unix milliseconds), `type`, original `text`/caption and optional quoted message ID `quoted`. Transfer authentication uses a TLS bearer secret. A replay with the same content returns the cached result. Reusing an ID with different content is rejected.
- **POST /api/whatsapp/relay/reply** rechecks the original identity and current linking permissions immediately before send. Both reply routes return the same account, conversation and message IDs and either `{reply:{text,attachments:[]}}` or `{done:true}`. The assistant currently produces text replies. The Gateway uses the original local destination and exact backend text.
- **POST /api/whatsapp/relay/result** records the Gateway acceptance with its outbound provider message ID, a confirmed failure, or an uncertain outcome. A response from the Gateway establishes acceptance. Read/delivery is verified on the receiving phone. **GET /api/whatsapp/relay/health** requires the same token.
- The queue is private to this plugin at `~/.openclaw/paisay-dou-relay/relay.sqlite`. Pending files are copied from the current inbound media directory only. Transfers support one JPEG, PNG, WebP or Ogg/Opus voice note, up to 2 MiB; decoded audio is limited to 45 seconds. If the file is missing, staging retries for up to one minute. A missing, unsupported, quoted or batched attachment yields a resend request. The backend converts voice notes to WAV after upload. It processes a photo before applying its caption as a separate idempotent assistant turn.
- The queue orders messages received per phone and deduplicates by account and original message ID. A bounded HTTP timeout and backoff cover temporary outages. The worker polls the running Gateway's channel status before issuing the supported `gateway call send` with a stable key. A restart during a send marks the outcome uncertain and reports it to the backend. Pending uploads and result reports resume. Stale inbound events expire after 24 hours. Local completed records keep only routing/deduplication status for eight days; uploaded file bytes are discarded on successful preparation. MongoDB retains short-lived message receipts, not receipt or audio bytes.

## Operation and recovery

From PowerShell:

```powershell
wsl.exe -d OpenClawGateway -u openclaw -- openclaw channels status --probe
wsl.exe -d OpenClawGateway -u openclaw -- openclaw plugins inspect paisay-dou-relay --runtime --json
wsl.exe -d OpenClawGateway -u openclaw -- bash -lc 'journalctl --user -u openclaw-gateway.service --since today --no-pager | grep -F paisay-relay'
```

Only share fixed outcome markers such as `accepted`, `retry` and `uncertain`. Keep unrelated host logs private. To test restart recovery, disconnect the backend temporarily in a test environment, send one new test message, restart the user service, restore the backend, and check for exactly one reply. If a send is uncertain, check the phone before asking for another reply. No automatic retry follows an ambiguous send.

```powershell
wsl.exe -d OpenClawGateway -u openclaw -- bash -lc 'systemctl --user restart openclaw-gateway.service'
```

Slow startup or maintenance locks can delay channel readiness. Wait for the existing service and linked account. If stopping the pilot, disable the backend transport or deactivate its recipient list, quiesce inbound traffic before disabling the plugin, and restore previous channel and media settings deliberately. The Gateway remains bound to loopback. No inbound Internet port or public callback is required on Windows.

## Admin-initiated payment reminders

The updated worker polls a separate authenticated reminder queue. See [admin setup and delivery results](admin-reminders.md) for consent, deployment and recovery instructions.

## Extend a running pilot

Keep the primary production list intact. Set `PD_RELAY_EXTRA_RECIPIENTS` to a comma-separated list of additional approved international numbers, preserving previous additions. The backend combines the two lists and removes duplicates. Deploy the changed backend before testing.

On the Windows relay laptop, extract the supplied archive and run `Add-Recipients.cmd`. It runs `add-recipients.sh` as the existing OpenClawGateway WSL user, reads the effective WhatsApp allowlist, merges the supplied numbers and restarts the user Gateway. If the original single-number pilot filter is present, the helper extends that filter to the same additions. It leaves the key and URL intact. Running the helper again with the same numbers is safe. The helper sends no messages. Keep the populated launcher private.

After restarting, check the WhatsApp channel connection. Each new sender can link their own profile using the one-time code from Profile and then send a balance question. Being on the allowlist grants neither account access nor reminder consent.

### Interactive bill claims

Set `APP_BASE_URL` to the app’s public HTTPS origin. On Vercel, the production project URL is the fallback. Without a suitable origin, the relay still offers typed claims.

Scan a receipt or enter items, open Split & send, select Let friends choose and invite registered participants. The app saves the draft and opens collection. Participants can also choose directly from Home or Bills without WhatsApp. Each invited participant sends the code from their own approved, linked number. The reply includes a personal link alongside the text commands. Share the bill code only. Anyone holding a personal link can claim for that participant until it expires or is used.

The link opens a browser picker without requiring a second sign-in. Its token travels in the URL fragment and is sent to the API in a POST body. It expires after ten minutes. A confirmation updates the draft once. Select everything before confirming. Typed replies support half, third, quarter, fractions and decimals. Reply NOTHING to skip. Once confirmed, even a new link or another channel only shows the selection. Only the creator can correct assignments. If someone edits the bill, refresh and check the updated selection before confirming. The creator reviews assignments and sends the final bill as usual.

Each selection reserves the available portions for 90 seconds across the app and WhatsApp. Send the full revised list to replace the current selection and restart the timer. Reply CANCEL to release a hold. The interactive picker displays a countdown and warns during the final 15 seconds. Text replies show the time limit and sending the bill code again shows the time left. Expired, replaced or released selections cannot be confirmed. The creator can release a reservation or override assignments before finalizing.
