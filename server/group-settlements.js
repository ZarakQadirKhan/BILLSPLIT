import { randomUUID } from "node:crypto";
import {
  payableAmount,
  confirmedAmount,
  pendingAmount,
  offsetAmount,
  assertDebtAmounts,
} from "../shared/payments.js";
import { lockLedgerUsers } from "./ledger-locks.js";
import { canonical } from "../shared/publication.js";

function check(ok, message, status = 409) {
  if (!ok) throw Object.assign(Error(message), { status });
}
const involved = (line, id) => line.from === id || line.to === id;
export function simplify(lines) {
  const balances = new Map();
  for (const { from, to, amount } of lines) {
    check(
      from !== to && Number.isSafeInteger(amount) && amount > 0,
      "Invalid balance.",
    );
    for (const [id, n] of [
      [from, -amount],
      [to, amount],
    ]) {
      const next = (balances.get(id) || 0) + n;
      check(Number.isSafeInteger(next), "Total exceeds supported range.");
      balances.set(id, next);
    }
  }
  const queue = (sign) =>
    [...balances]
      .filter(([, n]) => sign * n > 0)
      .map(([id, n]) => ({ id, left: Math.abs(n) }))
      .sort((a, b) => b.left - a.left || a.id.localeCompare(b.id));
  const creditors = queue(1),
    debtors = queue(-1),
    result = [];
  for (const d of debtors)
    while (d.left) {
      const c =
        creditors.find((c) => c.left === d.left) ||
        creditors.find((c) => c.left);
      const amount = Math.min(d.left, c.left);
      check(amount <= 10000000000, "Choose a smaller group.");
      result.push({ from: d.id, to: c.id, amount });
      d.left -= amount;
      c.left -= amount;
    }
  return result;
}
export async function snapshot(db, members) {
  const within = { $in: members };
  const profiles = await db.many("users", { id: within, claimed: true });
  const contacts = await db.many("contacts", {
    owner_id: within,
    person_id: within,
  });
  if (
    profiles.length !== members.length ||
    !members.every((a) =>
      members.every(
        (b) =>
          a === b ||
          contacts.some((c) => c.owner_id === a && c.person_id === b),
      ),
    )
  )
    return null;
  const pairs = { debtor_id: within, creditor_id: within };
  if (await db.one("repayments", { ...pairs, status: "pending" })) return null;
  const debts = await db.many("debts", pairs, { sort: { id: 1 } });
  const open = debts.filter((d) => d.status !== "confirmed");
  if (
    open.some(
      (d) => pendingAmount(d) || !["assigned", "accepted"].includes(d.status),
    )
  )
    return null;
  const ids = open.map((d) => d.bill_id);
  if (await db.one("bill_changes", { bill: { $in: ids }, status: "pending" }))
    return null;
  const bills = await db.many("bills", {
    id: { $in: ids },
    status: "published",
  });
  return open.map((d) => {
    assertDebtAmounts(d);
    const bill = bills.find((b) => b.id === d.bill_id);
    check(
      bill &&
        (d.currency ?? bill.currency ?? bill.data.currency ?? "PKR") === "PKR",
      "Check the original bills.",
    );
    return {
      debtId: d.id,
      billId: d.bill_id,
      version: bill.version,
      from: d.debtor_id,
      to: d.creditor_id,
      amount: payableAmount(d),
      updated: d.updated_at,
      status: d.status,
    };
  });
}
export const transferCount = lines =>
  new Set(lines.map(l => JSON.stringify([l.from, l.to]))).size;

export async function createPlan(db, event, clock, members, before, after, creator) {
  const at = clock();
  const plan = {
    id: randomUUID(), members, before, after, creator,
    automatic: creator === null, status: "pending", approved: [],
    at: at.toISOString(), expires: at.getTime() + 86400000,
  };
  await db.insert("group_plans", plan);
  for (const id of members) {
    if (id !== creator) await event(id, null, plan.automatic
      ? "Fewer payments possible! Review your suggested group settlement. No balances have changed."
      : "A group settlement is ready for your review in Payments. No balances have changed.",
      {group_plan_id: plan.id});
  }
  return plan;
}

