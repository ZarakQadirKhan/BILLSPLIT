import { SAMPLE_RATE, VOICE_SECONDS } from '../shared/voice-bill.js';

import {encodeVoiceWav} from '../shared/voice-wav.js';
export {encodeVoiceWav} from '../shared/voice-wav.js';

export async function recordVoice(signal,onInterrupt,{onLimit,onLevel}={}) {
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
    node.onaudioprocess=e=>{
      if(!active)return;
      const samples=e.inputBuffer.getChannelData(0);
      chunks.push(samples.slice());
      if(onLevel){
        let energy=0;
        for(const sample of samples)energy+=sample*sample;
        onLevel(Math.min(1,Math.sqrt(energy/samples.length)*5));
      }
    };
    // Output channels stay silent; no microphone signal is played back.
    source.connect(node);node.connect(ctx.destination);
    const interrupted=()=>onInterrupt('Recording interrupted. Start again when ready.');
    stream.getAudioTracks().forEach(t=>{t.onended=interrupted;t.onmute=interrupted;});
    ctx.onstatechange=()=>{if(active&&ctx.state!=='running')interrupted();};
    timer=setTimeout(()=>onLimit ? onLimit() : onInterrupt('Recording limit reached.'),VOICE_SECONDS*1000);
    return {finish(){close();return encodeVoiceWav(chunks,ctx.sampleRate);}};
  }catch(e){close();if(e.name==='NotAllowedError')throw Error('Microphone permission was denied. Allow it in browser settings or enter the bill manually.');throw e;}
}

export const clipBase64=blob=>new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onerror=()=>reject(Error('Could not read the recording. Try again.'));
  reader.onload=()=>resolve(reader.result.split(',')[1]);
  reader.readAsDataURL(blob);
});
