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
