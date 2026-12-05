import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {MongoMemoryReplSet} from 'mongodb-memory-server-core';
import {createApi} from '../server/api.js';
import {reminderDay,isReminderHour,reminderQuote,queueDailyReminders} from '../server/reminders.js';
import {reminderQuotes} from '../server/reminder-quotes.js';

test('midnight uses Pakistan time and all 100 quotes substitute names and amounts safely',()=>{
  assert.equal(reminderDay(new Date('2026-11-03T19:00:00Z')),'2026-11-04');
  assert.equal(isReminderHour(new Date('2026-11-03T18:59:59Z')),false);
  assert.equal(isReminderHour(new Date('2026-11-03T19:59:59Z')),true);
  assert.equal(isReminderHour(new Date('2026-11-03T20:00:00Z')),false);
  assert.equal(reminderQuotes.length,100);
  for(let i=0;i<100;i++){
    const line=reminderQuote(i,'Sara',70000);
    assert.ok(!/\{name\}|\{amount\}|Rahul/.test(line));
    if(reminderQuotes[i].includes('{amount}'))assert.match(line,/700\.00/);
    if(reminderQuotes[i].includes('{name}'))assert.match(line,/Sara/);
  }
  assert.ok(reminderQuote(0,'$& literal',70000).startsWith('$& literal'));
});

test('daily cron retired and pre-existing reminder emails are canceled',async t=>{
  const repl=await MongoMemoryReplSet.create({replSet:{count:1}}),sent=[];
  const {api,db,mail}=await createApi(undefined,{uri:repl.getUri(),mail:{enabled:true,from:'sender@example.test',baseUrl:'https://example.test',transport:{async sendMail(m){sent.push(m);}}}});
  const app=express();app.use('/api',api);const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(async()=>{await new Promise(r=>server.close(r));await db.close();await repl.stop();});
  assert.equal((await fetch('http://127.0.0.1:'+server.address().port+'/api/cron/reminders')).status,410);
  for(const status of ['pending','failed','sending'])await db.insert('email_outbox',{id:status,kind:'reminder',status,retry_at:new Date(0)});
  assert.equal((await queueDailyReminders(db)).queued,0);
  await mail.flush();assert.equal(sent.length,0);
  assert.equal((await db.many('email_outbox',{status:'canceled'})).length,3);
});
