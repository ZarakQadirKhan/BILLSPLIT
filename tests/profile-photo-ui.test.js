import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {IDBFactory} from 'fake-indexeddb';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';
import {newRideBill} from '../shared/calculations.js';
import {billWithTax} from './helpers/bills.js';

test('bill assignment, ride participants and payer choices show photos, and failed or removed photos fall back',async()=>{
  const dom = new JSDOM('<!doctype html><body></body>',{url:'http://localhost',pretendToBeVisual:true});
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,
    localStorage:dom.window.localStorage,location:dom.window.location,indexedDB:new IDBFactory(),IS_REACT_ACT_ENVIRONMENT:true});
  Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
  dom.window.scrollTo = ()=>{};
  const savedFetch = globalThis.fetch;
  const requests = [];
  const temporaryFailures = new Set();
  globalThis.fetch = async (url,opts)=>{
    requests.push([url,opts.headers.Authorization]);
    if(temporaryFailures.delete(url))return new Response(null,{status:503});
    return new Response('fixture',{headers:{'Content-Type':'image/jpeg'}});
  };
  localStorage.setItem('tab-together-session','fixture-session');
  const vite = await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
  const {render,screen,fireEvent,cleanup,within,waitFor} = await import('@testing-library/react');
  let store;
  try {
    ({offlineStore:store}=await vite.ssrLoadModule('/src/offline/storage.js'));
    const {Avatar} = await vite.ssrLoadModule('/src/Avatar.jsx');
    const {default:BillEditor} = await vite.ssrLoadModule('/src/BillEditor.jsx');
    const {default:RideEditor} = await vite.ssrLoadModule('/src/RideEditor.jsx');
    const user = {id:'ali',name:'Ali',claimed:true}, friend = {id:'sara',name:'Sara Khan',claimed:true,photoVersion:'v1'};
    const props={user,people:[user,friend],onAddFriend(){},onProfile(){},onClose(){},onSaved(){},notify(){}};
    const avatar = render(React.createElement(Avatar,{person:friend}));
    await waitFor(()=>assert.ok(avatar.container.querySelector('img')));
    fireEvent.error(avatar.container.querySelector('img'));
    assert.equal(avatar.container.textContent,'SK');
    avatar.rerender(React.createElement(Avatar,{person:{...friend,photoVersion:'v2'}}));
    await waitFor(()=>assert.ok(avatar.container.querySelector('img')));
    avatar.rerender(React.createElement(Avatar,{person:{...friend,photoVersion:null}}));
    assert.equal(avatar.container.textContent,'SK');
    cleanup();

    const bill={...billWithTax(user.id),title:'Lunch',entryMode:'manual',participants:['ali','sara'],
      items:[{id:'tea',name:'Tea',quantity:1,unitPriceCents:1000,allocations:[]}]};
    const friendPhoto='/api/people/sara/photo/v1';
    temporaryFailures.add(friendPhoto);
    const requestsBeforeBill=requests.length;
    render(React.createElement(BillEditor,{...props,initial:bill}));
    fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
    const diner=within(document.querySelector('.participant-picker')).getByRole('button',{name:'Sara Khan'});
    const assignee=screen.getByRole('button',{name:'Assign Tea to Sara Khan'});
    await waitFor(()=>{
      assert.ok(diner.querySelector('img'));
      assert.ok(assignee.querySelector('img'));
    });
    assert.deepEqual(requests.slice(requestsBeforeBill).map(([url])=>url),[friendPhoto,friendPhoto]);
    cleanup();

    render(React.createElement(RideEditor,{...props,initial:newRideBill(user.id)}));
    const passenger=within(document.querySelector('.participant-picker')).getByRole('button',{name:'Sara Khan'});
    await waitFor(()=>assert.ok(passenger.querySelector('img')));
    const label=screen.getByLabelText('Who paid the original bill?');
    fireEvent.click(label);
    await waitFor(()=>assert.ok(within(label.parentElement).getByRole('button',{name:'Sara Khan'}).querySelector('img')));
    assert.ok(requests.every(([url,auth])=>url.startsWith('/api/people/sara/photo/') && auth==='Bearer fixture-session'));
    cleanup();

    const me={...user,photoVersion:'my-photo',whatsAppLinked:true};
    await store.bind({user:me,people:[friend]},'fixture-session');
    const online=render(React.createElement(Avatar,{person:me}));
    await waitFor(()=>assert.ok(online.container.querySelector('img')));
    await waitFor(async()=>assert.ok(await store.profilePhoto(me.id,me.photoVersion,'fixture-session')));
    const {warmProfilePhotos}=await vite.ssrLoadModule('/src/Avatar.jsx');
    await warmProfilePhotos([friend],'fixture-session',()=>true);
    cleanup();
    const requestsBefore=requests.length;
    const {state}=await store.cached('fixture-session');
    const offline=render(React.createElement(React.Fragment,null,React.createElement(Avatar,{person:state.user}),React.createElement(Avatar,{person:state.people[0]})));
    await waitFor(()=>assert.equal(offline.container.querySelectorAll('img').length,2));
    cleanup();
    Object.defineProperty(navigator,'onLine',{value:false,configurable:true});
    for(const [Editor,initial] of [[BillEditor,bill],[RideEditor,newRideBill(user.id)]]){
      render(React.createElement(Editor,{...props,user:state.user,people:[state.user,...state.people],initial,offline:true}));
      if(Editor===BillEditor)fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
      const picker=within(document.querySelector('.participant-picker'));
      await waitFor(()=>assert.ok(picker.getByRole('button',{name:'Sara Khan'}).querySelector('img')));
      cleanup();
    }
    assert.equal(requests.length,requestsBefore);
  } finally {
    cleanup();await store?.close();globalThis.fetch=savedFetch;await vite.close();dom.window.close();
  }
});
