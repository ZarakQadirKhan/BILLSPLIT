import test from 'node:test';
import assert from 'node:assert/strict';
import { previewVoiceBill, validateVoiceProposal, voiceContext, SAMPLE_RATE } from '../shared/voice-bill.js';
import { createVoiceProcessor } from '../server/voice-bill.js';
import { newBill, calculate } from '../shared/calculations.js';
import { encodeVoiceWav } from '../src/voice-recording.js';
import { proposal,row } from './helpers/voice.js';

const people=['Ali','Sara','Hamza','Adeel'].map(name=>({id:name.toLowerCase(),name}));
const apply=(bill,p,answers={},profiles=people)=>previewVoiceBill(bill,proposal(p),profiles,'ali',answers);
const bill=newBill('ali');
const sample=Buffer.from(await encodeVoiceWav([new Float32Array(SAMPLE_RATE)],SAMPLE_RATE).arrayBuffer()).toString('base64');
const input={audio:sample,mime:'audio/wav',consent:true,context:bill};
const mixed='میں نے half fries کھائے';

test('itemized voice participants reuse an exact friend and ask about a close or unknown name',()=>{
  const profiles=[{id:'hamza',name:'Hamza Khan',username:'hamza_k'},{id:'ali',name:'Ali'}];
  const original={...newBill('ali'),participants:['ali']};
  const exact=apply(original,{passengers:['@hamza_k']},{},profiles);
  assert.deepEqual(exact.bill.participants,['ali','hamza']);
  const close=apply(original,{passengers:['Hamzah']},{},profiles);
  const key='passenger/0/person';
  assert.equal(close.needs[0].key,key);
  assert.deepEqual(close.bill.participants,['ali']);
  assert.equal(close.controls[0].options[0][0],'hamza');
  assert.equal(close.controls[0].guestName,'Hamzah');
  assert.deepEqual(apply(original,{passengers:['Hamzah']},{[key]:'hamza'},profiles).bill.participants,['ali','hamza']);
  const unknown=apply(original,{passengers:['Farouk']},{},profiles);
  assert.equal(unknown.needs[0].guestName,'Farouk');
});
function provider(custom={}){
  const calls=[], charges=[], reserved=[];
  const db={async rateLimit(){return {count:1};},async reserveScanBudget(...args){reserved.push(args);return true;},
    async settleScanBudget(...args){charges.push(args);},...custom.db};
  const processor=createVoiceProcessor(db,{key:'test-only',...custom.options,fetch:async(url,o)=>{
    calls.push([url,o]);
    if(custom.fetch)return custom.fetch(url,o);
    if(url.endsWith('transcriptions'))return Response.json({text:custom.transcript??mixed});
    if(url.endsWith('input_tokens'))return Response.json({input_tokens:567});
    return Response.json({status:'completed',usage:{input_tokens:550,output_tokens:120},output:[{type:'message',content:[
      {type:'output_text',text:JSON.stringify(custom.output??proposal({items:[row()] }))}]}]});
  }});
  return {run:(data=input)=>processor(data,'ali',people),calls,charges,reserved};
}

test('Urdu-only, English-only and code-switched transcripts all request English output and spelling hints',async()=>{
  for(const transcript of ['میں نے آلو کے چپس کھائے','I ordered fries',mixed]){
    const p=provider({transcript,output:proposal({items:[row({name:'Fries'})]})});
    const result=await p.run({...input,context:{...bill,secret:'private-key',raw:'audio copy'}});
    assert.equal(result.items[0].name,'Fries');
    const form=p.calls[0][1].body;
    assert.match(form.get('prompt'),/rupee.*restaurant.*ticket.*inDrive/i);
    assert.deepEqual(form.getAll('keywords[]'),people.map(p=>p.name));
    assert.deepEqual(p.calls[0][1].body.getAll('languages[]'),['ur','en']);
    assert.equal(p.calls[0][1].body.get('model'),'gpt-transcribe');
    const call=JSON.parse(p.calls.find(([url])=>url.endsWith('/responses'))[1].body);
    assert.match(call.instructions,/always translate.+English/i);
    assert.deepEqual(call.text.format.schema.properties.result.anyOf[0].properties.outputLanguage.enum,['en']);
    assert.equal(call.store,false);assert.equal(call.text.format.strict,true);
    assert.equal(JSON.parse(call.input).transcript,transcript);
    assert.ok(!call.input.includes('private-key'));
    assert.deepEqual(p.charges.map(x=>x[2].stage),['voice_transcription','voice_extraction','participant_transcription']);
    assert.equal(p.reserved.length,3);
    assert.ok(!JSON.stringify([result,p.charges,p.reserved]).includes(transcript));
  }
});

