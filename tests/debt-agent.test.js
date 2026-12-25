import { shortDebtAnswer } from "../server/debt-review.js";
import test from "node:test";
import assert from "node:assert/strict";
import { offlineServer } from "./helpers/offline-server.js";
import { randomUUID } from "node:crypto";
import { encodeVoiceWav } from "../src/voice-recording.js";
import { createVoiceProcessor } from "../server/voice-bill.js";
import { mergeDebt } from "../shared/debt-agent.js";

const audio = Buffer.from(
  await encodeVoiceWav([new Float32Array(16000)], 16000).arrayBuffer(),
).toString("base64");
const debt = {
  person: "Emaan",
  amountCents: 240000,
  direction: "they_owe",
  note: "Movie tickets",
};
test("Home routes Urdu, Roman Urdu and mixed speech through a single metered extraction, rejects repayment and invalid amounts", async () => {
  let text,
    output,
    heard = 0;
  const db = {
    rateLimit: async () => ({ count: 1 }),
    reserveScanBudget: async () => true,
    settleScanBudget: async () => {},
  };
  const run = createVoiceProcessor(db, {
    key: "mock",
    fetch: async (url, { body }) => {
      if (url.endsWith("transcriptions")) {
        heard++;
        return Response.json({ text });
      }
      if (url.endsWith("input_tokens"))
        return Response.json({ input_tokens: 400 });
      const call = JSON.parse(body);
      assert.match(call.instructions, /ادھار|udhaar/);
      assert.equal(JSON.parse(call.input).transcript, text);
      return Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              { type: "output_text", text: JSON.stringify({ result: output }) },
            ],
          },
        ],
      });
    },
  });
  const clip = () =>
    run({ mime: "audio/wav", audio, consent: true }, "alice", [
      { id: "friend", name: "Emaan" },
    ]);
  for (text of [
    "مجھے ایمان سے چوبیس سو لینے ہیں",
    "Emaan owes me 2400 for tickets",
    "Iman se 2400 lene hain",
  ]) {
    output = { debt: { ...debt, person: "Iman" } };
    assert.deepEqual(await clip(), { debt: { ...debt, person: "friend" } });
  }
  assert.equal(heard, 3);
  text = "I paid Emaan";
  output = { unsupported: true };
  await assert.rejects(clip(), /repayments/);
  output = { debt: { ...debt, amountCents: -1 } };
  await assert.rejects(clip());
  assert.equal(
    mergeDebt({}, debt, [
      { name: "Emaan", id: "a" },
      { name: "Emaan", id: "b" },
    ]).personId,
    "",
  );
});

test("WhatsApp voice debt, corrections, guest consent, authorization, stale and duplicate confirmations", async (t) => {
  const app = await offlineServer({
    voice: {
      key: "mock",
      fetch: async () => Response.json({ text: "مجھے ایمان سے پیسے لینے ہیں" }),
    },
    assistant: {
      model: async (text, context) => {
        if (text === "actually 2500") {
          assert.equal(context.debt.amountCents, 240000);
          return {
            name: "edit_debt",
            args: {
              person: null,
              direction: null,
              amountCents: 250000,
              note: null,
            },
          };
        }
        return {
          name: "prepare_debt",
          args: { ...debt, person: "Iman", amountCents: null },
        };
      },
    },
  });
  t.after(() => app.close());
  for (const id of ["alice", "bob"]) await app.user(id);
  const send = async (input, endpoint = "turn") =>
    app.call("/assistant/" + endpoint, "alice", {
      conversationId: "test",
      messageId: randomUUID(),
      input,
    });
  const text = async (text) => (await send({ kind: "text", text })).data;
  const confirm = (review) =>
    send({ action: "debt", token: review.token }, "confirm");
  const first = await send({
    kind: "audio",
    mime: "audio/wav",
    data: audio,
    consent: true,
  });
  assert.match(first.data.reply, /Create guest/);
  assert.equal((await app.db.many("guests")).length, 0);
  assert.match((await text("Create guest Iman")).reply, /How much/);
  const guest = await app.db.one("guests", { owner_id: "alice" });
  const review = (await text("۲۴۰۰")).review;
  const changed = (await text("actually 2500")).review;
  assert.equal(changed.summary.note, "Movie tickets");
  assert.equal((await confirm(review)).status, 409);
  assert.equal((await app.db.many("debts")).length, 0);
  const result = await confirm(changed);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(
    (await confirm(changed)).data.publishedId,
    result.data.publishedId,
  );
  assert.equal((await app.db.many("debts")).length, 1);
  assert.equal((await app.db.one("debts", {})).debtor_id, guest.id);
  assert.equal((await app.db.many("events", { user_id: guest.id })).length, 0);
  assert.equal((await app.db.many("email_outbox")).length, 0);
  await text("Iman owes me money");
  assert.match((await text("2500")).reply, /similar debt/);
  const create = (user) =>
    app.call("/direct-debts", user, {
      personId: guest.id,
      amountCents: 10000,
      direction: "i_owe",
      requestId: randomUUID(),
    });
  assert.equal((await create("bob")).status, 409);
  assert.equal((await create("alice")).status, 200);
  assert.ok(
    await app.db.one("debts", { creditor_id: guest.id, debtor_id: "alice" }),
  );
  await app.db.update(
    "guests",
    { id: guest.id },
    { $set: { removed_at: new Date() } },
  );
  assert.equal((await create("alice")).status, 409);
});

test("Urdu amount and direction follow-ups are narrow, including negation and repayment boundaries", () => {
  for (const [words, cents] of [
    ["ڈھائی ہزار روپے", 250000],
    ["چوبیس سو", 240000],
    ["٥٠٠", 50000],
    ["۲۴۰۰ روپے۔", 240000],
  ])
    assert.equal(shortDebtAnswer(words).args.amountCents, cents);
  assert.equal(shortDebtAnswer("مجھے لینے ہیں").args.direction, "they_owe");
  assert.equal(shortDebtAnswer("mujhe dene hain").args.direction, "i_owe");
  for (const text of [
    "مجھے نہیں دینے",
    "I paid Bob 500",
    "میں نے پانچ سو واپس کر دیے",
    "not 500",
    "-2",
    "0",
  ])
    assert.equal(shortDebtAnswer(text), null);
});
