import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';
import {billWithTax} from './helpers/bills.js';

// Fictional Rs 500/200 fixture. All API responses are local stubs.
test('Smart Offset home, both bill breakdowns, history navigation and scoreboard show real payable value',async()=>{
 const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost/',pretendToBeVisual:true});
 Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,localStorage:dom.window.localStorage,IS_REACT_ACT_ENVIRONMENT:true});
 Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
 Object.defineProperty(dom.window,'innerWidth',{value:390});
 const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
 const {render,screen,fireEvent,cleanup,act}=await import('@testing-library/react');
 const oldFetch=globalThis.fetch;
 try{
  const {default:Home}=await vite.ssrLoadModule('/src/HomeOverview.jsx');
  const {default:BillDetails}=await vite.ssrLoadModule('/src/BillDetails.jsx');
  const {default:OffsetHistory}=await vite.ssrLoadModule('/src/SmartOffset.jsx');
  const {default:Scoreboard}=await vite.ssrLoadModule('/src/Scoreboard.jsx');
  const people=[{id:'a',name:'Hamza',claimed:true},{id:'b',name:'Zarak',claimed:true}],person=id=>people.find(p=>p.id===id);
  const debts=[{id:'d500',bill_id:'dinner',debtor_id:'a',creditor_id:'b',amount:50000,paid_amount:20000,offset_amount:20000,status:'assigned'},
   {id:'d200',bill_id:'ride',debtor_id:'b',creditor_id:'a',amount:20000,paid_amount:20000,offset_amount:20000,status:'confirmed'}];
  const bills=debts.map(d=>({...billWithTax(d.creditor_id),id:d.bill_id,creatorId:d.creditor_id,title:d.bill_id==='dinner'?'Dinner':'Cafe',status:'published',participants:['a','b'],items:[{id:'food',name:'Food',quantity:1,unitPriceCents:d.amount,allocations:[{personId:d.debtor_id,quantity:1}]}]}));
  const row={id:'offset',user_a_id:'a',user_b_id:'b',amount:20000,created_at:'2026-11-14T00:00:00Z',a_to_b_remaining:30000,b_to_a_remaining:0,a_to_b_allocations:[{debtId:'d500',billId:'dinner',amount:20000}],b_to_a_allocations:[{debtId:'d200',billId:'ride',amount:20000}],billTitles:{dinner:'Dinner',ride:'Cafe'}};
  let opened,action,selected;const calls=[];
  globalThis.fetch=async url=>{calls.push(String(url));return {ok:true,json:async()=>({items:[row],nextCursor:null})};};
  const common={debts,bills,person,onOpen:id=>opened=id,onOffsets:f=>selected=f,onAction:(d,a)=>action={d,a},onCreate(){},onBills(){}};
  let recorded=0;
  render(React.createElement(Home,{...common,user:person('a'),onRecordDebt:()=>recorded++}));
  const description='Balances exclude payments awaiting confirmation.';
  assert.ok(screen.getByRole('button',{name:/You owe\s*Rs\s*300\.00$/,description}));
  assert.ok(screen.getByRole('button',{name:/Owed to you\s*Rs\s*0\.00$/,description}));
  fireEvent.click(screen.getByRole('button',{name:/Record a debt/}));
  assert.equal(recorded,1);
  assert.equal(screen.queryByRole('button',{name:/I owe someone|Someone owes me|My spending|Search all/}),null);
  cleanup();render(React.createElement(Home,{...common,paymentsPage:true,user:person('a')}));
  fireEvent.click(screen.getByRole('button',{name:/^I’ve paid/}));assert.equal(action.d.amount,30000);assert.equal(action.d.offset_amount,0,'combined payment is not itself an offset record');
  fireEvent.click(screen.getByText(/automatically cleared against what you owed/).querySelector('button'));assert.deepEqual(selected,{friend:'b'});
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Settled',exact:true})));
  assert.ok(screen.getByRole('heading',{name:'Smart Offset with Zarak'}));
  assert.equal(screen.queryByRole('button',{name:/^I’ve paid/}),null);assert.equal(screen.queryByRole('button',{name:'Confirm received'}),null);
  fireEvent.click(screen.getByRole('button',{name:'Cafe',exact:true}));assert.equal(opened,'ride');cleanup();
  render(React.createElement(Home,{...common,paymentsPage:true,user:person('b')}));
  fireEvent.click(screen.getByRole('button',{name:'Owed to you',exact:true}));
  assert.ok(screen.getAllByText('Rs 300.00').length);assert.ok(screen.getByText(/automatically cleared against what you owed Hamza/));assert.equal(screen.queryByRole('button',{name:/^I’ve paid/}),null);cleanup();
  for(let i=0;i<2;i++){
   render(React.createElement(BillDetails,{bill:bills[i],debts:[debts[i]],user:person(debts[i].debtor_id),person,onOffsets:f=>selected=f,onBack(){},onAction(){},onEdit(){},onCopy(){}}));
   const breakdown=screen.getAllByText('Original share')[0].closest('dl');const lines=Object.fromEntries([...breakdown.children].map(el=>[el.querySelector('dt').textContent,el.querySelector('dd').textContent.replace(/\s/g,' ')]));
   assert.deepEqual(lines,{'Original share':i?'Rs 200.00':'Rs 500.00','External payments':'Rs 0.00','Smart Offset':'Rs 200.00','Pending confirmation':'Rs 0.00','Remaining payable':i?'Rs 0.00':'Rs 300.00'});
   if(i){assert.ok(screen.getAllByText('Settled through Smart Offset').length);assert.equal(screen.queryByRole('button',{name:/^I’ve paid/}),null);assert.equal(screen.queryByRole('button',{name:'Confirm received'}),null);}
   const btn=screen.getAllByRole('button',{name:'View offset breakdown'})[0];btn.focus();assert.equal(document.activeElement,btn);fireEvent.click(btn);assert.deepEqual(selected,{debt:debts[i].id});cleanup();
  }
  globalThis.fetch=async url=>{calls.push(String(url));return {ok:true,json:async()=>String(url).includes('before=')?{items:[{...row,id:'older'}],nextCursor:null}:{items:[row],nextCursor:'page-two'}};};
  render(React.createElement(OffsetHistory,{user:person('b'),person,onBill:id=>opened=id,friend:'a'}));await act(async()=>{});
  assert.ok(screen.getByText('At this settlement: Hamza now owes you Rs 300.00.'));
  assert.ok(screen.getByRole('heading',{name:'You owed Hamza'}));assert.ok(screen.getByRole('heading',{name:'Hamza owed you'}));
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Load older settlements'})));assert.equal(screen.getAllByRole('article').length,2);assert.ok(calls.some(u=>u.includes('friend=a&before=page-two')));cleanup();
  globalThis.fetch=async()=>({ok:false,status:404,json:async()=>({error:'Settlement not found.'})});
  render(React.createElement(OffsetHistory,{user:person('b'),person,onBill(){},offsetId:'missing'}));await act(async()=>{});assert.equal(screen.getByRole('alert').textContent,'Settlement not found.');cleanup();
  render(React.createElement(Scoreboard,{people,userId:'b',rows:[{personId:'b',averageMs:null,completedBills:0,openBills:0,pendingBills:0,offsetSettledBills:1}]}));
  assert.ok(screen.getByText(/1 settled only through Smart Offset/));assert.ok(screen.getByText('No score yet'));assert.equal(screen.queryByLabelText('Rank 1'),null);
 }finally{cleanup();globalThis.fetch=oldFetch;await vite.close();dom.window.close();}
});
