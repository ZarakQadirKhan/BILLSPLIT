import { randomUUID, createHash } from "node:crypto";
import { billAudience, money } from "../shared/calculations.js";
import { canonical } from "../shared/publication.js";
import {
  confirmedAmount,
  pendingAmount,
  offsetAmount,
  payableAmount,
  paymentStatus,
} from "../shared/payments.js";
import { isGuestId } from "../shared/guests.js";
import { offsetAllocations } from "../shared/offsets.js";
import { lockLedgerUsers } from "./ledger-locks.js";

const digest = (value) =>
  createHash("sha256").update(canonical(value)).digest("hex");
const requireThat = (
  ok,
  message = "This bill changed. Refresh and review again.",
  status = 409,
) => {
  if (!ok) throw Object.assign(Error(message), { status });
};
const key = (a, b) => JSON.stringify([a, b]);
const unique = (ids) => [...new Set(ids)];
const pair = (d) => key(d.debtor_id, d.creditor_id);
const amounts = (debts) => new Map(debts.map((d) => [pair(d), d.amount]));
const snapshot = (debts) =>
  digest(
    debts
      .map((d) => [
        d.id,
        d.amount,
        confirmedAmount(d),
        pendingAmount(d),
        d.updated_at ?? null,
      ])
      .sort(),
  );
const now = () => new Date().toISOString();

export async function changeState(db, user, rows, contacts) {
  const changes = await db.many(
    "bill_changes",
    {
      $or: [
        { bill: { $in: rows.map((r) => r.id) } },
        { parties: user, status: "pending" },
      ],
    },
    {
      sort: { at: 1 },
      projection: {
        before: 0,
        updated: 0,
        lines: 0,
        fingerprint: 0,
        signature: 0,
      },
    },
  );
  const inbox = changes.filter(
    (c) => c.status === "pending" && c.parties.includes(user),
  );
  const profiles = !inbox.length ? [] : await db.many(
    "users",
    { id: { $in: unique(inbox.flatMap((c) => c.parties)) } },
    { projection: { _id: 0, id: 1, name: 1, username: 1 } },
  );
  return {
    friendIds: contacts.map((c) => c.person_id),
    transferPeople: profiles,
    changes: changes
      .filter((c) => c.status === "approved" || c.parties.includes(user))
      .map(
        ({ fingerprint, signature, before, updated, lines, ...publicData }) =>
          publicData,
      ),
  };
}

