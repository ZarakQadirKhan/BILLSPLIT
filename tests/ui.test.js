import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { JSDOM } from 'jsdom';
import { createServer } from 'vite';
import { newRideBill, newBill as unreviewedBill } from '../shared/calculations.js';
import { billWithTax as newBill } from './helpers/bills.js';

test('interactive editor recalculates capped discounts, allocations and receipt reconciliation', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url:'http://localhost:5173/',pretendToBeVisual:true });
  Object.assign(globalThis, { window:dom.window, document:dom.window.document, HTMLElement:dom.window.HTMLElement, localStorage:dom.window.localStorage, location:dom.window.location, history:dom.window.history, IS_REACT_ACT_ENVIRONMENT:true });
  Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
  dom.window.HTMLDialogElement.prototype.showModal = function(){ this.open = true; };
  dom.window.scrollTo=()=>{};
  const vite = await createServer({ server:{middlewareMode:true,hmr:false}, appType:'custom' });
  const { render, screen, fireEvent, cleanup, act, within, waitFor } = await import('@testing-library/react');
  try {
    const { default:BillEditor } = await vite.ssrLoadModule('/src/BillEditor.jsx');
    const user = {whatsAppLinked:true, id:'ali',name:'Ali',claimed:true,paymentDetails:'' }, sara = { id:'sara',name:'Sara',claimed:true,paymentDetails:'' };
    const {Profile}=await vite.ssrLoadModule('/src/ui.jsx');
    let savedProfile;
    render(React.createElement(Profile,{user:{...user,username:'ali'},onClose(){},onSave:data=>{savedProfile=data;}}));
    assert.ok(screen.getByLabelText('Display name').readOnly);
    assert.ok(screen.getByLabelText('Username').readOnly);
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Save profile'})));
    assert.deepEqual(savedProfile,{email:'',emailNotifications:true,paymentDetails:''});
    cleanup();
    const bill = newBill('ali'); bill.title='Dinner'; bill.participants=['ali','sara']; bill.items=[{id:'food',name:'Dinner plates',quantity:2,unitPriceCents:1500000,eligible:true,allocations:[]}]; bill.discount={...bill.discount,type:'percent',rate:50,eligibleCapCents:2000000}; bill.receiptTotalCents=2000000;
    render(React.createElement(BillEditor,{initial:bill,people:[user,sara],user,onAddFriend(){},onProfile(){},onClose(){},onSaved(){},notify(){}}));
    assert.ok(screen.getByText(/10,000.00 saved/));
    fireEvent.change(screen.getByLabelText('Discount percentage'),{target:{value:'40'}});
    assert.ok(screen.getByText(/8,000.00 saved/));
    assert.ok(screen.getByText(/2,000.00 difference/));
    fireEvent.change(screen.getByLabelText('Discount percentage'),{target:{value:'50'}});
    fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
    assert.ok(screen.getByRole('button',{name:'Assign myself',pressed:true}));
    fireEvent.click(screen.getByRole('button',{name:'Let friends choose'}));
    assert.ok(screen.getAllByRole('button',{name:'Invite friends'}).every(b=>!b.disabled));
    assert.equal(document.querySelector('.bill-assignments'),null);
    fireEvent.click(screen.getByRole('button',{name:'Assign myself'}));
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,true);
    fireEvent.click(within(document.querySelector('.mobile-editor-action')).getByRole('button',{name:'Assign 1 remaining item'}));
    assert.equal(document.activeElement.classList.contains('tap-item'),true);
    fireEvent.click(screen.getByRole('button',{name:'Add one Dinner plates to Ali'}));
    fireEvent.click(screen.getByRole('button',{name:'Add one Dinner plates to Sara'}));
    assert.ok(screen.getByText('All 2 assigned'));
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,false);
    fireEvent.click(screen.getByRole('button',{name:'Review before sending'}));
    const sendReview=screen.getByRole('region',{name:'Review and send'});
    assert.ok(within(sendReview).getByText('Dinner'));
    assert.match(sendReview.textContent,/Who pays whom/);
    assert.ok(within(sendReview).getByRole('button',{name:'Confirm and send'}));
    fireEvent.click(within(sendReview).getByRole('button',{name:'Edit the split'}));
    fireEvent.click(screen.getByRole('button',{name:'Edit assignments for Dinner plates'}));
    fireEvent.change(screen.getByLabelText('Dinner plates quantity for Sara'),{target:{value:'2'}});
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,true);
    fireEvent.click(screen.getByRole('button',{name:'Share Dinner plates'}));
    fireEvent.click(screen.getByRole('button',{name:'Share equally'}));
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,false);
    fireEvent.click(screen.getByRole('button',{name:'Edit assignments for Dinner plates'}));
    fireEvent.click(screen.getByRole('button',{name:'Remove one Dinner plates from Sara'}));
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,true);
    fireEvent.click(screen.getByRole('button',{name:'Add one Dinner plates to Sara'}));
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,false);
    dom.window.confirm = () => true;
    fireEvent.click(screen.getByRole('button',{name:'Split all items equally'}));
    fireEvent.click(screen.getByRole('button',{name:'Edit assignments for Dinner plates'}));
    assert.equal(screen.getByLabelText('Dinner plates quantity for Sara').value,'1');
    fireEvent.change(screen.getByLabelText('Final charged amount'),{target:{value:'20050'}});
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,true);
    fireEvent.click(screen.getByRole('button',{name:'Add an explicit adjustment'}));
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,false);
    cleanup();

    const twoItems={...bill,items:[bill.items[0],{...bill.items[0],id:'next',name:'Soup',quantity:1}]};
    render(React.createElement(BillEditor,{initial:twoItems,people:[user,sara],user,onClose(){},onSaved(){},notify(){}}));
    fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
    fireEvent.click(screen.getByRole('button',{name:'Add one Dinner plates to Ali'}));
    assert.notEqual(document.activeElement,document.querySelectorAll('.tap-item')[1]);
    fireEvent.click(screen.getByRole('button',{name:'Add one Dinner plates to Sara'}));
    assert.equal(document.activeElement,document.querySelectorAll('.tap-item')[1]);
    cleanup();

    // Manual entry works without scanning; payer contributions immediately recalculate.
    const manual={...bill,entryMode:'manual',receiptTotalCents:null};
    manual.items[0].allocations=[{personId:'ali',quantity:1},{personId:'sara',quantity:1}];
    render(React.createElement(BillEditor,{initial:manual,people:[user,{...sara,paymentDetails:'TEST Sara'}],user,onAddFriend(){},onProfile(){},onClose(){},onSaved(){},notify(){}}));
    assert.equal(screen.queryByRole('button',{name:'Scan',exact:true}),null);
    const addItem = screen.getByRole('button',{name:'Add item'});
    assert.ok(screen.getByLabelText('Item 1 name').compareDocumentPosition(addItem) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(addItem);
    assert.equal(document.activeElement,screen.getByLabelText('Item 2 name'));
    cleanup();
    render(React.createElement(BillEditor,{initial:{...bill,entryMode:'manual'},people:[user,{...sara,paymentDetails:'TEST Sara'}],user,onAddFriend(){},onProfile(){},onClose(){},onSaved(){},notify(){}}));
    fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
    fireEvent.click(screen.getByRole('button',{name:'Split all items equally'}));
    fireEvent.click(screen.getByRole('button',{name:'Multiple people'}));
    fireEvent.change(screen.getByLabelText('Payer 1 amount'),{target:{value:'12000'}});
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,true);
    fireEvent.click(screen.getByRole('button',{name:'Add another payer'}));
    assert.equal(screen.getByLabelText('Payer 2 amount').value,'8000');
    assert.deepEqual([...document.querySelectorAll('.transfer-summary .person-name')].map(node=>node.lastChild.textContent),['Sara','Ali']);
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,false);
    fireEvent.click(screen.getByRole('button',{name:'One person'}));
    assert.equal(screen.queryByLabelText('Payer 2 amount'),null);
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,false);
    cleanup();

    // Two identical servings can be shared by different groups, then funded by three payers.
    const servingPeople=[user,sara,{id:'hamza',name:'Hamza',claimed:true},{id:'usman',name:'Usman',claimed:true},{id:'zain',name:'Zain',claimed:true}];
    const servingBill={...newBill('ali'),title:'Pasta evening',entryMode:'manual',participants:servingPeople.map(p=>p.id),items:[{id:'pasta',name:'Pasta',quantity:2,unitPriceCents:60000,allocations:[]}]};
    render(React.createElement(BillEditor,{initial:servingBill,people:servingPeople,user,onAddFriend(){},onProfile(){},onClose(){},onSaved(){},notify(){}}));
    fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
    fireEvent.click(screen.getByRole('button',{name:'Assign each serving separately'}));
    const firstServing=within(screen.getByRole('heading',{name:/Pasta · serving 1/}).closest('article'));
    const secondServing=within(screen.getByRole('heading',{name:/Pasta · serving 2/}).closest('article'));
    fireEvent.click(firstServing.getByRole('button',{name:'Share Pasta · serving 1'}));
    fireEvent.click(firstServing.getByRole('button',{name:'You',exact:true}));fireEvent.click(firstServing.getByRole('button',{name:'Sara',exact:true}));
    fireEvent.click(firstServing.getByRole('button',{name:'Split between 2'}));
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,true);
    fireEvent.click(secondServing.getByRole('button',{name:'Share Pasta · serving 2'}));
    for(const name of ['Hamza','Usman','Zain'])fireEvent.click(secondServing.getByRole('button',{name,exact:true}));
    fireEvent.click(secondServing.getByRole('button',{name:'Split between 3'}));
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,false);
    fireEvent.click(firstServing.getByRole('button',{name:'Edit assignments for Pasta · serving 1'}));
    assert.equal(firstServing.getByLabelText('Pasta · serving 1 quantity for Ali').value,'0.5');
    fireEvent.click(screen.getByRole('button',{name:'Multiple people'}));
    fireEvent.click(screen.getByRole('button',{name:'Add another payer'}));fireEvent.click(screen.getByRole('button',{name:'Add another payer'}));
    assert.ok(screen.getByText(/3 payers selected/));
    fireEvent.click(screen.getByRole('button',{name:'These payers contributed equally'}));
    for(let i=1;i<=3;i++)assert.equal(screen.getByLabelText(`Payer ${i} amount`).value,'400');
    for(const [i,value] of [[1,'700'],[2,'300'],[3,'200']])fireEvent.change(screen.getByLabelText(`Payer ${i} amount`),{target:{value}});
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,false);
    cleanup();
    const {default:Scoreboard}=await vite.ssrLoadModule('/src/Scoreboard.jsx');
    render(React.createElement(Scoreboard,{rows:[{personId:'ali',averageMs:7200000,completedBills:2,openBills:1,pendingBills:0,untrackedBills:0,oldestOpenAt:'2026-11-01T00:00:00Z'},{personId:'sara',averageMs:null,completedBills:0,openBills:0,pendingBills:0,untrackedBills:1}],people:[user,sara],userId:'ali'}));
    assert.ok(screen.getByText('2h 0m'));assert.ok(screen.getByText('No score yet'));assert.ok(screen.getByText(/Rejected reports never count as paid/));cleanup();

    // Missing tax is highlighted and the next action focuses it; zero is explicit.
    const needsTax={...unreviewedBill('ali'),title:'Tax review',entryMode:'manual',participants:['ali','sara'],items:[{id:'tax-food',name:'Food',quantity:2,unitPriceCents:50000,allocations:[{personId:'ali',quantity:1},{personId:'sara',quantity:1}]}]};
    render(React.createElement(BillEditor,{initial:needsTax,people:[user,sara],user,onAddFriend(){},onProfile(){},onClose(){},onSaved(){},notify(){}}));
    assert.equal(screen.getByLabelText('Tax amount').value,'');
    assert.equal(screen.getByLabelText('Tax amount').getAttribute('aria-invalid'),'true');
    assert.ok(screen.getByLabelText('Tax entry').classList.contains('tax-entry-required'));
    fireEvent.click(screen.getByRole('button',{name:'Enter tax',exact:true}));
    assert.equal(document.activeElement,screen.getByLabelText('Tax amount'));
    assert.equal(screen.queryByRole('button',{name:'Review before sending'}),null);
    fireEvent.change(screen.getByLabelText('Tax amount'),{target:{value:'0'}});
    assert.equal(screen.getByLabelText('Tax amount').getAttribute('aria-invalid'),'false');
    fireEvent.click(screen.getByRole('button',{name:'Next: choose people'}));
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,false);
    fireEvent.click(screen.getByRole('button',{name:'1 Review the bill'}));
    fireEvent.change(screen.getByLabelText('Tax amount'),{target:{value:''}});
    assert.equal(screen.getByLabelText('Tax amount').getAttribute('aria-invalid'),'true');
    fireEvent.change(screen.getByLabelText('Tax type'),{target:{value:'percent'}});
    assert.equal(screen.getByLabelText('Tax percentage').value,'');
    fireEvent.change(screen.getByLabelText('Tax percentage'),{target:{value:'10'}});
    assert.equal(screen.getByLabelText('Tax percentage').getAttribute('aria-invalid'),'false');
    fireEvent.change(screen.getByLabelText('Tax percentage'),{target:{value:''}});
    assert.equal(screen.getByLabelText('Tax percentage').getAttribute('aria-invalid'),'true');
    cleanup();

    const {default:BillDetails}=await vite.ssrLoadModule('/src/BillDetails.jsx');
    const hamza={id:'hamza',name:'Hamza',claimed:true,paymentDetails:''};
    const multi=newRideBill('ali'); Object.assign(multi,{id:'multi',status:'published',creatorId:'ali',participants:['ali','sara','hamza'],fareCents:90000,payments:[{personId:'ali',amountCents:50000},{personId:'sara',amountCents:40000}]});
    const debts=[{id:'first',bill_id:'multi',debtor_id:'hamza',creditor_id:'ali',amount:20000,status:'assigned'},{id:'second',bill_id:'multi',debtor_id:'hamza',creditor_id:'sara',amount:10000,status:'marked_paid'}];
    let actionDebt;
    render(React.createElement(BillDetails,{bill:multi,debts,person:pid=>[user,sara,hamza].find(p=>p.id===pid),user:hamza,onBack(){},onEdit(){},onCopy(){},onAction:d=>{actionDebt=d.id;}}));
    assert.ok(screen.getByRole('heading',{name:'Pay Ali'}));
    assert.ok(screen.getByRole('heading',{name:'Pay Sara'}));
    assert.equal(screen.getAllByRole('button',{name:'I’ve paid'}).length,1);
    fireEvent.click(screen.getByRole('button',{name:'I’ve paid'})); assert.equal(actionDebt,'first');
    assert.ok(screen.getByText(/Pending approval from Sara/));
    cleanup();

    const historical={...bill,status:'published',creatorId:'ali',chargeSplit:'equal',serviceCents:101,
      discount:{...bill.discount,rate:50,maxDiscountCents:10000},
      items:bill.items.map(i=>({...i,allocations:[{personId:'ali',quantity:1},{personId:'sara',quantity:1}]}))};
    delete historical.calculationVersion;
    render(React.createElement(BillDetails,{bill:historical,debts:[],person:pid=>pid==='ali'?user:sara,user}));
    assert.ok(screen.getByText(/saving at most.*100.00/));
    assert.ok(screen.getByText(/Extra fees are split equally/));
    assert.match(screen.getAllByText(/Items.*discount.*tax.*fees/)[0].textContent,/50.00.*0.51/);
    cleanup();
    // Exercise the full file -> Gemini -> editable fields flow without any real API.
    const savedFetch=globalThis.fetch, savedBitmap=globalThis.createImageBitmap;
    const savedContext=dom.window.HTMLCanvasElement.prototype.getContext, savedBlob=dom.window.HTMLCanvasElement.prototype.toBlob;
    globalThis.createImageBitmap=async()=>({width:100,height:100,close(){}});
    dom.window.HTMLCanvasElement.prototype.getContext=()=>({fillRect(){},drawImage(){}});
    dom.window.HTMLCanvasElement.prototype.toBlob=callback=>callback(new Blob(['synthetic'],{type:'image/jpeg'}));
    globalThis.fetch=async()=>({ok:true,json:async()=>({source:'gemini',receipt:{title:'Scanned dinner',items:[{id:'scan',name:'Dinner',quantity:2,unitPriceCents:1500000,lineTotalCents:3000000,eligible:true,uncertain:false,allocations:[]}],charges:{discountCents:null,discountRate:50,eligibleCapCents:2000000,maxDiscountCents:null,taxCents:10000,taxRate:15,taxBasis:null,deliveryCents:null,serviceCents:null,tipCents:null},receiptTotalCents:2010000,warnings:[]}})});
    try {
      let invitation;
      const scanning=newBill('ali'); scanning.entryMode='choose'; scanning.title='My dinner'; scanning.date='2026-11-04'; scanning.adjustmentCents=5000; scanning.adjustmentReason='Old receipt adjustment';
      const {container}=render(React.createElement(BillEditor,{initial:scanning,onPersist:async(...args)=>{invitation=args;return {id:"saved"};},people:[user,sara],user,onAddFriend(){},onProfile(){},onClose(){},onSaved(){},notify(){}}));
      const scanChoice=()=>fireEvent.click(screen.getByRole('button',{name:'Scan a receipt'}));
      scanChoice();
      assert.equal(screen.queryByLabelText('Bill name'),null);
      await act(async()=>fireEvent.change(container.querySelector('input[type=file]'),{target:{files:[new dom.window.File(['sample'],'test.txt',{type:'text/plain'})]}}));
      assert.match(screen.getByRole('alert').textContent,/Choose a JPG/);
      assert.ok(screen.getByRole('button',{name:'Enter manually'}));
      await act(async()=>fireEvent.change(container.querySelector('input[type=file]'),{target:{files:[new dom.window.File(['sample'],'test.jpg',{type:'image/jpeg'})]}}));
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Close dialog'})));
      assert.ok(screen.getByRole('button',{name:'Enter manually'}));
      scanChoice();
      assert.equal(screen.getByLabelText('Keep photo on this device').checked,false);
      await act(async()=>fireEvent.change(container.querySelector('input[type=file]'),{target:{files:[new dom.window.File(['synthetic'],'receipt.jpg',{type:'image/jpeg'})]}}));
      assert.ok(screen.getByRole('heading',{name:'Scan this receipt?'}));
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Scan receipt'})));
      assert.ok(screen.getByText('Ready to review'));
      assert.equal(screen.queryByText(/Read with Gemini|GPT-6|on-device OCR/),null);
      assert.equal(screen.getByLabelText('Item 1 quantity').value,'2');
      assert.equal(screen.getByLabelText('Discount percentage').value,'50');
      assert.equal(screen.getByLabelText('Discount eligible amount limit').value,'20000');
      assert.equal(screen.getByLabelText('Tax amount').value,'100');
      assert.equal(screen.getByLabelText('Final charged amount').value,'20100');
      assert.equal(screen.getByLabelText('Bill name').value,'My dinner');
      assert.equal(screen.getByLabelText('Date').value,'2026-11-04');
      fireEvent.change(screen.getByLabelText('Tax amount'),{target:{value:'100'}});
      fireEvent.change(screen.getByLabelText('Final charged amount'),{target:{value:'20100'}});
      assert.ok(screen.getByText('Matches your receipt'),'user-entered tax updates the calculated total');
      fireEvent.change(screen.getByLabelText('Item 1 name'),{target:{value:'Corrected dinner'}});
      fireEvent.change(screen.getByLabelText('Item 1 quantity'),{target:{value:'3'}});
      fireEvent.change(screen.getByLabelText('Item 1 unit price'),{target:{value:'10000'}});
      assert.equal(screen.getByLabelText('Item 1 name').value,'Corrected dinner');
      assert.ok(screen.getByText('Matches your receipt'),'editing scanned quantity and price recalculates');
      fireEvent.change(screen.getByLabelText('Discount type'),{target:{value:'fixed'}});
      fireEvent.change(screen.getByLabelText('Discount amount'),{target:{value:'5000'}});
      assert.match(container.querySelector('.discount-explainer').textContent,/25,100.00/);
      assert.equal(screen.getByLabelText('Final charged amount').value,'20100');
      fireEvent.change(screen.getByLabelText('Discount type'),{target:{value:'percent'}});
      fireEvent.change(screen.getByLabelText('Discount percentage'),{target:{value:'40'}});
      assert.match(container.querySelector('.discount-explainer').textContent,/22,100.00/);
      assert.ok(screen.getByText(/difference/));
      fireEvent.change(screen.getByLabelText('Final charged amount'),{target:{value:'22100'}});
      assert.ok(screen.getByText('Matches your receipt'));
      fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
      assert.ok(screen.getByRole('button',{name:'Assign myself',pressed:true}));
      const scannedPeople=within(document.querySelector('.participant-picker'));
      assert.ok(scannedPeople.getByRole('button',{name:/Ali.*you/,pressed:true}));
      assert.ok(scannedPeople.getByRole('button',{name:'Sara',pressed:false}));
      fireEvent.click(scannedPeople.getByRole('button',{name:'Sara',pressed:false}));
      assert.ok(scannedPeople.getByRole('button',{name:'Sara',pressed:true}));
      fireEvent.click(screen.getByRole('button',{name:/Review the bill/}));
      fireEvent.change(screen.getByLabelText('Tax amount'),{target:{value:'200'}});
      assert.ok(screen.getByText(/difference/),'scanned tax remains editable');
      fireEvent.change(screen.getByLabelText('Final charged amount'),{target:{value:'22200'}});
      assert.ok(screen.getByText('Matches your receipt'));
      fireEvent.click(screen.getByLabelText('Keep photo on this device'));
      assert.equal(screen.getByLabelText('Keep photo on this device').checked,true);
      fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
      fireEvent.click(screen.getByRole('button',{name:'Let friends choose'}));
      const payer=screen.getByLabelText('Who paid the original bill?');
      fireEvent.click(payer);
      fireEvent.click(within(payer.parentElement).getByRole('button',{name:'Ali'}));
      await act(async()=>fireEvent.click(screen.getAllByRole('button',{name:'Invite friends'})[0]));
      assert.ok(invitation,container.textContent.slice(-1050));
      assert.deepEqual(invitation.slice(1),[false,true]);
      assert.equal(invitation[0].items[0].name,'Corrected dinner');
      assert.equal(invitation[0].receiptTotalCents,2220000);
      cleanup();
      const partial={...bill,entryMode:'scan',receiptReview:{cropped:true,options:[],selectedOption:'manual',needsTotal:false}};
      render(React.createElement(BillEditor,{initial:partial,people:[user,sara],user,onClose(){},notify(){}}));
      const originalItem=screen.getByLabelText('Item 1 name').value;
      const originalTax=screen.getByLabelText('Tax amount').value;
      globalThis.fetch=async()=>({ok:true,json:async()=>({source:'openai',receipt:{
        title:'',items:[],charges:{discountCents:null,discountRate:null,eligibleCapCents:null,maxDiscountCents:null,taxCents:3500,taxRate:null,taxBasis:null,deliveryCents:null,serviceCents:null,tipCents:null},receiptTotalCents:2003500,warnings:[]}})});
      await act(async()=>fireEvent.change(screen.getByLabelText('Add totals photo'),{target:{files:[new dom.window.File(['synthetic'],'totals.jpg',{type:'image/jpeg'})]}}));
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Scan receipt'})));
      assert.equal(screen.getByLabelText('Tax amount').value,originalTax);
      fireEvent.click(screen.getByRole('button',{name:'Apply scanned charges'}));
      assert.equal(screen.getByLabelText('Tax amount').value,'35');
      assert.equal(screen.getByLabelText('Item 1 name').value,originalItem);
      assert.equal(screen.getByLabelText('Discount percentage').value,'50');
      assert.equal(screen.getByLabelText('Final charged amount').value,'20035');
    } finally {
      cleanup(); globalThis.fetch=savedFetch;
      if(savedBitmap) globalThis.createImageBitmap=savedBitmap; else delete globalThis.createImageBitmap;
      dom.window.HTMLCanvasElement.prototype.getContext=savedContext; dom.window.HTMLCanvasElement.prototype.toBlob=savedBlob;
    }

    // In-app directory starts with everyone, filters locally, and sends/accepts requests.
    const {default:FindFriends,FriendRequests}=await vite.ssrLoadModule('/src/FriendRequests.jsx');
    const directoryFetch=globalThis.fetch;
    let sentRequest=null,decision=null,friendRefreshes=0;
    let directory=[{id:'sara',name:'Sara',username:'sara_k',relationship:'none'},{id:'hamza',name:'Hamza',username:'hamza_123',relationship:'none'}];
    globalThis.fetch=async(url,options={})=>{
      if(String(url).endsWith('/people'))return {ok:true,json:async()=>({people:structuredClone(directory)})};
      if(String(url).endsWith('/friend-requests')){sentRequest=JSON.parse(options.body);directory[0].relationship='sent';return {ok:true,json:async()=>({id:'req'})};}
      if(String(url).endsWith('/friend-requests/incoming/action')){decision=JSON.parse(options.body);return {ok:true,json:async()=>({ok:true})};}
      assert.fail('Unexpected friend request '+url);
    };
    try {
      render(React.createElement(FindFriends,{requests:[],userId:'ali',onChanged:async()=>{friendRefreshes++;},onClose(){}}));
      await act(async()=>{});
      assert.ok(screen.getByRole('button',{name:'Send request to Sara'}));
      assert.ok(screen.getByRole('button',{name:'Send request to Hamza'}));
      fireEvent.change(screen.getByLabelText('Search names or usernames'),{target:{value:'@SARA_K'}});
      assert.equal(screen.queryByRole('button',{name:'Send request to Hamza'}),null);
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Send request to Sara'})));
      assert.deepEqual(sentRequest,{personId:'sara'});assert.equal(friendRefreshes,1);
      assert.ok(screen.getByText('Request sent'));
      fireEvent.change(screen.getByLabelText('Search names or usernames'),{target:{value:'Nobody'}});
      assert.ok(screen.getByText(/No matching people/));
      cleanup();
      const incoming={id:'incoming',sender_id:'sara',recipient_id:'ali',version:3,sender:{name:'Sara',username:'sara_k'}};
      render(React.createElement(FriendRequests,{requests:[incoming],userId:'ali',onChanged:async()=>{friendRefreshes++;}}));
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Accept Sara'})));
      assert.deepEqual(decision,{action:'accept',version:3});assert.equal(friendRefreshes,2);
    }finally{cleanup();globalThis.fetch=directoryFetch;}

    const {default:ItemAssignments} = await vite.ssrLoadModule('/src/ItemAssignments.jsx');
    function AssignmentHarness({quantity}) {
      const [item,setItem]=React.useState({id:'drink',name:'Cola',quantity,unitPriceCents:10000,allocations:[]});
      return React.createElement(ItemAssignments,{item,participants:[user,sara],user,onChange:patch=>setItem(current=>({...current,...(typeof patch==='function'?patch(current):patch)}))});
    }
    render(React.createElement(AssignmentHarness,{quantity:6}));
    const addAli=screen.getByRole('button',{name:'Add one Cola to Ali'});
    act(()=>{ for(let i=0;i<8;i++) fireEvent.click(addAli); });
    assert.equal(screen.getByLabelText('Cola quantity for Ali').value,'6','batched taps never exceed quantity');
    fireEvent.click(screen.getByRole('button',{name:'Remove one Cola from Ali'}));
    fireEvent.click(screen.getByRole('button',{name:'Add one Cola to Sara'}));
    assert.equal(screen.getByLabelText('Cola quantity for Sara').value,'1');
    assert.ok(screen.getByText('All 6 assigned'));
    cleanup();
    render(React.createElement(AssignmentHarness,{quantity:1}));
    fireEvent.click(screen.getByRole('button',{name:'Assign Cola to Ali'}));
    fireEvent.click(screen.getByRole('button',{name:'Assign Cola to Sara'}));
    assert.equal(screen.getByLabelText('Cola quantity for Ali').value,'0');
    assert.equal(screen.getByLabelText('Cola quantity for Sara').value,'1');
    fireEvent.click(screen.getByRole('button',{name:'Share Cola'}));
    fireEvent.click(screen.getByRole('button',{name:'You'}));
    fireEvent.click(screen.getByRole('button',{name:'Split between 2'}));
    assert.equal(screen.getByLabelText('Cola quantity for Sara').value,'0.5');
    assert.equal(screen.getByLabelText('Cola quantity for Ali').value,'0.5');
    cleanup();

    const { default:RideEditor } = await vite.ssrLoadModule('/src/RideEditor.jsx');
    render(React.createElement(RideEditor,{initial:newRideBill('ali'),people:[user,sara],user,onAddFriend(){},onProfile(){},onClose(){},onSaved(){}}));
    fireEvent.change(screen.getByLabelText('Total ride fare'),{target:{value:'1200'}});
    assert.match(screen.getByTestId('ride-to-collect').textContent,/0.00/);
    fireEvent.click(within(document.querySelector('.participant-picker')).getByRole('button',{name:/Sara/}));
    assert.match(screen.getByTestId('ride-to-collect').textContent,/600.00/);
    assert.equal(screen.getByRole('button',{name:'Send ride shares'}).disabled,false);
    fireEvent.click(screen.getByLabelText('Who paid the original bill?'));
    fireEvent.click(within(screen.getByLabelText('Who paid the original bill?').parentElement).getByRole('button',{name:/^Sara(?: \(|$)/i}));
    assert.equal(screen.getByRole('button',{name:'Send ride shares'}).disabled,false,'joined payer needs no payment details');
    fireEvent.click(within(document.querySelector('.participant-picker')).getByRole('button',{name:/Ali/}));
    assert.match(screen.getByTestId('ride-to-collect').textContent,/0.00/);
    cleanup();
    const { default:HomeOverview } = await vite.ssrLoadModule('/src/HomeOverview.jsx');
    let selectedAction;
    const waiting={id:'pending',bill_id:'bill',debtor_id:'sara',creditor_id:'ali',amount:20000,status:'marked_paid'};
    render(React.createElement(HomeOverview,{paymentsPage:true,debts:[waiting],user,person:pid=>pid==='ali'?user:sara,bills:[{id:'bill',title:'Test ride'}],onOpen(){},onAction:(d,a)=>selectedAction=a,onCreate(){},onBills(){}}));
    fireEvent.click(screen.getByRole('button',{name:/Pending.*1/}));
    assert.ok(screen.getByRole('heading',{name:'Did these payments arrive?'}));
    fireEvent.click(screen.getByRole('button',{name:'Confirm received'}));
    assert.equal(selectedAction,'confirm');
    fireEvent.click(screen.getByRole('button',{name:'You owe'}));
    assert.ok(screen.getByRole('heading',{name:'Nothing to pay'}));
    cleanup();
    const { PaymentModal } = await vite.ssrLoadModule('/src/ui.jsx');
    let submitted = false;
    render(React.createElement(PaymentModal,{modal:{debt:waiting,action:'confirm'},person:pid=>pid==='ali'?user:sara,onClose(){},onSubmit:async()=>{submitted=true;}}));
    assert.equal(submitted,false,'opening confirmation never changes financial status');
    assert.ok(screen.getByText(/Check your bank, wallet or cash/));
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Yes, I received the money'})));
    assert.equal(submitted,true);
    cleanup();

    // Group bills by friend while excluding pending amounts from money to pay.
    const partiallyPaid={id:'partial',bill_id:'meal1',debtor_id:'ali',creditor_id:'sara',amount:120000,paid_amount:20000,pending_amount:50000,status:'marked_paid'};
    const anotherDebt={id:'another',bill_id:'meal2',debtor_id:'ali',creditor_id:'sara',amount:30000,status:'assigned'};
    const report={id:'claim',debtor_id:'ali',creditor_id:'sara',amount:50000,status:'pending',allocations:[{debtId:'partial',billId:'meal1',amount:50000}]};
    const paymentBills=[{id:'meal1',title:'Dinner'},{id:'meal2',title:'Ride home'}];
    let grouped;
    render(React.createElement(HomeOverview,{paymentsPage:true,debts:[partiallyPaid,anotherDebt],repayments:[report],user,person:pid=>pid==='ali'?user:sara,bills:paymentBills,onOpen(){},onAction:(d)=>grouped=d,onCreate(){},onBills(){}}));
    assert.match(screen.getByRole('button',{name:'You owe'}).textContent,/800$/);
    assert.ok(screen.getByRole('button',{name:/Pending.*1/}));
    assert.match(document.querySelector('.person-breakdown summary').textContent,/2 bills/);
    const chooseBalance=name=>fireEvent.click(screen.getByRole('button',{name}));
    assert.equal(screen.queryByText(/Awaiting confirmation —/),null);
    chooseBalance('Owed to you');
    assert.equal(screen.queryByText(/Awaiting confirmation —/),null);
    assert.equal(screen.getByRole('button',{name:'You owe'}).getAttribute('aria-pressed'),'false');
    chooseBalance(/Pending.*1/);
    assert.match(screen.getByText(/Awaiting confirmation — don’t pay again/).parentElement.textContent,/500.00/);
    assert.equal(screen.getByRole('button',{name:'Owed to you'}).getAttribute('aria-pressed'),'false');
    chooseBalance('You owe');
    assert.equal(screen.getAllByRole('button',{name:/^I’ve paid Rs/}).length,1,'friend gets one button across bills');
    chooseBalance('Select bills');
    assert.ok(screen.getByRole('button',{name:'Choose bills to continue'}).disabled);
    chooseBalance('Select all');
    assert.ok(screen.getByRole('button',{name:/I’ve paid Rs.*800/}));
    chooseBalance('Deselect all');
    assert.ok(screen.getAllByRole('checkbox').every(c=>!c.checked));
    fireEvent.click(screen.getByRole('checkbox',{name:/Dinner/}));
    chooseBalance(/I’ve paid Rs.*500/);
    assert.deepEqual(grouped.debts.map(d=>d.id),['partial']);
    assert.equal(grouped.amount,50000);
    chooseBalance('Select bills');
    chooseBalance('Select all');
    chooseBalance('Cancel');
    assert.equal(grouped.debts.length,1);
    fireEvent.click(screen.getByRole('button',{name:/^I’ve paid Rs/}));assert.equal(grouped.debts.length,2);cleanup();
    let paymentBody;
    render(React.createElement(PaymentModal,{modal:{debt:grouped,action:'paid'},person:pid=>pid==='ali'?user:sara,onClose(){},onSubmit:async body=>{paymentBody=body;}}));
    assert.equal(screen.getByLabelText('Amount you paid').value,'800');
    fireEvent.click(screen.getByRole('checkbox',{name:/Ride home/}));assert.equal(screen.getByLabelText('Amount you paid').value,'500');
    fireEvent.change(screen.getByLabelText('Amount you paid'),{target:{value:'100'}});
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'I’ve paid — notify Sara'})));
    assert.equal(paymentBody.amountCents,10000);assert.deepEqual(paymentBody.debtIds,['partial']);assert.ok(paymentBody.requestId);cleanup();

    paymentBody=null;
    const guest={id:'guest-test',name:'Nadia · Guest',guest:true};
    const guestDebt={...anotherDebt,id:'guest-debt',creditor_id:guest.id};
    render(React.createElement(PaymentModal,{modal:{debt:guestDebt,action:'paid'},person:()=>guest,onClose(){},onSubmit:async body=>{paymentBody=body;}}));
    assert.ok(screen.getByText(/will be marked paid immediately/));
    assert.equal(screen.queryByText(/will await confirmation/),null);
    fireEvent.change(screen.getByLabelText('Amount you paid'),{target:{value:'125'}});
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'I’ve paid — record payment'})));
    assert.equal(paymentBody.amountCents,12500);assert.deepEqual(paymentBody.debtIds,['guest-debt']);cleanup();

    render(React.createElement(HomeOverview,{paymentsPage:true,debts:[partiallyPaid,anotherDebt],repayments:[report],user:sara,person:pid=>pid==='ali'?user:sara,bills:paymentBills,onOpen(){},onAction:(d,a)=>{grouped=d;selectedAction=a;},onCreate(){},onBills(){}}));
    assert.equal(screen.queryByRole('button',{name:'Confirm received'}),null);
    fireEvent.click(screen.getByRole('button',{name:/Pending.*1/}));
    assert.ok(screen.getByRole('button',{name:'Confirm received'}));
    assert.equal(screen.queryByText('Nothing awaiting confirmation'),null);
    fireEvent.click(screen.getByRole('button',{name:'Owed to you',exact:true}));
    fireEvent.click(screen.getByRole('button',{name:'Mark as paid',exact:true}));
    assert.equal(selectedAction,'received');assert.equal(grouped.amount,80000,'pending amount is excluded');cleanup();
    paymentBody=null;
    render(React.createElement(PaymentModal,{modal:{debt:grouped,action:'received'},person:pid=>pid==='ali'?user:sara,onClose(){},onSubmit:async body=>{paymentBody=body;}}));
    assert.ok(screen.getByRole('heading',{name:'Record payment from Ali'}));
    assert.equal(screen.getByLabelText('Amount received').value,'800');
    assert.equal(screen.queryByText(/Transfer outside this app/),null);
    assert.equal(paymentBody,null,'opening the form does not settle anything');
    fireEvent.change(screen.getByLabelText('Amount received'),{target:{value:'900'}});
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Mark as paid — I received this amount'})));
    assert.equal(paymentBody,null);assert.ok(screen.getByRole('alert'));
    fireEvent.click(screen.getByRole('checkbox',{name:/Ride home/}));
    fireEvent.change(screen.getByLabelText('Amount received'),{target:{value:'200'}});
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Mark as paid — I received this amount'})));
    assert.equal(paymentBody.amountCents,20000);assert.deepEqual(paymentBody.debtIds,['partial']);assert.ok(paymentBody.requestId);cleanup();

    // Explicit receipt questions, including a price that must not vanish mid-entry.
    const choices={...bill,entryMode:'manual',discount:newBill('ali').discount,receiptTotalCents:null,receiptReview:{needsTotal:true,selectedOption:null,options:[{label:'Card',taxCents:150000,taxRate:5,taxBasis:null,receiptTotalCents:3150000},{label:'Cash',taxCents:480000,taxRate:16,taxBasis:null,receiptTotalCents:3480000}]}};
    render(React.createElement(BillEditor,{initial:choices,people:[user,sara],user,onAddFriend(){},onProfile(){},onClose(){},onSaved(){},notify(){}}));
    fireEvent.click(screen.getByRole('button',{name:/Card.*31,500/}));
    assert.equal(screen.getByLabelText('Tax amount').value,'1500');
    assert.equal(screen.getByLabelText('Final charged amount').value,'31500');
    fireEvent.change(screen.getByLabelText('Final charged amount'),{target:{value:''}});
    assert.equal(screen.queryByText('How was this bill paid?'),null);
    fireEvent.change(screen.getByLabelText('Tax amount'),{target:{value:'1500'}});
    assert.equal(screen.getByLabelText('Final charged amount').value,'');
    fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
    fireEvent.click(screen.getByRole('button',{name:'Split all items equally'}));
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,false,'legacy scan choices no longer block sending');
    fireEvent.click(screen.getByRole('button',{name:'1 Review the bill'}));
    fireEvent.change(screen.getByLabelText('Tax amount'),{target:{value:'0'}});
    fireEvent.change(screen.getByLabelText('Bill name'),{target:{value:''}});
    fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
    assert.equal(screen.getByRole('button',{name:'Review before sending'}).disabled,true);
    assert.ok(screen.getByText('Give your bill a name.'));
    cleanup();
    const rounding={...choices,receiptReview:null,receiptTotalCents:102900,serviceCents:100,
      items:[{...choices.items[0],quantity:1,unitPriceCents:102821,lineTotalCents:null,allocations:[]}],
      tax:{type:'fixed',confirmed:true,basis:'after',amountCents:0,rate:0}};
    render(React.createElement(BillEditor,{initial:rounding,people:[user,sara],user,onClose(){},notify(){}}));
    assert.equal(screen.queryByText('Matches your receipt'),null);
    fireEvent.click(screen.getByRole('button',{name:/Confirm rounding to/}));
    assert.ok(screen.getByText('Matches your receipt'));
    assert.equal(screen.queryByRole('button',{name:/Confirm rounding to/}),null);
    cleanup();
    const unknown={...choices,receiptReview:null,items:[{...choices.items[0],name:'Pizza',unitPriceCents:0,lineTotalCents:null,priceMissing:true,allocations:[]}]};
    render(React.createElement(BillEditor,{initial:unknown,people:[user,sara],user,onAddFriend(){},onProfile(){},onClose(){},onSaved(){},notify(){}}));
    fireEvent.change(screen.getByLabelText('Missing price for Pizza'),{target:{value:'500'}});assert.ok(screen.getByLabelText('Missing price for Pizza'));
    fireEvent.click(screen.getByRole('button',{name:'Use this price'}));assert.equal(screen.getByLabelText('Item 1 unit price').value,'500');assert.equal(screen.queryByLabelText('Missing price for Pizza'),null);
    // Completing an item collapses it. Undo restores assignments, not later prices.
    fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
    fireEvent.click(screen.getByLabelText('Only show unassigned items'));
    fireEvent.click(screen.getByRole('button',{name:'Add one Pizza to Ali'}));
    fireEvent.click(screen.getByRole('button',{name:'Add one Pizza to Sara'}));
    assert.equal(screen.queryByRole('button',{name:'Add one Pizza to Ali'}),null);
    fireEvent.click(screen.getByRole('button',{name:'1 Review the bill'}));
    fireEvent.change(screen.getByLabelText('Item 1 unit price'),{target:{value:'600'}});
    fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
    fireEvent.click(screen.getByRole('button',{name:'Undo assignment'}));
    assert.ok(screen.getByRole('button',{name:'Add one Pizza to Sara'}));
    fireEvent.click(screen.getByRole('button',{name:'1 Review the bill'}));
    assert.equal(screen.getByLabelText('Item 1 unit price').value,'600','Undo must preserve price edits');
    await act(async()=>{window.dispatchEvent(new window.Event('pagehide'));});
    const drafts=await vite.ssrLoadModule('/src/drafts.js');
    assert.ok(drafts.readDrafts(user.id).some(d=>d.bill.items[0]?.unitPriceCents===60000));
    cleanup();

    // Actual editor controls all support erase-then-type, including bare numeric inputs.
    const editable={...newBill('ali'),title:'Easy numbers',participants:['ali','sara'],items:[{id:'zero',name:'Food',quantity:1,unitPriceCents:0,allocations:[]}],discount:{...newBill('ali').discount,type:'percent'}};
    render(React.createElement(BillEditor,{initial:editable,people:[user,sara],user,onAddFriend(){},onProfile(){},onClose(){},onSaved(){},notify(){}}));
    for(const [label,replacement] of [['Item 1 unit price','12.50'],['Item 1 total','25'],['Item 1 quantity','2'],['Discount percentage','10'],['Tax amount','5']]){
      const input=screen.getByLabelText(label);fireEvent.change(input,{target:{value:''}});assert.equal(input.value,'',label+' can be cleared');
      fireEvent.change(input,{target:{value:replacement}});assert.equal(input.value,replacement);
    }
    fireEvent.change(screen.getByLabelText('Tax type'),{target:{value:'percent'}});
    const taxRate=screen.getByLabelText('Tax percentage');fireEvent.change(taxRate,{target:{value:'0'}});fireEvent.change(taxRate,{target:{value:''}});assert.equal(taxRate.value,'');assert.equal(taxRate.getAttribute('aria-invalid'),'true');
    fireEvent.change(taxRate,{target:{value:'5'}});
    fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
    const assigned=screen.getByLabelText('Food quantity for Sara');fireEvent.change(assigned,{target:{value:'1'}});fireEvent.change(assigned,{target:{value:''}});assert.equal(assigned.value,'');
    fireEvent.change(assigned,{target:{value:'0.5'}});assert.equal(assigned.value,'0.5');cleanup();

    // A saved/published draft must not reappear when its editor unmounts.
    function DraftHarness(){const b=React.useMemo(()=>({...newBill('hook-user'),title:'Draft hook'}),[]);const auto=drafts.useDraftAutosave('hook-user',b);return React.createElement('button',{onClick:auto.clear},auto.message);}
    render(React.createElement(DraftHarness));
    await act(async()=>{await new Promise(r=>setTimeout(r,350));});
    assert.equal(drafts.readDrafts('hook-user').length,1);
    fireEvent.click(screen.getByRole('button',{name:'Draft saved on this device'}));cleanup();
    assert.equal(drafts.readDrafts('hook-user').length,0);
    localStorage.clear();

    // Verify the onboarding and dashboard use the real profile response.
    const { default:App, BalanceList } = await vite.ssrLoadModule('/src/App.jsx');
    // Create a shared outing, attach an existing expense, start a grouped ride,
    // and repeat the old ride as a separate draft without issuing new debts.
    const outingFetch=globalThis.fetch;
    const oldRide={...newRideBill('ali'),id:'old-ride',version:2,status:'published',creatorId:'ali',title:'Old ride',date:'2020-01-01',fareCents:120000,participants:['ali','sara']};
    const outingState={user,people:[user,sara],outings:[],bills:[oldRide],debts:[{id:'ride-debt',bill_id:'old-ride',debtor_id:'sara',creditor_id:'ali',amount:60000,status:'assigned'}],repayments:[],events:[]};
    let repeated=0;
    localStorage.setItem('tab-together-session','synthetic-outing');
    globalThis.fetch=async(url,options={})=>{
      const path=String(url),body=options.body&&JSON.parse(options.body);
      if(path.endsWith('/state'))return {ok:true,json:async()=>structuredClone(outingState)};
      if(path.endsWith('/outings')){assert.deepEqual(body.members,['ali','sara']);const outing={...body,id:'outing-one',creatorId:'ali',version:1};outingState.outings.push(outing);return {ok:true,json:async()=>outing};}
      if(path.endsWith('/bills/old-ride/outing')){assert.equal(body.outingId,'outing-one');oldRide.outingId=body.outingId;oldRide.version++;return {ok:true,json:async()=>oldRide};}
      if(path.endsWith('/bills')){repeated++;assert.equal(body.bill.id,undefined);assert.equal(body.bill.outingId,null);assert.equal(body.bill.fareCents,90000);assert.equal(body.bill.date,newBill('ali').date);assert.deepEqual(body.bill.participants,['ali','sara']);const saved={...body.bill,id:'new-ride',version:1,creatorId:'ali',status:'draft'};outingState.bills.push(saved);return {ok:true,json:async()=>saved};}
      assert.fail(`Unexpected outing request: ${path}`);
    };
    try {
      render(React.createElement(App));await act(async()=>{});
      fireEvent.click(screen.getByRole('button',{name:'Open menu'}));
      fireEvent.click(screen.getByRole('button',{name:'Outings & trips'}));
      fireEvent.click(screen.getByRole('button',{name:'Plan an outing'}));
      fireEvent.change(screen.getByLabelText('Outing name'),{target:{value:'Saturday night'}});
      fireEvent.click(screen.getByRole('button',{name:'Sara',exact:true}));
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Create outing'})));
      assert.ok(screen.getByRole('heading',{name:'Saturday night.'}));
      fireEvent.click(screen.getByRole('button',{name:'Add existing bill'}));
      fireEvent.change(screen.getByLabelText('Existing bill'),{target:{value:'old-ride'}});
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Add to outing',exact:true})));
      await waitFor(()=>assert.equal(screen.queryAllByRole('dialog').length,0));
      assert.ok(screen.getByText('1 published bills · Drafts excluded'));
      fireEvent.click(await screen.findByRole('button',{name:'Add expense'}));
      fireEvent.click(screen.getByRole('button',{name:/Food & receipts/}));
      fireEvent.click(screen.getByRole('button',{name:'Enter manually'}));
      assert.equal(screen.queryByLabelText('Outing or trip (optional)'),null);
      fireEvent.change(screen.getByLabelText('Bill name'),{target:{value:'Outing dinner'}});
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Back to your space'})));
      const {readDrafts}=await vite.ssrLoadModule('/src/drafts.js');
      const outingDraft=readDrafts('ali').find(row=>row.bill.title==='Outing dinner');
      assert.equal(outingDraft.bill.outingId,'outing-one');
      assert.deepEqual(outingDraft.bill.participants,['ali']);
      fireEvent.click(await screen.findByRole('button',{name:'Add expense'}));
      fireEvent.click(screen.getByRole('button',{name:/inDrive ride.*Choose the passengers/}));
      assert.equal(screen.getByLabelText('Outing or trip (optional)').value,'outing-one');
      assert.equal(screen.getByLabelText('Total ride fare').value,'0');
      assert.ok(screen.getByText('Split equally · 1 person'));
      const passengers=within(document.querySelector('.participant-picker'));
      const passenger=passengers.getByRole('button',{name:/Sara/,pressed:false});
      assert.ok(passengers.getByRole('button',{name:/Ali.*you/,pressed:true}));
      fireEvent.click(passenger);
      assert.ok(screen.getByText('Split equally · 2 people'));
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Back to your space'})));
      fireEvent.click(await screen.findByRole('button',{name:/Old ride.*1 Jan/}));
      fireEvent.click(screen.getByRole('button',{name:'Do this again'}));
      assert.ok(screen.getByText(/New draft based on “Old ride”/));
      assert.equal(screen.getByLabelText('Outing or trip (optional)').value,'');
      assert.equal(screen.getByLabelText('Total ride fare').value,'1200');
      fireEvent.change(screen.getByLabelText('Total ride fare'),{target:{value:'900'}});
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Save as draft'})));
      assert.equal(repeated,1);assert.equal(outingState.debts.length,1);assert.equal(oldRide.fareCents,120000);
      assert.ok(await screen.findByText('This draft is only visible to you. Shares have not been sent.'));
    }finally{cleanup();globalThis.fetch=outingFetch;localStorage.clear();}
    // Celebrate only a successfully reported payment; never confirm it implicitly.
    const originalFetch=globalThis.fetch;
    const liveDebt={id:'party',bill_id:'party-bill',debtor_id:'ali',creditor_id:'sara',amount:120000,status:'assigned'};
    let reports=0,release,quickRequests=0;
    const slowReport=new Promise(resolve=>{release=resolve;});
    const previewState={user,people:[user,sara],bills:[{...newBill('sara'),id:'party-bill',creatorId:'sara',status:'published',title:'Dinner',participants:['ali','sara']}],debts:[liveDebt],repayments:[],events:[]};
    // Independent app session for the payment scenario.
    history.replaceState(null,'','/');
    localStorage.setItem('tab-together-session','synthetic-celebration');
    globalThis.fetch=async(url,options={})=>{
      if(String(url).includes('/api/offsets?'))return {ok:true,json:async()=>({items:[],nextCursor:null})};
      if(String(url).endsWith('/repayments')){
        if(JSON.parse(options.body).amountCents===120000){
          quickRequests++;
          await slowReport;
          return {ok:false,status:409,json:async()=>({error:'Payment changed'})};
        }
        reports++;if(reports===1)return {ok:false,status:409,json:async()=>({error:'Test payment failed'})};
        const body=JSON.parse(options.body);assert.equal(body.amountCents,50000);
        liveDebt.pending_amount=50000;liveDebt.status='marked_paid';
        const report={id:'test-party-report',amount:50000,status:'pending',debtor_id:'ali',creditor_id:'sara',allocations:[{debtId:liveDebt.id,billId:liveDebt.bill_id,amount:50000}]};
        previewState.repayments=[report];return {ok:true,json:async()=>report};
      }
      assert.ok(String(url).endsWith('/state'),'celebration must never call confirmation');
      return {ok:true,json:async()=>structuredClone(previewState)};
    };
    try {
      render(React.createElement(App));await act(async()=>{});
      fireEvent.click(screen.getByRole('button',{name:/^Owed to you/}));
      assert.equal(screen.getByRole('button',{name:'Owed to you'}).getAttribute('aria-pressed'),'true');
      for(const name of ['Pending','Settled']){
        fireEvent.click(screen.getByRole('button',{name}));
        assert.equal(screen.getByRole('button',{name}).getAttribute('aria-pressed'),'true');
      }
      fireEvent.click(screen.getByRole('button',{name:'Open menu'}));
      fireEvent.click(screen.getByRole('button',{name:'Home'}));
      assert.equal(screen.queryByRole('dialog'),null);
      fireEvent.click(screen.getByRole('button',{name:/^You owe/}));
      assert.equal(screen.getByRole('button',{name:'You owe',exact:true}).getAttribute('aria-pressed'),'true');
      const quick=screen.getByRole('button',{name:/^I’ve paid Rs.*1,200/});
      act(()=>{quick.click();quick.click();});
      assert.equal(quickRequests,1);
      assert.ok(screen.getByText('Reporting payment…'));
      assert.equal(screen.queryByRole('button',{name:/^I’ve paid Rs/}),null);
      assert.match(screen.getByRole('button',{name:'You owe'}).textContent,/Rs\s*0$/);
      await act(async()=>release());
      assert.ok(screen.getByRole('button',{name:/^I’ve paid Rs.*1,200/}));
      fireEvent.click(screen.getByRole('button',{name:/^Partial payment/}));
      fireEvent.change(screen.getByLabelText('Amount you paid'),{target:{value:'500'}});
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'I’ve paid — notify Sara'})));
      assert.ok(screen.getByText('Test payment failed'));assert.equal(screen.queryByRole('region',{name:'Payment celebration'}),null);
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'I’ve paid — notify Sara'})));
      const celebration=screen.getByRole('region',{name:'Payment celebration'});
      assert.match(celebration.textContent,/Thank you for paying!/);assert.match(celebration.textContent,/500.00 reported to Sara/);assert.match(celebration.textContent,/Waiting for confirmation/);
      assert.equal(liveDebt.status,'marked_paid');assert.equal(reports,2);
      assert.ok(screen.getByRole('button',{name:'Mute sound'}));
      assert.ok(screen.getByRole('button',{name:'Play celebration sound'}),'manual playback is available when automatic audio is unavailable');
      fireEvent.click(screen.getByRole('button',{name:'Close celebration'}));
      await waitFor(()=>assert.equal(screen.queryAllByRole('region',{name:'Payment celebration'}).length,0));
    }finally{cleanup();globalThis.fetch=originalFetch;localStorage.clear();}
    let paid;
    render(React.createElement(BalanceList,{debts:[{id:'outgoing',bill_id:'bill',debtor_id:'ali',creditor_id:'sara',amount:10000,status:'assigned'},{id:'incoming',bill_id:'bill',debtor_id:'sara',creditor_id:'ali',amount:20000,status:'assigned'}],user,person:pid=>pid==='ali'?user:sara,filter:'all',bills:[{id:'bill',title:'Test ride'}],onOpen(){},onPaid:debt=>{paid=debt.id;}}));
    assert.equal(screen.getAllByRole('button',{name:'I’ve paid'}).length,1);
    fireEvent.click(screen.getByRole('button',{name:'I’ve paid'})); assert.equal(paid,'outgoing');
    cleanup();
    history.replaceState(null,"","/");
    const nativeFetch=globalThis.fetch;
    globalThis.fetch=async url=>({ok:true,json:async()=>String(url).endsWith('/register')
      ? {token:'synthetic-test-session',recoveryCode:'synthetic-recovery',user}
      : String(url).endsWith('/whatsapp/link')?{enabled:true}
      : {user:{...user,whatsAppLinked:false},people:[],bills:[],debts:[],events:[]}});
    try {
      render(React.createElement(App));
      await act(async()=>{});
      fireEvent.change(screen.getByLabelText('Your name'),{target:{value:'Ali'}});
      fireEvent.change(screen.getByLabelText('Username'),{target:{value:'Ali_123'}});
      assert.equal(screen.getByLabelText('Email address (optional)').required,false);
      await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Create my profile'})));
      assert.ok(screen.getByRole('button',{name:/Split a bill/}));
      assert.equal(screen.queryByRole('heading',{name:'Link your WhatsApp to continue'}),null);
      assert.ok(screen.getByRole('heading',{name:'Keep your recovery code safe'}));
      assert.equal(localStorage.getItem('tab-together-session'),'synthetic-test-session');
      const press=name=>fireEvent.click(screen.getByRole('button',{name}));
      press('Close dialog');
      assert.equal(screen.getByLabelText('Recovery code').value,'synthetic-recovery');
      assert.ok(screen.getByRole('button',{name:'Continue'}).disabled);
      fireEvent.click(screen.getByLabelText('I’ve saved my code somewhere safe'));
      press('Continue');
      await screen.findByText('Make it yours');
      press(/Try a practice bill/);
      press('Scan sample receipt');
      press('Both of us');
      assert.match(screen.getByText(/Sam owes you/).textContent,/500.00/);
      press('Sam only');
      assert.match(screen.getByText(/Sam owes you/).textContent,/1,000.00/);
      press('Review split');
      assert.ok(screen.getByText(/Sam pays you outside/));
      press('Back to setup');
      press(/Speak a bill.*example/);
      assert.ok(screen.getByText(/Recordings go to OpenAI/));
      press('Back to setup');
      press(/Profile picture.*recognize/);
      assert.ok(screen.getByLabelText('Choose profile picture'));
      press('Back to setup');
      press('Skip to Home');
      await waitFor(()=>assert.ok(!screen.queryByText('Make it yours')));
      cleanup();
    } finally { globalThis.fetch=nativeFetch; }
  } finally { cleanup(); await vite.close(); dom.window.close(); }
});
