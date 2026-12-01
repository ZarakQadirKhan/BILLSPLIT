import {waitUntil} from '@vercel/functions';
import {send} from '@vercel/queue';
import {createApi} from './api.js';

let ready;
export function getApi(){
  if(!ready)ready=createApi(undefined,{background:waitUntil,whatsapp:{
    enqueue:id=>send('wa-inbound',{id},{idempotencyKey:id,retentionSeconds:90000})
  }}).catch(error=>{ready=null;throw error;});
  return ready;
}