const personal = (p, user) => ({
  id: p.id,
  members: p.members,
  creator: p.creator,
  automatic: !!p.automatic,
  expires: p.expires,
  originalTransfers: transferCount(p.before),
  replacementTransfers: p.after.length,
  status: p.status,
  approved: p.approved,
  at: p.at,
  before: p.before.filter((l) => involved(l, user)),
  after: p.after.filter((l) => involved(l, user)),
});
export async function settlementState(db, user, clock) {
  const plans = await db.many(
    "group_plans",
    { members: user, status: { $in: ["pending", "applied"] } },
    { sort: { at: -1 } },
  );
  const entries = plans
    .filter((p) => p.status === "applied" || p.expires > clock().getTime())
    .map((p) => personal(p, user));
  const offsets = await db.many("mutual_offsets", {
    $or: [{ user_a_id: user }, { user_b_id: user }],
  });
  return {
    groupPlans: entries,
    offsetEntries: [
      ...offsets.flatMap((o) =>
        [...o.a_to_b_allocations, ...o.b_to_a_allocations].map((a) => ({
          debtId: a.debtId,
          amount: a.amount,
          at: o.created_at,
        })),
      ),
      ...plans
        .filter((p) => p.status === "applied")
        .flatMap((p) =>
          p.before
            .filter((l) => involved(l, user))
            .map((l) => ({
              debtId: l.debtId,
              at: p.appliedAt,
              amount: l.amount,
              group: true,
            })),
        ),
    ],
  };
}
export function mountGroups(
  api,
  { db, limited, recordDebt, event, clock = () => new Date() },
) {
  api.post("/group-plans", limited, async (req, res) => {
    const user = req.user.id,
      { members } = req.body || {};
    check(
      Array.isArray(members) &&
        members.length >= 3 &&
        members.length <= 10 &&
        members.includes(user) &&
        members.every((id) => typeof id === "string" && id.length <= 100) &&
        new Set(members).size === members.length,
      "Choose 3–10 different group members including yourself.",
      400,
    );
    const result = await db.transaction(async () => {
      await lockLedgerUsers(db, members);
      const before = await snapshot(db, members);
      check(
        before && members.every((id) => before.some((l) => involved(l, id))),
        "Choose mutual friends with open balances. Resolve pending payments, transfers and disputes first.",
      );
      const after = simplify(before);
      check(
        after.length <
          transferCount(before),
        "This group would not save any transfers.",
      );
      check(
        !(await db.one("group_plans", {
          members: { $in: members },
          status: "pending",
          expires: { $gt: clock().getTime() },
        })),
        "A member already has a plan awaiting approval.",
      );
      const plan = await createPlan(db,event,clock,members,before,after,user);
      return personal(plan, user);
    });
    res.json(result);
  });
  api.post("/group-plans/:id", limited, async (req, res) => {
    const user = req.user.id,
      action = req.body?.action;
    check(
      ["approve", "decline"].includes(action),
      "Choose approve or decline.",
      400,
    );
    res.json(
      await db.transaction(async () => {
        const p = await db.one("group_plans", {
          id: req.params.id,
          members: user,
        });
        check(p, "Plan unavailable.", 404);
        if (
          p.status !== "pending" ||
          (action === "approve" && p.approved.includes(user))
        )
          return { status: p.status };
        const finish = async (status, fields = {}) => {
          await db.update(
            "group_plans",
            { id: p.id },
            { $set: { status, ...fields } },
          );
          for (const id of p.members)
            await event(
              id,
              null,
              "Group settlement " +
                status +
                ". See Payments for current balances.",
              {category:"settlements"},
            );
          return { status };
        };
        if (action === "decline") return finish("declined");
        await lockLedgerUsers(db, p.members);
        if (
          p.expires <= clock().getTime() ||
          canonical(await snapshot(db, p.members)) !== canonical(p.before)
        )
          return finish("expired");
        const approved = [...p.approved, user];
        if (approved.length < p.members.length) {
          await db.update("group_plans", { id: p.id }, { $set: { approved } });
          return { status: "pending" };
        }
        const appliedAt = clock().toISOString();
        for (const l of p.before) {
          const d = await db.one("debts", { id: l.debtId });
          const fields = {
            paid_amount: confirmedAmount(d) + l.amount,
            offset_amount: offsetAmount(d) + l.amount,
            status: "confirmed",
            updated_at: appliedAt,
            last_offset_at: appliedAt,
            group_plan_id: p.id,
            group_offset_amount: l.amount,
          };
          assertDebtAmounts({ ...d, ...fields });
          await db.update("debts", { id: d.id }, { $set: fields });
        }
        await db.updateMany(
          "email_outbox",
          {
            kind: "owed",
            debt_id: { $in: p.before.map((l) => l.debtId) },
            status: { $in: ["pending", "failed"] },
          },
          {
            $set: {
              status: "canceled",
              delete_after: new Date(clock().getTime() + 86400000),
            },
          },
        );
        const after = [];
        for (const [i, l] of p.after.entries()) {
          const row = await recordDebt(l.to, {
            direction: "they_owe",
            personId: l.from,
            amountCents: l.amount,
            note: "Group settlement",
            requestId: p.id + "-" + i,
          });
          await db.update(
            "bills",
            { id: row.id },
            { $set: { group_plan_id: p.id } },
          );
          after.push({ ...l, billId: row.id });
        }
        return finish("applied", { approved, appliedAt, after });
      }),
    );
  });
}
