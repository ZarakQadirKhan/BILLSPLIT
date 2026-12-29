# Paisay dou $

A bill-splitting app for a group of friends. Built with React, Vite, Express, MongoDB, and Tesseract.js. Optional receipt scanning uses GPT-6 Sol for transcription and GPT-6 Luna for parallel item and charge checks and structured formatting. Unexplained financial discrepancies can trigger one additional Sol review. Scans use the shared spending guard, with Gemini 3.8 Flash and free on-device OCR as fallbacks. Manual bills need no photo or AI. No payment gateway. Deployment uses Vercel Hobby and MongoDB Atlas Free; see [DEPLOYMENT.md](DEPLOYMENT.md).

## Run it

Requires Node.js **22.13 or newer** (Node 24 LTS recommended). Create a private `.env.local` with `MONGODB_URI` and `MONGODB_DB=tab_together` using `.env.example` as a template. Use MongoDB Atlas **Free**, or a local MongoDB replica set (transactions require a replica set). Dependencies are already installed in this workspace.

```sh
npm run dev
```

Open **http://localhost:5173**. To run the production build:

```sh
npm run build
npm start
```

The server listens on port 5173. Set `PORT` to use another port. The API requires MongoDB credentials and never falls back to a temporary database. Do not run development and production servers on the same port simultaneously.

## Use with friends at no hosting cost

Keep this computer awake and the server running. On the **same trusted Wi-Fi**, friends can open `http://YOUR_COMPUTER_LAN_IP:5173`. Use that address yourself when creating invitations so the links work on their phones. Your router must allow devices to communicate, and the system firewall may need to permit Node.

This is a working shared backend, not a browser-only mockup: every connected device uses the same MongoDB database. Friends cannot connect once this computer sleeps or the server stops. The repository now includes Vercel deployment configuration and MongoDB persistence. These files do not provision hosting or a database by themselves. For a future public deployment, choose and verify a no-cost host first, add HTTPS, and review its storage and usage limits. Do not expose this development server directly to the internet.

Local HTTP is for trusted Wi-Fi testing. HTTPS is needed for confidential traffic on an untrusted network, secure clipboard APIs, and a full installable/offline PWA. Clipboard fallback text is provided. Production builds include a root-scoped offline service worker; development mode does not register it. There is no background push subscription.

## Workflow

1. Enter your display name and a unique username once. Usernames use 3–24 letters, numbers or underscores, are stored lowercase, and are protected by a unique database index. Display names may repeat. After signup, only an admin can change the display name or username. Account IDs and debts stay unchanged. The device keeps an opaque session token; there is no logout button. Save the private recovery code to use the same account on another device. Clearing browser storage removes the saved session, not the account or bills.
2. Add friends and privately share their single-use invitation links. A friend can create a profile or attach the invitation to an existing account. A name alone cannot impersonate an existing person. Creating another invitation for the same unclaimed friend invalidates the old link.
3. Save your transfer instructions in **Your profile**. Only known friends and participants in shared bills can see them. The app never transfers money.
4. Add a bill. Select a JPG/PNG/WebP, paste receipt text, or enter items manually. AI mode asks permission before sending the photo through the server to OpenAI, then Google if needed, then bundled on-device OCR. Private mode sends no photo to any server. Our app never persists photos; only reviewed bill fields and numeric AI usage/reservations are stored. Leaving the editor discards the preview. Provider data-use terms still apply; `store:false` is not a promise of zero provider retention. OpenAI defaults to a cumulative $5 app budget, with no automatic reset or recharge; see deployment guidance.
5. Check every extracted field. Edit quantities, unit prices, line totals, discounts, tax, fees, and the actual charged amount. A manual line-total override is labeled; editing quantity or unit price restores automatic line arithmetic.
6. Add participants and select the original payer. Assign item quantities or share an item equally, including fractional quantities. Unassigned and over-assigned items are flagged. Friends receiving repayments must have joined. A guest can also pay the original bill, and participants can record their repayments to the guest directly. Transfer instructions are optional.
7. Save a private draft or send shares. Sending is blocked until tax is explicitly entered (including 0), all item units are assigned, any entered receipt total agrees with the calculation, and no share is negative. Published bills are locked; their money amounts are recalculated and validated on the server.
8. After transferring outside the app, choose **I’ve paid**, select the bills, and enter the amount actually paid. Partial payments are supported. A transfer can cover multiple bills owed to the same friend, applied in the order shown. The recipient confirms the whole report or rejects it with a note. Only confirmation reduces the debt; pending amounts are reserved so they cannot be reported twice.
Recipients can also choose **Mark as paid** under **Owed to you**, on a bill, or in an outing. Enter the amount actually received (full or partial) and select the bills it covers. This creates an immediately confirmed repayment and updates both balances. Only the creditor can do this. Pending reports stay separate and use **Confirm received** so the same money is not counted twice. The original bill clock is preserved; full repayment counts toward the scoreboard at the time receipt is recorded.

