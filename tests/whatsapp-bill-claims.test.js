import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {offlineServer} from './helpers/offline-server.js';
import {money,calculate} from '../shared/calculations.js';
import {hash} from '../server/whatsapp/meta.js';

test('WhatsApp bill claims are private, race-safe, editable and sent individually through the relay',async()=>{
  const people={alice:'15550100111',bob:'15550100222',carol:'15550100333',dan:'15550100444'};
  const config={transport:'openclaw',key:randomBytes(32).toString('hex'),recipients:Object.values(people)};
  const app=await offlineServer({whatsapp:{config},assistant:{model:async()=>{throw Error('Claims need no AI.');}}});
  try{
    for(const [user,phone] of Object.entries(people)){
      await app.user(user);
      await app.db.update('wa_links',{userId:user},{$set:{id:hash(phone),linkedAt:new Date(Date.now()-10000)}});
      if(user!=='alice')await app.link('alice',user);
    }
    await app.publish('bob','alice',2000);
    let time=Date.now();
    async function relay(path,body){
      const multipart=body instanceof FormData;
      const response=await fetch(app.base+'/api/whatsapp/relay/'+path,{method:'POST',headers:{
        Authorization:'Bearer '+config.key,...multipart?{}:{'Content-Type':'application/json'}
      },body:multipart?body:JSON.stringify(body)});
      assert.ok(response.ok,await response.clone().text());
      return response.status===204?null:response.json();
    }
    async function send(user,text){
      const phone='+'+people[user];
      const event={accountId:'default',sender:phone,conversationId:phone,messageId:randomUUID(),timestamp:++time,type:'text',text};
      const form=new FormData();
      form.set('event',JSON.stringify(event));
      const {reply}=await relay('event',form);
      await relay('result',{...event,status:'accepted',outboundId:randomUUID()});
      return {event,reply:reply.text,form};
    }
    const bill={...app.bill('alice','bob'),title:'Pizza night',participants:['alice','bob','carol'],
      tax:{type:'percent',rate:10,basis:'after',amountCents:0,confirmed:true},
      items:[
        {id:'burger',name:'Burger',quantity:2,unitPriceCents:10000,allocations:[]},
        {id:'fries',name:'Fries',quantity:1,unitPriceCents:5000,allocations:[]},
        {id:'secret',name:'Already assigned drink',quantity:1,unitPriceCents:3000,allocations:[{personId:'alice',quantity:1}]}
      ]};
    const created=await app.call('/bills','alice',{bill});
    assert.equal(created.status,201);
    const {id,version}=created.data,endpoint='/bills/'+id;
    assert.equal((await app.call(endpoint+'/claim-code','bob',{version})).status,404);
    const activated=await app.call(endpoint+'/claim-code','alice',{version});
    assert.equal(activated.status,200);
    const code=activated.data.claimCode;
    assert.match(code,/^[A-F0-9]{10}$/);
    assert.equal((await app.call(endpoint+'/claim-code','alice',{version})).data.claimCode,code);
    assert.match((await send('dan','BILL '+code)).reply,/unavailable/);
    assert.equal((await app.call('/state','bob')).data.bills.some(row=>row.id===id),false);
    const options=(await send('bob','BILL '+code)).reply;
    assert.match(options,/2 × Burger/);
    assert.match(options,/1 × Fries/);
    assert.doesNotMatch(options,/Already assigned drink/);
    assert.match((await send('carol',code)).reply,/available to claim/);
    const getToken=reply=>reply.match(/#pick=([a-f0-9]{64})/)[1];
    const token=getToken(options);
    const pick=async(action,body={})=>{
      const response=await fetch(app.base+'/api/claim-items',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,action,...body})});
      return {status:response.status,data:await response.json()};
    };
    const menu=await pick('view');
    assert.equal(menu.status,200);
    assert.deepEqual(menu.data.items.map(i=>i.name),['Burger','Fries']);
    assert.doesNotMatch(JSON.stringify(menu.data),/secret|Already assigned drink|carol|alice|binding/);
    assert.equal((await pick('view',{token:'bad'})).status,410);
    const selection={version,items:[{id:'fries',quantity:1}]};
    assert.equal((await pick('confirm',{version,items:[...selection.items,...selection.items]})).status,409);
    assert.equal((await pick('confirm',{version,items:[{id:'secret',quantity:1}]})).status,409);
    assert.equal((await pick('confirm',{version,items:[{id:'burger',quantity:-1}]})).status,409);
    assert.equal((await pick('preview',selection)).data.share.total,5500);
    assert.equal((await pick('view')).data.share.total,0);
    const propose=(message)=>message.reply.match(/CONFIRM CLAIM ([A-F0-9]{12})/)[0];
    const bobClaim=propose(await send('bob','I had 2 burgers'));
    const carolClaim=propose(await send('carol','CLAIM '+code+' 2 Burger'));
    assert.match((await send('dan',bobClaim)).reply,/expired or is unavailable/);
    const competing=await Promise.all([send('bob',bobClaim),send('carol',carolClaim)]);
    assert.equal(competing.filter(r=>/^Claimed/.test(r.reply)).length,1);
    assert.equal(competing.filter(r=>/updated list/.test(r.reply)).length,1);
    const winner=/^Claimed/.test(competing[0].reply)?'bob':'carol';
    const winningEvent=competing[winner==='bob'?0:1];
    assert.deepEqual(await relay('event',winningEvent.form),{accountId:'default',conversationId:winningEvent.event.conversationId,messageId:winningEvent.event.messageId,done:true});
    const loser=winner==='bob'?'carol':'bob';
    assert.equal((await pick('confirm',selection)).status,winner==='bob'?200:409);
    assert.match((await send(winner,code)).reply,/Selection confirmed/);
    assert.ok((await app.call(endpoint+'/items',winner,{action:'view'})).data.confirmed);
    const nowAvailable=(await send(loser,'BILL '+code)).reply;
    assert.doesNotMatch(nowAvailable,/Burger|Already assigned drink/);
    assert.match(nowAvailable,/Fries/);
    const loserToken=getToken(nowAvailable);
    const request={...selection,token:loserToken,version:(await pick('view',{token:loserToken})).data.version};
    const [receipt,retry]=await Promise.all([pick('confirm',request),pick('confirm',request)]);
    assert.equal(receipt.status,200);
    assert.ok(receipt.data.confirmed);
    assert.deepEqual(receipt,retry);
    assert.equal((await pick('view')).data.confirmed,true);
    assert.equal((await pick('view',{token:loserToken})).data.confirmed,true);
    await app.db.update('wa_bill_claims',{id:'picker:'+hash(token)},{$set:{expiresAt:new Date(0)}});
    assert.equal((await pick('view')).status,410);
    assert.equal((await app.call(endpoint+'/publish','alice',{version})).status,409);
    const draft=(await app.call('/state','alice')).data.bills.find(row=>row.id===id);
    assert.deepEqual(draft.items[0].allocations,[{personId:winner,quantity:2}]);
    assert.deepEqual(draft.items[1].allocations,[{personId:loser,quantity:1}]);
    const edited={...draft,items:draft.items.map(item=>item.id==='burger'
      ? {...item,allocations:[{personId:'bob',quantity:1},{personId:'carol',quantity:1}]}:item)};
    const edit=await fetch(app.base+'/api'+endpoint,{method:'PUT',headers:{Authorization:'Bearer alice','Content-Type':'application/json'},
      body:JSON.stringify({bill:edited,version:draft.version})});
    assert.equal(edit.status,200,await edit.clone().text());
    const saved=await edit.json();
    const published=await app.call(endpoint+'/publish','alice',{version:saved.version});
    assert.equal(published.status,200);
    assert.equal((await pick('view',{token:loserToken})).status,410);
    assert.equal(published.data.claimCode,undefined);
    assert.equal((await app.call(endpoint+'/publish','alice',{version:saved.version})).status,409);
    const shares=calculate(edited).shares;
    const seen=new Set();
    for(let i=0;i<3;i++){
      const {job}=await relay('reminders/next',{});
      const packet=await relay('reminders/take',{id:job});
      const user=Object.keys(people).find(user=>'+'+people[user]===packet.to);
      assert.ok(['alice','bob','carol'].includes(user));
      assert.equal(seen.has(user),false);
      seen.add(user);
      assert.ok(packet.text.includes('Your share '+money(shares[user].total)));
      if(user!=='alice')assert.ok(packet.text.includes('Pay Alice '+money(shares[user].total-(user==='bob'?2000:0))));
      assert.deepEqual(await relay('reminders/take',{id:job}),{done:true});
      await relay('reminders/result',{id:job,receipt:packet.receipt,status:user==='alice'?'uncertain':'accepted',outboundId:randomUUID()});
      assert.deepEqual(await relay('reminders/take',{id:job}),{done:true});
    }
    assert.deepEqual(await relay('reminders/next',{}),{job:null});
    const final=(await send('bob','BILL '+code)).reply;
    assert.match(final,/final bill/);
    assert.ok(final.includes('Your share '+money(shares.bob.total)));
    assert.match(final,/1 × Burger/);
    assert.doesNotMatch(final,/Carol|Already assigned drink/);
    const food=app.bill('alice','bob');
    food.items[0].allocations=[];
    food.discount={...food.discount,type:'fixed',amountCents:10000};
    const second=await app.call('/bills','alice',{bill:food,collect:true});
    assert.equal(second.status,201);
    const secondPath='/bills/'+second.data.id+'/items';
    await send('bob',second.data.claimCode);
    const half=propose(await send('bob','half Dinner'));
    assert.match((await send('bob',half)).reply,/0.5 × Dinner/);
    const replay=await app.call(secondPath,'bob',{action:'confirm',version:2,items:[{id:'meal',quantity:.5}]});
    assert.equal(replay.data.selected[0].quantity,.5);
    assert.equal(replay.data.share.total,20000);
  }finally{await app.close();}
});

