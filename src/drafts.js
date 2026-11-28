import { useEffect, useRef, useState } from 'react';
import {offlineStore} from './offline/storage.js';
import {signal} from './offline/client.js';
import { id } from '../shared/calculations.js';
const key=userId=>`tab-together-drafts:${userId}`;
import {draftSnapshot} from '../shared/bill-snapshot.js';
export {draftSnapshot} from '../shared/bill-snapshot.js';
export function readDrafts(userId,storage=localStorage) {
  try {const rows=JSON.parse(storage.getItem(key(userId))||'[]');return Array.isArray(rows)?rows.flatMap(r=>{try{if(typeof r.id!=='string')return [];return [{...r,bill:{...draftSnapshot(r.bill),_localDraftId:r.id,...r.queueId?{_queueId:r.queueId}:{}}}];}catch{return [];}}):[];}catch{return [];}
}
export function writeDraft(userId,draftId,bill,storage=localStorage) {
  const rows=readDrafts(userId,storage).filter(r=>r.id!==draftId);
  const row={id:draftId,queueId:typeof bill._queueId==='string'?bill._queueId:null,updatedAt:Date.now(),bill:{...draftSnapshot(bill),_localDraftId:draftId}};
  storage.setItem(key(userId),JSON.stringify([row,...rows]));
  if(typeof window!=='undefined')window.dispatchEvent(new window.Event('tab-drafts-changed'));
}
export function removeDraft(userId,draftId,storage=localStorage) {
  storage.setItem(key(userId),JSON.stringify(readDrafts(userId,storage).filter(r=>r.id!==draftId)));
  if(typeof window!=='undefined')window.dispatchEvent(new window.Event('tab-drafts-changed'));
}
export async function deviceDrafts(userId) {
  try{await offlineStore.migrateDrafts(userId,localStorage);return (await offlineStore.list('drafts',userId)).map(r=>({id:r.localId,updatedAt:r.updatedAt,bill:{...r.bill,_localDraftId:r.localId,...r.queueId?{_queueId:r.queueId}:{}}})).sort((a,b)=>b.updatedAt-a.updatedAt);}
  catch{return readDrafts(userId);}
}
export async function deleteDeviceDraft(userId,draftId){
  if (typeof indexedDB !== 'undefined') await offlineStore.deleteDraft(userId,draftId);
  if (readDrafts(userId).some(row=>row.id===draftId)) removeDraft(userId,draftId);
  signal();
}
export function useDraftAutosave(userId,bill) {
 const draftId=useRef(bill._localDraftId||bill.id||id()),latest=useRef(bill),cleared=useRef(false),chain=useRef(Promise.resolve()),savedValue=useRef(null);latest.current=bill;
 const [message,setMessage]=useState('Saving on this device…');
 function flush(update=true){
  if(cleared.current || savedValue.current===latest.current)return chain.current;
  const source=latest.current,value=structuredClone(source);
  // Synchronous sanitized emergency copy survives abrupt iOS suspension. The
  // IndexedDB write is authoritative; remove the copy only after it commits.
  let backup=false;try{writeDraft(userId,draftId.current,value);backup=true;}catch{}
  chain.current=chain.current.catch(()=>{}).then(async()=>{
   if(cleared.current)return;
   try{await offlineStore.saveDraft(userId,draftId.current,value);await offlineStore.migrateDrafts(userId,localStorage);if(update)setMessage('Draft saved on this device');signal();}
   catch{if(update)setMessage(backup?'Draft saved on this device':'Could not save. Keep this page open and free device storage.');if(!backup)throw Error('Could not save this draft.');}
   savedValue.current=source;
  });return chain.current;
 }
 useEffect(()=>{const timer=setTimeout(()=>{flush().catch(()=>{});},300);return()=>clearTimeout(timer);},[bill]);
 useEffect(()=>{const stop=e=>{if(e.detail===userId)cleared.current=true;};window.addEventListener('paisay-clear-offline',stop);const background=()=>{flush(false).catch(()=>{});};window.addEventListener('pagehide',background);document.addEventListener('visibilitychange',background);return()=>{background();window.removeEventListener('paisay-clear-offline',stop);window.removeEventListener('pagehide',background);document.removeEventListener('visibilitychange',background);};},[userId]);
 return {message,flush,draftId:draftId.current,async clear(){cleared.current=true;removeDraft(userId,draftId.current);await chain.current.catch(()=>{});await deleteDeviceDraft(userId,draftId.current);}};
}