9. Overview groups outstanding bills by friend. **Still to pay** excludes both confirmed and pending amounts; **Pending** shows money already reported, with a warning not to pay again. Recipients see approval cards. Confirmed transfers appear under **Paid**, including partial payments. Activity contains persistent notifications, refreshed every 30 seconds while the app is visible.

Food and ride bills autosave on this device once you edit bill details. Opening an editor or choosing an entry method leaves the draft list alone. Resume a bill under **Saved drafts** on Home, or select **Use Home mic** there to correct it. This works for incomplete fields, saves on backgrounding/leaving, and never stores photos, raw OCR text or model transcripts. Clearing browser storage removes these local drafts; **Save draft** explicitly saves a validated draft to MongoDB for access from another device.

Assignment controls include **Only show unassigned items**, a sticky remaining count, collapsed completed items, **Split all items equally**, and one-step **Undo assignment**. Undo restores quantities assigned to people while preserving later price edits.

Check the extracted tax and charged amount. When a receipt lists alternate totals, choose the one paid or enter the figures manually. Small whole-rupee rounding differences need explicit confirmation. Missing item prices must be resolved before sending; the final receipt total is an optional cross-check. A clipped total is never invented.

## inDrive rides

Choose **Add a bill → inDrive ride**, enter the complete fare, select everyone who was in the car, and choose who paid. The app splits the fare equally among all selected passengers, including the payer. The payer owes no money to themselves; their own share is excluded from the payment-request list. Other passengers see their debt and the payer's transfer details. Shares automatically recalculate when passengers change; rounding is distributed by paisa.

For example, Rs 1,200 shared by four passengers is Rs 300 each. The payer sees Rs 900 to collect, with three Rs 300 requests.

## Email notifications and payment approval

Payment reminders are sent manually in **Menu → Admin dashboard**. Each linked debtor can opt in under **Profile → WhatsApp pilot**. The admin previews the batch and the relay checks the latest payable balance before sending. See the [admin and delivery guide](docs/admin-reminders.md).

Add an email address during signup or in Profile, then enter the emailed six-digit verification code. Codes expire after 15 minutes and lock after five incorrect attempts. Email addresses remain private to their owner; they are not included in friends' profiles. Users can disable notification emails in Profile.

- A published share emails the person who owes money, once their email is verified. Pending invitees receive a catch-up notification after joining and verifying.
- **I’ve paid** changes the display to **Pending approval** and notifies the recipient in the app.
- Only that signed-in recipient can select **Confirm received**. A partial payment reduces the remaining balance; the debt becomes fully paid only after all its amounts are confirmed. Combined transfers are approved together, with an itemized bill breakdown.
- **Not received** keeps the debt unpaid and emails the debtor to review the note.
- Email links open the bill; opening a link never approves a payment. There is no gateway, card collection, bank connection, or money transfer in the app.

