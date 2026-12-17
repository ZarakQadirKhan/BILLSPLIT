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
    const nowAvailable=(await send('bob','BILL '+code)).reply;
    assert.doesNotMatch(nowAvailable,/Burger|Already assigned drink/);
    assert.match(nowAvailable,/Fries/);
    assert.match((await send('carol',propose(await send('carol','Fries')))).reply,/Claimed/);
    assert.equal((await app.call(endpoint+'/publish','alice',{version})).status,409);
    const draft=(await app.call('/state','alice')).data.bills.find(row=>row.id===id);
    assert.deepEqual(draft.items[0].allocations,[{personId:winner,quantity:2}]);
    assert.deepEqual(draft.items[1].allocations,[{personId:'carol',quantity:1}]);
    const edited={...draft,items:draft.items.map(item=>item.id==='burger'
      ? {...item,allocations:[{personId:'bob',quantity:1},{personId:'carol',quantity:1}]}:item)};
    const edit=await fetch(app.base+'/api'+endpoint,{method:'PUT',headers:{Authorization:'Bearer alice','Content-Type':'application/json'},
      body:JSON.stringify({bill:edited,version:draft.version})});
    assert.equal(edit.status,200,await edit.clone().text());
    const saved=await edit.json();
    const published=await app.call(endpoint+'/publish','alice',{version:saved.version});
    assert.equal(published.status,200);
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
    assert.doesNotMatch(final,/Carol|Fries|Already assigned drink/);
  }finally{await app.close();}
});
