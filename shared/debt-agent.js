import { resolveParticipant } from "./guests.js";
import { money } from "./calculations.js";

const optional = (s) => ({ anyOf: [s, { type: "null" }] });
export const debtSchema = {
  type: "object",
  additionalProperties: false,
  required: ["person", "direction", "amountCents", "note"],
  properties: {
    person: optional({ type: "string", maxLength: 60 }),
    direction: optional({ type: "string", enum: ["they_owe", "i_owe"] }),
    amountCents: optional({
      type: "integer",
      minimum: 1,
      maximum: 10000000000,
    }),
    note: optional({ type: "string", maxLength: 120 }),
  },
};
export const debtInstructions = `Detect a new personal debt or loan between the authenticated speaker and ONE other person in English, Urdu script, Roman Urdu or mixed speech. This is separate from splitting an expense, checking existing balances, transferring debt, or reporting a payment. Never use debt creation for repayments, questions, negated statements or already settled amounts.
they_owe = speaker lent money or is owed money. "Hamza owes me 2400", "maine Hamza ko 2400 udhaar diye", "مجھے حمزہ سے چوبیس سو لینے ہیں" mean Hamza owes the speaker 240000 paisa.
i_owe = speaker borrowed or owes. "I owe Sara", "mujhe Sara ko dene hain", "میں نے سارہ سے قرض لیا" mean the speaker owes Sara. A transfer alone does not establish a loan. For unclear direction use null. Convert Urdu numbers to integer paisa (e.g. ڈھائی ہزار = 250000). Never guess missing amounts or people. Return the spoken name transliterated in Latin letters, never a directory ID. Translate a stated reason to a short English note. Null for unmentioned fields, no made-up title, tax or item. When correcting a pending debt, return only changes, null for unchanged fields. A separate new debt must not inherit earlier fields.`;

export function debtQuestion(d, friend) {
  if (!friend)
    return d.person
      ? "Who did you mean by “" + d.person + "”?"
      : "Who is the debt with?";
  if (!d.direction)
    return "Do you owe " + friend.name + ", or do they owe you?";
  if (!d.amountCents)
    return d.direction === "they_owe"
      ? "How much does " + friend.name + " owe you?"
      : "How much do you owe " + friend.name + "?";
  return "";
}

export function mergeDebt(previous, patch, people) {
  const d = { ...previous };
  if (patch.person) {
    const match = resolveParticipant(patch.person, people);
    d.personId = match.id || "";
    d.person = match.id
      ? people.find((p) => p.id === match.id).name
      : patch.person;
  }
  for (const key of ["direction", "amountCents", "note"])
    if (patch[key] != null) d[key] = patch[key];
  return d;
}
export function debtDescription(d, label) {
  return (
    (d.direction === "they_owe" ? label + " owes you" : "You owe " + label) +
    " · " +
    money(d.amountCents) +
    (d.note ? " · " + d.note : "")
  );
}
export const duplicateWarning =
  "A similar debt was recorded in the last 24 hours. Confirm only if this is a separate debt.";