A dedicated free Gmail sender must be configured first; see [DEPLOYMENT.md](DEPLOYMENT.md). The app clearly shows when setup or verification is missing. Email messages are queued in MongoDB in the same transaction as the payment update. Failed delivery does not undo a bill or payment. Vercel background work attempts delivery immediately; queued failures retry when someone next uses the app, with exponential backoff and a manual retry option for failed messages. There is no always-running paid worker or guaranteed delivery time. SMTP can rarely deliver a duplicate if the provider accepted a message before the connection failed.

The app conservatively allows at most 100 SMTP attempts per rolling 24 hours across the whole app. It queues excess messages and never purchases extra capacity. Sent message bodies are removed; sent/canceled metadata expires automatically. Gmail can independently throttle or reject messages.

## Calculation rules

All stored money is integer **paisa**. Percentage calculations round once to paisa; proportional distribution uses the largest-remainder method so shares sum exactly to the bill total. Equal shared quantities may be fractional. Discounts affect only eligible items and are distributed in proportion to each person's eligible amount.

- **Percentage discount:** rate × min(eligible item subtotal, eligible amount limit), limited by the optional maximum saving and eligible subtotal.
- **Fixed discount:** exact amount, limited to the eligible amount.
- **Example:** Rs 30,000 bill, 50% discount on the first Rs 20,000 → Rs 10,000 discount → Rs 20,000 before additional charges.
- **Tax:** fixed receipt amount or percentage; basis before or after discounts. Tax is distributed using that same basis. A fully discounted bill with fixed tax falls back to the pre-discount basis.
- **Extra fees:** delivery, service, tip, and an explicit signed adjustment; split equally or proportionally. Manual adjustments require a reason.
- **Receipt reconciliation:** editing the charged total never silently changes the math. Correct the bill, add a labeled adjustment, or explicitly use the calculated total.
- **Payer:** original amount paid minus own share is the amount to collect. No debt is created to oneself. Confirmation reduces outstanding amounts; accepting or claiming payment does not.
- **Net balance:** display only. Opposing debts are never automatically canceled.

## Data and privacy

Shared application data is stored in MongoDB: profiles, hashed sessions/recovery codes, invitations, saved bills, debts, repayment reports, and activity. Each debt retains its original integer-paisa amount plus confirmed and pending amounts. Repayment reports record their bill allocations, recipient, reference and approval status. MongoDB transactions atomically update all allocations and email notifications. Request IDs prevent a retried report from recording the same transfer twice. Older debts without the new counters remain compatible. Browser sessions and unfinished device drafts remain in localStorage; photos do not. OCR assets and fonts do not depend on external CDNs.

The old `data/tab-together.sqlite` file and existing local photos are untouched and ignored by Git. They are not automatically moved to MongoDB. An explicit migration script can copy existing accounts/bills without uploading photos; see the deployment guide. Back up the old data directory with the old server stopped before migrating.

Session, invitation, and recovery tokens are cryptographically random; only their hashes are stored on the server. Server-side authorization controls every bill and payment action. Drafts are creator-only. Editing uses a version check to avoid silently overwriting another device. Published shares are immutable. Keep recovery codes and invitation links private; account recovery does not revoke existing sessions.

## Verification

```sh
npm test
npm run build
```

Tests launch an isolated local MongoDB replica set; the first run may download the free MongoDB server binary. They never use your Atlas URI. Tests cover calculation conservation, MongoDB transactions, authorization, legacy debts, partial and combined repayments, concurrent overpayment attempts, idempotent retries, email amounts, draft privacy, receipt choices, missing prices, and interactive editor/payment flows. A 390-pixel-wide browser preview with fictional data checks the mobile layout without using production bills or sending emails.

The optional `read_my_balances` WebMCP tool is feature-detected in supported browsers. It has no write side effects. Its browser integration was not verified in this environment.

## Current scope

