import {reservations,override,store} from './reservations.js';
import {createPush} from './push.js';
import {groupWorker} from './group-suggestions.js';
import {sendState} from './state-sync.js';
import {mountGroups,settlementState} from './group-settlements.js';
import {directory,rememberName} from './participant-identifier.js';
import {mountChanges,changeState} from './bill-changes.js';
import {relayRouter} from './whatsapp/relay.js';
import {isGuestId} from '../shared/guests.js';
import {activeGuests,deleteGuest,guestProfile,lockNewBillGuests,saveGuest} from './guests.js';
import express from 'express';
import {createPilot,pilotConfig} from './whatsapp/pilot.js';
import {webhook} from './whatsapp/webhook.js';
import { timingSafeEqual, createHash, randomBytes, randomUUID, randomInt } from 'node:crypto';
import { calculate, billAudience, newBill, validateBill, UNASSIGNED } from '../shared/calculations.js';
import { openDatabase } from './database.js';
import { normalizeUsername, normalizeEmail } from '../shared/identity.js';
import { createEmailService, emailKinds } from './email.js';
import { createReceiptScanner, validReceiptImage } from './receipt-scan.js';
import { createVoiceProcessor } from './voice-bill.js';
import { createAssistantModel } from './assistant-model.js';
import { createBillAssistant } from './bill-assistant.js';
import { createOpenAIReceiptScanner, createReceiptPipeline } from './openai-receipt.js';
import { createRepaymentService } from './repayments.js';
import {publicationPayload,canonical,PUBLICATION_VERSION} from '../shared/publication.js';
import { createOffsetService } from './mutual-offsets.js';
import { lockLedgerUsers } from './ledger-locks.js';
import { mountOffsetRoutes } from './offset-routes.js';
import { payableAmount } from '../shared/payments.js';
import {consumeAdminCode,mountAdmin,createAdminReminders,isAdmin} from './admin.js';
import {createProfilePhotos,photoBody,photoFields} from './profile-photos.js';
import { mountFriends, pendingFriendRequests } from './friends.js';
import { readScoreboard } from './scoreboard.js';
import {assignmentEvents} from './claim-session.js';
import {createBillClaims} from './whatsapp/bill-claims.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('hex');
const now = () => new Date().toISOString();
const fail = (message, status = 400) => { const error = Error(message); error.status = status; throw error; };
const clean = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const publicUser = row => ({ id: row.id, name: row.name, username: row.username || null, claimed: !!row.claimed, ...photoFields(row), paymentDetails: row.payment_details || '' });
const billResult = row => ({ ...row.data, id: row.id, creatorId: row.creator_id, status: row.status, version: row.version, createdAt: row.created_at, publishedAt: row.published_at || null,
  ...row.group_plan_id?{groupSettlement:true}:{},
  ...row.direct_debt_key?{directDebt:true}:{},
  ...row.status==='draft'&&row.claim_code?{claimCode:row.claim_code,claimedBy:row.claimed_by||[]}:{} });
const debtResult = row => ({ ...row, paymentStatus: row.status === 'confirmed' ? 'paid' : row.status === 'marked_paid' ? 'pending_confirmation' : 'unpaid' });

