import test from "node:test";
import assert from "node:assert/strict";
import { offlineServer } from "./helpers/offline-server.js";
import { hash } from "../server/whatsapp/meta.js";
import { payableAmount } from "../shared/payments.js";

const DAY = 86400000;
async function setup(t) {
  let now = Date.UTC(2026, 0, 1);
  const start = now,
    key = "b".repeat(64),
    phone = "15550000123";
  const app = await offlineServer({
    clock: () => new Date(now),
    cronSecret: "test-scheduler",
    whatsapp: { config: { transport: "openclaw", key, recipients: [phone] } },
  });
  t.after(() => app.close());
  const { db, call } = app;
  await app.user("alice", { linked: false });
  await app.user("bob");
  await app.link("alice", "bob");
  await db.insert("wa_links", {
    id: hash(phone),
    userId: "alice",
    binding: "test-binding",
    last4: "0123",
    remindersAllowed: true,
  });
  async function debt(amount) {
    const b = await app.publish("alice", "bob", amount);
    return (await db.one("debts", { bill_id: b.id })).id;
  }
  const cron = (token = "test-scheduler") =>
    call("/cron/payment-reviews", token);
  const relay = (path, body = {}) =>
    call("/whatsapp/relay/reminders/" + path, key, body);
  const report = async (debtIds, amountCents, requestId = "first-report") => {
    const r = await call("/repayments", "bob", {
      debtIds,
      amountCents,
      requestId,
    });
    assert.equal(r.status, 201, JSON.stringify(r));
    return r.data;
  };
  const decide = (p, action, user = "alice") =>
    call("/repayments/" + encodeURIComponent(p.id) + "/action", user, {
      action,
      note: "No transfer received",
    });
  return {
    ...app,
    cron,
    relay,
    report,
    decide,
    debt,
    phone,
    read: (id) => db.one("debts", { id }),
    at: (day, ms = 0) => {
      now = start + day * DAY + ms;
    },
  };
}
test("clock, one-shot warning, partial multi-bill confirmation and creditor-only reversal", async (t) => {
  const { db, cron, relay, report, decide, debt, phone, read, at } =
    await setup(t);
  const a = await debt(2000),
    b = await debt(3000);
  const p = await report([a, b], 2500);
  assert.equal(
    Date.parse(p.auto_confirm_at) - Date.parse(p.created_at),
    7 * DAY,
  );
  assert.equal((await cron("bob")).status, 401);
  at(3, -1);
  assert.deepEqual((await cron()).data, { failed: 0 });
  at(3);
  assert.equal((await cron()).data.reminded, 1);
  assert.equal((await cron()).data.reminded, undefined);
  at(6);
  const job = (await relay("next")).data.job;
  assert.ok(job);
  const sent = (await relay("take", { id: job })).data;
  assert.equal(sent.to, "+" + phone);
  assert.match(sent.text, /Bob reported paying you/);
  assert.deepEqual((await relay("take", { id: job })).data, { done: true });
  at(7, -1);
  await cron();
  assert.equal((await read(a)).paid_amount, 0);
  at(7);
  const runs = await Promise.all([cron(), cron()]);
  assert.equal(
    runs.reduce((n, r) => n + (r.data.confirmed || 0), 0),
    1,
  );
  assert.equal((await read(a)).paid_amount, 2000);
  assert.equal((await read(b)).paid_amount, 500);
  assert.equal(payableAmount(await read(b)), 2500);
  assert.equal(
    (await db.one("repayments", { id: p.id })).review_mode,
    "automatic",
  );
  assert.equal((await decide(p, "reopen", "bob")).status, 403);
  assert.equal((await decide(p, "reopen")).status, 200);
  assert.equal((await decide(p, "reopen")).status, 409);
  assert.equal(payableAmount(await read(a)), 2000);
  assert.equal(payableAmount(await read(b)), 3000);
  assert.equal((await report([a], 2000, "new-report")).manual_review, true);
  at(30);
  await cron();
  assert.equal((await read(a)).pending_amount, 2000);
});
test("missed warning extends review, opt-out and rejection prevent relay delivery, manual decisions win", async (t) => {
  const { db, cron, relay, report, decide, debt, read, at } = await setup(t);
  const a = await debt(1200),
    p = await report([a], 1000);
  at(9);
  assert.equal((await cron()).data.warned, 1);
  const { job } = (await relay("next")).data;
  await db.update(
    "wa_links",
    { userId: "alice" },
    { $set: { remindersAllowed: false } },
  );
  assert.deepEqual((await relay("take", { id: job })).data, { done: true });
  at(10, -1);
  await cron();
  assert.equal((await read(a)).pending_amount, 1000);
  assert.equal((await decide(p, "reject")).status, 200);
  at(15);
  await cron();
  assert.equal(payableAmount(await read(a)), 1200);
  const b = await debt(2500),
    m = await report([b], 1500, "manual-payment");
  assert.equal((await decide(m, "confirm")).status, 200);
  assert.equal((await decide(m, "reopen")).status, 409);
  at(30);
  await cron();
  assert.equal((await read(b)).paid_amount, 1500);
});
test("older pending reports have a full review period and Smart Offset runs after timeout", async (t) => {
  const { db, cron, report, debt, read, at, publish } = await setup(t);
  const a = await debt(4000),
    p = await report([a], 1500);
  await db.update(
    "repayments",
    { id: p.id },
    { $unset: { auto_confirm_at: "", review_next: "" } },
  );
  await publish("bob", "alice", 1000);
  at(50);
  assert.equal((await cron()).data.enrolled, 1);
  at(56);
  await cron();
  assert.equal((await read(a)).paid_amount, 0);
  at(57);
  assert.equal((await cron()).data.confirmed, 1);
  assert.equal((await read(a)).offset_amount, 1000);
  assert.equal(payableAmount(await read(a)), 1500);
});
test("disputed shares stay manual and a rejection cancels a waiting WhatsApp warning", async (t) => {
  const { call, cron, relay, report, debt, decide, read, at } = await setup(t);
  const a = await debt(5000),
    b = await debt(2200);
  assert.equal(
    (
      await call("/debts/" + a + "/action", "bob", {
        action: "dispute",
        note: "Incorrect share",
      })
    ).status,
    200,
  );
  const manual = await report([a], 500, "disputed-report");
  assert.equal(manual.manual_review, true);
  const payment = await report([b], 2200);
  at(6);
  const job = (await relay("next")).data.job;
  assert.ok(job);
  assert.equal((await decide(payment, "reject")).status, 200);
  assert.deepEqual((await relay("take", { id: job })).data, { done: true });
  at(20);
  await cron();
  assert.equal((await read(a)).pending_amount, 500);
  assert.equal(payableAmount(await read(b)), 2200);
});

test("only the payer can undo once across bills, before review or expiry", async t=>{
  const {debt,report,decide,read,at}=await setup(t);
  const a=await debt(2000),b=await debt(3000);
  const p=await report([a,b],2500);
  assert.equal((await decide(p,'undo')).status,403);
  assert.equal((await decide(p,'undo','bob')).status,200);
  assert.equal((await decide(p,'undo','bob')).status,200);
  assert.equal((await report([a,b],2500)).status,'withdrawn');
  assert.equal(payableAmount(await read(a)),2000);
  assert.equal(payableAmount(await read(b)),3000);
  assert.equal((await decide(p,'confirm')).status,409);
  const q=await report([a],2000,'second-report');
  assert.equal((await decide(q,'confirm')).status,200);
  assert.equal((await decide(q,'undo','bob')).status,409);
  const r=await report([b],1000,'third-report');
  at(0,31000);
  assert.equal((await decide(r,'undo','bob')).status,409);
  assert.equal(payableAmount(await read(b)),2000);
});
