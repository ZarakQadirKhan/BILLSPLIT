import PushSettings,{usePushOpen} from './PushSettings.jsx';
import FirstSteps,{SaveCode} from './FirstSteps.jsx';
import {applyReport,previewReport} from './payment-preview.js';
import GroupSettlements from './GroupSettlements.jsx';
import Activity from './Activity.jsx';
import {Ledger} from './Insights.jsx';
import ClaimItems,{ClaimDashboard,Invitations} from './ClaimItems.jsx';
import BillHistory from './BillHistory.jsx';
import {frequentFirst} from './workflow.js';
import './workflow.css';
import './mobile-navigation.css';
import BillChanges,{TransferInbox} from './BillChanges.jsx';
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  House, Equal, ShieldCheck, Settings,
  Plus,
  Receipt,
  Users,
  Bell,
  LayoutDashboard,
  Menu,
  Check,
  X,
  ChevronRight,
  Copy,
  AlertCircle,
  Loader2,
  Utensils,
  Car,
  MapPin,
  Trash2,
} from "lucide-react";
import {
  billAudience,
  newRideBill,
  money,
  id,
} from "../shared/calculations.js";
import { request, saveSession, token } from "./api.js";
import {
  Avatar,
  Modal,
  Onboarding,
  NameModal,
  Profile,
  PaymentModal,
} from "./ui.jsx";
import {draftDefaults} from './draft-work.js';
import SpeakBill from './SpeakBill.jsx';
import { previewVoiceBill, proposalForEditor } from '../shared/voice-bill.js';
import { draftSnapshot } from '../shared/bill-snapshot.js';
import {newGuestId} from '../shared/guests.js';
import {queueGuest,syncGuests,withLocalGuests} from './offline/guests.js';
import {guestViews,warmProfilePhotos} from './Avatar.jsx';
import {offlineStore} from './offline/storage.js';
import AdminDashboard from './AdminDashboard.jsx';
import QuickSplit from "./QuickSplit.jsx";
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

import {retryDelayMs,reachable,recordSync} from './offline/connection.js';

