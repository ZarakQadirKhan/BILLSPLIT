import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { proposal, row } from "./helpers/voice.js";
import { offlineServer } from "./helpers/offline-server.js";
import { completionQuestions, shortAnswer } from "../shared/bill-completion.js";
import { applyPatch, billReview } from "../server/assistant-drafts.js";
import { createVoiceProcessor } from "../server/voice-bill.js";
import { encodeVoiceWav } from "../src/voice-recording.js";
import { draftSnapshot } from "../shared/bill-snapshot.js";
import { fillGaps } from "../server/voice-completion.js";

const people = ["Alice", "Emaan", "Aleeshay"].map((name) => ({
  name,
  id: name.toLowerCase(),
  claimed: true,
}));
const tax = { kind: "fixed", amountCents: 0, rate: null };
const payers = [{ person: "@self", amountCents: null }];
const audio = Buffer.from(
  await encodeVoiceWav([new Float32Array(16000)], 16000).arrayBuffer(),
).toString("base64");
const update = (b, patch) => applyPatch(b, { patch }, people, "alice");
const fields = (b) => completionQuestions(b).map((q) => q.field);

test("price, assignment, explicit tax and payer survive draft reload and short answers", () => {
  let b = update(
    null,
    proposal({
      title: "Dinner",
      items: [row({ priceCents: null, quantity: 2 })],
    }),
  ).bill;
  assert.deepEqual(fields(b), ["price", "assignment", "tax", "payer"]);
  const reply = (text) =>
    update(b, shortAnswer(text, b, completionQuestions(b)[0], people));
  assert.match(reply("1500").needs[0].label, /each or/);
  for (const text of ["1500 total", "Emaan", "صفر", "میں نے"])
    b = draftSnapshot(reply(text).bill);
  assert.deepEqual(fields(b), []);
  assert.equal(b.items[0].lineTotalCents, 150000);
  assert.equal(b.items[0].allocations[0].personId, "emaan");
  assert.equal(b.tax.confirmed, true);
  assert.equal(b.paidBy, "alice");
  assert.deepEqual(billReview({ data: b }, people).issues, []);
  assert.deepEqual(fields({ ...b, receiptTotalCents: 160000 }), ["total"]);
  assert.deepEqual(
    fields({ ...b, payments: [{ personId: "alice", amountCents: 12000 }] }),
    ["payments"],
  );
});

test("inDrive keeps passenger and funding roles separate and skips all meal questions", () => {
  const start = update(null, proposal({ expenseType: "ride" })).bill;
  assert.deepEqual(fields(start), ["fare", "passengers", "payer"]);
  const fare = shortAnswer("۸۵۰ روپے", start, completionQuestions(start)[0]);
  assert.equal(fare.fareCents, 85000);
  const b = update(start, {
    ...fare,
    passengers: ["Alice", "Aleeshay"],
    payers: [{ person: "Emaan", amountCents: null }],
  }).bill;
  assert.deepEqual(fields(b), []);
  assert.equal(b.title, "inDrive ride");
  assert.deepEqual(b.participants, ["alice", "aleeshay"]);
  assert.deepEqual(
    billReview({ data: b }, people).summary.transfers.map((t) => t.amount),
    [42500, 42500],
  );
  assert.equal(
    shortAnswer(
      "850 aur actually Emaan ne pay kiya tha",
      start,
      completionQuestions(start)[0],
    ),
    null,
  );
});

test("completion and participant resolution share one original WAV retry, budget failure keeps the first pass", async () => {
  const first = proposal({
    title: "Dinner",
    items: [
      row({
        priceCents: null,
        servings: [[{ person: "Alisha", quantity: 1 }]],
      }),
    ],
    tax,
    payers,
  });
  const extra = proposal({
    title: "Overwrite",
    items: [row({ priceCents: 95000 })],
    tax: { ...tax, amountCents: 1234 },
    payers: [{ person: "Emaan", amountCents: null }],
  });
  for (const limit of [2, 3, 4]) {
    let reserves = 0,
      heard = 0,
      formatted = 0;
    const run = createVoiceProcessor(
      {
        rateLimit: async () => ({ count: 1 }),
        reserveScanBudget: async () => ++reserves <= limit,
        settleScanBudget: async () => {},
      },
      {
        key: "mock",
        fetch: async (url, { body }) => {
          if (url.endsWith("transcriptions")) {
            assert.equal(
              Buffer.from(await body.get("file").arrayBuffer()).toString(
                "base64",
              ),
              audio,
            );
            return Response.json({
              text:
                ++heard === 1
                  ? "Alisha had fries"
                  : "Aleeshay had fries for 950",
            });
          }
          if (url.endsWith("input_tokens"))
            return Response.json({ input_tokens: 200 });
          const value = ++formatted === 1 ? first : extra;
          return Response.json({
            status: "completed",
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: JSON.stringify(value) }],
              },
            ],
          });
        },
      },
    );
    const p = await run(
      { consent: true, mime: "audio/wav", audio },
      "alice",
      people,
    );
    assert.equal(heard, limit === 2 ? 1 : 2);
    assert.equal(formatted, limit === 4 ? 2 : 1);
    assert.equal(p.items[0].priceCents, limit === 4 ? 95000 : null);
    assert.equal(p.title, "Dinner");
    assert.deepEqual(p.tax, tax);
    assert.deepEqual(p.payers, payers);
  }
});
test("a second hearing never chooses between duplicate rows or overwrites facts", () => {
  const patch = proposal({ items: [row({ priceCents: null }), row()] });
  assert.deepEqual(
    fillGaps(patch, proposal({ items: [row()] }), [{ field: "price" }], {
      items: [],
    }),
    patch,
  );
});

test("assistant retains a ride across turns, accepts combined answers and waits for explicit confirmation", async (t) => {
  let calls = 0;
  const app = await offlineServer({
    assistant: {
      model: async (text, ctx) => {
        calls++;
        const p = { expenseType: "ride" };
        if (calls === 1) p.passengers = ["@self", "Emaan"];
        else {
          assert.equal(ctx.nextQuestion.field, "fare");
          assert.deepEqual(ctx.draft.participants, ["alice", "Emaan"]);
          p.fareCents = 85000;
          p.payers = [{ person: "Emaan", amountCents: null }];
        }
        return {
          name: "update_draft",
          args: { patch: proposal(p), taxBasis: null },
        };
      },
    },
  });
  t.after(() => app.close());
  await app.user("alice");
  await app.user("Emaan");
  await app.link("alice", "Emaan");
  const send = async (text, messageId = randomUUID()) => {
    const r = await app.call("/assistant/turn", "alice", {
      input: { kind: "text", text },
      conversationId: "web",
      messageId,
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  const first = await send("Emaan and I rode inDrive");
  assert.match(first.reply, /fare/);
  assert.doesNotMatch(first.reply, /tax|item/);
  const answer = "850 aur actually Emaan ne pay kiya tha";
  const ready = await send(answer, "combined");
  assert.equal(ready.draft.id, first.draft.id);
  assert.equal(ready.review.summary.total, 85000);
  assert.equal(ready.review.summary.transfers[0].amount, 42500);
  assert.equal(
    (await send(answer, "combined")).review.token,
    ready.review.token,
  );
  assert.equal(calls, 2);
  assert.equal((await app.db.many("debts")).length, 0);
});
