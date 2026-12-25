import {newBill,newRideBill} from '../shared/calculations.js';
import {draftSnapshot} from '../shared/bill-snapshot.js';

// Only these launch defaults vary with the date, signed-in person and outing.
// Keep them local so a resumed draft can recognize a return to its initial values.
export function draftDefaults(bill){
  return {
    date:typeof bill.date==='string'?bill.date:'',
    participants:(bill.participants||[]).filter(id=>typeof id==='string'),
    paidBy:typeof bill.paidBy==='string'?bill.paidBy:'',
    outingId:typeof bill.outingId==='string'?bill.outingId:null,
  };
}
export function emptyDraft(userId,bill,defaults){
  const template=bill.kind==='ride'?newRideBill(userId):newBill(userId);
  return {...template,...defaults,title:''};
}
export function workKey(bill){
  const data=draftSnapshot(bill);
  for(const k of ['id','version','creatorId','status','entryMode','guidedDraft','waitingForScan','_repeatTitle'])delete data[k];
  data.kind=data.kind||'food';
  data.title=(data.title||'').trim();
  data.outingId=data.outingId||null;
  if(!data.payments?.length)delete data.payments;
  if(data.receiptReview&&!data.receiptReview.options.length&&!data.receiptReview.needsTotal&&data.receiptReview.selectedOption==='manual')delete data.receiptReview;
  data.participants.sort();
  if(data.kind==='ride'){
    // These values are regenerated from the fare and current passengers.
    delete data.items;
    data.fareCents=data.fareCents||0;
    if(data.receiptTotalCents===data.fareCents||!data.receiptTotalCents)data.receiptTotalCents=null;
    if(!data.rideReceiptTotalCents)delete data.rideReceiptTotalCents;
  }
  return JSON.stringify(Object.fromEntries(Object.keys(data).sort().map(key=>[key,data[key]])));
}

// Blank fields and their untouched launch defaults both count as empty. Keep
// the exact key for change detection on drafts that already contain work.
export function emptyWorkKey(bill,defaults){
  return workKey({...bill,date:bill.date||defaults.date,paidBy:bill.paidBy||defaults.paidBy,
    participants:bill.participants.length?bill.participants:defaults.participants,outingId:bill.outingId||defaults.outingId});
}