test('app collection without WhatsApp tracks portions, locked skips, creator corrections and completion transitions',async()=>{
  const app=await offlineServer();
  try{
    for(const user of ['alice','bob','carol','dan','eve']){
      await app.user(user,{linked:false});
      if(user!=='alice')await app.link('alice',user);
    }
    const bill=app.bill('alice','bob');
    bill.participants.push('carol','dan');
    bill.items[0].allocations=[];
    const start=await app.call('/bills','alice',{bill,collect:true});
    assert.equal(start.status,201,JSON.stringify(start.data));
    assert.ok(start.data.claimCode);
    const path='/bills/'+start.data.id;
    const pick=(user,body={})=>app.call(path+'/items',user,{action:'view',...body});
    assert.equal((await pick('eve')).status,410);
    assert.equal((await app.call(path+'/assignments','bob')).status,404);
    assert.equal((await app.call('/state/activity','bob')).data.claimSessions[0].confirmed,false);
    const confirm=(user,version,quantity)=>pick(user,{action:'confirm',version,nothing:!quantity,items:quantity?[{id:'meal',quantity}]:[]});
    assert.deepEqual((await pick('bob',{version:1})).data,{unchanged:true});
    assert.equal((await confirm('dan',1,0)).data.confirmed,true);
    assert.deepEqual((await confirm('dan',2,1)).data.selected,[]);
    assert.equal((await confirm('bob',2,.5)).data.share.total,25000);
    assert.equal((await confirm('carol',2,1)).status,409);
    assert.equal((await pick('carol')).data.items[0].available,.5);
    assert.ok((await confirm('carol',3,.5)).data.confirmed);
    assert.equal((await app.call('/state','bob')).data.debts.length,0);
    const dashboard=async()=> (await app.call(path+'/assignments','alice')).data;
    const events=async()=> (await app.db.many('events',{user_id:'alice',bill_id:start.data.id})).filter(e=>e.message.includes('All items assigned')).length;
    const {bill:latest,history}=await dashboard();
    assert.equal(history.length,2);
    assert.equal(await events(),1);
    assert.deepEqual((await app.call(path+'/assignments?version=4','alice')).data,{unchanged:true});
    async function override(version,bob,carol){
      latest.items[0].allocations=[{personId:'bob',quantity:bob},{personId:'carol',quantity:carol}];
      return (await fetch(app.base+'/api'+path,{method:'PUT',headers:{Authorization:'Bearer alice','Content-Type':'application/json'},body:JSON.stringify({bill:latest,version})})).status;
    }
    assert.equal(await override(3,.5,.5),409);
    assert.equal(await override(4,1/3,2/3),200);
    assert.equal(await events(),1);
    assert.equal(await override(5,.25,.5),200);
    assert.equal((await confirm('bob',6,.25)).data.selected[0].quantity,.25);
    assert.equal(await override(6,.25,.75),200);
    assert.equal(await events(),2);
    assert.equal((await app.call(path+'/publish','alice',{version:7})).status,200);
    assert.equal((await app.call('/state/activity','bob')).data.claimSessions.length,0);
    assert.equal((await pick('bob')).status,410);
  }finally{await app.close();}
});
