import {createPortal} from 'react-dom';
import {ParticipantName} from './Avatar.jsx';
import './editor-layout.css';
import {nextAssignment} from './workflow.js';
import {receiptHints,mealGroups,receiptRounding,checkTaxBasis} from '../shared/receipt-checks.js';
import {scannedPart,receiptChoices,paymentCharges,footerChanges} from '../shared/receipt-groups.js';
import BillCompletion from './BillCompletion.jsx';
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Plus,
  Trash2,
  ScanLine,
  Upload,
  Check,
  AlertCircle,
  Loader2,
  Save,
  Send,
  Equal,
  X,
  ImageIcon,
  Receipt,
} from "lucide-react";
import { collectionIssue } from "../shared/allocations.js";
import { calculate, id, money, validateBill } from "../shared/calculations.js";
import { parseReceipt } from "../shared/parser.js";
import { request, prepareImage } from "./api.js";
import { extractReceipt } from "./receipt-scan.js";
import { Avatar, Breakdown, MoneyInput, NumberInput, Empty, Modal } from "./ui.jsx";
import ItemAssignments from "./ItemAssignments.jsx";
import { PayerPicker, TransferSummary, receiversReady } from "./Payers.jsx";
import { assignedQuantity, equalAllocations } from "../shared/allocations.js";
import { useDraftAutosave } from './drafts.js';
import {printedDiner} from '../shared/receipt-schema.js';
import {resolveParticipant} from '../shared/guests.js';
import ExpenseParticipants from './ExpenseParticipants.jsx';
import VoiceReview from './VoiceReview.jsx';
import ReceiptQuestions from './ReceiptQuestions.jsx';

import {separateServings} from '../shared/servings.js';
import './tax-entry.css';

function BillDock({host,children}) {
  return host ? createPortal(children,host) : children;
}

