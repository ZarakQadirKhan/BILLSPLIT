import {Avatar} from './Avatar.jsx';
import AdminRecovery from './AdminRecovery.jsx';
import {ArrowLeft,ChevronRight} from 'lucide-react';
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

  if(selected)return <div className="admin-person">
    <button className="text-button" onClick={()=>setSelected(null)}><ArrowLeft size={18}/>All profiles</button>
    <div className="admin-person-head"><Avatar person={selected}/><div>
      <h3>{selected.name}</h3>{selected.username&&<strong>@{selected.username}</strong>}
      <small>Account ID · {selected.id}</small>
    </div></div>
    <AdminRecovery key={selected.id} person={selected} path={selectedPath}/>
    <details><summary>Display name and username</summary>
      <ProfileIdentityEditor key={selected.id} person={selected} path={selectedPath}
        onSaved={fields=>updateSelected(selected.id,fields)}/>
    </details>
    <details><summary>Profile picture</summary>
      <ProfilePhotoEditor key={'photo:'+selected.id} person={selected} path={selectedPath+'/photo'}
        onSaved={photoVersion=>updateSelected(selected.id,{photoVersion})}/>
    </details>
  </div>;
  return <div>
    <label>Search registered users<input type="search" value={query} onChange={e=>{
      setResult(null);setQuery(e.target.value);setPage(0);
    }} placeholder="Name, @username or ID"/></label>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="admin-photo-list">
      {result?.users.map(person=><button key={person.id} type="button" className="button"
        onClick={()=>setSelected(person)}>
        <Avatar person={person}/><span>{person.name}<small>{person.username?'@'+person.username:person.id}</small></span><ChevronRight size={18}/>
      </button>)}
      {result && !result.users.length && <p>No matching registered users.</p>}
    </div>
    {(page>0 || result?.more) && <div className="photo-actions">
      <button className="button" disabled={!page} onClick={()=>{setResult(null);setPage(page-1);}}>Previous users</button>
      <button className="button" disabled={!result?.more} onClick={()=>{setResult(null);setPage(page+1);}}>Next users</button>
    </div>}

  </div>;
}
