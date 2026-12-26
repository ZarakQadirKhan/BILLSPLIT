import {applyReport,previewReport} from './payment-preview.js';
import GroupSettlements from './GroupSettlements.jsx';
import {ActivitySearch,Ledger,Spending} from './Insights.jsx';
import {billMatches} from '../shared/insights.js';
import BillChanges,{TransferInbox} from './BillChanges.jsx';
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ChartColumn,
  Plus,
  Receipt,
  Users,
  Bell,
  LayoutDashboard,
  Menu,
  Check,
  CheckCheck,
  X,
  Search,
  ChevronRight,
  Copy,
  AlertCircle,
  Loader2,
  Wallet,
  ShieldCheck,
  Utensils,
  Car,
  MapPin,
  Trash2,
} from "lucide-react";
import {
  calculate, billAudience,
  newRideBill,
  money,
  id,
} from "../shared/calculations.js";
import { request, saveSession, token } from "./api.js";
import {
  Avatar,
  Badge,
  Modal,
  Empty,
  Onboarding,
  NameModal,
  Profile,
  PaymentModal,
  shortDate,
} from "./ui.jsx";
import {draftDefaults} from './draft-work.js';
import SpeakBill from './SpeakBill.jsx';
import { previewVoiceBill, proposalForEditor } from '../shared/voice-bill.js';
import { draftSnapshot } from '../shared/bill-snapshot.js';
import {guestLabel,newGuestId} from '../shared/guests.js';
import {queueGuest,syncGuests} from './offline/guests.js';
import {warmProfilePhotos} from './Avatar.jsx';
import {offlineStore} from './offline/storage.js';
import WhatsAppLink from './WhatsAppLink.jsx';
import AdminDashboard from './AdminDashboard.jsx';
import BillEditor from "./BillEditor.jsx";
import BillDetails from "./BillDetails.jsx";
import RideEditor from "./RideEditor.jsx";
import HomeOverview from "./HomeOverview.jsx";
import { payableAmount, remainingAmount } from "../shared/payments.js";
import { deviceDrafts, deleteDeviceDraft } from './drafts.js';
import OfflinePanel from './offline/OfflinePanel.jsx';
import {loadState,setOffline,synchronize,scheduleSync,signal,registerWorker} from './offline/client.js';
import {enqueue,editQueued} from './offline/outbox.js';
import PaymentCelebration from './PaymentCelebration.jsx';
import {createCelebrationAudio} from './celebration-audio.js';
import {CreateOuting,MoveBillOuting,AddExistingBill,OutingList,OutingDetails} from './Outings.jsx';
import {repeatBill} from './repeat-bill.js';
import FindFriends, {FriendRequests} from './FriendRequests.jsx';
import Scoreboard from './Scoreboard.jsx';
import OffsetHistory from './SmartOffset.jsx';

import {useAppNavigation} from "./useAppNavigation.js";

const RecordDebt=React.lazy(()=>import('./RecordDebt.jsx'));

