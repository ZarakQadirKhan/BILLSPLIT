import { calculate, billAudience } from "./calculations.js";
import {
  confirmedAmount,
  payableAmount,
  pendingAmount,
  externalConfirmedAmount,
  offsetAmount,
} from "./payments.js";

export const categories = [
  "Food",
  "Transport",
  "Entertainment",
  "Shopping",
  "Other",
];
export function category(b) {
  if (b.kind === "ride") return "Transport";
  const text = [b.title, ...b.items.map((i) => i.name)].join(" ").toLowerCase();
  if (
    /\b(tickets?|cinema|movie|movies|concert|bowling|theatre|film)\b/.test(text)
  )
    return "Entertainment";
  if (
    /\b(uber|indrive|careem|petrol|gasoline|fuel|parking|taxi|bus|toll|ride)\b/.test(
      text,
    )
  )
    return "Transport";
  if (/\b(groceries|shopping|clothes|store|market)\b/.test(text))
    return "Shopping";
  if (
    /\b(lunch|dinner|breakfast|brunch|food|restaurant|tea|coffee|rice|fries|pizza|burger|karahi|biryani|pasta|drinks?|chicken|dessert|water|cafe|meal)\b/.test(
      text,
    )
  )
    return "Food";
  return "Other";
}
export function spending(bills, me, month, overrides = {}) {
  const totals = Object.fromEntries(categories.map((c) => [c, 0])),
    rows = [];
  let total = 0;
  for (const b of bills) {
    if (
      b.status !== "published" ||
      b.directDebt ||
      !b.date.startsWith(month) ||
      !b.participants.includes(me)
    )
      continue;
    const share = calculate(b).shares[me]?.total || 0;
    if (!share) continue;
    const c = categories.includes(overrides[b.id])
      ? overrides[b.id]
      : category(b);
    totals[c] += share;
    total += share;
    rows.push({ bill: b, share, category: c });
  }
  return {
    totals,
    total,
    rows: rows.sort((a, b) => b.bill.date.localeCompare(a.bill.date)),
  };
}
export function friendLedger(state, other) {
  const me = state.user.id,
    events = [],
    bills = new Map(state.bills.map((b) => [b.id, b]));
  const pair = (d) =>
    (d.creditor_id === me && d.debtor_id === other) ||
    (d.debtor_id === me && d.creditor_id === other);
  const debts = state.debts.filter(pair);
  const add = (d, at, label, value, rank = 1, reportedAmount) =>
    events.push({
      at: at || d.assigned_at || "",
      label,
      value,
      billId: d.bill_id,
      rank,
      ...(reportedAmount?{reportedAmount}:{}),
    });
  for (const d of debts) {
    const sign = d.creditor_id === me ? 1 : -1;
    add(
      d,
      d.assigned_at || bills.get(d.bill_id)?.createdAt,
      "Original amount",
      sign * d.amount,
      0,
    );
    let remaining = externalConfirmedAmount(d);
    for (const p of (state.repayments || []).filter(pair)) {
      for (const a of p.allocations || [])
        if (a.debtId === d.id) {
          if (p.status === "confirmed") {
            add(
              d,
              p.reviewed_at || p.created_at,
              p.review_mode==="automatic"?"Automatically confirmed":sign > 0 ? "Received" : "Paid",
              -sign * a.amount,
            );
            remaining -= a.amount;
          } else if(p.reopened_at){
            add(d,p.reviewed_at,"Automatically confirmed",-sign*a.amount);
            add(d,p.reopened_at,"Confirmation disputed",sign*a.amount);
          } else
            add(
              d,
              p.created_at,
              p.status === "pending" ? "Awaiting confirmation" : p.status==="withdrawn"?"Report withdrawn":"Rejected",
              0, 1, a.amount,
            );
        }
    }
    if (remaining > 0)
      add(d, d.confirmed_at || d.updated_at, "Payment", -sign * remaining);
    let offset = offsetAmount(d);
    for (const o of state.offsetEntries || [])
      if (o.debtId === d.id) {
        add(
          d,
          o.at,
          o.group ? "Group settlement" : "Smart Offset",
          -sign * o.amount,
        );
        offset -= o.amount;
      }
    if (offset > 0) {
      const group = Math.min(offset, d.group_offset_amount || 0);
      if (group)
        add(
          d,
          d.last_offset_at || d.updated_at,
          "Group settlement",
          -sign * group,
        );
      if (offset > group)
        add(
          d,
          d.last_offset_at || d.updated_at,
          "Smart Offset",
          group * sign - sign * offset,
        );
    }
  }
  let balance = 0;
  events.sort((a, b) => a.at.localeCompare(b.at) || a.rank - b.rank);
  for (const e of events) {
    balance += e.value;
    e.balance = balance;
    e.title = bills.get(e.billId)?.title || "Shared bill";
  }
  return {
    events: events.reverse(),
    balance,
    debts,
    shared: state.bills.filter(
      (b) =>
        b.status === "published" &&
        [me, other].every((id) => billAudience(b).includes(id)),
    ),
  };
}

const day = (d) => d.toLocaleDateString("en-CA");
export function matchesQuery(q, values, date, now = new Date()) {
  q = q.trim().toLowerCase();
  const match =
    /^(today|yesterday|last (sunday|monday|tuesday|wednesday|thursday|friday|saturday))$/.exec(
      q,
    );
  if (match) {
    const target = new Date(now);
    const shift = match[2]
      ? (now.getDay() -
          "sunday monday tuesday wednesday thursday friday saturday"
            .split(" ")
            .indexOf(match[2]) +
          7) %
          7 || 7
      : q === "today"
        ? 0
        : 1;
    target.setDate(now.getDate() - shift);
    return date === day(target);
  }
  const hay = [...values, date]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .replaceAll(",", "");
  return q
    .replaceAll(",", "")
    .split(/\s+/)
    .every((word) => hay.includes(word));
}
export function billMatches(b, q, debts, person) {
  if (!q.trim()) return true;
  const rows = debts.filter((d) => d.bill_id === b.id);
  const r = calculate(b);
  const status =
    b.status !== "published"
      ? b.status
      : rows.some((d) => payableAmount(d))
        ? "unpaid"
        : rows.some((d) => pendingAmount(d))
          ? "pending"
          : "settled";
  return matchesQuery(
    q,
    [
      b.title,
      status,
      b.kind === "ride" ? "inDrive ride" : "",
      b.directDebt ? "debt" : "",
      ...[
        ...new Set([
          ...billAudience(b),
          b.creatorId,
          ...rows.flatMap((d) => [d.debtor_id, d.creditor_id]),
        ]),
      ]
        .filter(Boolean)
        .map((id) => person(id).name + " @" + (person(id).username || "")),
      ...(b.receipts || []).map((p) => p.title),
      ...b.items.map((i) => i.name),
      ...[
        r.total,
        ...rows.flatMap((d) => [
          d.amount,
          payableAmount(d),
          confirmedAmount(d),
        ]),
        ...b.items.map((i) => i.lineTotalCents ?? i.unitPriceCents),
      ].map((n) => (n / 100).toFixed(2)),
    ],
    b.date,
  );
}
