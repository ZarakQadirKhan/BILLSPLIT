import { money } from "../shared/calculations.js";
import { isGuestId } from "../shared/guests.js";
import { pendingAmount } from "../shared/payments.js";
import { hash } from "./whatsapp/meta.js";

const DAY = 86400000;
export function reviewWindow(start) {
  return {
    auto_confirm_at: new Date(start + 7 * DAY).toISOString(),
    review_next: new Date(start + 3 * DAY).toISOString(),
  };
}

// Scheduler and relay polls may overlap. Re-read the claim in a transaction
// before advancing it, with alerts and the next checkpoint committed together.
export function paymentReview(db, event, confirm, clock) {
  async function advance(id) {
    return db.transaction(async () => {
      const at = clock(),
        ms = at.getTime(),
        iso = at.toISOString();
      const p = await db.one("repayments", { id, status: "pending" });
      if (!p || p.manual_review || p.review_next > iso) return "unchanged";
      const hold = async () => {
        await db.update(
          "repayments",
          { id },
          {
            $set: { manual_review: true },
            $unset: { review_next: "", auto_confirm_at: "" },
          },
        );
        return "held";
      };
      if (
        !p.allocations?.length ||
        isGuestId(p.creditor_id) ||
        isGuestId(p.debtor_id)
      )
        return hold();
      const debts = await db.many("debts", {
        id: { $in: p.allocations.map((a) => a.debtId) },
      });
      if (
        debts.length !== p.allocations.length ||
        p.allocations.reduce((sum, a) => sum + a.amount, 0) !== p.amount ||
        debts.some((d) => {
          const a = p.allocations.find((x) => x.debtId === d.id);
          return (
            d.status !== "marked_paid" ||
            d.last_rejected_at ||
            d.debtor_id !== p.debtor_id ||
            d.creditor_id !== p.creditor_id ||
            d.bill_id !== a.billId ||
            pendingAmount(d) < a.amount ||
            !Number.isSafeInteger(a.amount) ||
            a.amount <= 0
          );
        })
      )
        return hold();
      const billId = p.allocations[0].billId;
      const payer = await db.one("users", { id: p.debtor_id, claimed: true });
      const recipient = await db.one("users", {
        id: p.creditor_id,
        claimed: true,
      });
      if (!payer || !recipient) return hold();
      const subject =
        payer.name + " reported paying you " + money(p.amount) + ". ";
      if (!p.auto_confirm_at) {
        await db.update("repayments", { id }, { $set: reviewWindow(ms) });
        await event(
          p.creditor_id,
          billId,
          subject +
            "Review in Payments. Automatic confirmation starts in seven days.",
        );
        return "enrolled";
      }
      const due = Date.parse(p.auto_confirm_at);
      if (!Number.isFinite(due)) return hold();
      if (p.final_warning_at) {
        if (ms < due || ms < Date.parse(p.final_warning_at) + DAY)
          return "unchanged";
        await confirm(recipient, id);
        return "confirmed";
      }
      if (ms >= due - DAY) {
        const deadline = new Date(Math.max(due, ms + DAY));
        await db.update(
          "repayments",
          { id },
          {
            $set: {
              final_warning_at: iso,
              auto_confirm_at: deadline.toISOString(),
              review_next: deadline.toISOString(),
            },
          },
        );
        await event(
          p.creditor_id,
          billId,
          subject +
            "Final warning. Automatic confirmation in 24 hours. Choose Not received in Payments if it did not arrive.",
        );
        const link = await db.one("wa_links", {
          userId: p.creditor_id,
          remindersAllowed: true,
        });
        if (link?.binding)
          await db.insert("reminder_jobs", {
            id: hash("payment-review:" + id),
            kind: "payment-review",
            payment: id,
            user: p.creditor_id,
            actor: "system",
            binding: link.binding,
            status: "queued",
            createdAt: at,
            expiresAt: deadline,
          });
        return "warned";
      }
      await db.update(
        "repayments",
        { id },
        {
          $set: {
            review_next: new Date(due - DAY).toISOString(),
            review_reminder_at: iso,
          },
        },
      );
      await event(
        p.creditor_id,
        billId,
        subject +
          "Check your account and confirm or reject it in Payments before automatic confirmation.",
      );
      return "reminded";
    });
  }
  return async function run(limit = 100) {
    const now = clock().toISOString();
    const rows = await db.many(
      "repayments",
      {
        status: "pending",
        manual_review: { $ne: true },
        $or: [
          { review_next: { $lte: now } },
          { review_next: { $exists: false } },
        ],
      },
      { sort: { review_next: 1, id: 1 }, projection: { id: 1 }, limit },
    );
    const counts = { failed: 0 };
    for (const row of rows) {
      try {
        const result = await advance(row.id);
        counts[result] = (counts[result] || 0) + 1;
      } catch (e) {
        counts.failed++;
        console.error("Payment review failed", e.code || e.name);
      }
    }
    return counts;
  };
}
