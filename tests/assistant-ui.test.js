import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {JSDOM} from 'jsdom';
import {IDBFactory} from 'fake-indexeddb';
import {createServer} from 'vite';
import {offlineServer} from './helpers/offline-server.js';
import {proposal,row} from './helpers/voice.js';

// Render the actual signed-in Home, chat, existing editor and ledger API together.
test('Home chat opens the same private draft and sends only from its confirmation button',async()=>{
  const app=await offlineServer({assistant:{model:async()=>({name:'update_draft',args:{taxBasis:null,
    patch:proposal({title:'Cinema',items:[row({name:'Ticket',servings:[[{person:'Bob',quantity:1}]]})],
      tax:{kind:'fixed',amountCents:0,rate:null},payers:[{person:'I',amountCents:null}]})}})}});
  const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:app.base,pretendToBeVisual:true});
  const win=dom.window;
  Object.assign(globalThis,{window:win,document:win.document,history:win.history,location:win.location,localStorage:win.localStorage,
    indexedDB:new IDBFactory(),HTMLElement:win.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
  Object.defineProperty(globalThis,'navigator',{value:win.navigator,configurable:true});
  win.HTMLDialogElement.prototype.showModal=function(){this.open=true;};win.scrollTo=()=>{};
  const originalFetch=globalThis.fetch;
  globalThis.fetch=(path,options)=>originalFetch(new URL(path,app.base),options);
  const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
  const {render,screen,fireEvent,cleanup}=await import('@testing-library/react');
  try{
    await app.user('alice');await app.user('bob');await app.link('alice','bob');
    localStorage.setItem('tab-together-session','alice');
    const {default:App}=await vite.ssrLoadModule('/src/App.jsx');
    render(React.createElement(App));
    const click=async label=>fireEvent.click(await screen.findByRole('button',{name:label}));
    await click('Open bill assistant');
    await screen.findByText('Describe a bill, attach a receipt, or ask about your balance.');
    fireEvent.change(screen.getByLabelText('Message'),{target:{value:'I bought a cinema ticket for Bob, Rs 450. No tax.'}});
    await click('Send');
    await screen.findByRole('button',{name:'Confirm & send'});
    assert.equal((await app.db.many('debts')).length,0);
    await click('Open Cinema in editor');
    assert.equal((await screen.findByLabelText('Bill name')).value,'Cinema');
    assert.equal((await app.db.many('bills')).length,1);
    // Remount on Home as on a fresh visit. Mongo retains the active review.
    cleanup();win.history.replaceState(null,'','/');render(React.createElement(App));await click('Open bill assistant');
    await click('Confirm & send');
    await screen.findByText('Bill sent.');
    assert.equal((await app.db.many('debts')).length,1);
    await click('Outstanding');await screen.findByText(/Awaiting their approval/);
  }finally{cleanup();await vite.close();globalThis.fetch=originalFetch;await app.close();dom.window.close();}
});
