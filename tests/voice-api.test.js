import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineServer} from './helpers/offline-server.js';
import {proposal,row} from './helpers/voice.js';
import {encodeVoiceWav} from '../src/voice-recording.js';

test('authenticated voice route only returns draft fields and records cost, even with a real database',async()=>{
  const requests=[],output=proposal({title:'Lunch',items:[row()]});
  const app=await offlineServer({voice:{key:'mock',fetch:async(url,o)=>{
    requests.push(url);
    if(url.endsWith('transcriptions'))return Response.json({text:'کھانا for four'});
    if(url.endsWith('input_tokens'))return Response.json({input_tokens:400});
    assert.deepEqual(JSON.parse(JSON.parse(o.body).input).people.map(p=>p.id).sort(),['alice','bob']);
    return Response.json({status:'completed',usage:{input_tokens:400,output_tokens:50},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(output)}]}]});
  }}});
  try{
    await app.user('alice');await app.user('bob');await app.user('private');await app.link('alice','bob');
    const wav=encodeVoiceWav([new Float32Array(16000)],16000);
    const payload={consent:true,mime:'audio/wav',language:'English',audio:Buffer.from(await wav.arrayBuffer()).toString('base64'),peopleIds:['alice','bob','private']};
    const call=(user,data,mime='application/vnd.paisay.voice+json')=>fetch(app.base+'/api/voice-bill',{
      method:'POST',headers:{'Content-Type':mime,...user&&{Authorization:'Bearer '+user}},body:JSON.stringify(data)});
    assert.equal((await call(null,payload)).status,401);
    assert.equal((await call('alice',payload,'application/json')).status,415);
    assert.equal((await call('alice',{...payload,consent:false})).status,400);assert.equal(requests.length,0);
    const response=await call('alice',payload);assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{proposal:output});
    for(const name of ['bills','debts','events','repayments','email_outbox','publications'])assert.equal((await app.db.many(name,{})).length,0);
    const usage=await app.db.many('ai_usage',{});assert.equal(usage.length,2);
    assert.ok(!JSON.stringify(usage).includes('کھانا'));assert.ok(!JSON.stringify(usage).includes(payload.audio));
  }finally{await app.close();}
});
