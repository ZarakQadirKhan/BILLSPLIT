import React,{useEffect,useRef,useState} from 'react';
import {Avatar} from './Avatar.jsx';
import {request} from './api.js';
import PhotoCropper from './PhotoCropper.jsx';
import {centerPhoto,croppedPhotoBlob} from './photo-crop.js';

const allowed = ['image/jpeg','image/png','image/webp'];

async function openPhoto(file) {
  if (!allowed.includes(file.type)) throw Error('Choose a JPG, PNG or WebP photo.');
  if (!file.size || file.size > 12*1024*1024) throw Error('Choose a photo up to 12 MB.');
  return createImageBitmap(file,{imageOrientation:'from-image'});
}

export default function ProfilePhotoEditor({person,path,onSaved}) {
  const [version,setVersion] = useState(person.photoVersion);
  const [selection,setSelection] = useState(null);
  const [crop,setCrop] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [feedback,setFeedback] = useState('');
  const active = useRef(true);
  useEffect(()=>{active.current=true;return ()=>{active.current=false;};},[]);
  useEffect(()=>setVersion(person.photoVersion),[person.photoVersion]);
  useEffect(()=>()=>selection?.close(),[selection]);

  async function choose(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);setError('');setFeedback('');
    try {
      const photo = await openPhoto(file);
      if (!active.current) {photo.close();return;}
      setCrop(centerPhoto(photo));
      setSelection(photo);
    } catch (e) {
      if(active.current)setError(e.message || 'Could not read this photo.');
    } finally {
      if(active.current)setBusy(false);
    }
  }
  async function save(method) {
    setBusy(true);setError('');setFeedback('');
    try {
      const body = method==='PUT' ? await croppedPhotoBlob(selection,crop) : undefined;
      const result = await request(path,{method,body});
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
      <Avatar person={{...person,photoVersion:version}}/>
      <label>{selection ? 'Choose a different picture' : 'Choose profile picture'}
        <input type="file" accept={allowed.join(',')} onChange={choose} disabled={busy}/>
      </label>
    </div>
    {selection && <PhotoCropper photo={selection} crop={crop} onChange={setCrop} disabled={busy}/>}
    <div className="photo-actions">
      {selection && <><button type="button" className="button primary" disabled={busy} onClick={()=>save('PUT')}>Save picture</button>
        <button type="button" className="text-button" disabled={busy} onClick={()=>setSelection(null)}>Cancel crop</button></>}
      {version && !selection && <button type="button" className="button" disabled={busy} onClick={()=>save('DELETE')}>Remove picture</button>}
    </div>
    {feedback && <small role="status">{feedback}</small>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </section>;
}
