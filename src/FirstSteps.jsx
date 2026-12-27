import React,{useRef,useState} from 'react';
import {Camera,Check,ChevronRight,Copy,Mic,Receipt,ScanLine,UserPlus} from 'lucide-react';
import {Modal} from './ui.jsx';
import FindFriends from './FriendRequests.jsx';
import ProfilePhotoEditor from './ProfilePhotoEditor.jsx';
import {newBill,calculate,money} from '../shared/calculations.js';
import './first-steps.css';

export function SaveCode({code,onDone,signup}){
  const field=useRef(null);
  const [saved,setSaved]=useState(false);
  const [notice,setNotice]=useState('');
  async function copy(){
    try{
      await navigator.clipboard.writeText(code);
      setNotice('Copied. Paste it into your password manager now.');
    }catch{
      field.current?.focus();
      field.current?.select();
      setNotice('Select the code and copy it manually.');
    }
  }
  function finish(){
    if(saved)onDone();
    else setNotice('Save the code and tick the box before closing.');
  }
  return <Modal title="Keep your recovery code safe" className="first-steps" onClose={finish}>
    <p>This code opens your account on another device. Save it in a password manager and keep it private.</p>
    {!signup&&<p>Your previous code no longer works.</p>}
    <textarea ref={field} aria-label="Recovery code" readOnly spellCheck={false} autoComplete="off" rows={3} value={code} onFocus={e=>e.target.select()}/>
    <button className="button full" onClick={copy}><Copy size={17}/>Copy recovery code</button>
    <small role="status">{notice}</small>
    <label className="code-saved"><input type="checkbox" checked={saved} onChange={e=>{setSaved(e.target.checked);setNotice('');}}/>I’ve saved my code somewhere safe</label>
    <button className="button primary full" disabled={!saved} onClick={finish}>{signup?'Continue':'Done'}</button>
  </Modal>;
}

function Practice({back,start}){
  const [stage,setStage]=useState(0);
  const [shared,setShared]=useState(null);
  const bill=newBill('me');
  bill.participants.push('friend');
  bill.tax={...bill.tax,amountCents:10000,confirmed:true};
  bill.items=[{id:'pizza',name:'Pizza',quantity:1,unitPriceCents:90000,
    allocations:shared?[{personId:'me',quantity:.5},{personId:'friend',quantity:.5}]:[{personId:'friend',quantity:1}]}];
  const result=calculate(bill);
  const due=money(result.transfers[0].amount);
  return <Modal title="Try a practice bill" className="first-steps" onClose={back}>
    <small>Step {stage+1} of 3 · Practice only. Nothing is saved or sent.</small>
    {stage===0&&<>
      <p>Start with a receipt photo or enter your items manually. After a scan, check each price and enter the tax, even if it’s zero.</p>
      <button className="button primary full" onClick={()=>setStage(1)}><ScanLine size={20}/>Scan sample receipt</button>
    </>}
    {stage>0&&<div className="practice-receipt">
      <span>Pizza <b>Rs 900</b></span><span>Tax <b>Rs 100</b></span><span>Total <b>{money(result.total)}</b></span>
    </div>}
    {stage===1&&<>
      <p>You paid for dinner. Who had the pizza?</p>
      <div className="practice-choice">{['Sam only','Both of us'].map((label,i)=>
        <button key={label} className="button" aria-pressed={shared===!!i} onClick={()=>setShared(!!i)}>{label}</button>)}</div>
      <p aria-live="polite">{shared===null?'Choose a split to see who owes what.':'Sam owes you '+due+' including tax.'}</p>
      <button className="button primary full" disabled={shared===null} onClick={()=>setStage(2)}>Review split</button>
    </>}
    {stage===2&&<>
      <p>Your share is {money(result.shares.me.total)}. <strong>Sam owes you {due}.</strong></p>
      <p>On a real bill, review the split and send it. Sam pays you outside the app, then taps <b>I’ve paid</b>. Check that the money arrived before confirming in Pending.</p>
      <button className="button primary full" onClick={start}>Start a real bill</button>
    </>}
    {stage>0&&<button className="text-button" onClick={()=>setStage(stage-1)}>Back</button>}
    <button className="text-button" onClick={back}>Back to setup</button>
  </Modal>;
}

export default function FirstSteps({state,offline,refresh,close,start}){
  const [step,setStep]=useState('menu');
  const [tried,setTried]=useState(false);
  const {user,people,friendRequests=[]}=state;
  const back=()=>setStep('menu');
  if(step==='friend')return <FindFriends visiblePeople={people} userId={user.id} requests={friendRequests} onChanged={refresh} onClose={back}/>;
  if(step==='photo')return <Modal title="Add a profile picture" className="first-steps" onClose={back}>
    <p>Choose a photo and adjust the crop so friends can recognize you.</p>
    <ProfilePhotoEditor person={user} path="/profile/photo" onSaved={async()=>{await refresh();back();}}/>
    <button className="text-button" onClick={back}>Back to setup</button>
  </Modal>;
  if(step==='practice')return <Practice back={back} start={start}/>;
  if(step==='voice')return <Modal title="Speak a bill" className="first-steps" onClose={back}>
    <p>On Home, tap the mic to review voice processing. If you agree, hold it while speaking Urdu, English or both. Release to prepare your draft.</p>
    <blockquote>“Dinner with Sam. We shared a pizza for 900 rupees. Tax was 100. I paid.”</blockquote>
    <p>Recordings go to OpenAI for processing. Check names and shares before sending. You can always type instead.</p>
    <button className="button primary full" onClick={close}>Go to Home</button>
    <button className="text-button" onClick={back}>Back to setup</button>
  </Modal>;
  const sent=friendRequests.some(r=>r.sender_id===user.id);
  const options=[
    ['friend',UserPlus,'Add your first friend',sent?'Request sent':'Search by name or @username',sent],
    ['photo',Camera,'Profile picture',user.photoVersion?'Picture saved':'Help friends recognize you',user.photoVersion],
    ['practice',Receipt,'Try a practice bill','Scan, split and review a sample'],
    ['voice',Mic,'Speak a bill','See a voice example',tried]
  ];
  return <Modal title="Make it yours" className="first-steps" onClose={close}>
    <p>Welcome, {user.name}! Pick anything to try, or head straight to Home.</p>
    {options.map(([key,Icon,title,detail,done])=>
      <button className="setup-option" key={key} disabled={offline&&['friend','photo'].includes(key)}
        onClick={()=>{if(key==='voice')setTried(true);setStep(key);}}>
        <Icon/><span>{title}<small>{detail}</small></span>{done?<Check/>:<ChevronRight/>}
      </button>)}
    {offline&&<small>Connect to add friends or upload a picture.</small>}
    <button className="button primary full" onClick={close}>Skip to Home</button>
  </Modal>;
}
