import {timingSafeEqual} from 'node:crypto';
import {signed,hash} from './meta.js';
import {parseInbound,pilotConfig,pilotEnabled} from './pilot.js';

export async function webhook({method,query,signature,bytes},config,ingest,delivery){
  if(!pilotEnabled(config))return new Response('Pilot unavailable',{status:503});
  if(method==='GET'){
    const token=query.get('hub.verify_token'),challenge=query.get('hub.challenge');
    if(query.get('hub.mode')!=='subscribe'||!token||!challenge||!timingSafeEqual(Buffer.from(hash(token)),Buffer.from(hash(config.verify))))return new Response('Forbidden',{status:403});
    return new Response(challenge,{headers:{'Content-Type':'text/plain','Cache-Control':'no-store'}});
  }
  if(method!=='POST')return new Response(null,{status:405});
  if(!signed(bytes,signature,config.secret))return new Response(null,{status:403});
  let body;try{body=JSON.parse(bytes.toString('utf8'));}catch{return new Response(null,{status:400});}
  try{
    if(body?.object==='whatsapp_business_account'&&Array.isArray(body.entry))for(const entry of body.entry){
      if(entry?.id!==config.wabaId||!Array.isArray(entry.changes))continue;
      for(const c of entry.changes){
        if(c?.field!=='messages'||c.value?.metadata?.phone_number_id!==config.phoneId||!Array.isArray(c.value.statuses))continue;
        for(const s of c.value.statuses){
          if(['delivered','read','failed'].includes(s?.status)&&typeof s.id==='string'&&s.id.length<=300&&
             typeof s.recipient_id==='string'&&/^\d{6,15}$/.test(s.recipient_id)&&/^\d{1,11}$/.test(s.timestamp))await delivery?.(s);
        }
      }
    }
    for(const event of parseInbound(body,config).sort((a,b)=>a.timestamp-b.timestamp))await ingest(event);
  }catch{return new Response(null,{status:503});}
  return new Response(null,{status:200});
}

// Web-standard entry point on Vercel retains the exact signed bytes even
// when other API functions enable framework JSON helpers.
export function webHandler(getPilot,config=pilotConfig()){
  return async request=>{
    let bytes;
    if(request.method==='POST'){
      let length=0;const pieces=[];
      if(!request.body)return new Response(null,{status:400});
      for await(const chunk of request.body){
        length+=chunk.length;if(length>1048576)return new Response(null,{status:413});
        pieces.push(chunk);
      }
      bytes=Buffer.concat(pieces,length);
    }
    return webhook({method:request.method,query:new URL(request.url).searchParams,
      signature:request.headers.get('x-hub-signature-256'),bytes},config,
      async event=>(await getPilot()).accept(event),async status=>(await getPilot()).delivery(status));
  };
}
