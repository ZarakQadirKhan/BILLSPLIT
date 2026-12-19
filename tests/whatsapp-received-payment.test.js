import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {offlineServer} from './helpers/offline-server.js';
import {hash} from '../server/whatsapp/meta.js';

test('WhatsApp reviews received payments, requires the matching reply and records only the chosen share once',async()=>{
  const phone='15550103456',key=randomBytes(32).toString('hex');
  const app=await offlineServer({whatsapp:{config:{transport:'openclaw',key,recipients:[phone]}},
    assistant:{model:async()=>{assert.fail('These replies should work without a model.');}}});
  try{
    await app.user('alice');await app.user('bob');await app.link('alice','bob');
    await app.db.update('wa_links',{userId:'alice'},{$set:{id:hash(phone),linkedAt:new Date(Date.now()-10000)}});
    async function publish(title,amount){
      const saved=await app.call('/bills','alice',{bill:{...app.bill('alice','bob',amount),title}});
      const published=await app.call('/bills/'+saved.data.id+'/publish','alice',{version:saved.data.version});
      assert.equal(published.status,200);
      return app.db.one('debts',{bill_id:saved.data.id});
    }
    const doomsday=await publish('Doomsday',245000),lunch=await publish('Lunch',50000);
    async function relay(path,body){
      const multipart=body instanceof FormData;
      const response=await fetch(app.base+'/api/whatsapp/relay/'+path,{method:'POST',headers:{Authorization:'Bearer '+key,
        ...multipart?{}:{'Content-Type':'application/json'}},body:multipart?body:JSON.stringify(body)});
      assert.ok(response.ok,await response.clone().text());
      return response.status===204?null:response.json();
    }
    let time=Date.now();
    async function send(text,quoted){
      const event={accountId:'default',sender:'+'+phone,conversationId:'+'+phone,messageId:randomUUID(),
        timestamp:++time,type:'text',text,quoted};
      const form=new FormData();
      form.set('event',JSON.stringify(event));
      const {reply}=await relay('event',form);
      const outboundId=randomUUID();
      await relay('result',{...event,status:'accepted',outboundId});
      return {text:reply.text,outboundId,form};
    }
    const ambiguous=await send('Bob paid me');
    assert.match(ambiguous.text,/Which bill did Bob pay you for\?/);
    const review=await send('FOR Doomsday');
    assert.match(review.text,/Received Rs\s*2,450.00 from Bob/);
    assert.match(review.text,/Doomsday · Rs\s*2,450.00/);
    assert.doesNotMatch(review.text,/Lunch/);
    assert.equal((await app.db.many('repayments')).length,0);
    assert.match((await send('YES')).text,/Reply directly/);
    const partial=await app.call('/repayments/received','alice',{debtIds:[doomsday.id],amountCents:45000,requestId:randomUUID()});
    assert.equal(partial.status,201);
    const changed=await send('YES',review.outboundId);
    assert.match(changed.text,/balance changed/i);
    assert.match(changed.text,/Rs\s*2,000.00/);
    assert.equal((await app.db.many('repayments')).length,1);
    const recorded=await send('YES',changed.outboundId);
    assert.match(recorded.text,/Recorded Rs\s*2,000.00 received from Bob/);
    assert.equal((await relay('event',recorded.form)).done,true);
    const repayments=await app.db.many('repayments');
    assert.equal(repayments.length,2);
    assert.ok(repayments.every(row=>row.status==='confirmed'&&row.recorded_by_creditor));
    assert.equal((await app.db.one('debts',{id:doomsday.id})).status,'confirmed');
    assert.equal((await app.db.one('debts',{id:lunch.id})).status,'assigned');
    const other=await send('Bob to me\nLunch\n100Rs');
    assert.match(other.text,/Received Rs\s*100.00 from Bob/);
    assert.match((await send('YES',other.outboundId)).text,/Recorded Rs\s*100.00/);
    assert.equal((await app.db.one('debts',{id:lunch.id})).paid_amount,10000);
    const direct=await send('Bob already payed me for Lunch so confirm that as payed');
    assert.match(direct.text,/Received Rs\s*400.00 from Bob/);
    assert.equal((await app.db.many('repayments')).length,3);
  }finally{await app.close();}
});
