import {syncOutbox,SYNC_TAG} from './sync.js';
import {offlineStore} from './storage.js';
const VERSION=__SHELL_VERSION__,ASSETS=__SHELL_ASSETS__,CACHE='paisay-shell-'+VERSION;
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(CACHE);
 try{for(const path of ASSETS){const response=await fetch(path,{cache:'reload',credentials:'omit'});if(!response.ok||response.redirected)throw Error('Shell unavailable');await cache.put(path,response);}}catch(e){await caches.delete(CACHE);throw e;}
 // Updates wait for the previous worker's pages to close. Never touch IndexedDB.
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const name of await caches.keys())if(name.startsWith('paisay-shell-')&&name!==CACHE)await caches.delete(name);await self.clients.claim();})()));
self.addEventListener('fetch',event=>{
 const request=event.request,url=new URL(request.url);
 if(request.method!=='GET'||url.origin!==self.location.origin||url.pathname==='/api'||url.pathname.startsWith('/api/')||request.headers.has('Authorization')||url.search)return;
 if(request.mode==='navigate'){
  event.respondWith((async()=>{
   // Serve the installed shell and its matching hashed bundle together.
   // The next service worker installs updates in a separate versioned cache.
   if(url.pathname==='/'){
     const shell=await caches.open(CACHE).then(cache=>cache.match('/')).catch(()=>null);
     if(shell)return shell;
   }
   try{return await fetch(request,{signal:AbortSignal.timeout(4000)});}catch{
    return await (await caches.open(CACHE)).match('/')||new Response('<!doctype html><meta name="viewport" content="width=device-width"><h1>Connect once to use Paisay Dou offline</h1><p>Open the app online and sign in on this device first.</p>',{headers:{'Content-Type':'text/html'},status:503});
   }
  })());return;
 }
 if(ASSETS.includes(url.pathname))event.respondWith((async()=>await (await caches.open(CACHE)).match(url.pathname)||fetch(request))());
});
async function synchronize(){
 await syncOutbox({onChange:async()=>{for(const client of await self.clients.matchAll({type:'window'}))client.postMessage({type:'offline-queue-changed'});}});
 const auth=await offlineStore.get('auth','current');
 if(auth&&(await offlineStore.list('guest_queue',auth.userId)).some(g=>!g.synced))throw Error('Guest sync pending');
 if(auth&&(await offlineStore.list('outbox',auth.userId)).some(r=>['retrying','syncing','queued'].includes(r.status)))throw Error('Queued bills await connectivity');
}
self.addEventListener('sync',event=>{if(event.tag===SYNC_TAG)event.waitUntil(synchronize());});
self.addEventListener('message',event=>{if(event.data?.type==='sync-publications')event.waitUntil(synchronize().catch(()=>{}));});

// Always show a visible notification for a push. A stale/shared device never
// gets another account's message preview or a link into that account.
self.addEventListener('push',event=>event.waitUntil((async()=>{
  let data;
  try { data=event.data.json(); } catch {}
  const auth=await offlineStore.get('auth','current').catch(()=>null);
  const local=await offlineStore.get('meta','push-device').catch(()=>null);
  const allowed=data?.owner && auth?.userId===data.owner && local?.userId===data.owner;
  await self.registration.showNotification(allowed ? 'Paisay Dou · '+data.title : 'Paisay Dou',{
    icon:'/icons/coin-192.png',tag:data?.tag,
    body:allowed && local.details && data.body ? data.body : 'Open Paisay Dou to review your updates.',
    data:allowed ? {owner:data.owner,target:data.target} : null
  });
})()));

self.addEventListener('notificationclick',event=>event.waitUntil((async()=>{
  const data=event.notification.data;
  event.notification.close();
  // Keep identifiers out of the URL. A cold launch consumes the same one-time
  // destination as a running app, scoped to the current signed-in user.
  if(data?.owner) await offlineStore.put('meta',{id:'push-open',userId:data.owner,
    target:data.target,at:Date.now()}).catch(()=>{});
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const app=windows.find(w=>new URL(w.url).pathname==='/');
  if(app){
    app.postMessage({type:'open-push'});
    await app.focus();
  } else await self.clients.openWindow('/');
})()));
