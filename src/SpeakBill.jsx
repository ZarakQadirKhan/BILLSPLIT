import React,{useEffect,useMemo,useRef,useState} from 'react';
import { Mic } from 'lucide-react';
import { calculate, money } from '../shared/calculations.js';
import { previewVoiceBill, voiceContext, VOICE_SECONDS } from '../shared/voice-bill.js';
import { clipBase64, recordVoice } from './voice-recording.js';
import { request } from './api.js';
import './voice-bill.css';

async function processClip(clip,body,signal){
  const audio=await clipBase64(clip);
  signal.throwIfAborted();
  return request('/voice-bill',{method:'POST',signal,headers:{'Content-Type':'application/vnd.paisay.voice+json'},
    body:{...body,audio,mime:clip.type,consent:true}});
}

export default function SpeakBill({bill,people,user,offline,disabled,onApply,capture=recordVoice,process=processClip}){
  const [phase,setPhase]=useState('idle'),[error,setError]=useState(''),[consent,setConsent]=useState(false);
  const [language,setLanguage]=useState('English'),[review,setReview]=useState(null),[choices,setChoices]=useState({});
  const session=useRef(null), hold=useRef(null);
  function cancel(message=''){
    session.current?.controller.abort();session.current=null;hold.current=null;
    setPhase('idle');setReview(null);setChoices({});setError(message);
  }
  useEffect(()=>{
    const interrupt=()=>{if(session.current)cancel('Recording interrupted. Your draft is safe.');};
    const hidden=()=>{if(document.hidden)interrupt();};
    document.addEventListener('visibilitychange',hidden);window.addEventListener('pagehide',interrupt);window.addEventListener('offline',interrupt);
    return ()=>{document.removeEventListener('visibilitychange',hidden);window.removeEventListener('pagehide',interrupt);
      window.removeEventListener('offline',interrupt);session.current?.controller.abort();session.current=null;};
  },[]);
  useEffect(()=>{if((offline||disabled)&&session.current)cancel('Voice processing stopped. Your draft is safe.');},[offline,disabled]);
  async function start(mode){
    if(!consent||offline||disabled||session.current)return;
    setError('');setReview(null);setChoices({});
    const s={controller:new AbortController(),original:bill,language,mode};
    session.current=s;setPhase('permission');
    try{
      s.recorder=await capture(s.controller.signal,message=>{if(session.current===s)cancel(message);});
      if(session.current===s)setPhase('recording');
    }catch(e){if(session.current===s)cancel(e.message);}
  }
  async function stop(){
    const s=session.current;
    if(!s||s.processing)return;
    if(!s.recorder){cancel('Recording stopped. Start again after allowing microphone access.');return;}
    s.processing=true;hold.current=null;setPhase('processing');
    const timeout=setTimeout(()=>{if(session.current===s)cancel('Voice processing timed out. Try a shorter clip or use manual entry.');},75000);
    try{
      const clip=s.recorder.finish();
      const peopleIds=[...new Set([user.id,...s.original.participants,s.original.paidBy,...(s.original.payments||[]).map(p=>p.personId)].filter(Boolean))];
      const {proposal}=await process(clip,{context:voiceContext(s.original),language:s.language,peopleIds},s.controller.signal);
      if(session.current!==s)return;
      session.current=null;setReview({proposal,original:s.original});setPhase('review');
    }catch(e){if(session.current===s)cancel(e.message);}
    finally{clearTimeout(timeout);}
  }
  const preview=useMemo(()=>{
    if(!review)return null;
    try{return previewVoiceBill(bill,review.proposal,people,user.id,choices,review.original);}
    catch(e){return {error:e.message};}
  },[bill,review,people,user.id,choices]);
  const resolve=(key,value)=>setChoices(c=>({...c,[key]:value}));
  const locked=disabled||offline||!consent||phase==='processing'||phase==='review';
  const working=['permission','recording','processing'].includes(phase);
  return <section className="card voice-bill" aria-label="Speak a bill">
    <h2><Mic aria-hidden="true" size={22}/> Speak a bill</h2>
    {offline?<p>Voice needs an internet connection. You can still enter or edit this bill manually.</p>:<>
      <label>Draft language <select value={language} disabled={working||!!review} onChange={e=>setLanguage(e.target.value)}><option>English</option><option>Roman Urdu</option></select></label>
      <label className="checkbox-label"><input type="checkbox" checked={consent} disabled={working||!!review} onChange={e=>setConsent(e.target.checked)}/>Allow this clip to be sent to OpenAI when I stop recording.</label>
      <div className="voice-actions">
        <button className="button primary voice-hold" type="button" disabled={locked||(working&&session.current?.mode!=='hold')}
          onContextMenu={e=>e.preventDefault()} onPointerDown={e=>{
            if(e.button!==0||!e.isPrimary&&e.isPrimary!==undefined||session.current)return;
            e.currentTarget.setPointerCapture?.(e.pointerId);hold.current=e.pointerId;void start('hold');
          }} onPointerUp={e=>{if(hold.current===e.pointerId){hold.current=null;void stop();}}}
          onPointerCancel={()=>{if(hold.current!==null)cancel('Recording cancelled.');}}
          onLostPointerCapture={()=>{if(hold.current!==null)cancel('Recording interrupted.');}}
          onClick={e=>{if(e.detail===0&&!session.current)void start('tap');}}>
          <Mic size={18}/>{phase==='recording'&&session.current?.mode==='hold'?'Release to process':'Hold to speak'}</button>
        <button type="button" className="button" disabled={locked||(working&&session.current?.mode==='hold')}
          onClick={()=>working?void stop():void start('tap')}>{working&&session.current?.mode==='tap'?'Stop recording':'Tap to record'}</button>
      </div>
      <p role="status">{({idle:'Describe the bill or a correction in Urdu, English, or both. Up to '+VOICE_SECONDS+' seconds.',permission:'Waiting for microphone access…',recording:'Recording…',processing:'Preparing your draft…',review:'Review the proposed changes.'})[phase]}</p>
    </>}
    {error&&<p role="alert">{error}</p>}
    {working&&<button className="text-button" onClick={()=>cancel('Cancelled. Your draft is safe.')}>Cancel</button>}
    {preview&&<div className="voice-review">
      {review.original!==bill&&<p className="notice">You edited this bill after recording started. Check the changes below against your current draft.</p>}
      {preview.error?<p role="alert">{preview.error}</p>:<>
        <Preview bill={preview.bill} current={bill} people={people} proposal={review.proposal}/>
        {preview.notes.map((note,i)=><p className="notice" key={i}>{note}</p>)}
        {preview.controls.map(n=><label key={n.key}>{n.label}
          {n.options?<select value={choices[n.key]||''} onChange={e=>resolve(n.key,e.target.value)}><option value="">Choose…</option>{n.options.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select>:
          <input type="number" min="0" step="any" inputMode="decimal" value={choices[n.key]??''} onChange={e=>resolve(n.key,e.target.value)}/>}</label>)}
        {Object.keys(choices).length>0&&<button className="text-button" onClick={()=>setChoices({})}>Reset review answers</button>}
        <button className="button primary" disabled={!!preview.needs.length||disabled} onClick={()=>{onApply(preview.bill);cancel();}}>Apply to draft</button>
      </>}
      <button className="text-button" onClick={()=>cancel()}>Discard suggestion</button>
    </div>}
  </section>;
}

function Preview({bill,current,people,proposal}){
  const name=id=>people.find(p=>p.id===id)?.name||'Friend';
  const result=calculate(bill);
  const changed=bill.items.filter(i=>JSON.stringify(i)!==JSON.stringify(current.items.find(old=>old.id===i.id)));
  return <div>
    {proposal.title&&<strong>{bill.title}</strong>}
    {changed.map(i=><p key={i.id}>{i.name} · {i.quantity??'?'} × {i.priceMissing?'price needed':money(i.unitPriceCents)}
      {i.lineTotalCents!=null&&!i.priceMissing&&' · line '+money(i.lineTotalCents)}{i.eligible===false&&' · excluded from discount'}
      {i.allocations.map(a=>' · '+name(a.personId)+' × '+a.quantity).join('')}</p>)}
    {proposal.discount&&<p>Discount · {money(result.discount)}{bill.discount.type==='percent'&&' ('+bill.discount.rate+'%'+(bill.discount.eligibleCapCents!=null?' on the first '+money(bill.discount.eligibleCapCents):'')+')'}</p>}
    {proposal.tax&&<p>Tax · {bill.tax.confirmed?money(result.tax):'needs entry'}{bill.tax.type==='percent'&&' ('+bill.tax.rate+'%)'}</p>}
    {Object.entries({deliveryCents:'Delivery',serviceCents:'Service',tipCents:'Tip',receiptTotalCents:'Spoken final total'}).map(([k,label])=>proposal[k]!=null&&<p key={k}>{label} · {money(bill[k])}</p>)}
    {proposal.payers&&<p>Payers · {result.payments.map(p=>name(p.personId)+' '+money(p.amountCents)).join(', ')}</p>}
    <strong>Calculated total · {money(result.total)}</strong>
    {result.receiptDifference!==0&&<p className="notice">Check the difference of {money(Math.abs(result.receiptDifference))} against the spoken final total.</p>}
  </div>;
}
