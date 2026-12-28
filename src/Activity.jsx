import React, {useState} from 'react';
import {ArrowLeftRight, Bell, ChartColumn, CheckCheck, ChevronRight, Receipt, Users} from 'lucide-react';
import {Modal} from './ui.jsx';
import {FriendRequests} from './FriendRequests.jsx';
import {ActivitySearch, Spending} from './Insights.jsx';
import {groupByDay} from './workflow.js';
import {request} from './api.js';
import './activity.css';

function Update({event, onBill, onFriends, open}) {
  const [Icon,kind,action] = event.group_plan_id
    ? [Users,'friend',()=>open({type:'groupReview',planId:event.group_plan_id})]
    : event.offset_id
    ? [ArrowLeftRight,'offset',()=>open({type:'offsets',offsetId:event.offset_id})]
    : event.friend_request_id ? [Users,'friend',onFriends]
    : event.bill_id ? [Receipt,'bill',()=>onBill(event.bill_id)]
    : [Bell,'general',null];
  const Row=action?'button':'div';
  const date=new Date(event.created_at);
  return <Row className="update-line" data-unread={!event.is_read} onClick={action || undefined}>
    <span className={'update-symbol update-'+kind}><Icon size={18} aria-hidden="true"/></span>
    <span className="update-copy">
      {event.message}
      <small>{!event.is_read&&<b>New</b>}
        <time dateTime={event.created_at}>{date.toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}</time>
      </small>
    </span>
    {action && <ChevronRight size={16} aria-hidden="true"/>}
  </Row>;
}

export default function Activity({state, people, person, onBill, onFriends, open, onClose, offline, refresh}) {
  const [tab,select]=useState('All');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const unread=state.events.filter(e=>!e.is_read);
  const items=tab==='Unread'?unread:state.events;
  const groups=groupByDay(items,e=>new Date(e.created_at).toLocaleDateString('sv-SE'));
  async function markRead(){
    setBusy(true);
    setError('');
    try{
      await request('/events/read',{method:'POST'});
      await refresh({sync:false});
    }catch(e){setError(e.message);}
    finally{setBusy(false);}
  }
  return <Modal title="Activity" className="activity-popup" onClose={onClose}>
    <div className="activity-switch" role="group" aria-label="Activity view">
      {['All','Unread','My spending'].map(label=>
        <button key={label} aria-pressed={tab===label} onClick={()=>select(label)}>
          {label==='My spending'&&<ChartColumn size={16} aria-hidden="true"/>}
          {label}
          {label==='Unread'&&unread.length>0&&<b>{unread.length}</b>}
        </button>)}
    </div>
    {tab==='My spending' ? <div className="activity-scroll"><Spending state={state} onBill={onBill}/></div> :
      <ActivitySearch key={tab} events={items} renderUpdate={event=>
        <Update key={event.id} {...{event,onBill,onFriends,open}}/>} state={state} people={people} person={person} open={open} onBill={onBill}>
        {tab==='All'&&<FriendRequests visiblePeople={state.people} offline={offline} requests={state.friendRequests} userId={state.user.id} onChanged={refresh}/>}
        {offline ? <p className="activity-hint">Reconnect to see the latest updates.</p> :
          state.deferredActivity ? <p role="status">Loading updates…</p> :
          unread.length>0 && <div className="activity-tools">
            <strong>{tab==='Unread'?'Unread updates':'Latest updates'}</strong>
            <button className="text-button" disabled={busy} onClick={markRead}>
              <CheckCheck size={16} aria-hidden="true"/> {busy?'Updating…':'Mark all read'}
            </button>
          </div>}
        {error&&<p role="alert">{error}</p>}
        {groups.map(([day,events])=><section key={day} className="update-group">
          <h3>{day}</h3>
          {events.map(event=><Update key={event.id} {...{event,onBill,onFriends,open}}/>)}
        </section>)}
        {!groups.length&&!offline&&!state.deferredActivity&&<div className="activity-empty">
          <CheckCheck size={30} aria-hidden="true"/>
          <strong>{tab==='Unread'?'You’re all caught up':'No updates yet'}</strong>
          {tab==='Unread'?<button className="text-button" onClick={()=>select('All')}>See all updates</button>:
            <span>New bills, payments and friend requests will appear here.</span>}
        </div>}
      </ActivitySearch>}
  </Modal>;
}
