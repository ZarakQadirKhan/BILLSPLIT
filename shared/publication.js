import {validateBill,calculate} from './calculations.js';
import {draftSnapshot} from './bill-snapshot.js';
export const PUBLICATION_VERSION=1;
export function publicationPayload(bill,base=null){
 const normalized=validateBill(draftSnapshot(bill));
 if(!calculate(normalized).complete)throw Error('Finish assignments, tax, totals and payer contributions before sending.');
 if(base!==null&&(!base||typeof base.id!=='string'||base.id.length>100||!Number.isSafeInteger(base.version)||base.version<1))throw Error('Invalid server draft version.');
 return {bill:normalized,base:base?{id:base.id,version:base.version}:null};
}
export function canonical(value){
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(v=>canonical(v)??'null').join(',')+']';
 return '{'+Object.keys(value).filter(k=>value[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
}
export async function fingerprint(payload){
 const bytes=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(payload)));
 return [...new Uint8Array(bytes)].map(n=>n.toString(16).padStart(2,'0')).join('');
}
