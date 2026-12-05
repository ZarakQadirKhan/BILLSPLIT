import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {chmodSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {phone} from './inbound.js';

export const messageKey=m=>createHash('sha256').update(JSON.stringify([m.accountId,m.messageId])).digest('hex');
const DAY=86400000;
export class Queue {
  constructor(dir){
    mkdirSync(dir,{recursive:true,mode:0o700});
    chmodSync(dir,0o700);
    this.db=new DatabaseSync(join(dir,'relay.sqlite'));
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS jobs(
        seq INTEGER PRIMARY KEY,k TEXT UNIQUE,chat TEXT,created INTEGER,stage TEXT,
        meta TEXT,mime TEXT,file TEXT,data BLOB,reply TEXT,outcome TEXT,outbound TEXT,
        attempts INTEGER DEFAULT 0,due INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS reminder_results(id TEXT PRIMARY KEY,receipt TEXT NOT NULL,outcome TEXT NOT NULL,outbound TEXT);
      CREATE INDEX IF NOT EXISTS relay_chat ON jobs(chat,seq);`);
    chmodSync(join(dir,'relay.sqlite'),0o600);
  }
  recover(){
    // Only called at exclusive Gateway service startup. Sending may already have succeeded.
    this.db.exec("UPDATE jobs SET stage='ack',outcome='uncertain',reply=NULL WHERE stage='sending'");
  }
  reminderResult(){
    return this.db.prepare('SELECT id,receipt,outcome AS status,outbound AS outboundId FROM reminder_results ORDER BY rowid LIMIT 1').get();
  }
  reserveReminder(id,receipt){
    // Persist uncertainty BEFORE crossing the send boundary. On restart we only report the outcome.
    return this.db.prepare("INSERT OR IGNORE INTO reminder_results VALUES(?,?,'uncertain',NULL)").run(id,receipt).changes===1;
  }
  finishReminder(id,status,outbound){
    this.db.prepare('UPDATE reminder_results SET outcome=?,outbound=? WHERE id=?').run(status,outbound,id);
  }
  forgetReminder(id){this.db.prepare('DELETE FROM reminder_results WHERE id=?').run(id);}
  add(record,attachment){
    const {meta,mime,path,invalid}=record;
    const k=messageKey(meta),chat=phone(meta.conversationId),encoded=JSON.stringify(meta);
    const stage=invalid?'notice':meta.type!=='text'&&!attachment?'stage':'upload';
    this.db.prepare('INSERT OR IGNORE INTO jobs(k,chat,created,stage,meta,mime,file,data) VALUES(?,?,?,?,?,?,?,?)')
      .run(k,chat,Date.now(),stage,encoded,mime||'',path||null,attachment?.bytes||null);
    if(attachment)this.db.prepare("UPDATE jobs SET stage='upload',file=NULL,data=? WHERE k=? AND chat=? AND meta=? AND stage='stage'").run(attachment.bytes,k,chat,encoded);
  }
  next(now=Date.now()){
    this.db.prepare("DELETE FROM jobs WHERE stage='done' AND created<?").run(now-8*DAY);
    return this.db.prepare(`SELECT * FROM jobs j WHERE stage!='done' AND due<=? AND NOT EXISTS
      (SELECT 1 FROM jobs older WHERE older.chat=j.chat AND older.seq<j.seq AND older.stage!='done')
      ORDER BY due,seq LIMIT 1`).get(now);
  }
  update(k,fields){
    const names=Object.keys(fields);
    if(names.some(n=>!['stage','reply','outcome','outbound','due','attempts','data','file','meta'].includes(n)))throw Error('Invalid queue field');
    this.db.prepare('UPDATE jobs SET '+names.map(n=>n+'=?').join(',')+' WHERE k=?').run(...Object.values(fields),k);
  }
  retry(job){
    this.update(job.k,{attempts:job.attempts+1,due:Date.now()+Math.min(60000,1000*2**Math.min(6,job.attempts))});
  }
  done(k,outcome){
    this.update(k,{stage:'done',meta:null,reply:null,data:null,file:null,outcome,due:0});
  }
  close(){this.db.close();}
}
