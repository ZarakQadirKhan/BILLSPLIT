import React,{useEffect,useState} from 'react';
import {request} from './api.js';
import ProfilePhotoEditor from './ProfilePhotoEditor.jsx';
import {normalizeUsername} from '../shared/identity.js';

function ProfileIdentityEditor({person,path,onSaved}) {
  const [name,setName]=useState(person.name);
  const [username,setUsername]=useState(person.username||'');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [status,setStatus]=useState('');
  const nameChanged=name.trim()!==person.name;
  const usernameChanged=username.trim().toLowerCase()!==(person.username||'');
  return <form className="profile-photo-editor" onSubmit={async e=>{
    e.preventDefault();
    setError('');
    setStatus('');
    setBusy(true);
    try {
      const updated=await request(path+'/profile',{method:'PATCH',body:{
        ...(nameChanged?{name:name.trim()}:{}),
        ...(usernameChanged?{username:normalizeUsername(username)}:{})
      }});
      setName(updated.name);
      setUsername(updated.username||'');
      setStatus('Profile names saved.');
      onSaved({name:updated.name,username:updated.username});
    } catch(e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }}>
    <label>Display name<input value={name} onChange={e=>{
      setName(e.target.value);
      setStatus('');
    }} maxLength={60} required disabled={busy}/></label>
    <label>Username<input value={username} onChange={e=>{
      setUsername(e.target.value);
      setStatus('');
    }} maxLength={24} autoCapitalize="none" spellCheck={false} disabled={busy}/></label>
    <small>Bills and payments stay linked to the same account ID.</small>
    <button type="submit" className="button" disabled={busy||!name.trim()||!(nameChanged||usernameChanged)}>
      {busy?'Saving…':'Save profile names'}
    </button>
    {error&&<p className="inline-error" role="alert">{error}</p>}
    {status&&<p role="status">{status}</p>}
  </form>;
}

export default function AdminProfiles({onSaved}) {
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

  const selectedPath=selected && '/admin/users/'+encodeURIComponent(selected.id);
  function updateSelected(id,fields) {
    setSelected(p=>p?.id===id ? {...p,...fields} : p);
    setResult(r=>r && {...r,users:r.users.map(p=>p.id===id ? {...p,...fields} : p)});
    return onSaved?.();
  }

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
      <ProfileIdentityEditor key={selected.id} person={selected} path={selectedPath}
        onSaved={fields=>updateSelected(selected.id,fields)}/>
      <ProfilePhotoEditor key={'photo:'+selected.id} person={selected} path={selectedPath+'/photo'}
        onSaved={photoVersion=>updateSelected(selected.id,{photoVersion})}/>
    </div>}
  </div>;
}
