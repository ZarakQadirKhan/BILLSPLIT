import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {JSDOM} from 'jsdom';
import {IDBFactory} from 'fake-indexeddb';
import {createServer} from 'vite';
import {newRideBill,calculate} from '../shared/calculations.js';
import {billWithTax} from './helpers/bills.js';

test('offline editors persist food and ride drafts, retain tax/multiple payers, and storage controls require confirmation',async()=>{
 const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost/',pretendToBeVisual:true});
 Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,localStorage:dom.window.localStorage,location:dom.window.location,indexedDB:new IDBFactory(),IS_REACT_ACT_ENVIRONMENT:true});Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});dom.window.scrollTo=()=>{};
 const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
 const {render,screen,fireEvent,act,cleanup,waitFor}=await import('@testing-library/react');
 let store;
 try{
  const {offlineStore}=await vite.ssrLoadModule('/src/offline/storage.js');store=offlineStore;
  const {enqueue}=await vite.ssrLoadModule('/src/offline/outbox.js');
  const {default:Ride}=await vite.ssrLoadModule('/src/RideEditor.jsx'),{default:Food}=await vite.ssrLoadModule('/src/BillEditor.jsx'),{default:Panel}=await vite.ssrLoadModule('/src/offline/OfflinePanel.jsx');
  const people=[{id:'a',name:'Ali',claimed:true},{id:'b',name:'Bob',claimed:true}],user=people[0];let saved;
  const props={people,user,offline:true,onAddFriend(){assert.fail('Offline friend action');},onProfile(){},onClose(){},onSaved(value){saved=value;},onPersist:async(bill,publish)=>{if(publish){await enqueue('a',bill);return {_queued:true};}return {_local:true};}};
  render(React.createElement(Panel,{user,people,connection:{offline:true}}));
  await act(async()=>{await store.list('outbox','a');});
  assert.equal(screen.queryAllByRole('button',{name:'Sync now'}).length,0);
  cleanup();
  const ride={...newRideBill('a'),title:'Offline ride',fareCents:100000,participants:['a','b'],payments:[{personId:'a',amountCents:70000},{personId:'b',amountCents:30000}]};
  render(React.createElement(Ride,{...props,initial:ride}));assert.equal(screen.queryByRole('button',{name:'Add a friend'}),null);
  const search=screen.getByRole('searchbox',{name:'Search friends'});
  fireEvent.change(search,{target:{value:'Bob'}});
  assert.equal(document.querySelectorAll('.participant-chip').length,1);
  assert.match(document.querySelector('.participant-chip').textContent,/Bob/);
  fireEvent.change(search,{target:{value:''}});
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Save as draft'})));await waitFor(()=>assert.equal(saved?._local,true));cleanup();
  await act(async()=>{await new Promise(r=>setTimeout(r,20));});let drafts=await store.list('drafts','a');assert.equal(drafts.length,1);assert.equal(calculate(drafts[0].bill).transfers[0].amount,20000);
  render(React.createElement(Ride,{...props,initial:{...drafts[0].bill,_localDraftId:drafts[0].localId}}));await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Send ride shares'})));await waitFor(()=>assert.equal(saved?._queued,true));cleanup();assert.equal((await store.list('outbox','a')).length,1);assert.equal((await store.list('drafts','a')).length,0);
  const food={...billWithTax('a'),title:'Offline food',entryMode:'manual',participants:['a','b'],items:[{id:'food',name:'Meal',quantity:2,unitPriceCents:50000,allocations:[{personId:'a',quantity:.5},{personId:'b',quantity:1.5}]}],tax:{type:'percent',rate:10,amountCents:0,basis:'after',confirmed:true},payments:[{personId:'a',amountCents:80000},{personId:'b',amountCents:30000}]};
  saved=null;render(React.createElement(Food,{...props,initial:food}));assert.equal(screen.getByRole('button',{name:'Scan a receipt'}).disabled,true);await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Save as draft'})));await waitFor(()=>assert.equal(saved?._local,true));cleanup();
  drafts=await store.list('drafts','a');assert.equal(drafts.length,1);assert.equal(calculate(drafts[0].bill).total,110000);assert.equal(drafts[0].bill.items[0].allocations[1].quantity,1.5);
  let cleared=false,warning='';dom.window.confirm=text=>{warning=text;return false;};
  let syncs=0;
  const panelProps={user,people,onSync(){syncs++;},onEdit(){},onOpen(){},onClear(){cleared=true;}};
  const panel=render(React.createElement(Panel,{...panelProps,connection:{offline:true,lastSync:1}}));await act(async()=>{await new Promise(r=>setTimeout(r,20));});
  const queued=(await store.list('outbox','a'))[0];
  const showQueueRow=async patch=>{
    await act(async()=>{
      await store.put('outbox',{...queued,...patch});
      window.dispatchEvent(new window.Event('paisay-offline-changed'));
    });
  };
  await showQueueRow({status:'retrying',lastError:'network',transmissionStarted:true,nextRetryAt:Date.now()+60000});
  await screen.findByText('Saved on this device — delivery unconfirmed');
  assert.equal(screen.getByRole('button',{name:'Sync now'}).disabled,true);
  panel.rerender(React.createElement(Panel,{...panelProps,connection:{offline:false,lastSync:1}}));
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Sync now'})));
  await waitFor(()=>assert.equal(syncs,1));
  assert.equal((await store.get('outbox',queued.id)).nextRetryAt,0);
  panel.rerender(React.createElement(Panel,{...panelProps,connection:{offline:true,lastSync:1}}));
  await showQueueRow({status:'needs_attention',lastError:'friend_changed'});
  await waitFor(()=>assert.ok(screen.getByText('Needs attention',{exact:true})));
  await showQueueRow({status:'sent',sentAt:Date.now(),serverBillId:'published'});
  assert.ok(await screen.findByText('Sent to 1 friend'));
  await waitFor(()=>assert.equal(screen.queryAllByRole('button',{name:'Sync now'}).length,0));
  await showQueueRow({status:'queued'});
  await waitFor(()=>assert.equal(screen.getByRole('button',{name:'Sync now'}).disabled,true));
  assert.ok(screen.getByText('Saved on this phone. Will send when online.'));
  assert.ok(screen.getByText('Queued — friends have not received it'));assert.ok(screen.getByRole('button',{name:'Edit queued bill'}));
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Clear cached read-only data'})));assert.equal((await store.list('outbox','a')).length,1);cleared=false;
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Clear offline data from this device'})));assert.match(warning,/1 unsent bills/);assert.equal(cleared,false);assert.equal((await store.list('outbox','a')).length,1);
  dom.window.confirm=()=>true;await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Clear offline data from this device'})));await waitFor(()=>assert.equal(cleared,true));assert.equal((await store.list('outbox','a')).length,0);assert.equal((await store.list('drafts','a')).length,0);
  await waitFor(()=>assert.equal(screen.queryAllByRole('button',{name:'Sync now'}).length,0));
  cleanup();

  let publicationCount=0;
  render(React.createElement(Food,{...props,initial:food,onPersist:async(_bill,publish)=>{
    assert.equal(publish,true);publicationCount++;
    return {_queued:true};
  }}));
  fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
  fireEvent.click(screen.getByRole('button',{name:'Review before sending'}));
  assert.equal(publicationCount,0);
  assert.ok(screen.getByRole('region',{name:'Review and send'}));
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Save and send when online'})));
  assert.equal(publicationCount,1);
  cleanup();

  // Both device stores must fail before leaving becomes unsafe.
  let closed=false;
  const saveDraft=store.saveDraft, setItem=dom.window.Storage.prototype.setItem;
  try {
    store.saveDraft=async()=>{throw Error('Quota exceeded');};
    dom.window.Storage.prototype.setItem=()=>{throw Error('Storage unavailable');};
    render(React.createElement(Food,{...props,initial:food,onClose(){closed=true;}}));
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Back to your space'})));
    assert.equal(closed,false);
    assert.ok(screen.getByText(/Could not save this draft/));
    assert.ok(screen.getByLabelText('Bill name'));
    store.saveDraft=saveDraft;
    dom.window.Storage.prototype.setItem=setItem;
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Back to your space'})));
    await waitFor(()=>assert.equal(closed,true));
    assert.equal((await store.list('drafts','a')).length,1);
  } finally {
    store.saveDraft=saveDraft;
    dom.window.Storage.prototype.setItem=setItem;
  }
 }finally{cleanup();await store?.close();await vite.close();dom.window.close();}
});
