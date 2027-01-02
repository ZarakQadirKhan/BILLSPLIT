import {receiptPart,receiptFields} from './receipt-groups.js';
// All stored money is integer paisa. No model or OCR output does arithmetic.
import { MAX_ROUNDING_CENTS, receiptReviewErrors, validateReceiptReview, taxNeedsEntry } from './receipt-review.js';
export const UNASSIGNED = '__unassigned__';
export const money = cents => new Intl.NumberFormat('en-PK', { style: 'currency', currency: 'PKR', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format((Number(cents) || 0) / 100);
export const toCents = value => Math.round((Number(value) || 0) * 100);
export const id = () => {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  // randomUUID needs HTTPS; getRandomValues also works on a trusted local Wi-Fi URL.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
};
export function distribute(amount, weights) {
  const entries = Object.entries(weights).filter(([, value]) => value > 0);
  const sum = entries.reduce((s, [, value]) => s + value, 0);
  if (!sum) return { [UNASSIGNED]: amount };
  const sign = Math.sign(amount), absolute = Math.abs(amount);
  const rows = entries.map(([key, value], index) => {
    const exact = absolute * value / sum;
    return { key, value: Math.floor(exact), remainder: exact - Math.floor(exact), index };
  });
  let remainder = absolute - rows.reduce((s, row) => s + row.value, 0);
  for (const row of [...rows].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) if (remainder-- > 0) row.value++;
  return Object.fromEntries(rows.map(row => [row.key, row.value * sign]));
}
export function newBill(personId) {
  return { calculationVersion: 2, title: '', date: new Date().toLocaleDateString('en-CA'), paidBy: personId, participants: [personId], items: [], discount: { type: 'none', rate: 0, amountCents: 0, eligibleCapCents: null, maxDiscountCents: null }, tax: { type: 'fixed', rate: 0, amountCents: 0, basis: 'after', confirmed: false }, deliveryCents: 0, serviceCents: 0, tipCents: 0, adjustmentCents: 0, adjustmentReason: '', chargeSplit: 'proportional', receiptTotalCents: null, receiptId: null };
}
export function newRideBill(personId) {
  return normalizeBill({ ...newBill(personId), kind: 'ride', title: 'inDrive ride', fareCents: 0 });
}
export function normalizeBill(bill) {
  if (bill?.kind !== 'ride') return bill;
  const participants = bill.participants || [];
  return {
    ...bill,
    items: [{ id: 'ride-fare', name: 'inDrive fare', quantity: Math.max(1, participants.length), unitPriceCents: 0, lineTotalCents: bill.fareCents, eligible: false, allocations: participants.map(personId => ({ personId, quantity: 1 })) }],
    discount: { type: 'none', rate: 0, amountCents: 0, eligibleCapCents: null, maxDiscountCents: null },
    tax: { type: 'fixed', rate: 0, amountCents: 0, basis: 'after', confirmed: true },
    deliveryCents: 0, serviceCents: 0, tipCents: 0, adjustmentCents: 0, adjustmentReason: '', chargeSplit: 'equal', receiptTotalCents: bill.rideReceiptTotalCents ?? bill.fareCents, receiptId: null,
  };
}
// Old bills implicitly have one payer. Explicit contributions are independent of shares.
export function billPayments(bill, total) {
  return Array.isArray(bill.payments) ? bill.payments : [{ personId: bill.paidBy, amountCents: total }];
}
// The database audience includes funding participants even when they ordered nothing.
export function billAudience(bill) {
  return [...new Set([...bill.participants, ...billPayments(bill, 0).map(p => p.personId)])];
}
export function settlement(bill, total, shares) {
  const payments = billPayments(bill, total);
  const paid = Object.fromEntries((bill.participants || []).map(p => [p, 0]));
  for (const p of payments) paid[p.personId] = (paid[p.personId] || 0) + p.amountCents;
  const paymentDifference = total - payments.reduce((sum, p) => sum + p.amountCents, 0);
  const balances = Object.fromEntries(Object.keys(paid).map(p => [p, paid[p] - (shares[p]?.total || 0)]));
  const credits = Object.fromEntries(Object.entries(balances).filter(([, amount]) => amount > 0));
  const transfers = [];
  // Match net balances, avoiding self-payments and circular repayments. Each debtor
  // pays receivers proportionally; largest remainder conserves every paisa.
  if (paymentDifference === 0 && !(shares[UNASSIGNED]?.total)) {
    for (const [debtorId, balance] of Object.entries(balances)) if (balance < 0) {
      for (const [creditorId, amount] of Object.entries(distribute(-balance, credits))) if (amount > 0 && creditorId !== UNASSIGNED) {
        transfers.push({ debtorId, creditorId, amount });
        credits[creditorId] -= amount;
      }
    }
  }
  return { payments, balances, transfers, paymentDifference };
}
function combinedCalculation(b){
 const parts=b.receipts.map((_,i)=>calculate(receiptPart(b,i)));
 const sum=key=>parts.reduce((s,r)=>s+r[key],0);
 const shares=Object.fromEntries([...b.participants,UNASSIGNED].map(id=>[id,{items:0,discount:0,tax:0,fees:0,total:0}]));
 const errors=[];
 for(const [i,r] of parts.entries()){
  for(const [id,share] of Object.entries(r.shares))for(const k of Object.keys(share))shares[id][k]+=share[k];
  const label='Receipt '+(i+1)+' · ';
  errors.push(...r.errors.map(e=>label+e));
  if(r.receiptDifference)errors.push(label+'Check the total. Difference '+money(r.receiptDifference)+'.');
  if(!b.items.some(item=>item.receiptIndex===i))errors.push(label+'Add an item or remove this receipt.');
 }
 const total=sum('total'),unassigned=sum('unassigned'),unassignedUnits=sum('unassignedUnits');
 const settled=settlement(b,total,shares);
 const receiptDifference=b.receiptTotalCents==null?0:b.receiptTotalCents-total;
 return {parts,subtotal:sum('subtotal'),eligibleBase:sum('eligibleBase'),eligibleSubtotal:sum('eligibleSubtotal'),taxable:sum('taxable'),tax:sum('tax'),discount:sum('discount'),fees:sum('fees'),automaticRounding:sum('automaticRounding'),taxMissing:parts.some(p=>p.taxMissing),total,shares,unassigned,unassignedUnits,assigned:total-unassigned,receiptDifference,...settled,errors,
 complete:!errors.length&&!unassigned&&unassignedUnits<0.000001&&!receiptDifference&&!settled.paymentDifference&&total>0};
}

export function calculate(bill, {autoRound = true} = {}) {
  if(bill.receipts)return combinedCalculation(bill);
  bill = normalizeBill(bill);
  const errors = receiptReviewErrors(bill), shares = {}, eligibleShares = {};
  const ensure = key => shares[key] ||= { items: 0, discount: 0, tax: 0, fees: 0, total: 0 };
  for (const person of bill.participants || []) ensure(person);
  ensure(UNASSIGNED);
  let subtotal = 0, eligibleSubtotal = 0, unassignedUnits = 0;
  for (const item of bill.items || []) {
    const total = item.lineTotalCents ?? Math.round(item.quantity * item.unitPriceCents);
    subtotal += total;
    if (item.eligible !== false) eligibleSubtotal += total;
    const weights = {};
    let assigned = 0;
    for (const allocation of item.allocations || []) {
      if (!(bill.participants || []).includes(allocation.personId)) { errors.push(`${item.name}: unknown participant`); continue; }
      assigned += allocation.quantity;
      weights[allocation.personId] = (weights[allocation.personId] || 0) + allocation.quantity;
    }
    if (assigned > item.quantity + 0.000001) errors.push(`${item.name || 'Item'} is over-assigned by ${(assigned - item.quantity).toFixed(2)} units.`);
    const remaining = Math.max(0, item.quantity - assigned);
    unassignedUnits += remaining;
    if (remaining > 0.000001) weights[UNASSIGNED] = remaining;
    for (const [person, value] of Object.entries(distribute(total, weights))) {
      ensure(person).items += value;
      if (item.eligible !== false) eligibleShares[person] = (eligibleShares[person] || 0) + value;
    }
  }
  const d = bill.discount || {};
  const modern = bill.calculationVersion === 2;
  const equalWeights = Object.fromEntries((bill.participants || []).map(p => [p, 1]));
  const equalDiscount = modern && d.type === 'fixed';
  const eligibleBase = Math.min(eligibleSubtotal, d.eligibleCapCents ?? eligibleSubtotal);
  let discount = d.type === 'percent' ? Math.round(eligibleBase * d.rate / 100) : d.type === 'fixed' ? d.amountCents : 0;
  if (!equalDiscount) discount = Math.max(0, Math.min(discount || 0, eligibleBase, modern ? Infinity : d.maxDiscountCents ?? Infinity));
  for (const [person, value] of Object.entries(distribute(discount, equalDiscount ? equalWeights : eligibleShares))) {
    ensure(person).discount = value;
    if (equalDiscount && value > (eligibleShares[person] || 0)) errors.push('The equal discount exceeds someone’s eligible items. Reduce the discount or change the split.');
  }
  const t = bill.tax || {}, taxable = t.basis === 'before' ? subtotal : subtotal - discount;
  const taxMissing = taxNeedsEntry(bill);
  const tax = taxMissing ? 0 : t.type === 'percent' ? Math.round(taxable * (t.rate || 0) / 100) : t.amountCents || 0;
  let fees = (bill.deliveryCents || 0) + (bill.serviceCents || 0) + (bill.tipCents || 0) + (bill.adjustmentCents || 0);
  const discountedWeights = Object.fromEntries(Object.entries(shares).map(([p, s]) => [p, s.items - s.discount]));
  const beforeWeights = Object.fromEntries(Object.entries(shares).map(([p, s]) => [p, s.items]));

  // Fully discounted bills still have a meaningful pre-discount basis for fixed charges.
  const proportionalWeights = Object.values(discountedWeights).some(v => v > 0) ? discountedWeights : beforeWeights;
  const taxWeights = t.basis === 'before' ? beforeWeights : modern ? discountedWeights : proportionalWeights;
  for (const [p, value] of Object.entries(distribute(tax, taxWeights))) ensure(p).tax = value;
  if (modern) {
    const allocateFee = (amount, weights) => {
      for (const [person, value] of Object.entries(distribute(amount || 0, weights))) ensure(person).fees += value;
    };
    const hasBase = weights => Object.values(weights).some(value => value > 0);
    if ((tax > 0 && !hasBase(taxWeights)) || ((bill.deliveryCents || bill.tipCents) && !hasBase(beforeWeights))) {
      errors.push('A proportional charge needs a positive item subtotal. Review the items, discount or charges.');
    }
    allocateFee(bill.deliveryCents, beforeWeights);
    allocateFee(bill.tipCents, beforeWeights);
    allocateFee(bill.serviceCents, equalWeights);
    allocateFee(bill.adjustmentCents, proportionalWeights);
  } else for (const [p, value] of Object.entries(distribute(fees, bill.chargeSplit === 'equal' ? equalWeights : proportionalWeights))) ensure(p).fees = value;
  // Recompute from the original charges on every edit, including manual adjustments.
  const difference = bill.receiptTotalCents - (subtotal - discount + tax + fees);
  let automaticRounding = 0;
  if (autoRound && bill.kind !== 'ride' && bill.receiptTotalCents > 0 && subtotal > 0 &&
      !errors.length && Number.isSafeInteger(difference) && difference !== 0 &&
      Math.abs(difference) <= MAX_ROUNDING_CENTS) {
    const weights = Object.fromEntries(Object.entries(shares).map(([person, share]) =>
      [person, share.items - share.discount + share.tax + share.fees]));
    if (Object.values(weights).some(value => value > 0)) {
      automaticRounding = difference;
      fees += automaticRounding;
      for (const [person, value] of Object.entries(distribute(automaticRounding, weights))) {
        shares[person].fees += value;
      }
    }
  }
  for (const [person, share] of Object.entries(shares)) {
    share.total = share.items - share.discount + share.tax + share.fees;
    if (share.total < 0) errors.push(`${person === UNASSIGNED ? 'Unassigned' : 'A participant’s'} share is negative. Reduce the adjustment.`);
  }
  const total = subtotal - discount + tax + fees;
  const unassigned = shares[UNASSIGNED].total;
  const receiptDifference = bill.receiptTotalCents == null ? 0 : bill.receiptTotalCents - total;
  const settled = settlement(bill, total, shares);
  return { subtotal, eligibleSubtotal, eligibleBase, discount, taxable, tax, taxMissing, fees, automaticRounding, total, shares, unassigned, unassignedUnits, assigned: total - unassigned, receiptDifference, ...settled, errors, complete: !errors.length && unassigned === 0 && unassignedUnits < 0.000001 && receiptDifference === 0 && settled.paymentDifference === 0 && total > 0 && (bill.items || []).length > 0 };
}
export function validateBill(bill) {
  if (!bill || typeof bill !== 'object') throw Error('Invalid bill.');
  const str = (v, max) => typeof v === 'string' && v.length <= max;
  const cents = (v, negative = false) => Number.isSafeInteger(v) && v >= (negative ? -10000000000 : 0) && v <= 10000000000;
  if (bill.kind != null && !['food', 'ride'].includes(bill.kind)) throw Error('Choose a food bill or an inDrive ride.');
  if (bill.kind === 'ride' && !cents(bill.fareCents)) throw Error('Enter a valid ride fare.');
  bill = normalizeBill(bill);
  if (!str(bill.title, 120) || !bill.title.trim()) throw Error('Give your bill a name.');
  if (bill.outingId != null && (!str(bill.outingId, 100) || !bill.outingId)) throw Error('Choose a valid outing.');
  if (!str(bill.date, 10) || !/^\d{4}-\d{2}-\d{2}$/.test(bill.date)) throw Error('Enter a valid date.');
  if (!Array.isArray(bill.participants) || !bill.participants.length || bill.participants.length > 50 || new Set(bill.participants).size !== bill.participants.length) throw Error('Choose 1–50 unique participants.');
  if (bill.participants.some(person => !str(person, 100) || !person) || !str(bill.paidBy, 100)) throw Error('Choose valid participants.');
  if (bill.calculationVersion != null && ![1,2].includes(bill.calculationVersion)) throw Error('Unknown bill calculation version.');
  if (!bill.paidBy || (bill.calculationVersion !== 2 && !bill.participants.includes(bill.paidBy))) throw Error('The payer must be a participant.');
  if (bill.payments != null) {
    if (!Array.isArray(bill.payments) || !bill.payments.length || bill.payments.length > 50 || new Set(bill.payments.map(p => p?.personId)).size !== bill.payments.length) throw Error('Choose unique payers.');
    for (const p of bill.payments) if (!p || !str(p.personId,100) || !p.personId || (bill.calculationVersion !== 2 && !bill.participants.includes(p.personId)) || !cents(p.amountCents)) throw Error('Enter a valid amount for each payer.');
  }
  if (!Array.isArray(bill.items) || bill.items.length > 200) throw Error('A bill can contain up to 200 items.');
  if(bill.receiptReview!=null) validateReceiptReview(bill.receiptReview);
  const ids = new Set();
  for (const item of bill.items) {
    if (!str(item.id, 100) || ids.has(item.id)) throw Error('Invalid or duplicate item.');
    ids.add(item.id);
    if(item.priceMissing!=null&&typeof item.priceMissing!=='boolean') throw Error('Invalid missing price flag.');
    if (!str(item.name, 200) || !item.name.trim()) throw Error('Every item needs a name.');
    if (!Number.isFinite(item.quantity) || item.quantity <= 0 || item.quantity > 10000) throw Error('Item quantities must be greater than zero.');
    if (!cents(item.unitPriceCents) || (item.lineTotalCents != null && !cents(item.lineTotalCents)) || !cents(item.lineTotalCents ?? Math.round(item.quantity * item.unitPriceCents))) throw Error('Enter valid item prices.');
    if (!Array.isArray(item.allocations) || item.allocations.length > 50 || new Set(item.allocations.map(a => a.personId)).size !== item.allocations.length) throw Error('Invalid item allocations.');
    for (const a of item.allocations) if (!bill.participants.includes(a.personId) || !Number.isFinite(a.quantity) || a.quantity < 0 || a.quantity > 10000) throw Error('Invalid assigned quantity.');
  }
  const d = bill.discount, t = bill.tax;
  if (t?.confirmed != null && typeof t.confirmed !== 'boolean') throw Error('Confirm the tax entry.');
  if (!d || !['none', 'fixed', 'percent'].includes(d.type) || !Number.isFinite(d.rate) || d.rate < 0 || d.rate > 100 || !cents(d.amountCents) || (d.eligibleCapCents != null && !cents(d.eligibleCapCents)) || (d.maxDiscountCents != null && !cents(d.maxDiscountCents))) throw Error('Check your discount settings.');
  if (!t || !['fixed', 'percent'].includes(t.type) || !['before', 'after'].includes(t.basis) || !Number.isFinite(t.rate) || t.rate < 0 || t.rate > 100 || !cents(t.amountCents)) throw Error('Check your tax settings.');
  for (const k of ['deliveryCents', 'serviceCents', 'tipCents']) if (!cents(bill[k])) throw Error('Check your additional charges.');
  if (!cents(bill.adjustmentCents, true) || !str(bill.adjustmentReason || '', 200) || (bill.adjustmentCents !== 0 && !bill.adjustmentReason?.trim())) throw Error('Give your manual adjustment a reason.');
  if (!['equal', 'proportional'].includes(bill.chargeSplit) || (bill.receiptTotalCents != null && !cents(bill.receiptTotalCents))) throw Error('Invalid total or fee split.');
  if(bill.receipts!=null){
    if(!Array.isArray(bill.receipts)||!bill.receipts.length||bill.receipts.length>6||bill.kind==='ride'||bill.calculationVersion!==2||
       bill.items.some(i=>!Number.isInteger(i.receiptIndex)||i.receiptIndex<0||i.receiptIndex>=bill.receipts.length))throw Error('Check the receipt for each item.');
    for(const [index,part] of bill.receipts.entries()){
      if(!str(part?.title,120)||!part.title.trim())throw Error('Name each receipt.');
      validateBill({...receiptPart(bill,index),participants:bill.participants});
    }
    if(bill.discount.type!=='none'||bill.tax.amountCents||bill.tax.rate||bill.deliveryCents||bill.tipCents||bill.serviceCents||bill.adjustmentCents)throw Error('Enter charges on each receipt separately.');
  }
  const result = calculate(bill);
  if (!Number.isSafeInteger(result.total) || result.total > 10000000000 || result.subtotal > 10000000000) throw Error('Bill total is too large.');
  // Only persist the reviewed bill fields, never client metadata or image blobs.
  const stored = Object.fromEntries(Object.keys(newBill(bill.paidBy)).map(key => [key, bill[key]]));
  if (bill.calculationVersion === 2 && bill.payments) stored.paidBy = bill.payments[0].personId;
  stored.kind = bill.kind || 'food';
  stored.outingId = bill.outingId ?? null;
  if(bill.receiptReview) stored.receiptReview=validateReceiptReview(bill.receiptReview);
  if (Array.isArray(bill.payments)) stored.payments = bill.payments.map(({ personId, amountCents }) => ({ personId, amountCents }));
  stored.receiptId = null;
  if (bill.kind === 'ride') {
    stored.fareCents = bill.fareCents;
    if (bill.rideReceiptTotalCents != null) stored.rideReceiptTotalCents = bill.rideReceiptTotalCents;
  }
  if(bill.receipts)stored.receipts=bill.receipts.map(receiptFields);
  stored.items = bill.items.map(item => ({ ...bill.receipts?{receiptIndex:item.receiptIndex}:{},id: item.id, name: item.name, quantity: item.quantity, unitPriceCents: item.unitPriceCents, lineTotalCents: item.lineTotalCents ?? null, priceMissing:!!item.priceMissing, eligible: item.eligible !== false, allocations: item.allocations.map(({ personId, quantity }) => ({ personId, quantity })) }));
  stored.discount = Object.fromEntries(['type', 'rate', 'amountCents', 'eligibleCapCents', 'maxDiscountCents'].map(key => [key, bill.discount[key]]));
  stored.tax = { ...Object.fromEntries(['type', 'rate', 'amountCents', 'basis'].map(key => [key, bill.tax[key]])), confirmed: bill.tax.confirmed === true };
  return stored;
}
