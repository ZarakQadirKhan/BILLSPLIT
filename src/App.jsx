import React, { useCallback, useEffect, useState } from "react";
import {
  Plus,
  Receipt,
  Users,
  Bell,
  ArrowUpRight,
  ArrowDownLeft,
  ArrowRight,
  LayoutDashboard,
  Settings,
  ScanLine,
  Upload,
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
  Pencil,
  MapPin,
} from "lucide-react";
import {
  calculate,
  newBill,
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
  statuses,
  shortDate,
} from "./ui.jsx";
import BillEditor from "./BillEditor.jsx";
import BillDetails from "./BillDetails.jsx";
import RideEditor from "./RideEditor.jsx";
import HomeOverview from "./HomeOverview.jsx";
import { payableAmount, remainingAmount } from "../shared/payments.js";
import { deviceDrafts, deleteDeviceDraft } from './drafts.js';
import OfflinePanel from './offline/OfflinePanel.jsx';
import {offlineStore} from './offline/storage.js';
import {loadState,setOffline,synchronize,scheduleSync,signal,registerWorker} from './offline/client.js';
import {enqueue,editQueued} from './offline/outbox.js';
import PaymentCelebration from './PaymentCelebration.jsx';
import {createCelebrationAudio} from './celebration-audio.js';
import {CreateOuting,MoveBillOuting,AddExistingBill,OutingList,OutingDetails} from './Outings.jsx';
import {repeatBill} from './repeat-bill.js';
import FindFriends, {FriendRequests} from './FriendRequests.jsx';
import Scoreboard from './Scoreboard.jsx';
import OffsetHistory from './SmartOffset.jsx';

