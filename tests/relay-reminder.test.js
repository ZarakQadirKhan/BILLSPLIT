import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Queue} from '../integrations/openclaw-relay/queue.js';
import {outboundReminder} from '../integrations/openclaw-relay/reminder.js';

for(const scenario of ['accepted','timeout','invalid gateway result','missing executable','local opt-out','expired','lost acknowledgment','worker restarted']){
  test('outbound reminder: '+scenario,async t=>{
    const dir=mkdtempSync(join(tmpdir(),'pd-admin-test-'));
    let queue=new Queue(dir);
    t.after(()=>{queue.close();rmSync(dir,{recursive:true,force:true});});
    const id='a'.repeat(64),receipt='handoff',to='+15555550111',text='Backend-composed reminder';
    let claimed=false,sends=0;const results=[];
    if(scenario==='worker restarted'){claimed=true;queue.reserveReminder(id,receipt);queue.close();queue=new Queue(dir);}
    const client={async reminder(path,body){
      if(path==='next')return {job:claimed?null:id};
      if(path==='take'){assert.deepEqual(body,{id});claimed=true;return {id,receipt,to,text,validUntil:Date.now()+(scenario==='expired'?-1000:15000)};}
      if(path==='result'){results.push(body.status);if(scenario==='lost acknowledgment'&&results.length===1)throw Error('network');}
    }};
    const transport={async ready(){return true;},async send(target,body,key){
      assert.deepEqual(target,{accountId:'default',conversationId:to});assert.equal(body,text);assert.equal(key,'reminder-'+id);
      assert.equal(queue.reminderResult().status,'uncertain');sends++;
      if(scenario==='timeout')throw Error('no definitive result');
      if(scenario==='missing executable')throw Object.assign(Error(),{code:'ENOENT'});
      return scenario==='invalid gateway result'?null:'gateway-msg';
    }};
    const run=()=>outboundReminder(queue,{api:client,transport,permitted:n=>n===to&&scenario!=='local opt-out'});
    if(scenario==='lost acknowledgment')await assert.rejects(run());else await run();
    await run();
    const expected=['timeout','invalid gateway result','worker restarted'].includes(scenario)?'uncertain':['expired','local opt-out','missing executable'].includes(scenario)?'failed':'accepted';
    assert.ok(results.length>=1&&results.every(r=>r===expected));
    assert.equal(sends,['worker restarted','local opt-out','expired'].includes(scenario)?0:1);
    assert.equal(queue.reminderResult(),undefined);
  });
}
