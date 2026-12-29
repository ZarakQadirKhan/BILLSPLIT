import {validateReceiptReview} from './receipt-review.js';
const pick = (o, keys) =>
  Object.fromEntries(
    keys
      .filter(
        (k) =>
          o?.[k] === null ||
          ["string", "boolean", "number"].includes(typeof o?.[k]),
      )
      .map((k) => [k, o[k]]),
  );
export function receiptFields(r) {
  return {
    ...pick(r, [
      "title",
      "deliveryCents",
      "tipCents",
      "serviceCents",
      "adjustmentCents",
      "adjustmentReason",
      "receiptTotalCents",
    ]),
    ...(r?.receiptReview?{receiptReview:validateReceiptReview(r.receiptReview)}:{}),
    tax: pick(r?.tax, ["confirmed", "basis", "type", "amountCents", "rate"]),
    discount: pick(r?.discount, [
      "type",
      "amountCents",
      "rate",
      "eligibleCapCents",
      "maxDiscountCents",
    ]),
  };
}
export function receiptPart(b, index) {
  const items = b.items.filter((i) => i.receiptIndex === index);
  const diners = new Set(
    items.flatMap((i) =>
      i.allocations.filter((a) => a.quantity > 0).map((a) => a.personId),
    ),
  );
  return {
    ...b,
    ...receiptFields(b.receipts[index]),
    receipts: undefined,
    items,
    participants: b.participants.filter((id) => diners.has(id)),
    payments: null,
  };
}
export function scannedPart(parsed, index) {
  const c = parsed.charges || {},
    options = parsed.paymentOptions?.length > 1;
  return {
    title:
      (parsed.title || "").trim().slice(0, 120) || "Receipt " + (index + 1),
    discount: {
      type:
        c.discountCents > 0
          ? "fixed"
          : c.discountRate != null
            ? "percent"
            : "none",
      amountCents: c.discountCents ?? 0,
      rate: c.discountRate ?? 0,
      eligibleCapCents: c.eligibleCapCents || null,
      maxDiscountCents: c.maxDiscountCents ?? null,
    },
    tax: {
      type:
        !options && c.taxCents == null && c.taxRate != null
          ? "percent"
          : "fixed",
      basis: c.taxBasis || "after",
      confirmed: false,
      amountCents: options ? 0 : (c.taxCents ?? 0),
      rate: options ? 0 : (c.taxRate ?? 0),
    },
    receiptTotalCents: options ? null : (parsed.receiptTotalCents ?? null),
    deliveryCents: c.deliveryCents ?? 0,
    tipCents: c.tipCents ?? 0,
    serviceCents: c.serviceCents ?? 0,
    adjustmentCents: parsed.roundingCents ?? 0,
    adjustmentReason: parsed.roundingCents ? "Printed rounding" : "",
  };
}

// Expand shared printed values before the first selection so changing methods
// never carries a card-only promotion or adjustment into the cash calculation.
export function receiptChoices(receipt) {
  const options=receipt.paymentOptions || [];
  const varies=options.some(o=>o.discountCents!=null || o.discountRate!=null);
  const rounds=options.some(o=>o.roundingCents!=null);
  return options.map(o=>{
    const choice={...o};
    if(varies && o.discountCents==null && o.discountRate==null){
      if(receipt.charges.discountCents!=null) choice.discountCents=receipt.charges.discountCents;
      else if(receipt.charges.discountRate!=null) choice.discountRate=receipt.charges.discountRate;
      else choice.discountCents=0;
    }
    if(rounds) choice.roundingCents=o.roundingCents??receipt.roundingCents??0;
    return choice;
  });
}

export function paymentCharges(o) {
  const hasDiscount=o.discountCents!=null || o.discountRate!=null;
  return {
    ...(hasDiscount?{discount:{
      type:o.discountCents!=null?(o.discountCents?'fixed':'none'):(o.discountRate?'percent':'none'),
      amountCents:o.discountCents??0,rate:o.discountRate??0,eligibleCapCents:null,maxDiscountCents:null
    }}:{}),
    ...(o.roundingCents!=null?{adjustmentCents:o.roundingCents,adjustmentReason:o.roundingCents?'Printed rounding':''}:{}),
    receiptTotalCents:o.receiptTotalCents,
    tax:{type:o.taxCents==null && o.taxRate!=null?'percent':'fixed',amountCents:o.taxCents??0,
      rate:o.taxRate??0,basis:o.taxBasis||'after',confirmed:o.taxCents!=null||o.taxRate!=null}
  };
}

// A follow-up photo is evidence for the same receipt. Never append its rows.
export function footerChanges(parsed) {
  const c=parsed.charges || {}, options=receiptChoices(parsed);
  const part=scannedPart(parsed,0);
  const patch={};
  if(c.discountCents!=null || c.discountRate!=null) patch.discount=part.discount;
  if(c.taxCents!=null || c.taxRate!=null) patch.tax={...part.tax,confirmed:true};
  for(const key of ['deliveryCents','tipCents','serviceCents']){
    if(c[key]!=null) patch[key]=c[key];
  }
  if(parsed.roundingCents!=null){
    patch.adjustmentCents=part.adjustmentCents;
    patch.adjustmentReason=part.adjustmentReason;
  }
  if(parsed.receiptTotalCents!=null) patch.receiptTotalCents=parsed.receiptTotalCents;
  if(options.length>1){
    patch.receiptTotalCents=null;
    patch.tax=part.tax;
    patch.receiptReview={options,selectedOption:null,needsTotal:false,cropped:!!parsed.cropped};
  }
  return patch;
}
