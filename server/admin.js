import express from 'express';
import {photoBody,photoFields} from './profile-photos.js';
import {randomUUID,randomInt,randomBytes} from 'node:crypto';
import {calculate,money} from '../shared/calculations.js';
import {confirmedAmount,payableAmount,pendingAmount,offsetAmount} from '../shared/payments.js';
import {guestLabel} from '../shared/guests.js';
import {normalizeUsername} from '../shared/identity.js';
import {reminderQuote,reminderBalance} from './reminders.js';
import {reminderQuotes} from './reminder-quotes.js';
import {lockLedgerUsers} from './ledger-locks.js';
import {hash} from './whatsapp/meta.js';
import {billShareText} from './whatsapp/bill-claims.js';

const HOUR=3600000, RELAY_INTERVAL=5*60000;
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
export const isAdmin=user=>user?.claimed===true && user.email_verified===true && user.is_admin===true;
const audit=(db,actor,action,fields={})=>db.insert('admin_audit',{id:randomUUID(),at:new Date(),actor,action,...fields});
const clean=s=>String(s).replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,80);
const personFields={_id:0,id:1,name:1,username:1,claimed:1};
async function directory(db){
  const users=await db.many('users',{},{projection:personFields});
  const guests=await db.many('guests',{},{projection:{id:1,name:1,_id:0}});
  return new Map([...users,...guests.map(p=>({...p,guest:true}))].map(p=>[p.id,p]));
}
const label=p=>p?.guest?guestLabel(p):p?.username?p.name+' (@'+p.username+')':p?.name||'Unknown participant';
function totals(debts){
  return debts.reduce((r,d)=>({payable:r.payable+payableAmount(d),pending:r.pending+pendingAmount(d),
    settled:r.settled+confirmedAmount(d),offset:r.offset+offsetAmount(d)}),{payable:0,pending:0,settled:0,offset:0});
}
async function ledger(db,filters){
  const people=await directory(db),who=id=>label(people.get(id));
  const rows=await db.many('bills',['draft','published','cancelled'].includes(filters.status)?{status:filters.status}:{},{sort:{created_at:-1,id:1}});
  const byBill=new Map();
  for(const d of await db.many('debts',{bill_id:{$in:rows.map(b=>b.id)}},{projection:{bill_id:1,debtor_id:1,creditor_id:1,status:1,amount:1,paid_amount:1,offset_amount:1,pending_amount:1,_id:0}})){
    if(!byBill.has(d.bill_id))byBill.set(d.bill_id,[]);
    byBill.get(d.bill_id).push(d);
  }
  const q=String(filters.q||'').trim().toLowerCase().slice(0,100);
  const bills=[],pairs=new Map();
  for(const row of rows){
    const participants=row.participants.map(who),creator=who(row.creator_id),b=row.data;
    if(q&&![b.title,b.date,creator,...participants].some(v=>v?.toLowerCase().includes(q)))continue;
    const debts=byBill.get(row.id)||[],amounts=totals(debts);
    const state=row.status!=='published'?row.status:amounts.payable?'payable':amounts.pending?'pending':'settled';
    if(filters.payment && !(filters.payment==='pending'?amounts.pending>0:state===filters.payment))continue;
    for(const d of debts){
      const key=JSON.stringify([d.debtor_id,d.creditor_id]);
      const pair=pairs.get(key)||{from:who(d.debtor_id),to:who(d.creditor_id),...totals([])};
      pair.payable+=payableAmount(d);
      pair.pending+=pendingAmount(d);
      pair.settled+=confirmedAmount(d);
      pair.offset+=offsetAmount(d);
      pairs.set(key,pair);
    }
    bills.push({id:row.id,title:b.title||'Untitled bill',date:b.date,status:row.status,state,creator,participants,
      total:calculate(b).total,...amounts,debts:debts.map(d=>({from:who(d.debtor_id),to:who(d.creditor_id),amount:d.amount,...totals([d])}))});
  }
  const page=Math.max(0,Number.parseInt(filters.page,10)||0);
  const pairPage=Math.max(0,Number.parseInt(filters.pairPage,10)||0);
  const balances=[...pairs.values()].sort((a,b)=>b.payable-a.payable||a.from.localeCompare(b.from)||a.to.localeCompare(b.to));
  return {count:bills.length,bills:bills.slice(page*25,(page+1)*25),balanceCount:balances.length,
    balances:balances.slice(pairPage*25,(pairPage+1)*25)};
}

