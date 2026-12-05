import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {JSDOM} from 'jsdom';
import {IDBFactory} from 'fake-indexeddb';
import {createServer} from 'vite';

test('obsolete assistant history opens Home and neither Home nor the shared navigation offers chat',async()=>{
  const dom=new JSDOM('<html><body></body></html>',{url:'https://example.test',pretendToBeVisual:true});
  const win=dom.window;
  Object.assign(globalThis,{window:win,document:win.document,history:win.history,location:win.location,localStorage:win.localStorage,
    indexedDB:new IDBFactory(),HTMLElement:win.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
  Object.defineProperty(globalThis,'navigator',{value:win.navigator,configurable:true});
  win.HTMLDialogElement.prototype.showModal=function(){this.open=true;};win.scrollTo=()=>{};
  const user={whatsAppLinked:true,id:'alice',name:'Alice',claimed:true};
  localStorage.setItem('tab-together-session','fixture');
  win.history.replaceState({paisayNavigation:{stack:'old',key:'chat',index:0}},'','/');
  win.sessionStorage.setItem('paisay-route:alice:chat',JSON.stringify({screen:'assistant'}));
  const original=globalThis.fetch,requests=[];
  globalThis.fetch=async url=>{requests.push(url);return Response.json({user,people:[user],outings:[],bills:[],events:[],debts:[],repayments:[]});};
  const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
  const {render,screen,fireEvent,cleanup,configure}=await import('@testing-library/react');
  configure({asyncUtilTimeout:8000});
  try{
    const {default:App}=await vite.ssrLoadModule('/src/App.jsx');
    render(React.createElement(App));
    await screen.findByRole('button',{name:'Hold to speak a bill'});
    assert.deepEqual(JSON.parse(win.sessionStorage.getItem('paisay-route:alice:chat')),{screen:'overview'});
    fireEvent.click(screen.getByRole('button',{name:'Open menu'}));
    await screen.findByRole('navigation',{name:'Destinations'});
    assert.equal(screen.queryByRole('button',{name:/assistant/i}),null);
    assert.ok(requests.every(url=>url==='/api/state'));
  }finally{cleanup();await vite.close();globalThis.fetch=original;win.close();}
});
