import { completionQuestions } from "../shared/bill-completion.js";
import {
  previewVoiceBill,
  proposalForEditor,
  validateVoiceProposal,
} from "../shared/voice-bill.js";
import { newBill, newRideBill } from "../shared/calculations.js";

export function voiceBase(context, userId, kind) {
  const ride = kind === "ride";
  const defaults = ride ? newRideBill(userId) : newBill(userId);
  return {
    ...defaults,
    paidBy: "",
    participants: [],
    ...context,
    kind: ride ? "ride" : "food",
    tax: { ...defaults.tax, ...context.tax },
    discount: { ...defaults.discount, ...context.discount },
    payments: context.payments?.length ? context.payments : null,
  };
}

// Audio context is an untrusted projection, not a complete ledger.
export const clipQuestions = (bill) =>
  completionQuestions(bill, { taxMissing: bill.tax?.confirmed !== true });

export function checkClip(context, patch, userId, people) {
  if (patch.expenseType === "unclear") return [];
  const base = voiceBase(context, userId, patch.expenseType);
  const { bill, needs } = previewVoiceBill(
    base,
    proposalForEditor(patch, patch.expenseType, !!context.kind),
    people,
    userId,
  );
  // Ambiguity must be decided by the user, even if a second transcript
  // happens to contain just one of two possible interpretations.
  if (needs.length) return [];
  const pending = clipQuestions(bill).filter(
    (q) => !["title", "total", "payments"].includes(q.field),
  );
  if (!context.kind) return pending;
  // A short answer should not trigger another listen for unrelated omissions.
  const first = clipQuestions(base)[0];
  return pending.filter(
    (q) =>
      (q.field === first?.field && q.itemId === first.itemId) ||
      (q.itemId && !base.items.some((i) => i.id === q.itemId)),
  );
}

// The second extraction is advisory. Never replace a supplied fact, add a new
// row, or apply an assignment to a duplicate name or partially assigned item.
export function fillGaps(primary, second, missing, context) {
  if (primary.expenseType !== second.expenseType) return primary;
  const next = structuredClone(primary);
  const has = (field) => missing.some((q) => q.field === field);
  for (const [field, key] of [
    ["fare", "fareCents"],
    ["passengers", "passengers"],
    ["payer", "payers"],
    ["tax", "tax"],
  ]) {
    if (has(field) && next[key] == null && second[key] != null)
      next[key] = second[key];
  }
  const key = (i) => (i.target || i.name || "").trim().toLowerCase();
  for (const row of next.items) {
    const matches = (i) => key(row) && key(i) === key(row);
    const candidates = second.items.filter(matches);
    if (
      candidates.length !== 1 ||
      next.items.filter(matches).length !== 1 ||
      row.question
    )
      continue;
    const prior = context.items.find(
      (i) =>
        i.id === row.target ||
        i.name?.toLowerCase() === row.target?.toLowerCase(),
    );
    if (row.target && !prior) continue;
    const other = candidates[0];
    if (
      other.question ||
      (other.quantity != null &&
        other.quantity !== (row.quantity ?? prior?.quantity))
    )
      continue;
    if (
      has("price") &&
      row.priceCents == null &&
      (!prior || prior.priceMissing) &&
      other.priceCents != null
    ) {
      row.priceCents = other.priceCents;
      row.priceBasis = other.priceBasis;
    }
    if (
      has("assignment") &&
      !prior?.allocations.length &&
      row.servings === null &&
      other.servings?.length
    )
      row.servings = other.servings;
  }
  return validateVoiceProposal(next);
}
