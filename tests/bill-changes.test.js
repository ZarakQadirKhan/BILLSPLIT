import test from "node:test";
import assert from "node:assert/strict";
import { offlineServer } from "./helpers/offline-server.js";
import { payableAmount } from "../shared/payments.js";
const uid = () => crypto.randomUUID();
async function setup(t) {
  const app = await offlineServer();
  t.after(() => app.close());
  for (const u of ["alice", "bob", "sara", "other"]) await app.user(u);
  await app.link("alice", "bob");
  await app.link("bob", "sara");
  const bill = await app.publish("alice", "bob", 240000);
  const debts = () => app.db.many("debts", { bill_id: bill.id });
  const [d] = await debts();
  const call = (user, body) =>
    app.call("/bills/" + bill.id + "/change", user, body);
  const transfer = {
    action: "transfer",
    to: "sara",
    version: bill.version,
    requestId: uid(),
    debtId: d.id,
    amount: 100000,
    available: 240000,
  };
  const edit = {
    action: "edit",
    version: bill.version,
    requestId: uid(),
    bill: {
      ...bill,
      note: "Updated",
      items: [{ ...bill.items[0], unitPriceCents: 180000 }],
    },
  };
  const cancel = { action: "cancel", version: bill.version, requestId: uid() };
  const pay = (amountCents) =>
    app.call("/repayments/received", "alice", {
      debtIds: [d.id],
      amountCents,
      requestId: uid(),
    });
  const decide = (u, action = "accept") =>
    call(u, { action, requestId: "bob:" + transfer.requestId });
  return { app, debts, call, transfer, edit, cancel, pay, decide, bill };
}
for (const first of ["alice", "sara"])
  test("Transfer approved first by " + first, async (t) => {
    const { call, transfer, debts, decide, app, cancel, edit, bill } =
      await setup(t);
    assert.equal((await call("other", transfer)).status, 403);
    assert.equal((await call("bob", { ...transfer, to: "other" })).status, 403);
    for (let i = 0; i < 2; i++)
      assert.equal((await call("bob", transfer)).data.status, "pending");
    assert.equal((await decide("other")).status, 403);
    assert.equal((await decide(first)).data.status, "pending");
    assert.equal((await decide(first)).data.status, "pending");
    assert.equal((await debts())[0].amount, 240000);
    const second = first === "alice" ? "sara" : "alice";
    for (let i = 0; i < 2; i++)
      assert.equal((await decide(second)).data.status, "approved");
    for (const user of ["alice", "bob", "sara"]) {
      const state = (await app.call("/state", user)).data;
      assert.deepEqual(state.debts.map(payableAmount).sort(), [100000, 140000]);
      assert.equal(state.changes[0].approvals.length, 2);
    }
    const version = bill.version + 1;
    assert.ok((await call("alice", { ...cancel, version })).data.issues.length);
    assert.deepEqual(
      (await call("alice", { ...edit, version })).data.lines
        .map((l) => l.after)
        .sort(),
      [100000, 80000],
    );
  });
test("Reject stale and declined transfers, preserve payments on corrections", async (t) => {
  const { call, transfer, decide, debts, pay, edit, cancel } = await setup(t);
  await call("bob", transfer);
  assert.equal((await decide("sara", "decline")).data.status, "declined");
  transfer.requestId = uid();
  await call("bob", transfer);
  await decide("alice");
  assert.equal((await pay(100000)).status, 201);
  assert.equal((await decide("sara")).data.status, "expired");
  assert.equal((await call("bob", edit)).status, 403);
  assert.ok((await call("alice", cancel)).data.issues.length);
  const preview = await call("alice", edit);
  assert.equal(preview.data.lines[0].after, 80000);
  const save = { ...edit, review: preview.data.review };
  assert.equal((await call("alice", save)).status, 200);
  assert.equal((await call("alice", save)).status, 200);
  assert.equal(payableAmount((await debts())[0]), 80000);
});
test("Stale review and overpayment", async (t) => {
  const { call, edit, pay } = await setup(t);
  const { review } = (await call("alice", edit)).data;
  await pay(200000);
  assert.equal((await call("alice", { ...edit, review })).status, 409);
  assert.match((await call("alice", edit)).data.issues[0], /200.00/);
});
test("Cancel with history and reject cross-bill offset reversal", async (t) => {
  const { app, call, cancel, debts } = await setup(t);
  assert.equal((await call("bob", cancel)).status, 403);
  const { review } = (await call("alice", cancel)).data;
  assert.equal(
    (await call("alice", { ...cancel, review })).data.status,
    "cancelled",
  );
  assert.equal((await debts()).length, 0);
  assert.equal(
    (await app.call("/state", "bob")).data.bills[0].status,
    "cancelled",
  );
  const b = await app.publish("alice", "bob", 80000);
  await app.publish("bob", "alice", 30000);
  assert.match(
    (
      await app.call("/bills/" + b.id + "/change", "alice", {
        ...cancel,
        version: b.version,
        requestId: uid(),
      })
    ).data.issues[0],
    /Offset/,
  );
});
test("Pending amounts stay on the original debt and only the free balance transfers", async (t) => {
  const { app, transfer, call, decide, debts } = await setup(t);
  const report = await app.call("/repayments", "bob", {
    debtIds: [transfer.debtId],
    requestId: uid(),
    amountCents: 40000,
  });
  assert.equal(report.status, 201);
  assert.equal(
    (await call("bob", { ...transfer, available: 200000, amount: 200001 }))
      .status,
    409,
  );
  assert.equal(
    (await call("bob", { ...transfer, available: 200000, amount: 200000 }))
      .status,
    200,
  );
  await decide("alice");
  await decide("sara");
  const old = (await debts()).find((d) => d.debtor_id === "bob");
  assert.equal(old.pending_amount, 40000);
  assert.equal(payableAmount(old), 0);
  assert.equal(
    (
      await app.call("/repayments/" + report.data.id + "/action", "alice", {
        action: "confirm",
      })
    ).status,
    200,
  );
  const current = (await debts()).find((d) => d.debtor_id === "sara");
  assert.equal(
    (
      await app.call("/repayments", "sara", {
        debtIds: [current.id],
        amountCents: 200000,
        requestId: uid(),
      })
    ).status,
    201,
  );
});
test("Creator corrections expire outstanding requests and stale payment forms", async (t) => {
  const { app, transfer, call, decide, edit, debts } = await setup(t);
  await call("bob", transfer);
  await decide("alice");
  const { review } = (await call("alice", edit)).data;
  assert.equal((await call("alice", { ...edit, review })).status, 200);
  assert.equal((await decide("sara")).data.status, "expired");
  assert.equal(
    (
      await app.call("/repayments", "bob", {
        debtIds: [transfer.debtId],
        revisions: { [transfer.debtId]: 0 },
        amountCents: 50000,
        requestId: uid(),
      })
    ).status,
    409,
  );
  assert.equal(payableAmount((await debts())[0]), 180000);
});
test("Full transfer offsets only after final approval and concurrent retries post once", async (t) => {
  const { app, transfer, call, decide, debts } = await setup(t);
  await app.link("alice", "sara");
  await app.publish("sara", "alice", 30000);
  await call("bob", { ...transfer, amount: 240000 });
  await decide("sara");
  assert.equal((await app.db.many("mutual_offsets")).length, 0);
  await Promise.all([decide("alice"), decide("alice")]);
  const rows = await debts();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].debtor_id, "sara");
  assert.equal(payableAmount(rows[0]), 210000);
  assert.equal((await app.db.many("mutual_offsets")).length, 1);
});
