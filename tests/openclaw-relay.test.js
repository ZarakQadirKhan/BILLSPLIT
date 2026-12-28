import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {backend,step} from '../integrations/openclaw-relay/worker.js';
import {inbound,readMedia} from '../integrations/openclaw-relay/inbound.js';
import {Queue,messageKey} from '../integrations/openclaw-relay/queue.js';
import {offlineServer} from './helpers/offline-server.js';
import {ogg} from './helpers/ogg.js';
import {proposal,row} from './helpers/voice.js';

const phones=['+15550100111','+15550100222'];
const cfg={channels:{whatsapp:{allowFrom:phones,dmPolicy:'pairing'}}};
const make=(sender,text,extra={})=>({sendPolicy:'allow',ctx:{Provider:'whatsapp',AccountId:'default',
  ChatType:'direct',SenderId:sender,OriginatingTo:sender,MessageSid:randomUUID(),Timestamp:Date.now(),
  RawBody:text,Body:'unrelated history',...extra}});
const dir=()=>mkdtempSync(join(tmpdir(),'paisay-relay-test-'));

test('takeover uses approved native IDs and raw content only; own, denied, group and unrelated chats are ignored',()=>{
  const e=make(phones[0],'  hello\n  ');
  assert.equal(inbound(e,cfg).meta.text,'  hello\n  ');
  for(const patch of [{AccountId:'other'},{SenderIsSelf:true},{ChatType:'group'},{OriginatingTo:phones[1]},
    {SenderId:'213@lid'},{SenderId:'+15550103333',OriginatingTo:'+15550103333'}])
    assert.equal(inbound({...e,ctx:{...e.ctx,...patch}},cfg),null);
  assert.equal(inbound({...e,sendPolicy:'deny'},cfg),null);
  assert.equal(inbound(make(phones[0],'text',{ReplyToId:'quoted',media:[{contentType:'image/jpeg',path:'/a'}]}),cfg).invalid,true);
});

test('queue survives restart, preserves per-chat order and handles outage, delayed staging and ambiguous send',async()=>{
  const root=dir();let queue=new Queue(root);
  const first=inbound(make(phones[0],'caption',{media:[{path:join(root,'photo'),contentType:'image/jpeg'}]}),cfg);
  const second=inbound(make(phones[0],'second'),cfg),other=inbound(make(phones[1],'other'),cfg);
  let online=false,sends=[],accepted=[];
  const deps={mediaRoot:root,permitted:()=>true,api:{
    event:async(m,j)=>{if(!online)throw Error('offline');if(m.type==='image')assert.deepEqual(Buffer.from(j.data),Buffer.from('sample'));return m.text;},
    current:async m=>m.text,ack:async(m,j)=>accepted.push([m.messageId,j.outcome])
  },transport:{ready:async()=>true,send:async(m,text)=>{sends.push([m.sender,text]);return 'out-'+sends.length;}}};
  try{
    queue.add(first);queue.add(first);queue.add(second);queue.add(other);
    await step(queue,deps);
    assert.equal(queue.next().k,messageKey(other.meta));
    await step(queue,deps);assert.equal(sends.length,0);
    queue.close();queue=new Queue(root);queue.recover();
    writeFileSync(first.path,'sample');symlinkSync(first.path,join(root,'symlink'));
    assert.throws(()=>readMedia(join(root,'symlink'),root));assert.throws(()=>readMedia('/etc/hosts',root));
    online=true;queue.db.exec('UPDATE jobs SET due=0');
    for(let i=0;i<12;i++)await step(queue,deps);
    assert.deepEqual(sends.filter(([s])=>s===phones[0]).map(([,t])=>t),['caption','second']);
    assert.ok(sends.some(([s,t])=>s===phones[1]&&t==='other'));
    const lost=inbound(make(phones[0],'lost'),cfg);queue.add(lost);await step(queue,deps);
    queue.update(messageKey(lost.meta),{stage:'sending'});queue.close();queue=new Queue(root);queue.recover();
    await step(queue,deps);assert.deepEqual(accepted.at(-1),[lost.meta.messageId,'uncertain']);
    queue.add(lost);assert.equal(queue.next(),undefined);assert.equal(sends.length,3);
  }finally{queue.close();rmSync(root,{recursive:true,force:true});}
});

