import {handleCallback} from '@vercel/queue';
import {getApi} from '../server/vercel-api.js';
export const POST=handleCallback(async({id})=>{
  if(typeof id==='string'&&/^[a-f0-9]{64}$/.test(id))await (await getApi()).pilot.processJob(id);
},{visibilityTimeoutSeconds:315,retry:(_error,meta)=>({afterSeconds:Math.min(300,5*meta.deliveryCount)})});
