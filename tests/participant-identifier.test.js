import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { offlineServer } from "./helpers/offline-server.js";
import { proposal, row } from "./helpers/voice.js";
import { identifyParticipants } from "../server/participant-identifier.js";
import { applyPatch } from "../server/assistant-drafts.js";
import { newGuestId, CREATE_GUEST } from "../shared/guests.js";
import { encodeVoiceWav } from "../src/voice-recording.js";

const roster = [
  "Zarak",
  "Emaan Ahsan",
  "Aleeshay",
  "Umaima",
  "Saad Kamran",
  "Fatima",
].map((name, i) => ({
  id: randomUUID(),
  name,
  username: "friend" + i,
  claimed: true,
}));
const guest = { id: newGuestId(), name: "Hamza", guest: true };
const people = [...roster, guest];
const assign = (person) =>
  proposal({
    passengers: [person],
    items: [row({ servings: [[{ person, quantity: 1 }]] })],
    payers: [{ person, amountCents: null }],
  });
const draft = (patch) => applyPatch(null, { patch }, people, roster[0].id);
test("English, Urdu and mixed name variants map to the same IDs in passenger, allocation and payer slots", async () => {
  for (const [heard, person] of [
    ["Iman", 1],
    ["ایمان", 1],
    ["Alishay", 2],
    ["Omaima", 3],
    ["Sad Kamran", 4],
    ["Fatma", 5],
    ["Hamzah", 6],
    ["حمزہ", 6],
    ["@friend2", 2],
  ]) {
    const resolved = await identifyParticipants(assign(heard), people, [], () =>
      assert.fail("unnecessary second pass"),
    );
    const { bill, needs } = draft(resolved);
    assert.equal(needs.length, 0, heard);
    assert.deepEqual(bill.participants, [people[person].id]);
    assert.equal(bill.paidBy, people[person].id);
    assert.equal(bill.items[0].allocations[0].personId, people[person].id);
  }
  const ride = await identifyParticipants(
    proposal({
      expenseType: "ride",
      passengers: ["main", "Omaima", "Hamzah"],
      fareCents: 90000,
    }),
    people,
  );
  assert.deepEqual(draft(ride).bill.participants, [
    roster[0].id,
    roster[3].id,
    guest.id,
  ]);
});
test("Unknown recurring names prompt once, ambiguous guests never merge, and hints alone never add diners", async () => {
  const unknown = draft(await identifyParticipants(assign("Farouk"), people));
  assert.equal(unknown.needs.length, 1);
  assert.ok(unknown.needs[0].options.some(([v]) => v === CREATE_GUEST));
  const twins = [
    ...people,
    { id: newGuestId(), name: "Hamza Khan", guest: true },
  ];
  const patch = await identifyParticipants(
    proposal({ passengers: ["Hamza"] }),
    twins,
  );
  assert.equal(
    applyPatch(null, { patch }, twins, roster[0].id).needs.length,
    1,
  );
  const absent = await identifyParticipants(
    proposal({ title: "Hamza recommended it", passengers: ["@self", "Fatma"] }),
    people,
  );
  assert.deepEqual(draft(absent).bill.participants, [
    roster[0].id,
    roster[5].id,
  ]);
});
test("One second listen for the clip, never guesses on failed or conflicting evidence", async () => {
  let calls = 0;
  const patch = await identifyParticipants(
    assign("Alisha"),
    people,
    [],
    async () => {
      calls++;
      return "Aleeshay had fries";
    },
  );
  assert.equal(calls, 1);
  assert.equal(patch.payers[0].person, roster[2].id);
  for (const evidence of ["", "Ali had fries", "Aleeshay did not come"])
    assert.equal(
      draft(
        await identifyParticipants(
          assign("Alisha"),
          people,
          [],
          async () => evidence,
        ),
      ).needs.length,
      1,
    );
  const duplicate = [
    ...people,
    { id: newGuestId(), guest: true, name: "Aleeshay" },
  ];
  assert.equal(
    (
      await identifyParticipants(assign("Alisha"), duplicate, [], () =>
        assert.fail(),
      )
    ).passengers[0],
    "Alisha",
  );
});
test("Home and assistant share scoped aliases, approved guest creation, spelling hints and audio budget", async (t) => {
  const hints = [];
  let heard = "Alisha";
  const app = await offlineServer({
    voice: {
      key: "mock",
      fetch: async (url, o) => {
        if (url.endsWith("transcriptions")) {
          hints.push(o.body.getAll("keywords[]"));
          return Response.json({
            text: hints.at(-1).length ? heard : "Aleeshay had fries",
          });
        }
        if (url.endsWith("input_tokens"))
          return Response.json({ input_tokens: 200 });
        return Response.json({
          status: "completed",
          usage: { input_tokens: 200, output_tokens: 100 },
          output: [
            {
              type: "message",
              content: [
                { type: "output_text", text: JSON.stringify(assign(heard)) },
              ],
            },
          ],
        });
      },
    },
    assistant: {
      model: async (text) => ({
        name: "update_draft",
        args: { patch: assign(text), taxBasis: null },
      }),
    },
  });
  t.after(() => app.close());
  for (const name of ["alice", "bob", "outsider"]) await app.user(name);
  await app.link("alice", "bob");
  await app.db.update("users", { id: "bob" }, { $set: { name: "Aleeshay" } });
  await app.call("/guests", "alice", { id: guest.id, name: guest.name });
  await app.call("/guests", "outsider", { id: newGuestId(), name: "Private" });
  const data = Buffer.from(
    await encodeVoiceWav([new Float32Array(16000)], 16000).arrayBuffer(),
  ).toString("base64");
  const audio = { kind: "audio", mime: "audio/wav", consent: true, data };
  const home = async () => {
    const res = await fetch(app.base + "/api/voice-bill", {
      method: "POST",
      headers: {
        Authorization: "Bearer alice",
        "Content-Type": "application/vnd.paisay.voice+json",
      },
      body: JSON.stringify({
        ...audio,
        audio: data,
        peopleIds: ["alice", "outsider"],
      }),
    });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    return body.proposal;
  };
  const turn = async (input, conversationId = "test", user = "alice") => {
    const res = await app.call("/assistant/turn", user, {
      input,
      conversationId,
      messageId: randomUUID(),
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data;
  };
  assert.deepEqual((await home()).passengers, ["bob"]);
  assert.deepEqual(hints[0].sort(), ["Aleeshay", "Alice", "Hamza"]);
  assert.deepEqual(hints[1], []);
  assert.equal(
    (
      await app.db.many("ai_usage", {
        "usage.stage": "participant_transcription",
      })
    ).length,
    1,
  );
  heard = "Hamzah";
  assert.equal((await turn(audio)).draft.paidBy, guest.id);
  const text = (text) => ({ kind: "text", text });
  const choice = await turn(text("Alisha"), "learn");
  const index = choice.needs[0].options.findIndex(([id]) => id === "bob");
  assert.ok(index >= 0);
  assert.equal(
    (await turn(text("ANSWER " + (index + 1)), "learn")).draft.paidBy,
    "bob",
  );
  heard = "Alisha";
  assert.equal((await home()).payers[0].person, "bob");
  assert.equal(hints.length, 6, "one shared second listen per incomplete clip");
  assert.equal(
    (await turn(text("Alisha"), "other", "outsider")).needs.length,
    1,
  );
  const unknown = await turn(text("Fahad"), "guest");
  assert.equal(unknown.needs.length, 1);
  assert.equal((await app.db.many("guests", { owner_id: "alice" })).length, 1);
  const created = await turn(text("Create guest Fahad"), "guest");
  assert.equal(created.needs.length, 0);
  assert.equal((await app.db.many("guests", { owner_id: "alice" })).length, 2);
  assert.equal((await app.db.many("debts")).length, 0);
  const clear = (user) =>
    fetch(app.base + "/api/participant-aliases", {
      method: "DELETE",
      headers: { Authorization: "Bearer " + user },
    });
  assert.equal((await clear("outsider")).status, 200);
  assert.equal(
    (await app.db.many("participant_aliases", { owner: "alice" })).length,
    1,
  );
  assert.equal((await clear("alice")).status, 200);
  assert.equal((await app.db.many("participant_aliases")).length, 0);
  assert.equal((await turn(text("Alisha"), "fresh")).needs.length, 1);
});
