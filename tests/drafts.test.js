import test from 'node:test';
import assert from 'node:assert/strict';
import {writeDraft,readDrafts,removeDraft} from '../src/drafts.js';
import { billWithTax as newBill } from './helpers/bills.js';
test('device drafts restore incomplete bills, isolate users and never persist image or secret fields',()=>{
  const values=new Map(),storage={getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v)};
  const b={...newBill('ali'),title:'Unfinished',image:'SECRET',transcription:'SECRET',apiKey:'SECRET',items:[{id:'one',name:'',quantity:1,unitPriceCents:0,priceMissing:true,allocations:[],photo:'SECRET'}]};
  writeDraft('ali','one',b,storage);assert.equal(readDrafts('ali',storage)[0].bill.items[0].name,'');
  assert.equal(readDrafts('sara',storage).length,0);assert.ok(!JSON.stringify([...values]).includes('SECRET'));
  writeDraft('ali','one',{...b,title:'Edited'},storage);assert.equal(readDrafts('ali',storage).length,1);assert.equal(readDrafts('ali',storage)[0].bill.title,'Edited');
  writeDraft('ali','two',b,storage);removeDraft('ali','one',storage);assert.equal(readDrafts('ali',storage)[0].id,'two');
  assert.throws(()=>writeDraft('ali','one',b,{getItem:()=>null,setItem(){throw Error('Full');}}),/Full/);
});

test('draft trigger compares bill details with their launch defaults',async()=>{
  const {newBill,newRideBill,normalizeBill}=await import('../shared/calculations.js');
  const {emptyDraft,emptyWorkKey,workKey,draftDefaults}=await import('../src/draft-work.js');
  for(const make of [newBill,newRideBill]){
    const bill=normalizeBill({...make('payer'),title:'',participants:['payer','sam'],outingId:'outing',date:'2026-12-01'});
    const defaults=draftDefaults(bill),initial=workKey(emptyDraft('payer',bill,defaults));
    const changed=patch=>emptyWorkKey(normalizeBill({...bill,...patch}),defaults)!==initial;
    assert.equal(changed({entryMode:'scan',waitingForScan:true,_localDraftId:'navigation-only'}),false);
    assert.equal(changed({entryMode:'manual',participants:['sam','payer']}),false);
    assert.equal(changed({title:'',date:'',paidBy:'',participants:[],outingId:null}),false);
    for(const patch of [{date:'2026-11-30'},{title:'Dinner'},{participants:['payer']},{payments:[{personId:'sam',amountCents:3500}]}])
      assert.equal(changed(patch),true);
    if(bill.kind==='ride'){
      assert.equal(changed({fareCents:12500}),true);
      assert.equal(changed({fareCents:null}),false);
    }else{
      assert.equal(changed({kind:'food'}),false);
      assert.equal(changed({items:[{id:'new',name:'',quantity:1,unitPriceCents:0,allocations:[]}]}),true);
      assert.equal(changed({tax:{...bill.tax,confirmed:true}}),true);
    }
  }
});