export default function App({voiceServices}={}) {
  const flushEditor=useRef(null);
  const [dockHost,setDockHost]=useState(null);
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
  const nav=useAppNavigation(state,flushEditor,setError);
  const {route,editor,modal}=nav;
  const [mobileQuery]=useState(()=>window.matchMedia?.('(max-width: 720px)'));
  const [mobile,setMobile]=useState(()=>!!mobileQuery?.matches);
  useEffect(()=>{
    const update=()=>setMobile(mobileQuery.matches);
    mobileQuery?.addEventListener('change',update);
    return ()=>mobileQuery?.removeEventListener('change',update);
  },[mobileQuery]);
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
  useEffect(()=>{window.scrollTo(0,0);},[route.screen,detailId,outingId,editor?._localDraftId]);
  const [inviteToken] = useState(() =>
    new URLSearchParams(location.hash.slice(1)).get("join"),
  );
  const [invite, setInvite] = useState(null),
    [filter, setFilter] = useState("all"),
    [search, setSearch] = useState("");
  // Signal readiness independently of the launch animation and any remaining sync.
  useEffect(()=>{
    if(!loading)window.dispatchEvent(new window.Event('paisay-ready'));
  },[loading]);
  const [syncing,setSyncing]=useState(false);
  const retry=useRef({step:0,busy:false});
  const [retryStep,setRetryStep]=useState(0);
  const changeStep=useCallback(step=>{
    retry.current.step=step;
    setRetryStep(step);
  },[]);
  const refresh = useCallback(async ({sync=true,initial=false,attempt=0,background=false}={}) => {
    if(background&&(retry.current.busy||retry.current.step))return;
    if(attempt&&retry.current.step!==attempt)return;
    retry.current.busy=true;
    if(!attempt)changeStep(0);
    let failed=false;
    const timing={},started=performance.now();
    const scores=currentScreen.current.route.screen==='friends';
    const onTiming=data=>Object.assign(timing,data);
    const session=token(),version=++generation.current;
    if (!session) {retry.current.busy=false;changeStep(0);setSyncing(false);setState(null);setLoading(false);return;}
    const slow=setTimeout(()=>{if(generation.current===version)setSyncing(true);},350);
    let resolved=false;
    if(initial&&!location.hash){
      void offlineStore.cached(session).then(async cached=>{
        const preview=cached&&await withLocalGuests(cached.state);
        if(!cached||resolved||generation.current!==version||token()!==session)return;
        setConnection({offline:true,lastSync:cached.lastSync});
        setSyncing(navigator.onLine!==false);
        setState(preview);
        setLoading(false);
      }).catch(()=>{});
    }
    const current=()=>token()===session && generation.current===version;
    const onPreview=initial&&!location.hash ? preview=>{
      if(!current()||currentScreen.current.route.screen!=='overview')return;
      resolved=true;
      setState(old=>old??preview);
      setConnection(c=>({...c,offline:true}));
      setSyncing(true);
      setLoading(false);
    }:undefined;
    const read=()=>loadState({request,token:session,currentToken:token,scores,onTiming,onPreview});
    async function unavailable(reason){
      failed=true;
      timing.failure=reason;
      // A slow ledger is not evidence of a lost network. Keep the last good
      // session usable until both the refresh and the independent check fail.
      const connected=await reachable();
      if(!current())return;
      if(!connected || initial || navigator.onLine===false){
        setOffline(true);
        setConnection(c=>({...c,offline:true}));
      }
    }
    function apply(loaded){
      setOffline(false);
      setConnection(loaded);
      setState(loaded.state);
      setError('');
      if(loaded.authRequired){timing.failure='Session expired';setError('Recover your profile to continue. Unsent bills stay on this device.');}
    }
    try {
      const loaded=await read();
      if(!current())return;
      resolved=true;
      if(initial)setLoading(false);
      if(loaded.offline){
        setState(old=>!initial && old?.user && old.user.id===loaded.state?.user.id?old:loaded.state);
        if(initial)setConnection(loaded);
        await unavailable(loaded.failure);
        return;
      }
      apply(loaded);
      if(loaded.state?.user && sync && !loaded.storageError){
        const idle=await synchronize();
        if(!current() || (idle!==false && !loaded.state.guests?.some(g=>g.pending)))return;
        const fresh=await read();
        if(!current())return;
        if(fresh.offline)await unavailable(fresh.failure);
        else apply(fresh);
      }
    } catch(e){
      if(!e.stale && current()){
        if(e.network || [408,500,502,503,504].includes(e.status))await unavailable(e.status?'Server '+e.status:'Network interruption');
        else {timing.failure='Refresh failed';setError(e.message);}
      }
    } finally {
      resolved=true;
      clearTimeout(slow);
      if(version===generation.current){
        recordSync({...timing,sync:Math.max(timing.connect||0,performance.now()-started)});
        retry.current.busy=false;
        changeStep(failed&&token()===session?attempt+1:0);
        setSyncing(false);
        setLoading(false);
      }
    }
  }, [changeStep]);
  const retrying=retryStep>0;
  useEffect(()=>{
    if(!retryStep || document.visibilityState==='hidden')return;
    const timer=window.setTimeout(()=>{
      if(document.visibilityState!=='hidden' && !retry.current.busy)return refresh({attempt:retryStep});
    },retryDelayMs(retryStep));
    return ()=>window.clearTimeout(timer);
  },[retryStep,refresh]);
  useEffect(()=>{
    if(!snapshot?.deferredActivity || connection.offline)return;
    const session=token();
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),10000);
    request('/state/activity',{signal:controller.signal}).then(extra=>{
      if(!controller.signal.aborted && token()===session)setState(old=>old?.deferredActivity?{
        ...old,claimSessions:extra.claimSessions??[],deferredActivity:false,events:extra.events??old.events,emailDelivery:extra.emailDelivery,
        user:{...old.user,whatsAppLinked:extra.whatsAppLinked}
      }:old);
    }).catch(()=>{}); // Next scheduled refresh also includes activity.
    return ()=>{clearTimeout(timeout);controller.abort();};
  },[snapshot?.deferredActivity,snapshot?.user.id,connection.offline]);
  useEffect(()=>{
    if(view==='friends' && snapshot?.needsScores && !connection.offline)refresh({sync:false,background:true});
  },[view,snapshot?.needsScores,connection.offline,refresh]);
  useEffect(() => {
    refresh({initial:true});
    if (inviteToken)
      request(`/invite/${inviteToken}`)
        .then(setInvite)
        .catch((e) => setError(e.message));
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh({background:true});
    }, 30000);
    const visible = () => {
      if (document.visibilityState === "visible" && !retry.current.busy) refresh();
    };
    document.addEventListener("visibilitychange", visible);
    const online=()=>{if(!retry.current.busy)refresh();},lost=()=>{
      setOffline(true);
      setConnection(c=>({...c,offline:true}));
      if(token()&&!retry.current.busy&&!retry.current.step)changeStep(1);
    };
    const invalid=()=>{changeStep(0);setState(null);setError('Recover your profile to continue. Unsent bills have been preserved.');};
    const changed=e=>{if(e.key==='tab-together-session'){setState(null);refresh();}};
    window.addEventListener('offline',lost);window.addEventListener('online',online);window.addEventListener('paisay-auth-invalid',invalid);window.addEventListener('storage',changed);
    const channel=typeof BroadcastChannel!=='undefined'?new BroadcastChannel('paisay-offline-v1'):null;
    if(channel)channel.onmessage=()=>{signal();refresh({sync:false,background:true});};
    const workerMessage=event=>{if(event.data?.type==='offline-queue-changed'){signal();refresh({sync:false,background:true});}};
    navigator.serviceWorker?.addEventListener('message',workerMessage);
    return () => {
      generation.current++;
      clearInterval(timer);channel?.close();window.removeEventListener('offline',lost);window.removeEventListener('online',online);window.removeEventListener('paisay-auth-invalid',invalid);window.removeEventListener('storage',changed);navigator.serviceWorker?.removeEventListener('message',workerMessage);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh, inviteToken, changeStep]);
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
    if(connection.offline||!state?.user)return;
    const session=token();
    if(!session)return;
    let active=true;
    void warmProfilePhotos([state.user,...(state.people||[])],session,()=>active);
    return()=>{active=false;};
  },[state,connection.offline]);
  usePushOpen(user?.id,nav,refresh);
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
  const guestView=React.useMemo(()=>guestViews([...(state?.guests||[]),...(state?.billGuests||[])]),
    [state?.guests,state?.billGuests]);
  const ownGuests=(state?.guests||[]).map(guestView);
  const editorPeople=[...people,...ownGuests];
  const historicalGuests=(state?.billGuests||[]).map(guestView);
  const [deletingGuest,setDeletingGuest]=useState(null);
  async function removeGuest(guest){
    if(deletingGuest||!window.confirm(`Delete ${guest.displayName} from your guest list? Their existing bills and balances will stay available.`))return;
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
      if(route.correctDraftId===d.id||detailId===serverId&&serverId)nav.open({screen:'overview'},{replace:true});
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
  const Editor = editor?.kind === "ride" ? RideEditor : editor?.entryMode==="quick" ? QuickSplit : BillEditor;
  const navigate = (target,tab) => {
    nav.open(target==='payments' ? {screen:target,tab:tab || (route.screen==='payments' ? paymentTab : 'owe')} : {screen:target});
    setFilter("all");
    setSearch("");
  };
  useEffect(() => {
    const context = document.modelContext;
    if (!context?.registerTool || !state?.user) return;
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
  function openTab(target){
    if(target===route.screen&&!route.correctDraftId)return window.scrollTo(0,0);
    navigate(target);
  }
  const detail = bills.find((b) => b.id === detailId);
  const recoveryCode=signupRecovery || (modal?.type==='recovery' && modal.code);
  const recoveryDialog=recoveryCode&&<SaveCode code={recoveryCode} signup={!!signupRecovery} onDone={()=>{
    if(!signupRecovery){setModal(null);return;}
    setSignupRecovery(null);
    setModal({type:'firstSteps'});
  }}/>;
  return (
    <div className={`app-shell ${editor && editor.kind !== 'ride' ? 'paisay-option-one paisay-food'
      : route.screen==='overview' ? 'paisay-option-one paisay-home' : view==='payments' ? 'wallet' : ''}`}>
      {modal?.type==='ledger'&&<Modal title={person(modal.id).name} onClose={()=>setModal(null)}><Ledger onQuickPaid={quickPaid} state={state} friend={person(modal.id)} person={person} open={setModal} onBill={openBill} offline={connection.offline}/></Modal>}
      {user&&modal?.type==='activity'&&<Activity state={state} people={visiblePeople} person={person}
        onBill={openBill} onFriends={()=>navigate('friends')} open={setModal} onClose={nav.closeOverlay}
        offline={connection.offline} refresh={refresh}/>}
      {modal?.type==='groupReview'&&<Modal title="Review settlement" onClose={nav.closeOverlay}>
        <GroupSettlements planId={modal.planId} state={state} offline={connection.offline} person={person} onBill={openBill} refresh={refresh}/>
      </Modal>}
      {modal?.type==='offsets'&&<Modal title="Smart Offset breakdown" onClose={()=>setModal(null)}><OffsetHistory user={user} person={person} {...modal} onBill={openBill}/></Modal>}
      {modal?.type==='celebration'&&<PaymentCelebration onUndo={undoReport} key={modal.payment.id} payment={modal.payment} audio={celebrationAudio} onClose={nav.closeOverlay}/>}
      {modal?.type==='navigation' && <Modal title="Menu" className="navigation-drawer" onClose={()=>setModal(null)}>
        <nav className="app-menu" aria-label="Destinations">
          {mobile?<button disabled={connection.offline} onClick={()=>setModal({type:'profile'})}><Settings size={19}/>Profile & settings</button>:[
              ['overview','Home',LayoutDashboard],['bills','Your bills',Receipt],['friends','Friends',Users],
              ['outings','Outings & trips',MapPin],
              ...user?.isAdmin&&!connection.offline?[['admin','Admin dashboard',ShieldCheck]]:[]
          ].map(([key,label,Icon])=>(
            <button key={key} onClick={()=>navigate(key)}><Icon size={19}/>{label}</button>
          ))}
        </nav>
      </Modal>}
      <div className="main-shell">
        {user&&<header className="topbar">
          <button className="icon-button" disabled={!user} aria-label="Open menu" aria-haspopup="dialog" aria-expanded={modal?.type==='navigation'} onClick={()=>setModal({type:'navigation'})}><Menu/></button>
          {route.screen==='overview' && <span className="paisay-wordmark" aria-label="Paisay Dou"><span>Paisay Dou</span><b aria-hidden="true">$</b></span>}
          {route.screen!=='overview' && (view==='payments'
            ? <h1 className="payments-title">Your payments</h1>
            : <strong className="screen-title">{editor?'New bill':detailId&&!detail?'Your items':detail?'Bill details':outing?'Outing details':
              view==='admin'?'Admin dashboard':view==='friends'?'Friends':billSection==='outings'?'Outings & trips':'Your bills'}</strong>)}
          <div className="top-actions">
            <span className="currency-label">
              PKR <span>Pakistani rupee</span>
            </span>
            {!mobile&&<button className="icon-button home-shortcut" aria-label="Go home" title="Home"
              aria-current={route.screen==='overview'?'page':undefined}
              onClick={()=>route.screen==='overview'&&!route.correctDraftId?window.scrollTo(0,0):navigate('overview')}>
              <House size={21} aria-hidden="true"/>
            </button>}
            <button
              className="icon-button notification-button"
              aria-label="Open activity"
              aria-haspopup="dialog" aria-expanded={modal?.type==='activity'}
              onClick={() => setModal({type:'activity'})}
            >
              <Bell size={20} />
              {unread > 0 && <span className="bell-count">{unread>99?"99+":unread}</span>}
            </button>
            <button
              className="profile-button"
              disabled={connection.offline} title={connection.offline?"Connect to edit your profile":undefined} aria-label="Edit your profile"
              onClick={() => user && setModal({ type: "profile" })}
            >
              <Avatar person={user} name={user?.name || "You"} small />
            </button>
          </div>
        </header>}
        <main>
          {(user||connection.offline&&token())&&<div className="connection-chip" data-status={retrying?(retryStep>5&&connection.offline?'offline':'reconnecting'):syncing?'sync':connection.offline?'offline':'online'}>
            <span role="status">{retrying?(retryStep>5&&connection.offline?'Offline': 'Reconnecting'):syncing?'Syncing':connection.offline?'Offline':'Connected'}</span>
            {!syncing&&(retryStep>5||connection.offline&&!retrying)&&<button className="text-button" onClick={()=>{setSyncing(true);refresh();}}>Retry</button>}
          </div>}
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
          {loading ? (
            <div className="loading">
              <Loader2 className="spin" /> Opening your tab…
            </div>
          ) : !user && token() && (connection.offline||retrying) ? (
            <p className="notice" role="status">Waiting for your saved account. We’ll reconnect automatically.</p>
          ) : !user ? (
            <>
              {connection.offline&&<p className="notice" role="status">Connect once and sign in on this device before using Paisay Dou offline.</p>}
              <Onboarding invite={invite} onSubmit={onBoard} />
            </>
          ) : editor ? (
            <Editor
              dockHost={dockHost}
              key={editor._localDraftId||editor.id||'new'}
              offline={connection.offline}
              onAddGuest={addGuest}
              onPersist={async(bill,publish,collect=false)=>{
                if(publish){const row=bill._queueId?await editQueued(user.id,bill._queueId,bill):await enqueue(user.id,bill,{queuedOffline:connection.offline});signal();await scheduleSync();return {_queued:true,id:row.operationId};}
                if(collect&&connection.offline)throw Error('Connect to invite friends.');
                if(connection.offline)return {_local:true};
                if(billAudience(bill).some(id=>ownGuests.some(g=>g.id===id&&g.pending))){
                  const pending=await syncGuests({userId:user.id,token:token()},offlineStore);
                  if(billAudience(bill).some(id=>pending.has(id))){
                    if(collect)throw Error('Wait for guests to sync and try again.');
                    return {_local:true};
                  }
                }
                const {_savedOnDevice,_draftDefaults,...serverBill}=bill;
                return request(bill.id?`/bills/${bill.id}`:'/bills',{method:bill.id?'PUT':'POST',body:{bill:serverBill,collect,version:bill.version,...!bill.id?{draftKey:bill._localDraftId}:{}}});
              }}
              scanConsentOpen={modal?.type==='scanConsent'}
              onScanConsent={open=>open ? nav.openModal({type:'scanConsent'}) : nav.closeOverlay()}
              flushRef={flushEditor}
              initial={editor}
              initialVoice={nav.voice}
              onAddMoreVoice={!editor._queueId&&!connection.offline ? draftId=>nav.open({screen:'overview',correctDraftId:draftId},{replace:true}) : undefined}
              outings={outings}
              people={frequentFirst([...editorPeople,...historicalGuests.filter(p=>billAudience(editor).includes(p.id))],bills,user.id)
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
                    ? bill.claimCode?"Assignments saved":"Draft saved"
                    : "Shares sent to everyone’s activity inbox",
                );
              }}
              notify={notify}
            />
          ) : detailId&&!detail ? (
            <ClaimItems key={detailId} billId={detailId} onBack={()=>nav.back({screen:'bills'})}
              onConfirmed={()=>setState(s=>s&&({...s,claimSessions:s.claimSessions?.map(c=>c.id===detailId?{...c,confirmed:true}:c)}))}/>
          ) : detail?.claimCode ? (
            <ClaimDashboard key={detail.id} initial={detail} person={person} user={user}
              onCopy={copy} onBack={()=>nav.back({screen:'bills'})}
              onDiscard={bill=>discardDraft({id:bill.id,bill,serverOnly:true},bill)}
              onEdit={bill=>nav.openEditor({...bill,entryMode:'manual'})}/>
          ) : detail ? (
            <BillDetails onProfile={()=>setModal({type:'profile'})} allDebts={debts} onQuickPaid={quickPaid} controls={detail.groupSettlement?<p>Approved group settlement</p>:<BillChanges key={detail.id+':'+detail.version} state={state} bill={detail} user={user} person={person} people={visiblePeople} debts={debts.filter(d=>d.bill_id===detail.id)} offline={connection.offline} refresh={refresh} discard={()=>discardDraft(homeDrafts.find(d=>d.bill.id===detail.id)||{id:detail.id,bill:detail,serverOnly:true},detail)}/>} offline={connection.offline}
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
              {!['admin','overview','payments'].includes(view) && <div className="page-heading"><h1>{view==='bills'?(billSection==='outings'?'Outings & trips':'Your bills'):'Friends'}</h1>
                {view==='friends' && <button className="button" onClick={()=>setModal({type:'addFriend'})}>Add a friend</button>}
                {view==='bills' && billSection==='bills' && <button className="button" onClick={startBill}>New split</button>}
              </div>}
              {view==='bills'&&billSection==='outings'&&<OutingList offline={connection.offline} outings={outings} bills={bills} debts={debts} onOpen={openOuting} onCreate={()=>setModal({type:'createOuting'})}/>}
              {route.screen==='overview'&&<Invitations sessions={state.claimSessions?.filter(c=>!c.confirmed)} onOpen={openBill}/>}
              {["overview","payments"].includes(view) && <HomeOverview
                onMore={()=>setModal({type:'paymentTools'})}
                plan={state.groupPlans?.find(p=>p.status==='pending')}
                onReviewPlan={planId=>setModal({type:'groupReview',planId})}
                onQuickPaid={quickPaid} onRecordDebt={()=>setModal({type:"recordDebt"})} key={view} paymentsPage={view==="payments"} initialFilter={paymentTab} onPayments={tab=>navigate("payments",tab)} onChangeFilter={tab=>nav.open({screen:"payments",tab})} offline={connection.offline} onOffsets={connection.offline?undefined:fields=>setModal({type:"offsets",...fields})} debts={debts} repayments={state.repayments || []} user={user} person={person} bills={bills} onOpen={openBill} onAction={(debt, action) => setModal({ type: 'payment', debt, action })} onCreate={startSelectedBill}/>}
              {modal?.type==='paymentTools'&&<Modal title="More payment options" onClose={nav.closeOverlay}>
                <button className="button primary full" disabled={connection.offline} onClick={()=>setModal({type:'recordDebt',direction:paymentTab==='owed'?'they_owe':'i_owe'})}><Plus size={17}/> Record a debt</button>
                <GroupSettlements state={state} offline={connection.offline} person={person} onBill={openBill} refresh={refresh}/>
              </Modal>}
              {route.screen==='overview' && !modal && (!route.correctDraftId||correction) &&
                <SpeakBill key={user.id+':'+(route.correctDraftId||'new')} user={user} correction={correction} offline={connection.offline}
                  onReturn={()=>nav.openEditor(correction,{replace:true})} onResult={openVoiceResult} onDebt={debt=>setModal({type:'recordDebt',debt})} {...voiceServices}/>}
              {route.screen==='overview' && route.correctDraftId && !correction &&
                <button className="text-button" onClick={()=>nav.open({screen:'overview'},{replace:true})}>Back to Home</button>}
          {route.screen==="overview"&&homeDrafts.length>0&&<section className="resume-drafts">
            <strong>Saved drafts</strong>
            {homeDrafts.map(d=>{
              const title=d.bill.title||'untitled bill';
              const remote=bills.find(b=>b.id===(d.bill.id||d.id));
              const needsConnection=connection.offline&&!!(d.bill.id||remote);
              return <div className="draft-row" key={d.id}>
                <strong className="draft-title">{title}</strong>
                <div className="draft-actions">
                  <button className="button" aria-label={'Continue '+title} onClick={()=>{
                    if(remote?.claimCode&&d.serverOnly){openBill(remote.id);return;}
                    if(remote?.status==='published'){void deleteDeviceDraft(user.id,d.id);openBill(remote.id);return;}
                    nav.openEditor(!d.bill.id&&remote?.creatorId===user.id?{...d.bill,id:remote.id,version:1}:d.bill);
                  }}>{remote?.claimCode&&d.serverOnly?'View assignments':'Continue'}</button>
                  {!remote?.claimCode&&!d.bill.receipts&&route.screen==='overview'&&!connection.offline&&<button className="text-button" aria-label={'Use microphone for '+title}
                    onClick={()=>nav.open({screen:'overview',correctDraftId:d.id})}>Add more by voice</button>}
                  <button className="text-button draft-discard" disabled={needsConnection||discarding!==null}
                    onClick={()=>discardDraft(d,remote)}>{discarding===d.id?'Discarding…':'Discard'}</button>
                </div>
                {needsConnection&&<small>Connect to discard this saved draft.</small>}
              </div>;
            })}
          </section>}
          {!modal&&!signupRecovery&&!connection.offline&&route.screen==='overview'&&!route.correctDraftId&&
            <PushSettings key={user.id} userId={user.id} offer/>}
              {view === "bills" && billSection==='bills' && (
                <BillHistory sessions={state.claimSessions} bills={bills} debts={debts} localDrafts={localDrafts} person={person} user={user}
                  filter={filter} setFilter={setFilter} search={search} setSearch={setSearch}
                  onOpen={openBill} onResume={bill=>nav.openEditor(bill)} onCreate={startBill}/>
              )}
              {view==='payments'&&paymentTab==='owed'&&!user.paymentDetails&&!connection.offline&&owed>0&&
                <button className="text-button profile-hint" onClick={()=>setModal({type:'profile'})}>Add transfer details</button>}
              {view === "friends" && (
                <>
                {!user.photoVersion&&!connection.offline&&<button className="text-button profile-hint" onClick={()=>setModal({type:'profile'})}>Add a profile photo</button>}
                <FriendRequests visiblePeople={people} offline={connection.offline} requests={state.friendRequests} userId={user.id} onChanged={refresh}/>
                {ownGuests.length>0&&<section className="card">
                  <div className="section-heading"><h2>Guests</h2></div>
                  <div className="friends-grid">
                    {ownGuests.map(guest=><div className="card friend-card" key={guest.id}>
                      <div className="friend-top"><Avatar person={guest}/><span className="badge">{guest.pending?'Guest · Sync pending':'Guest'}</span></div>
                      <h3>{guest.displayName}</h3><button className="button full" onClick={()=>setModal({type:'ledger',id:guest.id})}>View statement</button>
                      <button className="button danger full" type="button" aria-label={`Delete guest ${guest.displayName}`}
                        disabled={connection.offline||guest.pending||!!deletingGuest} onClick={()=>removeGuest(guest)}>
                        <Trash2 size={16}/> {deletingGuest===guest.id?'Deleting…':'Delete guest'}
                      </button>
                    </div>)}
                  </div>
                  {connection.offline&&<p className="footnote">Connect to delete a guest.</p>}
                </section>}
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
                          <h2>{p.name}</h2><button className="button full" onClick={()=>setModal({type:'ledger',id:p.id})}>View statement</button>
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
                          ) : null}
                        </section>
                      );
                    })}
                </div>
                <Scoreboard rows={state.scoreboard} people={people} userId={user.id}/>
                </>
              )}
            </>
          )}
        </main>
        {editor && editor.kind!=='ride' && <div className="bill-dock-host" ref={setDockHost}/>}
      </div>
      {user&&mobile&&<nav className="mobile-tabs" aria-label="Main navigation">
        {[
          ['overview','Home',House],['bills','Bills',Receipt],
          ['outings','Outings',MapPin],['friends','Friends',Users],
          ...user.isAdmin?[['admin','Admin',ShieldCheck]]:[]
        ].map(([target,label,Icon])=>{
          const active=target==='outings'?billSection==='outings':
            target==='bills'?!!editor||['bills','bill'].includes(route.screen):route.screen===target;
          return <button key={target} type="button" aria-current={active?'page':undefined}
            disabled={target==='admin'&&connection.offline}
            title={target==='admin'&&connection.offline?'Connect to open the admin dashboard':undefined}
            onClick={()=>openTab(target)}>
            <span><Icon size={21} aria-hidden="true"/></span>{label}
          </button>;
        })}
      </nav>}
      {toast && (
        <div className="toast" role="status">
          <Check size={17} />
          {toast}
        </div>
      )}
      {modal?.type === "billType" && (
        <Modal title="What are we splitting?" onClose={() => setModal(null)}>
          <div className="bill-type-options">
            <button onClick={()=>startSelectedBill('quick')}>
              <span className="scan-icon"><Equal size={25}/></span>
              <span><strong>Quick Split</strong><small>Divide one total equally</small></span>
              <ChevronRight size={18}/>
            </button>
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
      {user&&modal?.type==='firstSteps'&&<FirstSteps state={state} refresh={refresh} offline={connection.offline}
        close={nav.closeOverlay} start={()=>startSelectedBill('food')}/>}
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
