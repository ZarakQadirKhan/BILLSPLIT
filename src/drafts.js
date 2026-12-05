import { useEffect, useRef, useState } from 'react';
import {offlineStore} from './offline/storage.js';
import {signal} from './offline/client.js';
import {draftDefaults,emptyDraft,emptyWorkKey,workKey} from './draft-work.js';
import { id } from '../shared/calculations.js';
const key=userId=>`tab-together-drafts:${userId}`;
import {draftSnapshot} from '../shared/bill-snapshot.js';
export {draftSnapshot} from '../shared/bill-snapshot.js';
export function readDrafts(userId,storage=localStorage) {
  try {const rows=JSON.parse(storage.getItem(key(userId))||'[]');return Array.isArray(rows)?rows.flatMap(r=>{try{if(typeof r.id!=='string')return [];return [{...r,bill:{...draftSnapshot(r.bill),_savedOnDevice:true,...r.defaults?{_draftDefaults:draftDefaults(r.defaults)}:{},_localDraftId:r.id,...r.queueId?{_queueId:r.queueId}:{}}}];}catch{return [];}}):[];}catch{return [];}
}
export function writeDraft(userId,draftId,bill,storage=localStorage) {
  const rows=readDrafts(userId,storage).filter(r=>r.id!==draftId);
  const row={id:draftId,...bill._draftDefaults?{defaults:draftDefaults(bill._draftDefaults)}:{},queueId:typeof bill._queueId==='string'?bill._queueId:null,updatedAt:Date.now(),bill:{...draftSnapshot(bill),_localDraftId:draftId}};
  storage.setItem(key(userId),JSON.stringify([row,...rows]));
  if(typeof window!=='undefined')window.dispatchEvent(new window.Event('tab-drafts-changed'));
}
export function removeDraft(userId,draftId,storage=localStorage) {
  storage.setItem(key(userId),JSON.stringify(readDrafts(userId,storage).filter(r=>r.id!==draftId)));
  if(typeof window!=='undefined')window.dispatchEvent(new window.Event('tab-drafts-changed'));
}
export async function deviceDrafts(userId) {
  try{await offlineStore.migrateDrafts(userId,localStorage);return (await offlineStore.list('drafts',userId)).map(r=>({id:r.localId,updatedAt:r.updatedAt,bill:{...r.bill,_savedOnDevice:true,...r.defaults?{_draftDefaults:r.defaults}:{},_localDraftId:r.localId,...r.queueId?{_queueId:r.queueId}:{}}})).sort((a,b)=>b.updatedAt-a.updatedAt);}
  catch{return readDrafts(userId);}
}
export async function deleteDeviceDraft(userId,draftId){
  if (typeof indexedDB !== 'undefined') await offlineStore.deleteDraft(userId,draftId);
  if (readDrafts(userId).some(row=>row.id===draftId)) removeDraft(userId,draftId);
  signal();
}
export function useDraftAutosave(userId,bill,{prepared=false}={}) {
 const session=useRef(null);
 if(!session.current){
   const defaults=draftDefaults(bill._draftDefaults||bill);
   const existing=!!(bill.id||bill._savedOnDevice);
   session.current={id:bill._localDraftId||bill.id||id(),defaults,
     empty:workKey(emptyDraft(userId,bill,defaults)),opening:workKey(bill),
     existing,hasLocal:!!bill._savedOnDevice,wrote:false,prepared,
     chain:Promise.resolve(),pending:null,saved:undefined,closed:false};
 }
 const state=session.current;
 const latest=useRef(bill);latest.current=bill;
 const [message,setMessage]=useState('');
 const hasWork=emptyWorkKey(bill,state.defaults)!==state.empty;
 function flush(update=true){
   const source=latest.current,key=workKey(source);
   if(state.closed)return state.chain;
   // Opening a legacy local/server draft is read-only, including an empty one.
   if(state.existing&&!state.prepared&&!state.wrote&&key===state.opening)return state.chain;
   const empty=!source.id&&emptyWorkKey(source,state.defaults)===state.empty;
   if(empty&&!state.wrote&&!state.hasLocal)return state.chain;
   const snapshot=empty?null:JSON.stringify(draftSnapshot(source));
   if(state.pending?.snapshot===snapshot||(!state.pending&&state.saved===snapshot))return state.chain;
   const op={snapshot};state.pending=op;state.wrote=true;
   const value={...source,_draftDefaults:state.defaults};
   // The emergency copy is synchronous, including when iOS suspends the page.
   let backup=false;
   try{
     if(empty)removeDraft(userId,state.id);
     else {writeDraft(userId,state.id,value);backup=true;}
   }catch{}
   state.chain=state.chain.catch(()=>{}).then(async()=>{
     if(state.closed)return;
     if(empty){
       if(typeof indexedDB!=='undefined')await offlineStore.deleteDraft(userId,state.id);
       if(state.pending===op&&readDrafts(userId).some(row=>row.id===state.id))removeDraft(userId,state.id);
       state.hasLocal=false;
     }else{
       try{await offlineStore.saveDraft(userId,state.id,value);await offlineStore.migrateDrafts(userId,localStorage);}
       catch{if(!backup)throw Error('Could not save this draft.');}
       state.hasLocal=true;
     }
     state.saved=snapshot;
     if(state.pending===op&&update)setMessage(empty?'':'Draft saved on this device');
     signal();
   }).catch(error=>{
     if(update)setMessage('Could not save. Keep this page open and free device storage.');
     throw error;
   }).finally(()=>{if(state.pending===op)state.pending=null;});
   return state.chain;
 }
 useEffect(()=>{const timer=setTimeout(()=>{flush().catch(()=>{});},300);return()=>clearTimeout(timer);},[bill]);
 useEffect(()=>{
   const stop=e=>{if(e.detail===userId)state.closed=true;};
   const background=()=>{flush(false).catch(()=>{});};
   window.addEventListener('paisay-clear-offline',stop);window.addEventListener('pagehide',background);
   document.addEventListener('visibilitychange',background);
   return ()=>{background();window.removeEventListener('paisay-clear-offline',stop);
     window.removeEventListener('pagehide',background);document.removeEventListener('visibilitychange',background);};
 },[userId]);
 return {message,flush,draftId:state.id,canSave:hasWork||!!bill.id,async clear(){
   state.closed=true;
   if(readDrafts(userId).some(row=>row.id===state.id))removeDraft(userId,state.id);
   await state.chain.catch(()=>{});
   await deleteDeviceDraft(userId,state.id);
 }};
}
