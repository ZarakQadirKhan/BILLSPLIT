import {draftDefaults} from '../draft-work.js';
import {draftSnapshot} from '../../shared/bill-snapshot.js';
export const DB_VERSION=2,CACHE_VERSION=1,DRAFT_VERSION=1;
export const DB_NAME='paisay-dou-offline';
const stores=['meta','cached_state','drafts','outbox','auth','guest_queue'];
const key=(userId,id)=>JSON.stringify([userId,id]);
const photoKey=(userId,personId)=>key(userId,'profile-photo:'+personId);
const legacyPhotoKey=userId=>key(userId,'own-profile-photo');
const photoVersions=state=>new Map([...(state.people||[]),state.user].filter(p=>p.photoVersion).map(p=>[p.id,p.photoVersion]));
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>o[k]!==undefined).map(k=>[k,o[k]]));
export function sanitizeState(state){
 if(!state?.user?.id)throw Error('No active profile');
 const person=p=>({...pick(p,['id','name','username','claimed']),...typeof p.photoVersion==='string'?{photoVersion:p.photoVersion}:{}});
 const photoVersion=typeof state.user.photoVersion==='string'?state.user.photoVersion:null;
 const bills=(state.bills||[]).slice(0,100).flatMap(b=>{try{return [{...draftSnapshot(b),publishedAt:b.publishedAt,createdAt:b.createdAt,...b.directDebt===true?{directDebt:true}:{}}];}catch{return [];}});
 return {user:{...person(state.user),photoVersion,whatsAppLinked:state.user.whatsAppLinked===true},guests:(state.guests||[]).map(g=>({...person(g),guest:true})),billGuests:(state.billGuests||[]).map(g=>({...person(g),guest:true})),people:(state.people||[]).map(person),outings:(state.outings||[]).map(o=>({id:o.id,title:o.title,members:[...o.members],creatorId:o.creatorId,version:o.version})),bills,
  debts:(state.debts||[]).filter(d=>d.debtor_id===state.user.id||d.creditor_id===state.user.id||(state.guests||[]).some(g=>g.id===d.debtor_id)).map(d=>pick(d,['id','bill_id','debtor_id','creditor_id','guest_owner_id','amount','paid_amount','offset_amount','group_offset_amount','pending_amount','status','assigned_at'])),repayments:[],events:[],scoreboard:[],friendRequests:[],emailDelivery:null};
}
export function createOfflineStore({indexedDB=globalThis.indexedDB,name=DB_NAME}={}){
 let opening;
 const open=()=>opening??=(new Promise((resolve,reject)=>{
  if(!indexedDB)return reject(Error('Offline storage is unavailable.'));
  const r=indexedDB.open(name,DB_VERSION);
  r.onupgradeneeded=()=>{for(const s of stores)if(!r.result.objectStoreNames.contains(s)){const store=r.result.createObjectStore(s,{keyPath:'id'});store.createIndex('userId','userId');}};
  r.onerror=()=>{opening=null;reject(Error('Offline storage could not open.'));};
  r.onblocked=()=>{opening=null;reject(Error('Close older Paisay Dou tabs to update offline storage.'));};
  r.onsuccess=()=>{r.result.onversionchange=()=>{r.result.close();opening=null;};resolve(r.result);};
 }));
 const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(Error('Offline storage write failed.'));});
 async function transaction(names,fn,mode='readwrite'){
  const db=await open(),tx=db.transaction(names,mode);const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(Error('Offline storage transaction failed.'));});
  const access=s=>tx.objectStore(s);
  try{const value=await fn(access,req);await done;return value;}catch(e){try{tx.abort();}catch{}await done.catch(()=>{});throw e;}
 }
 async function clearPhotos(t,r,userId,versions=new Map()){
  const rows=await r(t('meta').index('userId').getAll(userId));
  for(const row of rows){
   if(!row.blob)continue;
   if(row.personId && versions.get(row.personId)===row.version)continue;
   if(row.id===legacyPhotoKey(userId) && versions.get(userId)===row.version)
    await r(t('meta').put({...row,id:photoKey(userId,userId),personId:userId}));
   await r(t('meta').delete(row.id));
  }
 }
 async function photoAccess(t,r,personId,version,token){
  const auth=await r(t('auth').get('current'));
  if(!token||auth?.token!==token)return null;
  const cached=await r(t('cached_state').get(auth.userId));
  if(cached?.state.user.whatsAppLinked!==true||photoVersions(cached.state).get(personId)!==version)return null;
  return auth.userId;
 }
 const get=(s,id)=>transaction([s],(t,r)=>r(t(s).get(id)),'readonly');
 const list=(s,userId)=>transaction([s],(t,r)=>r(t(s).index('userId').getAll(userId)),'readonly');
 const put=(s,row)=>transaction([s],(t,r)=>r(t(s).put(row)));
 return {open,transaction,get,list,put,key,
  async close(){if(opening)(await opening).close();opening=null;},
  async bind(state,token,isCurrent=()=>true){
   const snapshot=sanitizeState(state),userId=state.user.id,at=Date.now();
   await transaction(['auth','meta','cached_state','guest_queue'],async(t,r)=>{
    for(const guest of snapshot.guests)await r(t('guest_queue').delete(guest.id));
    if(!isCurrent())throw Error('Session changed');
    const prior=await r(t('auth').get('current'));
    if(prior && prior.token!==token)await clearPhotos(t,r,prior.userId);
    await clearPhotos(t,r,userId,snapshot.user.whatsAppLinked?photoVersions(snapshot):new Map());
    await r(t('auth').put({id:'current',userId,token}));
    await r(t('meta').put({id:'active',userId}));
    await r(t('cached_state').put({id:userId,userId,schemaVersion:CACHE_VERSION,state:snapshot,lastSync:at}));
    if(!isCurrent())throw Error('Session changed');
   });
   return at;
  },
  async savePhoto(personId,version,token,blob){
   if(blob.type!=='image/jpeg'||!blob.size||blob.size>256*1024)return;
   await transaction(['auth','cached_state','meta'],async(t,r)=>{
    const userId=await photoAccess(t,r,personId,version,token);
    if(userId)await r(t('meta').put({id:photoKey(userId,personId),userId,personId,version,blob}));
   });
  },
  async profilePhoto(personId,version,token){
   return transaction(['auth','cached_state','meta'],async(t,r)=>{
    const userId=await photoAccess(t,r,personId,version,token);
    if(!userId)return null;
    const photo=await r(t('meta').get(photoKey(userId,personId)))||
      (userId===personId?await r(t('meta').get(legacyPhotoKey(userId))):null);
    return photo?.version===version?photo.blob:null;
   },'readonly');
  },
  async markWhatsAppUnlinked(token){
   await transaction(['auth','cached_state','meta'],async(t,r)=>{
    const auth=await r(t('auth').get('current'));
    if(!token||auth?.token!==token)return;
    await clearPhotos(t,r,auth.userId);
    const saved=await r(t('cached_state').get(auth.userId));
    if(saved)await r(t('cached_state').put({...saved,state:sanitizeState({user:{...saved.state.user,whatsAppLinked:false}})}));
   });
  },
  async invalidate(token){await transaction(['auth','meta'],async(t,r)=>{const a=await r(t('auth').get('current'));if(!token||a?.token===token){if(a)await clearPhotos(t,r,a.userId);await r(t('auth').clear());await r(t('meta').delete('active'));}});},
  async cached(token){return transaction(['auth','meta','cached_state'],async(t,r)=>{const a=await r(t('auth').get('current')),active=await r(t('meta').get('active'));if(!token||a?.token!==token||a.userId!==active?.userId)return null;const row=await r(t('cached_state').get(a.userId));return row?.schemaVersion===CACHE_VERSION?row:null;},'readonly');},
  async saveDraft(userId,id,bill){const snapshot=draftSnapshot(bill);await transaction(['drafts','outbox'],async(t,r)=>{if(!bill._queueId&&(await r(t('outbox').index('userId').getAll(userId))).some(x=>x.draftId===id&&x.status!=='cancelled'))return;await r(t('drafts').put({id:key(userId,id),localId:id,userId,schemaVersion:DRAFT_VERSION,bill:snapshot,...bill._draftDefaults?{defaults:draftDefaults(bill._draftDefaults)}:{},queueId:bill._queueId||null,updatedAt:Date.now()}));});},
  async deleteDraft(userId,id){await transaction(['drafts'],(t,r)=>r(t('drafts').delete(key(userId,id))));},
  async migrateDrafts(userId,storage){
   const legacyKey=`tab-together-drafts:${userId}`;let raw,serialized;
   try{serialized=storage.getItem(legacyKey);if(!serialized)return;raw=JSON.parse(serialized);}catch{return;}
   if(!Array.isArray(raw))return;
   const rows=raw.flatMap(row=>{try{if(typeof row.id!=='string'||!Number.isFinite(row.updatedAt))return [];return [{id:key(userId,row.id),localId:row.id,userId,schemaVersion:DRAFT_VERSION,queueId:typeof row.queueId==='string'?row.queueId:null,bill:draftSnapshot(row.bill),...row.defaults?{defaults:draftDefaults(row.defaults)}:{},updatedAt:row.updatedAt}];}catch{return [];}});
   await transaction(['drafts','outbox'],async(t,r)=>{const queued=await r(t('outbox').index('userId').getAll(userId));
     // Another tab may have cleared or replaced the backup while we waited for IndexedDB.
     if(storage.getItem(legacyKey)!==serialized)return;
     for(const row of rows){if(!row.queueId&&queued.some(x=>x.draftId===row.localId&&x.status!=='cancelled'))continue;const old=await r(t('drafts').get(row.id));if(!old||old.updatedAt<row.updatedAt)await r(t('drafts').put(row));}});
   // Preserve any legacy draft written by another tab during migration.
   const current=storage.getItem(legacyKey);if(current===serialized)storage.removeItem(legacyKey);
  },
  async clear(userId,all=false){await transaction(all?stores:['cached_state','meta'],async(t,r)=>{if(!all)await clearPhotos(t,r,userId);const names=all?stores:['cached_state'];for(const s of names){const rows=await r(t(s).index('userId').getAll(userId));for(const row of rows)await r(t(s).delete(row.id));}});},
  async lease(owner,now=Date.now(),ttl=60000){return transaction(['meta'],async(t,r)=>{const old=await r(t('meta').get('sync-lease'));if(old&&old.until>now&&old.owner!==owner)return false;await r(t('meta').put({id:'sync-lease',owner,until:now+ttl}));return true;});},
  async release(owner){await transaction(['meta'],async(t,r)=>{const old=await r(t('meta').get('sync-lease'));if(old?.owner===owner)await r(t('meta').delete('sync-lease'));});},
 };
}
export const offlineStore=createOfflineStore();