export default function App() {
  const [outingId,setOutingId]=useState(null),[billSection,setBillSection]=useState('bills');
  const [celebration,setCelebration]=useState(null);
  const [celebrationAudio]=useState(()=>createCelebrationAudio());
  const closeCelebration=useCallback(()=>setCelebration(null),[]);
  useEffect(()=>()=>celebrationAudio.dispose(),[celebrationAudio]);
  const [state, setState] = useState(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [view, setView] = useState("overview"),
    [editor, setEditor] = useState(null),
    [detailId, setDetailId] = useState(null),
    [modal, setModalRaw] = useState(null),
    [toast, setToast] = useState("");
  const [connection,setConnection]=useState({offline:false,lastSync:null});
  const setModal=value=>{if(connection.offline&&['profile','addFriend','payment','createOuting','renameOuting','moveOuting','existingOuting','invite'].includes(value?.type)){setToast('Connect to update payments, friends or your profile.');return;}setModalRaw(value);};
  useEffect(()=>{registerWorker();},[]);
  useEffect(()=>{window.scrollTo(0,0);},[view,detailId,outingId,!!editor]);
  const [inviteToken] = useState(() =>
    new URLSearchParams(location.hash.slice(1)).get("join"),
  );
  const [invite, setInvite] = useState(null),
    [filter, setFilter] = useState("all"),
    [search, setSearch] = useState("");
  const refresh = useCallback(async ({sync=true}={}) => {
    const session=token();
    if (!session) {setState(null);setLoading(false);return;}
    try {
      const loaded=await loadState({request,token:session,currentToken:token});
      if(token()!==session)return;
      setOffline(loaded.offline);setConnection(loaded);setState(loaded.state);setError('');
      if(loaded.authRequired){setEditor(null);setModalRaw(null);setError('Recover your profile to continue. Unsent bills stay on this device.');return;}
      if(!loaded.offline&&sync){
        await synchronize();
        if(token()!==session)return;
        const fresh=await loadState({request,token:session,currentToken:token});if(token()!==session)return;setState(fresh.state);setOffline(fresh.offline);setConnection(fresh);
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
    const online=()=>refresh(),lost=()=>setConnection(c=>({...c,offline:true}));
    const invalid=()=>{setState(null);setEditor(null);setModalRaw(null);setError('Recover your profile to continue. Unsent bills have been preserved.');};
    const changed=e=>{if(e.key==='tab-together-session'){setState(null);setEditor(null);setModalRaw(null);refresh();}};
    window.addEventListener('online',online);window.addEventListener('paisay-network-lost',lost);window.addEventListener('paisay-auth-invalid',invalid);window.addEventListener('storage',changed);
    const channel=typeof BroadcastChannel!=='undefined'?new BroadcastChannel('paisay-offline-v1'):null;
    if(channel)channel.onmessage=()=>refresh({sync:false});
    const workerMessage=()=>refresh({sync:false});navigator.serviceWorker?.addEventListener('message',workerMessage);
    return () => {
      clearInterval(timer);channel?.close();window.removeEventListener('online',online);window.removeEventListener('paisay-network-lost',lost);window.removeEventListener('paisay-auth-invalid',invalid);window.removeEventListener('storage',changed);navigator.serviceWorker?.removeEventListener('message',workerMessage);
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
  const outings=state?.outings||[],outing=outings.find(o=>o.id===outingId);
  const [localDrafts,setLocalDrafts]=useState([]);
  useEffect(()=>{
    if(!user)return;
    let active=true;const update=()=>deviceDrafts(user.id).then(rows=>{if(active)setLocalDrafts(rows);});update();
    window.addEventListener('tab-drafts-changed',update);window.addEventListener('paisay-offline-changed',update);window.addEventListener('storage',update);
    return()=>{active=false;window.removeEventListener('paisay-offline-changed',update);window.removeEventListener('tab-drafts-changed',update);window.removeEventListener('storage',update);};
  },[user?.id]);
  useEffect(() => {
    if (!user) return;
    const openLink = () => {
      const params = new URLSearchParams(location.hash.slice(1));
      if (params.get("bill")) {
        setEditor(null);
        setDetailId(params.get("bill"));
      }
      if(params.get("offset"))setModal({type:"offsets",offsetId:params.get("offset")});
      if (params.get("profile")) setModal({ type: "profile" });
      if (params.get("bill") || params.get("profile") || params.get("offset"))
        history.replaceState(null, "", location.pathname);
    };
    openLink();
    window.addEventListener("hashchange", openLink);
    return () => window.removeEventListener("hashchange", openLink);
  }, [user?.id]);
  const person = (personId) =>
    people.find((p) => p.id === personId) || { name: "Friend", id: personId };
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
    if(connection.offline&&kind==='food')kind='manual';
    const group=outings.find(o=>o.id===modal?.outingId);
    const fresh=kind === "ride" ? {...newRideBill(user.id),title:""} : { ...newBill(user.id), entryMode: kind === "manual" ? "manual" : "scan" };
    setEditor({...fresh,...(group?{outingId:group.id,participants:[...group.members]}:{})});
    setDetailId(null);
    setModal(null);
  };
  const Editor = editor?.kind === "ride" ? RideEditor : BillEditor;
  const navigate = (target) => {
    if (
      editor &&
      !window.confirm(
        "Leave this editor? Your draft is kept on this device when autosave succeeds.",
      )
    )
      return;
    setEditor(null);
    setDetailId(null);
    setView(target);
    setOutingId(null);
    setFilter("all");
  };
  useEffect(() => {
    const context = document.modelContext;
    if (!context?.registerTool || !state) return;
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
    await saveSession(data.token);
    await refresh();
    if (data.recoveryCode)
      setModal({ type: "recovery", code: data.recoveryCode });
    if (!recovery) {
      history.replaceState(null, "", location.pathname);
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
  const action = async (debt, type, fields = {}) => {
    if(connection.offline){notify('Connect to update payments. Nothing has been submitted.');return;}
    if(type==='paid')celebrationAudio.prime();
    let result;
    try {result=await request(type==='received'?'/repayments/received':type==='paid'?'/repayments':debt.repaymentId?`/repayments/${encodeURIComponent(debt.repaymentId)}/action`:`/debts/${debt.id}/action`, {
      method: "POST",
      body: ['paid','received'].includes(type)?{debtIds:fields.debtIds||[debt.id],amountCents:fields.amountCents??payableAmount(debt),requestId:fields.requestId||id(),reference:fields.reference}:{ action: type, ...fields },
    });}catch(error){if(type==='paid')celebrationAudio.stop();throw error;}
    setModal(null);
    if(type==='paid')setCelebration({id:result.id,amount:result.amount,recipient:person(debt.creditor_id).name});
    await refresh();
    if(type!=='paid')notify(
      ["confirm","received"].includes(type)
        ? "Payment confirmed. Balances updated."
        : "Payment request updated",
    );
  };
  const detail = bills.find((b) => b.id === detailId);
  return (
    <div className="app-shell">
      {modal?.type==='offsets'&&<Modal title="Smart Offset breakdown" onClose={()=>setModal(null)}><OffsetHistory user={user} person={person} {...modal} onBill={billId=>{setModal(null);setDetailId(billId);}}/></Modal>}
      {celebration&&<PaymentCelebration key={celebration.id} payment={celebration} audio={celebrationAudio} onClose={closeCelebration}/>}
      <aside className="sidebar">
        <a
          className="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate("overview");
          }}
        >
          <span className="brand-icon">
            $
          </span>
          Paisay dou<span className="brand-dot">$</span>
        </a>
        <span className="nav-label">YOUR SPACE</span>
        <nav>
          {[
            { key: "overview", name: "Home", icon: LayoutDashboard },
            { key: "bills", name: "Your bills", icon: Receipt },
            { key: "friends", name: "Friends", icon: Users },
            { key: "activity", name: "Activity", icon: Bell },
          ].map(({ key, name, icon: Icon }) => (
            <button
              key={key}
              className={view === key && !editor ? "active" : ""}
              onClick={() => navigate(key)}
            >
              <Icon size={20} />
              {name}
              {key === "activity" && unread > 0 && (
                <span className="nav-count">{unread}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="free-note">
            <span className="status-dot" /> A little less awkward.
            <br />
            <span>A lot more settled.</span>
          </div>
          <button disabled={connection.offline} title={connection.offline?"Connect to edit your profile":undefined} onClick={() => user && setModal({ type: "profile" })}>
            <Settings size={18} /> Your profile
          </button>
          {user && (
            <div className="sidebar-profile">
              <Avatar name={user.name} />
              <div>
                <strong>{user.name}</strong>
                <small>@{user.username}</small>
              </div>
            </div>
          )}
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <span className="breadcrumb">
            Your space <ChevronRight size={14} />{" "}
            {editor
              ? "New bill"
              : detail
                ? "Bill details"
                : outing ? "Outing details"
                : {
                    overview: "Home",
                    bills: "Your bills",
                    friends: "Friends",
                    activity: "Activity",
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
              <Avatar name={user?.name || "You"} small />
            </button>
          </div>
        </header>
        <main>
          {!user&&!loading&&<p className="notice">Connect and sign in once on this device before using Paisay Dou offline.</p>}
          {user&&<OfflinePanel user={user} people={people} connection={connection} onSync={()=>refresh()} onOpen={id=>{setDetailId(id);refresh({sync:false});}} onClear={all=>{if(all)setLocalDrafts([]);setConnection(c=>({...c,lastSync:null}));if(all){setEditor(null);setState(null);setError('Offline data cleared. Connect to load this profile again.');}}} onEdit={(row,copy=false)=>{const b={...row.payload.bill,...row.payload.base?{id:row.payload.base.id,version:row.payload.base.version}:{}};if(copy){delete b.id;delete b.version;}setEditor({...b,entryMode:'manual',...copy?{}:{_queueId:row.operationId},_localDraftId:id()});setDetailId(null);}}/>}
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
          {user&&!editor&&!detail&&!outing&&localDrafts.length>0&&<section className="card resume-drafts"><h2>Pick up where you left off</h2><p className="muted">Unfinished bills saved on this device. Photos aren’t saved.</p>{localDrafts.map(d=><div className="draft-row" key={d.id}><button className="button" onClick={()=>{const remote=bills.find(b=>b.id===d.bill.id);if(remote?.status==='published'){deleteDeviceDraft(user.id,d.id);setDetailId(remote.id);return;}setEditor(d.bill);setDetailId(null);}}>Continue {d.bill.title||'untitled bill'}</button><button className="text-button" onClick={()=>{if(window.confirm('Discard this device’s unfinished draft? This cannot be undone.')){deleteDeviceDraft(user.id,d.id);notify('Device draft discarded.');}}}>Discard</button></div>)}</section>}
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
              onPersist={async(bill,publish)=>{
                if(publish){const row=bill._queueId?await editQueued(user.id,bill._queueId,bill):await enqueue(user.id,bill);signal();await scheduleSync();return {_queued:true,id:row.operationId};}
                if(connection.offline)return {_local:true};
                return request(bill.id?`/bills/${bill.id}`:'/bills',{method:bill.id?'PUT':'POST',body:{bill,version:bill.version}});
              }}
              initial={editor}
              outings={outings}
              people={connection.offline?people.filter(p=>p.claimed):people}
              user={user}
              onAddFriend={() => setModal({ type: "addFriend" })}
              onProfile={() => setModal({ type: "profile" })}
              onClose={() => {
                setEditor(null);
                refresh();
              }}
              onSaved={async (bill) => {
                setEditor(null);
                if(bill._queued){setDetailId(null);notify('Bill queued. Saved safely on this device. Your friends will receive it when Paisay Dou reconnects.');if(!connection.offline)await refresh();return;}
                if(bill._local){setDetailId(null);notify('Draft saved on this device.');return;}
                await refresh();
                setDetailId(bill.id);
                notify(
                  bill.status === "draft"
                    ? "Draft saved"
                    : "Shares sent to everyone’s activity inbox",
                );
              }}
              notify={notify}
            />
          ) : detail ? (
            <BillDetails offline={connection.offline}
              bills={bills}
              onOffsets={connection.offline?undefined:fields=>setModal({type:"offsets",...fields})}
              repayments={state.repayments || []}
              bill={detail}
              outing={outings.find(o=>o.id===detail.outingId)}
              onOpenOuting={()=>{setOutingId(detail.outingId);setDetailId(null);setView('bills');}}
              onMoveOuting={()=>setModal({type:'moveOuting',bill:detail})}
              onRepeat={()=>{setEditor(repeatBill(detail));setDetailId(null);setOutingId(null);notify('New draft ready. Review the amount and payer before sending.');}}
              debts={debts.filter((d) => d.bill_id === detail.id)}
              person={person}
              user={user}
              onBack={() => setDetailId(null)}
              onEdit={() => {
                setEditor(detail);
                setDetailId(null);
              }}
              onAction={(debt, type) =>
                type === "accept"
                  ? run(() => action(debt, type))
                  : setModal({ type: "payment", debt, action: type })
              }
              onCopy={copy}
            />
          ) : outing ? (
            <OutingDetails offline={connection.offline} onOffsets={filters=>setModal({type:'offsets',...filters})} key={outing.id} outing={outing} bills={bills} debts={debts} user={user} person={person} onBack={()=>{setOutingId(null);setView('bills');setBillSection('outings');}} onOpen={setDetailId} onCreate={startBill} onRename={()=>setModal({type:'renameOuting',outing})} onAddExisting={()=>setModal({type:'existingOuting',outing})} onPaid={debt=>setModal({type:'payment',debt,action:'paid'})} onReceived={debt=>setModal({type:'payment',debt,action:'received'})}/>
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
                        history.replaceState(null, "", location.pathname);
                        await refresh();
                        notify("Invitation accepted");
                      })
                    }
                  >
                    Join with my profile
                  </button>
                </div>
              )}
              <div className={`page-heading ${view === 'overview' ? 'home-heading' : ''}`}>
                <div>
                  <div className="eyebrow">
                    {view === "overview"
                      ? "LESS MATH. MORE MEMORIES."
                      : "YOUR SHARED MOMENTS"}
                  </div>
                  <h1>
                    {view === "overview"
                      ? `Hey, ${user.name.split(" ")[0]}`
                      : view === "bills"
                        ? "Your bills"
                        : view === "friends"
                          ? "Better, together"
                          : "You’re in the loop"}
                    <span>.</span>
                  </h1>
                  <p>
                    {view === "overview"
                      ? "Here’s where you stand with your friends."
                      : view === "bills"
                        ? "Every meal, every share, every settlement."
                        : view === "friends"
                          ? "Your people. Send a request, then split together."
                          : "New shares, payment updates, and confirmations."}
                  </p>
                </div>
                {view !== 'overview' && <button
                  className="button primary"
                  onClick={
                    view === "friends"
                      ? () => setModal({ type: "addFriend" })
                      : startBill
                  }
                >
                  <Plus size={18} />
                  {view === "friends" ? "Add a friend" : "New split"}
                </button>}
              </div>
              {view==='overview'&&<button className="outing-shortcut" onClick={()=>{navigate('bills');setBillSection('outings');}}><MapPin size={24}/><span><strong>Outings & trips</strong><small>All the meals, rides and little extras in one place.</small></span><ChevronRight size={18}/></button>}
              {view==='bills'&&<div className="tabs bill-section-switch" role="group" aria-label="Browse bills or outings"><button className={billSection==='bills'?'active':''} aria-pressed={billSection==='bills'} onClick={()=>setBillSection('bills')}>Individual bills</button><button className={billSection==='outings'?'active':''} aria-pressed={billSection==='outings'} onClick={()=>setBillSection('outings')}>Outings & trips</button></div>}
              {view==='bills'&&billSection==='outings'&&<OutingList offline={connection.offline} outings={outings} bills={bills} debts={debts} onOpen={setOutingId} onCreate={()=>setModal({type:'createOuting'})}/>}
              {view === "overview" && <HomeOverview offline={connection.offline} onOffsets={connection.offline?undefined:fields=>setModal({type:"offsets",...fields})} debts={debts} repayments={state.repayments || []} user={user} person={person} bills={bills} onOpen={setDetailId} onAction={(debt, action) => setModal({ type: 'payment', debt, action })} onCreate={startSelectedBill} onBills={() => {navigate('bills');setBillSection('bills');}}>
                <BillList bills={bills.slice(0, 4)} debts={debts} person={person} onOpen={setDetailId} onCreate={startBill}/>
              </HomeOverview>}
              {view === "bills" && billSection==='bills' && (
                <section className="card">
                  <div className="list-toolbar">
                    <div className="tabs">
                      {[
                        ["all", "All bills"],
                        ["draft", "Drafts"],
                        ["open", "Unsettled"],
                        ["settled", "Settled"],
                      ].map(([key, name]) => (
                        <button
                          key={key}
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
                    bills={bills.filter((b) => {
                      const settled =
                        b.status === "published" &&
                        debts
                          .filter((d) => d.bill_id === b.id)
                          .every((d) => d.status === "confirmed");
                      return (
                        b.title.toLowerCase().includes(search.toLowerCase()) &&
                        (filter === "all" ||
                          (filter === "draft" && b.status === "draft") ||
                          (filter === "open" &&
                            b.status !== "draft" &&
                            !settled) ||
                          (filter === "settled" && settled))
                      );
                    })}
                    debts={debts}
                    person={person}
                    onOpen={setDetailId}
                    onCreate={startBill}
                  />
                </section>
              )}
              {view === "friends" && (
                <>
                <FriendRequests offline={connection.offline} requests={state.friendRequests} userId={user.id} onChanged={refresh}/>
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
                            <Avatar name={p.name} index={i} />
                            <span
                              className={`badge ${p.claimed ? "status-confirmed" : ""}`}
                            >
                              {p.claimed ? "Joined" : "Invite pending"}
                            </span>
                          </div>
                          <h2>{p.name}</h2>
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
                  <FriendRequests offline={connection.offline} requests={state.friendRequests} userId={user.id} onChanged={refresh}/>
                  {state.events.length ? (
                    state.events.map((e) => (
                      <button
                        key={e.id}
                        className={`activity-row ${!e.is_read ? "unread" : ""}`}
                        onClick={() => e.offset_id ? setModal({type:"offsets",offsetId:e.offset_id}) : e.friend_request_id ? navigate("friends") : e.bill_id && setDetailId(e.bill_id)}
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
            <button onClick={() => startSelectedBill("manual")}><span className="scan-icon"><Pencil size={25}/></span><span><strong>Manual bill</strong><small>Enter items and prices without a photo.</small></span><ChevronRight size={18}/></button>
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
      {modal?.type==='createOuting'&&<CreateOuting people={people} user={user} onClose={()=>setModal(null)} onSubmit={async data=>{const created=await request('/outings',{method:'POST',body:data});await refresh();setOutingId(created.id);setDetailId(null);setView('bills');setBillSection('outings');setModal(null);notify('Outing created. Add your first expense.');}}/>}
      {modal?.type==='renameOuting'&&<NameModal title="Rename outing" label="Outing name" initialName={modal.outing.title} maxLength={120} button="Save name" onClose={()=>setModal(null)} onSubmit={async title=>{await request(`/outings/${modal.outing.id}`,{method:'PATCH',body:{title,version:modal.outing.version}});await refresh();setModal(null);notify('Outing renamed');}}/>}
      {modal?.type==='moveOuting'&&<MoveBillOuting bill={modal.bill} outings={outings} onClose={()=>setModal(null)} onSubmit={async target=>{await request(`/bills/${modal.bill.id}/outing`,{method:'PATCH',body:{outingId:target,version:modal.bill.version}});await refresh();setModal(null);notify('Bill organization updated. Repayments are unchanged.');}}/>}
      {modal?.type==='existingOuting'&&<AddExistingBill outing={modal.outing} bills={bills} user={user} onClose={()=>setModal(null)} onSubmit={async bill=>{await request(`/bills/${bill.id}/outing`,{method:'PATCH',body:{outingId:modal.outing.id,version:bill.version}});await refresh();setModal(null);notify('Bill added to the outing');}}/>}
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
        <FindFriends requests={state.friendRequests} userId={user.id} onChanged={refresh} onClose={() => setModal(null)}/>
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
      {modal?.type === "recovery" && (
        <Modal
          title="Keep your recovery code safe"
          onClose={() => setModal(null)}
        >
          <p className="muted">
            Your device remembers you. Save this private code to reopen your
            profile on another device. Anyone with it can access your account.
          </p>
          <textarea
            aria-label="Recovery code"
            readOnly
            rows={3}
            value={modal.code}
          />
          <button
            className="button primary full"
            onClick={() => copy(modal.code)}
          >
            <Copy size={17} /> Copy recovery code
          </button>
          <small>
            Creating a new code replaces your previous recovery code.
          </small>
        </Modal>
      )}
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
              {b.kind === "ride" ? <Car size={19} /> : <Utensils size={19} />}
            </span>
            <span className="row-description">
              <strong>{b.title}</strong>
              <small>
                {shortDate(b.date)} <span>·</span> {b.participants.length}{" "}
                {b.participants.length === 1 ? "person" : "people"}{" "}
                <span>·</span> Paid by {(b.payments || [{ personId: b.paidBy }]).map(p => person(p.personId).name).join(" & ")}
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