test('authenticated multipart reaches linked assistant, accepts real Opus, processes photo caption and protects review across retries',async()=>{
  const key='a'.repeat(64),photos=[],heard=[],calls=[];
  const app=await offlineServer({whatsapp:{config:{transport:'openclaw',recipients:phones.map(n=>n.slice(1)),key}},
    voice:{key:'mock',fetch:async(_url,o)=>{heard.push(o.body.get('file').size);return Response.json({text:'ride home with Omaima'});}},
    assistant:{scanPhoto:async(bytes,mime,user)=>{photos.push([bytes.toString('hex'),mime,user]);return {source:'openai',expenseType:'itemized',
      receipt:{title:'Lunch',items:[{name:'Rice',quantity:1,unitPriceCents:10000,lineTotalCents:10000,eligible:true}],
        charges:{taxCents:0,taxRate:null,taxBasis:null,deliveryCents:null,serviceCents:null,tipCents:null},receiptTotalCents:10000}};},
      model:async(text,ctx)=>{
        calls.push([text,ctx.speaker.id]);
        if(text==='مجھے بوب کو پانچ سو دینے ہیں')return {name:'prepare_debt',args:{direction:'i_owe',person:'Bob',amountCents:50000,note:null}};
        if(text==='ride home with Omaima')return {name:'update_draft',args:{taxBasis:null,patch:proposal({
          title:'Ride home',expenseType:'ride',fareCents:50000,passengers:['@self','Omaima'],payers:[{person:'@self',amountCents:null}]
        })}};
        if(text==='Tea run')return {name:'update_draft',args:{taxBasis:null,patch:proposal({
          title:'Tea run',items:[row({name:'Tea',quantity:null,priceCents:10000,priceBasis:null,servings:[[{person:'Bob',quantity:2}]]})],
          tax:{kind:'percent',rate:5,amountCents:null},
          discount:{kind:'percent',rate:10,amountCents:null,capCents:null}
        })}};
        return {name:'update_draft',args:{taxBasis:null,
        patch:proposal({items:[row({target:'Rice',name:null,quantity:null,priceCents:null,servings:[[{person:'Bob',quantity:1}]]})],
          payers:[{person:'me',amountCents:null}]})}};}}});
  const fetcher=(u,o)=>fetch(app.base+new URL(u).pathname,o);
  const settings={PD_RELAY_KEY:key,PD_RELAY_URL:'https://test.invalid/api/whatsapp/relay'};
  const client=backend(settings,fetcher);
  const m=(n,t,extra={})=>inbound(make(n,t,extra),cfg).meta;
  async function send(m,job={}){
    const reply=await client.event(m,job),outbound=randomUUID();
    await client.ack(m,{outcome:'accepted',outbound});return {reply,outbound};
  }
  try{
    await app.user('alice',{linked:false});await app.user('bob',{linked:false});await app.link('alice','bob');
    const unlinked=m(phones[0],'hello');assert.match(await client.event(unlinked,{}),/link/i);
    await client.ack(unlinked,{outcome:'accepted',outbound:'first'});
    await assert.rejects(backend({...settings,PD_RELAY_KEY:'b'.repeat(64)},fetcher).event(unlinked,{}),{status:401});
    await assert.rejects(client.event({...unlinked,conversationId:phones[1]},{}),{status:403});
    for(const [i,name] of ['alice','bob'].entries()){
      const {data}=await app.call('/whatsapp/link',name,{action:'issue'});
      await send(m(phones[i],'LINK '+data.code));
      const {pendingId}= (await app.call('/whatsapp/link',name)).data;
      assert.equal((await app.call('/whatsapp/link',name,{action:'approve',attempt:pendingId})).status,200);
    }
    const jpg=Buffer.from([255,216,255,224,0,16]),caption='Bob ate the rice and I paid';
    const photo=m(phones[0],caption,{media:[{contentType:'image/jpeg'}]});
    const blob={data:jpg,mime:'image/jpeg'},review=await client.event(photo,blob);
    assert.match(review,/Reply YES/);
    assert.equal(await client.event(photo,blob),review);assert.equal(photos.length,1);
    assert.deepEqual(photos[0],[jpg.toString('hex'),'image/jpeg','alice']);
    assert.deepEqual(calls,[[caption,'alice']]);
    await client.ack(photo,{outcome:'accepted',outbound:'review-1'});
    assert.equal(await client.event(photo,blob),null);
    assert.match((await send(m(phones[0],'YES'))).reply,/directly/);
    assert.match((await send(m(phones[1],'YES',{ReplyToId:'review-1'}))).reply,/no matching/);
    assert.equal((await app.db.many('debts')).length,0);
    const yes=m(phones[0],'YES',{ReplyToId:'review-1'});
    assert.match((await send(yes)).reply,/Bill sent/);assert.equal(await client.event(yes,{}),null);
    assert.equal((await app.db.many('debts')).length,1);
    const guest='guest-'+randomUUID();
    await app.call('/guests','bob',{id:guest,name:'Umaima'});
    const audio=m(phones[1],'',{media:[{contentType:'audio/ogg'}]});
    const ride=await send(audio,{data:ogg(),mime:'audio/ogg'});
    assert.match(ride.reply,/Umaima/);assert.match(ride.reply,/Reply YES/);
    assert.deepEqual((await app.db.one('bills',{creator_id:'bob',status:'draft'})).data.participants,['bob',guest]);
    assert.equal(heard.length,1);assert.deepEqual(calls.at(-1),['ride home with Omaima','bob']);
    // Three separate answers in the real WhatsApp relay path must advance the draft.
    const before=calls.length;
    const missingQty=await send(m(phones[0],'Tea run'));
    assert.match(missingQty.reply,/Quantity for Tea/);assert.doesNotMatch(missingQty.reply,/Reply YES/);
    const badAnswer=await send(m(phones[0],'ANSWER not a quantity'));
    assert.match(badAnswer.reply,/did not match.*format/);assert.match(badAnswer.reply,/Quantity for Tea/);
    const priceBasis=await send(m(phones[0],'ANSWER 2'));
    assert.match(priceBasis.reply,/each or .*total/i);assert.doesNotMatch(priceBasis.reply,/Quantity for Tea/);
    const taxBasis=await send(m(phones[0],'line'));
    assert.match(taxBasis.reply,/before or after/i);assert.doesNotMatch(taxBasis.reply,/each or .*total/i);
    const payer=await send(m(phones[0],'after.'));
    assert.match(payer.reply,/Who paid the original bill/);assert.doesNotMatch(payer.reply,/before or after/i);
    const ready=await send(m(phones[0],'I did.'));
    assert.match(ready.reply,/Tea run/);assert.match(ready.reply,/Total Rs\s*94\.50/);
    assert.match(ready.reply,/Reply YES to send this bill/);
    assert.equal(calls.length,before+1,'structured replies do not rely on another model turn');
    assert.equal((await app.db.many('bills',{status:'published'})).length,1);
    const confirmation=await send(m(phones[0],'YES',{ReplyToId:ready.outbound}));
    assert.match(confirmation.reply,/Bill sent.*Tea run.*94\.50/);
    assert.equal((await app.db.many('bills',{status:'published'})).length,2);
    const draft=await send(m(phones[0],'مجھے بوب کو پانچ سو دینے ہیں'));
    assert.match(draft.reply,/You owe Bob.*500.00/);
    const corrected=await send(m(phones[0],'۶۰۰ روپے'));
    assert.match(corrected.reply,/You owe Bob.*600.00/);
    assert.equal((await app.db.many('bills',{status:'published'})).length,2);
    const agree=m(phones[0],'ہاں',{ReplyToId:corrected.outbound});
    assert.match((await send(agree)).reply,/Debt recorded.*[\s\S]*405.50/);
    assert.equal(await client.event(agree,{}),null);
    assert.equal((await app.db.many('bills',{status:'published'})).length,3);
  }finally{await app.close();}
});