test('reject script in generated text, unexpected keys, malformed and oversized values',async()=>{
  for(const p of [proposal({title:'کھانا'}),proposal({questions:['کتنے؟']}),proposal({items:[row({name:'فرائز'})]}),
    proposal({transcript:mixed}),proposal({items:[row({priceCents:-1})]}),proposal({tipCents:1.3})])
    assert.throws(()=>validateVoiceProposal(p));
  await assert.rejects(provider({output:proposal({title:'کھانا'})}).run(),/Latin letters/);
});
test('type, consent, independently measured duration, rate, budget, provider failure and timeout',async()=>{
  const p=provider();const forged=Buffer.from(sample,'base64');forged.writeUInt32LE(1000000,40);
  for(const patch of [{mime:'audio/mp3'},{consent:false},{audio:'AA=='},{audio:forged.toString('base64')},{audio:'a'.repeat(2100000)}])
    await assert.rejects(p.run({...input,...patch}));
  assert.equal(p.calls.length,0);
  const limited=provider({db:{rateLimit:async()=>({count:4})}});
  await assert.rejects(limited.run(),/limit/);assert.equal(limited.calls.length,0);
  for(const limit of [0,1]){
    let count=0;
    const exhausted=provider({db:{reserveScanBudget:async()=>++count<=limit}});
    await assert.rejects(exhausted.run(),/spending limit/);assert.equal(exhausted.calls.length,2*limit);
  }
  const down=provider({fetch:async()=>new Response('private provider detail',{status:503})});
  await assert.rejects(down.run(),/unavailable/);assert.equal(down.charges.length,0);
  const timeout=provider({options:{timeoutMs:1},fetch:async(url,{signal})=>{await new Promise(r=>setTimeout(r,15));signal.throwIfAborted();}});
  await assert.rejects(timeout.run(),/timed out/);
});
test('separate servings conserve odd paisa, fractional leftovers remain claimable, non-dining funder stays outside shares',()=>{
  const {bill:next,needs}=apply({...bill,participants:['ali','adeel']},{items:[
    row({name:'Karahi',quantity:2,priceCents:100001,servings:[[{person:'Sara',quantity:.5},{person:'@self',quantity:.5}],[{person:'Hamza',quantity:1}]]}),
    row({servings:[[{person:'@self',quantity:.5}]]})],payers:[{person:'Adeel',amountCents:100001},{person:'Sara',amountCents:45000}],nonDiners:['Adeel']});
  assert.deepEqual(needs,[]);assert.deepEqual(next.items.map(i=>i.lineTotalCents),[50001,50000,45000]);
  assert.deepEqual(next.items[0].allocations,[{personId:'sara',quantity:.5},{personId:'ali',quantity:.5}]);
  assert.ok(!next.participants.includes('adeel'));assert.equal(calculate(next).paymentDifference,0);
  assert.equal(calculate(next).unassignedUnits,.5);assert.equal(next.tax.confirmed,false);
});
test('discount semantics, fees, exclusions, explicit zero tax, and reconciliation',()=>{
  const base={items:[row({priceCents:2400000}),row({name:'Excluded',priceCents:100000,eligible:false})],
    receiptTotalCents:1720000,tax:{kind:'fixed',amountCents:0,rate:null},tipCents:20000};
  const discount=(kind,rate=null,capCents=null,amountCents=null)=>({kind,rate,capCents,amountCents});
  for(const [d,expected] of [[discount('fixed',null,null,200000),200000],[discount('percent',40),960000],[discount('eligible_cap',40,2000000),800000]]){
    const next=apply(bill,{...base,discount:d}).bill;
    assert.equal(calculate(next).discount,expected);assert.equal(next.tax.confirmed,true);
    if(d.kind==='eligible_cap')assert.equal(calculate(next).receiptDifference,0);
  }
  const legacy=apply({...bill,calculationVersion:1},{...base,discount:discount('savings_cap',40,200000)});
  assert.equal(legacy.needs.length,0);assert.equal(calculate(legacy.bill).discount,200000);
  for(const kind of ['savings_cap','unsupported']){
    const p={...base,discount:discount(kind,40,200000)};
    assert.equal(apply(bill,p).needs[0].key,'discount');
    assert.deepEqual(apply(bill,p,{discount:'1899.99'}).bill.discount,{...bill.discount,type:'fixed',amountCents:189999});
  }
});
test('ambiguous profile, price and repeated row require review; targeted changes preserve unrelated edits',()=>{
  const profiles=[...people,{id:'sara2',name:'Sara',username:'sara_2'}];
  const p={items:[row({quantity:2,priceBasis:'unclear',servings:[[{person:'Sara',quantity:.5}]]})]};
  const unresolved=apply(bill,p,{},profiles);assert.equal(unresolved.needs.length,2);
  const resolved=apply(bill,p,{'item/0/serving/0/0/person':'sara2','item/0/basis':'unit'},profiles);
  assert.equal(calculate(resolved.bill).subtotal,90000);
  const open=apply(bill,p,{'item/0/serving/0/0/person':'unassigned:','item/0/basis':'unit'},profiles);
  assert.equal(open.needs.length,0);assert.equal(calculate(open.bill).unassignedUnits,2);
  const [fries]=resolved.bill.items;
  const latest={...resolved.bill,title:'Changed during processing',items:[fries,{...fries,id:'second',name:'Fries'}],tipCents:1234};
  const correction={items:[row({target:fries.id,name:null,quantity:null,priceCents:50000})]};
  assert.equal(apply(latest,correction).needs[0].key,'item/0');
  const edited=apply(latest,correction,{'item/0':'second'}).bill;
  assert.deepEqual(edited.items[0],fries);assert.equal(edited.items[1].lineTotalCents,50000);
  assert.equal(edited.tipCents,1234);assert.equal(edited.title,latest.title);
  assert.equal(apply(bill,{items:[row({priceCents:null,priceBasis:null})]}).bill.items[0].priceMissing,true);
  assert.ok(!Object.hasOwn(voiceContext({...edited,raw:mixed}),'raw'));
});
test('voice draft leaves unstated payer and tax open and preserves an existing draft’s payer',()=>{
  const first=apply(bill,{items:[row()]}).bill;
  assert.equal(first.paidBy,'');assert.equal(first.tax.confirmed,false);
  const corrected=apply({...first,paidBy:'sara'},{title:'Dinner'}).bill;
  assert.equal(corrected.paidBy,'sara');
});
test('microphone denial and cancellation during permission clean up the real capture adapter',async()=>{
  const {recordVoice}=await import('../src/voice-recording.js');
  let closed=0, stopped=0, grant;
  class Context{resume(){return Promise.resolve();}close(){closed++;return Promise.resolve();}}
  const devices={getUserMedia:async()=>{throw new DOMException('blocked','NotAllowedError');}};
  const original=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  globalThis.window={AudioContext:Context};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:devices}});
  try{
    await assert.rejects(recordVoice(new AbortController().signal,()=>{}),/permission was denied/);
    devices.getUserMedia=()=>new Promise(resolve=>{grant=resolve;});
    const ctrl=new AbortController(),pending=recordVoice(ctrl.signal,()=>{});
    ctrl.abort();grant({getTracks:()=>[{stop(){stopped++;}}]});
    await assert.rejects(pending,{name:'AbortError'});
    assert.equal(closed,2);assert.equal(stopped,1);
  }finally{delete globalThis.window;if(original)Object.defineProperty(globalThis,'navigator',original);else delete globalThis.navigator;}
});

