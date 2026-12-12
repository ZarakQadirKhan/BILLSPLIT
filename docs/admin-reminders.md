# Admin dashboard and private WhatsApp reminders

## Grant or revoke access

Use a trusted database operator terminal and Node 22.13 or later. Set the target database's private `MONGODB_URI` and `MONGODB_DB` in the ignored `.env.local`. Run one command from the project root, replacing the example address with the owner's verified profile email.

```sh
node --env-file=.env.local scripts/admin-role.mjs grant --verified-email owner@example.com
node --env-file=.env.local scripts/admin-role.mjs revoke --verified-email owner@example.com
```

The command requires exactly one claimed, email-verified match. It changes that profile's role and writes an audit entry in one MongoDB transaction. For revocation after an email change use `revoke --id PROFILE_ID` with the profile ID from the original grant. Refresh the signed-in app and open **Menu → Admin dashboard**. Every dashboard request checks the current profile on the server. A revoked admin's queued reminders are checked again at handoff.

## Deploy and opt in

1. Deploy the updated API and web assets together to the existing Vercel project using its normal production deployment workflow. The release removes the daily email cron. Verify the payment reminder job has disappeared from the Vercel cron list. The retired API returns HTTP 410. Any external scheduler configured separately can be removed. Old reminder outbox entries are excluded from delivery. Account and transaction email settings continue to apply.
2. Keep the existing private Mongo settings, `WHATSAPP_TRANSPORT=openclaw`, `PD_RELAY_KEY` (64 lowercase hexadecimal characters) and `PD_RELAY_RECIPIENTS` (approved international numbers, digits only). For the pilot set just the approved number ending in 5495. Store these on the server. No new AI, email or WhatsApp Cloud API credential is needed for reminders.
3. Package the updated installer from this checkout, copy it to the Windows laptop and reinstall using the [Windows relay instructions](openclaw-relay.md#windows-installation). On the Mac, run the following from the repository root to create a ZIP in Downloads.

   ```sh
   (cd integrations/openclaw-relay && zip -j "$HOME/Downloads/Paisay-Dou-WhatsApp-Relay.zip" Install-Relay.ps1 install-wsl.sh index.js inbound.js worker.js queue.js reminder.js package.json openclaw.plugin.json)
   ```

   Use the existing HTTPS relay URL (`PD_RELAY_URL`) and shared relay key on the laptop. Keep the Gateway bound to loopback, the linked default WhatsApp account running, and the local allowlist and `PD_RELAY_TEST_SENDER` restricted to the pilot. The worker calls the backend over outbound HTTPS and sends the exact supplied text through the Gateway's send command. No public port or model is involved.
4. On the approved phone, sign in to Paisay Dou and open **Profile → WhatsApp pilot**. Complete the phone-link approval if needed. Check **Allow private WhatsApp payment reminders from the admin** for the linked number. New and previously linked numbers start with reminders off. Unlinking clears that permission. A later link needs fresh consent.
5. In the dashboard, choose **Select people** or **Remind everyone**, review each debtor's payable amount and skip reason, then **Confirm and queue**. For the first live check verify that the sole eligible recipient is the approved tester with a real payable balance. Compare their actual private message against their app balance and inspect **Refresh results**. An empty preview sends nothing. Reminders normally expire after one hour. Longer queues get more time based on the relay polling interval.

## Ledger, rate limits and delivery results

Search bills by title, creator, participant or date. Filter by draft/published and payment state. Expand a bill to inspect each debtor and creditor. Settled includes confirmed external payments and Smart Offset. Pending is money already reported and awaiting approval. On the reminder preview, only the remaining payable amount is eligible. A lower balance at handoff reduces the message total. An increase or a changed phone binding requires a new preview. Guests and unclaimed participants cannot receive reminders.

Previews expire after ten minutes. The server allows six previews per admin per minute and sixty dashboard requests per admin per minute. A confirmed batch includes the selected eligible recipients or everyone eligible. Each person can be reserved once per rolling 24 hours across admins. The worker checks every five minutes and takes at most one reminder each time. It reads the fresh balance immediately before the Gateway send. A person can still pay while a submitted message is in transit.

Open **Previous batches** to inspect recipient outcomes. **Queued** waits for the laptop. **Handed to relay** means the message was claimed. **Accepted by Gateway** records a Gateway message ID internally. Recipient delivery cannot be observed by this adapter. **Skipped** explains eligibility changes or expiry. **Failed** means the relay could establish the send did not start. **Uncertain** means the send may already have happened. Check the private WhatsApp chat on the linked device before considering any future manual batch. Refreshing results or reconfirming an existing batch never queues another send. A failed acknowledgment is retried independently of the actual message. There is no fallback email.

**Recent admin activity** records admin access, role operations and reminder actions. The dashboard only returns display identities, bill and settlement fields, and operational status. Its information is available online to admins. Ordinary users control only the reminder preference for their own verified phone link.
