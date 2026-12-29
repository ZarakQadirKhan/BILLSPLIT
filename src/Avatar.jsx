import React, {useEffect,useState} from 'react';
import {token} from './api.js';
import {offlineStore} from './offline/storage.js';

// Share the whole load, including the cache write, between the visible avatars
// and the preloader. An editor can mount many different people at once.
const pending = new Map();
const networkQueue = [];
let networkActive = 0;

function runNextPhotoRequest() {
  const next = networkQueue.shift();
  if (!next) return;
  networkActive++;
  void next().finally(()=>{
    networkActive--;
    runNextPhotoRequest();
  });
}

function queuePhotoRequest(run) {
  return new Promise((resolve,reject)=>{
    networkQueue.push(()=>run().then(resolve,reject));
    if(networkActive<3)runNextPhotoRequest();
  });
}

async function fetchPhoto(id,version,session) {
  const url = `/api/people/${encodeURIComponent(id)}/photo/${encodeURIComponent(version)}`;
  for(const delay of [0,400,1200]){
    if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
    try {
      const response=await queuePhotoRequest(async()=>{
        if(token()!==session || navigator.onLine===false)return null;
        return fetch(url,{headers:{Authorization:`Bearer ${session}`},cache:'no-store',signal:AbortSignal.timeout(10000)});
      });
      if(!response)return null;
      if(response.ok)return response.headers.get('content-type')?.split(';')[0]==='image/jpeg' ? await response.blob() : null;
      if(response.status!==429 && response.status<500)return null;
    } catch {
      // Retry transient network failures within the same shared load.
    }
  }
  return null;
}

function loadPhoto(id,version,session){
  const key=JSON.stringify([id,version,session]);
  if(!pending.has(key)){
    const load=async()=>{
      const cached=await offlineStore.profilePhoto(id,version,session).catch(()=>null);
      if(cached || token()!==session || navigator.onLine===false)return cached;
      const blob=await fetchPhoto(id,version,session);
      if(blob)await offlineStore.savePhoto(id,version,session,blob).catch(()=>{});
      return blob;
    };
    pending.set(key,load().finally(()=>pending.delete(key)));
  }
  return pending.get(key);
}

export async function warmProfilePhotos(people,session,active){
  const remaining=[...new Map(people.filter(p=>p?.photoVersion&&!p.guest).map(p=>[p.id,p])).values()];
  await Promise.all(Array.from({length:Math.min(remaining.length,3)},async()=>{
    while(remaining.length&&active()&&token()===session){
      const person=remaining.shift();
      await loadPhoto(person.id,person.photoVersion,session).catch(()=>{});
    }
  }));
}

export function Avatar({person,name=person?.name,index=0,small=false,preview}) {
  const version = person?.guest ? null : person?.photoVersion;
  const id = person?.id;
  const session = id && version ? token() : null;
  const [photo,setPhoto] = useState(null);
  const [failed,setFailed] = useState(null);
  useEffect(()=>{
    if (!id || !version || !session) return;
    let active = true;
    let url;
    let loading=false;
    async function load() {
      if(loading||url)return;
      loading=true;
      try {
        const blob = await loadPhoto(id,version,session);
        if (!blob || !active || token()!==session) return;
        url = URL.createObjectURL(blob);
        setPhoto({id,version,session,url});
      } catch {
        // Initials also cover network and image decoding errors.
      } finally {
        loading=false;
      }
    }
    void load();
    window.addEventListener('online',load);
    return ()=>{
      active=false;
      window.removeEventListener('online',load);
      if(url)URL.revokeObjectURL(url);
    };
  },[id,version,session]);
  const src = preview || (photo && photo.id===id && photo.version===version && photo.session===session && photo.url);
  const initials = ((person?.rawName || name)?.trim() || '?').split(/\s+/).slice(0,2).map(word=>[...word][0]).join('').toUpperCase();
  return <span aria-hidden="true" className={`avatar color-${index%5} ${small?'small':''}`}>
    {src && src!==failed ? <img src={src} alt="" onError={()=>setFailed(src)}/> : initials}
  </span>;
}

export function PersonName({person,children}) {
  return <span className="person-name"><Avatar person={person} small/>{children ?? person?.name}</span>;
}

// Keep the raw guest identity for matching and the stable suffix only for namesakes.
export function guestViews(guests) {
  const key=g=>g.name.trim().normalize('NFKC').toLowerCase();
  const counts=new Map();
  for(const g of guests) counts.set(key(g),(counts.get(key(g))||0)+1);
  return g=>{
    const displayName=counts.get(key(g))>1 ? g.name+' #'+g.id.slice(-6) : g.name;
    return {...g,rawName:g.name,displayName,
      name:displayName+' · Guest'+(g.pending?' · pending sync':'')};
  };
}

export function ParticipantName({person,children}) {
  if(!person?.guest || !person.rawName) return children ?? person?.name;
  return <span className="guest-identity">{person.displayName || person.rawName}{' '}
    <span className="guest-tag">Guest{person.pending?' · pending sync':''}</span>
  </span>;
}