export function reminderText(name,total,groups,quote){
  const head='Hi '+clean(name)+',\n\n'+reminderQuote(quote,clean(name),total)+'\n\nStill to pay: '+money(total)+'\n';
  const footer='\nAlready transferred money? Open Paisay Dou and tap “I’ve paid” on the bill. Pending payments and settled amounts are excluded.';
  let text=head,rest=total;
  for(const [index,g] of groups.entries()){
    const line='• '+clean(g.name)+': '+money(g.amount)+'\n';
    if(text.length+line.length+footer.length>3400){
      text+='• '+(groups.length-index)+' more in Paisay Dou: '+money(rest)+'\n';break;
    }
    text+=line;rest-=g.amount;
  }
  return text+footer;
}

export function createAdminReminders(db,config,enabled,clock=()=>new Date()){
  const timestamp=()=>clock().getTime();
  const pilotNumbers=new Map((config.recipients||[]).map(n=>[hash(n),n]));
  function reason(person,link,balance,pending){
    if(person?.guest)return 'Guest';
    if(!person?.claimed)return 'Unclaimed profile';
    if(balance<=0)return pending?'Awaiting payment confirmation':'Nothing payable';
    if(!link?.binding)return 'WhatsApp is unlinked';
    if(link.remindersAllowed!==true)return 'WhatsApp reminders are off';
    if(!enabled||config.transport!=='openclaw'||!pilotNumbers.has(link.id))return 'Outside active relay pilot';
    return null;
  }
  async function recipientRows(selected) {
    const people=await directory(db);
    const balances=new Map(),links=new Map((await db.many('wa_links',{},{projection:{id:1,binding:1,userId:1,remindersAllowed:1,_id:0}})).map(l=>[l.userId,l]));
    const filter=selected ? {debtor_id:{$in:[...selected]}} : {};
    for(const d of await db.many('debts',filter,{projection:{debtor_id:1,amount:1,status:1,paid_amount:1,pending_amount:1,_id:0}})){
      const b=balances.get(d.debtor_id)||{total:0,pending:0};b.total+=payableAmount(d);b.pending+=pendingAmount(d);balances.set(d.debtor_id,b);
    }
    const recent=new Set((await db.many('reminder_limits',{until:{$gt:timestamp()}})).map(r=>r.id));
    const rows=[];
    for(const [id,p] of people){
      if(selected && !selected.has(id))continue;
      const {total=0,pending=0}=balances.get(id)||{},link=links.get(id);
      const skip=reason(p,link,total,pending)||(recent.has(id)?'Already included within 24 hours':null);
      rows.push({user:id,name:label(p),total,pending,reason:skip,...skip?{}:{binding:link.binding}});
    }
    return rows.sort((a,b)=>a.name.localeCompare(b.name)||a.user.localeCompare(b.user));
  }
  async function recipients(){
    return db.transaction(async()=>({rows:(await recipientRows()).filter(r=>r.total>0)
      .map(({user,name,total,reason})=>({user,name,total,reason}))}));
  }
  async function preview(actor,selection){
    if(selection!==undefined && (!Array.isArray(selection)||!selection.length||
        selection.some(id=>typeof id!=='string'||!id.length||id.length>100)))fail(400,'Select at least one person to remind.');
    if((await db.rateLimit('reminder-preview:'+actor,60000)).count>6)fail(429,'Wait a minute before creating another preview.');
    const selected=selection===undefined ? null : new Set(selection);
    return db.transaction(async()=>{
      const rows=await recipientRows(selected);
      if(selected && rows.length!==selected.size)fail(400,'A selected person is unavailable. Refresh the list and try again.');
      const batch={id:randomUUID(),actor,createdAt:clock(),deleteAfter:new Date(timestamp()+24*HOUR),status:'preview',rows};
      await db.insert('reminder_batches',batch);
      return view(batch);
    });
  }
  async function view(batch){
    const jobs=new Map((await db.many('reminder_jobs',{batch:batch.id})).map(j=>[j.user,j]));
    const counts={queued:0,dispatching:0,accepted:0,delivered:0,failed:0,uncertain:0,skipped:0,eligible:0};
    const rows=batch.rows.map(({user,name,total,pending,reason})=>{
      const j=jobs.get(user),status=j?.status||(reason?'skipped':'eligible');
      counts[status]++;
      return {user,name,total:j?.total??total,pending,reason:j?.reason||reason,status};
    });
    return {id:batch.id,createdAt:batch.createdAt,status:batch.status,counts,rows};
  }
  async function confirm(actor,id){
    return db.transaction(async()=>{
      const b=await db.one('reminder_batches',{id,actor});if(!b)fail(404,'Preview unavailable.');
      if(b.status==='confirmed')return view(b);
      if(timestamp()-Number(b.createdAt)>10*60000)fail(409,'Preview expired. Generate a fresh preview.');
      const eligible=b.rows.filter(r=>!r.reason);
      if(!eligible.length)fail(409,'There are no eligible recipients.');
      // Large batches can need several relay polls. Give each job time to reach the front.
      const now=timestamp();
      const queued=await db.many('reminder_jobs',{status:'queued',$or:[{expiresAt:{$gt:new Date(now)}},
        {expiresAt:{$exists:false},createdAt:{$gt:new Date(now-HOUR)}}]},{projection:{id:1}});
      const expiresAt=new Date(now+Math.max(HOUR,(queued.length+eligible.length+1)*RELAY_INTERVAL));
      await db.update('reminder_batches',{id},{$set:{status:'confirmed'},$unset:{deleteAfter:''}});
      for(const row of eligible){
        const key=hash(JSON.stringify([id,row.user])),prior=await db.one('reminder_limits',{id:row.user});
        const skip=prior?.until>timestamp();
        if(!skip)await db.update('reminder_limits',{id:row.user},{$set:{until:timestamp()+24*HOUR}},{upsert:true});
        await db.insert('reminder_jobs',{id:key,batch:id,user:row.user,binding:row.binding,actor,createdAt:clock(),expiresAt,total:row.total,
          quote:randomInt(reminderQuotes.length),status:skip?'skipped':'queued',reason:skip?'Already included within 24 hours':null});
      }
      await audit(db,actor,'batch confirmed',{batch:id});
      return view({...b,status:'confirmed'});
    });
  }
  async function expire(){
    // Past the handoff boundary a crash or timeout may conceal a successful send.
    for(const [status,filter,next,reason] of [
      ['dispatching',{started:{$lt:timestamp()-120000}},'uncertain','No Gateway result. Check the private chat before sending again.'],
      ['queued',{$or:[{expiresAt:{$lte:clock()}},{expiresAt:{$exists:false},createdAt:{$lt:new Date(timestamp()-HOUR)}}]},'skipped','Relay did not collect this message before it expired.']
    ]){
      const stale=await db.many('reminder_jobs',{status,...filter},{projection:{id:1,actor:1,batch:1,kind:1,billId:1},limit:50});
      for(const job of stale){
        await db.transaction(async()=>{
          const change=await db.update('reminder_jobs',{id:job.id,status,...filter},{$set:{status:next,reason}});
          if(change.modifiedCount)await audit(db,job.actor,job.kind==='bill-share'?'bill share '+next:'reminder '+next,{batch:job.batch,bill:job.billId,job:job.id,reason});
        });
      }
    }
  }
  async function next(){
    await expire();
    const [j]=await db.many('reminder_jobs',{status:'queued'},{sort:{createdAt:1,id:1},limit:1,projection:{id:1,_id:0}});
    return {job:j?.id||null};
  }
  async function takeBillShare(job){
    const row=await db.one('bills',{id:job.billId,status:'published','data.participants':job.user});
    const recipient=await db.one('users',{id:job.user,claimed:true});
    const linked=await db.update('wa_links',{userId:job.user,binding:job.binding},{$inc:{billShareChecks:1}});
    const link=linked.matchedCount&&await db.one('wa_links',{userId:job.user,binding:job.binding});
    const phone=link&&pilotNumbers.get(link.id);
    if(!row||!recipient||!phone||timestamp()>=Number(job.expiresAt)){
      await db.update('reminder_jobs',{id:job.id,status:'queued'},{$set:{status:'skipped',reason:'Bill or verified WhatsApp link unavailable, or message expired.'}});
      return {done:true};
    }
    const receipt=randomUUID(),text=await billShareText(db,row,job.user);
    await db.update('reminder_jobs',{id:job.id,status:'queued'},{$set:{status:'dispatching',started:timestamp(),receipt}});
    return {id:job.id,receipt,to:'+'+phone,text,validUntil:timestamp()+15000};
  }
  async function takeReview(job){
    const payment=await db.one('repayments',{id:job.payment,creditor_id:job.user,status:'pending',manual_review:{$ne:true}});
    const skip=async()=>{
      await db.update('reminder_jobs',{id:job.id},{$set:{status:'skipped',reason:'Review no longer eligible'}});
      return {done:true};
    };
    if(!payment?.final_warning_at||Date.parse(payment.auto_confirm_at)<=timestamp()+15000)return skip();
    await lockLedgerUsers(db,[job.user,payment.debtor_id]);
    const recipient=await db.one('users',{id:job.user,claimed:true});
    const payer=await db.one('users',{id:payment.debtor_id,claimed:true});
    const filter={userId:job.user,binding:job.binding,remindersAllowed:true};
    const link=await db.one('wa_links',filter);
    if(!recipient||!payer||reason(recipient,link,payment.amount,0))return skip();
    const debts=await db.many('debts',{id:{$in:payment.allocations.map(a=>a.debtId)}});
    if(debts.length!==payment.allocations.length||debts.some(d=>d.status!=='marked_paid'||d.last_rejected_at||d.creditor_id!==job.user))return skip();
    await db.update('wa_links',filter,{$inc:{reminderChecks:1}});
    const receipt=randomUUID(),deadline=new Date(payment.auto_confirm_at).toLocaleString('en-GB',{timeZone:'Asia/Karachi',dateStyle:'medium',timeStyle:'short'});
    const text='Paisay Dou · Final payment review\n'+clean(payer.name)+' reported paying you '+money(payment.amount)+'. Automatic confirmation is due on '+deadline+' PKT. Check your account. If the money did not arrive, choose Not received in Payments before then. No bank transfer has been verified.';
    await db.update('reminder_jobs',{id:job.id,status:'queued'},{$set:{status:'dispatching',started:timestamp(),receipt}});
    await audit(db,job.actor,'payment warning handed to relay',{job:job.id});
    return {id:job.id,receipt,to:'+'+pilotNumbers.get(link.id),text,validUntil:timestamp()+15000};
  }
  async function take(id){
    return db.transaction(async()=>{
      const job=await db.one('reminder_jobs',{id,status:'queued'});if(!job)return {done:true};
      if(job.kind==='payment-review')return takeReview(job);
      if(job.kind==='bill-share')return takeBillShare(job);
      // Serialize the final ledger read with publication, repayments and offsets.
      const actor=await db.one('users',{id:job.actor});
      const debtor=await db.one('users',{id:job.user});
      if(!isAdmin(actor)||!debtor?.claimed){
        const reason=!isAdmin(actor)?'Admin access revoked':'Account unavailable';
        await db.update('reminder_jobs',{id},{$set:{status:'skipped',reason}});
        await audit(db,job.actor,'reminder skipped',{batch:job.batch,job:id,reason});
        return {done:true};
      }
      await lockLedgerUsers(db,[job.user,job.actor]);
      await db.update('wa_links',{userId:job.user,binding:job.binding},{$inc:{reminderChecks:1}});
      const user=debtor;
      const link=await db.one('wa_links',{userId:job.user});
      const {total,groups,pending}=await reminderBalance(db,job.user);
      let skip=reason(user,link,total,pending);
      if(!skip && link.binding!==job.binding)skip='WhatsApp link changed';
      if(!skip && total>job.total)skip='Balance increased. Preview the new amount.';
      if(!skip && timestamp()>=Number(job.expiresAt??new Date(Number(job.createdAt)+HOUR)))skip='Batch expired';
      if(skip){
        await db.update('reminder_jobs',{id},{$set:{status:'skipped',reason:skip,total}});
        await audit(db,job.actor,'reminder skipped',{batch:job.batch,job:id,reason:skip});return {done:true};
      }
      const creditors=await db.many('users',{id:{$in:[...groups.keys()]}},{projection:personFields});
      const names=new Map(creditors.map(p=>[p.id,label(p)]));
      const text=reminderText(user.name,total,[...groups].map(([id,amount])=>({name:names.get(id)||'Bill payer',amount})),job.quote);
      const receipt=randomUUID();
      await db.update('reminder_jobs',{id,status:'queued'},{$set:{status:'dispatching',started:timestamp(),receipt,total}});
      await audit(db,job.actor,'reminder handed to relay',{batch:job.batch,job:id,total});
      return {id,receipt,to:'+'+pilotNumbers.get(link.id),text,validUntil:timestamp()+15000};
    });
  }
  async function ack(body){
    const {id,receipt,status,outboundId}=body;
    if(typeof id!=='string'||typeof receipt!=='string'||!['failed','uncertain','accepted'].includes(status)||
      (status==='accepted'&&(typeof outboundId!=='string'||!outboundId||outboundId.length>300)))fail(400,'Invalid delivery result.');
    return db.transaction(async()=>{
      const j=await db.one('reminder_jobs',{id,receipt});if(!j)fail(404,'Unknown handoff.');
      if(j.status===status)return;
      if(!['dispatching','uncertain'].includes(j.status))fail(409,'Delivery result already recorded.');
      const reason=status==='uncertain'?'Gateway outcome unknown. Inspect the one-to-one WhatsApp chat before any new send.':
        status==='failed'?'Relay could not send within its local allowlist or Gateway configuration.':null;
      await db.update('reminder_jobs',{id},{$set:{status,reason,...status==='accepted'?{outboundId}:{}}});
      await audit(db,j.actor,j.kind==='bill-share'?'bill share '+status:'relay '+status,{batch:j.batch,bill:j.billId,job:id});
    });
  }
  async function batch(id){await expire();const b=await db.one('reminder_batches',{id});if(!b)fail(404,'Batch unavailable.');return view(b);}
  return {recipients,preview,confirm,next,take,ack,batch};
}

