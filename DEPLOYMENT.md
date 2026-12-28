# Deploy for $0: Vercel Hobby + MongoDB Atlas Free

The app records payments, but never transfers money. Local OCR runs on-device. Optional AI scanning sends a photo to OpenAI and then Google if needed, only after confirmation, without persisting it in our app. Deploying requires your own accounts. No cloud resources are created by building or testing the code.

## 1. Create the free database

1. Sign in at [MongoDB Atlas](https://cloud.mongodb.com/). Create a project called **BILLSPLIT**.
2. Choose **Create → Free / M0**, confirming the price is **$0**. Do not select Flex, a dedicated paid cluster, or paid add-ons. Choose an available nearby region and name the cluster **billsplit**. Skip sample datasets.
3. Create a **database user** with a generated strong password. This is separate from both your Atlas login and app users. Restrict its role to **readWrite** on database **tab_together**.
4. For local setup, add only your current IP under **Network Access**.
5. Open the cluster's **Connect → Drivers → Node.js** instructions. Copy the connection string into your private environment settings, substituting the database user's password (URL-encode special characters). Never paste it in chat or commit it to GitHub.

Official instructions: [create a Free cluster](https://www.mongodb.com/docs/atlas/tutorial/deploy-free-tier-cluster/), [database users](https://www.mongodb.com/docs/atlas/security-add-mongodb-users/), [IP access lists](https://www.mongodb.com/docs/atlas/security/ip-access-list/).

### Vercel connectivity needs a separate network decision

Adding your laptop's IP does not allow Vercel's servers. Vercel Hobby does not provide a dedicated static outbound IP. A commonly used no-cost Atlas setup allows `0.0.0.0/0` (connections from any IP), while still requiring TLS and database credentials. This broadens network exposure: approve it explicitly before changing the allowlist, use a dedicated strong-password user scoped only to this app's database, and never expose its URI in frontend code. Do not enable paid static IP/private networking to work around this without discussing the cost.

## 2. Configure Vercel

1. On [Vercel New Project](https://vercel.com/new), use your **Hobby** account and import **ZarakQadirKhan/BILLSPLIT**.
2. Framework **Vite**; repository root; build **npm run build**; output **dist**; Node.js **24.x**.
3. Add server-only environment variables for **Production**:

   | Variable | Value |
   | --- | --- |
   | `MONGODB_URI` | Private Atlas connection string |
   | `MONGODB_DB` | `tab_together` |

   Do not use a `VITE_` prefix. Preview deployments should use a separate test database and restricted database user, not the production database.
4. Ensure Atlas network access allows the deployment as agreed above.
5. Deploy using the included **.vercel.app** address; no purchased domain is needed.
6. Verify **/api/health** returns `{"ok":true,"database":"mongodb"}`. Test two separate browser profiles: invite, split a bill/ride, mark paid, confirm received, and reopen to verify persistence.

The function reuses its MongoDB connection pool (maximum five application connections per instance). Database indexes are created automatically. Missing credentials fail explicitly; nothing is written to Vercel's ephemeral filesystem. Pushing GitHub changes redeploys only after Vercel has been connected.

## 3. Set up the free Gmail sender

1. Create or choose a dedicated **free personal Gmail account** for this app. Google Workspace is not required. Do not use your normal account password in the app.
2. Enable [Google 2-Step Verification](https://myaccount.google.com/security), then create an [App Password](https://myaccount.google.com/apppasswords) named **Tab Together**. Google explains [App Password eligibility and restrictions](https://support.google.com/accounts/answer/185833). If the option is unavailable, stop and check account eligibility rather than disabling security.
3. Save these in **Vercel → Project Settings → Environment Variables → Production**, then redeploy:

   | Variable | Value |
   | --- | --- |
   | `GMAIL_USER` | The dedicated sender's Gmail address |
   | `GMAIL_APP_PASSWORD` | The generated App Password, without display spaces |
   | `APP_BASE_URL` | Your exact HTTPS `.vercel.app` origin, with no trailing slash |

   These are server-only secrets. Do not paste the App Password into chat or GitHub. Use the same private `.env.local` variables if testing locally; use `http://localhost:5173` for local email links.
4. In the app, save your recipient email in Profile and choose **Send a new code**. Enter the code from Gmail (check spam too). To test with two verified users, publish a share and check for an owed email. **I’ve paid** notifies the recipient in the app. **Confirm received** updates the balance, and **Not received** emails the person who reported the payment.

Google documents a [personal Gmail sending limit](https://support.google.com/mail/answer/22839). This app caps itself more conservatively at **100 attempts in a rolling 24 hours**, including verification and failed attempts. Extra notifications stay queued. No paid sending plan or purchased domain is needed for this setup. Gmail can still block a login from a new server, throttle, or classify mail as spam; successful real delivery must be tested after configuration.

Emails are recorded transactionally in MongoDB, and Vercel `waitUntil` continues sending after the HTTP response. A failed email never reverses a payment update. Automatic retries happen during subsequent app requests; there is no paid queue worker or scheduled always-on retry service. The app shows failed-delivery warnings and supports a manual retry in Profile. Sent/canceled records expire via TTL indexes. SMTP cannot guarantee exactly-once delivery if a connection fails after a provider accepted a message.

Users must verify their email before receiving financial notifications and can opt out in Profile. Verification is not account recovery: users must keep their recovery code. Approval links require the recipient's saved session or recovery code and never change debt status through a GET request.

## 4. Optional: preserve existing local accounts

A source-code push does not migrate your previous SQLite records. The old database and photos remain untouched. Choose a fresh online start or migrate **before anyone uses the online app**:

1. Stop the old app and back up the complete `data/` directory.
2. Create a private `.env.local` containing the MongoDB variables above.
3. Use a new **empty** destination database and run:

```sh
node --env-file=.env.local scripts/migrate-to-mongodb.mjs --confirm
```

Migration runs in a transaction and refuses nonempty destinations. Profiles, sessions, invitations, bills, debts and activity are preserved; photo bytes are deliberately skipped. Existing profiles receive deterministic unique usernames beginning with `user_`, which they can change in Profile. Recovery codes remain valid. A new website origin does not inherit your browser session: use your saved recovery code. Replace localhost in old invitation links with the online address.

No migration is run automatically. The script prints counts, not private data. Back up the hosted data periodically; Atlas Free has no automatic backups.

## Cost and scope

Use only **Vercel Hobby**, **Atlas Free**, a **free personal Gmail sender**, and an optional **Gemini Free Tier project with billing disabled**. No payment gateway, SMS, or paid email provider is configured. Free services have usage/storage limits and can pause or throttle; the code cannot control account upgrades or provider policy changes. Do not accept paid trials or add-ons.

**Explicit paid exception:** the owner has authorized existing OpenAI credit for receipt extraction. Set `OPENAI_API_KEY` privately in Vercel Production. Never prefix it with `VITE_`. GPT-6 Sol reads the image into a table, then GPT-6 Luna converts that table to strict receipt JSON. Missing/disabled OpenAI or failure of either stage skips to Gemini 3.8 Flash, then local OCR if needed. Cached clients with Google-only consent still use only Gemini/OCR. The transcription is available temporarily in the editor, not persisted with bills.

`OPENAI_BUDGET_USD` defaults to $5 **cumulatively across this app**, capped at $5 in code; 0 or an invalid value disables paid scanning. It does not reset monthly or on deployments. MongoDB `ai_budget` and `ai_usage` store numeric usage/reservations with model/stage labels, not receipt content. Do not delete/reset these collections: doing so resets the safeguard. Before EACH stage, the app counts input tokens and atomically reserves that model's input cost plus the maximum 4,096 output tokens. Input over 20,000 tokens or unavailable token counting skips OpenAI. Reservations use cache-write pricing plus 10% headroom. Returned usage reconciles reservations conservatively, even for unusable model output. Missing responses, HTTP errors and timeouts retain the full reservation because their billing is uncertain. There are no paid automatic retries; limits are 3 scans/user/minute, 20/app/UTC day and a shared 65-second OpenAI deadline. The browser allows 100 seconds for OpenAI plus Gemini, then uses OCR.

This is an application safeguard based on published prices, not a provider-side balance or billing guarantee. It cannot see spending by other apps, taxes, account adjustments or future price changes. No auto-top-up or billing setting is enabled by the app. Numeric usage and conservative estimated USD cost are logged safely for verification; the provider dashboard is authoritative. Sol input is conservatively estimated at $2.50/M (cache writes), output at $10/M. Luna input uses $0.125/M (cache writes), output $0.50/M; cache hits may cost less. Sources: [GPT-6 Sol pricing](https://developers.openai.com/api/docs/models/gpt-6-sol), [GPT-6 Luna pricing](https://developers.openai.com/api/docs/models/gpt-6-luna), [token counting](https://developers.openai.com/api/docs/guides/token-counting). OpenAI requests use `store:false` without tools or conversation history. Provider retention policies still apply.

## Optional Gemini receipt reader

Save `GEMINI_API_KEY` privately in Vercel Production, never with a `VITE_` prefix. The Gemini fallback is pinned to `gemini-3.8-flash`; the app never enables Google billing. Confirm the key's Google project is Free Tier with no billing account. A key alone does not let our code verify billing status.

`GEMINI_DAILY_LIMIT` defaults to 20 app-wide attempts per UTC day (maximum 100; 0 disables Gemini). This is an app safeguard, NOT Google's advertised quota. It is shared atomically through MongoDB across server instances; only counters are stored. Each user is limited to 3 scans/minute. Provider 429 responses trigger a shared 60-second cooldown and immediate OCR fallback. Temporary HTTP 502/503/504 failures get at most one retry after a short jittered delay, within the original 25-second deadline; the retry also counts against the daily cap. Long Retry-After delays fall back to OCR instead. Other failures are not retried. Provider quota remains authoritative and can be lower than our cap. Safe logs record statuses and fallback categories only, and the UI explains why OCR was used.

Images are validated, limited to 2 MB after device preparation, and sent inline through an authenticated route with a consent header. Neither request images nor provider error bodies are logged or stored. Interactions use `store:false`; Google's separate free-tier training/review terms still apply. Crop/redact personal data in your photo editor before using Gemini, or choose Private OCR. Request and response schemas, examples and server validation are in `shared/receipt-schema.js`, `server/receipt-prompt.js`, and `server/receipt-scan.js`. Financial calculations remain deterministic. Scanning itself never creates bills or debts.

The current Atlas Free storage limit is 512 MB including indexes. Photos are not stored, leaving space for bill records. Notifications refresh in-app every 30 seconds while visible; there is no background push. Actual payments take place through cash, bank or wallet outside this app. Only recipient confirmation changes a debt to paid.

Sources: [Vercel Hobby](https://vercel.com/docs/plans/hobby), [Atlas Free limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/). Account setup and a successful deployed smoke test are required before claiming the app is live.
## Manual WhatsApp reminders

Deploy the updated API and web app together, then update the Windows relay. Follow the [admin and delivery guide](docs/admin-reminders.md) for role setup, environment settings and the single-phone acceptance test. This release removes the daily email cron.

## Offline PWA release requirements

The offline feature adds no paid service or always-on worker. `npm run build` now also generates `dist/sw.js` and `dist/pwa-build.json` using the actual emitted Vite assets. Deploy the whole `dist` directory and the updated API together. Keep the existing root SPA routing, `/api/**` routing, manifest, PNG icons and `/sw.js` available. Do not serve a generic SPA document as `/sw.js`.

`vercel.json` and the local production server set `/sw.js` to `Cache-Control: no-cache, max-age=0, must-revalidate` and `Service-Worker-Allowed: /`. HTTPS is required outside localhost. Do not add a CDN/service-worker rule that caches authenticated API responses. No new environment variables are needed. MongoDB automatically adds the creator/request unique index on `offline_publications`; transactions still require a replica set.

Version 1 uses IndexedDB database/cache/draft schemas 1 and publication schema 1. Shell cache names are build-derived `paisay-shell-v1-<hash>`. An update waits for old tabs to close, then removes old **static caches only**. Never clear IndexedDB, expire server publication IDs, or reuse request IDs during an upgrade/rollback. Future schema changes must migrate forward transactionally and support old queued payloads or preserve them for explicit review.

Users need one successful online sign-in and completed shell installation on each browser/installed-app storage context. On iPhone, recommend Safari's Add to Home Screen and opening that installed app online once. Manual food/ride creation, cached friends/outings, draft edits and queueing work offline; scanning and all authoritative payment/friend/profile mutations remain online-only. No photos/OCR/transcripts are cached. Queued bills are local until the server confirms publication; no reminders, balance changes or notifications are created beforehand.

Background sending is best effort and may be unavailable on Safari/iOS. Foreground/opening the app online and Sync now use the same durable engine; visible pages also check every 30 seconds. Browser eviction or manual site-data clearing may destroy unsent local work. The app provides storage usage and confirmation before clearing offline data. Explain these limits to users instead of promising delivery while the phone is asleep.

Before releasing, run `npm test`, `npm run build`, and the isolated production smoke test documented in README. That harness stops the actual local origin server, verifies reopening from the cached shell, queues a bill, reconnects, and checks exactly-once bill/debt/Smart Offset/events with mocked email. Do not test offline accounting against the production database or use live scan providers. Also check on a physical iPhone; desktop mobile sizing does not prove every Safari lifecycle behavior.

## Required WhatsApp linking

Existing and new accounts need a verified phone link to access bills. Before rollout, check that the relay is online and each intended phone is approved on both Vercel and the Windows relay. Unapproved numbers must be added by the organizer. Devices with an older offline cache need one online visit to check their link. Linking leaves payment reminder consent separate. For OpenClaw see [Windows relay setup](docs/openclaw-relay.md). For the Meta test sender see [pilot setup and phone test](docs/whatsapp-pilot.md).

## Seven-day payment review

Set a private random `CRON_SECRET` in the Vercel Production environment before deploying. Reuse an existing private cron secret if configured. Keep it out of the client and the Windows relay. Deploy the API, web client and vercel.json together. In Vercel Cron Jobs, check that GET /api/cron/payment-reviews runs at 04:00 UTC daily. Requests need the matching Bearer secret. Missing or incorrect authorization returns 401. Inspect function logs for failed runs and nonzero failed counts. This endpoint processes real money records immediately when due. Test with the isolated database using `node --test tests/payment-review.test.js`.

The authenticated OpenClaw reminder poll also checks up to five due reports per poll using its existing credentials. No relay update is required. The daily schedule processes up to 100 due reports per run even if the laptop is offline. Larger backlogs drain over further runs. The schedule and relay share transactional checkpoints. Monitor both because review deadlines are processed on the next successful run.

- New eligible reports get a seven-day review period. Pending reports from before rollout receive seven days from their first review job. Old shares without a repayment report stay manual.
- In-app notices go to the recipient on reporting, day three and day six. A late job skips obsolete notices and gives at least 24 hours after the final in-app warning. It does not wait for a read receipt.
- The final warning also enters the existing WhatsApp queue for opted-in linked recipients. Handoff rechecks the link, permission, pilot list and payment status. Delivery requires the Windows relay. Stale warnings expire and do not fall back to email.
- Previously rejected shares, disputed reports and inconsistent records require manual review. Immediate guest and recipient-recorded payments do not enter the timer.
- The automatic decision applies only the reported allocations, runs Smart Offset and notifies both parties. It does not verify a bank transfer. The recipient can reverse the full automatic decision, including all its bill allocations, under Payments → Settled → Not received. A note is required. Existing unrelated credits and offsets stay intact.
- Disabling only the cron does not pause the relay checks. To pause processing operationally, disable the cron and stop the reminder poll. Existing deadlines remain stored.

### Sync performance checks

The main API in `vercel.json` targets Mumbai (`bom1`) to match the configured Atlas cluster in `ap-south-1`. Confirm the production cluster region before deploying to another environment. The WhatsApp consumer keeps its existing deployment configuration.

In **Admin dashboard → Connection diagnostics**, inspect the last 100 attempts from this open app. Response time measures the request through response headers. Database time comes from the server's ledger transaction and excludes startup, authentication and optional services. Sync time includes local snapshot storage and queue work. Samples live in memory and reset on reload.

On a signed-in launch, monitor the initial state request, followed by activity. A large account receives recent bills and open balances first. An incomplete stream never replaces a saved snapshot. Subsequent state requests send a random cursor. A warm function can return only changed rows. An expired or unknown cursor, another account or another instance gets a fresh authorized snapshot. A cursor never authorizes a read. MongoDB still reads the ledger on refresh.

A failed refresh triggers a health check. After 1, 2, 4, 8 and 15 second waits, retries continue every 30 seconds while visible. Reopening the app or restoring connectivity requests a refresh. These timers do not override individual publication backoff or automatically repeat payment submissions.
