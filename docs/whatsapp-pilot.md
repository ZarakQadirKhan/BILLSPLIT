# WhatsApp test-number pilot

Use Meta’s supplied test business number as the bot. Each of the five participants uses their existing WhatsApp account as a recipient. Paisay Dou uses its existing MongoDB, calculator, assistant, OpenAI spending guard and payment approval flow.

## 1. Collect the pilot settings privately

1. In **Meta for Developers → My Apps**, open the pilot app, or create one with the **Connect on WhatsApp** use case and a business portfolio. Open **Use cases → Customize → Connect on WhatsApp → Quickstart → Start using the API**. Some dashboards show **WhatsApp → API Setup** in the left sidebar. Keep the supplied test sender selected under **From**.
2. Under **API Setup**, copy **Phone number ID** and **WhatsApp Business Account ID** (also labeled **Messaging account ID**). The phone number ID identifies the sender resource. The **From** phone number itself is the number your testers message.
3. Revoke the access token that was visible in the earlier screenshot from the issuing integration or system user. Generate a fresh temporary **Access token** in **API Setup** with access to the test account. Check its expiry in Meta. The messaging permission is needed to download media and reply. Managing the account’s app subscription via Graph also needs the WhatsApp business management permission. Keep tokens private.
4. In **App settings → Basic**, choose **Show** beside **App secret**. Keep this value separate from the access token.
5. In **API Setup → To → Manage phone number list** (or **Add recipient**), enter the country code and number of each tester. Complete Meta’s verification on that phone. Add up to five. Record those same approved international numbers for the server allowlist. [Meta’s Cloud API setup guide](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started)

In **Vercel → billsplit → Settings → Environment Variables**, set the following **Production** values privately. Apply them in a fresh deployment when ready for the live test.

| Variable | Source |
| --- | --- |
| `WHATSAPP_ACCESS_TOKEN` | Fresh token for the test messaging account from Meta |
| `META_APP_SECRET` | App secret from Meta’s Basic settings |
| `WHATSAPP_PHONE_NUMBER_ID` | Test sender’s numeric Phone number ID |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | Numeric WhatsApp Business Account / Messaging account ID |
| `WHATSAPP_TEST_RECIPIENTS` | Your list of one to five approved numbers, comma-separated, with country codes and digits only |
| `WHATSAPP_VERIFY_TOKEN` | A private random value you generate once, e.g. locally with `openssl rand -hex 32`. Paste the same value into Meta's webhook form. |
| `WHATSAPP_GRAPH_VERSION` | Optional. Use the supported version in Meta’s API Setup request example. The implementation defaults to `v23.0`. |

Existing server variables `MONGODB_URI`, `MONGODB_DB`, `OPENAI_API_KEY` and `OPENAI_BUDGET_USD` continue to apply. All AI routes share the existing cumulative spending cap. Keep the existing email settings for normal payment notifications. Store credentials only in private server settings. The app generates each user's ten-minute linking code, confirmation tokens and message IDs. Vercel Queues uses the deployment’s identity and needs no additional API key. The queue trigger is declared in vercel.json. Queues and functions consume Vercel plan allowances. [Vercel queue setup](https://vercel.com/docs/queues/quickstart) · [Vercel queue usage](https://vercel.com/docs/queues/pricing)

## 2. Connect Meta after deployment

