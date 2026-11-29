import { SAMPLE_RATE, VOICE_SECONDS } from '../shared/voice-bill.js';

// A single PCM format lets the server measure the clip independently of browser metadata.
export function encodeVoiceWav(chunks, rate) {
  const count=chunks.reduce((n,c)=>n+c.length,0);
  const frames=Math.min(SAMPLE_RATE*VOICE_SECONDS,Math.floor(count*SAMPLE_RATE/rate));
  if(frames<SAMPLE_RATE/2)throw Error('The recording was too short. Speak for at least half a second.');
  const samples=new Float32Array(count);
  let offset=0;
  for(const chunk of chunks){samples.set(chunk,offset);offset+=chunk.length;}
  const buffer=new ArrayBuffer(44+frames*2), view=new DataView(buffer);
  const label=(start,text)=>[...text].forEach((c,i)=>view.setUint8(start+i,c.charCodeAt(0)));
  label(0,'RIFF');view.setUint32(4,buffer.byteLength-8,true);label(8,'WAVEfmt ');
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
  view.setUint32(24,SAMPLE_RATE,true);view.setUint32(28,SAMPLE_RATE*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
  label(36,'data');view.setUint32(40,frames*2,true);
  for(let i=0;i<frames;i++){
    const start=Math.floor(i*rate/SAMPLE_RATE),end=Math.max(start+1,Math.floor((i+1)*rate/SAMPLE_RATE));
    let sum=0;for(let j=start;j<end;j++)sum+=samples[j];
    view.setInt16(44+2*i,Math.round(32767*Math.max(-1,Math.min(1,sum/(end-start)))),true);
  }
  return new Blob([buffer],{type:'audio/wav'});
}

export async function recordVoice(signal,onInterrupt) {
  const Audio=window.AudioContext||window.webkitAudioContext;
  if(!Audio||!navigator.mediaDevices?.getUserMedia)throw Error('Microphone access is unavailable. Open the app over HTTPS or enter the bill manually.');
  const ctx=new Audio(), chunks=[];
  let stream, source, node, timer, active=true;
  const close=()=>{
    if(!active)return;
    active=false;clearTimeout(timer);signal.removeEventListener('abort',close);
    ctx.onstatechange=null;
    if(node){node.onaudioprocess=null;node.disconnect();}
    source?.disconnect();
    stream?.getTracks().forEach(t=>{t.onended=null;t.onmute=null;t.stop();});
    void ctx.close().catch(()=>{});
  };
  signal.addEventListener('abort',close,{once:true});
  try{
    const resumed=ctx.resume();
    // Attach both rejection handlers immediately, including while the permission dialog is open.
    await Promise.all([resumed,navigator.mediaDevices.getUserMedia({audio:{channelCount:1}}).then(media=>{
      if(!active){media.getTracks().forEach(t=>t.stop());return;}
      stream=media;
    })]);
    signal.throwIfAborted();
    source=ctx.createMediaStreamSource(stream);
    node=ctx.createScriptProcessor(4096,1,1);
    node.onaudioprocess=e=>{if(active)chunks.push(e.inputBuffer.getChannelData(0).slice());};
    // Output channels stay silent; no microphone signal is played back.
    source.connect(node);node.connect(ctx.destination);
    const interrupted=()=>onInterrupt('Recording interrupted. Start again when ready.');
    stream.getAudioTracks().forEach(t=>{t.onended=interrupted;t.onmute=interrupted;});
    ctx.onstatechange=()=>{if(active&&ctx.state!=='running')interrupted();};
    timer=setTimeout(()=>onInterrupt('Recording limit reached. Record a shorter clip, then add more in a correction.'),VOICE_SECONDS*1000);
    return {finish(){close();return encodeVoiceWav(chunks,ctx.sampleRate);}};
  }catch(e){close();if(e.name==='NotAllowedError')throw Error('Microphone permission was denied. Allow it in browser settings or enter the bill manually.');throw e;}
}

export const clipBase64=blob=>new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onerror=()=>reject(Error('Could not read the recording. Try again.'));
  reader.onload=()=>resolve(reader.result.split(',')[1]);
  reader.readAsDataURL(blob);
});
