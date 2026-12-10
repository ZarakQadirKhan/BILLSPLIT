import React,{useEffect,useRef,useState} from 'react';
import {Avatar} from './Avatar.jsx';
import {request} from './api.js';
import './profile-photos.css';

const allowed = ['image/jpeg','image/png','image/webp'];

async function preparePhoto(file) {
  if (!allowed.includes(file.type)) throw Error('Choose a JPG, PNG or WebP photo.');
  if (!file.size || file.size > 12*1024*1024) throw Error('Choose a photo up to 12 MB.');
  const bitmap = await createImageBitmap(file,{imageOrientation:'from-image'});
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 192;
    const side = Math.min(bitmap.width,bitmap.height);
    const context = canvas.getContext('2d',{alpha:false});
    context.fillStyle = '#fff';
    context.fillRect(0,0,192,192);
    context.drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,192,192);
    return await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob ? resolve(blob) : reject(Error('Could not prepare this photo.')),'image/jpeg',0.87));
  } finally {
    bitmap.close();
  }
}

export default function ProfilePhotoEditor({person,path,onSaved}) {
  const [version,setVersion] = useState(person.photoVersion);
  const [selection,setSelection] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [feedback,setFeedback] = useState('');
  const active = useRef(true);
  useEffect(()=>{active.current=true;return ()=>{active.current=false;};},[]);
  useEffect(()=>setVersion(person.photoVersion),[person.photoVersion]);
  useEffect(()=>()=>{if(selection)URL.revokeObjectURL(selection.url);},[selection]);

  async function choose(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    setSelection(null);setBusy(true);setError('');setFeedback('');
    try {
      const blob = await preparePhoto(file);
      if (active.current) setSelection({blob,url:URL.createObjectURL(blob)});
    } catch (e) {
      setError(e.message || 'Could not read this photo.');
    } finally {
      setBusy(false);
    }
  }
  async function save(method) {
    setBusy(true);setError('');setFeedback('');
    try {
      const result = await request(path,{method,body:method==='PUT' ? selection.blob : undefined});
      setVersion(result.photoVersion);
      setSelection(null);
      setFeedback(method==='PUT'?'Profile picture saved.':'Profile picture removed.');
      await onSaved?.(result.photoVersion);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="profile-photo-editor" aria-label="Profile picture">
    <div className="photo-preview">
      <Avatar person={{...person,photoVersion:version}} preview={selection?.url}/>
      <label>{selection ? 'Choose a different picture' : 'Choose profile picture'}
        <input type="file" accept={allowed.join(',')} onChange={choose} disabled={busy}/>
      </label>
    </div>
    {selection && <small>Preview · Save to use this photo.</small>}
    <div className="photo-actions">
      {selection && <><button type="button" className="button primary" disabled={busy} onClick={()=>save('PUT')}>Save picture</button>
        <button type="button" className="text-button" disabled={busy} onClick={()=>setSelection(null)}>Cancel preview</button></>}
      {version && !selection && <button type="button" className="button" disabled={busy} onClick={()=>save('DELETE')}>Remove picture</button>}
    </div>
    {feedback && <small role="status">{feedback}</small>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </section>;
}
