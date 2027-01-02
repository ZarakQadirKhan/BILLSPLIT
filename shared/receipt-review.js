export const MAX_ROUNDING_CENTS = 500;

export const taxNeedsEntry = bill => bill.kind !== 'ride' && bill.status !== 'published' && bill.tax?.confirmed !== true;

export function receiptReviewErrors(bill) {
  const errors=[];
  if (taxNeedsEntry(bill)) errors.push('Enter tax before sending. Enter 0 if there was no tax.');
  for(const item of bill.items||[]) if(item.priceMissing) errors.push(`Enter the price for ${item.name || 'this item'}, or confirm it was free.`);
  return errors;
}

export function validateReceiptReview(review) {
  if(!review || typeof review!=='object' || typeof review.needsTotal!=='boolean' || !Array.isArray(review.options) || review.options.length>6) throw Error('Invalid receipt review.');
  if(review.selectedOption!==null && review.selectedOption!=='manual' && (!Number.isInteger(review.selectedOption)||review.selectedOption<0||review.selectedOption>=review.options.length)) throw Error('Invalid receipt choice.');
  const options=review.options.map(o=>{
    if(!o || typeof o.label!=='string'||!o.label.trim()||o.label.length>80) throw Error('Invalid receipt option.');
    for(const field of ['taxCents','receiptTotalCents']) if(o[field]!==null&&(!Number.isSafeInteger(o[field])||o[field]<0||o[field]>10000000000)) throw Error('Invalid receipt option amount.');
    if(o.taxRate!==null&&(!Number.isFinite(o.taxRate)||o.taxRate<0||o.taxRate>100)) throw Error('Invalid receipt option tax.');
    if(![null,'before','after'].includes(o.taxBasis)) throw Error('Invalid receipt option tax basis.');
    const extras={};
    for(const key of ['discountCents','roundingCents','discountRate']){
      const n=o[key];
      if(n==null) continue;
      if(key==='discountRate' ? !Number.isFinite(n)||n<0||n>100 :
         !Number.isSafeInteger(n)||(key==='roundingCents'?Math.abs(n)>MAX_ROUNDING_CENTS:n<0||n>1e10))
        throw Error('Invalid payment discount or rounding.');
      extras[key]=n;
    }
    return {...extras,label:o.label,taxCents:o.taxCents,taxRate:o.taxRate,taxBasis:o.taxBasis,receiptTotalCents:o.receiptTotalCents};
  });
  return {...(review.cropped===true?{cropped:true}:{}),needsTotal:review.needsTotal,selectedOption:review.selectedOption,options};
}
