import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import React from 'react';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';

test('profile linking shows the private code and approves the exact phone challenge shown',async()=>{
  const dom=new JSDOM('<html><body></body></html>',{url:'https://example.test'}),win=dom.window;
  Object.assign(globalThis,{window:win,document:win.document,localStorage:win.localStorage,HTMLElement:win.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
  const original=globalThis.fetch,log=[],candidate=randomUUID(),code=randomUUID();
  let state={enabled:true};
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,'/api/whatsapp/link');
    const body=options.body&&JSON.parse(options.body);if(body)log.push(body);
    if(body?.action==='issue')return Response.json({code});
    if(body?.action==='approve'){assert.equal(body.attempt,candidate);state={enabled:true,linked:'0111'};}
    if(body?.action==='unlink')state={enabled:true};
    return Response.json(state);
  };
  const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
  const {render,screen,fireEvent,cleanup}=await import('@testing-library/react');
  try{
    const {default:Panel}=await vite.ssrLoadModule('/src/WhatsAppLink.jsx');
    render(React.createElement(Panel));
    fireEvent.click(screen.getByText('WhatsApp pilot'));
    fireEvent.click(await screen.findByRole('button',{name:'Refresh linking status'}));
    await screen.findByText(/Your messages, voice notes and receipt photos/);
    fireEvent.click(screen.getByRole('button',{name:'Generate link code'}));
    await screen.findByText('LINK '+code);
    state={enabled:true,pending:'0111',pendingId:candidate};
    fireEvent.click(screen.getByRole('button',{name:'Refresh linking status'}));
    await screen.findByText('0111');
    fireEvent.click(screen.getByRole('button',{name:'Approve this phone'}));
    const unlink=await screen.findByRole('button',{name:'Unlink WhatsApp'});fireEvent.click(unlink);
    await screen.findByRole('button',{name:'Generate link code'});
    assert.deepEqual(log.map(b=>b.action),['issue','approve','unlink']);
  }finally{cleanup();await vite.close();globalThis.fetch=original;win.close();}
});
