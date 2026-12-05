import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';

test('admin dashboard previews, confirms explicitly and distinguishes acceptance from delivery',async t=>{
  const dom=new JSDOM('<html><body></body></html>',{url:'https://example.test'});
  const win=dom.window;
  Object.assign(globalThis,{window:win,document:win.document,localStorage:win.localStorage,HTMLElement:win.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
  const original=globalThis.fetch,requests=[];
  const balance={from:'Bob',to:'Ali',payable:35000,pending:5000,settled:10000,offset:2000};
  const row={id:'dinner',title:'Dinner',creator:'Ali',participants:['Bob','Ali'],date:'2026-12-05',status:'published',state:'payable',total:50000,debts:[balance],...balance};
  const batch={id:'batch',status:'preview',counts:{eligible:1,skipped:1},rows:[
    {name:'Bob',total:35000,status:'eligible'},{name:'Sam · Guest',total:1000,status:'skipped',reason:'Guest'}]};
  globalThis.fetch=async(url,options)=>{
    requests.push([url,options.method||'GET']);
    if(url.includes('/ledger?'))return Response.json({count:1,bills:[row],balances:[balance],balanceCount:1});
    if(url.endsWith('/history'))return Response.json({audit:[],batches:[]});
    if(url.endsWith('/preview'))return Response.json(batch);
    assert.match(url,/batches\/batch(\/confirm)?$/);
    return Response.json({...batch,status:'confirmed',counts:{accepted:1,delivered:0,failed:0,skipped:1,uncertain:0},
      rows:[{...batch.rows[0],status:'accepted'},batch.rows[1]]});
  };
  const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
  const {configure,render,screen,waitFor,fireEvent,cleanup}=await import('@testing-library/react');
  configure({asyncUtilTimeout:8000});
  t.after(async()=>{cleanup();await vite.close();globalThis.fetch=original;win.close();});
  const {default:Dashboard}=await vite.ssrLoadModule('/src/AdminDashboard.jsx');
  render(React.createElement(Dashboard));
  await screen.findByText('Dinner');
  assert.equal(requests.filter(([,m])=>m==='POST').length,0);
  fireEvent.click(screen.getByRole('button',{name:'Send WhatsApp reminders'}));
  await screen.findByText('Sam · Guest');
  assert.equal(requests.filter(([url])=>url.endsWith('/confirm')).length,0);
  fireEvent.click(screen.getByRole('button',{name:/Confirm and queue/}));
  await screen.findByText('Batch results');
  await screen.findByText(/Accepted by Gateway 1 · Delivered 0/);
  fireEvent.click(screen.getByRole('button',{name:'Refresh results'}));
  await waitFor(()=>assert.equal(screen.getByRole('button',{name:'Refresh results'}).disabled,false));
  assert.equal(requests.filter(([url])=>url.endsWith('/confirm')).length,1);
});