export async function createApi(dataDirectory, options = {}) {
  const db = await openDatabase(dataDirectory, options);
  const mail = createEmailService(db, options.mail);
  const scanReceipt = createReceiptPipeline(db, createReceiptScanner(db, options.scanner), options.openaiScanner);
  const processVoice = createVoiceProcessor(db, options.voice);
  // One read-only SMTP handshake per server instance. No test messages are sent.
  if (options.background && mail.enabled) options.background(mail.verifySender());
  const getUser = id => db.one('users', { id });
  const selfUser = row => ({ ...publicUser(row), isAdmin:isAdmin(row), email: row.email || '', emailVerified: !!row.email_verified, emailNotifications: row.email_notifications !== false, emailConfigured: mail.enabled, whatsAppPilot:pilot.enabled, whatsAppClaims:claimEnabled });
  async function deliver() {
    const task = mail.flush().catch(() => { console.error('Email delivery deferred; notifications remain in the outbox.'); });
    if (options.background) options.background(task); else await task;
  }
  async function verification(user) {
    if (!mail.enabled || !user.email) return;
    if (user.email_code_sent && Date.now() - new Date(user.email_code_sent).getTime() < 60000) fail('Wait one minute before requesting another verification email.', 429);
    const code = String(randomInt(100000, 1000000)), codeHash = hash(code);
    await db.update('users', { id: user.id }, { $set: { email_code_hash: codeHash, email_code_expires: new Date(Date.now() + 900000), email_code_attempts: 0, email_code_sent: new Date() } });
    await mail.queueVerification(user, code, codeHash);
  }
  const event = (user_id, bill_id, message, metadata = {}) => db.insert('events', { ...metadata, id: randomUUID(), user_id, bill_id, message, is_read: false, created_at: now() });
  const offsets=createOffsetService(db,{clock:options.clock});
  const payments = createRepaymentService(db,mail,(id,bill,message,meta)=>event(id,bill,message,{category:'payments',...meta}),{clock:options.clock,offset:offsets.apply});
  async function issueSession(user_id) {
    const token = secret();
    await db.insert('sessions', { id: hash(token), user_id });
    return token;
  }
  async function link(a, b) {
    if (a === b) return;
    for (const [owner_id, person_id] of [[a,b], [b,a]]) await db.update('contacts', { owner_id, person_id }, { $setOnInsert: { id: owner_id + ':' + person_id, owner_id, person_id } }, { upsert: true });
  }
  async function knownPeople(userId) {
    const contacts = await db.many('contacts', { owner_id: userId });
    const bills = await db.many('bills', { participants: userId, status: 'published' });
    const outings=await db.many('outings',{members:userId});
    return new Set([userId, ...contacts.map(row => row.person_id), ...bills.flatMap(row => row.participants).filter(id=>!isGuestId(id)),...outings.flatMap(o=>o.members)]);
  }
  async function knownBillPeople(owner){
    const known=await knownPeople(owner);
    for(const guest of await db.many('guests',{owner_id:owner,...activeGuests}))known.add(guest.id);
    return known;
  }
  async function checkOuting(outingId,userId,participants) {
    if(outingId==null)return;
    const outing=await db.one('outings',{id:outingId,members:userId});
    if(!outing)fail('This outing is not available to your profile.',403);
    if(participants.some(id=>!isGuestId(id)&&!outing.members.includes(id)))fail('Everyone on this bill must be in the outing. Choose another outing or keep this bill separate.');
  }
  async function claim(token, existingId) {
    const invitation = await db.one('invitations', { id: hash(token) });
    if (!invitation) fail('This invitation was already used or is no longer valid.', 404);
    const placeholder = await getUser(invitation.person_id);
    if (!placeholder || placeholder.claimed) fail('This profile has already been claimed.');
    const targetId = existingId || placeholder.id;
    const related=await db.many('debts',{$or:[{debtor_id:placeholder.id},{creditor_id:placeholder.id}]});
    await lockLedgerUsers(db,[targetId,placeholder.id,...related.flatMap(d=>[d.debtor_id,d.creditor_id])]);
    if (existingId && existingId !== placeholder.id) {
      for(const outing of await db.many('outings',{members:placeholder.id})) {
        await db.update('outings',{id:outing.id},{$set:{members:[...new Set(outing.members.map(id=>id===placeholder.id?existingId:id))]}});
      }
      for (const row of await db.many('bills', { participants: placeholder.id })) {
        const bill = row.data;
        if (billAudience(bill).includes(existingId)) fail('You already participate in a bill under another profile. Ask the bill creator to correct the invitation.');
        bill.participants = bill.participants.map(p => p === placeholder.id ? existingId : p);
        if (bill.paidBy === placeholder.id) bill.paidBy = existingId;
        for (const p of bill.payments || []) if (p.personId === placeholder.id) p.personId = existingId;
        for (const item of bill.items) for (const a of item.allocations) if (a.personId === placeholder.id) a.personId = existingId;
        await db.update('bills', { id: row.id }, { $set: { data: bill, participants: billAudience(bill) }, $inc: { version: 1 } });
      }
      await db.updateMany('debts', { debtor_id: placeholder.id }, { $set: { debtor_id: existingId } });
      await db.updateMany('debts', { creditor_id: placeholder.id }, { $set: { creditor_id: existingId } });
      await db.updateMany('repayments', { debtor_id: placeholder.id }, { $set: { debtor_id: existingId } });
      await db.updateMany('repayments', { creditor_id: placeholder.id }, { $set: { creditor_id: existingId } });
      await db.updateMany('events', { user_id: placeholder.id }, { $set: { user_id: existingId } });
      for (const row of await db.many('contacts', { person_id: placeholder.id })) await link(row.owner_id, existingId);
      await db.remove('contacts', { $or: [{ owner_id: placeholder.id }, { person_id: placeholder.id }] });
      await db.remove('users', { id: placeholder.id });
    }
    await db.remove('invitations', { person_id: placeholder.id });
    await link(invitation.owner_id, targetId);
    if(existingId)await offsets.forUser(targetId,'invitation_claimed');
    return targetId;
  }

  const api = express.Router();
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (origin && new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Cross-origin request rejected.' });
    if (!['GET', 'HEAD'].includes(req.method) && req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({ error: 'Cross-site request rejected.' });
    next();
  });
  const assistant=createBillAssistant({db,recordDebt,validatePublication,publishSavedBill,payments,deliver,processVoice,clock:options.clock,
    model:options.assistant?.model??createAssistantModel(db),scanPhoto:options.assistant?.scanPhoto??createOpenAIReceiptScanner(db,{...options.openaiScanner,purpose:'assistant'})});
  const config=options.whatsapp?.config??pilotConfig();
  const billClaims=createBillClaims(db,options.clock,options.mail?.baseUrl||process.env.APP_BASE_URL||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL&&'https://'+process.env.VERCEL_PROJECT_PRODUCTION_URL));
  const pilot=createPilot({db,assistant,clock:options.clock,...options.whatsapp,config,billClaims:config.transport==='openclaw'?billClaims:null});
  const claimEnabled=pilot.enabled&&config.transport==='openclaw';
  const reminders=createAdminReminders(db,config,pilot.enabled,options.clock);
  api.use('/whatsapp/relay',relayRouter(pilot,config,{...reminders,async next(){
    // The authenticated relay polls every five minutes. The daily job also runs independently.
    try{await payments.runReviews(5);}catch(e){console.error('Payment review poll failed',e.name);}
    return reminders.next();
  }}));
  const suggestGroups = groupWorker(db,event,options);
  const push=createPush(db,options);
  if(push.enabled) {
    const onCommit=db.afterCommit, drain=db.drainBackground;
    db.prepareEvent=push.prepare;
    db.afterCommit=(written,users)=>{
      onCommit(written,users);
      if(written.has('events')) push.schedule();
    };
    db.drainBackground=async()=>{await drain(); await push.drain();};
  }
  api.get('/cron/payment-reviews',async(req,res)=>{
    const key=options.cronSecret??process.env.CRON_SECRET;
    if(!key||req.method!=='GET')return res.status(401).json({error:'Unauthorized'});
    const provided=Buffer.from(req.get('authorization')||''),expected=Buffer.from('Bearer '+key);
    if(provided.length!==expected.length||!timingSafeEqual(provided,expected))return res.status(401).json({error:'Unauthorized'});
    const result=await payments.runReviews();
    await suggestGroups();
    push.schedule();
    res.status(result.failed?500:200).json(result);
  });
  api.all('/whatsapp/webhook',express.raw({type:'application/json',limit:'1mb',inflate:false}),async(req,res)=>{
    const response=await webhook({method:req.method,query:new URLSearchParams(req.query),bytes:req.body,signature:req.get('x-hub-signature-256')},config,pilot.accept,pilot.delivery);
    res.status(response.status).type('text/plain').send(await response.text());
  });
  api.use(express.json({ limit: '1mb' }));
  api.all('/cron/reminders',(_req,res)=>res.sendStatus(410));
  api.use(async (req, res, next) => {
    const token = req.get('authorization')?.replace(/^Bearer /, '');
    if (token) {
      const session = await db.one('sessions', { id: hash(token) });
      if (session) req.user = await getUser(session.user_id);
    }
    next();
  });
  const requireUser = (req, res, next) => req.user ? next() : res.status(401).json({ error: 'Open your saved profile or use your recovery code.' });
  async function limited(req, res, next) {
    const row = await db.rateLimit(hash(req.ip || 'unknown'));
    if (row.count > 30) return res.status(429).json({ error: 'Please wait a minute before trying again.' });
    next();
  }
  api.get('/health', async (req, res) => { await db.health(); res.json({ ok: true, database: db.kind }); });
  api.get('/invite/:token', limited, async (req, res) => {
    const invite = await db.one('invitations', { id: hash(req.params.token) });
    if (!invite) fail('This invitation is no longer available.', 404);
    const person = await getUser(invite.person_id), owner = await getUser(invite.owner_id);
    res.json({ name: person.name, invitedBy: owner.name });
  });
  api.post('/username-availability', async (req,res)=>{
    res.set('Cache-Control','no-store');
    const limit=await db.rateLimit('username-check:'+hash(req.ip||'unknown'));
    if(limit.count>30)fail('Please wait before checking another username.',429);
    const username=normalizeUsername(req.body?.username);
    res.json({available:!(await db.one('users',{username}))});
  });
  api.post('/register', limited, async (req, res) => {
    if (req.user) fail('This device already has a profile.');
    const name = clean(req.body?.name, 60), username = normalizeUsername(req.body?.username); if (!name) fail('Enter your name.');
    const result = await db.transaction(async () => {
      const userId = req.body.inviteToken ? await claim(clean(req.body.inviteToken, 100)) : randomUUID();
      const recoveryCode = secret();
      const fields = { name, username, claimed: true, recovery_hash: hash(recoveryCode), ...(req.body.email ? { email: normalizeEmail(req.body.email), email_verified: false, email_notifications: true } : {}) };
      if (req.body.inviteToken) await db.update('users', { id: userId }, { $set: fields });
      else await db.insert('users', { id: userId, ...fields, payment_details: '', created_at: now() });
      if(req.body.inviteToken)await offsets.forUser(userId,'invitation_claimed');
      const user = await getUser(userId);
      await verification(user);
      return { token: await issueSession(userId), recoveryCode, user: selfUser(user) };
    });
    await deliver();
    res.status(201).json(result);
  });
  api.post('/recover', limited, async (req, res) => {
    const code=clean(req.body?.code,100);
    res.set('Cache-Control','private, no-store');
    const recover=async()=>{
      const user=code.startsWith('PD-')?await consumeAdminCode(db,code,event,options.clock)
        :await db.one('users',{recovery_hash:hash(code),claimed:true});
      if(!user)fail('Recovery code not recognized or expired.',401);
      return {token:await issueSession(user.id),user:selfUser(user)};
    };
    res.json(code.startsWith('PD-')?await db.transaction(recover):await recover());
  });
  api.post('/claim-items',async(req,res)=>{
    if(!claimEnabled)fail('WhatsApp claims are unavailable.',503);
    // A table on shared Wi-Fi must not exhaust one IP quota by polling.
    res.json(await billClaims.picker(req.body,config.recipients,null,async user=>{
      const limit=await db.rateLimit(hash('claim-items:'+(user?'user:'+user:'ip:'+req.ip)));
      if(limit.count>180)fail('Please wait a minute before trying again.',429);
    }));
  });
  api.use(requireUser);
  api.post('/bills/:id/items',async(req,res)=>{
    res.json(await billClaims.picker(req.body||{},[],{userId:req.user.id,billId:req.params.id}));
  });
  api.post('/bills/:id/assignments/release',async(req,res)=>{
    const id=req.params.id;
    await db.transaction(async()=>{
      const row=await db.one('bills',{id,creator_id:req.user.id,status:'draft',claim_code:{$exists:true}},{projection:{id:1}});
      if(!row)fail('Collection unavailable.',404);
      const {holds,now}=await reservations(db,id,options.clock);
      const next=holds.filter(h=>h.id!==req.body?.holdId);
      if(next.length===holds.length)fail('Reservation changed. Check the current selection.',409);
      await store(db,id,next,now);
    });
    res.json({ok:true});
  });
  api.get('/bills/:id/assignments',async(req,res)=>{
    const filter={id:req.params.id,creator_id:req.user.id,status:'draft',claim_code:{$exists:true}};
    res.set('Cache-Control','private, no-store');
    const {stamp,holds}=await reservations(db,req.params.id,options.clock);
    if(req.query.version&&await db.one('bills',{...filter,version:Number(req.query.version)},{projection:{id:1}}))
      return res.json(stamp===(req.query.stamp||'')?{unchanged:true}:{stamp,holds});
    const row=await db.one('bills',filter);
    if(!row)fail('Collection closed. Return to Bills.',404);
    const history=await db.many('events',{bill_id:row.id,user_id:req.user.id,assignmentChanges:{$exists:true}},
      {projection:{_id:0,assignmentChanges:1,created_at:1},sort:{created_at:-1},limit:20});
    res.json({bill:billResult(row),history,stamp,holds});
  });
  push.mount(api,limited);
  function visibleBillFilter(userId,outings) {
    return {$or:[{creator_id:userId},{participants:userId,status:{$in:['published','cancelled']}},
      {'data.outingId':{$in:outings.map(o=>o.id)},status:'published'}]};
  }
  const photos = createProfilePhotos(db,{
    event,
    audit:(actor,action,subject)=>db.insert('admin_audit',{id:randomUUID(),at:new Date(),actor,action,subject}),
    async canSee(viewer,target) {
      if (viewer===target || await db.one('contacts',{owner_id:viewer,person_id:target})) return true;
      const outings = await db.many('outings',{members:viewer},{projection:{id:1,members:1}});
      if (outings.some(o=>o.members.includes(target))) return true;
      return !!await db.one('bills',{$and:[visibleBillFilter(viewer,outings),{$or:[{participants:target},{creator_id:target}]}]},{projection:{id:1}});
    }
  });
  api.put('/profile/photo',photoBody,(req,res)=>photos.write(req,res,req.user.id));
  api.delete('/profile/photo',(req,res)=>photos.write(req,res,req.user.id));
  api.get('/whatsapp/link',async(req,res)=>res.json(await pilot.profile(req.user.id)));
  api.post('/whatsapp/link',async(req,res)=>res.json(await pilot.linkAction(req.user.id,req.body?.action,req.body?.attempt)));
  api.get('/people/:id/photo/:version',photos.read);
  mountAdmin(api,db,reminders,photos,event,options.clock,push);
  api.post('/guests', async(req,res)=>res.json(await saveGuest(db,req.user.id,req.body)));
  api.delete('/guests/:id',async(req,res)=>{
    await deleteGuest(db,req.user.id,req.params.id);
    res.json({ok:true});
  });
  api.use('/assistant',(req,res,next)=>String(req.body?.conversationId||req.path.slice(1)).startsWith('wa-')?res.sendStatus(403):next());
  api.get('/assistant/:conversationId',async(req,res)=>res.json(await assistant.state({account:req.user,conversationId:req.params.conversationId})));
  for(const action of ['turn','confirm']){
    api.post('/assistant/'+action,express.json({type:'application/vnd.paisay.assistant+json',limit:'3mb'}),async(req,res)=>{
      const {conversationId,messageId,input}=req.body??{};
      if(typeof conversationId==='string'&&conversationId.startsWith('wa-'))fail('Use the WhatsApp conversation.',403);
      res.json(await assistant[action]({account:req.user,conversationId,messageId,input}));
    });
  }
  mountFriends(api, db, link);
  mountOffsetRoutes(api, db);
  mountGroups(api,{db,limited,recordDebt,event,clock:options.clock});
  api.post('/participant-aliases',async(req,res)=>{
    const owner=req.user.id;
    if(!Array.isArray(req.body.choices)||req.body.choices.length>50)fail('Invalid name choices.');
    const roster=await directory(db,owner);
    for(const choice of req.body.choices)await rememberName(db,owner,choice?.heard,choice?.target,roster);
    res.json({ok:true});
  });
  api.delete('/participant-aliases',async(req,res)=>{
    await db.remove('participant_aliases',{owner:req.user.id});
    res.json({ok:true});
  });
  api.post('/voice-bill', express.json({ type:'application/vnd.paisay.voice+json', limit:'2.1mb' }), async (req,res)=>{
    if (!req.is('application/vnd.paisay.voice+json')) fail('Use the voice recorder to submit a clip.',415);
    const ids=req.body?.peopleIds;
    if(!Array.isArray(ids)||ids.length>100||ids.some(id=>typeof id!=='string'||id.length>100)) fail('Choose up to 100 people for voice processing.');
    const people=await directory(db,req.user.id,ids);
    const controller=new AbortController();
    const disconnect=()=>controller.abort();
    res.once('close',disconnect);
    try { if(!res.destroyed)res.json({proposal:await processVoice(req.body,req.user.id,people,controller.signal)}); }
    finally { res.off('close',disconnect); }
  });
  api.post('/scan-receipt', (req, res, next) => {
    if (!['gemini', 'openai-gemini'].includes(req.get('x-receipt-consent'))) return res.status(400).json({ error: 'Choose AI scanning and confirm the privacy notice first.' });
    next();
  }, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '2mb' }), async (req, res) => {
    const mime = req.get('content-type')?.split(';')[0];
    if (!validReceiptImage(req.body, mime)) return res.status(400).json({ error: 'Choose a valid JPG, PNG or WebP image under 2 MB after preparation.' });
    const result = await scanReceipt(req.body, mime, req.user.id, req.get('x-receipt-consent'), req.get('x-receipt-section')==='totals');
    res.json(result);
  });
  api.post('/invite/:token/claim', async (req, res) => {
    await db.transaction(() => claim(req.params.token, req.user.id)); await deliver(); res.json({ ok: true });
  });
  async function optionalRead(task){
    let timer;
    try{
      return await Promise.race([task,new Promise(resolve=>{
        timer=setTimeout(()=>resolve(null),2000);
      })]);
    }catch{return null;}
    finally{clearTimeout(timer);}
  }
  async function activity(userId) {
    // Optional reads run outside the ledger transaction so one outage cannot abort it.
    const [events,emailQueue,link,sessions]=await Promise.all([
      db.many('events',{user_id:userId,assignmentChanges:{$exists:false}},{projection:{_id:0,push:0},sort:{created_at:-1},limit:200}),
      db.many('email_outbox', { user_id: userId, kind: { $in:emailKinds }, status: { $in: ['pending', 'sending', 'failed'] } }, { projection: { _id: 0, status: 1, last_error: 1 }, sort: { created_at: -1 } }),
      db.one('wa_links',{userId},{projection:{binding:1}}).then(row=>!!row?.binding),
      db.many('bills',{participants:userId,status:'draft',creator_id:{$ne:userId},claim_code:{$exists:true},'data.participants':userId},
        {projection:{id:1,'data.title':1,claimed_by:1},sort:{created_at:-1}})
    ].map(optionalRead));
    return {
      events,
      emailDelivery:emailQueue?{ queued: emailQueue.filter(m => m.status !== 'failed').length, failed: emailQueue.filter(m => m.status === 'failed').length, issue: emailQueue.find(m => m.last_error)?.last_error?.category || null }:null,
      whatsAppLinked:link,
      claimSessions:sessions?.map(row=>({id:row.id,title:row.data.title,confirmed:!!row.claimed_by?.includes(userId)}))??[]
    };
  }
  api.get('/state/activity',async(req,res)=>{
    res.set('Cache-Control','private, no-store').json(await activity(req.user.id));
  });
  api.get('/state', async (req, res) => {
    const userId=req.user.id;
    const cursor=req.get('X-Paisay-Sync');
    const first=cursor==='start';
    const scores=!cursor || req.get('X-Paisay-Scores')==='1';
    const start=performance.now();
    const extras=first?null:activity(userId);
    // Keep pending transactional mail moving without holding up the ledger.
    if(!cursor || (first && options.background))void deliver();
    const {state,people,rows,debts}=await db.transaction(async()=>{
      const outings=await db.many('outings',{members:userId},{sort:{createdAt:-1}});
      const rows = await db.many('bills', visibleBillFilter(userId,outings), { sort: { created_at: -1 } });
      const contacts = await db.many('contacts', { owner_id: userId });
      const friendRequests = await pendingFriendRequests(db, userId);
      const visible = new Set([userId, ...contacts.map(row => row.person_id)]);
      for (const row of rows) { visible.add(row.creator_id); for (const p of row.participants) visible.add(p); }
      for(const outing of outings)for(const id of outing.members)visible.add(id);
      const people = await db.many('users', { id: { $in: [...visible] } });
      const guests=await db.many('guests',{owner_id:userId,...activeGuests});
      const activeGuestIds=new Set(guests.map(guest=>guest.id));
      const sharedIds=[...visible].filter(id=>isGuestId(id)&&!activeGuestIds.has(id));
      const billGuests=sharedIds.length?await db.many('guests',{id:{$in:sharedIds}}):[];
      const debts = !rows.length ? [] : await db.many('debts', { bill_id: { $in: rows.map(row => row.id) } });
      const repayments = await db.many('repayments', { $or: [{ debtor_id: userId }, { creditor_id: userId }] }, { sort: { created_at: -1 } });
      const state={
        ...await settlementState(db,userId,options.clock??(()=>new Date())),
        ...await changeState(db,userId,rows,contacts),
        user:selfUser(people.find(p=>p.id===userId)),
        people:people.map(publicUser), guests:guests.map(guestProfile),
        billGuests:billGuests.map(guestProfile),friendRequests,outings,
        bills:rows.map(billResult), debts:debts.map(debtResult),repayments
      };
      return {state,people,rows,debts};
    });
    const dbMs=Math.round(performance.now()-start);
    const [extra,scoreboard]=await Promise.all([
      extras,scores?optionalRead(readScoreboard(db,people,rows,debts,(options.clock?.()??new Date()).getTime())):null
    ]);
    state.scoreboard=scoreboard??[];
    state.claimSessions=extra?.claimSessions??[];
    state.events=extra?.events??(cursor?null:[]);
    state.emailDelivery=extra?.emailDelivery??null;
    state.user.whatsAppLinked=extra?.whatsAppLinked??null;
    res.set('Cache-Control','private, no-store').set('Server-Timing','ledger;dur='+dbMs);
    sendState(res,state,cursor,req.get('X-Paisay-Stream')==='1');
  });
  api.patch('/profile', async (req, res) => {
    const user = await db.transaction(async () => {
      const current = await getUser(req.user.id);
      // Older clients may echo unchanged names. Only the audited admin route writes them.
      if ((req.body.name !== undefined && req.body.name !== current.name) ||
          (req.body.username !== undefined && req.body.username !== (current.username ?? null))) {
        fail('Only an admin can change your display name or username.', 403);
      }
      const email = req.body.email === undefined ? current.email || '' : req.body.email ? normalizeEmail(req.body.email) : '';
      const changed = email !== (current.email || '');
      const fields = { email, payment_details: clean(req.body.paymentDetails, 1000), email_notifications: typeof req.body.emailNotifications === 'boolean' ? req.body.emailNotifications : current.email_notifications !== false };
      await db.update('users', { id: current.id }, { $set: { ...fields, ...(changed ? { email_verified: false } : {}) }, ...(changed ? { $unset: { email_code_hash: '', email_code_expires: '' } } : {}) });
      const updated = await getUser(current.id);
      if (changed) await verification(updated);
      return selfUser(updated);
    });
    await deliver(); res.json(user);
  });
  api.post('/email/resend', limited, async (req, res) => {
    if (!mail.enabled) fail('The app owner must configure the Gmail sender before emails can be sent.', 503);
    await db.transaction(async () => {
      const user = await getUser(req.user.id);
      if (!user.email) fail('Save an email address in Your profile first.');
      if (user.email_verified) fail('Your email is already verified.');
      await verification(user);
    });
    await deliver(); res.json({ ok: true });
  });
  api.post('/email/verify', limited, async (req, res) => {
    const result = await db.transaction(async () => {
      const user = await getUser(req.user.id);
      if (user.email_verified) return { user: selfUser(user) };
      if (!user.email_code_hash || new Date(user.email_code_expires) <= new Date() || user.email_code_attempts >= 5) return { error: 'The code expired or was tried too many times. Request a new code.' };
      if (hash(clean(req.body?.code, 20)) !== user.email_code_hash) {
        await db.update('users', { id: user.id }, { $inc: { email_code_attempts: 1 } });
        return { error: 'Incorrect verification code.' };
      }
      await db.update('users', { id: user.id }, { $set: { email_verified: true }, $unset: { email_code_hash: '', email_code_expires: '' } });
      // Catch up on shares assigned before this person joined or verified.
      const owed=await db.many('debts',{debtor_id:user.id,status:{$in:['assigned','accepted','disputed']}});
      const directBills=new Set((await db.many('bills',{id:{$in:owed.map(d=>d.bill_id)},direct_debt_key:{$exists:true}},{projection:{id:1}})).map(b=>b.id));
      await mail.queueBillShares(owed.filter(d=>!directBills.has(d.bill_id)));
      return { user: selfUser(await getUser(user.id)) };
    });
    if (result.error) fail(result.error);
    await deliver(); res.json(result);
  });
  api.post('/email/retry', limited, async (req, res) => {
    await db.updateMany('email_outbox', { user_id: req.user.id, kind: { $in:emailKinds }, status: 'failed' }, { $set: { status: 'pending', attempts: 0, retry_at: new Date() } });
    await deliver(); res.json({ ok: true });
  });
  api.post('/recovery-code', async (req, res) => {
    const recoveryCode = secret(); await db.update('users', { id: req.user.id }, { $set: { recovery_hash: hash(recoveryCode) }, $unset:{admin_recovery:1} }); res.json({ recoveryCode });
  });
  api.post('/friends', async (req, res) => {
    const name = clean(req.body.name, 60); if (!name) fail('Enter your friend’s name.');
    const result = await db.transaction(async () => {
      const personId = randomUUID(), token = secret();
      await db.insert('users', { id: personId, name, claimed: false, payment_details: '', created_at: now() });
      await link(req.user.id, personId);
      await db.insert('invitations', { id: hash(token), person_id: personId, owner_id: req.user.id });
      return { person: publicUser(await getUser(personId)), inviteToken: token };
    });
    res.status(201).json(result);
  });
  api.post('/friends/:id/invite', async (req, res) => {
    const result = await db.transaction(async () => {
      const person = await getUser(req.params.id);
      if (!person || person.claimed || !(await knownPeople(req.user.id)).has(person.id)) fail('Cannot create an invitation for this profile.', 403);
      const token = secret();
      await db.remove('invitations', { person_id: person.id });
      await db.insert('invitations', { id: hash(token), person_id: person.id, owner_id: req.user.id });
      return { inviteToken: token };
    }); res.json(result);
  });
  // Images stay in the browser. Reject upload attempts from older clients.
  api.post('/receipts', (req, res) => res.status(410).json({ error: 'Receipt photos are no longer uploaded. Refresh the app to scan on your device.' }));
  api.post('/outings',async(req,res)=>{
    const title=clean(req.body.title,120),members=req.body.members;
    if(!title)fail('Give your outing a name.');
    if(!Array.isArray(members)||!members.length||members.length>50||members.some(id=>typeof id!=='string'||!id||id.length>100)||new Set(members).size!==members.length||!members.includes(req.user.id))fail('Choose up to 50 friends, including yourself.');
    const outing=await db.transaction(async()=>{
      const known=await knownPeople(req.user.id);
      if(members.some(id=>!known.has(id)))fail('Choose people from your friends list.',403);
      const found=await db.updateMany('users',{id:{$in:members}},{$inc:{bill_revision:1}});
      if(found.matchedCount!==members.length)fail('A friend’s profile changed. Refresh and try again.',409);
      const row={id:randomUUID(),creatorId:req.user.id,title,members,createdAt:now(),version:1};await db.insert('outings',row);return row;
    });res.status(201).json(outing);
  });
  api.patch('/outings/:id',async(req,res)=>{
    const title=clean(req.body.title,120);if(!title)fail('Give your outing a name.');
    if(!Number.isSafeInteger(req.body.version))fail('Refresh the outing and try again.',409);
    const changed=await db.update('outings',{id:req.params.id,creatorId:req.user.id,version:req.body.version},{$set:{title},$inc:{version:1}});
    if(!changed.matchedCount)fail('This outing changed or you cannot rename it. Refresh and try again.',409);
    res.json(await db.one('outings',{id:req.params.id}));
  });
  api.patch('/bills/:id/outing',async(req,res)=>{
    const outingId=req.body.outingId??null;
    if(outingId!==null&&(typeof outingId!=='string'||!outingId||outingId.length>100))fail('Choose a valid outing.');
    const bill=await db.transaction(async()=>{
      const row=await db.one('bills',{id:req.params.id});
      if(!row||row.creator_id!==req.user.id)fail('Only the bill creator can move this bill.',403);
      if(row.status==='cancelled'||row.version!==req.body.version)fail('This bill changed. Reopen it before moving it.',409);
      await checkOuting(outingId,req.user.id,row.participants);
      await db.update('bills',{id:row.id},{$set:{'data.outingId':outingId},$inc:{version:1}});
      return billResult(await db.one('bills',{id:row.id}));
    });res.json(bill);
  });
  async function saveBill(req, existingId) {
    // Rebuild rides on the server so a modified client cannot create unequal fares.
    const bill = validateBill(req.body?.bill);
    const draftKey = !existingId && req.body?.draftKey;
    if(draftKey && !validRequestId(draftKey))fail('Invalid device draft identifier.');
    return db.transaction(async () => {
      if(draftKey){
        // Serialize retries from two tabs before the first insert is visible.
        await db.update('users',{id:req.user.id},{$inc:{bill_revision:1}});
        if(await db.one('discarded_drafts',{id:draftKey}))fail('This draft was discarded. Start a new bill to save again.',409);
        const saved=await db.one('bills',{id:draftKey});
        if(saved){
          if(saved.creator_id===req.user.id && saved.status==='draft' && saved.version===1 && saved.draft_fingerprint===hash(canonical(bill)))return billResult(saved);
          fail('A saved bill already uses this draft identifier. Reopen the latest bill before saving.',409);
        }
      }
      const existing = existingId ? await db.one('bills', { id: existingId }) : null;
      if (existingId && !existing) fail('Bill not found.', 404);
      if (existing && existing.creator_id !== req.user.id) fail('Only the creator can edit this bill.', 403);
      if (existing && existing.status !== 'draft') fail('Published bills are locked. Create a corrected bill instead.', 409);
      if (existing && req.body.version !== existing.version) fail('This bill changed on another device. Reopen it to load the latest version.', 409);
      const known = await knownBillPeople(req.user.id), priorParticipants = existing?.participants || [];
      const audience = billAudience(bill);
      await checkOuting(bill.outingId,req.user.id,audience);
      for (const p of audience) if (!known.has(p) && !priorParticipants.includes(p)) fail('Choose people from your friends list.');
      await lockNewBillGuests(db,req.user.id,audience,priorParticipants);
      const people = await db.updateMany('users', { id: { $in: audience } }, { $inc: { bill_revision: 1 } });
      if (people.matchedCount !== audience.filter(id=>!isGuestId(id)).length) fail('A participant changed their profile. Refresh your friends list.', 409);
      const billId = existing?.id || draftKey || randomUUID();
      if (existing) await db.update('bills', { id: billId }, { $set: { data: bill, participants: billAudience(bill) }, $inc: { version: 1 } });
      else await db.insert('bills', { id: billId, ...(draftKey?{draft_fingerprint:hash(canonical(bill))}:{}), creator_id: req.user.id, status: 'draft', data: bill, participants: billAudience(bill), version: 1, created_at: now() });
      if(existing?.claim_code){
        await override(db,existing,bill,options.clock);
        await assignmentEvents(db,existing,bill,req.user.id,options.clock,{publishing:req.publishing});
      }else if(req.body.collect===true)
        await billClaims.activate(req.user.id,billId,(existing?.version||0)+1);
      return billResult(await db.one('bills', { id: billId }));
    });
  }
  api.post('/bills', async (req, res) => res.status(201).json(await saveBill(req)));
  api.put('/bills/:id', async (req, res) => res.json(await saveBill(req, req.params.id)));
  api.post('/bills/:id/claim-code',async(req,res)=>{
    await billClaims.activate(req.user.id,req.params.id,req.body?.version);
    res.json(billResult(await db.one('bills',{id:req.params.id,creator_id:req.user.id})));
  });
  api.post('/bills/:id/discard',async(req,res)=>{
    const id=req.params.id,creator_id=req.user.id,version=req.body?.version;
    if(!Number.isSafeInteger(version)||version<1)fail('Refresh this draft and try again.');
    await db.transaction(async()=>{
      if(await db.one('discarded_drafts',{id,creator_id}))return;
      const row=await db.one('bills',{id,creator_id});
      if(!row)fail('Draft unavailable.',404);
      if(row.status!=='draft')fail('This bill has been published. Only drafts can be discarded.',409);
      if(row.version!==version)fail('This draft changed. Refresh and review it before discarding.',409);
      if(row.claim_code)await override(db,row,null,options.clock);
      const removed=await db.remove('bills',{id,creator_id,status:'draft',version});
      if(!removed.deletedCount)fail('This draft changed. Refresh and try again.',409);
      // Retain only the identifier and owner so an old save cannot recreate the bill.
      await db.insert('discarded_drafts',{id,creator_id});
    });
    res.json({ok:true});
  });
  async function validatePublication(row,userId) {
    const bill = validateBill(row.data), result = calculate(bill);
    const guestIds=billAudience(bill).filter(isGuestId);
    if(guestIds.length && (await db.many('guests',{owner_id:userId,id:{$in:guestIds}})).length!==guestIds.length)
      fail('Choose guests from your own guest list.',403);
    await checkOuting(bill.outingId,userId,billAudience(bill));
    if (result.taxMissing) fail('Enter tax before sending. Enter 0 if there was no tax.');
    if (!result.complete) fail('Assign every item, make payer contributions match the total, and resolve calculation differences before sending.');
    for (const receiver of new Set(result.transfers.map(t => t.creditorId).filter(id=>!isGuestId(id)))) {
      const payer = await getUser(receiver);
      if (!payer?.claimed) fail('Everyone receiving repayments needs to join the app first. Payment details are optional.');
    }
    return {bill,result};
  }
  async function publishSavedBill(userId,billId,version) {
    return db.transaction(async () => {
      const row = await db.one('bills', { id: billId });
      if (!row || row.creator_id !== userId) fail('Bill not found.', 404);
      if (row.status !== 'draft') fail('This bill has already been sent.', 409);
      if (version !== row.version) fail('This bill changed. Reopen it before sending.', 409);
      const {bill,result}=await validatePublication(row,userId);
      await lockLedgerUsers(db,billAudience(bill));
      const publishedAt = (options.clock?.() ?? new Date()).toISOString();
      const published=await db.update('bills', { id: row.id, status:'draft', version:row.version }, { $set: { status: 'published', published_at: publishedAt }, $inc: { version: 1 } });
      if(published.matchedCount!==1)fail('Bill changed. Refresh and try again.',409);
      if(row.claim_code)await override(db,row,null,options.clock);
      const newDebts = result.transfers.map(transfer => ({ id: randomUUID(), bill_id: row.id, debtor_id: transfer.debtorId, ...(isGuestId(transfer.debtorId)?{guest_owner_id:userId}:{}), creditor_id: transfer.creditorId, amount: transfer.amount, status: 'assigned', reference: '', note: '', assigned_at: publishedAt, updated_at: publishedAt }));
      if (newDebts.length) await db.insertMany('debts', newDebts);
      const pairs=new Map(result.transfers.filter(t=>!isGuestId(t.debtorId)&&!isGuestId(t.creditorId)).map(t=>[JSON.stringify([t.debtorId,t.creditorId].sort()),[t.debtorId,t.creditorId]]));
      if (pairs.size) {
        // All participants are locked in this transaction. Only a reverse debt can produce an offset.
        const reverse = await db.many('debts', {$or: [...pairs.values()].map(([debtor,creditor]) =>
          ({debtor_id:creditor, creditor_id:debtor, status:{$in:['assigned','accepted']}}))},
          {projection:{debtor_id:1,creditor_id:1}});
        const candidates = new Set(reverse.map(d=>JSON.stringify([d.debtor_id,d.creditor_id].sort())));
        for (const key of [...candidates].sort()) await offsets.apply(...pairs.get(key),'bill_published');
      }
      const notices = billAudience(bill).filter(id=>!isGuestId(id)).map(user_id => ({
        id:randomUUID(), user_id, bill_id:row.id, ...(user_id!==userId?{category:'bills'}:{}), message:row.direct_debt_key?`Debt recorded: ${bill.title}. Review the balance in Payments.`:`${bill.title}: review your share and repayments.`, is_read:false, created_at:publishedAt
      }));
      if (notices.length) await db.insertMany('events', notices);
      if(!row.direct_debt_key)await mail.queueBillShares(await db.many('debts', { bill_id: row.id }));
      if(claimEnabled)await billClaims.queueFinal(row,config.recipients);
      return billResult(await db.one('bills', { id: row.id }));
    });
  }
  api.post('/bills/:id/publish',async(req,res)=>{const result=await publishSavedBill(req.user.id,req.params.id,req.body.version);await deliver();res.json(result);});
  const operationId=(userId,requestId)=>JSON.stringify([userId,requestId]);
  const validRequestId=id=>typeof id==='string'&&/^[a-zA-Z0-9-]{16,100}$/.test(id);
  api.post('/direct-debts',limited,async(req,res)=>{
    const result=await recordDebt(req.user.id,req.body??{});
    await deliver();
    res.json(result);
  });
  async function recordDebt(owner,{personId,direction,amountCents,note='',requestId}){
    if(!validRequestId(requestId))fail('Refresh the form and try again.');
    if(typeof personId!=='string'||!personId||personId.length>100||personId===owner)
      fail('Choose a friend who has joined Paisay Dou.');
    if(!['they_owe','i_owe'].includes(direction))fail('Choose who owes the money.');
    if(!Number.isSafeInteger(amountCents)||amountCents<1||amountCents>10000000000)fail('Enter a valid amount greater than zero.');
    if(typeof note!=='string'||note.length>120)fail('Keep the note to 120 characters or fewer.');
    const description=note.trim(),id='debt-'+hash(operationId(owner,requestId)).slice(0,40);
    const key=hash(canonical({personId,direction,amountCents,description}));
    const result=await db.transaction(async()=>{
      const previous=await db.one('bills',{id});
      if(previous){
        if(previous.creator_id!==owner||previous.direct_debt_key!==key||previous.status!=='published')
          fail('This request was already used. Check your existing balances before recording another debt.',409);
        return billResult(previous);
      }
      if(isGuestId(personId))await lockNewBillGuests(db,owner,[personId]);
      else if(!(await knownPeople(owner)).has(personId)||!(await getUser(personId))?.claimed)
        fail('Choose a friend who has joined Paisay Dou.',403);
      // Serialize concurrent retries before writing the bill and its ledger entries.
      await lockLedgerUsers(db,[owner,personId]);
      const [debtor,creditor]=direction==='they_owe'?[personId,owner]:[owner,personId];
      const createdAt=(options.clock?.()??new Date()).toISOString(),base=newBill(creditor);
      const bill=validateBill({...base,title:description||'Recorded debt',date:createdAt.slice(0,10),participants:[owner,personId],
        tax:{...base.tax,confirmed:true},
        items:[{id:'debt',name:'Recorded debt',quantity:1,unitPriceCents:amountCents,allocations:[{personId:debtor,quantity:1}]}]});
      await db.insert('bills',{id,creator_id:owner,status:'draft',data:bill,participants:billAudience(bill),version:1,
        created_at:createdAt,direct_debt_key:key});
      return publishSavedBill(owner,id,1);
    });
    return result;
  }
  const publicationResult=async row=>row.rejection?{requestId:row.request_id,status:'rejected',code:row.rejection,statusCode:row.status_code}:({requestId:row.request_id,bill:billResult(await db.one('bills',{id:row.bill_id})),debts:await db.many('debts',{bill_id:row.bill_id})});
  api.get('/offline-publications/:requestId',async(req,res)=>{
    if(!validRequestId(req.params.requestId))return res.status(404).json({code:'not_found'});
    const result=await db.transaction(async()=>{const row=await db.one('offline_publications',{id:operationId(req.user.id,req.params.requestId)});return row?publicationResult(row):null;});
    if(!result)return res.status(404).json({code:'not_found'});res.json(result);
  });
  api.post('/offline-publications',async(req,res)=>{
    if(!validRequestId(req.body?.requestId))return res.status(400).json({code:'invalid_request'});
    // Even malformed/old payloads receive a durable terminal decision, so a
    // later corrected copy cannot race a delayed first request with this key.
    const rejectBeforeStart=async(code,statusCode)=>{
      const result=await db.transaction(async()=>{
        await lockLedgerUsers(db,[req.user.id]);
        const key=operationId(req.user.id,req.body.requestId),prior=await db.one('offline_publications',{id:key});
        if(prior)return {code:'payload_conflict',statusCode:409};
        const row={id:key,creator_id:req.user.id,request_id:req.body.requestId,fingerprint:hash(canonical({bill:req.body.bill,base:req.body.base,schemaVersion:req.body.schemaVersion})),rejection:code,status_code:statusCode,created_at:now()};
        await db.insert('offline_publications',row);return publicationResult(row);
      });return res.status(result.statusCode).json(result);
    };
    if(req.body.schemaVersion!==PUBLICATION_VERSION)return rejectBeforeStart('schema_version',422);
    let payload;try{payload=publicationPayload(req.body.bill,req.body.base??null);}catch{return rejectBeforeStart('bill_validation',422);}
    const digest=hash(canonical(payload));
    if(req.body.fingerprint&&req.body.fingerprint!==digest)return rejectBeforeStart('payload_conflict',409);
    try{
      const result=await db.transaction(async()=>{
        const completed=await db.one('offline_publications',{id:operationId(req.user.id,req.body.requestId)});
        if(completed){if(completed.fingerprint!==digest)throw Object.assign(Error('Conflict'),{status:409,category:'payload_conflict'});return publicationResult(completed);}
        // Lock the creator even for disjoint participant lists: one request key
        // can only ever commit one publication, including concurrent first use.
        await lockLedgerUsers(db,[req.user.id,...billAudience(payload.bill)]);
        const key=operationId(req.user.id,req.body.requestId),prior=await db.one('offline_publications',{id:key});
        if(prior){if(prior.fingerprint!==digest)throw Object.assign(Error('Conflict'),{status:409,category:'payload_conflict'});return publicationResult(prior);}
        const base=payload.base&&await db.one('bills',{id:payload.base.id,creator_id:req.user.id});
        if(payload.base&&(!base||base.status!=='draft'||base.version!==payload.base.version))throw Object.assign(Error('Draft changed'),{status:409,category:'draft_conflict'});
        const known=await knownBillPeople(req.user.id);
        if(billAudience(payload.bill).some(id=>!known.has(id)&&!(isGuestId(id)&&base?.participants.includes(id))))throw Object.assign(Error('Participant changed'),{status:422,category:'friend_changed'});
        try{await checkOuting(payload.bill.outingId,req.user.id,billAudience(payload.bill));}catch{throw Object.assign(Error('Outing changed'),{status:422,category:'outing_changed'});}
        const receivers=calculate(payload.bill).transfers.map(t=>t.creditorId).filter(id=>!isGuestId(id));
        const joined=await db.many('users',{id:{$in:[...new Set(receivers)]},claimed:true});
        if(joined.length!==new Set(receivers).size)throw Object.assign(Error('Recipient not joined'),{status:422,category:'recipient_unjoined'});
        const saved=await saveBill({user:req.user,publishing:true,body:{bill:payload.bill,version:payload.base?.version}},payload.base?.id);
        await publishSavedBill(req.user.id,saved.id,saved.version);
        const row={id:key,creator_id:req.user.id,request_id:req.body.requestId,schema_version:PUBLICATION_VERSION,fingerprint:digest,bill_id:saved.id,created_at:now()};
        await db.insert('offline_publications',row);return publicationResult(row);
      }, {timeoutMS: 45000});
      await deliver();res.status(result.statusCode||200).json(result);
    }catch(error){
      if(error.name?.startsWith('Mongo')||error.code)throw error;
      if(!error.status)throw Object.assign(Error('Publication is temporarily unavailable. Your queued bill is safe.'),{status:503});
      // Persist a terminal rejection after rollback. A corrected operation is
      // safe only after this creator lock proves no old attempt can commit later.
      const rejected=await db.transaction(async()=>{
        await lockLedgerUsers(db,[req.user.id]);
        const key=operationId(req.user.id,req.body.requestId),prior=await db.one('offline_publications',{id:key});
        if(prior)return prior.fingerprint===digest?publicationResult(prior):{status:'conflict',code:'payload_conflict',statusCode:409};
        const row={id:key,creator_id:req.user.id,request_id:req.body.requestId,fingerprint:digest,rejection:error.category||'bill_validation',status_code:error.status||422,created_at:now()};
        await db.insert('offline_publications',row);return publicationResult(row);
      });res.status(rejected.statusCode||200).json(rejected);
    }
  });
  mountChanges(api,{db,validatePublication,knownBillPeople,event:(id,bill,message)=>event(id,bill,message,{category:'bills'}),offsets});
  api.post('/repayments', async (req,res) => { const result=await payments.report(req.user,req.body); await deliver(); res.status(201).json(result); });
  api.post('/repayments/received', async (req,res) => { const result=await payments.receive(req.user,req.body); await deliver(); res.status(201).json(result); });
  api.post('/repayments/:id/action', async (req,res) => { const result=await payments.decide(req.user,req.params.id,req.body.action,req.body.note); await deliver(); res.json(result); });
  api.post('/debts/:id/action', async (req, res) => {
    const result = await db.transaction(async () => {
      const debt = await db.one('debts', { id: req.params.id });
      if (!debt) fail('Payment request not found.', 404);
      if(req.body.action==='paid') {
        if(debt.debtor_id!==req.user.id) fail('You cannot perform that action.',403);
        const amount=req.body.amountCents??payableAmount(debt);
        if(amount<=0) fail('The payment status changed. Refresh and try again.',409);
        await payments.report(req.user,{debtIds:[debt.id],amountCents:amount,requestId:req.body.requestId||randomUUID(),reference:req.body.reference});
        return debtResult(await db.one('debts',{id:debt.id}));
      }
      if(['confirm','reject'].includes(req.body.action)) {
        if(debt.creditor_id!==req.user.id) fail('You cannot perform that action.',403);
        if(debt.status!=='marked_paid') fail('The payment status changed. Refresh and try again.',409);
        await payments.decideDebt(req.user,debt,req.body.action,req.body.note);
        return debtResult(await db.one('debts',{id:debt.id}));
      }
      await lockLedgerUsers(db,[debt.debtor_id,debt.creditor_id]);
      const { action } = req.body, isDebtor = debt.debtor_id === req.user.id;
      const transitions = {
        accept: { from: ['assigned','disputed'], to: 'accepted', allowed: isDebtor },
        dispute: { from: ['assigned','accepted'], to: 'disputed', allowed: isDebtor },
      };
      const transition = transitions[action];
      if (!transition?.allowed) fail('You cannot perform that action.', 403);
      if (!transition.from.includes(debt.status)) fail('The payment status changed. Refresh and try again.', 409);
      const note = clean(req.body.note, 500);
      if (action === 'dispute' && !note) fail('Add a short explanation.');
      const verb = { accept: 'accepted their share', dispute: 'questioned their share' }[action];
      const changed=await db.update('debts', { id: debt.id, status:debt.status }, { $set: { status: transition.to, note: note || debt.note, updated_at: now() } });
      if(changed.matchedCount!==1)fail('Payment records changed. Refresh and try again.',409);
      const otherId=isDebtor?debt.creditor_id:debt.debtor_id;
      if(!isGuestId(otherId))await event(otherId,debt.bill_id,`${req.user.name} ${verb}.`,{category:'payments'});
      await event(req.user.id, debt.bill_id, `You ${verb.replace('their', 'your')}.`);
      if(action==='accept')await offsets.apply(debt.debtor_id,debt.creditor_id,'debt_accepted');
      const updated = await db.one('debts', { id: debt.id });
      return debtResult(updated);
    }); await deliver(); res.json(result);
  });
  api.post('/events/read', async (req, res) => { await db.updateMany('events', { user_id: req.user.id }, { $set: { is_read: true } }); res.json({ ok: true }); });
  api.use((req, res) => res.status(404).json({ error: 'This API route does not exist.' }));
  api.use((error, req, res, next) => {
    if ((req.path === '/voice-bill'||req.path.startsWith('/assistant/')) && error.type === 'entity.parse.failed') return res.status(400).json({error:'Invalid recording request.'});
    if (error.code === 11000) return res.status(409).json({ error: error.keyPattern?.username ? 'That username is already taken. Choose another.' : 'This record changed or already exists. Refresh and try again.' });
    const databaseFailure = error.name?.startsWith('Mongo') || (!!error.code && !error.status);
    if (databaseFailure) console.error('Database request failed:', error.name, error.code ?? '');
    res.status(error.status || (databaseFailure ? 503 : 400)).json({ error: error.type === 'entity.too.large' ? 'This request is too large.' : databaseFailure ? 'The database is temporarily unavailable. Your unsaved changes are still here.' : error.message || 'Something went wrong. Please try again.' });
  });
  return { api, db, mail, pilot };
}
