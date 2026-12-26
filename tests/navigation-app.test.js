import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {JSDOM} from 'jsdom';
import {IDBFactory} from 'fake-indexeddb';
import {createServer} from 'vite';
import {newBill} from '../shared/calculations.js';

test('native Back saves manual, scan and ride drafts; failed writes restore the editor and allow retry',async()=>{
  const dom=new JSDOM('<!DOCTYPE html><html><body></body></html>',{url:'http://localhost/',pretendToBeVisual:true});
  const win=dom.window;
  Object.assign(globalThis,{window:win,document:win.document,HTMLElement:win.HTMLElement,history:win.history,
    location:win.location,localStorage:win.localStorage,indexedDB:new IDBFactory(),IS_REACT_ACT_ENVIRONMENT:true});
  Object.defineProperty(globalThis,'navigator',{value:win.navigator,configurable:true});
  win.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  win.scrollTo=()=>{};
  const user={whatsAppLinked:true,id:'local-user',name:'Local user',claimed:true,emailVerified:true};
  const friend={id:'local-friend',name:'Ride friend',claimed:true};
  localStorage.setItem('tab-together-session','test-session');
  const originalFetch=globalThis.fetch,requests=[],serverBills=[];let disconnected=false;
  globalThis.fetch=async(path,options)=>{
    requests.push([path,options.method || 'GET']);
    if(path==='/api/whatsapp/link'){
      if(options.body){
        assert.deepEqual(JSON.parse(options.body),{action:'approve',attempt:'pending-attempt'});
        user.whatsAppLinked=true;
      }
      return Response.json(user.whatsAppLinked?{enabled:true,linked:'1234'}:{enabled:true,pending:'1234',pendingId:'pending-attempt'});
    }
    if(path==='/api/bills/remote/discard'){
      assert.equal(options.method,'POST');
      assert.deepEqual(JSON.parse(options.body),{version:3});
      serverBills.splice(0,1);
      return {ok:true,json:async()=>({ok:true})};
    }
    assert.equal(path,'/api/state');
    if(disconnected)throw Error('Network offline');
    return {ok:true,json:async()=>({user,people:[user,friend],bills:serverBills,debts:[],outings:[],events:[],repayments:[]})};
  };
  const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
  const {configure,render,screen,fireEvent,act,cleanup,waitFor,within}=await import('@testing-library/react');
  configure({asyncUtilTimeout:8000});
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
    const noDrafts=async()=>{
      assert.deepEqual(await store.list('drafts',user.id),[]);
      assert.deepEqual(await store.list('outbox',user.id),[]);
      assert.equal(localStorage.getItem('tab-together-drafts:'+user.id),null);
      assert.equal(screen.queryByText('Saved drafts'),null);
    };
    for(const mode of ['manual','scan','ride']){
      click(mode==='ride'?/^inDrive ride/:homeButton);
      if(mode==='ride'){
        const passengers=within(document.querySelector('.participant-picker'));
        assert.ok(passengers.getByRole('button',{name:/Local user.*you/,pressed:true}));
        assert.ok(passengers.getByRole('button',{name:/Ride friend/,pressed:false}));
      }
      if(mode!=='ride')click(mode==='manual'?'Enter manually':'Scan a receipt');
      if(mode==='scan'){
        fireEvent.change(document.querySelector('input[type=file]'),{target:{files:[new win.File(['invalid'],'invalid.txt',{type:'text/plain'})]}});
        await screen.findByText(/Receipt scan:/);
      }
      const save=screen.queryByRole('button',{name:'Save as draft'});
      if(save)assert.equal(save.disabled,true);
      await act(async()=>{win.dispatchEvent(new win.Event('pagehide'));await new Promise(r=>setTimeout(r,360));});
      await noDrafts();
      await go(-1);await screen.findByRole('button',{name:homeButton});await noDrafts();
      await go(1);
      await screen.findByRole('button',{name:'Back to your space'});
      cleanup();render(React.createElement(App));
      await screen.findByRole('button',{name:'Back to your space'});
      await go(-1);await screen.findByRole('button',{name:homeButton});await noDrafts();
    }
    for(const mode of ['manual','ride']){
      click(mode==='ride'?/^inDrive ride/:homeButton);
      if(mode!=='ride')click(mode==='manual'?'Enter manually':'Scan a receipt');
      const entry=history.state, label=mode==='ride'?'Ride name':'Bill name';
      if(mode==='manual'){
        store.saveDraft=async()=>{throw Error('Storage full');};
        win.Storage.prototype.setItem=()=>{throw Error('Storage full');};
      }
      fireEvent.change(screen.getByLabelText(label),{target:{value:'Private draft '+mode}});
      if(mode==='manual'){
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
      assert.equal(row.bill.title,'Private draft '+mode);
      await go(1);
      assert.equal((await screen.findByLabelText(label)).value,'Private draft '+mode);
      assert.deepEqual(history.state,entry);
      assert.doesNotMatch(JSON.stringify(history.state),/Private|local-user|test-session/);
      await go(-1);
      fireEvent.click(await screen.findByRole('button',{name:'Discard'}));
      await waitFor(()=>assert.equal(screen.queryAllByRole('button',{name:'Discard'}).length,0));
    }
    // Resume a real local draft, then revert its sole edit. Merely resuming it
    // must not update its timestamp or create a second record.
    click(homeButton);click('Enter manually');
    fireEvent.change(screen.getByLabelText('Bill name'),{target:{value:'Temporary lunch'}});
    click('Back to your space');await screen.findByRole('button',{name:'Continue Temporary lunch'});
    const [before]=await store.list('drafts',user.id);
    click('Continue Temporary lunch');
    await screen.findByLabelText('Bill name');
    await act(async()=>{win.dispatchEvent(new win.Event('pagehide'));await new Promise(r=>setTimeout(r,350));});
    assert.deepEqual(await store.list('drafts',user.id),[before]);
    fireEvent.change(screen.getByLabelText('Bill name'),{target:{value:''}});
    click('Back to your space');await screen.findByRole('button',{name:homeButton});
    await waitFor(noDrafts);
    assert.equal((await store.list('outbox',user.id)).length,0);
    // Open from a cached profile without network and reconnect after leaving it.
    disconnected=true;cleanup();render(React.createElement(App));
    fireEvent.click(await screen.findByRole('button',{name:homeButton}));
    click('Enter manually');
    click('Back to your space');await screen.findByRole('button',{name:homeButton});
    disconnected=false;await act(async()=>win.dispatchEvent(new win.Event('online')));
    await noDrafts();
    // Legacy empty rows survive read-only visits. An online draft stays on the
    // server, with no local duplicate even after an editor remount.
    await store.saveDraft(user.id,'legacy-empty',{...newBill(user.id),entryMode:'manual'});
    const [legacy]=await store.list('drafts',user.id);
    serverBills.push({...newBill(user.id),id:'remote',version:3,creatorId:user.id,status:'draft',title:'Remote dinner'});
    cleanup();render(React.createElement(App));
    fireEvent.click(await screen.findByRole('button',{name:'Continue untitled bill'}));
    fireEvent.click(await screen.findByRole('button',{name:'Back to your space'}));
    fireEvent.click(await screen.findByRole('button',{name:'Continue Remote dinner'}));
    await screen.findByRole('button',{name:'Back to your space'});
    await go(-1);await screen.findByRole('button',{name:homeButton});
    assert.deepEqual(await store.list('drafts',user.id),[legacy]);
    assert.equal(serverBills.length,1);
    assert.ok(requests.every(([path,method])=>path==='/api/state' && method==='GET'));
    const remoteRow=screen.getByRole('button',{name:'Continue Remote dinner'}).closest('.draft-row');
    const discard=within(remoteRow).getByRole('button',{name:'Discard'});
    win.confirm=()=>false;
    fireEvent.click(discard);
    assert.equal(requests.filter(([path])=>path.endsWith('/discard')).length,0);
    win.confirm=()=>true;
    fireEvent.click(discard);
    await waitFor(()=>assert.equal(screen.queryByRole('button',{name:'Continue Remote dinner'}),null));
    assert.equal(requests.filter(([path])=>path.endsWith('/discard')).length,1);
    assert.deepEqual(await store.list('drafts',user.id),[legacy]);

    // An existing profile can use Home and its offline cache without WhatsApp.
    cleanup();user.whatsAppLinked=false;render(React.createElement(App));
    await screen.findByRole('button',{name:homeButton});
    assert.equal(screen.queryByRole('button',{name:'Approve this phone'}),null);
    // Exercise the actual app timers without waiting 31 seconds per outage.
    cleanup();
    const schedule=win.setTimeout.bind(win),timers=[];
    win.setTimeout=(fn,ms,...args)=>{
      if([1000,2000,4000,8000,16000].includes(ms)){
        timers.push({fn,ms});
        return -1;
      }
      return schedule(fn,ms,...args);
    };
    const beforeFailure=requests.length;
    disconnected=true;
    render(React.createElement(App));
    await screen.findByRole('button',{name:homeButton});
    const advance=async(step,delay)=>{
      await screen.findByText('Retrying '+step+' of 5');
      assert.equal(screen.queryByRole('button',{name:'Retry'}),null);
      assert.deepEqual(timers.map(t=>t.ms),[delay]);
      await act(async()=>timers.shift().fn());
    };
    for(let round=1;round<=2;round++){
      for(const [i,delay] of [1000,2000,4000,8000,16000].entries())await advance(i+1,delay);
      await screen.findByRole('button',{name:'Retry'});
      assert.equal(timers.length,0);
      assert.deepEqual(requests.slice(beforeFailure),Array(round*6).fill(['/api/state','GET']));
      click('Retry');
    }
    await screen.findByText('Retrying 1 of 5');
    disconnected=false;
    await advance(1,1000);
    await screen.findByText('Connected');
    assert.equal(timers.length,0);
    win.setTimeout=schedule;
    assert.equal(requests.some(([path])=>path==='/api/whatsapp/link'),false);
    assert.deepEqual(await store.list('drafts',user.id),[legacy]);
  }finally{
    store.saveDraft=saveDraft;win.Storage.prototype.setItem=setItem;
    cleanup();await store.close();await vite.close();globalThis.fetch=originalFetch;win.close();
  }
});
