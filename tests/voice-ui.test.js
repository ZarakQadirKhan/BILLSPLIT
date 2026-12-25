import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {JSDOM} from 'jsdom';
import {IDBFactory} from 'fake-indexeddb';
import {createServer} from 'vite';
import {proposal,row} from './helpers/voice.js';

test('Home hold gesture, saved corrections, expense routing and manual entry in the real app',async()=>{
  const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost',pretendToBeVisual:true});
  const win=dom.window;
  Object.assign(globalThis,{window:win,document:win.document,history:win.history,location:win.location,localStorage:win.localStorage,
    indexedDB:new IDBFactory(),HTMLElement:win.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
  Object.defineProperty(globalThis,'navigator',{value:win.navigator,configurable:true});
  win.HTMLDialogElement.prototype.showModal=function(){this.open=true;};win.scrollTo=()=>{};
  const user={whatsAppLinked:true,id:'ali',name:'Ali',claimed:true}, sara={id:'sara',name:'Sara',claimed:true};
  localStorage.setItem('tab-together-session','test-only');
  const originalFetch=globalThis.fetch,requests=[];
  globalThis.fetch=async(path,options)=>{
    requests.push(path);assert.equal(path,'/api/state');
    return {ok:true,json:async()=>({user,people:[user,sara],debts:[],bills:[],outings:[],events:[],repayments:[]})};
  };
  const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
  const {configure,render,screen,fireEvent,cleanup,act,waitFor,within}=await import('@testing-library/react');
  configure({asyncUtilTimeout:8000});
  const {offlineStore}=await vite.ssrLoadModule('/src/offline/storage.js');
  const {default:App}=await vite.ssrLoadModule('/src/App.jsx');
  let captures=0,signal,calls=0,denied=false,pendingPermission,resolveClip,body;
  let recorderEvents;
  const services={
    async capture(s,_interrupt,events){captures++;signal=s;recorderEvents=events;if(denied)throw Error('Microphone permission was denied.');
      if(pendingPermission)await pendingPermission;
      return {finish:()=>new Blob(['mock recording'])};},
    async process(_,b){body=b;calls++;return new Promise(resolve=>{resolveClip=p=>resolve({proposal:p.debt?p:proposal(p)});});}
  };
  const button=name=>screen.getByRole('button',{name}), micLabel='Hold to speak a bill',mic=()=>button(micLabel);
  const key=(type,key=' ')=>(type==='down'?fireEvent.keyDown:fireEvent.keyUp)(mic(),{key});
  const pointer=type=>{const event=new win.MouseEvent(type,{bubbles:true,button:0});Object.defineProperty(event,'pointerId',{value:3});fireEvent(mic(),event);};
  const away=()=>assert.ok(!screen.queryByRole('button',{name:micLabel}));
  async function clip(p,{pointerInput=false,beforeResult}={}){
    if(pointerInput)pointer('pointerdown');else key('down','Enter');
    await screen.findByText(/Hold the phone close and speak normally/);assert.ok(screen.getByRole('timer'));
    await act(()=>new Promise(r=>setTimeout(r,330)));
    if(pointerInput)pointer('pointerup');else key('up','Enter');
    await screen.findByText('Preparing your draft…');
    if(beforeResult)await beforeResult();
    await act(async()=>resolveClip(p));
    await waitFor(()=>assert.ok(!screen.queryByText('Preparing your draft…')));
  }
  try{
    render(React.createElement(App,{voiceServices:services}));
    await screen.findByRole('button',{name:micLabel});
    fireEvent.click(mic());fireEvent.click(button('Allow voice processing'));assert.equal(captures,0);
    fireEvent.click(mic());assert.equal(captures,0);
    pointer('pointerdown');pointer('pointerup');assert.equal(signal.aborted,true);assert.equal(calls,0);
    denied=true;key('down');await screen.findByText(/permission was denied/);denied=false;
    let grant;pendingPermission=new Promise(r=>{grant=r;});key('down');key('up');
    await act(async()=>grant());pendingPermission=null;assert.ok(signal.aborted);assert.equal(calls,0);
    pointer('pointerdown');await screen.findByRole('timer');pointer('pointercancel');assert.ok(signal.aborted);assert.equal(calls,0);
    assert.deepEqual(await offlineStore.list('drafts',user.id),[]);
    await clip({debt:{person:'sara',direction:'they_owe',amountCents:240000,note:'Tickets'}});
    await screen.findByRole('heading',{name:'Sara owes you'});
    assert.ok(screen.getByRole('button',{name:'Record debt'}));
    const debtMic=button('Hold to describe a debt');
    fireEvent.keyDown(debtMic,{key:'Enter'});
    await screen.findByRole('timer');
    act(()=>recorderEvents.onLimit());
    await screen.findByText('Preparing your draft…');
    assert.equal(body.debtContext.amountCents,240000);
    await act(async()=>resolveClip({debt:{person:null,direction:null,amountCents:260000,note:null}}));
    assert.ok(screen.getByText(/2,600.00/));
    assert.ok(screen.getByText('Tickets'));
    assert.ok(screen.getByRole('heading',{name:'Sara owes you'}));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:/close/i}));
    await screen.findByRole('button',{name:micLabel});
    assert.deepEqual(await offlineStore.list('drafts',user.id),[]);
    await clip({title:'Lunch',items:[row({name:'Karahi',quantity:2,priceCents:100001,servings:[
      [{person:'Sara',quantity:.5},{person:'@self',quantity:.5}],[{person:'@self',quantity:1}]]}),row()],
      discount:{kind:'percent',rate:10,amountCents:null,capCents:null},tax:{kind:'fixed',rate:null,amountCents:0},
      receiptTotalCents:170000,payers:[{person:'Sara',amountCents:null}]},{pointerInput:true});
    away();assert.equal(screen.getByLabelText('Bill name').value,'Lunch');assert.match(screen.getByLabelText('Item 1 name').value,/serving 1/);
    assert.equal(screen.getByLabelText('Item 3 total').value,'450');assert.ok(screen.getByText(/difference$/));
    const correct=async()=>{
      const title=(screen.queryByLabelText('Ride name')||screen.getByLabelText('Bill name')).value;
      assert.equal(screen.queryByRole('button',{name:'Correct by voice'}),null);
      fireEvent.click(button('Back to your space'));
      await screen.findByRole('button',{name:micLabel});
      fireEvent.click(await screen.findByRole('button',{name:'Use microphone for '+title}));
    };
    assert.ok(screen.getByText('Who shared Fries?'));
    fireEvent.click(button('Add more by voice'));
    await screen.findByText(/Correcting Lunch/);
    assert.ok(screen.getByText('Who shared Fries?'));
    fireEvent.click(button('Return to draft'));await screen.findByLabelText('Bill name');away();
    await correct();await clip({items:[row({target:'Fries',name:null,quantity:null,priceCents:150000,priceBasis:'unclear'})]});
    assert.equal(screen.getByLabelText('Item 3 total').value,'1500');
    assert.equal(screen.getByLabelText('Item 1 total').value,'500.01');assert.ok(body.peopleIds.includes('sara'));
    await correct();await clip({items:[row({name:'Water',priceCents:5000})]}, {beforeResult:async()=>{
      const [draft]=await offlineStore.list('drafts',user.id);
      await offlineStore.saveDraft(user.id,draft.localId,{...draft.bill,title:'Edited elsewhere'});
    }});
    assert.ok(screen.getByText(/draft changed during recording/));fireEvent.click(button('Apply to draft'));
    assert.equal(screen.getByLabelText('Bill name').value,'Edited elsewhere');assert.equal(screen.getByLabelText('Item 4 name').value,'Water');
    fireEvent.click(button('Back to your space'));await screen.findByRole('button',{name:micLabel});
    await clip({title:'Ride to campus',expenseType:'ride',fareCents:150001,passengers:['@self','Sara'],payers:[{person:'Sara',amountCents:null}]});
    away();assert.equal(screen.getByLabelText('Total ride fare').value,'1500.01');assert.ok(screen.getByText(/Split equally · 2 people/));
    await correct();await clip({expenseType:'unclear',fareCents:160000});
    assert.equal(screen.getByLabelText('Total ride fare').value,'1600');assert.equal(screen.getByLabelText('Ride name').value,'Ride to campus');
    fireEvent.click(button('Back to your space'));await screen.findByRole('button',{name:micLabel});
    await clip({expenseType:'unclear',title:'Saturday tickets',items:[row({name:'Cinema ticket',quantity:2})]});
    const oldCalls=calls;
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Split a bill'}));
    await screen.findByLabelText('Bill name');assert.equal(screen.getByLabelText('Item 1 name').value,'Cinema ticket');assert.equal(calls,oldCalls);
    fireEvent.click(button('Back to your space'));await screen.findByRole('button',{name:micLabel});
    key('down');
    await screen.findByRole('timer');
    act(()=>recorderEvents.onLevel(.6));
    assert.equal(screen.getByRole('meter').value,.6);
    const beforeLimit=calls;
    act(()=>recorderEvents.onLimit());
    await screen.findByText('Preparing your draft…');
    key('up');
    assert.equal(calls,beforeLimit+1);
    await act(async()=>resolveClip({expenseType:'itemized',title:'Film night',items:[row({name:'Movie ticket',quantity:2,priceCents:150000,priceBasis:'unclear'})]}));
    fireEvent.click(await screen.findByRole('button',{name:/1,500.00 total/}));
    fireEvent.click(button('Apply to draft'));
    assert.equal(screen.getByLabelText('Item 1 name').value,'Movie ticket');away();
    assert.equal(screen.getByLabelText('Item 1 total').value,'1500');
    fireEvent.click(button('Back to your space'));await screen.findByRole('button',{name:micLabel});
    act(()=>window.dispatchEvent(new win.Event('paisay-network-lost')));
    assert.ok(mic().disabled);fireEvent.click(button(/^Split a bill/));fireEvent.click(button('Enter manually'));
    await screen.findByLabelText('Bill name');away();
    assert.deepEqual(await offlineStore.list('outbox',user.id),[]);assert.ok(requests.every(p=>p==='/api/state'));
    assert.equal(screen.queryByLabelText('Draft language'),null);
  }finally{cleanup();await offlineStore.close();await vite.close();globalThis.fetch=originalFetch;dom.window.close();}
});
