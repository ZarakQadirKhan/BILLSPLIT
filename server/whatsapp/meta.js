import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {validReceiptImage} from '../receipt-scan.js';
import {encodeVoiceWav} from '../../shared/voice-wav.js';
import {VOICE_SECONDS} from '../../shared/voice-bill.js';

export const hash=value=>createHash('sha256').update(value).digest('hex');
export function signed(bytes,header,secret){
  if(!secret||!Buffer.isBuffer(bytes)||!/^sha256=[a-f0-9]{64}$/.test(header||''))return false;
  return timingSafeEqual(createHmac('sha256',secret).update(bytes).digest(),Buffer.from(header.slice(7),'hex'));
}
export class ChannelError extends Error{
  constructor(category,message){super(message);this.category=category;}
}
const mediaError=()=>new ChannelError('media','Send a JPG, PNG or WebP receipt under 2 MB, or a WhatsApp voice note up to 45 seconds.');
const mime=value=>String(value||'').split(';')[0].trim().toLowerCase();
async function bounded(response,limit){
  if(Number(response.headers.get('content-length'))>limit){await response.body?.cancel();throw mediaError();}
  let length=0;const chunks=[];
  for await(const piece of response.body){
    length+=piece.length;if(length>limit)throw mediaError();
    chunks.push(piece);
  }
  return Buffer.concat(chunks,length);
}
export async function voiceWav(bytes){
  // Validate each Ogg page and stop decoding as soon as the real PCM exceeds
  // the limit, even if a file understates its duration in the page headers.
  const {OggOpusDecoder}=await import('ogg-opus-decoder');
  const decoder=new OggOpusDecoder();
  const chunks=[];let frames=0,offset=0,serial,sequence=0,ended=false;
  function collect(result){
    if(result.errors?.length)throw mediaError();
    if(!result.samplesDecoded)return;
    frames+=result.samplesDecoded;
    if(result.sampleRate!==48000||frames>48000*VOICE_SECONDS||result.channelData.length>2)throw mediaError();
    const [left,right]=result.channelData;
    chunks.push(right?left.map((v,i)=>(v+right[i])/2):left);
  }
  await decoder.ready;
  try{
    while(offset<bytes.length){
      const p=bytes.subarray(offset),segments=p[26],header=27+segments;
      if(ended||p.length<27||p.toString('ascii',0,4)!=='OggS'||p[4]!==0||p.length<header)throw mediaError();
      const length=header+p.subarray(27,header).reduce((a,b)=>a+b,0);
      if(length>p.length||p.readUInt32LE(18)!==sequence++)throw mediaError();
      if(offset===0){
        serial=p.readUInt32LE(14);
        if(!(p[5]&2)||p.toString('ascii',header,header+8)!=='OpusHead'||![1,2].includes(p[header+9]))throw mediaError();
      }
      if(serial!==p.readUInt32LE(14)||p.readBigInt64LE(6)>BigInt(48000*(VOICE_SECONDS+1)))throw mediaError();
      collect(await decoder.decode(p.subarray(0,length)));
      ended=!!(p[5]&4);offset+=length;
    }
    if(!ended)throw mediaError();
    collect(await decoder.flush());
    return Buffer.from(await (encodeVoiceWav(chunks,48000)).arrayBuffer());
  }catch{throw mediaError();}finally{decoder.free();}
}
export function metaClient(config,fetcher=fetch){
  const root='https://graph.facebook.com/'+config.version;
  const auth={Authorization:'Bearer '+config.token};
  async function graph(url,options={}){
    let r;
    try{r=await fetcher(url,{...options,headers:{...auth,...options.headers},redirect:'error',signal:AbortSignal.timeout(15000)});}
    catch{throw new ChannelError('uncertain','Meta could not be reached.');}
    if(r.ok)return r;
    const code=(await r.json().catch(()=>null))?.error?.code;
    if(r.status===401||code===190)throw new ChannelError('token','The pilot access token needs replacing.');
    if(r.status===429)throw new ChannelError('rate','Meta is temporarily limiting requests.');
    throw new ChannelError(r.status>=500?'uncertain':'rejected','Meta could not complete the request.');
  }
  return {
    async media(input){
      if(!/^\d{1,40}$/.test(input.mediaId))throw mediaError();
      const meta=await (await graph(root+'/'+input.mediaId+'?phone_number_id='+config.phoneId)).json();
      const type=mime(meta.mime_type),image=input.kind==='photo';
      const limit=2*1024*1024;
      if((image?!['image/jpeg','image/png','image/webp'].includes(type):type!=='audio/ogg')||
        mime(input.mime)!==type||Number(meta.file_size)>limit||meta.id!==input.mediaId)throw mediaError();
      const url=new URL(meta.url);
      if(url.protocol!=='https:'||url.port||url.username||url.password||!['lookaside.fbsbx.com','lookaside.facebook.com'].includes(url.hostname))throw mediaError();
      const bytes=await bounded(await graph(url.href),limit);
      if(!bytes.length)throw mediaError();
      const checksum=hash(bytes);
      if(meta.sha256&&meta.sha256!==checksum&&meta.sha256!==Buffer.from(checksum,'hex').toString('base64'))throw mediaError();
      if(image&&!validReceiptImage(bytes,type))throw mediaError();
      const normalized=image?bytes:await voiceWav(bytes);
      return {kind:input.kind,consent:true,mime:image?type:'audio/wav',data:normalized.toString('base64')};
    },
    async reply(event,content){
      const r=await graph(root+'/'+config.phoneId+'/messages',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({messaging_product:'whatsapp',to:event.sender,context:{message_id:event.metaId},type:'text',text:{body:content,preview_url:false}})});
      const id=(await r.json()).messages?.[0]?.id;
      if(typeof id!=='string')throw new ChannelError('uncertain','Meta did not confirm reply acceptance.');
      return id;
    }
  };
}