export function mountChanges(
  api,
  { db, validatePublication, knownBillPeople, event, offsets },
) {
  api.post("/bills/:id/change", async (req, res) => {
    const actor = req.user.id,
      body = req.body,
      { action, requestId } = body;
    requireThat(
      typeof requestId === "string" && /^[\w:-]{8,100}$/.test(requestId),
      "Invalid request.",
      400,
    );
    const response = await db.transaction(async () => {
      const row = await db.one("bills", { id: req.params.id });
      requireThat(row, "Bill unavailable.", 404);
      const deciding = ["accept", "decline"].includes(action);
      const id = deciding ? requestId : actor + ":" + requestId;
      const existing = await db.one("bill_changes", { id });
      const signature = digest(body);
      if (!deciding && existing) {
        requireThat(
          existing.actor === actor &&
            existing.bill === row.id &&
            signature === existing.signature,
        );
        return { status: existing.status };
      }
      if (deciding) {
        requireThat(
          existing?.bill === row.id &&
            existing.action === "transfer" &&
            [existing.to, existing.creditor].includes(actor),
          "Only the new payer and recipient can respond.",
          403,
        );
        if (
          existing.status !== "pending" ||
          existing.approvals.some((a) => a.user === actor)
        )
          return { status: existing.status };
      } else if (action !== "transfer")
        requireThat(
          row.creator_id === actor,
          "Only the creator can change this bill.",
          403,
        );
      requireThat(row.status === "published");
      requireThat(!row.group_plan_id,"Approved group settlements cannot be edited.");
      const debts = await db.many("debts", { bill_id: row.id });
      const fingerprint = snapshot(debts);
      const previous = await db.many(
        "bill_changes",
        { bill: row.id, action: "transfer", status: "approved" },
        { sort: { version: 1 } },
      );
      const next = amounts(debts),
        issues = [];
      let data = row.data,
        people = row.participants,
        change = existing;
      async function notify(c, message) {
        for (const user of unique(c.parties).filter((u) => !isGuestId(u)))
          await event(user, c.bill, message);
      }
      if (deciding) {
        const stale =
          existing.version !== row.version ||
          existing.fingerprint !== fingerprint;
        const approvals = [
          ...existing.approvals,
          { user: actor, action, at: now() },
        ];
        const status = stale
          ? "expired"
          : action === "decline"
            ? "declined"
            : approvals.length === 2
              ? "approved"
              : "pending";
        change = { ...existing, approvals, status };
        await db.update(
          "bill_changes",
          { id },
          { $set: { approvals, status } },
        );
        await notify(
          change,
          row.data.title +
            " · Transfer " +
            money(change.amount) +
            " · " +
            (status === "pending" ? "One approval received" : status),
        );
        if (status !== "approved") return { status };
        const { from, to, creditor, amount } = change;
        const source = debts.find((d) => pair(d) === key(from, creditor));
        requireThat(source && amount <= payableAmount(source));
        next.set(pair(source), source.amount - amount);
        next.set(
          key(to, creditor),
          (next.get(key(to, creditor)) || 0) + amount,
        );
        people = unique([...people, to]);
      } else {
        requireThat(body.version === row.version);
        const base = {
          id,
          actor,
          signature,
          action,
          at: now(),
          version: row.version,
          bill: row.id,
          title: data.title,
          fingerprint,
        };
        if (action === "transfer") {
          const { amount, to } = body;
          const debt = debts.find(
            (d) => d.id === body.debtId && d.debtor_id === actor,
          );
          requireThat(debt, "Choose your own repayment.", 403);
          const creditor = debt.creditor_id;
          requireThat(
            typeof to === "string" &&
              to !== actor &&
              to !== creditor &&
              !isGuestId(creditor) &&
              (await db.one("contacts", { owner_id: actor, person_id: to })) &&
              (await db.one("users", { id: to }))?.claimed &&
              (await db.one("users", { id: creditor }))?.claimed,
            "Choose a registered friend and a registered recipient.",
            403,
          );
          requireThat(
            Number.isSafeInteger(amount) &&
              amount > 0 &&
              amount <= payableAmount(debt) &&
              body.available === payableAmount(debt),
          );
          const target = debts.find((d) => pair(d) === key(to, creditor));
          if (body.target != null)
            requireThat(body.target === (target ? payableAmount(target) : 0));
          await lockLedgerUsers(db, [actor, to, creditor]);
          requireThat(
            !(await db.one("bill_changes", {
              bill: row.id,
              from: actor,
              creditor,
              status: "pending",
              version: row.version,
              fingerprint,
            })),
            "There is already a request for this repayment.",
          );
          await db.updateMany(
            "bill_changes",
            {
              bill: row.id,
              status: "pending",
              fingerprint: { $ne: fingerprint },
            },
            { $set: { status: "expired" } },
          );
          change = {
            ...base,
            status: "pending",
            parties: [actor, to, creditor],
            from: actor,
            to,
            creditor,
            amount,
            available: payableAmount(debt),
            target: target ? payableAmount(target) : 0,
            approvals: [],
          };
          await db.insert("bill_changes", change);
          await notify(
            change,
            data.title +
              " · Review a " +
              money(amount) +
              " transfer in Your bills.",
          );
          return { status: "pending" };
        }
        requireThat(
          ["edit", "cancel"].includes(action),
          "Unknown change.",
          400,
        );
        next.clear();
        if (action === "edit") {
          const input = body.bill;
          requireThat(
            (input?.kind ?? "food") === (data.kind ?? "food") &&
              (input.outingId ?? null) === (data.outingId ?? null) &&
              typeof input.note === "string" &&
              input.note.length <= 500,
            "Check the bill and note.",
            400,
          );
          const { bill, result } = await validatePublication(
            { ...row, data: input },
            actor,
          );
          data = { ...bill, note: input.note.trim() };
          people = billAudience(data);
          const allowed = await knownBillPeople(actor);
          requireThat(
            people.every((p) => row.participants.includes(p) || allowed.has(p)),
            "Choose existing participants or friends.",
            403,
          );
          for (const t of result.transfers)
            next.set(key(t.debtorId, t.creditorId), t.amount);
          for (const t of previous) {
            const a = key(t.from, t.creditor),
              b = key(t.to, t.creditor);
            next.set(a, (next.get(a) || 0) - t.amount);
            next.set(b, (next.get(b) || 0) + t.amount);
            people = unique([...people, ...t.parties]);
          }
        } else
          for (const t of previous)
            issues.push(
              "Resolve approved transfer " + money(t.amount) + " first.",
            );
        change = {
          ...base,
          parties: unique([...row.participants, ...people, actor]),
          status: "approved",
          before: row.data,
        };
      }
      // Include only this bill's portion of each record, even for combined payments.
      const lines = [];
      const activity = new Map();
      function describe(record, allocations, label) {
        for (const a of allocations.filter((a) => a.billId === row.id)) {
          const list = activity.get(a.debtId) || [];
          list.push({ label, amount: a.amount, at: record.created_at });
          activity.set(a.debtId, list);
        }
      }
      if (
        !deciding &&
        debts.some((d) => confirmedAmount(d) || pendingAmount(d))
      ) {
        for (const payment of await db.many(
          "repayments",
          {
            "allocations.billId": row.id,
            status: { $in: ["confirmed", "pending"] },
          },
          { sort: { created_at: 1, id: 1 } },
        ))
          describe(
            payment,
            payment.allocations,
            payment.status === "pending" ? "Awaiting confirmation" : "Payment",
          );
        for (const offset of await db.many(
          "mutual_offsets",
          {
            $or: [
              { "a_to_b_allocations.billId": row.id },
              { "b_to_a_allocations.billId": row.id },
            ],
          },
          { sort: { created_at: 1, id: 1 } },
        ))
          describe(offset, offsetAllocations(offset), "Smart Offset");
      }
      for (const k of unique([...next.keys(), ...debts.map(pair)])) {
        const [from, to] = JSON.parse(k),
          d = debts.find((x) => pair(x) === k);
        const amount = next.get(k) || 0,
          paid = d ? confirmedAmount(d) : 0,
          pending = d ? pendingAmount(d) : 0,
          offset = d ? offsetAmount(d) : 0;
        const after = amount - paid - pending;
        const line = {
          from,
          to,
          amount,
          paid,
          pending,
          offset,
          records: activity.get(d?.id) || [],
          old: d ? payableAmount(d) : 0,
          after,
        };
        if (amount < 0)
          line.issue =
            "Resolve the approved transfer before reducing this share.";
        else if (after < 0)
          line.issue = offset
            ? "Resolve the linked Smart Offset first."
            : pending
              ? "Resolve the pending payment first."
              : "Overpayment of " + money(-after) + " must be resolved first.";
        if (
          !deciding &&
          after > line.old &&
          (await db.one("debts", {
            debtor_id: to,
            creditor_id: from,
            bill_id: { $ne: row.id },
            status: { $in: ["accepted", "assigned"] },
          }))
        )
          line.issue =
            "This would offset another bill. Resolve the reverse balance first.";
        if (line.issue) issues.push(line.issue);
        lines.push(line);
      }
      if (!deciding) {
        const review = digest({
          id: row.id,
          version: row.version,
          data,
          action,
          lines,
          fingerprint,
        });
        if (!body.review)
          return {
            review,
            lines,
            issues,
            transfers: previous.map((t) => ({
              from: t.from,
              to: t.to,
              amount: t.amount,
            })),
          };
        requireThat(body.review === review && !issues.length);
        await db.insert("bill_changes", { ...change, lines, updated: data });
        await notify(
          change,
          data.title +
            (action === "cancel"
              ? " was cancelled."
              : " was edited. Review your updated balance."),
        );
      } else await db.update("bill_changes", { id }, { $set: { lines } });
      await lockLedgerUsers(db, unique([...row.participants, ...people]));
      requireThat(
        (
          await db.update(
            "bills",
            { id: row.id, version: row.version },
            {
              $set: {
                data,
                participants: people,
                status: action === "cancel" ? "cancelled" : "published",
              },
              $inc: { version: 1 },
            },
          )
        ).matchedCount,
      );
      await db.updateMany(
        "bill_changes",
        { bill: row.id, status: "pending" },
        { $set: { status: "expired" } },
      );
      for (const { from, to, amount, paid, pending } of lines) {
        const d = debts.find((x) => pair(x) === key(from, to));
        if ((d?.amount || 0) === amount) continue;
        if (d) {
          await db.updateMany(
            "email_outbox",
            {
              debt_id: d.id,
              kind: "owed",
              status: { $in: ["pending", "failed"] },
            },
            { $set: { status: "canceled" }, $unset: { text: "" } },
          );
          if (!amount) await db.remove("debts", { id: d.id });
          else
            await db.update(
              "debts",
              { id: d.id },
              {
                $set: {
                  amount,
                  paid_amount: paid,
                  pending_amount: pending,
                  status: paymentStatus(amount, paid, pending),
                  revision: row.version + 1,
                  updated_at: now(),
                },
              },
            );
        } else
          await db.insert("debts", {
            id: randomUUID(),
            bill_id: row.id,
            debtor_id: from,
            creditor_id: to,
            ...(isGuestId(from) ? { guest_owner_id: actor } : {}),
            amount,
            status: "assigned",
            assigned_at: now(),
            updated_at: now(),
            reference: "",
            note: "",
          });
      }
      if (deciding)
        await offsets.apply(change.to, change.creditor, "bill_published");
      return { status: action === "cancel" ? "cancelled" : "approved" };
    });
    res.json(response);
  });
}
