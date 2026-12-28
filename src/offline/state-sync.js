// Only an exact, in-memory server snapshot can be a delta base. Offline snapshots
// are deliberately redacted and local optimistic payments must never be a base.
export function expandState(packet,baseline){
  if(!packet.cursor)return packet;
  if(packet.base && packet.base!==baseline?.cursor)throw Error('Sync expired. Refresh your balances.');
  const next={...(packet.base?baseline.state:{}),...packet.fields};
  for(const [key,rows] of Object.entries(packet.arrays)){
    next[key]=rows.map(row=>Array.isArray(row)?row[0]:baseline.state[key][row]);
  }
  return next;
}

let baseline;
export async function readState(request,session,currentToken,scores,onTiming,onPreview){
  const prior=baseline?.session===session?baseline:null;
  const packet=await request('/state',{headers:{'X-Paisay-Sync':prior?.cursor||'start',...(onPreview?{'X-Paisay-Stream':'1'}:{}),...(scores?{'X-Paisay-Scores':'1'}:{})},onTiming,onPreview});
  const state=expandState(packet,prior);
  if(currentToken()===session && packet.cursor){
    baseline={session,cursor:packet.cursor,state:structuredClone(state)};
  }
  if(!packet.cursor)return state;
  return {...state,events:state.events??[],scoreboard:state.scoreboard??[],
    deferredActivity:!prior,needsScores:!scores};
}

// Never persist a partial frame. A broken stream falls back to the last complete cache.
export async function receiveLaunch(response,onPreview){
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let text='',packet;
  while(true){
    const chunk=await reader.read();
    if(chunk.done)break;
    text+=decoder.decode(chunk.value,{stream:true});
    if(!packet && text.includes('\n')){
      const boundary=text.indexOf('\n');
      packet=JSON.parse(text.slice(0,boundary));
      text=text.slice(boundary+1);
      onPreview?.({...packet.fields,events:[],scoreboard:[],bills:[...packet.fields.bills]});
    }
  }
  const older=JSON.parse(text+decoder.decode());
  const recent=packet.fields.bills;
  const bills=new Array(recent.length+older.length);
  for(const [index,bill] of older)bills[index]=bill;
  for(let i=0,j=0;i<bills.length;i++)if(!bills[i])bills[i]=recent[j++];
  packet.fields.bills=bills;
  return packet;
}