export default function App({voiceServices}={}) {
  const flushEditor=useRef(null);
  const [celebrationAudio]=useState(()=>createCelebrationAudio());
  useEffect(()=>()=>celebrationAudio.dispose(),[celebrationAudio]);
  const [snapshot, setState] = useState(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [sending,setSending]=useState([]);
  const reporting=useRef(new Set()),generation=useRef(0);
  const state=React.useMemo(()=>sending.reduce(applyReport,snapshot),[sending,snapshot]);
  const [toast,setToast]=useState('');
  const [signupRecovery,setSignupRecovery]=useState(null);
  const nav=useAppNavigation(state?.user.whatsAppLinked ? state : null,flushEditor,setError);
  const {route,editor,modal}=nav;
  const lastTap=useRef(0);
  const currentScreen=useRef();
  currentScreen.current={route,modal};
  const view=({outings:'bills',outing:'bills',bill:'bills',editor:'overview'})[route.screen] || route.screen;
  const billSection=['outings','outing'].includes(route.screen)?'outings':'bills';
  const detailId=route.screen==='bill'?route.id:null, outingId=route.screen==='outing'?route.id:null;
  const paymentTab=route.tab || 'owe';
  const openBill=id=>nav.open({screen:'bill',id});
  const openOuting=id=>nav.open({screen:'outing',id});
  const [connection,setConnection]=useState({offline:false,lastSync:null});
  const setModal=value=>{if(connection.offline&&['profile','addFriend','payment','createOuting','renameOuting','moveOuting','existingOuting','invite'].includes(value?.type)){setToast('Connect to update payments, friends or your profile.');return;}nav.openModal(value);};
  useEffect(()=>{registerWorker();},[]);
  useEffect(()=>{window.scrollTo(0,0);},[view,detailId,outingId,!!editor]);
  const [inviteToken] = useState(() =>
    new URLSearchParams(location.hash.slice(1)).get("join"),
  );
  const [invite, setInvite] = useState(null),
    [filter, setFilter] = useState("recent"),
    [search, setSearch] = useState("");
  const refresh = useCallback(async ({sync=true}={}) => {
    const session=token(),version=++generation.current;
    if (!session) {setState(null);setLoading(false);return;}
    try {
      const loaded=await loadState({request,token:session,currentToken:token});
      if(token()!==session||generation.current!==version)return;
      setOffline(loaded.offline);setConnection(loaded);setState(old=>loaded.offline&&old&&old.user.id===loaded.state?.user.id?old:loaded.state);setError('');
      if(loaded.authRequired){setError('Recover your profile to continue. Unsent bills stay on this device.');return;}
      if(loaded.state?.user.whatsAppLinked&&!loaded.offline&&sync){
        await synchronize();
        if(token()!==session||generation.current!==version)return;
        const fresh=await loadState({request,token:session,currentToken:token});if(token()!==session||generation.current!==version)return;setState(old=>fresh.offline&&old&&old.user.id===fresh.state?.user.id?old:fresh.state);setOffline(fresh.offline);setConnection(fresh);
      }
    } catch (e) { if(!e.stale)setError(e.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    refresh();
    if (inviteToken)
      request(`/invite/${inviteToken}`)
        .then(setInvite)
        .catch((e) => setError(e.message));
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 30000);
    const visible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", visible);
    const online=()=>refresh(),lost=()=>{setOffline(true);setConnection(c=>({...c,offline:true}));};
    const invalid=()=>{setState(null);setError('Recover your profile to continue. Unsent bills have been preserved.');};
    const changed=e=>{if(e.key==='tab-together-session'){setState(null);refresh();}};
    window.addEventListener('offline',lost);window.addEventListener('online',online);window.addEventListener('paisay-network-lost',lost);window.addEventListener('paisay-auth-invalid',invalid);window.addEventListener('storage',changed);
    const channel=typeof BroadcastChannel!=='undefined'?new BroadcastChannel('paisay-offline-v1'):null;
    if(channel)channel.onmessage=()=>{signal();refresh({sync:false});};
    const workerMessage=event=>{if(event.data?.type==='offline-queue-changed')signal();refresh({sync:false});};
    window.addEventListener('paisay-link-required',workerMessage);
    navigator.serviceWorker?.addEventListener('message',workerMessage);
    return () => {
      clearInterval(timer);channel?.close();window.removeEventListener('offline',lost);window.removeEventListener('online',online);window.removeEventListener('paisay-network-lost',lost);window.removeEventListener('paisay-auth-invalid',invalid);window.removeEventListener('storage',changed);navigator.serviceWorker?.removeEventListener('message',workerMessage);
      window.removeEventListener('paisay-link-required',workerMessage);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh, inviteToken]);
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(""), 4500);
      return () => clearTimeout(timer);
    }
  }, [toast]);
  const notify = (message) => setToast(message);
  const run = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      setError(e.message);
      return null;
    }
  };
  const people = state?.people || [],
    user = state?.user,
    bills = state?.bills || [],
    debts = state?.debts || [];
  useEffect(()=>{
    if(connection.offline||!state?.user.whatsAppLinked)return;
    const session=token();
    if(!session)return;
    let active=true;
    void warmProfilePhotos([state.user,...(state.people||[])],session,()=>active);
    return()=>{active=false;};
  },[state,connection.offline]);
  const outings=state?.outings||[],outing=outings.find(o=>o.id===outingId);
  const [localDrafts,setLocalDrafts]=useState([]);
  useEffect(()=>{
    if(!user)return;
    let active=true,revision=0;
    const update=async()=>{const current=++revision;const rows=await deviceDrafts(user.id);if(active&&current===revision)setLocalDrafts(rows);};
    update();
    window.addEventListener('tab-drafts-changed',update);window.addEventListener('paisay-offline-changed',update);window.addEventListener('storage',update);
    return()=>{active=false;window.removeEventListener('paisay-offline-changed',update);window.removeEventListener('tab-drafts-changed',update);window.removeEventListener('storage',update);};
  },[user?.id]);
  const guestView=g=>({...g,rawName:g.name,name:guestLabel(g)});
  const ownGuests=(state?.guests||[]).map(guestView);
  const editorPeople=[...people,...ownGuests];
  const historicalGuests=(state?.billGuests||[]).map(guestView);
  const [deletingGuest,setDeletingGuest]=useState(null);
  async function removeGuest(guest){
    if(deletingGuest||!window.confirm(`Delete ${guest.rawName} from your guest list? Their existing bills and balances will stay available.`))return;
    setDeletingGuest(guest.id);
    try{
      await request('/guests/'+encodeURIComponent(guest.id),{method:'DELETE'});
      await refresh();
      notify('Guest deleted from your list');
    }catch(e){setError(e.message);}
    finally{setDeletingGuest(null);}
  }
  async function addGuest(name){
    const guest=connection.storageError&&!connection.offline?
      await request('/guests',{method:'POST',body:{id:newGuestId(),name}}):await queueGuest(user.id,name);
    setState(s=>s?.user.id===user.id?{...s,guests:[...(s.guests||[]).filter(p=>p.id!==guest.id),guest]}:s);
    void scheduleSync();
    if(!connection.offline)void refresh();
    return guest;
  }
  const visiblePeople=[...editorPeople,...historicalGuests];
  const person = (personId) =>
    visiblePeople.find((p) => p.id === personId) || { name: "Friend", id: personId };
  const outstanding = debts.filter((d) => d.status !== "confirmed");
  const owe = outstanding
    .filter((d) => d.debtor_id === user?.id)
    .reduce((sum, d) => sum + payableAmount(d), 0);
  const owed = outstanding
    .filter((d) => d.creditor_id === user?.id)
    .reduce((sum, d) => sum + payableAmount(d), 0);
  const unread = state?.events.filter((e) => !e.is_read).length || 0;
  const startBill = () => setModal({ type: "billType",outingId:outing?.id });
  const startSelectedBill = (kind) => {

    nav.openFreshEditor(kind,modal?.outingId);
  };
  const localServerIds=new Set(localDrafts.map(d=>d.bill.id||d.id));
  const homeDrafts=[...localDrafts,...bills.filter(b=>b.status==='draft'&&b.creatorId===user?.id&&!localServerIds.has(b.id))
    .map(b=>({id:b.id,bill:{...b,_localDraftId:b.id},serverOnly:true}))];
  const [discarding,setDiscarding]=useState(null);
  async function discardDraft(d,remote){
    if(discarding)return;
    const serverId=d.bill.id||remote?.id;
    if(serverId&&!window.confirm('Discard “'+(d.bill.title||'Untitled bill')+'” from your saved drafts?'))return;
    setDiscarding(d.id);
    try{
      if(serverId)await request('/bills/'+encodeURIComponent(serverId)+'/discard',{
        method:'POST',body:{version:d.bill.version??remote?.version}
      });
      if(!d.serverOnly)await deleteDeviceDraft(user.id,d.id);
      setLocalDrafts(rows=>rows.filter(row=>row.id!==d.id));
      if(serverId){
        setState(s=>s&&({...s,bills:s.bills.filter(b=>b.id!==serverId)}));
        await refresh({sync:false});
      }
      if(route.correctDraftId===d.id)nav.open({screen:'overview'},{replace:true});
      notify('Draft discarded.');
    }catch(e){setError(e.message);}
    finally{setDiscarding(null);}
  }
  const correction=homeDrafts.find(row=>row.id===route.correctDraftId)?.bill;
  const knownBills=useRef(bills);
  knownBills.current=bills;
  async function openVoiceResult(proposal,type,original,signal,draftId){
    let base=original;
    let stale=false;
    if(original._localDraftId){
      const rows=await deviceDrafts(user.id);
      const saved=rows.find(row=>row.id===original._localDraftId);
      const remote=knownBills.current.find(b=>b.id===original.id);
      if((!saved&&!remote)||remote?.status==='published')throw Error('This draft is no longer editable. Open your bills to see its current status.');
      if(remote && remote.version!==original.version)throw Error('The online bill changed. Open the latest bill before correcting it.');
      base=saved?.bill||{...remote,_localDraftId:original._localDraftId};
      stale=JSON.stringify(draftSnapshot(base))!==JSON.stringify(draftSnapshot(original)) || base._queueId!==original._queueId;
    }else if(type==='ride'){
      base={...newRideBill(user.id),participants:[],paidBy:'',fareCents:null,items:[],title:'inDrive ride'};
    }
    signal.throwIfAborted();
    const patch=proposalForEditor(proposal,type,!!original._localDraftId);
    const eligible=editorPeople.filter(p=>p.guest||(base.participants.includes(p.id)||p.claimed&&
      (p.id===user.id||!state.friendIds||state.friendIds.includes(p.id)))&&
      (!base.outingId||outings.find(o=>o.id===base.outingId)?.members.includes(p.id)));
    const preview=previewVoiceBill(base,patch,eligible,user.id,{},original);
    const review=stale||preview.needs.length?{proposal:patch,original,stale,eligibleIds:eligible.map(p=>p.id)}:null;
    const next=review?base:preview.bill;
    nav.openEditor({...next,...!original._localDraftId?{_draftDefaults:draftDefaults(original)}:{},_localDraftId:draftId,guidedDraft:true,entryMode:'manual',waitingForScan:false},{
      replace:!!original._localDraftId,voice:{review,notes:review?[]:patch.questions},
    });
  }
  const Editor = editor?.kind === "ride" ? RideEditor : BillEditor;
  const navigate = (target,tab) => {
    nav.open(target==='payments' ? {screen:target,tab:tab || (route.screen==='payments' ? paymentTab : 'owe')} : {screen:target});
    setFilter("recent");
    setSearch("");
  };
  useEffect(() => {
    const context = document.modelContext;
    if (!context?.registerTool || !state?.user.whatsAppLinked) return;
    const lifecycle = new AbortController();
    Promise.resolve(
      context.registerTool(
        {
          name: "read_my_balances",
          description:
            "Read the current user’s balances still to pay in integer paisa, excluding payments awaiting confirmation.",
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          annotations: { readOnlyHint: true },
          execute: (input) => {
            if (
              !input ||
              typeof input !== "object" ||
              Object.keys(input).length
            )
              throw Error("No arguments accepted.");
            return {
              currency: "PKR",
              youOwe: owe,
              owedToYou: owed,
              pendingRequests: outstanding.filter(
                (d) => d.debtor_id === user.id || d.creditor_id === user.id,
              ).length,
            };
          },
        },
        { signal: lifecycle.signal },
      ),
    ).catch(() => {});
    return () => lifecycle.abort();
  }, [state, owe, owed]);
  const onBoard = async (name, recovery, username, email) => {
    const data = await request(recovery ? "/recover" : "/register", {
      method: "POST",
      body: recovery
        ? { code: recovery }
        : { name, username, email, inviteToken },
    });
    if(data.recoveryCode)setSignupRecovery(data.recoveryCode);
    await saveSession(data.token);
    await refresh();
    if (!recovery) {
      history.replaceState(history.state, "", location.pathname + location.search);
      setInvite(null);
    }
  };
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      notify("Copied to clipboard");
    } catch {
      setModal({ type: "copy", text });
    }
  };
  const inviteLink = async (friend) => {
    const data = await request(`/friends/${friend.id}/invite`, {
      method: "POST",
    });
    setModal({
      type: "invite",
      name: friend.name,
      url: `${location.origin}/#join=${data.inviteToken}`,
    });
  };
  const quickPaid=debt=>{
    if(reporting.current.size||Date.now()-lastTap.current<450)return;
    lastTap.current=Date.now();
    setToast('');
    void action(debt,'paid').catch(e=>notify(e.message));
  };
  const undoReport=async payment=>{
    nav.closeOverlay();
    try{
      await request('/repayments/'+encodeURIComponent(payment.id)+'/action',{method:'POST',body:{action:'undo'}});
      notify('Payment report undone.');
    }catch(e){notify(e.message);}
    finally{await refresh({sync:false});}
  };
  const action = async (debt, type, fields = {}) => {
    if(connection.offline){notify('Connect to update payments. Nothing has been submitted.');return;}
    const rows=debt.debts||[debt];
    const body=['paid','received'].includes(type)?{
      revisions:Object.fromEntries(rows.map(d=>[d.id,d.revision||0])),
      debtIds:fields.debtIds||rows.map(d=>d.id),amountCents:fields.amountCents??payableAmount(debt),
      requestId:fields.requestId||id(),reference:fields.reference,note:fields.note
    }:{action:type,...fields};
    if(type==='paid'){
      const session=token(),key=user.id+':'+debt.creditor_id;
      if(reporting.current.has(key))return;
      const origin=currentScreen.current;
      const preview=previewReport(user,debt,body);
      reporting.current.add(key);
      setSending(list=>[...list,preview]);
      celebrationAudio.prime();
      try{
        const result=await request('/repayments',{method:'POST',body});
        if(token()!==session)return;
        if(!['pending','confirmed'].includes(result.status))throw Error('This report is no longer active. Check your balance.');
        setState(current=>applyReport(current,result));
        if(origin.route!==currentScreen.current.route||origin.modal!==currentScreen.current.modal){
          celebrationAudio.stop();
          notify('Payment recorded. Check Payments for its status.');
          return;
        }
        setModal({type:'celebration',payment:{id:result.id,amount:result.amount,recipient:person(debt.creditor_id).name,confirmed:result.status==='confirmed'}});
      }catch(error){
        celebrationAudio.stop();
        if(error.network||error.status>=500){
          throw Error('Could not verify the report. Check Pending before trying again.');
        }
        throw error;
      }finally{
        reporting.current.delete(key);
        setSending(list=>list.filter(p=>p.id!==preview.id));
        if(token()===session)void refresh({sync:false});
      }
      return;
    }
    await request(type==='received'?'/repayments/received':debt.repaymentId?`/repayments/${encodeURIComponent(debt.repaymentId)}/action`:`/debts/${debt.id}/action`,{method:'POST',body});
    setModal(null);
    await refresh();
    notify(
      ["confirm","received"].includes(type)
        ? "Payment confirmed. Balances updated."
        : "Payment request updated",
    );
  };
  const detail = bills.find((b) => b.id === detailId);
  const recoveryCode=signupRecovery || (modal?.type==='recovery' && modal.code);
  const recoveryDialog=recoveryCode && (
    <Modal title="Keep your recovery code safe" onClose={()=>signupRecovery?setSignupRecovery(null):setModal(null)}>
      <p className="muted">Save this private code to reopen your profile on another device. Anyone with it can access your account.</p>
      <textarea aria-label="Recovery code" readOnly rows={3} value={recoveryCode}/>
      <button className="button primary full" onClick={async e=>{
        const field=e.currentTarget.previousElementSibling;
        try{await navigator.clipboard.writeText(recoveryCode);notify('Recovery code copied.');}
        catch{field.focus();field.select();}
      }}><Copy size={17}/> Copy recovery code</button>
      <small>Creating a new code replaces your previous recovery code.</small>
    </Modal>
  );
  if(user && user.whatsAppLinked!==true)return (
    <main className="link-onboarding">
      <section className="card">
        <h1>Link your WhatsApp to continue</h1>
        {connection.offline?<p>Connect to the internet to verify your number on this device.</p>:
          <WhatsAppLink required key={user.id} onLinkChanged={refresh}/>}
        {error&&<p role="alert">{error}</p>}
        {connection.offline&&<button className="button" onClick={()=>refresh()}>Try again</button>}
      </section>
      {recoveryDialog}
    </main>
  );
  return (
    <div className={`app-shell ${editor && editor.kind !== 'ride' ? 'paisay-option-one paisay-food'
      : route.screen==='overview' ? 'paisay-option-one paisay-home' : ''}`}>
      {modal?.type==='ledger'&&<Modal title={person(modal.id).name} onClose={()=>setModal(null)}><Ledger onQuickPaid={quickPaid} state={state} friend={person(modal.id)} person={person} open={setModal} onBill={openBill} offline={connection.offline}/></Modal>}
      {modal?.type==='spending'&&<Modal title="My spending" onClose={()=>setModal(null)}><Spending state={state} onBill={openBill}/></Modal>}
      {modal?.type==='offsets'&&<Modal title="Smart Offset breakdown" onClose={()=>setModal(null)}><OffsetHistory user={user} person={person} {...modal} onBill={openBill}/></Modal>}
      {modal?.type==='celebration'&&<PaymentCelebration onUndo={undoReport} key={modal.payment.id} payment={modal.payment} audio={celebrationAudio} onClose={nav.closeOverlay}/>}
      {modal?.type==='navigation' && <Modal title="Menu" className="navigation-drawer" onClose={()=>setModal(null)}>
        <nav className="app-menu" aria-label="Destinations">
          {[[ 'overview','Home',LayoutDashboard ],['bills','Your bills',Receipt],['payments','Your payments',Wallet],['friends','Friends',Users],['outings','Outings & trips',MapPin],['activity','Activity',Bell],...(user?.isAdmin&&!connection.offline?[['admin','Admin dashboard',ShieldCheck]]:[])].map(([key,label,Icon])=>(
            <button className={key==='activity'?'mobile-activity':''} key={key} onClick={()=>navigate(key)}><Icon size={19}/>{label}</button>
          ))}
        </nav>
      </Modal>}
      <div className="main-shell">
        <header className="topbar">
          <button className="icon-button" disabled={!user} aria-label="Open menu" aria-haspopup="dialog" aria-expanded={modal?.type==='navigation'} onClick={()=>setModal({type:'navigation'})}><Menu/></button>
          {route.screen==='overview' && <span className="paisay-wordmark" aria-label="Paisay Dou"><span>Paisay Dou</span><b aria-hidden="true">$</b></span>}
          <span className="breadcrumb">
            Your space <ChevronRight size={14} />{" "}
            {editor
              ? "New bill"
              : detail
                ? "Bill details"
                : outing ? "Outing details"
                : {
                    overview: "Home",
                    bills: billSection==="outings"?"Outings & trips":"Your bills",
                    payments: "Your payments",
                    friends: "Friends",
                    activity: "Activity", admin:"Admin dashboard",
                  }[view]}
          </span>
          <div className="top-actions">
            <span className="currency-label">
              PKR <span>Pakistani rupee</span>
            </span>
            <button
              className="icon-button notification-button"
              aria-label="Open activity"
              onClick={() => navigate("activity")}
            >
              <Bell size={20} />
              {unread > 0 && <i />}
            </button>
            <button
              className="profile-button"
              disabled={connection.offline} title={connection.offline?"Connect to edit your profile":undefined} aria-label="Edit your profile"
              onClick={() => user && setModal({ type: "profile" })}
            >
              <Avatar person={user} name={user?.name || "You"} small />
            </button>
          </div>
        </header>
        <main>
          {!user&&!loading&&<p className="notice">Connect and sign in once on this device before using Paisay Dou offline.</p>}
          {user&&<OfflinePanel user={user} people={editorPeople} connection={connection} onSync={()=>refresh()} onOpen={openBill} onClear={all=>{if(all)setLocalDrafts([]);setConnection(c=>({...c,lastSync:null}));if(all){setState(null);setError('Offline data cleared. Connect to load this profile again.');}}} onEdit={(row,copy=false)=>{const b={...row.payload.bill,...row.payload.base?{id:row.payload.base.id,version:row.payload.base.version}:{}};if(copy){delete b.id;delete b.version;}nav.openEditor({...b,entryMode:'manual',...copy?{}:{_queueId:row.operationId},_localDraftId:id()});}}/>}
          {error && (
            <div className="notice error" role="alert">
              <AlertCircle size={18} />
              <span>{error}</span>
              <button onClick={() => setError("")} aria-label="Dismiss error">
                <X size={16} />
              </button>
            </div>
          )}
          {user && !connection.offline && (!user.emailVerified || !user.emailConfigured) && (
            <div className="notice">
              <Bell size={18} />
              <span>
                {!user.emailConfigured
                  ? "Email sender setup is pending. In-app payment updates work normally."
                  : "Verify your email to receive bill shares and payment approval requests."}
              </span>
              <button
                className="text-button"
                onClick={() => setModal({ type: "profile" })}
              >
                Email settings
              </button>
            </div>
          )}
          {user && state?.emailDelivery?.failed > 0 && (
            <div className="notice">
              <AlertCircle size={18} />
              <span>
                Some notification emails could not be sent. Your payment records
                are safe.
              </span>
              <button
                className="text-button"
                onClick={() => setModal({ type: "profile" })}
              >
                Retry in profile
              </button>
            </div>
          )}
          {user&&!loading&&!editor&&!outing&&<TransferInbox state={state} refresh={refresh} offline={connection.offline}/>}
          {user&&!loading&&!editor&&!detail&&!outing&&homeDrafts.length>0&&<section className="resume-drafts">
            <strong>Saved drafts</strong>
            {homeDrafts.map(d=>{
              const title=d.bill.title||'untitled bill';
              const remote=bills.find(b=>b.id===(d.bill.id||d.id));
              const needsConnection=connection.offline&&!!(d.bill.id||remote);
              return <div className="draft-row" key={d.id}>
                <strong className="draft-title">{title}</strong>
                <div className="draft-actions">
                  <button className="button" aria-label={'Continue '+title} onClick={()=>{
                    if(remote?.status==='published'){void deleteDeviceDraft(user.id,d.id);openBill(remote.id);return;}
                    nav.openEditor(!d.bill.id&&remote?.creatorId===user.id?{...d.bill,id:remote.id,version:1}:d.bill);
                  }}>Continue</button>
                  {!d.bill.receipts&&route.screen==='overview'&&!connection.offline&&<button className="text-button" aria-label={'Use microphone for '+title}
                    onClick={()=>nav.open({screen:'overview',correctDraftId:d.id})}>Add more by voice</button>}
                  <button className="text-button draft-discard" disabled={needsConnection||discarding!==null}
                    onClick={()=>discardDraft(d,remote)}>{discarding===d.id?'Discarding…':'Discard'}</button>
                </div>
                {needsConnection&&<small>Connect to discard this saved draft.</small>}
              </div>;
            })}
          </section>}
          {loading ? (
            <div className="loading">
              <Loader2 className="spin" /> Opening your tab…
            </div>
          ) : !user ? (
            <>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">GOOD FOOD. FAIR SHARES.</div>
                  <h1>
                    Let’s settle up<span>.</span>
                  </h1>
                  <p>All your shared moments, without the mental math.</p>
                </div>
              </div>
              {connection.offline&&<p className="notice" role="status">Connect once and sign in on this device before using Paisay Dou offline.</p>}
              <Onboarding invite={invite} onSubmit={onBoard} />
            </>
          ) : editor ? (
            <Editor
              key={editor._localDraftId||editor.id||'new'}
              offline={connection.offline}
              onAddGuest={addGuest}
              onPersist={async(bill,publish)=>{
                if(publish){const row=bill._queueId?await editQueued(user.id,bill._queueId,bill):await enqueue(user.id,bill,{queuedOffline:connection.offline});signal();await scheduleSync();return {_queued:true,id:row.operationId};}
                if(connection.offline)return {_local:true};
                if(billAudience(bill).some(id=>ownGuests.some(g=>g.id===id&&g.pending))){
                  const pending=await syncGuests({userId:user.id,token:token()},offlineStore);
                  if(billAudience(bill).some(id=>pending.has(id)))return {_local:true};
                }
                const {_savedOnDevice,_draftDefaults,...serverBill}=bill;
                return request(bill.id?`/bills/${bill.id}`:'/bills',{method:bill.id?'PUT':'POST',body:{bill:serverBill,version:bill.version,...!bill.id?{draftKey:bill._localDraftId}:{}}});
              }}
              scanConsentOpen={modal?.type==='scanConsent'}
              onScanConsent={open=>open ? nav.openModal({type:'scanConsent'}) : nav.closeOverlay()}
              flushRef={flushEditor}
              initial={editor}
              initialVoice={nav.voice}
              onAddMoreVoice={!editor._queueId&&!connection.offline ? draftId=>nav.open({screen:'overview',correctDraftId:draftId},{replace:true}) : undefined}
              outings={outings}
              people={[...editorPeople,...historicalGuests.filter(p=>billAudience(editor).includes(p.id))]
                .filter(p=>p.guest||(!editor.outingId||outings.find(o=>o.id===editor.outingId)?.members.includes(p.id))&& (p.claimed||editor.participants.includes(p.id)))}
              user={user}
              onProfile={() => setModal({ type: "profile" })}
              onClose={() => nav.back()}
              onSaved={async (bill) => {
                if(bill._queued || bill._local){
                  nav.back();
                  notify(bill._queued
                    ? (connection.offline?'Saved on this phone. Will send when online.':'Saved on this phone. Sending your bill…')
                    : 'Draft saved on this device.');
                  if(bill._queued && !connection.offline)await refresh();
                  return;
                }
                await refresh();
                nav.open({screen:'bill',id:bill.id},{replace:true,skipSave:true});
                notify(
                  bill.status === "draft"
                    ? "Draft saved"
                    : "Shares sent to everyone’s activity inbox",
                );
              }}
              notify={notify}
            />
          ) : detail ? (
            <BillDetails allDebts={debts} onQuickPaid={quickPaid} controls={detail.groupSettlement?<p>Approved group settlement</p>:<BillChanges key={detail.id+':'+detail.version} state={state} bill={detail} user={user} person={person} people={visiblePeople} debts={debts.filter(d=>d.bill_id===detail.id)} offline={connection.offline} refresh={refresh} discard={()=>discardDraft(homeDrafts.find(d=>d.bill.id===detail.id)||{id:detail.id,bill:detail,serverOnly:true},detail)}/>} offline={connection.offline}
              bills={bills}
              onOffsets={connection.offline?undefined:fields=>setModal({type:"offsets",...fields})}
              repayments={state.repayments || []}
              bill={detail}
              outing={outings.find(o=>o.id===detail.outingId)}
              onOpenOuting={()=>openOuting(detail.outingId)}
              onMoveOuting={()=>setModal({type:'moveOuting',bill:detail})}
              onRepeat={detail.directDebt?undefined:()=>{
                const foreign=billAudience(detail).filter(id=>state.billGuests?.some(g=>g.id===id));
                nav.openEditor(repeatBill(detail,foreign));
                notify(foreign.length?'Choose your own guests and review the open shares and payers.':'New draft ready. Review the amount and payer before sending.');
              }}
              debts={debts.filter((d) => d.bill_id === detail.id)}
              person={person}
              user={user}
              onBack={() => nav.back({screen:"bills"})}
              onEdit={() => nav.openEditor(detail)}
              onEnableClaims={()=>run(async()=>{
                await request(`/bills/${detail.id}/claim-code`,{method:'POST',body:{version:detail.version}});
                await refresh({sync:false});
              })}
              onRefreshClaims={()=>refresh({sync:false})}
              onAction={(debt, type) =>
                type === "accept"
                  ? run(() => action(debt, type))
                  : setModal({ type: "payment", debt, action: type })
              }
              onCopy={copy}
            />
          ) : outing ? (
            <OutingDetails offline={connection.offline} onOffsets={filters=>setModal({type:'offsets',...filters})} key={outing.id} outing={outing} bills={bills} debts={debts} user={user} person={person} onBack={()=>nav.back({screen:'outings'})} onOpen={openBill} onCreate={startBill} onRename={()=>setModal({type:'renameOuting',outing})} onAddExisting={()=>setModal({type:'existingOuting',outing})} onPaid={debt=>setModal({type:'payment',debt,action:'paid'})} onReceived={debt=>setModal({type:'payment',debt,action:'received'})}/>
          ) : (
            <>
              {invite && (
                <div className="notice">
                  <Users size={18} />
                  <span>
                    {invite.invitedBy} invited you as {invite.name}.
                  </span>
                  <button
                    className="text-button"
                    onClick={() =>
                      run(async () => {
                        await request(`/invite/${inviteToken}/claim`, {
                          method: "POST",
                        });
                        setInvite(null);
                        history.replaceState(history.state, "", location.pathname + location.search);
                        await refresh();
                        notify("Invitation accepted");
                      })
                    }
                  >
                    Join with my profile
                  </button>
                </div>
              )}
              {view==='admin'&&user.isAdmin&&!connection.offline&&<AdminDashboard key={user.id} onUpdated={()=>refresh({sync:false})}/>}
              {view!=='admin'&&view!=='overview' && <div className={view==='payments'?'page-heading payments-heading':'page-heading'}><h1>{view==='bills'?(billSection==='outings'?'Outings & trips':'Your bills'):view==='payments'?'Your payments':view==='friends'?'Friends':'Activity'}</h1>
                {view==='activity' && <button className="button" onClick={()=>setModal({type:'spending'})}><ChartColumn size={18} aria-hidden="true"/> My spending</button>}
                {view==='friends' && <button className="button" onClick={()=>setModal({type:'addFriend'})}>Add a friend</button>}
                {view==='payments' && <button className="button" disabled={connection.offline} onClick={()=>setModal({type:'paymentTools'})}>
                  More{state.groupPlans?.some(p=>p.status==='pending')?' · Plans pending':' …'}
                </button>}
                {view==='bills' && billSection==='bills' && <button className="button" onClick={startBill}>New split</button>}
              </div>}
              {view==='bills'&&billSection==='outings'&&<OutingList offline={connection.offline} outings={outings} bills={bills} debts={debts} onOpen={openOuting} onCreate={()=>setModal({type:'createOuting'})}/>}
              {["overview","payments"].includes(view) && <HomeOverview onQuickPaid={quickPaid} onRecordDebt={()=>setModal({type:"recordDebt"})} key={view} paymentsPage={view==="payments"} initialFilter={paymentTab} onPayments={tab=>navigate("payments",tab)} onChangeFilter={tab=>nav.open({screen:"payments",tab})} offline={connection.offline} onOffsets={connection.offline?undefined:fields=>setModal({type:"offsets",...fields})} debts={debts} repayments={state.repayments || []} user={user} person={person} bills={bills} onOpen={openBill} onAction={(debt, action) => setModal({ type: 'payment', debt, action })} onCreate={startSelectedBill}/>}
              {modal?.type==='paymentTools'&&<Modal title="More payment options" onClose={nav.closeOverlay}>
                <button className="button primary full" disabled={connection.offline} onClick={()=>setModal({type:'recordDebt',direction:paymentTab==='owed'?'they_owe':'i_owe'})}><Plus size={17}/> Record a debt</button>
                <GroupSettlements state={state} offline={connection.offline} person={person} onBill={openBill} refresh={refresh}/>
              </Modal>}
              {route.screen==='overview' && !modal && (!route.correctDraftId||correction) &&
                <SpeakBill key={user.id+':'+(route.correctDraftId||'new')} user={user} correction={correction} offline={connection.offline}
                  onReturn={()=>nav.openEditor(correction,{replace:true})} onResult={openVoiceResult} onDebt={debt=>setModal({type:'recordDebt',debt})} {...voiceServices}/>}
              {route.screen==='overview' && route.correctDraftId && !correction &&
                <button className="text-button" onClick={()=>nav.open({screen:'overview'},{replace:true})}>Back to Home</button>}
              {view === "bills" && billSection==='bills' && (
                <section className="card">
                  <div className="list-toolbar">
                    <div className="tabs">
                      {[
                        ["recent", "Recent bills"],
                        ["all", "All bills"],
                        ["draft", "Drafts"],
                        ["open", "Unsettled"],
                        ["settled", "Settled"],
                      ].map(([key, name]) => (
                        <button
                          key={key}
                          aria-pressed={filter === key}
                          className={filter === key ? "active" : ""}
                          onClick={() => setFilter(key)}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                    <div className="search-field">
                      <Search size={17} />
                      <input
                        aria-label="Search bills"
                        placeholder="Find a bill…"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                      />
                    </div>
                  </div>
                  <BillList
                    bills={(filter === "recent" && !search.trim() ? bills.slice(0,4) : bills).filter((b) => {
                      const settled =
                        b.status === "published" &&
                        debts
                          .filter((d) => d.bill_id === b.id)
                          .every((d) => d.status === "confirmed");
                      return (
                        billMatches(b,search,debts,person) &&
                        (filter === "recent" || filter === "all" ||
                          (filter === "draft" && b.status === "draft") ||
                          (filter === "open" &&
                            b.status === "published" &&
                            !settled) ||
                          (filter === "settled" && settled))
                      );
                    })}
                    debts={debts}
                    person={person}
                    onOpen={openBill}
                    onCreate={startBill}
                  />
                </section>
              )}
              {view === "friends" && (
                <>
                <FriendRequests visiblePeople={people} offline={connection.offline} requests={state.friendRequests} userId={user.id} onChanged={refresh}/>
                {ownGuests.length>0&&<section className="card">
                  <div className="section-heading"><h2>Guests</h2></div>
                  <div className="friends-grid">
                    {ownGuests.map(guest=><div className="card friend-card" key={guest.id}>
                      <div className="friend-top"><Avatar person={guest}/><span className="badge">{guest.pending?'Guest · Sync pending':'Guest'}</span></div>
                      <h3>{guest.rawName}</h3><button className="button full" onClick={()=>setModal({type:'ledger',id:guest.id})}>View ledger</button>
                      <button className="button danger full" type="button" aria-label={`Delete guest ${guest.rawName}`}
                        disabled={connection.offline||guest.pending||!!deletingGuest} onClick={()=>removeGuest(guest)}>
                        <Trash2 size={16}/> {deletingGuest===guest.id?'Deleting…':'Delete guest'}
                      </button>
                    </div>)}
                  </div>
                  {connection.offline&&<p className="footnote">Connect to delete a guest.</p>}
                </section>}
                <Scoreboard rows={state.scoreboard} people={people} userId={user.id}/>
                <div className="friends-grid">
                  {people
                    .filter((p) => p.id !== user.id)
                    .map((p, i) => {
                      const to = outstanding
                          .filter(
                            (d) =>
                              d.creditor_id === p.id && d.debtor_id === user.id,
                          )
                          .reduce((s, d) => s + remainingAmount(d), 0),
                        from = outstanding
                          .filter(
                            (d) =>
                              d.debtor_id === p.id && d.creditor_id === user.id,
                          )
                          .reduce((s, d) => s + remainingAmount(d), 0);
                      return (
                        <section className="card friend-card" key={p.id}>
                          <div className="friend-top">
                            <Avatar person={p} index={i} />
                            <span
                              className={`badge ${p.claimed ? "status-confirmed" : ""}`}
                            >
                              {p.claimed ? "Joined" : "Invite pending"}
                            </span>
                          </div>
                          <h2>{p.name}</h2><button className="button full" onClick={()=>setModal({type:'ledger',id:p.id})}>View ledger</button>
                          {p.username && <p className="muted">@{p.username}</p>}
                          <div className="friend-balances">
                            <span>
                              You owe <b>{money(to)}</b>
                            </span>
                            <span>
                              Owes you <b>{money(from)}</b>
                            </span>
                          </div>
                          {!p.claimed ? (
                            <button
                              className="button"
                              onClick={() => run(() => inviteLink(p))}
                            >
                              <Copy size={16} /> Get invitation link
                            </button>
                          ) : (
                            <span className="friend-joined">
                              <CheckCheck size={17} /> Ready for the next shared
                              meal
                            </span>
                          )}
                        </section>
                      );
                    })}
                  <button
                    className="add-friend-card"
                    disabled={connection.offline} title={connection.offline?"Connect to add friends":undefined} onClick={() => setModal({ type: "addFriend" })}
                  >
                    <span>
                      <Plus size={25} />
                    </span>
                    <h3>Bring a friend</h3>
                    <p>Find your friends and send a request.</p>
                  </button>
                </div>
                </>
              )}
              {view === "activity" && (
                <section className="card">
                  <ActivitySearch state={state} people={visiblePeople} person={person} open={setModal} onBill={openBill}>
                  <div className="section-heading">
                    <h2>Your inbox</h2>
                    <button
                      className="text-button"
                      onClick={() =>
                        run(async () => {
                          await request("/events/read", { method: "POST" });
                          await refresh();
                        })
                      }
                    >
                      <CheckCheck size={17} /> Mark all read
                    </button>
                  </div>
                  <FriendRequests visiblePeople={people} offline={connection.offline} requests={state.friendRequests} userId={user.id} onChanged={refresh}/>
                  {state.events.length ? (
                    state.events.map((e) => (
                      <button
                        key={e.id}
                        className={`activity-row ${!e.is_read ? "unread" : ""}`}
                        onClick={() => e.offset_id ? setModal({type:"offsets",offsetId:e.offset_id}) : e.friend_request_id ? navigate("friends") : e.bill_id && openBill(e.bill_id)}
                      >
                        <span className="activity-icon">
                          <Bell size={18} />
                        </span>
                        <span>
                          <strong>{e.message}</strong>
                          <small>
                            {new Date(e.created_at).toLocaleString("en-GB")}
                          </small>
                        </span>
                        <ChevronRight size={18} />
                      </button>
                    ))
                  ) : (
                    <Empty
                      icon={Bell}
                      title="A quiet inbox"
                      text="New bill assignments and payment updates will appear here."
                    />
                  )}
                  <p className="footnote">
                    Updates refresh while the app is open. Friend requests are accepted here or in Friends.
                  </p>
                  </ActivitySearch>
                </section>
              )}
            </>
          )}
          <footer className="page-footer">
            <span>
              Paisay dou $ <span>·</span> Good friends. Clear tabs.
            </span>
            <span>
              <ShieldCheck size={13} /> No payment gateway
            </span>
          </footer>
        </main>
      </div>
      {toast && (
        <div className="toast" role="status">
          <Check size={17} />
          {toast}
        </div>
      )}
      {modal?.type === "billType" && (
        <Modal title="What are we splitting?" onClose={() => setModal(null)}>
          <div className="bill-type-options">
            <button onClick={() => startSelectedBill("food")}>
              <span className="scan-icon">
                <Utensils size={25} />
              </span>
              <span>
                <strong>Food & receipts</strong>
                <small>Scan a bill and assign who had what.</small>
              </span>
              <ChevronRight size={18} />
            </button>
            <button onClick={() => startSelectedBill("ride")}>
              <span className="scan-icon">
                <Car size={25} />
              </span>
              <span>
                <strong>inDrive ride</strong>
                <small>Choose the passengers and split the fare equally.</small>
              </span>
              <ChevronRight size={18} />
            </button>
          </div>
        </Modal>
      )}
      {modal?.type==='createOuting'&&<CreateOuting people={people} user={user} onClose={()=>setModal(null)} onSubmit={async data=>{const created=await request('/outings',{method:'POST',body:data});await refresh();openOuting(created.id);notify('Outing created. Add your first expense.');}}/>}
      {modal?.type==='renameOuting'&&<NameModal title="Rename outing" label="Outing name" initialName={modal.outing.title} maxLength={120} button="Save name" onClose={()=>setModal(null)} onSubmit={async title=>{await request(`/outings/${modal.outing.id}`,{method:'PATCH',body:{title,version:modal.outing.version}});await refresh();setModal(null);notify('Outing renamed');}}/>}
      {modal?.type==='moveOuting'&&<MoveBillOuting bill={modal.bill} outings={outings} onClose={()=>setModal(null)} onSubmit={async target=>{await request(`/bills/${modal.bill.id}/outing`,{method:'PATCH',body:{outingId:target,version:modal.bill.version}});await refresh();setModal(null);notify('Bill organization updated. Repayments are unchanged.');}}/>}
      {modal?.type==='existingOuting'&&<AddExistingBill outing={modal.outing} bills={bills} user={user} onClose={()=>setModal(null)} onSubmit={async bill=>{await request(`/bills/${bill.id}/outing`,{method:'PATCH',body:{outingId:modal.outing.id,version:bill.version}});await refresh();setModal(null);notify('Bill added to the outing');}}/>}
      {modal?.type==='recordDebt'&&<React.Suspense fallback={null}><RecordDebt people={editorPeople.filter(p=>p.id!==user.id&&(p.claimed||p.guest&&!p.pending))}
        user={user} initialPerson={modal.selectedPerson} initialDebt={modal.debt} bills={bills} voiceServices={voiceServices} offline={connection.offline}
        onAddGuest={async name=>{
          const guest=await request('/guests',{method:'POST',body:{id:newGuestId(),name}});
          setState(s=>s?.user.id===user.id?{...s,guests:[...(s.guests||[]).filter(p=>p.id!==guest.id),guest]}:s);
          return guest;
        }}
        initialDirection={modal.direction} onClose={()=>setModal(null)} onSubmit={async fields=>{
          const recorded=await request('/direct-debts',{method:'POST',body:fields});
          setState(s=>s?.user.id===user.id?{...s,bills:[recorded,...s.bills.filter(b=>b.id!==recorded.id)]}:s);
          await refresh({sync:false});
          nav.open({screen:'bill',id:recorded.id},{replace:true});
          notify('Debt recorded');
        }}/></React.Suspense>}
      {modal?.type === "profile" && (
        <Profile
          user={user}
          emailDelivery={state.emailDelivery}
          onUpdated={refresh}
          onClose={() => setModal(null)}
          onSave={async (data) => {
            await request("/profile", { method: "PATCH", body: data });
            await refresh();
            notify("Profile saved");
          }}
          onRecovery={() =>
            run(async () => {
              const data = await request("/recovery-code", { method: "POST" });
              setModal({ type: "recovery", code: data.recoveryCode });
            })
          }
        />
      )}
      {modal?.type === "addFriend" && (
        <FindFriends visiblePeople={people} requests={state.friendRequests} userId={user.id} onChanged={refresh} onClose={() => setModal(null)}/>
      )}
      {modal?.type === "invite" && (
        <Modal title={`Invite ${modal.name}`} onClose={() => setModal(null)}>
          <p className="muted">
            Share this private, single-use link with {modal.name}. They’ll
            choose their name and see their assigned bills.
          </p>
          <div className="notice">
            <AlertCircle size={18} />
            <span>
              {location.hostname === "localhost"
                ? "This localhost link only works on this computer. For a phone on your Wi-Fi, replace localhost with this computer’s network IP."
                : "Their device must be able to reach this app’s address."}
            </span>
          </div>
          <textarea
            readOnly
            rows={4}
            value={modal.url}
            aria-label="Invitation link"
          />
          <button
            className="button primary full"
            onClick={() => copy(modal.url)}
          >
            <Copy size={17} /> Copy invitation
          </button>
        </Modal>
      )}
      {recoveryDialog}
      {modal?.type === "copy" && (
        <Modal title="Copy this text" onClose={() => setModal(null)}>
          <textarea
            aria-label="Text to copy"
            rows={5}
            readOnly
            value={modal.text}
          />
          <p className="muted">
            Select the text and copy it using your device’s menu.
          </p>
        </Modal>
      )}
      {modal?.type === "payment" && (
        <PaymentModal
          bills={bills}
          key={`${modal.debt.id}:${modal.action}`}
          modal={modal}
          person={person}
          onCopy={copy}
          onClose={() => setModal(null)}
          onSubmit={(fields) => action(modal.debt, modal.action, fields)}
        />
      )}
    </div>
  );
}

export { BalanceList } from './HomeOverview.jsx';
function BillList({ bills, debts, person, onOpen, onCreate }) {
  if (!bills.length)
    return (
      <Empty
        icon={Receipt}
        title="A clean slate"
        text="Add your first receipt and make splitting the bill the easy part."
      >
        <button className="text-button" onClick={onCreate}>
          Create a bill <Plus size={16} />
        </button>
      </Empty>
    );
  return (
    <div className="bill-list">
      {bills.map((b) => {
        const result = calculate(b),
          settled =
            b.status === "published" &&
            debts
              .filter((d) => d.bill_id === b.id)
              .every((d) => d.status === "confirmed");
        return (
          <button className="bill-row" key={b.id} onClick={() => onOpen(b.id)}>
            <span className="bill-icon">
              {b.directDebt ? <Wallet size={19}/> : b.kind === "ride" ? <Car size={19} /> : <Utensils size={19} />}
            </span>
            <span className="row-description">
              <strong>{b.title}</strong>
              <small>
                {b.directDebt ? <>{shortDate(b.date)} · Recorded debt</> : <>{shortDate(b.date)} <span>·</span> {b.participants.length}{" "}
                {b.participants.length === 1 ? "person" : "people"}{" "}
                <span>·</span> Paid by {(b.payments || [{ personId: b.paidBy }]).map(p => person(p.personId).name).join(" & ")}</>}
              </small>
            </span>
            <span className="bill-row-right">
              <strong>{money(result.total)}</strong>
              <Badge status={settled ? "settled" : b.status} />
            </span>
            <ChevronRight size={16} />
          </button>
        );
      })}
    </div>
  );
}
