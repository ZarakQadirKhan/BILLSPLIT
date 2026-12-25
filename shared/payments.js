export const confirmedAmount = d => d.paid_amount ?? (d.status === 'confirmed' ? d.amount : 0);
export const remainingAmount = d => Math.max(0, d.amount - confirmedAmount(d));
export const pendingAmount = d => d.pending_amount ?? (d.status === 'marked_paid' ? remainingAmount(d) : 0);
export const payableAmount = d => Math.max(0, remainingAmount(d) - pendingAmount(d));
export const paymentStatus = (amount, paid, pending) => paid === amount ? 'confirmed' : pending > 0 ? 'marked_paid' : 'accepted';
export const repaymentCard = p => ({ ...p, repaymentId: p.id, bill_id: p.allocations[0]?.billId,
  status: p.status === 'pending' ? 'marked_paid' : p.status === 'confirmed' ? 'confirmed' : 'accepted' });
export const offsetAmount = d => d.offset_amount ?? 0;
export const mutualOffsetAmount = d => offsetAmount(d) - (d.group_offset_amount || 0);
export const externalConfirmedAmount = d => confirmedAmount(d) - offsetAmount(d);
export function validDebtAmounts(d) {
  const paid = confirmedAmount(d), offset = offsetAmount(d), pending = pendingAmount(d);
  return [d.amount, paid, offset, pending].every(Number.isSafeInteger) && d.amount > 0 &&
    offset >= 0 && paid >= offset && paid <= d.amount && pending >= 0 && pending <= d.amount - paid;
}
export function assertDebtAmounts(d) {
  if (!validDebtAmounts(d)) throw Object.assign(Error('Payment records need review. No balance was changed.'), { status: 409 });
}
export const settlementLabel = d => d.group_offset_amount ? 'Settled through group plan' : d.status === 'confirmed' && offsetAmount(d) > 0
  ? externalConfirmedAmount(d) === 0 ? 'Settled through Smart Offset' : 'Settled (payment + offset)'
  : d.status === 'confirmed' ? 'Paid' : null;
