import React,{useEffect,useState} from 'react';
import {request} from './api.js';
import ProfilePhotoEditor from './ProfilePhotoEditor.jsx';

export default function AdminProfilePhotos({onSaved}) {
  const [query,setQuery] = useState('');
  const [page,setPage] = useState(0);
  const [result,setResult] = useState(null);
  const [selected,setSelected] = useState(null);
  const [error,setError] = useState('');
  useEffect(()=>{
    let active = true;
    const timer = setTimeout(async ()=>{
      try {
        const data = await request('/admin/users?'+new URLSearchParams({q:query,page}));
        if (active) {setResult(data);setError('');}
      } catch (e) {
        if (active) setError(e.message);
      }
    },250);
    return ()=>{active=false;clearTimeout(timer);};
  },[query,page]);

  return <div>
    <label>Search registered users<input type="search" value={query} onChange={e=>{
      setResult(null);setQuery(e.target.value);setPage(0);
    }} placeholder="Name, username or account ID"/></label>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="admin-photo-list">
      {result?.users.map(person=><button key={person.id} type="button" className="button"
        aria-pressed={selected?.id===person.id} onClick={()=>setSelected(person)}>
        {person.name} {person.username && `(@${person.username})`}<br/><small>{person.id}</small>
      </button>)}
      {result && !result.users.length && <p>No matching registered users.</p>}
    </div>
    {(page>0 || result?.more) && <div className="photo-actions">
      <button className="button" disabled={!page} onClick={()=>{setResult(null);setPage(page-1);}}>Previous users</button>
      <button className="button" disabled={!result?.more} onClick={()=>{setResult(null);setPage(page+1);}}>Next users</button>
    </div>}
    {selected && <div><h3>{selected.name} {selected.username && `(@${selected.username})`}</h3>
      <ProfilePhotoEditor key={selected.id} person={selected} path={'/admin/users/'+encodeURIComponent(selected.id)+'/photo'}
        onSaved={version=>{
          setSelected(p=>p?.id===selected.id ? {...p,photoVersion:version} : p);
          setResult(r=>r && {...r,users:r.users.map(p=>p.id===selected.id ? {...p,photoVersion:version} : p)});
          return onSaved?.();
        }}/>
    </div>}
  </div>;
}
