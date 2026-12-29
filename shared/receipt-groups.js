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
        c.discountCents != null
          ? "fixed"
          : c.discountRate != null
            ? "percent"
            : "none",
      amountCents: c.discountCents ?? 0,
      rate: c.discountRate ?? 0,
      eligibleCapCents: c.eligibleCapCents ?? null,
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
    adjustmentCents: 0,
    adjustmentReason: "",
  };
}
