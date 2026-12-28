import {isGuestId} from "../shared/guests.js";
// All balance-changing paths acquire these locks inside their Mongo transaction.
// Updating existing user rows also prevents snapshot write-skew when a concurrent
// publication/report inserts a NEW debt/claim that an earlier snapshot cannot see.
export async function lockLedgerUsers(db, ids) {
  const members = [...new Set(ids)].sort();
  db.noteLedgerUsers?.(members);
  for (const id of members) {
    const result = await db.update(isGuestId(id)?'guests':'users', { id }, { $inc: { ledger_revision: 1 } });
    if (result.matchedCount !== 1) throw Object.assign(Error('A profile changed. Refresh and try again.'), { status: 409 });
  }
}