- English printed receipts; extraction is a draft and always needs human review. No promise of automatic perspective correction, blur detection, or accurate handwriting recognition.
- Multiple original payers and partial repayments are supported. Opposing debts are not automatically canceled.
- One receipt photo can be scanned at a time; photos are not persisted. No PDF or multi-image receipt import.
- In-app activity plus verified-email notifications using your configured free Gmail sender; no SMS or background browser push.
- Sent bills cannot yet be corrected or canceled in the interface. Resolve disputes before accepting or transferring. Creating a second bill does not cancel the first.
- Deployments use the configured Vercel project and MongoDB Atlas database. For a new installation, see [the deployment guide](DEPLOYMENT.md).

The payment and draft features need no additional paid service. Optional OpenAI receipt scanning uses configured API credit within the app's spending guard.

## Payment celebration

A successful full or partial repayment report shows falling dollar bills and a thank-you message for eight seconds. The payment remains pending until the recipient confirms it. Closing the celebration or hiding the page stops it; reduced-motion preferences disable the falling bills.

The user-supplied `public/audio/paisa.m4a` clip plays from its beginning for eight seconds. The start and duration are configured in `src/celebration-audio.js`; playback is capped at eight seconds. Audio is prepared during the payment-button gesture for mobile browsers, with mute and manual-play controls. No music subscription or external audio service is used.

## Shared outings and repeating bills

Open **Outings & trips** from Home or Your bills, choose **New outing**, name it and select the full group. Any member can add expenses; each bill can include a subset of the group. Everyone in the outing can see its published bills and original shares. Drafts remain visible only to their creator and are excluded from spending and repayment totals. Group membership is selected at creation; the creator can rename the outing.

The outing screen shows total published spending, each person's original contributions and consumption, your remaining repayments, and amounts awaiting confirmation separately. It uses the existing per-bill debts, without netting opposite debts or creating duplicate repayments. Repayment reporting from the outing groups only its own bills. Pending reports open the bill for review, preserving the existing full-report confirmation process, including reports that span outings.

Use **Add existing bill**, or **Add to an outing** on a bill, to organize an expense you created. Everyone on the bill must belong to the outing. Moving or detaching a bill requires its current version and leaves amounts and repayment history unchanged. Outing membership and bill access are checked on the server, including invitation claims.

**Do this again** on a bill opens a fresh editable draft with the same participants, items, assignments, prices, discount/tax settings and original payer arrangement. It uses today's date and new item/draft identities. The previous outing, receipt reconciliation, manual reconciliation adjustment and all payment history are cleared. Enter tax again for a repeated food bill, and review the amount and payer before sending; no new debts or notifications exist until publication.

## Manual bills and multiple original payers

Choose **Manual bill** on the home screen (or **Enter manually** in the editor), add items and prices, then assign items as usual. Discounts, tax and the final amount remain editable.

In food or ride bills, choose **Multiple people** under **Who paid?** and enter each contribution. Contributions must exactly equal the final bill before publishing. Each person's consumption is subtracted from their contribution; net debtors repay net receivers proportionally, rounded to integer paisa. Nobody pays themselves. For example, on a Rs 900 equal three-person bill, Ali paying Rs 500 and Sara Rs 400 leaves Hamza owing Ali Rs 200 and Sara Rs 100. A contributor who paid less than their own share still owes the difference. Each transfer has its own pending/confirmed state and email workflow. Existing single-payer bills retain their original behavior.

## Controlled live scanner test

Automated tests mock paid providers. To explicitly run one real scan with private environment settings and the production spending guard:

```sh
node --env-file=<private-env-file> scripts/test-receipt.mjs <receipt.jpg> --confirm-paid-test
```

This outputs the temporary transcription, validated items and token-cost estimate. It never creates a bill, sends an email or persists the photo/table. It consumes configured OpenAI credit and records numeric usage in the same cumulative app budget. Do not reset the budget for testing.

## Simpler bill review and in-app friends