1. Open the deployed project's **Production domain** in Vercel. Copy its HTTPS origin. The **Callback URL** is that origin followed by **/api/whatsapp/webhook**. The callback must be reachable from the public internet without a Vercel login or preview protection.
2. In Meta, open **Connect on WhatsApp → Configuration → Webhook → Edit** (older layout **WhatsApp → Configuration**). Paste the callback URL and the exact **WHATSAPP_VERIFY_TOKEN**. Click **Verify and save**. The GET challenge returns its plain-text challenge only for a matching verification token.
3. In **Webhook fields → Manage** select **Subscribe** beside **messages** on the **WhatsApp Business Account** object. This single field includes text, image, audio and delivery status updates. Leave unrelated fields alone.
4. Verify the app subscription on the specific test messaging account. In Meta’s Graph API Explorer, use the pilot app and an authorized token with WhatsApp business management access. GET **/{WABA-ID}/subscribed_apps** and look for your app. If missing, POST to the same path and repeat GET. Selecting the webhook field and subscribing the account are distinct settings. [Meta webhook setup](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/) · [Meta’s account subscription request](https://www.postman.com/meta/whatsapp-business-platform/request/c1ai24q/subscribe-to-your-waba)

## 3. Verify from an approved test phone

1. Send **Outstanding** to the test **From** number. An unlinked sender should receive linking guidance.
2. Sign in to Paisay Dou, open **Your profile → WhatsApp pilot → Generate link code**, and send the displayed **LINK** message from your approved phone. Return to the profile, select **Refresh linking status**, check the last four digits and tap **Approve this phone**. The WhatsApp sender and signed-in account must both participate. **Unlink WhatsApp** revokes this binding and its pending confirmations.
3. Send a receipt photo with clearly legible item prices (JPG, PNG or WebP up to 2 MB). Add a voice note of 0.5–45 seconds using the WhatsApp microphone. Speak Urdu, English, or both and describe who ate, who paid and the tax. The pilot supports WhatsApp Ogg/Opus notes up to 2 MB. Other audio attachments can be re-recorded as notes. Text also works on its own.
4. For a predictable split, say “One karahi cost Rs 1,000. Sara and I shared it equally, I paid, and there was no tax.” Use the name of a friend already eligible for your bills. Check that the English review shows Rs 500 each and Rs 500 payable to you before any Smart Offset. For a ride, send **NEW BILL**, then give the fare, riders and payer.
5. Describe a correction or open the same private draft in **Your bills**. Send **REVIEW** to request a fresh split. For long reviews send **NEXT** until you see the confirmation instruction. Send **YES** after reading it. A plain YES requires a matching Meta delivery or read receipt. Quoting that final review explicitly associates the reply with it, even if the delivery receipt is delayed. A plain YES arriving within the same timestamp second may require a fresh review to avoid confirming an earlier message. Changed or expired reviews require review again.
6. Test **I owe**, **Owed to me**, **Pending** and **Outstanding**. From the debtor's linked phone, describe an external repayment with the recipient, bill and amount. Check the allocation, then reply **YES** to report it. The recipient uses Paisay Dou’s existing approval flow. Regular in-app and email notifications still apply. Self-claiming is unavailable in this build; assign each portion in chat or in the editor.

## Delivery and troubleshooting

- Signed webhook POSTs are checked against **X-Hub-Signature-256** over the unchanged bytes and filtered by both configured Meta IDs. Only inbound messages create reply work. Status callbacks never trigger replies. The destination and quoted message ID come from the verified inbound envelope.
- MongoDB deduplicates Meta message IDs and serializes work per sender. Vercel acknowledges ingestion after durable queue acceptance. Each queue job contains just an opaque ID. A failed enqueue returns HTTP 503 so Meta can retry. Known duplicate jobs are safe. Local Express runs the same processor directly for local tests. Old messages are checked against the sender's processed timestamp and the 24-hour reply window.
- An explicitly rejected rate-limited send or expired token can be retried within the reply window. Replace an expired token privately in Vercel and redeploy. Check **Your profile → WhatsApp pilot → Refresh linking status** for delivery problems. Check the function and queue status in Vercel. A message already accepted by Meta can subsequently fail delivery, e.g. if the recipient is no longer approved.
- The send boundary deliberately favors avoiding duplicates. If Meta may have accepted an outbound request but its acknowledgment is lost, automatic delivery stops for that reply. Check **Your bills** or **Pending** to see the authoritative outcome, then send a fresh **REVIEW** or balance request. The app cannot promise external exactly-once delivery across a network failure.
- For media failures, crop the receipt, resend a fresh photo, shorten the voice note or send text. Continue editing the saved draft in the app during a provider outage or after the OpenAI cap is reached. Raw photos, audio, and transcription text are kept out of MongoDB, logs and offline storage. Inbound typed messages and media IDs are transient queue inputs. The typed linking secret is hashed on ingestion. Completed inbox rows remove input, phone, pending reply and media references; deduplication receipts expire after eight days.
- If nothing arrives, check that both test IDs match, the participant is approved in Meta and listed in Vercel, the token is current, the messages subscription is active, and the production queue consumer is deployed. Meta's dashboard sample events may contain placeholder IDs that the pilot correctly ignores. Use a real approved handset for the final acceptance run.

The pilot requires no personal sender registration or production business verification. A real business sender is needed to use your own branded number and onboard recipients beyond the test list. Production onboarding, scaling permissions and any required business verification are separate. Templates, proactive reminders and broadcasts are outside this reply-only integration. [Meta platform guide](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview)
