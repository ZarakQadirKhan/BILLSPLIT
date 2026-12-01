# Bill Assistant and WhatsApp test-number connector

The signed-in app calls GET /api/assistant/web and POST /api/assistant/turn or /api/assistant/confirm. The server supplies the account from the session. A turn contains conversationId, messageId and input. Text uses {kind:"text",text}. Media uses {kind:"audio"|"photo",mime,data,consent:true} with temporary base64. Reuse a message ID when retrying the same input. A confirmation carries {action,token} from the current review. No model tool can invoke the confirm endpoint. Reviews expire after ten minutes. A chat owns one active draft; new and cancel detach it without deleting the draft. Editors share its server ID and version. Only normalized draft fields, essential questions and pending action state persist. The browser keeps its recent text exchange in memory. Message receipts expire after seven days.

## WhatsApp pilot

The test-number connector uses the same assistant, review and confirmation services. See the [WhatsApp pilot guide](whatsapp-pilot.md) for the signed webhook, account linking, durable queue, Meta configuration and phone acceptance test.