export default function BillEditor({
  dockHost,
  initial,
  people, onAddGuest,
  user,
  onProfile,
  onClose,
  onSaved,
  notify,
  outings = [],
  initialVoice, onAddMoreVoice, onPersist, flushRef, offline=false, onScanConsent, scanConsentOpen,
}) {
  const [bill, setBill] = useState(() => structuredClone(initial)),
    [step, setStep] = useState(initial.claimCode?"split":"review"),
    [invite,setInvite]=useState(false),
    [entryMode, setEntryMode] = useState(initial.entryMode || "scan"),
    [waitingForScan,setWaitingForScan] = useState(initial.entryMode === "scan" && initial.waitingForScan === true),
    [image, setImage] = useState(""),
    [raw, setRaw] = useState(""),
    [scanMode, setScanMode] = useState("ai"),
    [scanSource, setScanSource] = useState(""),
    [awaitingConsent, setAwaitingConsent] = useState(false),
    [warnings, setWarnings] = useState([]),
    [error, setError] = useState(""),
    [progress, setProgress] = useState(null),
    [busy, setBusy] = useState(false);
  const [review,setReview]=useState(initialVoice?.review);
  const [onlyUnassigned,setOnlyUnassigned]=useState(false);
  const undoAssignments=useRef(null);
  const taxSection=useRef(null);
  const editorTargets=useRef({});
  const addedItem=useRef(null);
  const [jump,setJump]=useState(null);
  useEffect(()=>{
    const target=jump && editorTargets.current[jump];
    if(!target)return;
    target.scrollIntoView?.({block:"center",behavior:"smooth"});
    target.focus({preventScroll:true});
    setJump(null);
  },[jump,step]);
  const [focusTax,setFocusTax]=useState(0);
  useEffect(()=>{
    if(!focusTax || step!=="review")return;
    taxSection.current?.scrollIntoView?.({block:"center",behavior:"smooth"});
    taxSection.current?.querySelector('input')?.focus({preventScroll:true});
  },[focusTax,step]);

  const draft=useMemo(()=>({...bill,entryMode,waitingForScan}),[bill,entryMode,waitingForScan]);
  const autosave=useDraftAutosave(user.id,draft,{prepared:!!initialVoice&&!initialVoice.review});
  useEffect(()=>{if(flushRef){flushRef.current=autosave.flush;return ()=>{flushRef.current=null;};}});
  const leave = async () => {
    try { await autosave.flush(); onClose(); }
    catch { setError('Could not save this draft. Free device storage and try again.'); }
  };
  const fileRef = useRef(),
    consentResolver = useRef(),
    result = calculate(bill),
    participants = people.filter((p) => bill.participants.includes(p.id));
  let validationError = "";
  try { validateBill(bill); } catch (e) { validationError = e.message; }
  const change = (patch) => setBill((current) => ({ ...current, ...patch }));
  const [partIndex,selectPart]=useState(0),[scanCount,setScanCount]=useState(1);
  const active=Math.min(partIndex,(bill.receipts?.length||1)-1);
  const chargeBill=bill.receipts?{...bill,...bill.receipts[active]}:bill;
  const chargeResult=result.parts?.[active]||result;
  const editCharge=patch=>{
    const review=chargeBill.receiptReview;
    if(!patch.receiptReview && Number.isInteger(review?.selectedOption)){
      const choice=review.options[review.selectedOption];
      if(patch.tax || Object.hasOwn(patch,'receiptTotalCents') ||
        (patch.discount && (choice.discountCents!=null || choice.discountRate!=null)) ||
        (Object.hasOwn(patch,'adjustmentCents') && choice.roundingCents!=null))
        patch={...patch,receiptReview:{...review,selectedOption:'manual'}};
    }
    if(bill.receipts)change({receipts:bill.receipts.map((p,i)=>i===active?{...p,...patch}:p)});
    else change(patch);
  };
  const [footer,setFooter]=useState(null);
  const groups=useMemo(()=>mealGroups(bill.items),[bill.items]);
  const hints=bill.receipts?[]:receiptHints(bill,result,bill.discount.amountCents);
  const rounding=receiptRounding(chargeBill,chargeResult);
  const confirmRounding=rounding&&<button className="button full" type="button" onClick={()=>editCharge(rounding)}>Confirm rounding to {money(chargeBill.receiptTotalCents)}</button>;
  const choices=chargeBill.receiptReview?.options||[];
  const enterTax = () => { if(result.parts)selectPart(Math.max(0,result.parts.findIndex(r=>r.taxMissing))); setStep("review"); setFocusTax(n=>n+1); };
  function scrollToStart(){
    dockHost?.parentElement.querySelector('main')?.scrollTo?.({top:0,behavior:'instant'});
    window.scrollTo?.({top:0,behavior:'instant'});
  }
  const nextStep = () => {
    if(result.taxMissing){enterTax();return;}
    setStep("split");scrollToStart();
  };
  const unfinished=bill.items.filter(item=>Math.abs(item.quantity-assignedQuantity(item))>0.000001);
  const canSend=!validationError && result.complete && receiversReady(result,people);
  function jumpTo(target,screen=step){
    setStep(screen);
    setJump(target);
  }
  const collecting=invite&&step==='split';
  const inviteIssue=offline?'Connect to invite friends.':
    !participants.some(p=>p.id!==user.id&&p.claimed)?'Choose at least one registered friend.':
    !unfinished.length?'Leave some items unassigned for friends.':
    collectionIssue(bill,result);
  const startCollection=collecting&&<button className="button primary"
    disabled={busy||!!progress||!!inviteIssue||!!validationError||!autosave.canSave}
    onClick={()=>save(false,true)}>{busy?'Starting…':'Invite friends'} <Send size={16}/></button>;
  const nextAction=collecting?null:result.taxMissing ? {label:'Enter tax',run:enterTax}
    : step==='split' && unfinished.length && participants.length
      ? {label:`Assign ${unfinished.length} remaining ${unfinished.length===1?'item':'items'}`,run:()=>jumpTo(unfinished[0].id)}
      : step==='split' && (unfinished.length || !participants.length)
        ? {label:'Choose people',run:()=>jumpTo('participants')}
        : step==='split' && (result.paymentDifference || !receiversReady(result,people))
          ? {label:'Check who paid',run:()=>jumpTo('payers')}
          : step==='split' && result.receiptDifference
            ? {label:'Check receipt total',run:()=>jumpTo('receiptTotal','review')}
            : step==='split' && !canSend ? {label:'Check bill details',run:()=>jumpTo('billDetails','review')} : null;
  const reviewSend=()=>{
    setError('');
    setStep('sendReview');
    scrollToStart();
  };
  const separate = item => {
    if (item.allocations.length && !window.confirm('Separate these servings? You’ll choose who shared each one again. The total stays the same.')) return;
    try { const items = separateServings(bill.items, item.id); undoAssignments.current = null; change({ items }); }
    catch (e) { setError(e.message); }
  };
  const finishConsent = (choice) => {
    onScanConsent?.(false);
    setAwaitingConsent(false);
    consentResolver.current?.(choice);
    consentResolver.current = null;
  };
  useEffect(() => {
    if (awaitingConsent && scanConsentOpen===false) {
      consentResolver.current?.(null);
      consentResolver.current=null;
      setAwaitingConsent(false);
    }
  },[awaitingConsent,scanConsentOpen]);
  useEffect(() => () => consentResolver.current?.(null), []);
  const changeItem = (itemId, patch) =>
    setBill((current) => {
      const old=current.items.find(i=>i.id===itemId),resolved=typeof patch==='function'?patch(old):patch;
      const relevant={name:['name'],price:['unitPriceCents','lineTotalCents'],quantity:['quantity'],assignment:['allocations']};
      if(old.voiceQuestion && relevant[old.voiceField]?.some(k=>Object.hasOwn(resolved,k))){
        resolved.voiceQuestion=null;resolved.voiceField=null;
      }
      if(resolved.allocations)undoAssignments.current=Object.fromEntries(current.items.map(i=>[i.id,structuredClone(i.allocations)]));
      if(Object.hasOwn(resolved,'unitPriceCents')||Object.hasOwn(resolved,'lineTotalCents')&&resolved.lineTotalCents!=null)resolved.priceMissing=false;
      return ({
      ...current,
      items: current.items.map((item) =>
        item.id === itemId
          ? { ...item, ...resolved }
          : item,
      ),
    });});
  useEffect(
    () => () => {
      if (image) URL.revokeObjectURL(image);
    },
    [image],
  );
  const applyParsed = (parsed,receipts) => {
    if (!parsed.items?.length) {
      setError('No items were found. Try another receipt or choose manual entry.');
      return false;
    }
    selectPart(0);
    setWaitingForScan(false);
    setError('');
    const part=scannedPart(parsed,0);
    const options=receiptChoices(parsed);
    setFooter(null);
    const items=parsed.items.map(item=>{
      const name=printedDiner(item,receipts?.[item.receiptIndex]?.title??parsed.title);
      if(!name)return item;
      const match=resolveParticipant(name,people);
      if(match.id)return {...item,allocations:[{personId:match.id,quantity:item.quantity}]};
      return {...item,voiceField:'assignment',voiceQuestion:'Printed for '+name+'. Choose a participant or add a guest.'};
    });
    setWarnings([...parsed.warnings,...items.every(i=>!printedDiner(i,parsed.title))?['Who shared this bill? Choose the people and assign their items.']:[]]);
    setBill((current) => ({
      ...current,
      ...part, receipts, title: current.title || (receipts?"Combined receipts":parsed.title||""),
      paidBy: !current.items.length&&!current.payments&&current.paidBy===user.id?'':current.paidBy,
      items,
      participants:[...new Set([...current.participants,...items.flatMap(i=>i.allocations.map(a=>a.personId))])],
      receiptReview: receipts?undefined:{cropped:!!parsed.cropped,options, selectedOption:options.length?null:'manual',needsTotal:false},
      tax:{...part.tax,confirmed:!!receipts || (!parsed.cropped && !options.length && (parsed.charges.taxCents!=null || parsed.charges.taxRate!=null))},
    }));
    return true;
  };
  const applyText = (text) => {
    if (applyParsed(parseReceipt(text))) setScanSource("Ready to review");
  };
  const upload = async (selection, totalsOnly=false) => {
    const files=Array.from(selection||[]),file=files[0];
    if(files.length>6){setError("Select up to six receipts at once.");return;}
    setScanCount(files.length);
    if(offline){setError('Connect to scan a receipt. Manual bills work offline.');return;}
    if (!file || progress) return;
    if (
      !totalsOnly && bill.items.length &&
      !window.confirm(
        "Scan a new receipt and replace the current items and charges?",
      )
    )
      return;
    setError("");
    // Checkpoint existing edits when a photo is submitted. The image stays transient.
    void autosave.flush().catch(()=>{});
    if(!totalsOnly)setScanSource("");
    setProgress({ status: "Preparing your receipt", progress: 0 });
    try {
      let blob,first=0;
      while(first<files.length){
        try{blob=await prepareImage(files[first]);break;}
        catch(e){if(files.length===1)throw e;first++;}
      }
      if(!blob)throw Error('No supported receipt photos found.');
      setImage(URL.createObjectURL(blob));
      const useAI =
        scanMode === "ai"
          ? await new Promise((resolve) => {
              consentResolver.current = resolve;
              onScanConsent?.(true);
              setAwaitingConsent(true);
            })
          : false;
      if (useAI === null) {
        if(!totalsOnly)setEntryMode("choose");
        return;
      }
      const scans=[],warnings=files.slice(0,first).map((_,i)=>'Photo '+(i+1)+' skipped. Could not open the image.');
      for(const [index,photo] of files.entries()){
        try {
          if(index<first)continue;
          const input=index===first?blob:await prepareImage(photo);
          const extraction=await extractReceipt(input,update=>setProgress({status:'Scanning receipt '+(index+1)+' of '+files.length,progress:update.progress}),{useAI,footerOnly:totalsOnly,localPhoto:photo.size<=2*1024*1024?photo:input});
          if(totalsOnly){
            const patch=footerChanges(extraction.parsed);
            if(!Object.keys(patch).length) throw Error('No totals found. Try another photo or enter the charges below.');
            setFooter({index:active,patch,cropped:!!extraction.parsed.cropped});
            return;
          }
          if(!extraction.parsed?.items?.length)throw Error('No items found.');
          if(extraction.source==="ocr") extraction.parsed=checkTaxBasis({...extraction.parsed,paymentOptions:extraction.parsed.paymentOptions||[]});
          scans.push(extraction);
          for(const warning of extraction.parsed.warnings||[])warnings.push('Photo '+(index+1)+': '+warning);
        }catch(error){
          if(files.length===1)throw error;
          warnings.push('Photo '+(index+1)+' skipped. '+error.message);
        }
      }
      if(!scans.length)throw Error(warnings.at(-1)||'No receipts could be read.');
      if(files.length===1){
        setRaw(scans[0].text);
        if(!applyParsed(scans[0].parsed))return;
      }else{
        setRaw('');
        const parts=scans.map(({parsed},i)=>({...scannedPart(parsed,i),
          receiptReview:{cropped:!!parsed.cropped,options:receiptChoices(parsed),selectedOption:null,needsTotal:false}}));
        const items=scans.flatMap(({parsed},receiptIndex)=>parsed.items.map(item=>({...item,receiptIndex,id:id()})));
        applyParsed({items,warnings,charges:{}},parts);
        if(scans.length!==files.length)setError('Only '+scans.length+' of '+files.length+' photos were read. Check skipped photos below before continuing.');
      }
      setScanSource("Ready to review");
      notify("Review the items, tax and totals before sending.");
    } catch (e) {
      setError(
        `Receipt scan: ${e.message} You can still enter or correct the items manually.`,
      );
    } finally {
      setProgress(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };
  const addItem = () => {
    const itemId = id();
    addedItem.current = itemId;
    change({
      items: [
        ...bill.items,
        {
          id: itemId,
          ...(bill.receipts?{receiptIndex:active}:{}),
          name: "",
          quantity: 1,
          unitPriceCents: 0,
          lineTotalCents: null,
          eligible: true,
          allocations: [],
        },
      ],
    });
  };
  const toggleParticipant = (personId) => {
    if (bill.participants.includes(personId)) {
      if (bill.calculationVersion !== 2 && result.payments.some(p => p.personId === personId)) return;
      change({
        participants: bill.participants.filter((p) => p !== personId),
        items: bill.items.map((item) => ({
          ...item,
          allocations: item.allocations.filter((a) => a.personId !== personId),
        })),
      });
    } else change({ participants: [...bill.participants, personId] });
  };
  const save = async (publish,collect=false) => {
    if (busy || (publish ? !canSend : !autosave.canSave)) return;
    setBusy(true);
    setError("");
    try {
      if(onPersist){
        if(publish)validateBill(bill);else await autosave.flush();
        const saved=await onPersist({...bill,_localDraftId:autosave.draftId},publish,collect);
        if(publish||!saved._local)await autosave.clear();
        await onSaved(saved);return;
      }
      validateBill(bill);
      let saved = await request(bill.id ? `/bills/${bill.id}` : "/bills", {
        method: bill.id ? "PUT" : "POST",
        body: { bill, version: bill.version,collect },
      });
      setBill(saved);
      if (publish)
        saved = await request(`/bills/${saved.id}/publish`, {
          method: "POST",
          body: { version: saved.version },
        });
      await autosave.clear();
      await onSaved(saved);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const scanControls = <>
                <details className="optional-fields"><summary>Scan privacy</summary><label className="checkbox-label"><input type="checkbox" checked={scanMode==='private'} disabled={!!progress} onChange={e=>setScanMode(e.target.checked?'private':'ai')}/> Keep photo on this device</label><p className="footnote">Device-only scanning does not send your photo to a server.</p></details>
                <input
                  ref={fileRef}
                  type="file" multiple
                  accept="image/jpeg,image/png,image/webp"
                  hidden
                  onChange={(e) => upload(e.target.files)}
                />
                <div
                  className={`receipt-drop ${progress ? "scanning" : ""}`}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (!progress) upload(e.dataTransfer.files);
                  }}
                >
                  {image ? (
                    <img src={image} alt="Uploaded receipt for review" />
                  ) : (
                    <span className="scan-icon">
                      <ScanLine size={30} />
                    </span>
                  )}
                  <div>
                    <h3>
                      {progress
                        ? "Reading your receipt…"
                        : image
                          ? "Your receipt · temporary preview"
                          : "Scan up to 6 receipts together"}
                    </h3>
                    <p>
                      {progress
                        ? `${progress.status} · ${Math.round(progress.progress * 100)}%`
                        : "Scan, check, and edit anything below. Photos aren’t saved."}
                    </p>
                    {progress ? (
                      <progress
                        max="1"
                        value={progress.progress}
                        aria-label="Receipt scan progress"
                      />
                    ) : (
                      <button
                        className="button primary"
                        onClick={() => fileRef.current.click()}
                      >
                        <Upload size={16} />
                        Scan the bill
                      </button>
                    )}
                  </div>
                </div>
                <details className="ocr-text">
                  <summary>Paste or review receipt text</summary>
                  <p className="muted">
                    Applying replaces the current items and charges.
                  </p>
                  <textarea
                    aria-label="Receipt text"
                    rows={7}
                    value={raw}
                    onChange={(e) => setRaw(e.target.value)}
                    placeholder={
                      "Restaurant name\nCold drinks 6 x 200 1200\nTotal 1200"
                    }
                  />
                  <button
                    className="button"
                    disabled={!raw.trim() || !!progress}
                    onClick={() => {
                      if (
                        !bill.items.length ||
                        window.confirm(
                          "Replace the current items and charges with this text?",
                        )
                      )
                        applyText(raw);
                    }}
                  >
                    Extract items from text
                  </button>
                </details>
  </>;
  const chooseMethod = mode => { setEntryMode(mode);setWaitingForScan(mode==='scan');setError(''); };
  const methodButtons = <div className="entry-options" role="group" aria-label="Bill entry method">
    <button disabled={offline || !!progress} aria-pressed={entryMode==='scan'} onClick={()=>chooseMethod('scan')}>Scan a receipt</button>
    <button disabled={!!progress} aria-pressed={entryMode==='manual'} onClick={()=>chooseMethod('manual')}>Enter manually</button>
  </div>;
  const choosing = entryMode==='choose' || (entryMode==='scan' && (waitingForScan || !bill.items.length));
  if(step==='sendReview')return <section className="card bill-send-review" aria-label="Review and send">
    <button type="button" className="text-button" disabled={busy} onClick={()=>setStep('split')}><ArrowLeft size={16}/> Edit the split</button>
    <h1>Review and send</h1>
    <div className="bill-send-total"><strong>{bill.title}</strong><strong>{money(result.total)}</strong></div>
    {bill.receipts?.map((r,i)=><p key={i}>{r.title} · {money(result.parts[i].total)}</p>)}
    <TransferSummary result={result} people={people}/>
    {offline&&<p className="notice">Saved on this phone when you confirm. It will send when you’re back online.</p>}
    {error&&<p className="inline-error" role="alert">{error}</p>}
    <button type="button" className="button primary full" disabled={busy||!canSend} onClick={()=>save(true)}>
      {busy ? 'Saving…' : offline ? 'Save and send when online' : 'Confirm and send'} <Send size={17}/>
    </button>
  </section>;
  return (
    <>
      {awaitingConsent && (
        <Modal title={scanCount>1?"Scan "+scanCount+" receipts?":"Scan this receipt?"} onClose={() => finishConsent(null)}>
          <p className="muted">
            {scanCount>1? "All "+scanCount+" photos (one preview below)":"Your photo"} will be sent to our scanning service. Cover any personal
            or payment details first. Our app doesn’t save photos.
          </p>
          <img
            src={image}
            alt="Receipt to review before scanning"
            style={{ width: "100%", maxHeight: 200, objectFit: "contain" }}
          />
          <details className="optional-fields"><summary>Photo privacy</summary><p className="muted">Scans use OpenAI and, if needed, Google. Google’s free service may use photos for improvement and human review. Choose “Keep on my device” if you don’t want to share the photo.</p></details>
          <button
            className="button primary full"
            onClick={() => finishConsent(true)}
          >
            Scan receipt
          </button>
          <button className="button full" onClick={() => finishConsent(false)}>
            Keep on my device
          </button>
        </Modal>
      )}
      <button
        className="text-button back-button"
        onClick={leave}
      >
        <ArrowLeft size={16} /> Back to your space
      </button>
      {initialVoice?.notes?.map((note,i)=><p key={i} className="notice">{note}</p>)}
      {review&&<VoiceReview onAddGuest={onAddGuest} review={review} bill={bill} user={user} people={people} onDismiss={()=>setReview(null)}
        onApply={next=>{setBill(next);setStep('review');setEntryMode('manual');setReview(null);}}/>}
      {!collecting&&!bill.receipts&&!review&&autosave.canSave&&!choosing&&(initialVoice||bill.guidedDraft||bill.receiptReview)&&<BillCompletion bill={bill} user={user} change={change} onVoice={onAddMoreVoice?()=>onAddMoreVoice(autosave.draftId):null}/>}
      {choosing ? <section className="card entry-start">
        <h1>Split a bill</h1>
        {entryMode==='choose' ? methodButtons : <>
          <div className="entry-options"><button disabled={!!progress} onClick={()=>chooseMethod('manual')}>Enter manually</button></div>
          {!offline && scanControls}
        </>}
        {offline && <p>Connect to scan a receipt, or enter your items manually.</p>}
        {error && <p role="alert">{error}</p>}
      </section> : <><div className="page-heading">
        <div>
          <h1>
            {initial.id ? "Edit your bill" : "Split a bill"}
            <span>.</span>
          </h1>
        </div>
        <button
          className="button"
          onClick={() => save(false)}
          disabled={busy || !!progress || !autosave.canSave}
        >
          <Save size={17} /> {initial.claimCode?"Save assignments":"Save draft"}
        </button>
      </div>
      {autosave.message&&<p className="draft-save-status" role="status">{autosave.message}</p>}
      {offline&&<p className="notice">Estimated shares. Final balances and Smart Offset will be calculated after synchronization.</p>}
      {bill._repeatTitle&&<p className="notice repeat-notice">New draft based on “{bill._repeatTitle}”. Review today’s prices, people and who paid before sending.</p>}
      {step==='split' && bill.title.trim() && <div className="bill-title-ribbon"><Receipt size={26} aria-hidden="true"/><strong>{bill.title}</strong></div>}
      {bill.outingId && <p>Outing: {outings.find(o=>o.id===bill.outingId)?.title || "Assigned outing"}</p>}
      <div className="editor-steps">
        <button
          className={step === "review" ? "active" : ""}
          onClick={() => setStep("review")}
        >
          <span>1</span> Review the bill
        </button>
        <ArrowRight size={17} />
        <button
          className={step === "split" ? "active" : ""}
          onClick={nextStep}
        >
          <span>2</span> Split & send
        </button>
      </div>
      {error && (
        <div className="notice error" role="alert">
          <AlertCircle size={18} />
          <span>{error}</span>
          <button onClick={() => setError("")} aria-label="Dismiss">
            <X size={17} />
          </button>
        </div>
      )}
      <div className="editor-layout">
        <div className="editor-main">
          {step === "review" ? (
            <>
              <section className="card">
                <div className="section-heading">
                  <h2>
                    <ReceiptMark /> The receipt
                  </h2>
                  <span className="badge">
                    {entryMode === "manual" ? "Manual entry" : scanSource || "Scan"}
                  </span>
                </div>
                {methodButtons}
                {entryMode !== "manual" && scanControls}
                {warnings.length > 0 && (
                  <div className="scan-warnings">
                    {warnings.map((warning, i) => (
                      <p key={i}>
                        <AlertCircle size={14} />
                        {warning}
                      </p>
                    ))}
                  </div>
                )}
                <div className="form-grid receipt-info" tabIndex={-1} ref={el=>{editorTargets.current.billDetails=el;}}>
                  <label>
                    Bill name
                    <input
                      placeholder="e.g. Friday dinner at Kolachi"
                      value={bill.title}
                      onChange={(e) => change({ title: e.target.value })}
                      maxLength={120}
                    />
                  </label>
                  <label>
                    Date
                    <input
                      type="date"
                      value={bill.date}
                      onChange={(e) => change({ date: e.target.value })}
                    />
                  </label>
                </div>
              </section>
              {entryMode==='scan' && chargeBill.receiptReview?.cropped && <section className="card receipt-questions">
                <h2>Part of the receipt is cut off</h2>
                <p>Photograph the bottom of {bill.receipts?chargeBill.title:'this receipt'} including tax, discounts and the amount paid. You can also enter these below.</p>
                {footer?.index===active ? <>
                  <p>Review the charges from the second photo. Applying them keeps your items and assignments.</p>
                  {footer.patch.discount && <p>Discount · {footer.patch.discount.type==='fixed'?money(footer.patch.discount.amountCents):footer.patch.discount.rate+'%'}</p>}
                  {footer.patch.tax?.confirmed && <p>Tax · {footer.patch.tax.type==='fixed'?money(footer.patch.tax.amountCents):footer.patch.tax.rate+'%'}</p>}
                  {['serviceCents','deliveryCents','tipCents','adjustmentCents','receiptTotalCents'].map((k,i)=>footer.patch[k]!=null&&<p key={k}>{['Service','Delivery','Tip','Rounding','Printed total'][i]} · {money(footer.patch[k])}</p>)}
                  {footer.patch.receiptReview?.options.map((o,i)=><p key={i}>{o.label} · {o.receiptTotalCents==null?'Check total':money(o.receiptTotalCents)}</p>)}
                  <button className="button primary full" type="button" onClick={()=>{
                    editCharge({receiptReview:{...chargeBill.receiptReview,cropped:footer.cropped},...footer.patch});
                    setFooter(null);
                  }}>Apply scanned charges</button>
                  <button className="text-button" type="button" onClick={()=>setFooter(null)}>Discard photo results</button>
                </> : <label className="button full">Add totals photo
                  <input hidden type="file" accept="image/jpeg,image/png,image/webp" disabled={offline||!!progress}
                    onChange={e=>{void upload(e.target.files,true);e.target.value='';}}/>
                </label>}
              </section>}
              <ReceiptQuestions bill={bill} onChange={change} onItemChange={changeItem}/>
              <section className="card">
                <div className="section-heading">
                  <h2>
                    Check the items{" "}
                    <span className="count-pill">{bill.items.length}</span>
                  </h2>
                </div>
                {!bill.items.length ? (
                  <Empty
                    icon={ScanLine}
                    title="What did everyone order?"
                    text="Scan a receipt or add the items by hand."
                  >
                    <button className="button" onClick={addItem}>
                      <Plus size={16} /> Add first item
                    </button>
                  </Empty>
                ) : (
                  <div className="item-list" tabIndex={-1} ref={el=>{editorTargets.current.itemsReview=el;}}>
                    {bill.items.map((item, index) => (
                      <div className="editable-item" key={item.id}>
                        <div className="item-number">
                          {String(index + 1).padStart(2, "0")}
                        </div>
                        <div className="item-fields">
                          {bill.receipts&&<label>Receipt<select value={item.receiptIndex} onChange={e=>changeItem(item.id,{receiptIndex:Number(e.target.value)})}>{bill.receipts.map((part,i)=><option key={i} value={i}>{i+1}. {part.title}</option>)}</select></label>}
                          {item.voiceQuestion&&<p className="notice">{item.voiceQuestion}
                            {item.voiceField==='assignment'&&<button className="text-button" onClick={()=>setStep('split')}>Edit assignment</button>}</p>}
                          <label className={'item-name-field '+(item.voiceField==='name'?'voice-needs-review':'')}>
                            <span>
                              Item name{" "}
                              {item.uncertain && (
                                <span className="review-tag">Check scan</span>
                              )}
                            </span>
                            <input
                              ref={input=>{
                                if (input && addedItem.current === item.id) {
                                  addedItem.current = null;
                                  input.focus();
                                }
                              }}
                              aria-label={`Item ${index + 1} name`}
                              value={item.name}
                              onChange={(e) =>
                                changeItem(item.id, {
                                  name: e.target.value,
                                  uncertain: false,
                                })
                              }
                              placeholder="Food or drink"
                              maxLength={200}
                            />
                          </label>
                          <div className="item-numbers">
                            <label className={item.voiceField==='quantity'?'voice-needs-review':undefined}>
                              Quantity
                              <NumberInput
                                aria-label={`Item ${index + 1} quantity`}
                                type="number"
                                min="0.001"
                                step="any"
                                value={item.quantity}
                                onChange={(e) =>
                                  changeItem(item.id, {
                                    quantity: Number(e.target.value),
                                    lineTotalCents: null,
                                  })
                                }
                              />
                            </label>
                            <label className={item.priceMissing||item.voiceField==='price'?'voice-needs-review':undefined}>
                              Unit price
                              <MoneyInput
                                aria-label={`Item ${index + 1} unit price`}
                                value={item.priceMissing ? null : item.unitPriceCents}
                                onChange={(value) =>
                                  changeItem(item.id, {
                                    unitPriceCents: value,
                                    lineTotalCents: null,
                                  })
                                }
                              />
                            </label>
                            <label>
                              Line total
                              <MoneyInput
                                aria-label={`Item ${index + 1} total`}
                                value={
                                  item.priceMissing ? null : item.lineTotalCents ??
                                  Math.round(
                                    item.quantity * item.unitPriceCents,
                                  )
                                }
                                onChange={(value) =>
                                  changeItem(item.id, { lineTotalCents: value })
                                }
                              />
                            </label>
                          </div>
                          <details className="item-options">
                            <summary>Item options</summary>
                            <label className="checkbox-label">
                              <input
                                type="checkbox"
                                checked={item.eligible !== false}
                                onChange={(e) =>
                                  changeItem(item.id, {
                                    eligible: e.target.checked,
                                  })
                                }
                              />{" "}
                              Eligible for discount
                            </label>
                            {item.lineTotalCents != null && (
                              <button
                                className="text-button"
                                onClick={() =>
                                  changeItem(item.id, { lineTotalCents: null })
                                }
                              >
                                Manual total · reset
                              </button>
                            )}
                          </details>
                        </div>
                        <button
                          className="icon-button danger"
                          aria-label={`Remove ${item.name || "item"}`}
                          onClick={() =>
                            change({
                              items: bill.items.filter((i) => i.id !== item.id),
                            })
                          }
                        >
                          <Trash2 size={17} />
                        </button>
                      </div>
                    ))}
                    <button type="button" className="button full" onClick={addItem}>
                      <Plus size={16} /> Add item
                    </button>
                  </div>
                )}
              </section>
              {bill.receipts&&<section className="card" key={active}>
                <h2>Charges by receipt</h2>
                <p>Choose a receipt to edit charges or add items to it. Confirm tax for each one.</p>
                {bill.receipts.map((r,i)=><button type="button" key={i} aria-pressed={active===i} className={'button full '+(active===i?'primary':'')} onClick={()=>selectPart(i)}>{i+1}. {r.title} · {money(result.parts[i].total)} {result.parts[i].taxMissing?' · Enter tax':result.parts[i].receiptDifference?' · Check total':''}</button>)}
                <label>Receipt name<input maxLength={120} value={chargeBill.title} onChange={e=>editCharge({title:e.target.value})}/></label>
                <label>Printed total (optional)<MoneyInput optional value={chargeBill.receiptTotalCents} onChange={receiptTotalCents=>editCharge({receiptTotalCents})}/></label>
                <Breakdown result={chargeResult}/>
                {confirmRounding}
                {!!chargeResult.receiptDifference&&<p role="alert">Check the difference of {money(Math.abs(chargeResult.receiptDifference))}.</p>}
                {chargeResult.taxMissing&&!!(chargeBill.tax.type==='fixed'?chargeBill.tax.amountCents:chargeBill.tax.rate)&&<button className="button" onClick={()=>editCharge({tax:{...chargeBill.tax,confirmed:true}})}>Use scanned tax of {chargeBill.tax.type==='fixed'?money(chargeBill.tax.amountCents):chargeBill.tax.rate+'%'}</button>}
                {bill.receipts.length>1&&<button disabled={!!progress} className="text-button" onClick={()=>{
                  if(!window.confirm('Remove this receipt and its items?'))return;
                  change({receipts:bill.receipts.filter((_,i)=>i!==active),items:bill.items.filter(item=>item.receiptIndex!==active).map(item=>item.receiptIndex>active?{...item,receiptIndex:item.receiptIndex-1}:item)});
                  setFooter(null);selectPart(0);
                }}>Remove this receipt</button>}
              </section>}
              <details
                className="card optional-fields"
                key={active+"discount-" + (chargeBill.discount.type !== "none")}
                open={chargeBill.discount.type !== "none" || undefined}
              >
                <summary>
                  Discount{" "}
                  <span>
                    {chargeResult.discount
                      ? "−" + money(chargeResult.discount)
                      : "Add a discount or cap"}
                  </span>
                </summary>
                <div className="form-grid">
                  <label>
                    Discount type
                    <select
                      value={chargeBill.discount.type}
                      onChange={(e) =>
                        editCharge({
                          discount: { ...chargeBill.discount, type: e.target.value },
                        })
                      }
                    >
                      <option value="none">No discount</option>
                      <option value="percent">Percentage off</option>
                      <option value="fixed">Fixed amount off</option>
                    </select>
                  </label>
                  {chargeBill.discount.type === "percent" && (
                    <label>
                      Discount percentage
                      <div className="suffix-input">
                        <NumberInput
                          aria-label="Discount percentage"
                          type="number"
                          min="0"
                          max="100"
                          step="any"
                          value={chargeBill.discount.rate}
                          onChange={(e) =>
                            editCharge({
                              discount: {
                                ...chargeBill.discount,
                                rate: Number(e.target.value),
                              },
                            })
                          }
                        />
                        <span>%</span>
                      </div>
                    </label>
                  )}
                  {chargeBill.discount.type === "fixed" && (
                    <label>
                      Discount amount
                      <MoneyInput
                        aria-label="Discount amount"
                        value={chargeBill.discount.amountCents}
                        onChange={(value) =>
                          editCharge({
                            discount: { ...chargeBill.discount, amountCents: value },
                          })
                        }
                      />
                    </label>
                  )}
                  {(chargeBill.discount.type === "percent" || (chargeBill.calculationVersion !== 2 && chargeBill.discount.type === "fixed")) && (
                    <>
                      <label>
                        Apply to the first Rs (optional)
                        <MoneyInput
                          aria-label="Discount eligible amount limit"
                          optional
                          placeholder="All eligible items"
                          value={chargeBill.discount.eligibleCapCents}
                          onChange={(value) =>
                            editCharge({
                              discount: {
                                ...chargeBill.discount,
                                eligibleCapCents: value || null,
                              },
                            })
                          }
                        />
                      </label>
                      {chargeBill.calculationVersion !== 2 && <label>
                        Maximum saving (optional)
                        <MoneyInput
                          aria-label="Maximum discount"
                          optional
                          placeholder="No cap"
                          value={chargeBill.discount.maxDiscountCents}
                          onChange={(value) =>
                            editCharge({
                              discount: {
                                ...chargeBill.discount,
                                maxDiscountCents: value,
                              },
                            })
                          }
                        />
                      </label>}
                    </>
                  )}
                </div>
                {chargeBill.discount.type==='percent' && chargeBill.discount.amountCents>0 &&
                  <button type="button" className="text-button" onClick={()=>editCharge({discount:{...chargeBill.discount,type:'fixed'}})}>
                    Use fixed discount of {money(chargeBill.discount.amountCents)}
                  </button>}
                {chargeBill.discount.type !== "none" && (
                  <div className="discount-explainer" role="status">
                    <Check size={17} />
                    <span>
                      {chargeBill.discount.type === "percent"
                        ? `${chargeBill.discount.rate}% on ${money(chargeResult.eligibleBase)}`
                        : "Fixed discount"}{" "}
                      → <strong>{money(chargeResult.discount)} saved</strong>
                      <br/>Items after discount · {money(chargeResult.subtotal-chargeResult.discount)}
                      <br/>{chargeResult.taxMissing?'Before tax':'Calculated total'} · {money(chargeResult.total)}
                      {chargeBill.discount.type==='percent' && chargeBill.discount.rate>0 && !chargeResult.eligibleBase &&
                        <span> Check item eligibility and the discount limit.</span>}
                    </span>
                  </div>
                )}
              </details>
              <section key={"tax-"+active} ref={taxSection} className={`card tax-entry ${chargeResult.taxMissing ? 'tax-entry-required' : ''}`} aria-label="Tax entry">
                <h2>Tax & extra charges {chargeResult.taxMissing && <span className="tax-required-badge">Required</span>}</h2>
                {choices.length>1&&<div className="receipt-choices">
                  <strong>Which amount did you pay?</strong>
                  {choices.map((o,i)=><button key={i} className="button full" type="button"
                    aria-pressed={chargeBill.receiptReview.selectedOption===i && chargeBill.receiptTotalCents===o.receiptTotalCents && (o.taxCents!=null?chargeBill.tax.amountCents===o.taxCents:chargeBill.tax.rate===o.taxRate)}
                    onClick={()=>editCharge({
                      receiptReview:{...chargeBill.receiptReview,selectedOption:i},
                      ...paymentCharges(o)
                    })}>{o.label} · {o.receiptTotalCents==null?'Check total':money(o.receiptTotalCents)}{o.discountCents!=null ? (o.discountCents?' · '+money(o.discountCents)+' off':' · No discount') : o.discountRate!=null?' · '+o.discountRate+'% off':''}</button>)}
                </div>}
                {chargeBill.receiptReview?.cropped && chargeResult.taxMissing && chargeBill.tax.amountCents>0 &&
                  <p className="notice">The photo is incomplete. Check whether {money(chargeBill.tax.amountCents)} tax is already included. Enter the additional tax below, or 0 if included.</p>}
                <p id="tax-entry-help"  className={chargeResult.taxMissing ? 'tax-entry-notice' : 'muted'}>Enter 0 if there was no tax. Tax is split by item value.</p>
                <div className="form-grid">
                  <label>
                    Tax type
                    <select
                      value={chargeBill.tax.type}
                      onChange={(e) =>
                        editCharge({ tax: { ...chargeBill.tax, type: e.target.value, confirmed: false } })
                      }
                    >
                      <option value="fixed">Exact amount from receipt</option>
                      <option value="percent">Percentage</option>
                    </select>
                  </label>
                  {chargeBill.tax.type === "fixed" ? (
                    <label>
                      Tax amount
                      <MoneyInput
                        aria-label="Tax amount"
                        value={chargeBill.tax.confirmed ? chargeBill.tax.amountCents : null}
                        optional
                        required
                        placeholder="Enter tax — 0 if none"
                        aria-invalid={chargeResult.taxMissing}
                        aria-describedby="tax-entry-help"
                        onChange={(value) =>
                          editCharge({ tax: { ...chargeBill.tax, amountCents: value ?? 0, confirmed: value !== null } })
                        }
                      />
                    </label>
                  ) : (
                    <label>
                      Tax percentage
                      <div className="suffix-input">
                        <NumberInput
                          type="number"
                          min="0"
                          max="100"
                          step="any"
                          aria-label="Tax percentage"
                          required
                          placeholder="Enter % — 0 if none"
                          aria-invalid={chargeResult.taxMissing}
                          aria-describedby="tax-entry-help"
                          value={chargeBill.tax.confirmed ? chargeBill.tax.rate : ""}
                          onChange={(e) =>
                            editCharge({
                              tax: {
                                ...chargeBill.tax,
                                rate: Number(e.target.value),
                                confirmed: e.target.value !== "",
                              },
                            })
                          }
                        />
                        <span>%</span>
                      </div>
                    </label>
                  )}
                  <label>
                    Tax applies to
                    <select
                      value={chargeBill.tax.basis}
                      onChange={(e) =>
                        editCharge({ tax: { ...chargeBill.tax, basis: e.target.value } })
                      }
                    >
                      <option value="after">Items after discount</option>
                      <option value="before">Items before discount</option>
                    </select>
                  </label>
                  <label>
                    Delivery
                    <MoneyInput
                      value={chargeBill.deliveryCents}
                      onChange={(deliveryCents) => editCharge({ deliveryCents })}
                    />
                  </label>
                  <label>
                    Service / packaging
                    <MoneyInput
                      value={chargeBill.serviceCents}
                      onChange={(serviceCents) => editCharge({ serviceCents })}
                    />
                  </label>
                  <label>
                    Tip
                    <MoneyInput
                      value={chargeBill.tipCents}
                      onChange={(tipCents) => editCharge({ tipCents })}
                    />
                  </label>
                  {chargeBill.calculationVersion !== 2 && <label>
                    Split additional fees
                    <select
                      value={chargeBill.chargeSplit}
                      onChange={(e) => editCharge({ chargeSplit: e.target.value })}
                    >
                      <option value="proportional">
                        In proportion to food shares
                      </option>
                      <option value="equal">
                        Equally between participants
                      </option>
                    </select>
                  </label>}
                </div>
                <details className="manual-adjustment">
                  <summary>Manual adjustment or rounding</summary>
                  <div className="form-grid">
                    <label>
                      Adjustment (+ or −)
                      <MoneyInput
                        min={-100000000}
                        value={chargeBill.adjustmentCents}
                        onChange={(adjustmentCents) =>
                          editCharge({ adjustmentCents })
                        }
                      />
                    </label>
                    <label>
                      Reason
                      <input
                        value={chargeBill.adjustmentReason}
                        onChange={(e) =>
                          editCharge({ adjustmentReason: e.target.value })
                        }
                        placeholder="e.g. Restaurant rounding"
                        maxLength={200}
                      />
                    </label>
                  </div>
                </details>
              </section>
            </>
          ) : (
            <>
              <section className="card bill-participants" tabIndex={-1} ref={el=>{editorTargets.current.participants=el;}}>
                <div className="section-heading">
                  <h2>Who shared the bill?</h2>
                </div>
                {!initial.claimCode&&!initial._queueId&&<div className="claim-mode" role="group" aria-label="Assign items">
                  <button type="button" aria-pressed={!invite} onClick={()=>setInvite(false)}>Assign myself</button>
                  <button type="button" aria-pressed={invite} onClick={()=>setInvite(true)}>Let friends choose</button>
                </div>}
                {collecting&&<p className="muted">Friends choose in the app{user.whatsAppClaims?' or via WhatsApp':''}. You review before sending.</p>}
                <ExpenseParticipants people={people} userId={user.id} selected={bill.participants}
                  onToggle={toggleParticipant} onCreate={onAddGuest}
                  onSelect={id=>setBill(b=>({...b,participants:[...new Set([...b.participants,id])]}))}/>
              </section>
              {!collecting&&<section className="card bill-assignments">
                <div className="section-heading">
                  <h2>Who had what?</h2>
                </div>
                {bill.items.length > 0 && (
                  <button
                    className="button equal-all"
                    onClick={() => {
                      if (
                        bill.items.some((item) => item.allocations.length) &&
                        !window.confirm(
                          "Replace current item assignments with an equal split?",
                        )
                      )
                        return;
                      undoAssignments.current=Object.fromEntries(bill.items.map(i=>[i.id,structuredClone(i.allocations)]));
                      change({
                        items: bill.items.map((item) => {
                          return {
                            ...item,
                            allocations: equalAllocations(
                              item.quantity,
                              bill.participants,
                            ),
                          };
                        }),
                      });
                    }}
                  >
                    <Equal size={18} /> Split all items equally
                  </button>
                )}
                {bill.items.length === 0 && (
                  <Empty
                    title="Add your items first"
                    text="Return to the review step to add food and drinks."
                  />
                )}
                <div className="assignment-tools"><label className="checkbox-label"><input type="checkbox" checked={onlyUnassigned} onChange={e=>setOnlyUnassigned(e.target.checked)}/> <span>Only show unassigned items</span></label><button className="button" disabled={!undoAssignments.current} onClick={()=>{const previous=undoAssignments.current;undoAssignments.current=null;change({items:bill.items.map(i=>({...i,allocations:(previous[i.id]||i.allocations).filter(a=>bill.participants.includes(a.personId))}))});}}>Undo assignment</button></div>
                <div className="assignment-progress sticky-assignment-progress" role="status">
                  <div className="assignment-progress-labels">
                    <strong>{Number(result.unassignedUnits.toFixed(2))} {result.unassignedUnits === 1 ? 'unit' : 'units'} left to assign</strong>
                    <span>{bill.items.length - unfinished.length} of {bill.items.length} items assigned</span>
                  </div>
                  <progress
                    aria-label="Items fully assigned"
                    max={Math.max(1, bill.items.length)}
                    value={bill.items.length - unfinished.length}
                  />
                </div>
                {bill.items.filter(item=>!onlyUnassigned||Math.abs(item.quantity-assignedQuantity(item))>0.000001).map((item) => (
                  <React.Fragment key={item.id}>
                  {groups.has(item.id)&&<details className="card meal-choice">
                    <summary>Assign {item.name} with its extras</summary>
                    <p>{groups.get(item.id).map(i=>i.name).join(' + ')}</p>
                    {participants.map(person=><button type="button" className="button" key={person.id} onClick={()=>{
                      undoAssignments.current=Object.fromEntries(bill.items.map(i=>[i.id,structuredClone(i.allocations)]));
                      change({items:bill.items.map(i=>groups.get(item.id).includes(i)?{...i,allocations:[{personId:person.id,quantity:1}]}:i)});
                    }}>{person.name}{person.username?' @'+person.username:''}</button>)}
                  </details>}
                  <ItemAssignments
                    autoCollapse
                    focusRef={el=>{editorTargets.current[item.id]=el;}}
                    key={item.id}
                    item={bill.receipts?{...item,name:bill.receipts[item.receiptIndex].title+' · '+item.name}:item}
                    participants={participants}
                    user={user}
                    onSeparate={() => separate(item)}
                    onChange={(patch) => {
                      const resolved=typeof patch==='function'?patch(item):patch;
                      changeItem(item.id,resolved);
                      const next=nextAssignment(bill.items,item,resolved);
                      if(next)jumpTo(next);
                    }}
                  />
                  </React.Fragment>
                ))}
              </section>}
              <section className="card bill-payers" tabIndex={-1} ref={el=>{editorTargets.current.payers=el;}}>
                <PayerPicker bill={bill} result={result} people={people} change={change} onProfile={onProfile}/>
              </section>
              {!collecting&&<section className="card">
                <h2>Everyone’s final share</h2>
                {participants.map((p, i) => {
                  const share = result.shares[p.id];
                  return (
                    <div className="share-preview" key={p.id}>
                      <Avatar person={p} index={i} />
                      <div className="row-description">
                        <strong>
                          <ParticipantName person={p}/>
                          {p.id === user.id && " (you)"}
                        </strong>
                        <small>
                          {result.balances[p.id] > 0 ? "Receives " + money(result.balances[p.id]) : result.balances[p.id] < 0 ? "Still pays " + money(-result.balances[p.id]) : "Already covered"}
                        </small>
                        <small>
                          Items {money(share.items)} − discount{" "}
                          {money(share.discount)} + tax & fees{" "}
                          {money(share.tax + share.fees)}
                        </small>
                      </div>
                      <strong>{money(share.total)}</strong>
                    </div>
                  );
                })}
              </section>}
            </>
          )}
        </div>
        <aside className="editor-summary">
          <section className="card summary-card">
            <div className="section-heading">
              <h2>{result.taxMissing ? 'Total before tax' : 'Bill total'}</h2>
              <span className="live-badge">
                <span /> Live
              </span>
            </div>
            <Breakdown result={result} />
            <label className="charged-total">
              Printed amount paid (comparison only)
              <MoneyInput
                optional
                aria-label="Final charged amount" ref={el=>{editorTargets.current.receiptTotal=el;}}
                placeholder="Optional receipt check"
                value={bill.receiptTotalCents}
                onChange={(receiptTotalCents) => change({ receiptTotalCents })}
              />
            </label>
            {hints.length>0&&<div className="notice" role="status">
              {hints.map(h=><p key={h}>{h}</p>)}
              <button className="text-button" onClick={()=>jumpTo('itemsReview','review')}>Review items</button>
              {!!bill.serviceCents&&result.receiptDifference===-bill.serviceCents&&<button className="button full" onClick={()=>change({serviceCents:0})}>Fee already included · remove extra charge</button>}
              {confirmRounding}
            </div>}
            {bill.items.some(i=>i.priceMissing) ? <p className="notice">Enter missing prices above to check the total.</p> : result.receiptDifference !== 0 ? (
              <div className="reconciliation mismatch">
                <AlertCircle size={17} />
                <div>
                  <strong>
                    {money(Math.abs(result.receiptDifference))} difference
                  </strong>
                  <p>
                    Calculated total is{" "}
                    {result.receiptDifference > 0 ? "below" : "above"} the
                    charged amount.
                  </p>
                  {!result.taxMissing&&<details className="manual-adjustment"><summary>Other ways to resolve this</summary>
                  <p>Check the final card or cash charge first. Adjusting changes everyone’s shares.</p>
                  <button
                    className="text-button" hidden={!!bill.receipts}
                    onClick={() =>
                      change({
                        adjustmentCents:
                          bill.adjustmentCents + result.receiptDifference,
                        adjustmentReason:
                          "Adjustment to match the receipt total",
                      })
                    }
                  >
                    Add an explicit adjustment
                  </button>
                  <button
                    className="text-button"
                    onClick={() => change({ receiptTotalCents: result.total })}
                  >
                    Use calculated total
                  </button>
                  </details>}
                </div>
              </div>
            ) : (
              bill.receiptTotalCents != null && (
                <div className="reconciliation matched">
                  <Check size={16} /> Matches your receipt
                </div>
              )
            )}
            {step === "split" && !collecting && (
              <>
                <div
                  className={`assignment-summary ${result.unassignedUnits > 0.000001 || result.errors.length ? "unfinished" : "done"}`}
                >
                  <div>
                    <span>Assigned</span>
                    <strong>{money(result.assigned)}</strong>
                  </div>
                  <div>
                    <span>Left to assign</span>
                    <strong>{money(result.unassigned)}</strong>
                  </div>
                  {result.unassignedUnits > 0.000001 && (
                    <small>
                      {Number(result.unassignedUnits.toFixed(3))} item units
                      still unassigned
                    </small>
                  )}
                </div>
                <TransferSummary result={result} people={people}/>
              </>
            )}
            {collecting&&inviteIssue&&<p role="status">{inviteIssue}</p>}
            {nextAction && <button className="button full tax-jump" onClick={nextAction.run}
              aria-label={result.taxMissing?'Enter tax to continue':nextAction.label}>
              {nextAction.label} <ArrowRight size={16}/>
            </button>}
            {validationError && <p className="inline-error">{collecting&&!bill.paidBy?'Choose who paid before inviting friends.':validationError}</p>}
            {!collecting&&result.errors.map((e, i) => (
              <p key={i} className="inline-error">
                {e}
              </p>
            ))}
            {step === "review" ? (
              <button
                className="button primary full"
                onClick={nextStep}
                disabled={!bill.items.length || !!progress}
              >
                Choose who had what <ArrowRight size={17} />
              </button>
            ) : collecting?startCollection:(
              <>
                <button
                  className="button primary full"
                  onClick={reviewSend}
                  disabled={
                    !!validationError || !result.complete ||
                    !receiversReady(result, people) ||
                    busy ||
                    !!progress
                  }
                >
                  {busy ? (
                    <Loader2 size={17} className="spin" />
                  ) : (
                    <Send size={17} />
                  )}{" "}
                  Review before sending
                </button>
              </>
            )}
            <button
              className="button full"
              onClick={() => save(false)}
              disabled={busy || !!progress || !autosave.canSave}
            >
              <Save size={16} /> {initial.claimCode?"Save assignments":"Save as draft"}
            </button>
          </section>
          {image && (
            <details className="receipt-reference">
              <summary>
                <ImageIcon size={16} /> {bill.receipts?"View preview photo":"View original receipt"}
              </summary>
              <img src={image} alt="First receipt, full size" />
            </details>
          )}
        </aside>
      </div>
      <BillDock host={dockHost}><div className="mobile-editor-action">
        <span className="bill-dock-total"><Receipt size={25} aria-hidden="true"/>
          <span>{result.taxMissing ? 'Before tax' : 'Bill total'}<strong>{money(result.total)}</strong></span>
        </span>
        {step === "review" ? (
          <button
            className="button primary"
            disabled={!bill.items.length || !!progress}
            onClick={nextStep}
          >
            {result.taxMissing ? 'Enter tax' : 'Next: choose people'} <ArrowRight size={16} />
          </button>
        ) : collecting?startCollection:(
          <button className="button primary" disabled={busy||!!progress||(!nextAction&&!canSend)}
            onClick={nextAction?.run||reviewSend}>
            {nextAction?.label || 'Review shares'} <ArrowRight size={16}/>
          </button>
        )}
      </div></BillDock>
      </>}

    </>
  );
}
function ReceiptMark() {
  return <ScanLine size={19} />;
}
