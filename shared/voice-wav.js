import {SAMPLE_RATE,VOICE_SECONDS} from './voice-bill.js';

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
