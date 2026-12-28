const delays=[1000,2000,4000,8000,15000];
export const retryDelayMs=step=>delays[step-1]??30000;

export async function reachable(){
  if(globalThis.navigator?.onLine===false)return false;
  try{
    const response=await fetch('/api/health',{cache:'no-store',signal:AbortSignal.timeout(2500)});
    return response.ok && (await response.json()).ok===true;
  }catch{return false;}
}

// No profile IDs, URLs, payloads or tokens in diagnostic samples.
const samples=[];
export function recordSync(sample){
  samples.push({...sample,at:Date.now()});
  if(samples.length>100)samples.shift();
}
export function diagnostics(){
  const ok=samples.filter(s=>!s.failure);
  const failures=samples.filter(s=>s.failure);
  function mean(key){
    const values=ok.map(s=>s[key]).filter(Number.isFinite);
    return values.length?Math.round(values.reduce((a,b)=>a+b,0)/values.length)+' ms':'—';
  }
  return {connect:mean('connect'),sync:mean('sync'),database:mean('database'),
    attempts:samples.length,failed:failures.length,last:ok.at(-1)?.at,reason:failures.at(-1)?.failure};
}
