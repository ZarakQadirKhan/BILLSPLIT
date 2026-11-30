import {createHash} from 'node:crypto';
// The connector must verify Meta's signature before constructing this event.
// Reply routing lives outside the assistant and has no model-controlled fields.
export async function replyToVerifiedInbound({sender,messageId,input}, {linkedAccount,assistant,reply}){
  if(typeof sender!=='string'||!sender||typeof messageId!=='string'||!messageId)throw Error('Missing inbound identity.');
  const account=await linkedAccount(sender);
  const result=account?await assistant.turn({account,conversationId:'wa-'+createHash('sha256').update(sender).digest('hex'),messageId,input}):
    {reply:'Open Paisay Dou and link this number before requesting private bill information.'};
  await reply({to:sender,inReplyTo:messageId,content:result.reply});
}