New bills use today's local date (editable). Scanning preserves an existing name and can fill a blank name from the receipt. Check the tax basis against the receipt. When a unique before- or after-discount calculation matches, the editor uses that basis and retains the printed amount. If tax is missing, enter the amount or percentage, including zero if none. The final total updates from reviewed items, discounts, entered tax and fees. Tax is allocated in proportion to each person’s ordered food value (before or after discounts according to the selected basis), even when fees are split equally. Ride fares remain all-inclusive. The final receipt amount remains an optional cross-check, not a required scanner result. Missing item prices must still be resolved. Legacy receipt choice metadata no longer blocks sending.

Receiving repayments requires a joined account, but saving bank/wallet/transfer details is optional. Email verification is only needed for email notifications, not publishing bills.

**Friends → Add a friend** lists joined members (names and usernames only) and filters as you type. Send, accept, decline and cancel requests inside the app; pending requests appear in Friends and the inbox and refresh with app state. Acceptance creates mutual contacts. Old invitation links remain supported for previously created placeholders so their existing bill history can still be claimed; new friend discovery uses in-app requests.

## Separate servings, payer contributions and scoreboard

For quantity-two (or more) dishes, **Assign each serving separately** creates one editable row per serving while preserving the exact combined price, discount eligibility and missing-price checks. Each row can be assigned solo or shared equally by its own selected group. Existing assignments are cleared only after an explicit on-screen confirmation. The normal draft storage, review, publication and repeat-bill flows preserve these ordinary bill rows.

In **Who paid? → Multiple people**, add each payer and enter their actual contribution. The count is shown above the fields. **These payers contributed equally** divides the final bill between the selected payers with exact paisa rounding. Contributions must match the total; a payer’s own food share is deducted before calculating repayments. A payer who contributed less than their own share can still owe another payer.

**Friends → The payback scoreboard** ranks average repayment duration for completed shared bills visible to the current viewer. One person's whole bill counts once, including all partial payments and creditors. Time starts at server-recorded publication and ends at the latest payment-report timestamp among confirmed payments needed to settle the bill, excluding approval delays. Open and pending bills are displayed separately. No-repayment bills do not count as instant payments. Historical assignment notifications supply the baseline where available; incomplete historical timing is excluded rather than estimated from an editable bill date.

Rejecting a payment restores its payable amount, keeps the original assignment time and sends the existing rejection email. The restored amount becomes eligible for the next manual reminder. Confirmed payments, Smart Offsets and amounts awaiting approval are excluded.

## Phone notifications

Deploy the backend, frontend and service worker together over HTTPS. Web Push uses the existing MongoDB database and service worker. No phone number, OpenClaw process or new cron is required. Use an isolated database for preview environments and tests, or set `PUSH_DISABLED=1` there.

- Provide a contact using `VAPID_SUBJECT` (an HTTPS URL or mailto address). With that unset the server uses HTTPS `APP_BASE_URL` or Vercel’s production project URL. With none present, push stays off.
- The first authenticated setup stores one VAPID pair in the private `push_config` collection. Back up and protect that collection and `push_devices`. Alternatively configure both `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` as server-only secrets before enabling the feature. Changing keys requires devices to subscribe again.
- Android users can opt in from Chrome. On iOS 16.4 or later, use Safari → Share → Add to Home Screen, then launch from the icon. Close and reopen existing installed apps after an update so the new service worker can activate.
- Choose **Your profile → Phone notifications → Enable notifications**, allow the system prompt, then select **Send test notification**. Acceptance means the provider accepted the request. Check the notification centre on the device. Test a bill from a second account with the app closed and tap the alert to open the bill. Verify a second device, private previews, category switches and turning alerts off.
- Preferences apply to the current device. Alert types cover bills and changes, repayments, pending payment review reminders, friend requests, Smart Offset and group settlements. Admin WhatsApp campaigns stay separate. Notifications never approve or submit transactions.
- Committed Activity events carry an indexed outbox marker. A background task claims due events, skips read or expired events, honours preferences, removes invalid subscriptions and retries temporary failures up to three times. The daily payment review and later activity also wake pending work. Browser push is best effort. Activity remains the source of record.

## Automatic group settlements

