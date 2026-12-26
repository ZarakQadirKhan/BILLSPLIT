import React,{useEffect,useState} from 'react';
import {request} from './api.js';

export default function WhatsAppLink({required=false,onLinkChanged}={}){
  const [state,setState]=useState(null),[code,setCode]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function update(action){
    setBusy(true);setError('');
    try{
      let next;
      if(action){
        const result=await request('/whatsapp/link',{method:'POST',body:{action,...action==='approve'?{attempt:state.pendingId}:action.endsWith('-reminders')?{attempt:state.reminderBinding}:{}}});
        setCode(result.code||'');
        if(action!=='issue')next=result;
      }
      next??=await request('/whatsapp/link');
      setState(next);
      if((required&&next.linked)||action==='unlink')await onLinkChanged?.();
    }catch(e){setError(e.message);}finally{setBusy(false);}
  }
  useEffect(()=>{if(required)void update();},[required]);
  const contents=<>
    {required&&<p>Verify a WhatsApp number approved for Paisay Dou. If yours hasn’t been added yet, ask the organizer to add it. Payment reminders are optional.</p>}
    {state?.enabled===false&&<p role="status">WhatsApp linking is temporarily unavailable. Ask the organizer to check the connection, then refresh.</p>}
    {state?.linked?<><p>Linked number ending in <strong>{state.linked}</strong>.</p>
      <label className="whatsapp-reminders">
        <input type="checkbox" checked={state.remindersAllowed===true} disabled={busy} onChange={e=>update(e.target.checked?'allow-reminders':'stop-reminders')}/>
        <span>Allow private WhatsApp payment reminders and final verification warnings</span>
      </label>
      {state.lastIssue&&<p role="status">{['token','rate'].includes(state.lastIssue)?'Replies are delayed. The pilot owner can check the WhatsApp connection.':'A reply could not be verified. Check the bill or payment in Paisay Dou before retrying.'}</p>}
      <button className="button" disabled={busy} onClick={()=>update('unlink')}>Unlink WhatsApp</button></>:
      <><p>Your messages, voice notes and receipt photos can go to OpenAI for processing.</p>
        {state?.pending?<><p>Approve only if this is your phone ending in <b>{state.pending}</b>.</p>
          <button className="button primary" disabled={busy} onClick={()=>update('approve')}>Approve this phone</button>
          <button className="button" disabled={busy} onClick={()=>update('unlink')}>Cancel link</button></>:
          <><button className="button" disabled={busy||!state?.enabled} onClick={()=>update('issue')}>{code?'Replace code':'Generate link code'}</button>
            {code&&<p>Send <strong>LINK {code}</strong> in a private WhatsApp chat with the Paisay Dou number, using your own phone. The code expires in 10 minutes.</p>}</>}
      </>}
    <button className="text-button" disabled={busy} onClick={()=>update()}>Refresh linking status</button>
    {error&&<p role="alert">{error}</p>}
  </>;
  return required?contents:<details className="profile-recovery" onToggle={e=>{if(e.currentTarget.open&&!state&&!busy)void update();}}>
    <summary>WhatsApp pilot</summary>{contents}
  </details>;
}
