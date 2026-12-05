import React,{useState} from 'react';
import {request} from './api.js';

export default function WhatsAppLink(){
  const [state,setState]=useState(null),[code,setCode]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function update(action){
    setBusy(true);setError('');
    try{
      if(action){
        const result=await request('/whatsapp/link',{method:'POST',body:{action,...action==='approve'?{attempt:state.pendingId}:action.endsWith('-reminders')?{attempt:state.reminderBinding}:{}}});
        setCode(result.code||'');
      }
      setState(await request('/whatsapp/link'));
    }catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <details className="profile-recovery" onToggle={e=>{if(e.currentTarget.open&&!state&&!busy)void update();}}>
    <summary>WhatsApp pilot</summary>
    {state?.linked?<><p>Linked number ending in <strong>{state.linked}</strong>.</p>
      <label><input type="checkbox" checked={state.remindersAllowed===true} disabled={busy} onChange={e=>update(e.target.checked?'allow-reminders':'stop-reminders')}/> Allow private WhatsApp payment reminders from the admin</label>
      {state.lastIssue&&<p role="status">{['token','rate'].includes(state.lastIssue)?'Replies are delayed. The pilot owner can check the WhatsApp connection.':'A reply could not be verified. Check the bill or payment in Paisay Dou before retrying.'}</p>}
      <button className="button" disabled={busy} onClick={()=>update('unlink')}>Unlink WhatsApp</button></>:
      <><p>Link your own approved test phone. Your messages, voice notes and receipt photos can go to OpenAI for processing.</p>
        {state?.pending?<><p>Approve only if this is your phone ending in <b>{state.pending}</b>.</p>
          <button className="button primary" disabled={busy} onClick={()=>update('approve')}>Approve this phone</button>
          <button className="button" disabled={busy} onClick={()=>update('unlink')}>Cancel link</button></>:
          <><button className="button" disabled={busy||!state} onClick={()=>update('issue')}>{code?'Replace code':'Generate link code'}</button>
            {code&&<p>Send <strong>LINK {code}</strong> to the linked Paisay Dou WhatsApp number from your WhatsApp. The code expires in 10 minutes.</p>}</>}
      </>}
    <button className="text-button" disabled={busy} onClick={()=>update()}>Refresh linking status</button>
    {error&&<p role="alert">{error}</p>}
  </details>;
}