After a ledger change commits, the backend looks for groups of 3–10 registered mutual friends who could make fewer transfers. Activity and Payments show the proposal on the next sync. Each person sees their own original and replacement balances. Payments → More still supports manual proposals.

Everyone must approve within 24 hours. A decline or a changed balance invalidates the proposal. Pending payments, disputes and pending bill changes block settlement. The final approval checks the ledger again under transaction locks. No money moves through the app.

The detector runs outside state sync. Vercel keeps it running with the existing background handler. The authenticated daily payment review job also checks existing balances and catches missed runs. It uses the existing CRON_SECRET. Discovery prioritizes transfers saved, allows one pending plan per person and bounds the search to 2,048 connected sets per starting person in dense groups.

## Smart Offset

Smart Offset automatically settles opposing debts **between the same two joined people**, across bills and outings. If Hamza owes Zarak Rs 500 and Zarak owes Hamza Rs 200, it settles Rs 200 on each side and leaves only Hamza owing Zarak Rs 300. **No money moves and no per-offset approval is needed.** Original bills, shares and external repayment reports stay unchanged. This is bilateral only: it does not simplify triangular or circular debts.

Only published, positive, safe-integer, payable PKR debts participate (legacy debts default to PKR). Other currency entries are excluded from the current PKR application; amounts are never combined across currencies. Drafts, unavailable/cancelled bills, disputed debts, self-debts and unclaimed users are excluded. Any pending payment anywhere between the pair—including a legacy marked-paid claim or pending repayment document—pauses the entire pair until confirmation or rejection. Disputing a remaining share does not reverse committed offsets.

Offsets run inside the originating transaction after all bill debts are published, external payments are confirmed/rejected, a creditor records a receipt, a disputed debt is accepted, or an invitation is claimed. Reporting a pending payment never triggers offsets. Existing balances are **not automatically backfilled on startup**. Later qualifying activity may settle existing eligible debts for that pair.

The overview displays the remaining payable balances with **View breakdown**. Bill details separate the original share, external confirmed payments, Smart Offset, pending confirmation and remaining payable. The **Settled** tab contains distinct external-payment and Smart Offset histories; each offset identifies both directions and their original bills. There are no payment-confirmation controls on offset records. Only the two participants can access an offset, and both must still have visibility of all referenced bills.

Offset-only bills are counted separately as `offsetSettledBills`, excluded from repayment-speed averages. A mixed offset/payment bill is timed using the final relevant external repayment report, excluding approval delay. Rejected payments retain their original bill clock.

### Ledger and concurrency

All amounts are integer paisa. `paid_amount` remains total confirmed settlement for backward compatibility; missing `offset_amount` is zero. External confirmed payments equal `paid_amount - offset_amount`. Pending amounts reserve the unsettled remainder and do not count as paid. Shared payment helpers drive the UI, reminders and repayment limits.

`mutual_offsets` stores immutable version-1 records: sorted participant pair, currency, trigger, timestamp, equal-sum allocation arrays on both sides (debt ID, bill ID, amount), and remaining-direction snapshots. `paid_amount` and `offset_amount` increase together for each offset allocation. Original debt amounts are never edited. Fully offset debts become confirmed; partial offsets preserve assigned/accepted status. The database wrapper prohibits updates/deletes of these audit records. Future corrections require new compensating ledger activity, not edits to history; there is no offset reversal endpoint.

Allocation is oldest-first using valid assignment time, falling back to bill publication time, then publication time and stable debt ID as tie-breakers. Debt updates, audit, activity and email-outbox inserts commit in one MongoDB snapshot/majority transaction. Sorted participant write locks serialize publishing, claims, disputes and repayments, including concurrent insertion of new debts. Write conflicts retry through MongoDB; checked updates and invariant validation prevent over-settlement. A no-op invocation writes nothing.

`GET /api/offsets` returns at most 20 records newest-first, with a timestamp/ID cursor (`before`), optional `friend`/`debt` filters and authorized bill titles. `GET /api/offsets/:id` uses the same authorization; missing and forbidden IDs return the same 404. MongoDB `_id` is not returned.

