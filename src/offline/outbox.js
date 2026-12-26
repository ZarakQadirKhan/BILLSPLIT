import {billAudience,id} from '../../shared/calculations.js';
import {publicationPayload,fingerprint,PUBLICATION_VERSION} from '../../shared/publication.js';
import {offlineStore} from './storage.js';
export const UNSENT=['queued','syncing','retrying','needs_attention'];
export const safeErrors={guest_sync:'Waiting for the guest to sync before sending this bill.',guest_creditor:"An older version blocked this payment to a guest. Open a corrected copy to send the bill.",network:'Connection lost. Your bill is saved on this device. We’ll check its status when you reconnect.',temporary:'The server couldn’t confirm this bill. It’s saved on this device and will retry automatically.',auth:'Reconnect and recover your profile to send this bill.',friend_changed:'A selected friend is no longer available. Refresh your friends and correct a copy.',recipient_unjoined:'Someone receiving repayments has not joined yet.',outing_changed:'This outing or its members changed. Choose an available outing in a corrected copy.',draft_conflict:'The server draft changed on another device. Review it or make a new local copy.',payload_conflict:'This request has different saved content. Reconcile before creating a corrected copy.',schema_version:'This bill needs review after an app update. Copy it into a current draft.',bill_validation:'Review items, assignments, tax, totals and payers in a corrected copy.',storage:'Device storage is unavailable. Keep this page open and free some space.'};
export async function enqueue(userId,bill,{store=offlineStore,operationId=id(),queuedOffline=true}={}){
 const payload=publicationPayload(bill,bill.id?{id:bill.id,version:bill.version}:null),digest=await fingerprint(payload),now=Date.now();
 const row={id:store.key(userId,operationId),operationId,requestId:operationId,userId,queuedOffline,type:'publish_bill',draftId:bill._localDraftId||null,schemaVersion:PUBLICATION_VERSION,payload,fingerprint:digest,title:payload.bill.title,participants:billAudience(payload.bill),createdAt:now,updatedAt:now,status:'queued',attemptCount:0,nextRetryAt:0,lastError:null,transmissionStarted:false,serverBillId:null};
 return store.transaction(['outbox','drafts'],async(t,r)=>{
  if(row.draftId){const prior=(await r(t('outbox').index('userId').getAll(userId))).find(x=>x.draftId===row.draftId&&x.status!=='cancelled');if(prior){if(prior.fingerprint!==digest)throw Error('This draft is already queued. Open it from the device queue to review delivery.');return prior;}}
  if(await r(t('outbox').get(row.id)))throw Error('This queued bill already exists.');await r(t('outbox').add(row));
  if(row.draftId)await r(t('drafts').delete(store.key(userId,row.draftId)));return row;
 });
}
export async function editQueued(userId,operationId,bill,store=offlineStore){
 const payload=publicationPayload(bill,bill.id?{id:bill.id,version:bill.version}:null),digest=await fingerprint(payload);
 return store.transaction(['outbox'],async(t,r)=>{const row=await r(t('outbox').get(store.key(userId,operationId)));if(!row||row.status!=='queued'||row.transmissionStarted)throw Error('Sending already started. Your edits are saved as a separate local draft; reconcile before correcting.');
 const next={...row,payload,fingerprint:digest,title:payload.bill.title,participants:billAudience(payload.bill),updatedAt:Date.now()};await r(t('outbox').put(next));return next;});
}
export async function cancelQueued(userId,operationId,store=offlineStore){return store.transaction(['outbox'],async(t,r)=>{const row=await r(t('outbox').get(store.key(userId,operationId)));if(!row||row.transmissionStarted||row.status!=='queued')throw Error('This bill may have reached the server. Reconcile it first; it cannot be cancelled here.');await r(t('outbox').put({...row,status:'cancelled',payload:null,updatedAt:Date.now()}));});}
export async function retryQueued(userId,operationId,store=offlineStore){await store.transaction(['outbox'],async(t,r)=>{const row=await r(t('outbox').get(store.key(userId,operationId)));if(row&&['retrying','needs_attention'].includes(row.status)&&!(row.retryNotBefore>Date.now()))await r(t('outbox').put({...row,nextRetryAt:0,status:'retrying',updatedAt:Date.now()}));});}
