import {id,newBill,normalizeBill,validateBill} from '../shared/calculations.js';

// A fresh editable bill: never carry database identity, old receipt reconciliation,
// repayment state, photos or the previous outing into the new occasion.
export function repeatBill(source,excludedIds=[]) {
  const bill=structuredClone(validateBill(source));
  bill.calculationVersion=2;
  bill.discount.maxDiscountCents=null;
  bill.date=newBill(bill.paidBy).date;
  bill.outingId=null;
  bill.receiptId=null;
  bill.receiptTotalCents=null;
  for(const part of bill.receipts||[]){part.tax.confirmed=false;part.receiptTotalCents=null;part.adjustmentCents=0;part.adjustmentReason='';}
  delete bill.receiptReview;
  bill.tax = { ...bill.tax, confirmed: false };
  bill.adjustmentCents=0;
  bill.adjustmentReason='';
  const excluded=new Set(excludedIds);
  bill.participants=bill.participants.filter(id=>!excluded.has(id));
  bill.items=bill.items.map(item=>({...item,id:id(),allocations:item.allocations.filter(a=>!excluded.has(a.personId))}));
  if(excluded.has(bill.paidBy)||bill.payments?.some(p=>excluded.has(p.personId))){
    bill.paidBy='';bill.payments=null;
  }
  return {...normalizeBill(bill),entryMode:'manual',_localDraftId:id(),_repeatTitle:source.title};
}
