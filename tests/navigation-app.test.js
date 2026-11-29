import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {JSDOM} from 'jsdom';
import {IDBFactory} from 'fake-indexeddb';
import {createServer} from 'vite';

test('native Back saves manual, scan and ride drafts; failed writes restore the editor and allow retry',async()=>{
  const dom=new JSDOM('<!DOCTYPE html><html><body></body></html>',{url:'http://localhost/',pretendToBeVisual:true});
  const win=dom.window;
  Object.assign(globalThis,{window:win,document:win.document,HTMLElement:win.HTMLElement,history:win.history,
    location:win.location,localStorage:win.localStorage,indexedDB:new IDBFactory(),IS_REACT_ACT_ENVIRONMENT:true});
  Object.defineProperty(globalThis,'navigator',{value:win.navigator,configurable:true});
  win.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  win.scrollTo=()=>{};
  const user={id:'local-user',name:'Local user',claimed:true,emailVerified:true};
  localStorage.setItem('tab-together-session','test-session');
  const originalFetch=globalThis.fetch,requests=[];
  globalThis.fetch=async(path,options)=>{
    requests.push([path,options.method || 'GET']);
    assert.equal(path,'/api/state');
    return {ok:true,json:async()=>({user,people:[user],bills:[],debts:[],outings:[],events:[],repayments:[]})};
  };
  const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
  const {render,screen,fireEvent,act,cleanup,waitFor}=await import('@testing-library/react');
  const {offlineStore:store}=await vite.ssrLoadModule('/src/offline/storage.js');
  const saveDraft=store.saveDraft,setItem=win.Storage.prototype.setItem;
  async function go(delta){
    await act(async()=>{
      const event=new Promise(r=>win.addEventListener('popstate',r,{once:true}));
      history.go(delta);
      await event;
    });
  }
  const click=name=>fireEvent.click(screen.getByRole('button',{name}));
  const homeButton=/^Split a bill/;
  try{
    const {default:App}=await vite.ssrLoadModule('/src/App.jsx');
    render(React.createElement(App));
    await screen.findByRole('button',{name:homeButton});
    for(const mode of ['manual','scan','ride']){
      click(mode==='ride'?/^inDrive ride/:homeButton);
      if(mode!=='ride')click(mode==='manual'?'Enter manually':'Scan a receipt');
      const entry=history.state, label=mode==='ride'?'Ride name':'Bill name';
      if(mode!=='scan')fireEvent.change(screen.getByLabelText(label),{target:{value:'Private draft '+mode}});
      if(mode==='manual'){
        store.saveDraft=async()=>{throw Error('Storage full');};
        win.Storage.prototype.setItem=()=>{throw Error('Storage full');};
        await go(-1);
        await screen.findByText(/Could not save this draft/);
        await waitFor(()=>assert.deepEqual(history.state,entry));
        assert.equal(screen.getByLabelText(label).value,'Private draft manual');
        store.saveDraft=saveDraft;
        win.Storage.prototype.setItem=setItem;
      }
      await go(-1);
      await screen.findByRole('button',{name:homeButton});
      const [row]=await store.list('drafts',user.id);
      assert.equal(row.bill.kind==='ride'?'ride':row.bill.entryMode,mode);
      if(mode!=='scan')assert.equal(row.bill.title,'Private draft '+mode);
      await go(1);
      if(mode==='scan')await screen.findByRole('button',{name:'Scan the bill'});
      else assert.equal((await screen.findByLabelText(label)).value,'Private draft '+mode);
      assert.deepEqual(history.state,entry);
      assert.doesNotMatch(JSON.stringify(history.state),/Private|local-user|test-session/);
      await go(-1);
      fireEvent.click(await screen.findByRole('button',{name:'Discard'}));
      await waitFor(()=>assert.equal(screen.queryAllByRole('button',{name:'Discard'}).length,0));
    }
    assert.equal((await store.list('outbox',user.id)).length,0);
    assert.ok(requests.every(([path,method])=>path==='/api/state' && method==='GET'));
  }finally{
    store.saveDraft=saveDraft;win.Storage.prototype.setItem=setItem;
    cleanup();await store.close();await vite.close();globalThis.fetch=originalFetch;win.close();
  }
});
