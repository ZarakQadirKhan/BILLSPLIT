import test from "node:test";
import assert from "node:assert/strict";
import { newBill, calculate, validateBill } from "../shared/calculations.js";
import { scannedPart } from "../shared/receipt-groups.js";
import { draftSnapshot } from "../shared/bill-snapshot.js";
import {
  billMatches,
  friendLedger,
  spending,
  matchesQuery,
} from "../shared/insights.js";
import { offlineServer } from "./helpers/offline-server.js";
import { simplify } from "../server/group-settlements.js";

function combined() {
  const bill = newBill("alice");
  bill.tax.confirmed = true;
  const receipts = [
    scannedPart({ charges: { taxCents: 30, discountCents: 100 } }, 0),
    scannedPart({ charges: { serviceCents: 101 } }, 1),
  ];
  receipts.forEach((r) => {
    r.tax.confirmed = true;
    r.photo = "secret";
  });
  return {
    ...bill,
    receipts,
    title: "Dinner",
    participants: ["alice", "bob"],
    items: ["alice", "bob"].map((personId, receiptIndex) => ({
      receiptIndex,
      id: personId,
      name: "Pasta",
      quantity: 1,
      unitPriceCents: 1000,
      allocations: [{ personId, quantity: 1 }],
    })),
  };
}
test("separate receipt charges and tax checks survive offline snapshots and validation", () => {
  const b = combined();
  for (const bill of [draftSnapshot(b), validateBill(b)]) {
    assert.ok(!JSON.stringify(bill).includes("secret"));
    const r = calculate(bill);
    assert.equal(r.complete, true);
    assert.equal(r.total, 2031);
    assert.equal(r.shares.alice.total, 930);
    assert.equal(r.shares.bob.total, 1101);
  }
  b.receipts[1].tax.confirmed = false;
  assert.equal(calculate(b).complete, false);
  b.receipts[1].tax.confirmed = true;
  b.receipts[0].receiptTotalCents = 900;
  assert.equal(calculate(b).complete, false);
  b.items[0].receiptIndex = 10;
  assert.throws(() => validateBill(b), /receipt/);
});
test("spending counts only my share and search combines item, status and person", () => {
  const b = { ...combined(), status: "published", id: "d", date: "2026-12-24" };
  const debts = [
    {
      bill_id: "d",
      amount: 1101,
      creditor_id: "alice",
      debtor_id: "bob",
      paid_amount: 101,
      offset_amount: 1,
    },
  ];
  assert.equal(
    spending(
      [b, { ...b, directDebt: true }, { ...b, status: "draft" }],
      "bob",
      "2026-12",
    ).totals.Food,
    1101,
  );
  assert.ok(billMatches(b, "bob pasta unpaid", debts, (id) => ({ name: id })));
  assert.ok(matchesQuery("last Thursday", [], b.date, new Date(2026, 11, 25)));
  const l = friendLedger({ user: { id: "alice" }, debts, bills: [b] }, "bob");
  assert.equal(l.balance, 1000);
});
test("circular debts cancel", () =>
  assert.deepEqual(
    simplify(
      ["a", "b", "c"].map((from, i) => ({ from, to: "bca"[i], amount: 55 })),
    ),
    [],
  ));
test("group settlement protects approvals, staleness, privacy and retries", async (t) => {
  const app = await offlineServer();
  t.after(() => app.close());
  // Isolate manual proposal creation from automatic discovery.
  app.db.afterCommit = undefined;
  const members = ["alice", "bob", "cara"];
  for (const id of [...members, "dave"]) await app.user(id);
  for (const [i, id] of members.entries())
    await app.link(id, members[(i + 1) % 3]);
  await app.publish("alice", "bob", 1000);
  await app.publish("bob", "cara", 1000);
  const propose = async () => {
    const r = await app.call("/group-plans", "alice", { members });
    assert.equal(r.status, 200, JSON.stringify(r));
    return r.data;
  };
  const approve = (plan, id) =>
    app.call("/group-plans/" + plan.id, id, { action: "approve" });
  const stale = await propose();
  assert.equal(stale.before.length, 1);
  assert.equal((await approve(stale, "dave")).status, 404);
  await approve(stale, "alice");
  await app.publish("alice", "bob", 50);
  await app.publish("bob", "cara", 50);
  assert.equal((await approve(stale, "bob")).data.status, "expired");
  const plan = await propose();
  for (const id of members.slice(0, 2))
    assert.equal((await approve(plan, id)).data.status, "pending");
  assert.equal((await app.db.many("debts", {})).length, 4);
  for (let i = 0; i < 2; i++) {
    const r = await approve(plan, "cara");
    assert.equal(r.data.status, "applied", JSON.stringify(r));
  }
  const rows = await app.db.many("debts", { status: { $ne: "confirmed" } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, 1050);
  assert.equal(rows[0].debtor_id, "cara");
  assert.equal(rows[0].creditor_id, "alice");
  const state = await app.call("/state", "alice");
  assert.equal(state.data.groupPlans.length, 1);
  assert.equal(friendLedger(state.data, "bob").balance, 0);
});

test("combined receipts publish as one bill with correct line ownership and no photos", async (t) => {
  const app = await offlineServer();
  t.after(() => app.close());
  await app.user("alice");
  await app.user("bob");
  await app.link("alice", "bob");
  const saved = await app.call("/bills", "alice", { bill: combined() });
  assert.equal(saved.status, 201, JSON.stringify(saved));
  const sent = await app.call("/bills/" + saved.data.id + "/publish", "alice", {
    version: saved.data.version,
  });
  assert.equal(sent.status, 200, JSON.stringify(sent));
  const { data } = await app.call("/state", "bob");
  assert.equal(data.bills.length, 1);
  assert.equal(data.debts[0].amount, 1101);
  assert.equal(data.bills[0].receipts.length, 2);
  assert.equal(calculate(data.bills[0]).total, 2031);
  assert.ok(!JSON.stringify(data.bills).includes("secret"));
});
