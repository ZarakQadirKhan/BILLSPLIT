import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {build} from 'esbuild';
import {IDBFactory} from 'fake-indexeddb';
import {createOfflineStore} from '../src/offline/storage.js';
import {enqueue} from '../src/offline/outbox.js';
import {billWithTax} from './helpers/bills.js';

test('built worker installs public shell, reopens without network, excludes private requests, and upgrades without touching queue',async()=>{
 const bundled=await build({entryPoints:['src/offline/worker.js'],bundle:true,write:false,format:'iife',define:{__SHELL_VERSION__:JSON.stringify('v1-test'),__SHELL_ASSETS__:JSON.stringify(['/','/assets/main-hash.js','/manifest.webmanifest'])}});
 const handlers={},cacheMaps=new Map([['paisay-shell-old',new Map()],['unrelated-cache',new Map()]]),calls=[];let online=true,claimed=false;
 const caches={async open(name){if(!cacheMaps.has(name))cacheMaps.set(name,new Map());const map=cacheMaps.get(name);return {async put(key,value){map.set(key,value.clone());},async match(key){return map.get(key)?.clone();}};},async keys(){return [...cacheMaps.keys()];},async delete(key){return cacheMaps.delete(key);}};
 const idb=new IDBFactory(),store=createOfflineStore({indexedDB:idb});const bill={...billWithTax('alice'),title:'Keep me',participants:['alice','bob'],items:[{id:'food',name:'Food',quantity:1,unitPriceCents:50000,allocations:[{personId:'bob',quantity:1}]}]};const row=await enqueue('alice',bill,{store});
 const context=vm.createContext({self:{location:{origin:'https://app.test'},addEventListener:(name,fn)=>handlers[name]=fn,clients:{claim:async()=>{claimed=true;},matchAll:async()=>[]}},caches,fetch:async(input,opts)=>{calls.push([input,opts]);if(!online)throw Error('No network');return new Response(typeof input==='string'&&input==='/'?'<!doctype html><div id="root">App shell</div>':'public asset');},Response,URL,AbortSignal,AbortController,setTimeout,clearTimeout,crypto,structuredClone,indexedDB:idb});
 vm.runInContext(bundled.outputFiles[0].text,context);
 let pending;handlers.install({waitUntil:p=>pending=p});await pending;
 assert.equal(calls.length,3);assert.ok(calls.every(([,opts])=>opts.credentials==='omit'));
 handlers.activate({waitUntil:p=>pending=p});await pending;assert.equal(claimed,true);assert.equal(cacheMaps.has('paisay-shell-old'),false);assert.equal(cacheMaps.has('unrelated-cache'),true);assert.deepEqual(await store.get('outbox',row.id),row);
 const beforeLaunch=calls.length;
 const homeRequest={url:'https://app.test/',mode:'navigate',method:'GET',headers:new Headers()};
 assert.match(await(await dispatch(homeRequest)).text(),/App shell/);
 assert.equal(calls.length,beforeLaunch,'installed Home opens without waiting for a network navigation');
 assert.equal(await(await dispatch({...homeRequest,url:'https://app.test/privacy.html'})).text(),'public asset');
 online=false;
 const request=(path,extra={})=>({url:'https://app.test'+path,method:'GET',headers:new Headers(),mode:'cors',...extra});
 function dispatch(req){let response;handlers.fetch({request:req,respondWith:p=>response=p});return response;}
 assert.match(await(await dispatch(request('/',{mode:'navigate'}))).text(),/App shell/);
 assert.equal(await(await dispatch(request('/assets/main-hash.js'))).text(),'public asset');
 for(const req of [request('/api/state'),request('/api'),request('/assets/main-hash.js?token=secret'),request('/assets/main-hash.js',{headers:new Headers({Authorization:'Bearer secret'})}),request('/api/offline-publications',{method:'POST'}),request('/',{url:'https://other.test/'})])assert.equal(dispatch(req),undefined,'sensitive/non-public request bypasses Cache API');
 const keys=[...cacheMaps.get('paisay-shell-v1-test').keys()];assert.deepEqual(keys,['/','/assets/main-hash.js','/manifest.webmanifest']);
 cacheMaps.get('paisay-shell-v1-test').delete('/');assert.match(await(await dispatch(request('/',{mode:'navigate'}))).text(),/Connect once/);
 await store.close();
});

test('push preview is private by default, owner scoped and taps open only the app',async()=>{
 const handlers={},notifications=[],opened=[],posts=[];
 const indexedDB=new IDBFactory(),store=createOfflineStore({indexedDB});
 const self={
   addEventListener:(name,fn)=>handlers[name]=fn,
   registration:{showNotification:async(title,options)=>notifications.push({title,...options})},
   clients:{matchAll:async()=>[],openWindow:async url=>opened.push(url)}
 };
 const built=await build({entryPoints:['src/offline/worker.js'],bundle:true,write:false,format:'iife',
   define:{__SHELL_VERSION__:JSON.stringify('push-test'),__SHELL_ASSETS__:'[]'}});
 vm.runInNewContext(built.outputFiles[0].text,{self,indexedDB,URL,crypto,setTimeout,clearTimeout});
 const dispatch=async(type,fields)=>{
   let pending;
   handlers[type]({...fields,waitUntil:p=>pending=p});
   await pending;
 };
 await store.put('auth',{id:'current',userId:'alice'});
 const device={id:'push-device',userId:'alice',details:false};
 await store.put('meta',device);
 const message={owner:'alice',tag:'same-event',title:'Bill update',body:'Bob sent Rs 500',target:{bill:'private-id'}};
 const push=()=>dispatch('push',{data:{json:()=>message}});
 const click=()=>dispatch('notificationclick',{notification:{...notifications.at(-1),close(){}}});
 await push();
 assert.doesNotMatch(notifications[0].body,/Bob|500/);
 await click();
 assert.deepEqual(opened,['/']);
 assert.deepEqual((await store.get('meta','push-open')).target,message.target);
 await store.put('meta',{...device,details:true});
 await push();
 assert.equal(notifications.at(-1).body,message.body);
 assert.equal(notifications.at(-1).tag,notifications[0].tag);
 self.clients.matchAll=async()=>[{url:'https://example.test/',focus:async()=>{},postMessage:m=>posts.push(m.type)}];
 await click();
 assert.deepEqual(posts,['open-push']);
 await store.put('auth',{id:'current',userId:'bob'});
 await push();
 assert.equal(notifications.at(-1).data,null);
 assert.doesNotMatch(notifications.at(-1).body,/Bob|500/);
 await store.close();
});