Each new offset creates one in-app activity event per participant. Owed emails are rebuilt from current payable balances immediately before sending; zero-payable messages are cancelled. Reminders also rebuild from current balances and exclude offsets and pending amounts. Already dispatched SMTP mail cannot be recalled; delivery retries retain the existing outbox message ID. Backfill cancels queued historical owed messages for touched debts.

### Preview and backfill existing balances

This is an explicit administrative operation, not part of startup or deployment. Before confirmation:

1. Verify privately that `.env.local` targets the intended `MONGODB_URI` and `MONGODB_DB`; keep credentials out of chat, screenshots, logs and Git.
2. Take a database backup and verify that it can be restored into a separate database. Use your available Atlas backup/export workflow or MongoDB Database Tools with credentials supplied privately. Include debts, bills, users, repayments, offsets, events and outbox records. If your free cluster has no managed backups, make a local encrypted backup first.
3. Pause other ledger writes during the backup if a consistent cross-collection snapshot is unavailable. Run the preview, review its aggregate totals, and only then explicitly confirm. Preview totals can change if users transact before confirmation.

From the repository root:

```sh
# Default: inspect eligible offsets without changing ledger balances or history.
node --env-file=.env.local scripts/backfill-mutual-offsets.mjs

# Explicitly apply, only after backup and preview review.
node --env-file=.env.local scripts/backfill-mutual-offsets.mjs --confirm
```

The script processes stable sorted pairs with the normal service. It prints only pair/offset counts and `offsetPaisa` (counted once per mutual offset, not twice), never private bill content or identities. Connection setup may initialize collections/indexes; preview does not alter debts, users, audits, events or messages. Confirmation commits each pair independently; interrupted runs can safely be rerun. Repeating a completed run produces zero new offsets unless balances have changed. It creates in-app activity but sends no historical emails. Daily reminders continue using only current outstanding balances.

### Automated verification

```sh
npm test
npm run build
```

Tests use isolated local MongoDB replica sets, fictional users and mocked email/AI responses. Smart Offset coverage includes the Rs 500/Rs 200 example through publication and payment, deterministic allocations, generated financial invariants, concurrent publications/payments, rollback, legacy records, exclusions, claims, authorization, pagination, current email/reminder amounts, backfill and interactive UI/history/scoreboard checks. They do not use production credentials or paid AI calls.

## Offline bills and device queue

Open the production app online and sign in **once on each device** before relying on offline use. For iPhone, Safari → Share → **Add to Home Screen** is recommended; open the installed app online once too, since its storage may be separate from a browser tab. Use HTTPS (localhost is also suitable for testing). Wait for the page and offline shell to finish loading before leaving connectivity.

Offline you can view last-synced balances, cached friends/outings and up to 100 recent bills; create or repeat manual food/ride bills; edit quantities, fractional assignments, tax, discounts, fees and multiple payers; save/reopen local drafts; and queue complete bills. Balances remain last-synced estimates. Queued bills do **not** affect friends, debts, emails, reminders, scoreboard or Smart Offset until the server publishes them.

Scanning, friend/profile changes, invitation claims, payment reports, received-payment actions, approvals/rejections and disputes require a connection. No photos, image blobs, OCR text or AI transcripts are stored offline. Cached friends exclude private emails and bank details. Account recovery still requires connectivity.

The device queue shows queued, sending, retrying, needs-attention and sent states. Edit/cancel is available only before the first transmission attempt. Once a request may have reached the server, its content and ID are frozen. Reconciliation checks the original ID before retrying; a confirmed permanent rejection can be copied into a corrected draft. A changed server draft or outing never silently overwrites server changes. Similar bills deliberately created on separate devices remain distinct bills; deduplication applies to the same publication request, not coincidentally identical meals.

