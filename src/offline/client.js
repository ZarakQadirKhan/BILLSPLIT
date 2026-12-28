import {readState} from './state-sync.js';
import {offlineStore} from './storage.js';
import {withLocalGuests} from './guests.js';
import {syncOutbox,SYNC_TAG} from './sync.js';
export const signal=()=>{if(typeof window!=='undefined')window.dispatchEvent(new window.Event('paisay-offline-changed'));};
let offline=false;
export const isOffline=()=>offline;
export function setOffline(value){offline=value;}
export async function loadState({request,token,store=offlineStore,currentToken=()=>token,scores=false,onTiming,onPreview}){
 try{
  const state=await readState(request,token,currentToken,scores,onTiming,onPreview);if(currentToken()!==token)throw Object.assign(Error('Session changed'),{stale:true});let lastSync=Date.now(),storageError=false;
  try{lastSync=await store.bind(state,token,()=>currentToken()===token);}catch{storageError=true;}
  return {state:storageError?state:await withLocalGuests(state,store),offline:false,lastSync,storageError};
 }catch(error){
  if([401,403].includes(error.status)){await store.invalidate(token).catch(()=>{});return {state:null,offline:false,authRequired:true};}
  if(currentToken()!==token)throw Object.assign(Error('Session changed'),{stale:true});
  const unavailable=[408,500,502,503,504].includes(error.status);
  if(!error.network&&!unavailable)throw error;
  const cached=await store.cached(token).catch(()=>null);
  if(unavailable&&!cached)throw error;
  return {state:await withLocalGuests(cached?.state||null,store),offline:true,failure:error.status ? "Server "+error.status : error.timeout ? "Timeout" : "Network interruption",lastSync:cached?.lastSync||null,connectOnce:!cached};
 }
}
export async function synchronize(){
 const session=typeof localStorage!=='undefined'?localStorage.getItem('tab-together-session'):null;
 const outcome=await syncOutbox({onChange:async()=>{signal();const channel=typeof BroadcastChannel!=='undefined'?new BroadcastChannel('paisay-offline-v1'):null;channel?.postMessage('changed');channel?.close();}});
 signal();
 if(!await offlineStore.get('auth','current')&&typeof window!=='undefined'&&localStorage.getItem('tab-together-session')===session){localStorage.removeItem('tab-together-session');window.dispatchEvent(new window.Event('paisay-auth-invalid'));}
 return outcome?.idle;
}
export async function scheduleSync(){
 try{const registration=await navigator.serviceWorker?.getRegistration();await registration?.sync?.register(SYNC_TAG);}catch{}
}
export async function registerWorker(){
 if(import.meta.env?.PROD&&'serviceWorker' in navigator){
  try{await navigator.serviceWorker.register('/sw.js',{scope:'/',type:'module',updateViaCache:'none'});}catch{/* Offline shell preparation is retried on the next online visit. */}
 }
}
