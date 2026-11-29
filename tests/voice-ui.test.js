import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';
import {newBill} from '../shared/calculations.js';
import {proposal,row} from './helpers/voice.js';

test('voice in food editor: permission, cancel, hold, interrupted capture, stale correction, persistence and offline',async()=>{
  const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost',pretendToBeVisual:true});
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,localStorage:dom.window.localStorage,HTMLElement:dom.window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
  Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
  const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
  const {render,screen,fireEvent,cleanup,act,waitFor}=await import('@testing-library/react');
  try{
    const {default:Editor}=await vite.ssrLoadModule('/src/BillEditor.jsx');
    const user={id:'ali',name:'Ali',claimed:true}, initial={...newBill('ali'),entryMode:'choose'};
    const flushRef={current:null};let calls=0,denied=true,signal,interrupted,resolveVoice,saved=0;
    const props={initial,user,people:[user],flushRef,onSaved:()=>saved++,voiceServices:{
      async capture(s,interrupt){signal=s;interrupted=interrupt;if(denied)throw Error('Microphone permission was denied.');return {finish:()=>new Blob(['test'])};},
      async process(){calls++;return new Promise(r=>{resolveVoice=r;});}
    }};
    const app=render(React.createElement(Editor,props));
    const button=name=>screen.getByRole('button',{name});
    assert.ok(button('Tap to record').disabled);fireEvent.click(screen.getByLabelText(/Allow this clip/));
    fireEvent.click(button('Tap to record'));await screen.findByText(/permission was denied/);
    denied=false;
    fireEvent.click(button('Tap to record'));await screen.findByText('Recording…');
    fireEvent.click(button('Cancel'));assert.equal(signal.aborted,true);assert.equal(calls,0);
    fireEvent.click(button('Tap to record'));await screen.findByText('Recording…');
    act(()=>interrupted('Recording interrupted.'));assert.equal(signal.aborted,true);assert.equal(calls,0);
    // React's pointer events need a real pointer id in jsdom.
    const pointer=(type)=>{const e=new dom.window.MouseEvent(type,{button:0,bubbles:true});Object.defineProperty(e,'pointerId',{value:1});fireEvent(button(/Hold to speak|Release to process/),e);};
    pointer('pointerdown');await screen.findByText('Release to process');pointer('pointerup');
    await screen.findByText('Preparing your draft…');
    await act(async()=>resolveVoice({proposal:proposal({title:'Burger lunch',items:[row()]})}));
    fireEvent.click(button('Apply to draft'));
    assert.equal(screen.getByLabelText('Item 1 name').value,'Fries');assert.equal(screen.getByLabelText('Item 1 total').value,'450');
    fireEvent.click(button('Tap to record'));await screen.findByText('Recording…');fireEvent.click(button('Stop recording'));
    fireEvent.change(screen.getByLabelText('Item 1 name'),{target:{value:'Masala fries'}});
    await act(async()=>resolveVoice({proposal:proposal({items:[row({target:'Fries',name:null,quantity:null,priceCents:50000})]})}));
    assert.ok(screen.getByText(/edited this bill after recording/));assert.equal(button('Apply to draft').disabled,true);
    const target=screen.getByLabelText(/Which row should change/);fireEvent.change(target,{target:{value:target.options[1].value}});
    fireEvent.click(button('Apply to draft'));assert.equal(screen.getByLabelText('Item 1 name').value,'Masala fries');
    assert.equal(screen.getByLabelText('Item 1 total').value,'500');
    await act(()=>flushRef.current());assert.ok(localStorage.getItem('tab-together-drafts:ali').includes('Masala fries'));assert.equal(saved,0);
    app.rerender(React.createElement(Editor,{...props,offline:true}));assert.ok(screen.getByText(/Voice needs an internet/));
    assert.equal(screen.queryByRole('button',{name:'Tap to record'}),null);assert.ok(screen.getByLabelText('Item 1 name'));
    app.rerender(React.createElement(Editor,props));fireEvent.click(button('Tap to record'));await screen.findByText('Recording…');
    cleanup();await waitFor(()=>assert.equal(signal.aborted,true));assert.equal(calls,2);
  }finally{cleanup();await vite.close();dom.window.close();}
});
