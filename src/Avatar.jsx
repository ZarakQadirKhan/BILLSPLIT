import React, {useEffect,useState} from 'react';
import {token} from './api.js';
import {offlineStore} from './offline/storage.js';

// Item assignment can mount several avatars for the same person at once.
// Share active requests only; every later fetch checks access again.
const pending = new Map();
function fetchPhoto(id,version,session) {
  const key = JSON.stringify([id,version,session]);
  if (!pending.has(key)) {
    const url = `/api/people/${encodeURIComponent(id)}/photo/${encodeURIComponent(version)}`;
    pending.set(key,fetch(url,{
      headers:{Authorization:`Bearer ${session}`},cache:'no-store',signal:AbortSignal.timeout(10000)
    }).then(response=>response.ok && response.headers.get('content-type')?.split(';')[0]==='image/jpeg'
      ? response.blob() : null).finally(()=>pending.delete(key)));
  }
  return pending.get(key);
}

export function Avatar({person,name=person?.name,index=0,small=false,preview,cacheOwnPhoto=false,offline=false}) {
  const version = person?.guest ? null : person?.photoVersion;
  const id = person?.id;
  const session = id && version ? token() : null;
  const [photo,setPhoto] = useState(null);
  const [failed,setFailed] = useState(null);
  useEffect(()=>{
    if (!id || !version || !session) return;
    let active = true;
    let url;
    async function load() {
      try {
        const blob = offline
          ? (cacheOwnPhoto ? await offlineStore.ownPhoto(id,version,session) : null)
          : await fetchPhoto(id,version,session);
        if (!blob || !active || token()!==session) return;
        if(cacheOwnPhoto&&!offline)void offlineStore.saveOwnPhoto(id,version,session,blob).catch(()=>{});
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(blob);
        setPhoto({id,version,session,url});
      } catch {
        // Initials also cover network and image decoding errors.
      }
    }
    void load();
    window.addEventListener('online',load);
    return ()=>{
      active=false;
      window.removeEventListener('online',load);
      if(url)URL.revokeObjectURL(url);
    };
  },[id,version,session,cacheOwnPhoto,offline]);
  const src = preview || (photo && photo.id===id && photo.version===version && photo.session===session && photo.url);
  const initials = (name?.trim() || '?').split(/\s+/).slice(0,2).map(word=>[...word][0]).join('').toUpperCase();
  return <span aria-hidden="true" className={`avatar color-${index%5} ${small?'small':''}`}>
    {src && src!==failed ? <img src={src} alt="" onError={()=>setFailed(src)}/> : initials}
  </span>;
}

export function PersonName({person,children}) {
  return <span className="person-name"><Avatar person={person} small/>{children ?? person?.name}</span>;
}
