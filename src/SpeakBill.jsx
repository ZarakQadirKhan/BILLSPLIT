import {completionQuestions} from '../shared/bill-completion.js';
import React,{useEffect,useRef,useState} from 'react';
import { Loader2, Mic } from 'lucide-react';
import { id,newBill } from '../shared/calculations.js';
import {debtSchema} from '../shared/debt-agent.js';
import { conforms, validateVoiceProposal, voiceContext, VOICE_SECONDS } from '../shared/voice-bill.js';
import { clipBase64,recordVoice } from './voice-recording.js';
import { request } from './api.js';
import { Modal } from './ui.jsx';
import './voice-bill.css';

async function processClip(clip,body,signal){
  const audio=await clipBase64(clip);
  signal.throwIfAborted();
  return request('/voice-bill',{method:'POST',signal,headers:{'Content-Type':'application/vnd.paisay.voice+json'},
    body:{...body,audio,mime:clip.type,consent:true}});
}

// No click-to-toggle path. Every session belongs to one physical pointer or key.
export default function SpeakBill({user,correction,offline,onReturn,onResult,onDebt,debtContext,onActivity,capture=recordVoice,process=processClip}){
  const session=useRef(null);
  const [phase,setPhase]=useState('idle'),[message,setMessage]=useState(''),[seconds,setSeconds]=useState(0);
  const [level,setLevel]=useState(0);
  const [consented,setConsented]=useState(()=>{try{return localStorage.getItem('paisay-voice-consent:'+user.id)==='yes';}catch{return false;}});
  useEffect(()=>{onActivity?.(phase!=='idle');},[onActivity,phase]);
  function reset(error=''){
    session.current?.controller.abort();
    session.current=null;
    setPhase('idle');setMessage(error);setSeconds(0);setLevel(0);
  }
  useEffect(()=>{
    const interrupt=()=>{if(session.current?.owner!=null)reset('Recording interrupted. Hold the microphone to try again.');};
    const hidden=()=>{if(document.hidden)interrupt();};
    const escape=e=>{if(e.key==='Escape'&&session.current)reset('Recording cancelled.');};
    document.addEventListener('visibilitychange',hidden);
    window.addEventListener('blur',interrupt);window.addEventListener('pagehide',interrupt);
    window.addEventListener('offline',interrupt);window.addEventListener('keydown',escape);
    return ()=>{
      document.removeEventListener('visibilitychange',hidden);window.removeEventListener('blur',interrupt);
      window.removeEventListener('pagehide',interrupt);window.removeEventListener('offline',interrupt);window.removeEventListener('keydown',escape);
      session.current?.controller.abort();session.current=null;
    };
  },[]);
  useEffect(()=>{if(offline && session.current)reset('Connect to use voice. Manual entry is available.');},[offline]);
  useEffect(()=>{
    if(phase!=='recording')return;
    const since=Date.now(),timer=setInterval(()=>setSeconds(Math.floor((Date.now()-since)/1000)),250);
    return ()=>clearInterval(timer);
  },[phase]);

  async function start(owner){
    if(offline||session.current||phase!=='idle')return;
    setMessage('');
    if(!consented)return;
    const s={controller:new AbortController(),owner,original:correction??{...newBill(user.id),participants:[],paidBy:'',entryMode:'manual'}};
    session.current=s;setPhase('permission');
    try{
      s.recorder=await capture(s.controller.signal,error=>{if(session.current===s)reset(error);},{
        onLimit:()=>{if(session.current===s)void release(s.owner,true);},
        onLevel:value=>{if(session.current===s&&s.owner!=null)setLevel(value);}
      });
      if(session.current===s){
        // Reserve a single draft identity when capture really starts. An interrupted
        // clip has no editable bill data and leaves nothing in device storage.
        s.draftId=correction?._localDraftId||id();
        s.started=performance.now();setSeconds(0);setPhase('recording');}
    }catch(e){if(session.current===s)reset(e.message);}
  }
  async function open(s,kind){
    setPhase('processing');
    await onResult(s.proposal,kind,s.original,s.controller.signal,s.draftId);
    if(session.current===s)reset();
  }
  async function release(owner,atLimit=false){
    const s=session.current;
    if(!s||owner==null||s.owner!==owner)return;
    s.owner=null;
    if(!s.recorder||(!atLimit&&performance.now()-s.started<300)){reset('Hold the mic while you speak, then release.');return;}
    setPhase('processing');
    const timer=setTimeout(()=>{if(session.current===s)reset('Processing timed out. Try a shorter clip or enter it manually.');},75000);
    try{
      const blob=s.recorder.finish();
      const peopleIds=[...new Set([user.id,...s.original.participants,s.original.paidBy,...(s.original.payments||[]).map(p=>p.personId)].filter(Boolean))];
      const context=voiceContext(s.original);
      if(s.original._localDraftId)context.kind=s.original.kind||'food';
      const {proposal}=await process(blob,{context,peopleIds,debtContext},s.controller.signal);
      if(session.current!==s)return;
      if(!correction&&onDebt&&conforms(proposal.debt,debtSchema)){
        reset();onDebt(proposal.debt);return;
      }
      s.proposal=validateVoiceProposal(proposal);
      const kind=correction?(correction.kind==='ride'?'ride':'itemized'):proposal.expenseType;
      if(kind==='unclear'){setPhase('type');return;}
      await open(s,kind);
    }catch(e){if(session.current===s)reset(e.message);}
    finally{clearTimeout(timer);}
  }
  const cancelOwner=owner=>{if(session.current?.owner===owner)reset('Recording cancelled.');};
  const select=async kind=>{const s=session.current;if(!s||phase!=='type')return;try{await open(s,kind);}catch(e){if(session.current===s)reset(e.message);}};
  const keyIsHold=k=>k===' '||k==='Enter';
  return <div className={debtContext?"debt-voice":"home-voice"}>
    {phase==='consent'&&<Modal title="Use voice for bills?" onClose={()=>reset()}>
      <p>When you release the mic or reach 45 seconds, your recording and friend and guest names go to OpenAI to prepare an editable English bill. Missing details or unclear names may get one extra listen. You can speak Urdu, English, or both.</p>
      <button className="button primary" onClick={()=>{try{localStorage.setItem('paisay-voice-consent:'+user.id,'yes');}catch{}setConsented(true);reset('Ready. Hold the mic while you speak.');}}>Allow voice processing</button>
      <button className="text-button" onClick={()=>reset()}>Cancel</button>
    </Modal>}
    {phase==='type'&&<Modal title="What are we splitting?" onClose={()=>reset()}>
      <p>Choose an editor for this recording.</p>
      <button className="button" onClick={()=>select('itemized')}>Split a bill</button>
      <button className="button" onClick={()=>select('ride')}>inDrive ride</button>
    </Modal>}
    <div className={debtContext?"debt-voice-dock":"home-voice-dock"}>
      {correction&&<div className="voice-status">Correcting {correction.title||'untitled bill'}<strong>{completionQuestions(correction)[0]?.label}</strong> <button className="text-button" onClick={()=>{reset();onReturn();}}>Return to draft</button></div>}
      <div role="status" className="voice-status" aria-live="polite">
        {offline?'Connect to speak a bill. You can still enter it manually.':phase==='recording'?<>
          <strong>Listening</strong> <span role="timer" aria-live="off">0:{String(Math.min(seconds,VOICE_SECONDS)).padStart(2,'0')}</span>
          {seconds>=VOICE_SECONDS-10&&<span aria-live="off"> · {Math.max(0,VOICE_SECONDS-seconds)}s left</span>}
          <meter className="voice-level" min={0} max={1} value={level} aria-label="Microphone level"/>
          <small>Hold the phone close and speak normally.</small>
        </>:phase==='permission'?'Waiting for microphone access…':phase==='processing'?<strong>Preparing your draft…</strong>:message}
      </div>
      <button type="button" aria-label={debtContext?'Hold to describe a debt':'Hold to speak a bill'} title={debtContext?'Hold to describe a debt':'Hold to speak a bill'} className={'home-mic '+(phase==='recording'?'recording':'')}
        disabled={offline||['consent','processing','type'].includes(phase)}
        onContextMenu={e=>e.preventDefault()}
        onPointerDown={e=>{if(consented&&e.button===0&&e.isPrimary!==false&&!session.current){e.currentTarget.setPointerCapture?.(e.pointerId);void start('p'+e.pointerId);}}}
        onPointerUp={e=>void release('p'+e.pointerId)} onLostPointerCapture={e=>cancelOwner('p'+e.pointerId)}
        onPointerCancel={e=>cancelOwner('p'+e.pointerId)}
        onClick={()=>{if(!consented)setPhase('consent');}}
        onKeyDown={e=>{if(consented&&keyIsHold(e.key)){e.preventDefault();if(!e.repeat)void start(e.key);}}}
        onKeyUp={e=>{if(consented&&keyIsHold(e.key)){e.preventDefault();void release(e.key);}}}
        onBlur={()=>{if(session.current?.owner!=null)reset('Recording interrupted.');}}>
        {phase==='processing'?<Loader2 aria-hidden="true" size={25} className="spin"/>:<Mic aria-hidden="true" size={25}/>}
      </button>
    </div>
  </div>;
}