// Called inside the same transaction that creates the session. Two clients
// racing to redeem a code cannot both commit the removal.
export async function consumeAdminCode(db,code,event,clock=()=>new Date()){
  const filter={claimed:true,'admin_recovery.digest':hash(code),'admin_recovery.expiresAt':{$gt:clock()}};
  const target=await db.one('users',filter);
  if(!target)return null;
  const {issuer}=target.admin_recovery;
  if(!isAdmin(await db.one('users',{id:issuer})))return null;
  const result=await db.update('users',{...filter,id:target.id},{$unset:{admin_recovery:1}});
  if(!result.matchedCount)return null;
  await audit(db,issuer,'temporary recovery code used',{subject:target.id});
  await event(target.id,null,'A temporary recovery code was used to sign in to your account. Contact your admin if this was unexpected.');
  return target;
}

export function mountAdmin(api,db,reminders,photos,event,clock=()=>new Date(),push){
  const router=express.Router();
  router.use(async(req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    const authorized=isAdmin(req.user);
    const operation=req.path==='/push-test'?(req.method==='POST'?'send test notification to everyone':'preview test notification'):
      req.path.endsWith('/recovery-code')?'manage temporary recovery':
      req.method==='PATCH'&&/^\/users\/[^/]+\/(?:username|profile)$/.test(req.path)?'edit user profile':
      req.path.startsWith('/batches/')?(req.method==='POST'?'confirm batch':'view batch'):
      ({'/ledger':'view ledger','/preview':'preview batch','/reminder-recipients':'list reminder recipients','/history':'view history','/users':'search registered users'}[req.path]||'unknown operation');
    await audit(db,req.user.id,authorized?'admin access':'admin access denied',{operation});
    if(!authorized)return res.status(403).json({error:'Admin access required.'});
    if((await db.rateLimit('admin:'+req.user.id,60000)).count>60)return res.status(429).json({error:'Too many dashboard requests. Try again in a minute.'});
    next();
  });
  router.route('/push-test').get(push.adminTest).post(push.adminTest);
  router.get('/users',async(req,res)=>{
    const query = clean(req.query.q || '');
    const escaped = query.replace(/[.*+?^\${}()|[\]\\]/g,'\\$&');
    const filter = {claimed:true};
    if (query) filter.$or = [{id:query},{name:{$regex:escaped,$options:'i'}},{username:{$regex:escaped.replace(/^@/,''),$options:'i'}}];
    const page = Math.min(10000,Math.max(0,parseInt(req.query.page,10) || 0));
    const users = await db.many('users',filter,{projection:{...personFields,photo_version:1},sort:{name:1,id:1},skip:page*25,limit:26});
    res.json({users:users.slice(0,25).map(({id,name,username,photo_version})=>({id,name,username,...photoFields({photo_version})})),more:users.length>25});
  });
  async function manageCode(req,res){
    const actor=req.user.id,subject=req.params.id;
    const revoke=req.method==='DELETE';
    if(req.body?.accountId!==subject)fail(400,'Confirm the selected account.');
    if(!revoke&&(await db.rateLimit('admin-recovery:'+actor)).count>5)
      fail(429,'Please wait a minute before generating another code.');
    const response=await db.transaction(async()=>{
      const authorized=await db.update('users',{id:actor,claimed:true,email_verified:true,is_admin:true},{$inc:{admin_recovery_revision:1}});
      if(!authorized.matchedCount)fail(403,'Admin access required.');
      const target={id:subject,claimed:true};
      if(revoke){
        if(typeof req.body.issueId!=='string')fail(400,'Missing code reference.');
        const result=await db.update('users',{...target,'admin_recovery.id':req.body.issueId},{$unset:{admin_recovery:1}});
        if(!result.matchedCount)fail(409,'That code was already used, revoked or replaced.');
        await audit(db,actor,'temporary recovery code revoked',{subject});
        return {revoked:true};
      }
      const recoveryCode='PD-'+randomBytes(24).toString('base64url');
      const issueId=randomUUID(),expiresAt=new Date(clock().getTime()+15*60000);
      const result=await db.update('users',target,{$set:{admin_recovery:{id:issueId,issuer:actor,digest:hash(recoveryCode),expiresAt}}});
      if(!result.matchedCount)fail(404,'Registered user not found.');
      await audit(db,actor,'temporary recovery code issued',{subject});
      await event(subject,null,'An admin created a one-time sign-in code for your account. It expires in 15 minutes. If unexpected, create a new recovery code in Profile to cancel it.');
      return {recoveryCode,issueId,expiresAt};
    });
    res.json(response);
  }
  router.post('/users/:id/recovery-code',manageCode);
  router.delete('/users/:id/recovery-code',manageCode);
  router.put('/users/:id/photo',photoBody,(req,res)=>photos.write(req,res,req.params.id,true));
  router.delete('/users/:id/photo',(req,res)=>photos.write(req,res,req.params.id,true));
  router.patch(['/users/:id/username','/users/:id/profile'],async(req,res)=>{
    if(req.body?.id!==undefined)fail(400,'The internal account ID cannot be changed.');
    const fields={};
    if(req.path.endsWith('/username')||req.body?.username!==undefined)fields.username=normalizeUsername(req.body?.username);
    if(req.path.endsWith('/profile')&&req.body?.name!==undefined){
      const name=typeof req.body.name==='string'?req.body.name.trim():'';
      if(!name||name.length>60||/[\p{Cc}\p{Cf}]/u.test(name))fail(400,'Enter a display name of 1–60 characters.');
      fields.name=name;
    }
    if(!Object.keys(fields).length)fail(400,'Enter a display name or username.');
    const actorId=req.user.id, targetId=req.params.id;
    const updated=await db.transaction(async()=>{
      // Serialize with changes to the acting account's admin authorization.
      const actor=await db.update('users',{id:actorId,claimed:true,email_verified:true,is_admin:true},{$inc:{admin_username_revision:1}});
      if(!actor.matchedCount)fail(403,'Admin access required.');
      const target=await db.one('users',{id:targetId,claimed:true},{projection:{name:1,username:1}});
      if(!target)fail(404,'Registered user not found.');
      const changes=Object.fromEntries(Object.entries(fields).filter(([field,value])=>target[field]!==value));
      if(Object.keys(changes).length)await db.update('users',{id:targetId},{$set:changes});
      if(changes.username){
        await audit(db,actorId,'username changed',{subject:targetId,previousUsername:target.username??null,username:changes.username});
        await event(targetId,null,`An admin changed your username to @${changes.username}.`);
      }
      if(changes.name){
        await audit(db,actorId,'display name changed',{subject:targetId,previousName:target.name,name:changes.name});
        await event(targetId,null,`An admin changed your display name to ${changes.name}.`);
      }
      return {...target,...changes};
    });
    res.json({id:targetId,username:updated.username??null,...req.path.endsWith('/profile')?{name:updated.name}:{}});
  });
  router.get('/ledger',async(req,res)=>res.json(await db.transaction(()=>ledger(db,req.query))));
  router.get('/reminder-recipients',async(_req,res)=>res.json(await reminders.recipients()));
  router.post('/preview',async(req,res)=>res.json(await reminders.preview(req.user.id,req.body?.recipients)));
  router.post('/batches/:id/confirm',async(req,res)=>res.json(await reminders.confirm(req.user.id,req.params.id)));
  router.get('/batches/:id',async(req,res)=>res.json(await reminders.batch(req.params.id)));
  router.get('/history',async(req,res)=>res.json({batches:await db.many('reminder_batches',{status:'confirmed'},{sort:{createdAt:-1},limit:30,projection:{id:1,createdAt:1,_id:0}}),
    audit:await db.many('admin_audit',{},{sort:{at:-1},limit:30,projection:{at:1,actor:1,action:1,operation:1,batch:1,reason:1,subject:1,_id:0}})}));
  api.use('/admin',router);
}
