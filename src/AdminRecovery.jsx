import React,{useEffect,useRef,useState} from 'react';
import {Copy,KeyRound} from 'lucide-react';
import {request} from './api.js';

export default function AdminRecovery({person,path}){
  const [confirm,setConfirm]=useState(false);
  const [issued,setIssued]=useState(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const field=useRef(null);
  useEffect(()=>{
    if(!issued)return;
    const expire=()=>{setIssued(null);setMessage('Code expired.');};
    const timer=setTimeout(expire,Math.max(0,Date.parse(issued.expiresAt)-Date.now()));
    const hide=()=>{setIssued(null);setMessage('Code hidden.');};
    window.addEventListener('pagehide',hide);
    return ()=>{clearTimeout(timer);window.removeEventListener('pagehide',hide);};
  },[issued]);

  async function submit(){
    if(busy)return;
    setBusy(true);setMessage('');
    try{
      const result=await request(path+'/recovery-code',{
        method:issued?'DELETE':'POST',
        body:{accountId:person.id,issueId:issued?.issueId}
      });
      if(issued){setIssued(null);setMessage('Code revoked.');}
      else setIssued(result);
      setConfirm(false);
    }catch(error){
      if(error.status===409)setIssued(null);
      setMessage(error.message);
    }finally{setBusy(false);}
  }
  async function copy(){
    try{
      await navigator.clipboard.writeText(issued.recoveryCode);
      setMessage('Copied. Share privately with the account owner.');
    }catch{
      field.current?.focus();field.current?.select();
      setMessage('Code selected. Use your device’s Copy command.');
    }
  }
  return <section className="admin-recovery" aria-label="Account recovery">
    <h3><KeyRound size={19}/>Account recovery</h3>
    {issued?<><p>One use · Expires at {new Date(issued.expiresAt).toLocaleTimeString()}. You can’t view it again after leaving.</p>
      <textarea aria-label="Temporary recovery code" ref={field} readOnly spellCheck={false} autoComplete="off" rows={2}
        value={issued.recoveryCode} onFocus={e=>e.target.select()}/>
      <button className="button primary" disabled={busy} onClick={copy}><Copy size={17}/>Copy recovery code</button>
      <button className="button" disabled={busy} onClick={submit}>Revoke code</button>
    </>:confirm?<><p>Confirm you’ve verified the owner of <b>{person.name} {person.username&&'@'+person.username}</b>. This code grants full access and replaces any previous temporary code. The owner will be notified.</p>
      <button className="button primary" disabled={busy} onClick={submit}>{busy?'Generating…':'Confirm and generate'}</button>
      <button className="text-button" disabled={busy} onClick={()=>setConfirm(false)}>Cancel</button>
    </>:<><p>One sign-in within 15 minutes. The owner’s personal recovery code stays valid.</p>
      <button className="button primary" onClick={()=>{setMessage('');setConfirm(true);}}>Generate recovery code</button></>}
    {message&&<small role="status">{message}</small>}
  </section>;
}
