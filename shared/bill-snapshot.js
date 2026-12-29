import {receiptFields} from './receipt-groups.js';
const pick=(source,keys)=>Object.fromEntries(keys.filter(k=>source&&source[k]!==undefined&&(source[k]===null||['string','boolean'].includes(typeof source[k])||typeof source[k]==='number'&&Number.isFinite(source[k]))).map(k=>[k,source[k]]));
// Allowlist bill data. Photos, OCR text, model transcripts, credentials and blobs
// must never enter browser draft storage, even if supplied as extra properties.
export function draftSnapshot(bill) {
  if(!bill||typeof bill!=='object'||Array.isArray(bill)||!Array.isArray(bill.items)||!Array.isArray(bill.participants))throw Error('Invalid draft');
  const data=pick(bill,['id','version','calculationVersion','creatorId','status','title','date','paidBy','participants','kind','fareCents','rideReceiptTotalCents','entryMode','guidedDraft','waitingForScan','deliveryCents','serviceCents','tipCents','adjustmentCents','adjustmentReason','chargeSplit','receiptTotalCents','outingId','_repeatTitle']);
  data.participants=bill.participants.filter(p=>typeof p==='string');
  if(Array.isArray(bill.receipts))data.receipts=bill.receipts.map(receiptFields);
  data.items=(bill.items||[]).map(i=>({...pick(i,['id','receiptIndex','name','quantity','unitPriceCents','lineTotalCents','eligible','uncertain','priceMissing','voiceQuestion','voiceField']),allocations:(i.allocations||[]).map(a=>pick(a,['personId','quantity']))}));
  data.discount=pick(bill.discount||{},['type','rate','amountCents','eligibleCapCents','maxDiscountCents']);
  data.tax=pick(bill.tax||{},['type','rate','amountCents','basis','confirmed']);
  if(Array.isArray(bill.payments))data.payments=bill.payments.map(p=>pick(p,['personId','amountCents']));
  if(bill.receiptReview)data.receiptReview={...pick(bill.receiptReview,['needsTotal','selectedOption','cropped']),options:(bill.receiptReview.options||[]).map(o=>pick(o,['label','discountCents','discountRate','roundingCents','taxCents','taxRate','taxBasis','receiptTotalCents']))};
  return data;
}
