import express from 'express';
import {timingSafeEqual} from 'node:crypto';
import {hash, voiceWav, ChannelError} from './meta.js';
import {validReceiptImage} from '../receipt-scan.js';

const limit=2*1024*1024;
const validId=value=>typeof value==='string' && /^[A-Za-z0-9_:+@.\-]{1,300}$/.test(value);
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
function phone(value){
  return typeof value==='string' && /^(?:whatsapp:)?(?:\+[1-9]\d{6,14}|[1-9]\d{6,14}@s\.whatsapp\.net)$/.test(value)
    ? value.replace(/^whatsapp:/,'').replace(/^\+/,'').replace(/@s\.whatsapp\.net$/,'') : null;
}

export function relayRouter(pilot,config,reminders){
  const router=express.Router();
  router.use((req,res,next)=>{
    if(config.transport!=='openclaw'||!pilot.enabled)return res.sendStatus(404);
    const actual=Buffer.from(req.get('authorization')||''),expected=Buffer.from('Bearer '+config.key);
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return res.sendStatus(401);
    next();
  });
  router.get('/health',(_req,res)=>res.json({transport:'openclaw'}));
  if(reminders){
    const outbound=express.Router();
    outbound.use(express.json({limit:'2kb'}));
    outbound.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
    outbound.post('/next',async(_req,res)=>res.json(await reminders.next()));
    outbound.post('/take',async(req,res)=>{
      if(typeof req.body?.id!=='string'||!/^[0-9a-f]{64}$/.test(req.body.id))fail(400,'Invalid reminder job.');
      res.json(await reminders.take(req.body.id));
    });
    outbound.post('/result',async(req,res)=>{await reminders.ack(req.body||{});res.sendStatus(204);});
    router.use('/reminders',outbound);
  }
  function identity(m){
    const sender=phone(m?.sender);
    if(m?.accountId!=='default'||!sender||phone(m.conversationId)!==sender||!config.recipients.includes(sender))fail(403,'Unapproved conversation.');
    if(!validId(m.messageId))fail(400,'Invalid message ID.');
    return {id:hash(JSON.stringify(['openclaw',m.accountId,m.messageId])),sender,senderId:hash(sender)};
  }
  router.post('/event',express.raw({type:'multipart/form-data',limit:limit+32768,inflate:false}),async(req,res)=>{
    if(!Buffer.isBuffer(req.body))fail(415,'Multipart upload required.');
    let form,m;
    try{
      form=await new Response(req.body,{headers:{'content-type':req.get('content-type')}}).formData();
      m=JSON.parse(form.get('event'));
    }catch{fail(400,'Invalid multipart message.');}
    const route=identity(m);
    if(!Number.isSafeInteger(m.timestamp)||m.timestamp>Date.now()+120000||m.timestamp<Date.now()-86400000)fail(410,'Expired or invalid time.');
    if(typeof m.text!=='string'||m.text.length>4000||!['text','image','audio'].includes(m.type)||
      (m.quoted!=null&&!validId(m.quoted)))fail(400,'Invalid message.');
    const file=form.get('file'),hasMedia=m.type!=='text';
    if(form.getAll('event').length!==1||form.getAll('file').length!==Number(hasMedia)||
      (hasMedia&&(!(file instanceof Blob)||!file.size||file.size>limit)))fail(400,'Invalid attachment.');
    const bytes=file?Buffer.from(await file.arrayBuffer()):null;
    const mime=file?.type.split(';')[0].toLowerCase();
    const link=/^LINK\s+([a-f0-9]{24})$/i.exec(m.text.trim());
    const input=hasMedia?{kind:m.type==='image'?'photo':'audio',caption:m.text}:
      link?{kind:'link',digest:hash(link[1].toLowerCase())}:{kind:'text',text:m.text};
    const digest=hash(JSON.stringify([m.sender,m.conversationId,m.type,m.text,m.quoted||null,m.timestamp,mime,bytes&&hash(bytes)]));
    const output=await pilot.relayTurn({...route,transport:'openclaw',accountId:m.accountId,conversationId:m.conversationId,
      originalSender:m.sender,metaId:m.messageId,timestamp:m.timestamp,quoted:m.quoted||null,input,digest},async()=>{
      if(input.kind==='photo'?!validReceiptImage(bytes,mime):mime!=='audio/ogg')throw new ChannelError('media','Send a JPEG, PNG, WebP or an Ogg voice note.');
      const data=input.kind==='audio'?await voiceWav(bytes):bytes;
      return {kind:input.kind,consent:true,mime:input.kind==='audio'?'audio/wav':mime,data:data.toString('base64')};
    });
    res.json({accountId:m.accountId,conversationId:m.conversationId,messageId:m.messageId,...output});
  });
  router.post('/reply',express.json({limit:'4kb'}),async(req,res)=>{
    const m=req.body,route=identity(m);
    const output=await pilot.relayReply(route.id,route.senderId);
    res.json({accountId:m.accountId,conversationId:m.conversationId,messageId:m.messageId,...output});
  });
  router.post('/result',express.json({limit:'4kb'}),async(req,res)=>{
    const m=req.body,route=identity(m);
    if(!['accepted','uncertain','failed'].includes(m.status)||(m.status==='accepted'&&!validId(m.outboundId)))fail(400,'Invalid send result.');
    await pilot.relayAck(route.id,route.senderId,m.status,m.outboundId);
    res.sendStatus(204);
  });
  return router;
}
