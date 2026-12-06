import {offlineStore} from './storage.js';
import {billAudience} from '../../shared/calculations.js';
import {isGuestId} from '../../shared/guests.js';
import {syncGuests} from './guests.js';
import {safeErrors,UNSENT} from './outbox.js';
import {publicationPayload,fingerprint,PUBLICATION_VERSION} from '../../shared/publication.js';
export const SYNC_TAG='paisay-publications-v1';
export const retryDelay=(attempt,random=Math.random,retryAfter=0)=>Math.max(Math.min(3600000,retryAfter),Math.min(300000,2000*2**Math.min(attempt,8))*(0.75+random()*0.5));
export function retryAfterMs(value,now=Date.now()){const n=Number(value);return !value?0:Math.min(3600000,Math.max(0,Number.isFinite(n)?n*1000:Date.parse(value)-now||0));}
export async function syncOutbox({store=offlineStore,fetcher=globalThis.fetch,locks=globalThis.navigator?.locks,now=Date.now,random=Math.random,onChange=()=>{}}={}){
 if(globalThis.navigator?.onLine===false)return;
 const owner=globalThis.crypto.randomUUID();
 async function work(){
  if(!await store.lease(owner,now()))return;
  try{
   const auth=await store.get('auth','current');if(!auth)return {authRequired:true};
   const cached=await store.get('cached_state',auth.userId);
   if(cached?.state?.user?.whatsAppLinked!==true)return;
   await syncGuests(auth,store,fetcher);
   const rows=(await store.list('outbox',auth.userId)).filter(r=>UNSENT.includes(r.status)&&r.status!=='needs_attention'&&r.nextRetryAt<=now()).sort((a,b)=>a.createdAt-b.createdAt||a.operationId.localeCompare(b.operationId));
   for(const candidate of rows){

    // A reconciliation read and a publish may run back to back on browsers without Web Locks.
    if(!await store.lease(owner,now(),90000))break;
    const currentAuth=await store.get('auth','current');if(currentAuth?.token!==auth.token||currentAuth?.userId!==auth.userId)break;
    let row=await store.get('outbox',candidate.id);if(!row||!UNSENT.includes(row.status)||row.status==='needs_attention')continue;
    async function update(fields){await store.transaction(['outbox'],async(t,r)=>{const live=await r(t('outbox').get(row.id));if(live&&live.status!=='sent'&&live.status!=='cancelled'&&live.fingerprint===row.fingerprint)await r(t('outbox').put({...live,...fields,updatedAt:now()}));});await onChange();}
    // A second tab can queue or edit a bill while the guest uploads are running.
    // Check the dependencies of this exact fingerprint before freezing it.
    const guestRows=await Promise.all((row.payload?.bill?billAudience(row.payload.bill):[])
      .filter(isGuestId).map(id=>store.get('guest_queue',id)));
    if(guestRows.some(g=>g?.userId===auth.userId&&!g.synced)){
      if(row.lastError!=='guest_sync')await update({lastError:'guest_sync'});
      continue;
    }
    try{
     if(row.schemaVersion!==PUBLICATION_VERSION||await fingerprint(publicationPayload(row.payload.bill,row.payload.base))!==row.fingerprint){await update({status:'needs_attention',lastError:'schema_version'});continue;}
    }catch{await update({status:'needs_attention',lastError:'bill_validation'});continue;}
    async function send(path,body){
     const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),body?55000:20000);
     try{return await fetcher('/api/offline-publications'+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${auth.token}`,...body?{'Content-Type':'application/json'}:{}},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:controller.signal});}finally{clearTimeout(timer);}
    }
    async function handle(response){
     if(response.status===401){await update({status:'retrying',lastError:'auth'});await store.invalidate(auth.token);return 'auth';}
     if(response.status===428){
      await store.markWhatsAppUnlinked(auth.token);
      await update({status:'retrying',lastError:'whatsapp_link_required',nextRetryAt:0});
      return 'stop';
     }
     if([408,429,500,502,503,504].includes(response.status)){
      const delay=retryAfterMs(response.headers?.get('Retry-After'),now());
      await update({status:'retrying',lastError:'temporary',retryNotBefore:now()+delay,nextRetryAt:now()+retryDelay(row.attemptCount,random,delay)});
      return 'stop';
     }
     let data;try{data=await response.json();}catch{throw Error('network');}
     if(!response.ok||data.status==='rejected'){
      const category=Object.hasOwn(safeErrors,data.code)?data.code:'bill_validation';
      await update({status:'needs_attention',lastError:category,definitelyRejected:data.status==='rejected'});return 'failed';
     }
     if(!data.bill?.id||data.bill.status!=='published'||data.requestId!==row.requestId)throw Error('network');
     await update({status:'sent',serverBillId:data.bill.id,payload:null,lastError:null,nextRetryAt:0,sentAt:now()});return 'sent';
    }
    const attempted=row.transmissionStarted;
    // Claim and freeze in one transaction; editing/cancelling cannot race it.
    row=await store.transaction(['outbox','auth'],async(t,r)=>{const live=await r(t('outbox').get(row.id)),a=await r(t('auth').get('current'));if(!live||!['queued','retrying','syncing'].includes(live.status)||live.fingerprint!==row.fingerprint||a?.token!==auth.token)return null;const next={...live,status:'syncing',transmissionStarted:true,attemptCount:live.attemptCount+1,updatedAt:now()};await r(t('outbox').put(next));return next;});if(!row)continue;
    await onChange();
    try{
     if(attempted){const status=await send('/'+encodeURIComponent(row.requestId));if(status.status!==404){const outcome=await handle(status);if(['auth','stop'].includes(outcome))break;continue;}}
     const response=await send('',{requestId:row.requestId,schemaVersion:row.schemaVersion,...row.payload,fingerprint:row.fingerprint});
     const outcome=await handle(response);if(['auth','stop'].includes(outcome))break;
    }catch{await update({status:'retrying',lastError:'network',nextRetryAt:now()+retryDelay(row.attemptCount,random)});break;}
   }
   // Only terminal lightweight metadata expires, never unsent payloads.
   await store.transaction(['outbox'],async(t,r)=>{for(const row of await r(t('outbox').index('userId').getAll(auth.userId)))if(['sent','cancelled'].includes(row.status)&&row.updatedAt<now()-30*86400000)await r(t('outbox').delete(row.id));});
  }finally{await store.release(owner);}
 }
 return locks?.request?locks.request('paisay-sync-v1',{ifAvailable:true},lock=>lock?work():undefined):work();
}
