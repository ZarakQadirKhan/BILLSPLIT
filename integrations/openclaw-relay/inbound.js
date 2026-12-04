import {constants, closeSync, fstatSync, openSync, readSync, realpathSync} from 'node:fs';
import {basename, dirname, isAbsolute} from 'node:path';

export const MAX_BYTES=2*1024*1024;
export function phone(value){
  if(typeof value!=='string')return null;
  const address=value.replace(/^whatsapp:/,'');
  if(/^\+[1-9]\d{6,14}$/.test(address))return address;
  if(/^[1-9]\d{6,14}@s\.whatsapp\.net$/.test(address))return '+'+address.split('@')[0];
  return null;
}
export function allowed(cfg,sender){
  const wa=cfg?.channels?.whatsapp;
  const list=wa?.accounts?.default?.allowFrom??wa?.allowFrom;
  const number=phone(sender);
  return !!number && Array.isArray(list) && list.some(value=>phone(value)===number);
}
export function inbound(event,cfg){
  const c=event.ctx;
  if(!c || event.sendPolicy!=='allow'||event.suppressUserDelivery||c.AccountId!=='default'||
    (c.OriginatingChannel??c.Provider)!=='whatsapp'||c.ChatType!=='direct'||c.SenderIsSelf||
    c.SenderIsBot||!allowed(cfg,c.SenderId)||phone(c.OriginatingTo)!==phone(c.SenderId))return null;
  const messageId=c.MessageSidFull||c.MessageSid;
  if(typeof messageId!=='string'||!messageId||!Number.isFinite(c.Timestamp))return null;
  const facts=c.media??(c.MediaPath?[{path:c.MediaPath,contentType:c.MediaType}]:[]);
  const fact=facts[0];
  const mime=(fact?.contentType??c.MediaType??'').split(';')[0].toLowerCase();
  const type=fact||mime||['image','audio'].includes(c.SourceModality)?
    (mime.startsWith('image/')?'image':mime.startsWith('audio/')?'audio':'unsupported'):'text';
  const text=c.RawBody??c.CommandBody??'';
  const meta={accountId:c.AccountId,messageId,conversationId:c.OriginatingTo,sender:c.SenderId,
    timestamp:c.Timestamp,type,text,quoted:c.ReplyToIdFull??c.ReplyToId??null};
  const invalid=facts.length>1 || c.MessageSids?.length>1 || typeof text!=='string'||text.length>4000||
    (!!fact && !!meta.quoted) || !['text','image','audio'].includes(type) ||
    (type==='image'&&!['image/jpeg','image/png','image/webp'].includes(mime))||(type==='audio'&&mime!=='audio/ogg');
  return {meta,mime,path:c.MediaRemoteHost||fact?.staged===false?null:fact?.path,invalid};
}

// Open only regular files directly inside the host's inbound media store. Never fetch a URL.
export function readMedia(file,root){
  if(!file||!root||!isAbsolute(file)||realpathSync(dirname(file))!==realpathSync(root))throw Error('Unstaged attachment');
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size<1||stat.size>MAX_BYTES)throw Error('Invalid attachment');
    const bytes=Buffer.alloc(stat.size);
    let n=0;
    while(n<bytes.length){
      const count=readSync(fd,bytes,n,bytes.length-n,null);
      if(!count)throw Error('Incomplete attachment');
      n+=count;
    }
    return {bytes,name:basename(file)};
  }finally{closeSync(fd);}
}
