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
  const balance={amount:50000,from:'Bob',to:'Ali',payable:35000,pending:5000,settled:10000,offset:2000};
  const row={id:'dinner',title:'Dinner',creator:'Ali',participants:['Bob','Ali'],date:'2026-12-05',status:'published',state:'payable',total:50000,debts:[balance],...balance};
  const cleared={...row,id:'lunch',title:'Lunch',state:'settled',payable:0,pending:0,settled:50000,debts:[{...balance,payable:0,pending:0,settled:50000}]};
  const batch={id:'batch',status:'preview',counts:{eligible:1,skipped:1},rows:[
    {name:'Bob',total:35000,status:'eligible'},{name:'Sam · Guest',total:1000,status:'skipped',reason:'Guest'}]};
  globalThis.fetch=async(url,options)=>{
    requests.push([url,options.method||'GET',options.body && JSON.parse(options.body)]);
    if(url.includes('/ledger?'))return Response.json({count:2,bills:[row,cleared],balances:[balance],balanceCount:1});
    if(url.endsWith('/history'))return Response.json({audit:[],batches:[]});
    if(url.includes('/admin/users?'))return Response.json({users:[
      {id:'bob-first',name:'Bob',username:'bob'},{id:'bob-second',name:'Bob',username:'other_bob'}
    ],more:false});
    if(url.endsWith('/admin/users/bob-second/profile'))return Response.json({id:'bob-second',name:'Robert',username:'new_bob'});
    if(url.endsWith('/reminder-recipients'))return Response.json({rows:[
      {user:'bob',name:'Bob',total:35000},{user:'sam',name:'Sam',total:1000,reason:'WhatsApp is unlinked'}]});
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
  const dinner=(await screen.findByText('Dinner')).closest('details');
  const lunch=screen.getByText('Lunch').closest('details');
  assert.equal(dinner.open,false);
  assert.equal(lunch.open,false);
  assert.deepEqual([...dinner.querySelector('summary').children].map(el=>el.textContent.trim()),['Dinner','Rs 500.00']);
  assert.ok(lunch.classList.contains('admin-bill-settled'));
  assert.ok(!dinner.classList.contains('admin-bill-settled'));
  fireEvent.click(dinner.querySelector('summary'));
  assert.equal(dinner.open,true);
  assert.match(dinner.querySelector('.admin-debts').textContent,/Bob → Ali.*Awaiting confirmation/);
  assert.equal(requests.filter(([,m])=>m==='POST').length,0);
  fireEvent.click(screen.getByRole('button',{name:'Remind everyone'}));
  await screen.findByText('Review before sending');
  assert.deepEqual(requests.find(([url])=>url.endsWith('/preview'))[2],{});
  fireEvent.click(screen.getByRole('button',{name:'Select people'}));
  const bob=await screen.findByRole('checkbox',{name:/Bob/});
  assert.equal(screen.getByRole('checkbox',{name:/Sam/}).disabled,true);
  assert.equal(screen.getByRole('button',{name:'Review selected reminders'}).disabled,true);
  fireEvent.click(bob);
  fireEvent.click(screen.getByRole('button',{name:'Review selected reminders'}));
  await screen.findByText('Review before sending');
  assert.deepEqual(requests.filter(([url])=>url.endsWith('/preview')).at(-1)[2],{recipients:['bob']});
  assert.equal(requests.filter(([url])=>url.endsWith('/confirm')).length,0);
  fireEvent.click(screen.getByRole('button',{name:/Confirm and queue/}));
  await screen.findByText('Batch results');
  await screen.findByText(/Accepted by Gateway 1 · Delivered 0/);
  fireEvent.click(screen.getByRole('button',{name:'Refresh results'}));
  await waitFor(()=>assert.equal(screen.getByRole('button',{name:'Refresh results'}).disabled,false));
  assert.equal(requests.filter(([url])=>url.endsWith('/confirm')).length,1);
  fireEvent.click(screen.getByText('Manage user profiles'));
  fireEvent.click(await screen.findByRole('button',{name:/other_bob/}));
  fireEvent.change(screen.getByRole('textbox',{name:'Display name'}),{target:{value:'Robert'}});
  fireEvent.change(screen.getByRole('textbox',{name:'Username'}),{target:{value:'New_Bob'}});
  fireEvent.click(screen.getByRole('button',{name:'Save profile names'}));
  await screen.findByText('Profile names saved.');
  assert.deepEqual(requests.find(([,method])=>method==='PATCH'),['/api/admin/users/bob-second/profile','PATCH',{name:'Robert',username:'new_bob'}]);
  assert.equal(screen.getByRole('textbox',{name:'Username'}).value,'new_bob');
});
