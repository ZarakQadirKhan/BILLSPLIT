import { calculate, money } from "./calculations.js";

// Derive the outstanding facts from the current draft, including manual edits.
// A missing value and an explicitly stated zero have different meanings.
export function completionQuestions(b, result = calculate(b)) {
  const pending = [];
  const ask = (field, label, item) =>
    pending.push({ field, label, ...(item ? { itemId: item.id } : {}) });
  const ride = b.kind === "ride";
  if (ride) {
    if (!(b.fareCents > 0))
      ask("fare", "What was the total inDrive fare in rupees?");
    if (!b.participants.length) ask("passengers", "Who rode in the car?");
  } else {
    if (!b.items.length) ask("items", "What items and prices should I add?");
    for (const [index, i] of b.items.entries()) {
      const name = i.name?.trim() || "item " + (index + 1);
      if (!i.name?.trim())
        ask("name", "What is item " + (index + 1) + " called?", i);
      if (!(i.quantity > 0))
        ask("quantity", "How many " + name + " were there?", i);
      if (
        i.priceMissing ||
        (i.lineTotalCents == null && i.unitPriceCents == null)
      )
        ask(
          "price",
          "How much was " +
            name +
            (i.quantity > 1 ? " (each or total)" : "") +
            "?",
          i,
        );
      const left =
        i.quantity - (i.allocations || []).reduce((s, a) => s + a.quantity, 0);
      if (left > 0.000001)
        ask(
          "assignment",
          "Who shared " +
            (left < i.quantity
              ? "the remaining " + Number(left.toFixed(5)) + " of "
              : "") +
            name +
            "?",
          i,
        );
    }
    if (result.taxMissing)
      ask(
        "tax",
        "How much tax was charged? Say “Tax was Rs 0” if there was none.",
      );
  }
  if (!b.paidBy) ask("payer", "Who paid the original bill?");
  if (!ride && !b.title?.trim()) ask("title", "What should we call this bill?");
  if (
    !pending.some((q) =>
      ["items", "quantity", "price", "fare", "tax"].includes(q.field),
    )
  ) {
    if (result.paymentDifference && b.payments?.length)
      ask(
        "payments",
        "Payer contributions differ from the bill by " +
          money(Math.abs(result.paymentDifference)) +
          ". How much did each person pay?",
      );
    if (result.receiptDifference)
      ask(
        "total",
        "Receipt total " +
          money(b.receiptTotalCents) +
          " differs from the calculated " +
          money(result.total) +
          ". Which amount needs correcting?",
      );
  }
  return pending;
}

// Only handle unambiguous short replies locally. Leave combined answers,
// corrections, ambiguous names and partial allocations to structured extraction.
export function shortAnswer(text, b, question, people = []) {
  if (!question) return null;
  const { field, itemId } = question;
  const value = text
    .trim()
    .replace(/[.!?۔]+$/u, "")
    .trim()
    .toLowerCase();
  const patch = {
    outputLanguage: "en",
    expenseType: b.kind === "ride" ? "ride" : "itemized",
    fareCents: null,
    passengers: null,
    title: null,
    items: [],
    tax: null,
    discount: null,
    deliveryCents: null,
    serviceCents: null,
    tipCents: null,
    receiptTotalCents: null,
    nonDiners: [],
    payers: null,
    questions: [],
  };
  const amount =
    /^(?:rs\.?\s*|pkr\s*)?(\d{1,9}|\d{1,3}(?:,\d{3})+)(\.\d{1,2})?\s*(%|each|total|rs|rupees|rupay|روپے)?$/iu.exec(
      value.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776)),
    );
  const n = amount
    ? Number(amount[1].replaceAll(",", "") + (amount[2] || ""))
    : null;
  const cents = n === null ? null : Math.round(n * 100);
  if (cents > 1e10) return null;
  const unit = amount?.[3];
  const self =
    /^(me|i did|i paid|myself|maine|main ne|mein ne|maine diya|میں نے|میں)$/iu.test(
      value,
    );
  const matches = people.filter(
    (p) =>
      p.name?.toLowerCase() === value ||
      (p.username && "@" + p.username.toLowerCase() === value),
  );
  const person = self ? "@self" : matches.length === 1 ? matches[0].id : null;
  const item = b.items.find((i) => i.id === itemId);
  const edit = {
    target: itemId,
    name: null,
    quantity: null,
    priceCents: null,
    priceBasis: null,
    eligible: null,
    servings: null,
    question: null,
    reviewField: null,
  };
  if (field === "fare" && cents > 0 && unit !== "%" && unit !== "each")
    patch.fareCents = cents;
  else if (
    field === "tax" &&
    /^(zero|none|no tax|koi tax nahi|ٹیکس نہیں|صفر)$/.test(value)
  )
    patch.tax = { kind: "fixed", amountCents: 0, rate: null };
  else if (field === "tax" && cents !== null && unit !== "each") {
    if (unit === "%" && n > 100) return null;
    patch.tax =
      unit === "%"
        ? { kind: "percent", rate: n, amountCents: null }
        : { kind: "fixed", amountCents: cents, rate: null };
  } else if (field === "price" && item && cents !== null && unit !== "%") {
    patch.items.push({
      ...edit,
      priceCents: cents,
      priceBasis:
        unit === "each"
          ? "unit"
          : item.quantity === 1 || unit === "total"
            ? "line"
            : "unclear",
    });
  } else if (field === "payer" && person)
    patch.payers = [{ person, amountCents: null }];
  else if (field === "passengers" && person) patch.passengers = [person];
  else if (
    field === "assignment" &&
    person &&
    item &&
    !item.allocations?.length
  )
    patch.items.push({
      ...edit,
      servings: [[{ person, quantity: item.quantity }]],
    });
  else return null;
  return patch;
}