Synchronization runs after online startup, when the app becomes visible, on an online event, every 30 seconds while visible, and through **Sync now**. Temporary failures back off, honoring reasonable Retry-After values. Authentication failures preserve the queue and require recovery into the same account. Background Sync is an additional best-effort trigger where supported. **iPhone/Safari may require opening the app online**; sending while closed is not guaranteed. Friends receive a queued bill only after successful synchronization.

**Offline storage** shows last sync, unsent count and approximate origin storage use. Clearing read-only cache preserves drafts/queue. Clearing all offline data requires confirmation and warns about unsent bills; it cannot undo work that already reached the server. Browser storage eviction, private browsing, uninstalling, or clearing site data can remove unsent bills. Local storage is not a cloud backup. Read-only data is cached again on the next successful online refresh.

### Storage and publication design

- IndexedDB `paisay-dou-offline`, database version **1**; cached-state and draft schema **1**; publication payload schema **1**. Stores: `meta`, `cached_state`, `drafts`, `outbox`, `auth`.
- Records are user-scoped. Only the current opaque session token is kept for sync, separately from sanitized snapshots. An online 401/403 never opens cached private data. Legacy allowlisted drafts migrate transactionally; the emergency localStorage backup is removed only after commit. Draft-to-queue linkage prevents resurrection after a crash between enqueue and editor cleanup.
- Shared page/worker synchronization uses Web Locks plus an expiring IndexedDB lease. Every transmission transition is durable. Sent/cancelled lightweight metadata expires after 30 days; unsent payloads do not expire automatically.
- `POST /api/offline-publications` and creator-only `GET /api/offline-publications/:requestId` use a unique `(creator_id, request_id)` MongoDB index and canonical SHA-256 normalized-payload fingerprint. Published bill, debts, Smart Offset, events, email-outbox records and completion record commit in one transaction, reusing online publication accounting. Changed content under an accepted ID returns 409. Permanent rejection is recorded durably before a corrected request is offered. Server records are retained for long-term duplicate protection.
- `scripts/build-pwa.mjs` generates the hashed asset list and `dist/sw.js`; shell version is `v1-<content hash>` (recorded in `dist/pwa-build.json`). Cache API contains only the public shell and static assets, never API responses. New workers wait for old tabs to close, delete obsolete shell caches on activation, and preserve IndexedDB. Unsupported queue payload versions require review; never clear the queue to upgrade.

### Safe offline verification (no paid API calls)

```sh
npm test
npm run build
node tests/pwa-smoke-server.mjs
```

The smoke server uses a disposable local MongoDB replica set and mocked email transport. It does not read `.env.local`, use production accounts or call AI/email providers. MongoDB's test binary must be available (the test dependency can download it once).

1. Open the printed local URL, restore test Alice using the printed **test-only** code, and allow the service worker to install. Check a never-initialized browser first: it explains the online setup requirement.
2. In the smoke-server terminal enter `offline` to stop the origin server. Close and reopen the tab at the same URL. The cached app must open; payment controls must be disabled. Test at 390px width.
3. Create a manual bill: name **Offline browser dinner**, item **Dinner**, quantity 1, unit price Rs 500, explicit tax 0, participants Alice/Bob, payer Alice, assign the item to Bob. Send it; it must appear in the device queue without changing balances. Close/reopen again while offline.
4. Enter `online` in the terminal, then foreground the app. Automatic sync (or Sync now) publishes it. Enter `verify` in the terminal: it asserts one new bill/debt, Rs 200 Smart Offset against the seeded reverse debt, Rs 300 remaining, one offset event, two bill events, and mocked notifications.
5. Reload: the queue must remain Sent. Run `verify` again, then `quit` to clean up the disposable database. A genuine airplane-mode check on a physical iPhone is recommended before a release.

Automated tests cover account isolation, auth rejection, sanitization/migration, crash-safe draft/queue handling, concurrent tabs/lease recovery, retry/backoff, source-draft deduplication, immutable attempted requests, permanent conflicts, transaction rollback, lost-response reconciliation, worker cache exclusions/upgrades, offline editor arithmetic and clear-data confirmation. They do not spend AI tokens.
