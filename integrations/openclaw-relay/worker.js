import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readMedia} from './inbound.js';

const exec=promisify(execFile);
const DAY=86400000;
const notice='I could not read that attachment. Please resend one receipt photo or one voice note in a new message.';
async function rpc(method,params,signal){
  const {stdout}=await exec('openclaw',['gateway','call',method,'--json','--timeout','20000','--params',JSON.stringify(params)],
    {timeout:30000,maxBuffer:1024*1024,signal});
  return JSON.parse(stdout);
}
export const gateway={
  async ready(signal){
    const status=await rpc('channels.status',{},signal);
    return status.channelAccounts?.whatsapp?.some(a=>a.accountId==='default'&&a.running&&a.connected);
  },
  async send(m,text,k,signal){
    const r=await rpc('send',{channel:'whatsapp',accountId:m.accountId,to:m.conversationId,message:text,idempotencyKey:k},signal);
    if(typeof r?.messageId!=='string'||!r.messageId)throw Error('Unknown acceptance');
    return r.messageId;
  }
};
export function backend(env,fetcher=fetch,lifetime){
  const base=new URL(env.PD_RELAY_URL);
  if(base.protocol!=='https:'||base.username||base.password||base.search||base.hash||
    !/^[a-f0-9]{64}$/.test(env.PD_RELAY_KEY||''))throw Error('Invalid relay settings');
  async function post(path,body,headers={}){
    const r=await fetcher(base.href.replace(/\/$/,'')+'/'+path,{method:'POST',body,redirect:'error',
      headers:{...headers,authorization:'Bearer '+env.PD_RELAY_KEY},signal:AbortSignal.any([AbortSignal.timeout(260000),...(lifetime?[lifetime]:[])])});
    if(!r.ok)throw Object.assign(Error('Backend request failed'),{status:r.status});
    return r;
  }
  function replyText(meta,result){
    if(result.accountId!==meta.accountId||result.messageId!==meta.messageId||result.conversationId!==meta.conversationId)
      throw Error('Mismatched response identity');
    if(result.done===true)return null;
    if(typeof result.reply?.text!=='string'||!result.reply.text||result.reply.text.length>12000||
      result.reply.attachments?.length)throw Error('Invalid reply');
    return result.reply.text;
  }
  return {
    async reminder(path,data={}){
      const r=await post('reminders/'+path,JSON.stringify(data),{'content-type':'application/json'});
      return r.status===204?null:r.json();
    },
    async event(meta,job){
      const form=new FormData();
      form.append('event',JSON.stringify(meta));
      if(job.data)form.append('file',new Blob([job.data],{type:job.mime}),'attachment');
      const result=await (await post('event',form)).json();
      return replyText(meta,result);
    },
    async current(meta){
      const {accountId,messageId,sender,conversationId}=meta;
      const response=await post('reply',JSON.stringify({accountId,messageId,sender,conversationId}),{'content-type':'application/json'});
      return replyText(meta,await response.json());
    },
    async ack(meta,job){
      const {accountId,messageId,sender,conversationId}=meta;
      await post('result',JSON.stringify({accountId,messageId,sender,conversationId,status:job.outcome,outboundId:job.outbound}),
        {'content-type':'application/json'});
    }
  };
}

export async function step(queue,{api,transport,permitted,mediaRoot,signal,log=()=>{}}){
  const job=queue.next();if(!job)return;
  const meta=JSON.parse(job.meta);
  const update=fields=>queue.update(job.k,{attempts:0,due:0,...fields});
  try{
    if((job.stage!=='ack'&&Date.now()-meta.timestamp>=DAY)||Date.now()-job.created>7*DAY){
      queue.done(job.k,'expired');return;
    }
    if(job.stage==='ack'){
      await api.ack(meta,job);
      queue.done(job.k,job.outcome);return;
    }
    if(!permitted(meta.sender)){
      if(job.stage==='ready')update({stage:'ack',outcome:'failed',reply:null});
      else queue.done(job.k,'revoked');
      return;
    }
    if(job.stage==='stage'){
      try{const file=readMedia(job.file,mediaRoot);update({stage:'upload',data:file.bytes,file:null});}
      catch{if(Date.now()-job.created>=60000)update({stage:'notice',file:null});else queue.retry(job);}
      return;
    }
    if(job.stage==='upload'){
      const reply=await api.event(meta,job);
      if(reply===null){queue.done(job.k,'already-finished');return;}
      update({stage:'ready',data:null,file:null});return;
    }
    if(!['ready','notice'].includes(job.stage))throw Error('Unexpected send phase');
    if(!await transport.ready(signal)){queue.retry(job);return;}
    const text=job.stage==='notice'?notice:await api.current(meta);
    if(text===null){queue.done(job.k,'expired');return;}
    // Persist the send boundary before calling the active Gateway. A lost response is ambiguous.
    update({stage:'sending'});
    let outbound=null,outcome='accepted';
    try{outbound=await transport.send(meta,text,job.k,signal);}
    catch(error){outcome=error.code==='ENOENT'?'failed':'uncertain';}
    if(job.stage==='notice')queue.done(job.k,outcome);
    else update({stage:'ack',outcome,outbound,reply:null});
    log(outcome);
  }catch(error){
    if([400,403,404,410,413,415,422].includes(error.status)){
      // Authentication/configuration outages can be fixed; permanent invalid events cannot.
      if(error.status!==404||job.stage==='ack'){queue.done(job.k,'rejected');log('rejected');return;}
    }
    queue.retry(job);log('retry');
  }
}
