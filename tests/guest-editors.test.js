import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';
import {newRideBill} from '../shared/calculations.js';
import {newGuestId,guestLabel,CREATE_GUEST} from '../shared/guests.js';
import {billWithTax} from './helpers/bills.js';
import {proposal,row} from './helpers/voice.js';

test('both editors immediately select a new guest, and voice review requires an explicit identity choice',async()=>{
  const dom=new JSDOM('<body></body>',{url:'http://localhost',pretendToBeVisual:true});
  const win=dom.window;win.scrollTo=()=>{};
  Object.assign(globalThis,{window:win,document:win.document,HTMLElement:win.HTMLElement,localStorage:win.localStorage,IS_REACT_ACT_ENVIRONMENT:true});
  Object.defineProperty(globalThis,'navigator',{value:win.navigator,configurable:true});
  const vite=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom'});
  const {render,screen,fireEvent,cleanup,waitFor,within}=await import('@testing-library/react');
  const user={id:'owner',name:'Owner',claimed:true}, friend={id:'sara',name:'Sara',claimed:true};
  let created=0;
  try{
    const {guestViews}=await vite.ssrLoadModule('/src/Avatar.jsx');
    const guests=['Umar','Omar','umar'].map(name=>({name,id:newGuestId(),guest:true}));
    const [first,unique,second]=guests.map(guestViews(guests));
    assert.equal(unique.name,'Omar · Guest');
    assert.ok(first.displayName.endsWith(first.id.slice(-6)));
    assert.ok(second.displayName.endsWith(second.id.slice(-6)));
    for(const ride of [false,true]){
      const {default:Editor}=await vite.ssrLoadModule(ride?'/src/RideEditor.jsx':'/src/BillEditor.jsx');
      const initial=ride?{...newRideBill(user.id),fareCents:30000}:{...billWithTax(user.id),title:'Dinner',entryMode:'manual',
        items:[{id:'tea',name:'Tea',quantity:1,unitPriceCents:30000,eligible:true,allocations:[]}]};
      function Host(){
        const [people,setPeople]=React.useState([user,{...friend,username:'sara_k'}]);
        return React.createElement(Editor,{user,initial,people,offline:true,onAddGuest:async name=>{
          const guest={id:newGuestId(),name,guest:true};created++;
          setPeople(p=>[...p,guestViews([guest])(guest)]);return guest;
        }});
      }
      render(React.createElement(Host));
      if(!ride)fireEvent.click(screen.getByRole('button',{name:'Choose who had what'}));
      const search=screen.getByRole('searchbox',{name:'Search friends'});
      const picker=within(document.querySelector('.expense-participants'));
      fireEvent.change(search,{target:{value:'@SARA_'}});
      const sara=picker.getByRole('button',{name:/Sara/});
      assert.equal(picker.getAllByRole('button').length,1);
      fireEvent.click(sara);
      fireEvent.change(search,{target:{value:'owner'}});
      assert.equal(picker.queryByRole('button',{name:/Sara/}),null);
      fireEvent.change(search,{target:{value:'Sar'}});
      assert.ok(picker.getByRole('button',{name:/Sara/,pressed:true}));
      fireEvent.click(sara);
      fireEvent.change(search,{target:{value:'missing'}});
      assert.ok(screen.getByText('No matching friends or guests.'));
      fireEvent.click(screen.getByRole('button',{name:'Add guest'}));
      fireEvent.change(screen.getByLabelText('Guest name'),{target:{value:'Ali'}});
      fireEvent.click(screen.getByRole('button',{name:'Add to this bill'}));
      const chip=await screen.findByRole('button',{name:/Ali · Guest/,pressed:true});
      assert.equal(search.value,'');
      assert.equal(chip.getAttribute('aria-pressed'),'true');
      assert.equal(chip.querySelector('.avatar').textContent,'A');
      assert.equal(chip.querySelector('.guest-tag').textContent,'Guest');
      if(!ride)fireEvent.click(screen.getByRole('button',{name:/Assign Tea to Ali · Guest/}));
      assert.equal(screen.getByRole('button',{name:ride?'Send ride shares':'Review before sending'}).disabled,false);
      if(!ride){
        const edit=screen.getByRole('button',{name:'Edit assignments for Tea'});
        assert.equal(edit.textContent,'Edit assignments');
        assert.equal(document.querySelector('.transfer-row .guest-tag').textContent,'Guest');
        fireEvent.click(edit);
        fireEvent.click(screen.getByRole('button',{name:/Assign Tea to Owner/}));
      }
      const payer=document.querySelector('.payer-person-picker details');
      payer.open=true;
      fireEvent.click(within(payer).getByRole('button',{name:/Ali · Guest/}));
      assert.ok(screen.getByText(/Pay guests outside Paisay Dou/));
      assert.equal(screen.getByRole('button',{name:ride?'Send ride shares':'Review before sending'}).disabled,false);
      cleanup();
    }
    const {default:Review}=await vite.ssrLoadModule('/src/VoiceReview.jsx');
    let applied;
    function ReviewHost(){
      const [people,setPeople]=React.useState([user,friend]);
      const bill=billWithTax(user.id);
      return React.createElement(Review,{bill,user,people,review:{original:bill,proposal:proposal({items:[row({servings:[[{person:'Sarah',quantity:1}]]})]})},
        onApply:b=>{applied=b;},onAddGuest:async name=>{
          const guest={id:newGuestId(),name,guest:true};created++;
          setPeople(list=>[...list,{...guest,rawName:name,name:guestLabel(guest)}]);return guest;
        }});
    }
    render(React.createElement(ReviewHost));
    assert.equal(created,2);assert.equal(screen.getByRole('button',{name:'Apply to draft'}).disabled,true);
    assert.ok(screen.getByRole('option',{name:'Sara'}));
    fireEvent.change(screen.getByRole('combobox'),{target:{value:CREATE_GUEST}});
    assert.equal(created,2);
    assert.equal(screen.getByRole('textbox',{name:'Guest name'}).value,'Sarah');
    fireEvent.change(screen.getByRole('textbox',{name:'Guest name'}),{target:{value:'Sarah Khan'}});
    fireEvent.click(screen.getByRole('button',{name:'Create guest',exact:true}));
    await waitFor(()=>assert.equal(screen.getByRole('button',{name:'Apply to draft'}).disabled,false));
    fireEvent.click(screen.getByRole('button',{name:'Apply to draft'}));
    assert.equal(created,3);assert.match(applied.items[0].allocations[0].personId,/^guest-/);
  }finally{cleanup();await vite.close();win.close();}
});
