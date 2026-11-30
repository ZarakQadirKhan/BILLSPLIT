import React,{useEffect,useRef,useState} from 'react';
import {request,prepareImage} from './api.js';
import {recordVoice,clipBase64} from './voice-recording.js';
import {money,id} from '../shared/calculations.js';
import './bill-assistant.css';

function Transfers({rows}){
  return rows.length?<ul>{rows.map((r,i)=><li key={i}>{r.from} → {r.to} · {money(r.amount)}</li>)}</ul>:<p>No repayments needed.</p>;
}
function Split({bill:b}){
  const rule=b.discountRule,t=b.taxRule;
  return <section className="assistant-summary"><h3>{b.title}</h3><small>{b.date}</small>
    <ul>{b.items.map((i,k)=><li key={k}><strong>{i.quantity} × {i.name}</strong> · {money(i.total)}
      <small>{i.assignments.join(', ')||'Unassigned'}{i.eligible?'':' · excluded from discount'}</small></li>)}</ul>
    <dl>{[['Subtotal',b.subtotal],['Discount'+(rule.type==='percent'?' · '+rule.rate+'%':'')+(rule.eligibleCapCents!=null?' on first '+money(rule.eligibleCapCents):'')+(rule.maxDiscountCents!=null?' up to '+money(rule.maxDiscountCents):''),-b.discount],
      [t.confirmed?'Tax'+(t.type==='percent'?' · '+t.rate+'% '+t.basis+' discount':''):'Tax still needed',b.tax],
      ...Object.entries(b.fees).filter(([,amount])=>amount),['Total',b.total]].map(([label,amount])=><div key={label}><dt>{label}</dt><dd>{money(amount)}</dd></div>)}</dl>
    <h4>Who paid</h4>{b.payments.map((p,i)=><div key={i}>{p.person||'Choose payer'} · {money(p.amount)}</div>)}
    <h4>Each person’s share</h4>{b.shares.map((p,i)=><div key={i}>{p.person} · {money(p.amount)}</div>)}
    <h4>Repayments before Smart Offset</h4><Transfers rows={b.transfers}/></section>;
}
function Ledger({balance:b,onPayments}){
  return <section><p>You owe <b>{money(b.totals.owe)}</b> · Owed to you <b>{money(b.totals.owed)}</b></p>
    <p>Awaiting their approval {money(b.totals.pendingOut)} · Awaiting your approval {money(b.totals.pendingIn)}</p>
    {b.reports?.map(report=><div key={report.id}><strong>{report.direction==='owe'?'You reported a payment to ':'Review payment from '}{report.person}</strong>
      {report.date&&<small>{new Date(report.date).toLocaleDateString()}</small>}
      {report.allocations.map((a,i)=><p key={i}>{a.title} · {money(a.amount)}</p>)}</div>)}
    {b.view==='Pending'&&b.totals.pendingIn>0&&<button onClick={onPayments}>Review incoming payments</button>}
    {b.groups.map((g,i)=><details key={i} open={b.view==='Pending'}><summary>{g.direction==='owe'?'To ':'From '}{g.person} · {money(g.payable)} payable · {money(g.pending)} pending</summary>
      {b.rows.filter(r=>r.personId===g.personId&&r.direction===g.direction).map(r=><p key={r.debtId}>{r.title} · {money(r.payable)} payable · {money(r.pending)} pending</p>)}</details>)}</section>;
}
export default function BillAssistant({offline,onEdit,onOpen,onRefresh,onPayments}){
  const [chat,setChat]=useState(null),[messages,setMessages]=useState([]),[text,setText]=useState(''),[error,setError]=useState(''),
    [busy,setBusy]=useState(false),[answers,setAnswers]=useState({}),[rec,setRec]=useState(false),[retry,setRetry]=useState(null);
  const audio=useRef(null),file=useRef(null),mounted=useRef(false),pending=useRef(false);
  const stop=()=>{audio.current?.controller.abort();audio.current=null;setRec(false);};
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;audio.current?.controller.abort();};},[]);
  useEffect(()=>{let active=true;if(!offline)request('/assistant/web').then(s=>{if(active)setChat(s);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};},[offline]);
  useEffect(()=>{const hide=()=>{if(document.hidden)stop();};document.addEventListener('visibilitychange',hide);return()=>document.removeEventListener('visibilitychange',hide);},[]);
  async function send(input,label,action='turn',messageId=id()){
    if(pending.current||offline)return;
    pending.current=true;setBusy(true);setError('');setRetry(null);
    try{
      const next=await request('/assistant/'+action,{method:'POST',headers:{'Content-Type':'application/vnd.paisay.assistant+json'},
        body:{conversationId:'web',messageId,input},signal:AbortSignal.timeout(120000)});
      if(!mounted.current)return;
      setMessages(m=>[...m,{label,reply:next.reply}].slice(-16));setChat(next);setAnswers({});setText('');
      if(next.publishedId||next.reportedId||next.draft)void onRefresh({sync:false}).catch(()=>{});
    }catch(e){if(mounted.current){setError(e.message);setRetry({input,label,action,messageId});}}
    finally{pending.current=false;if(mounted.current)setBusy(false);}
  }
  async function photo(f){
    if(!f)return;
    try{const blob=await prepareImage(f);await send({kind:'photo',consent:true,mime:blob.type,data:await clipBase64(blob)},'Receipt photo');}
    catch(e){setError(e.message);}
  }
  async function voice(){
    if(audio.current){
      if(!audio.current.recording){stop();return;}
      try{const blob=audio.current.recording.finish();stop();await send({kind:'audio',mime:blob.type,consent:true,data:await clipBase64(blob)},'Voice note');}
      catch(e){setError(e.message);}return;
    }
    const controller=new AbortController(),session={controller};audio.current=session;setRec(true);setError('');
    try{session.recording=await recordVoice(controller.signal,msg=>{stop();setError(msg);});}
    catch(e){if(!controller.signal.aborted){stop();setError(e.message);}}
  }
  const review=chat?.review,disabled=busy||offline||!chat;
  return <section className="bill-assistant" aria-label="Bill assistant"><header><h1>Bill assistant</h1>
    <p>Describe a split, check a balance, or report money you’ve sent.</p></header>
    {offline&&<p role="status">Connect to use chat. Manual bills are available from Home.</p>}
    <div className="assistant-tools">{['I owe','Owed to me','Outstanding','Pending'].map(label=><button key={label} disabled={disabled||rec} onClick={()=>send({kind:'text',text:label},label)}>{label}</button>)}</div>
    <div aria-live="polite">{messages.slice(0,-1).map((m,i)=><details key={i}><summary>{m.label}</summary><p>{m.reply}</p></details>)}
      {messages.length>0&&<small>{messages.at(-1).label}</small>}<p className="assistant-reply">{busy?'Working on your message…':chat?.reply}</p></div>
    {chat?.balance&&<Ledger balance={chat.balance} onPayments={onPayments}/>}
    {chat?.bills?.map(b=><button key={b.id} disabled={disabled} onClick={()=>b.status==='draft'?send({kind:'draft',id:b.id},b.title):onOpen(b.id)}>{b.title} · {b.status} · {b.id.slice(-6)}</button>)}
    {(review?.kind==='publish'||chat?.preview)&&<Split bill={review?.kind==='publish'?review.summary:chat.preview}/>}
    {review?.kind==='repayment'&&<section><h3>Payment to {review.summary.recipient} · {money(review.summary.amount)}</h3>
      {review.summary.allocations.filter(a=>a.amount).map(a=><p key={a.debtId}>{a.title} · {money(a.amount)}</p>)}</section>}
    {review&&<div className="assistant-tools"><button className="button primary" disabled={disabled||rec} onClick={()=>send({action:review.kind,token:review.token},review.kind==='publish'?'Send split':'Report payment','confirm')}>{review.kind==='publish'?'Confirm & send':'Confirm payment report'}</button>
      <button disabled={disabled||rec} onClick={()=>send({kind:'change'},'Make a change')}>Make a change</button></div>}
    {chat?.remaining&&<><h4>Original repayments</h4><Transfers rows={chat.original}/><h4>Remaining after Smart Offset</h4><Transfers rows={chat.remaining}/></>}
    {chat?.needs?.length>0&&<form onSubmit={e=>{e.preventDefault();send({kind:'answers',answers:Object.entries(answers).filter(([,v])=>v.trim()).map(([key,value])=>({key,value}))},'Clarification');}}>
      {chat.needs.map(n=><label key={n.key}>{n.label}{n.options?<select value={answers[n.key]||''} onChange={e=>setAnswers({...answers,[n.key]:e.target.value})}><option value="">Choose</option>{n.options.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>:
        <input value={answers[n.key]||''} inputMode={n.kind==='text'?'text':'decimal'} onChange={e=>setAnswers({...answers,[n.key]:e.target.value})}/>}</label>)}
      <button disabled={disabled||rec||!Object.values(answers).some(Boolean)}>Apply answers</button></form>}
    <form onSubmit={e=>{e.preventDefault();if(text.trim())send({kind:'text',text},text);}}>
      <label>Message<textarea rows={2} maxLength={4000} value={text} onChange={e=>setText(e.target.value)} placeholder="Sara and I shared two karahis…"/></label>
      <small>Messages, photos and voice notes go to OpenAI for processing.</small>
      <div className="assistant-tools"><button className="button primary" disabled={disabled||rec||!text.trim()}>Send</button>
        <button type="button" disabled={disabled||rec} onClick={()=>file.current?.click()}>Receipt photo</button>
        <button type="button" disabled={disabled&&!rec} onClick={voice}>{rec?'Finish & send voice note':'Record voice note'}</button>
        {rec&&<button type="button" onClick={stop}>Discard recording</button>}</div></form>
    <input ref={file} type="file" hidden accept="image/jpeg,image/png,image/webp" onChange={e=>{const f=e.target.files?.[0];e.target.value='';void photo(f);}}/>
    {error&&<div role="alert">{error} {retry&&<button disabled={disabled||rec} onClick={()=>send(retry.input,retry.label,retry.action,retry.messageId)}>Retry</button>}</div>}
    {chat?.draft&&<p>Private draft · <button onClick={()=>onEdit(chat.draft)}>Open {chat.draft.title} in editor</button></p>}
    <div className="assistant-tools">{[['preview','Review split'],['new','New bill'],['cancel','Cancel action']].map(([kind,label])=><button key={kind} disabled={disabled||rec} onClick={()=>send({kind},label)}>{label}</button>)}</div>
  </section>;
}
