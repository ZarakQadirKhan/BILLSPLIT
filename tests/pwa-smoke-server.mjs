// Run after npm run build. Isolated MongoDB and fake mail transport only.
// Commands on stdin: offline, online, verify, quit.
import path from 'node:path';
import readline from 'node:readline';
import assert from 'node:assert/strict';
import {offlineServer} from './helpers/offline-server.js';
import {offsetAmount,payableAmount} from '../shared/payments.js';
// Pass 0 to test on a fresh origin without a previously installed app shell.
const port=Number(process.argv[2] ?? 5182);
const s=await offlineServer({staticRoot:path.resolve('dist'),port});
await s.user('alice');await s.user('bob');await s.link('alice','bob');await s.publish('bob','alice',20000);
console.log('Test app: '+s.base+' — restore Alice with test-only code: offline-test-alice');
const rl=readline.createInterface({input:process.stdin});
for await(const line of rl){try{
 if(line.trim()==='offline'){await s.offline();console.log('Origin server stopped. Reload now to test the cached production shell.');}
 if(line.trim()==='online'){await s.online();console.log('Origin server restored.');}
 if(line.trim()==='verify'){
  const operations=await s.db.many('offline_publications',{creator_id:'alice'});assert.equal(operations.length,1);assert.ok(operations[0].bill_id);
  const bill=await s.db.one('bills',{id:operations[0].bill_id});assert.equal(bill.status,'published');
  const debts=await s.db.many('debts',{bill_id:bill.id});assert.equal(debts.length,1);assert.equal(debts[0].amount,50000);assert.equal(offsetAmount(debts[0]),20000);assert.equal(payableAmount(debts[0]),30000);
  const offsets=await s.db.many('mutual_offsets');assert.equal(offsets.length,1);
  assert.equal((await s.db.many('bills')).length,2);assert.equal((await s.db.many('debts')).length,2);
  const events=await s.db.many('events',{bill_id:bill.id});assert.equal(events.length,2);assert.ok(s.sent.some(m=>m.to==='bob@example.test'&&/new bill share/.test(m.subject)));
  console.log(JSON.stringify({verified:true,newPublishedBills:1,newDebts:1,share:500,offset:200,remaining:300,offsetEvents:1,billEvents:events.length,mockedEmails:s.sent.length}));
 }
 if(line.trim()==='quit'){await s.close();rl.close();break;}
}catch(e){console.error('Test assertion:',e.message);}}
