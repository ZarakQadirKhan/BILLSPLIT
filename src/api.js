import {paperBounds,enhancePaper} from '../shared/paper.js';
import {reconcileOCR} from '../shared/parser.js';
import {offlineStore} from './offline/storage.js';
import {receiveLaunch} from './offline/state-sync.js';
import {isOffline} from './offline/client.js';
export function token() { return localStorage.getItem('tab-together-session'); }
export async function request(path, options = {}) {
  const session=token();
  const headers = { ...(options.body && !(options.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}), ...(session ? { Authorization: `Bearer ${session}` } : {}), ...options.headers };
  if(isOffline()&&options.method&&options.method!=='GET'&&!['/recover','/register'].includes(path))throw Error('Connect to the internet to update payments, friends or your profile.');
  const launch=path==='/state'&&!options.method&&typeof window!=='undefined'&&window.takeLaunchState?.(session);
  const started=launch && window.paisayLaunchStart || performance.now();
  const {onTiming,onPreview,...init}=options;
  let response;
  try {
    response=launch ? await launch : await fetch('/api'+path,{
      ...init,headers,body:options.body && !(options.body instanceof Blob)?JSON.stringify(options.body):options.body,
      cache:'no-store',signal:options.signal||AbortSignal.timeout(12000)
    });
    if(!response)throw Error('Launch request unavailable');
  } catch(error) {
    if(options.signal?.aborted)throw error;
    throw Object.assign(Error('Connection interrupted. Your local bills are safe.'),{network:true,timeout:error.name==='TimeoutError'});
  }
  if(onTiming){
    const duration=response.headers?.get?.('server-timing')?.match(/ledger;dur=(\d+)/);
    onTiming({connect:performance.now()-started,database:duration?Number(duration[1]):undefined});
  }
  if(response.status===401||response.status===403&&path==='/state'){await offlineStore.invalidate(session).catch(()=>{});if(token()===session){localStorage.removeItem('tab-together-session');if(typeof window!=='undefined')window.dispatchEvent(new window.Event('paisay-auth-invalid'));}}
  if (!response.ok) { const data = await response.json().catch(() => ({})); const error = Error(data.error || 'Could not connect. Your unsaved changes are still here.'); error.status = response.status; throw error; }
  try {
    if(path==='/state' && response.headers?.get?.('content-type')?.includes('application/x-ndjson')){
      return await receiveLaunch(response,onPreview);
    }
    return await response.json();
  }catch(error){
    if(path!=='/state')throw error;
    throw Object.assign(Error('Sync interrupted.'),{network:true});
  }
}
export async function saveSession(value) { await offlineStore.invalidate().catch(()=>{});localStorage.setItem('tab-together-session', value); }
export async function prepareImage(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw Error('Choose a JPG, PNG, or WebP receipt.');
  if (file.size > 20 * 1024 * 1024) throw Error('Choose a receipt image smaller than 20 MB.');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas'); canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d'); ctx.fillStyle = 'white'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
  for (const quality of [.9, .75, .6, .45]) {
    const blob = await new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(Error('Could not read this image.')), 'image/jpeg', quality));
    if (blob.size <= 2 * 1024 * 1024) return blob;
  }
  throw Error('This image is too large after compression. Crop the receipt and try again.');
}
export async function scanImage(blob, progress) {
  const { createWorker } = await import('tesseract.js'); let worker;
  try { worker = await createWorker('eng', 1, { workerPath: '/ocr/worker/worker.min.js', corePath: '/ocr/core', langPath: '/ocr/lang', workerBlobURL: false, logger: message => progress({ status: message.status, progress: message.progress || 0 }) }); const { data } = await worker.recognize(blob);
    try {
      const bitmap=await createImageBitmap(blob);
      const sideways=bitmap.width>bitmap.height;
      const canvas=document.createElement('canvas');
      const w=canvas.width=sideways?bitmap.height:bitmap.width;
      const h=canvas.height=sideways?bitmap.width:bitmap.height;
      if(w*h>6000000){bitmap.close();return data.text;}
      const ctx=canvas.getContext('2d');
      if(sideways){ctx.translate(w,0);ctx.rotate(Math.PI/2);}
      ctx.drawImage(bitmap,0,0);
      bitmap.close();
      const pixels=ctx.getImageData(0,0,w,h);
      const [left,right]=paperBounds(pixels.data,w,h);
      enhancePaper(pixels.data,w,h);
      canvas.width=right-left;
      ctx.putImageData(pixels,-left,0);
      const second=await worker.recognize(canvas);
      return reconcileOCR(data.text,second.data.text);
    } catch { return data.text; } }
  finally { if (worker) await worker.terminate(); }
}