test('ambiguous discount cap is resolved explicitly before applying it',()=>{
  const change={items:[row({priceCents:3000000})],discount:{kind:'unclear',rate:40,capCents:200000,amountCents:null}};
  assert.equal(apply(bill,change).needs[0].key,'discountBasis');
  const eligible=apply(bill,change,{discountBasis:'eligible_cap'});
  assert.deepEqual(eligible.needs,[]);
  assert.equal(calculate(eligible.bill).discount,80000);
  const savings=apply(bill,change,{discountBasis:'savings_cap'});
  assert.equal(savings.needs[0].key,'discount');
  assert.equal(calculate(apply(bill,change,{discountBasis:'savings_cap',discount:'2000'}).bill).discount,200000);
});

test('replacing the recorded row with a new row of the same name requires reselection',()=>{
  const original=apply(bill,{items:[row()]}).bill;
  const latest={...original,items:[{...original.items[0],id:'replacement',lineTotalCents:12000}]};
  const changes=proposal({items:[row({target:'Fries',name:null,quantity:null,priceCents:55000})]});
  const pending=previewVoiceBill(latest,changes,people,'ali',{},original);
  assert.equal(pending.needs[0].key,'item/0');
  assert.equal(pending.bill.items[0].lineTotalCents,12000);
  const accepted=previewVoiceBill(latest,changes,people,'ali',{'item/0':'replacement'},original);
  assert.deepEqual(accepted.needs,[]);
  assert.equal(accepted.bill.items[0].lineTotalCents,55000);
});

test('one ambiguous clip retains its fare and named group for either editor',async()=>{
  const {proposalForEditor}=await import('../shared/voice-bill.js');
  const spoken=proposal({expenseType:'unclear',fareCents:150000,passengers:['Sara','@self'],
    payers:[{person:'Hamza',amountCents:null}],nonDiners:['Hamza']});
  const base={...newBill('ali'),participants:[],paidBy:''};
  const ride=apply({...base,kind:'ride'},proposalForEditor(spoken,'ride')).bill;
  assert.deepEqual(ride.participants,['sara','ali']);
  assert.equal(calculate(ride).shares.sara.total,75000);
  assert.equal(ride.paidBy,'hamza');
  const regular=apply(base,proposalForEditor(spoken,'itemized')).bill;
  assert.deepEqual(regular.participants,['sara','ali']);assert.equal(calculate(regular).subtotal,150000);
  assert.equal(calculate(regular).unassignedUnits,1);
  const updated=apply(ride,proposalForEditor(proposal({expenseType:'ride',receiptTotalCents:151000}),'ride',true)).bill;
  assert.equal(updated.fareCents,150000);assert.equal(calculate(updated).receiptDifference,1000);
});
