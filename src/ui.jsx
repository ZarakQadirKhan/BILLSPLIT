import {request as profileRequest} from './api.js';
import Appearance from './Appearance.jsx';
import React, { useEffect, useId, useRef, useState } from "react";
import {
  X,
  Receipt,
  Loader2,
  Plus,
  Copy,
  ShieldCheck,
  Wallet,
  ArrowRight,
} from "lucide-react";
import WhatsAppLink from "./WhatsAppLink.jsx";
import ProfilePhotoEditor from "./ProfilePhotoEditor.jsx";
import EmailSettings from "./EmailSettings.jsx";
import NumberInput from "./NumberInput.jsx";
export { NumberInput };
import { payableAmount, pendingAmount, remainingAmount } from '../shared/payments.js';
import { id } from '../shared/calculations.js';
import { normalizeUsername, normalizeEmail } from "../shared/identity.js";
import { money, toCents } from "../shared/calculations.js";
export const statuses = {
  assigned: "Unpaid",
  accepted: "Unpaid",
  disputed: "Unpaid · questioned",
  marked_paid: "Pending approval",
  confirmed: "Paid",
  settled: "Settled",
};
export const shortDate = (date) =>
  new Date(`${date}T12:00:00`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
  });
export { Avatar } from './Avatar.jsx';
export const Badge = ({ status }) => (
  <span className={`badge status-${status}`}>
    {statuses[status] ||
      (status === "cancelled" ? "Cancelled" : status === "draft" ? "Draft" : status === "published" ? "Open" : status)}
  </span>
);
export function Modal({ title, children, onClose, wide = false, className = "" }) {
  const ref = useRef();
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.showModal();
    return () => previous?.focus?.();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${wide ? "wide" : ""} ${className}`.trim()}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target !== ref.current) return;
        const {left, right, top, bottom} = ref.current.getBoundingClientRect();
        if (e.clientX < left || e.clientX >= right || e.clientY < top || e.clientY >= bottom) onClose();
      }}
    >
      <div className="modal-heading">
        <h2 id={titleId}>{title}</h2>
        <button
          className="icon-button"
          onClick={onClose}
          aria-label="Close dialog"
        >
          <X size={21} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function MoneyInput({ value, onChange, optional = false, ...props }) {
  return (
    <div className="money-input">
      <span>Rs</span>
      <NumberInput
        normalizeValue={text => text === "" && optional ? "" : toCents(text) / 100}
        inputMode="decimal"
        step="0.01"
        min={props.min ?? 0}
        value={value == null ? "" : value / 100}
        onChange={(e) =>
          onChange(
            e.target.value === "" && optional ? null : toCents(e.target.value),
          )
        }
        {...props}
      />
    </div>
  );
}
export function Empty({ icon: Icon = Receipt, title, text, children }) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon size={27} />
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
      {children}
    </div>
  );
}
export function Breakdown({ result, compact = false }) {
  return (
    <div className={`breakdown ${compact ? "compact" : ""}`}>
      <div>
        <span>Items subtotal</span>
        <span>{money(result.subtotal ?? result.items)}</span>
      </div>
      <div className="discount-line">
        <span>Discount</span>
        <span>−{money(result.discount)}</span>
      </div>
      <div>
        <span>Tax</span>
        <span>{result.taxMissing ? 'Entry required' : money(result.tax)}</span>
      </div>
      <div>
        <span>Fees & adjustments</span>
        <span>{money(result.fees)}</span>
      </div>
      <div className="total">
        <span>{result.taxMissing ? 'Total before tax' : compact ? "Your share" : "Final bill"}</span>
        <strong>{money(result.total)}</strong>
      </div>
    </div>
  );
}
function useAvailability(value) {
  const [result,setResult]=useState(null);
  const name=value.toLowerCase();
  const valid=/^[a-z0-9_]{3,24}$/.test(name);
  useEffect(()=>{
    setResult(null);
    if(!valid)return;
    const controller=new AbortController();
    const timer=setTimeout(async()=>{
      let status='unknown';
      const timeout=setTimeout(()=>controller.abort(),5000);
      try {
        const response=await fetch('/api/username-availability',{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({username:name}),signal:controller.signal,cache:'no-store'
        });
        if(response.ok){
          const {available}=await response.json();
          if(typeof available==='boolean')status=available?'free':'taken';
        }
      } catch { /* Registration still checks uniqueness. */ }
      finally{clearTimeout(timeout);}
      if(active)setResult({name,status});
    },400);
    let active=true;
    return ()=>{active=false;clearTimeout(timer);controller.abort();};
  },[valid,name]);
  return !valid?'invalid':result?.name===name?result.status:'checking';
}

export function Onboarding({ invite, onSubmit }) {
  const [name, setName] = useState(""),
    [username, setUsername] = useState(""),
    [email, setEmail] = useState(""),
    [code, setCode] = useState(""),
    [recover, setRecover] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    if (invite) setName(invite.name);
  }, [invite]);
  const availability=useAvailability(recover?'':username);
  const taken=availability==='taken';
  return (
    <section className="card welcome join-card">
      <div className="join-banner">
        <div aria-hidden="true"><Wallet size={30}/><b>$</b></div>
        <h1>{recover?'Welcome back.':invite?invite.invitedBy+' saved you a seat.':'Let’s split the bill.'}</h1>
        <p>{recover?'Enter your private code to restore your profile.':'Share a meal, split a ride or keep track of who owes what.'}</p>
      </div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            if(!recover&&taken)return;
            await onSubmit(
              name,
              recover ? code : null,
              recover ? null : normalizeUsername(username),
              recover || !email.trim() ? null : normalizeEmail(email),
            );
          } catch (e) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {recover ? (
          <label>
            Recovery code
            <textarea
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
              rows={3}
            />
          </label>
        ) : (
          <>
            <label>
              Your name
              <input
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Zarak"
                maxLength={60}
                required
              />
            </label>
            <label>
              Username
              <input
                value={username}
                onChange={(e) => {setUsername(e.target.value);setError("");}}
                aria-describedby="username-check"
                aria-invalid={taken}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="username"
                placeholder="e.g. zarak_khan"
                minLength={3}
                maxLength={24}
                pattern="[A-Za-z0-9_]{3,24}"
                required
              />
            </label>
            <small id="username-check" role="status" data-check={availability}>
              {{free:'@'+username.toLowerCase()+' is available',taken:'Already taken. Try another username.',
                checking:'Checking availability…',unknown:'We’ll check when you create your profile.',
                invalid:'Use 3–24 letters, numbers or underscores.'}[availability]}
            </small>
            <label>
              Email address (optional)
              <input
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                maxLength={254}
              />
            </label>
            <small>
              You can add and verify it later in Profile.
            </small>
          </>
        )}
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        <button className="button primary" disabled={busy||(!recover&&taken)} type="submit">
          {busy ? (
            <Loader2 className="spin" size={18} />
          ) : (
            <ArrowRight size={18} />
          )}{" "}
          {recover ? "Recover my profile" : "Create my profile"}
        </button>
      </form>
      <button
        className="text-button"
        onClick={() => {
          setRecover(!recover);
          setError("");
        }}
      >
        {recover
          ? "Create a new profile instead"
          : "Already joined? Use a recovery code"}
      </button>
      <div className="welcome-note">
        <ShieldCheck size={14} /> Payments stay between friends.
      </div>
      <a href="/privacy.html">Privacy policy</a>
    </section>
  );
}
export function NameModal({ title, label, button, onSubmit, onClose,initialName='',maxLength=60 }) {
  const [name, setName] = useState(initialName),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await onSubmit(name);
          } catch (e) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          {label}
          <input
            autoFocus
            maxLength={maxLength}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            placeholder="e.g. Ali"
          />
        </label>
        {error && <p className="inline-error">{error}</p>}
        <button className="button primary full" disabled={busy}>
          {busy ? <Loader2 className="spin" size={17} /> : <Plus size={17} />}{" "}
          {button}
        </button>
      </form>
    </Modal>
  );
}
export function Profile({ user, emailDelivery, onClose, onSave, onRecovery, onUpdated }) {
  const originalName = useRef(user.name);
  const originalUsername = useRef(user.username || "");
  const [name, setName] = useState(user.name),
    [username, setUsername] = useState(user.username || ""),
    [email, setEmail] = useState(user.email || ""),
    [emailNotifications, setEmailNotifications] = useState(
      user.emailNotifications !== false,
    ),
    [paymentDetails, setPaymentDetails] = useState(user.paymentDetails),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <Modal title="Your profile" onClose={onClose}>
      <Appearance/>
      <details className="optional-fields">
        <summary>Remembered names</summary>
        <p>When you resolve an uncertain spelling, Paisay Dou can remember your choice for voice bills and WhatsApp. Clearing these choices keeps your friends, guests and bills.</p>
        <button type="button" className="button" disabled={busy} onClick={async()=>{
          if(!window.confirm('Forget all saved name matches?'))return;
          setBusy(true);
          try{await profileRequest('/participant-aliases',{method:'DELETE'});setError('');window.alert('Saved name matches cleared.');}
          catch(e){setError(e.message);}finally{setBusy(false);}
        }}>Forget name matches</button>
      </details>
      <ProfilePhotoEditor person={user} path="/profile/photo" onSaved={()=>onUpdated?.()}/>
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await onSave({
              ...(name !== originalName.current ? {name} : {}),
              ...(username !== originalUsername.current ? {username: normalizeUsername(username)} : {}),
              email: email ? normalizeEmail(email) : "",
              emailNotifications,
              paymentDetails,
            });
          } catch (e) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Your name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={60}
          />
        </label>
        <label>
          Username
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="username"
            minLength={3}
            maxLength={24}
            pattern="[A-Za-z0-9_]{3,24}"
            required
          />
        </label>
        <small>
          Your username identifies you; your private recovery code restores
          account access.
        </small>
        <label>
          Email address
          <input
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            maxLength={254}
          />
        </label>
        <label className="email-checkbox">
          <input
            type="checkbox"
            checked={emailNotifications}
            onChange={(e) => setEmailNotifications(e.target.checked)}
          />{" "}
          Email me about bills and payments
        </label>
        <label>
          Where should friends pay you? (optional)
          <textarea
            placeholder={
              "Account title: Ali Khan\nBank / JazzCash / EasyPaisa\nIBAN or account number\nAny transfer instructions"
            }
            rows={5}
            value={paymentDetails}
            onChange={(e) => setPaymentDetails(e.target.value)}
            maxLength={1000}
          />
        </label>
        <small>
          Visible to your friends and people on your shared bills. Transfers
          happen outside this app.
        </small>
        {error && <p className="inline-error">{error}</p>}
        <button className="button primary" disabled={busy}>
          Save profile
        </button>
      </form>
      {user.whatsAppPilot&&<WhatsAppLink onLinkChanged={onUpdated}/>}
      <EmailSettings user={user} delivery={emailDelivery} onUpdated={onUpdated} />
      <a href="/privacy.html">Privacy policy and data deletion</a>
      <div className="profile-recovery">
        <h3>Moving to another device?</h3>
        <p className="muted">
          Create a recovery code to access this same profile.
        </p>
        <button className="button" onClick={onRecovery}>
          Create new recovery code
        </button>
      </div>
    </Modal>
  );
}
export function PaymentModal({ modal, person, bills=[], onClose, onSubmit, onCopy }) {
  const [reference, setReference] = useState(''), [note, setNote] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const reopen=modal.action==='reopen';
  const paid = modal.action === 'paid', received = modal.action === 'received', confirm = modal.action === 'confirm', recording = paid || received;
  const candidates=modal.debt.debts||[modal.debt];
  const [selected,setSelected]=useState(()=>candidates.map(d=>d.id));
  const [requestId]=useState(id);
  const maximum=candidates.filter(d=>selected.includes(d.id)).reduce((sum,d)=>sum+payableAmount(d),0);
  const [amountCents,setAmount]=useState(()=>recording?maximum:modal.debt.repaymentId?modal.debt.amount:modal.action==='dispute'?remainingAmount(modal.debt):pendingAmount(modal.debt));
  const other = person(confirm || received || reopen || modal.action==='reject' ? modal.debt.debtor_id : modal.debt.creditor_id);
  const payingGuest=paid&&other.guest;
  if(paid&&busy)return <Modal title="Reporting payment" onClose={()=>{}}>
    <p role="status">Recording {money(amountCents)} for {other.name}…</p>
    <small>You only need to tap once.</small>
  </Modal>;
  return <Modal title={received ? 'Record payment from ' + other.name : paid ? 'Pay ' + other.name : confirm ? 'Confirm payment received' : modal.action === 'dispute' ? 'Question this share' : 'Payment not received'} onClose={() => !busy && onClose()}>
    {reopen&&<p className="notice">This payment was automatically confirmed. Reopening restores the reported amount across all listed bills. Explain what happened so the payer can check.</p>}
    {recording&&<small className="muted">Selected balance still to pay</small>}
    <div className="payment-amount">{money(recording?maximum:amountCents)}</div>
    {recording&&candidates.length>1&&<fieldset className="payment-selection"><legend>Which bills does this transfer cover?</legend>{candidates.map(d=><label className="checkbox-label" key={d.id}><input type="checkbox" checked={selected.includes(d.id)} onChange={()=>{const next=selected.includes(d.id)?selected.filter(x=>x!==d.id):[...selected,d.id];setSelected(next);setAmount(candidates.filter(x=>next.includes(x.id)).reduce((sum,x)=>sum+payableAmount(x),0));}}/>{d.billTitle||'Shared bill'} · {money(payableAmount(d))}</label>)}<small>Partial amounts cover selected bills in the order listed.</small></fieldset>}
    {received && other.guest && <p>Record how much {other.name} paid {person(modal.debt.creditor_id).name} outside the app.</p>}
    {received && !other.guest && <p className="muted">Confirm only money you have received from {other.name}. This immediately updates both balances; no further approval is needed. Amounts already awaiting approval are separate—use Confirm received for those.</p>}
    {confirm && <><p className="muted">{other.name} says they paid you. Check your bank, wallet or cash before confirming. Both of you will then see this as paid.</p>{modal.debt.reference && <p className="muted">Their reference: {modal.debt.reference}</p>}</>}
    {!recording && !confirm && <p className="muted">Explain what needs checking. The other person will see your note.</p>}
    <form onSubmit={async e => { e.preventDefault(); if (busy) return; if(recording&&(!Number.isSafeInteger(amountCents)||amountCents<=0||amountCents>maximum)){setError('Enter an amount greater than zero, up to the selected balance.');return;} setBusy(true); setError(''); try { await onSubmit({ reference, note, amountCents, debtIds:candidates.filter(d=>selected.includes(d.id)).map(d=>d.id), requestId }); } catch(e) { setError(e.message); } finally { setBusy(false); } }}>
      {recording&&<label>{received?(other.guest?"Amount received":"How much did you receive?"):"How much did you actually pay?"}<MoneyInput aria-label={received?"Amount received":"Amount you paid"} value={amountCents} onChange={setAmount}/><small>{received?"You can record a partial payment.":"You can pay part of the balance."} {money(Math.max(0,maximum-amountCents))} will still need payment; {money(amountCents)} {received||payingGuest?"will be marked paid immediately.":"will await confirmation."}</small></label>}
      {payingGuest ? <p className="muted">Pay {other.name} outside Paisay Dou, then record the amount here.</p> : paid && <div className="payment-destination"><p className="muted">Transfer outside this app using these details.</p><pre>{other.paymentDetails || 'Ask ' + other.name + ' for their payment details.'}</pre>{other.paymentDetails && onCopy && <button type="button" className="button" onClick={() => onCopy(other.paymentDetails)}><Copy size={16}/> Copy payment details</button>}<p className="muted">Once paid, tap below. {other.name} can review your report. Eligible reports automatically confirm after seven days unless rejected.</p></div>}
      {confirm&&modal.debt.allocations?.length>1&&<p className="notice">This confirms one transfer covering {modal.debt.allocations.length} bill shares. Check the full transfer amount before approving.</p>}
      {!paid&&modal.debt.allocations&&<div className="payment-allocation-list">{modal.debt.allocations.map(a=><p key={a.debtId}><span>{bills.find(b=>b.id===a.billId)?.title||'Shared bill'}</span><strong>{money(a.amount)}</strong></p>)}</div>}
      {recording ? <details className="optional-fields"><summary>{other.guest?"Add a note (optional)":"Add a transfer reference (optional)"}</summary><label>{other.guest?"Payment note":"Transfer reference"}<input value={other.guest?note:reference} onChange={e => (other.guest?setNote:setReference)(e.target.value)} maxLength={other.guest?500:200} placeholder={other.guest?"e.g. Cash after dinner":"Transaction ID or bank reference"}/></label></details> : !confirm && <label>Your note<textarea rows={3} value={note} onChange={e => setNote(e.target.value)} maxLength={500} required/></label>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      <button className="button primary full" disabled={busy}>{busy ? 'Saving…' : received ? (other.guest?'Mark as paid':'Mark as paid — I received this amount') : payingGuest ? 'I’ve paid — record payment' : paid ? 'I’ve paid — notify ' + other.name : confirm ? 'Yes, I received the money' : reopen ? 'Reopen payment' : 'Send note'}</button>
      {paid && <p className="footnote">This button records your payment. It does not transfer money.</p>}
    </form>
  </Modal>;
}
