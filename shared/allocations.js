const EPSILON = 0.000001;
export const assignedQuantity = (item) =>
  item.allocations.reduce((sum, a) => sum + a.quantity, 0);

export function setQuantity(item, personId, quantity) {
  return {
    allocations: [
      ...item.allocations.filter((a) => a.personId !== personId),
      ...(Number.isFinite(quantity) && quantity > 0
        ? [{ personId, quantity }]
        : []),
    ],
  };
}

// Single items move with one tap. Multiple items add one unit without overbooking.
export function tapAssignment(item, personId) {
  if (item.quantity === 1 && !item.allocations.some(a=>a.quantity>0 && a.quantity<1)) return { allocations: [{ personId, quantity: 1 }] };
  const remaining = item.quantity - assignedQuantity(item);
  if (remaining <= EPSILON) return {};
  return setQuantity(
    item,
    personId,
    (item.allocations.find((a) => a.personId === personId)?.quantity || 0) +
      Math.min(1, remaining),
  );
}

export function equalAllocations(quantity, personIds) {
  if (!personIds.length) return [];
  const unit = quantity / personIds.length;
  return personIds.map((personId, index) => ({
    personId,
    quantity: index === personIds.length - 1 ? quantity - unit * index : unit,
  }));
}

// A fixed discount can exceed an invitee's share until they choose their
// items. Run the full financial checks again at final review.
export function collectionIssue(bill,result) {
  if (result.taxMissing || bill.items.some(i=>i.priceMissing)) return 'Check item prices and tax.';
  if (result.receiptDifference || result.parts?.some(r=>r.receiptDifference)) return 'Check receipt totals.';
  if (bill.items.some(i=>assignedQuantity(i)>i.quantity+EPSILON)) return 'Remove extra assignments.';
  if (result.total<=0) return 'Check the bill total.';
  return '';
}
