export const isGuestId = id => typeof id === 'string' && id.startsWith('guest-');
export const newGuestId = () => 'guest-' + crypto.randomUUID();
export function guestName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) throw Error('Enter a guest name of 1–60 characters.');
  return name;
}
export function guestLabel(p) {
  return p.name + ' · Guest ' + p.id.slice(-6) + (p.pending ? ' · pending sync' : '');
}

export const CREATE_GUEST='create-guest:';
const fold=name=>(name||'').trim().normalize('NFKC').toLowerCase();
function similar(a,b){
  // Rank likely transcription variants. Only exact matches are auto-selected.
  const sound=s=>s.replace(/ph/g,'f').replace(/q/g,'k').replace(/h/g,'').replace(/[aeiouy]+/g,'a').replace(/(.)\1+/g,'$1');
  if(sound(a)===sound(b))return true;
  if(Math.abs(a.length-b.length)>2)return false;
  let previous=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){
    const row=[i];
    for(let j=1;j<=b.length;j++)row[j]=Math.min(row[j-1]+1,previous[j]+1,previous[j-1]+Number(a[i-1]!==b[j-1]));
    previous=row;
  }
  return previous[b.length]<=(Math.max(a.length,b.length)>5?2:1);
}
export function resolveParticipant(token,people){
  const q=fold(token).replace(/^@/,'');
  const explicit=people.filter(p=>token.trim().startsWith('@')?p.username&&fold(p.username)===q:p.id===token&&/^[0-9a-f-]{36}$|^guest-/.test(token));
  if(explicit.length===1)return {id:explicit[0].id};
  let exact=people.filter(p=>[p.rawName||p.name,p.username,p.id,p.guest?guestLabel({...p,name:p.rawName||p.name,pending:false}):null].some(n=>n&&fold(n)===q));
  const given=people.filter(p=>fold(p.rawName||p.name).split(/\s+/)[0]===q);
  if(given.length>1)exact=given;
  if(exact.length===1)return {id:exact[0].id};
  const close=people.filter(p=>{
    const name=fold(p.rawName||p.name);
    return similar(q,name)||(!q.includes(' ')&&name.split(/\s+/).some(part=>similar(q,part)));
  });
  const candidates=exact.length?exact:close.length?close:people;
  const options=candidates.map(p=>[p.id,p.guest?guestLabel({...p,name:p.rawName||p.name}):p.username?p.name+' (@'+p.username+')':p.name]);
  if(!exact.length && token.trim().length<=60)options.push([CREATE_GUEST,'Create guest “'+token.trim()+'”']);
  return {options};
}
