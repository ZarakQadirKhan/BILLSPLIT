import {
  debtDescription,
  debtQuestion,
  duplicateWarning,
  mergeDebt,
} from "../shared/debt-agent.js";
import {
  resolveParticipant,
  CREATE_GUEST,
  guestLabel,
  newGuestId,
} from "../shared/guests.js";
import { saveGuest } from "./guests.js";

export function debtAnswer(text, debt) {
  if (!debt) return null;
  const clean = text.trim().replace(/[“”"]/g, "").toLowerCase();
  if (!debt.personId && debt.person) {
    if (clean === "create guest " + debt.person.toLowerCase())
      return { name: "debt_guest", args: {} };
    const index = /^answer (\d+)$/.exec(clean)?.[1];
    if (index)
      return {
        name: "debt_choice",
        args: { id: debt.options?.[Number(index) - 1] },
      };
  }
  return shortDebtAnswer(clean);
}

// Only consume standalone answers inside a debt conversation. Let the model
// handle sentences, negation and combinations of corrections.
export function shortDebtAnswer(text) {
  const clean = text
    .trim()
    .toLowerCase()
    .replace(/[.۔!]$/u, "")
    .trim();
  const multiple =
    /^(ایک|دو|تین|چار|پانچ|چھ|سات|آٹھ|نو|دس|ڈیڑھ|ڈھائی|چوبیس) (سو|ہزار)(?: روپے)?$/.exec(
      clean,
    );
  const factor = {
    ایک: 1,
    دو: 2,
    تین: 3,
    چار: 4,
    پانچ: 5,
    چھ: 6,
    سات: 7,
    آٹھ: 8,
    نو: 9,
    دس: 10,
    ڈیڑھ: 1.5,
    ڈھائی: 2.5,
    چوبیس: 24,
  };
  const number = clean
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 1632))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 1776))
    .match(
      /^(?:rs\.?\s*)?(\d{1,9}|\d{1,3}(?:,\d{3})+)(\.\d{1,2})?\s*(?:rs|rupees|روپے)?$/,
    );
  const amountCents = multiple
    ? factor[multiple[1]] * (multiple[2] === "سو" ? 10000 : 100000)
    : number &&
      Math.round(
        Number(number[1].replaceAll(",", "") + (number[2] || "")) * 100,
      );
  const direction = [
    "they owe me",
    "mujhe lene hain",
    "مجھے لینے ہیں",
  ].includes(clean)
    ? "they_owe"
    : ["i owe them", "mujhe dene hain", "مجھے دینے ہیں"].includes(clean)
      ? "i_owe"
      : null;
  if (direction || (amountCents > 0 && amountCents <= 1e10))
    return {
      name: "edit_debt",
      args: { direction, amountCents, person: null, note: null },
    };
  return null;
}

export async function debtReview(db, user, s, call, people, clock, seal) {
  const eligible = people.filter(
    (p) => p.id !== user.id && (p.claimed || p.guest),
  );
  const d = mergeDebt(
    call.name === "prepare_debt" ? null : s.debt,
    call.name.endsWith("_debt") ? call.args : {},
    eligible,
  );
  if (call.name === "debt_choice") {
    if (!call.args.id || !eligible.some((p) => p.id === call.args.id))
      throw Error("Choose a person from the list.");
    d.personId = call.args.id;
  }
  if (call.name === "debt_guest") {
    if (!d.options?.includes(CREATE_GUEST))
      throw Error("Review the guest name first.");
    const guest = await saveGuest(db, user.id, {
      id: newGuestId(),
      name: d.person,
    });
    eligible.push(guest);
    d.personId = guest.id;
  }
  s.debt = d;
  s.review = null;
  s.intent = null;
  const friend = eligible.find((p) => p.id === d.personId);
  delete d.options;
  s.last = debtQuestion(d, friend);
  if (!friend && d.personId) {
    d.personId = "";
    d.person = null;
    s.last = "That person is unavailable. Who is the debt with?";
  }
  if (!friend && d.person) {
    const options = resolveParticipant(d.person, eligible).options || [];
    d.options = options.map(([id]) => id);
    s.last +=
      "\n" +
      options
        .map(([id, label], i) =>
          id === CREATE_GUEST ? "Type " + label : i + 1 + ". " + label,
        )
        .join("\n");
    if (options.some(([id]) => id !== CREATE_GUEST))
      s.last += "\nReply ANSWER followed by the number.";
  }
  if (s.last) return {};
  const duplicate = await db.one("bills", {
    creator_id: user.id,
    status: "published",
    direct_debt_key: { $exists: true },
    participants: d.personId,
    "data.paidBy": d.direction === "they_owe" ? user.id : d.personId,
    "data.items.0.unitPriceCents": d.amountCents,
    created_at: { $gte: new Date(clock().getTime() - 86400000).toISOString() },
  });
  const label = friend.guest
    ? guestLabel(friend)
    : friend.name + " (@" + friend.username + ")";
  s.last =
    "Record new debt\n" +
    debtDescription(d, label) +
    (duplicate ? "\n" + duplicateWarning : "");
  s.review = seal("debt", {
    personId: d.personId,
    direction: d.direction,
    amountCents: d.amountCents,
    note: d.note || "",
    label,
    duplicateId: duplicate?.id || null,
  });
  return {};
}
