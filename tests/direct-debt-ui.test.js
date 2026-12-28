import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';

test('record debt reviews the direction and exact amount before saving',async()=>{
  const dom=new JSDOM('<body></body>',{url:'http://localhost/',pretendToBeVisual:true});
  const {window}=dom;
  Object.assign(globalThis,{window,document:window.document,HTMLElement:window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
  Object.defineProperty(globalThis,'navigator',{value:window.navigator,configurable:true});
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
  const {render,screen,fireEvent,cleanup,act}=await import('@testing-library/react');
  try{
    const {default:RecordDebt}=await vite.ssrLoadModule('/src/RecordDebt.jsx');
    const submissions=[];
    render(React.createElement(RecordDebt,{initialDirection:'i_owe',people:[{id:'friend',name:'Emaan',username:'emaan'}],
      onClose(){},onSubmit:async fields=>{submissions.push(fields);}}));
    assert.equal(screen.getByRole('button',{name:'Review debt'}).disabled,true);
    const picker=screen.getByLabelText('Friend');
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole('button',{name:/Emaan.*@emaan/}));
    assert.equal(picker.closest('details').open,false);
    assert.match(picker.textContent,/Emaan/);
    fireEvent.change(screen.getByLabelText('Amount'),{target:{value:'2400'}});
    fireEvent.change(screen.getByLabelText('Note (optional)'),{target:{value:'Doomsday ticket'}});
    fireEvent.click(screen.getByRole('button',{name:'Review debt'}));
    assert.ok(screen.getByRole('heading',{name:'You owe Emaan (@emaan)'}));
    assert.equal(submissions.length,0);
    fireEvent.click(screen.getByRole('button',{name:'Edit details'}));
    fireEvent.click(screen.getByRole('radio',{name:'They owe me'}));
    fireEvent.click(screen.getByRole('button',{name:'Review debt'}));
    assert.ok(screen.getByRole('heading',{name:'Emaan (@emaan) owes you'}));
    assert.ok(screen.getByText(/Rs\s*2,400.00/));
    assert.equal(submissions.length,0);
    await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Record debt'})));
    const [{requestId,...data}]=submissions;
    assert.ok(requestId);
    assert.deepEqual(data,{personId:'friend',direction:'they_owe',amountCents:240000,note:'Doomsday ticket'});
  }finally{cleanup();await vite.close();window.close();}
});
