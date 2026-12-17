import {guestName,newGuestId} from '../../shared/guests.js';
import {offlineStore} from './storage.js';

export async function queueGuest(userId,name,store=offlineStore){
  const guest={id:newGuestId(),name:guestName(name),guest:true,claimed:false};
  await store.transaction(['auth','guest_queue'],async(t,r)=>{
    if((await r(t('auth').get('current')))?.userId!==userId)throw Error('Reopen your profile before adding a guest.');
    await r(t('guest_queue').add({id:guest.id,userId,guest}));
  });
  return {...guest,pending:true};
}
export async function withLocalGuests(state,store=offlineStore){
  if(!state)return state;
  const guests=new Map((state.guests||[]).map(g=>[g.id,g]));
  for(const row of await store.list('guest_queue',state.user.id)){
    if(!guests.has(row.id))guests.set(row.id,{...row.guest,pending:!row.synced});
  }
  return {...state,guests:[...guests.values()]};
}
export async function syncGuests(auth,store=offlineStore,fetcher=fetch){
  const pending=new Set();
  for(const row of await store.list('guest_queue',auth.userId)){
    if(row.synced)continue;
    const session=await store.get('auth','current');
    if(session?.token!==auth.token||session.userId!==auth.userId)throw Error('Session changed.');
    try{
      const response=await fetcher('/api/guests',{method:'POST',headers:{Authorization:'Bearer '+auth.token,'Content-Type':'application/json'},
        body:JSON.stringify({id:row.id,name:row.guest.name}),signal:AbortSignal.timeout(10000)});
      if(response.status===401){await store.invalidate(auth.token);throw Error('Sign in again.');}
      if(!response.ok)throw Error('Guest sync pending.');
      const guest=await response.json();
      if(guest.id!==row.id)throw Error('Guest sync pending.');
      await store.transaction(['guest_queue'],async(t,r)=>{
        if(guest.removed){await r(t('guest_queue').delete(row.id));return;}
        if(await r(t('guest_queue').get(row.id)))await r(t('guest_queue').put({...row,synced:true}));
      });
    }catch{pending.add(row.id);}
  }
  return pending;
}