test('a separate hook registration durably claims a single pilot message without starting a service or a model',async()=>{
  const {default:plugin}=await import('../integrations/openclaw-relay/index.js');
  const root=dir(),beforeState=process.env.OPENCLAW_STATE_DIR,beforePhone=process.env.PD_RELAY_TEST_SENDER;
  process.env.OPENCLAW_STATE_DIR=root;process.env.PD_RELAY_TEST_SENDER=phones[0];
  const hooks=new Map();
  try{
    plugin.register({on:(name,fn)=>hooks.set(name,fn),registerService(){}});
    const event=make(phones[0],'hello');
    const ctx={cfg,dispatcher:{sendFinalReply(){assert.fail('Unexpected fallback reply');}}};
    assert.equal((await hooks.get('reply_dispatch')(event,ctx)).handled,true);
    await hooks.get('reply_dispatch')(event,ctx);
    await hooks.get('reply_dispatch')(make(phones[1],'another phone'),ctx);
    assert.equal(hooks.get('before_agent_run')().outcome,'block');
    assert.throws(()=>hooks.get('before_model_request')());
    const recovered=new Queue(join(root,'paisay-dou-relay'));
    try{assert.equal(recovered.db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,1);
      assert.equal(JSON.parse(recovered.next().meta).messageId,event.ctx.MessageSid);
      process.env.PD_RELAY_TEST_SENDER=phones.join(',');
      await hooks.get('reply_dispatch')(make(phones[1],'now approved'),ctx);
      await hooks.get('reply_dispatch')(make('+15550100333','unapproved'),ctx);
      assert.equal(recovered.db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,2);
    }finally{recovered.close();}
  }finally{
    if(beforeState===undefined)delete process.env.OPENCLAW_STATE_DIR;else process.env.OPENCLAW_STATE_DIR=beforeState;
    if(beforePhone===undefined)delete process.env.PD_RELAY_TEST_SENDER;else process.env.PD_RELAY_TEST_SENDER=beforePhone;
    rmSync(root,{recursive:true,force:true});
  }
});
