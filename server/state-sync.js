import {createHash,randomUUID} from 'node:crypto';

// A cursor is only a bandwidth hint. Always authorize and read a fresh ledger.
// Store hashes, never session tokens or account data. A cold instance sends a full snapshot.
const cursors=new Map();
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('base64url');
export function stateResponse(state,previous){
  const base=cursors.get(previous);
  const reuse=base?.owner===state.user.id && base.until>Date.now();
  const fields={},arrays={},hashes={};
  for(const [key,value] of Object.entries(state)){
    const prior=reuse && base.hashes[key];
    if(Array.isArray(value)){
      const ids=value.map(digest);
      hashes[key]=ids;
      if(Array.isArray(prior)){
        if(ids.length===prior.length && ids.every((id,i)=>prior[i]===id))continue;
        const indexes=new Map(prior.map((id,i)=>[id,i]));
        arrays[key]=ids.map((id,i)=>indexes.has(id)?indexes.get(id):[value[i]]);
        continue;
      }
    }else{
      hashes[key]=digest(value);
      if(prior===hashes[key])continue;
    }
    fields[key]=value;
  }
  const cursor=randomUUID();
  for(const [id,row] of cursors)if(row.until<=Date.now())cursors.delete(id);
  if(cursors.size>=64)cursors.delete(cursors.keys().next().value);
  cursors.set(cursor,{owner:state.user.id,hashes,until:Date.now()+120000});
  return {cursor,base:reuse?previous:null,fields,arrays};
}

// Send recent bills and every open balance first on larger accounts. Both
// frames come from one authorized snapshot, including in-flight repayments.
export function sendState(res,state,cursor,stream){
  if(!cursor)return res.json(state);
  const packet=stateResponse(state,cursor);
  if(!stream || cursor!=='start' || state.bills.length<=20)return res.json(packet);
  const open=new Set(state.debts.filter(d=>d.status!=='confirmed').map(d=>d.bill_id));
  const recent=[],older=[];
  state.bills.forEach((b,i)=>{
    if(i<20 || b.status==='draft' || open.has(b.id))recent.push(b);
    else older.push([i,b]);
  });
  if(!older.length)return res.json(packet);
  res.type('application/x-ndjson');
  res.write(JSON.stringify({...packet,fields:{...packet.fields,bills:recent}})+'\n');
  res.end(JSON.stringify(older));
}
