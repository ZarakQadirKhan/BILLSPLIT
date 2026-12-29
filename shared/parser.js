import { id, toCents } from "./calculations.js";

// Conservative parser: every extraction is a draft requiring human review.
export function parseReceipt(text) {
  const items = [],
    warnings = [],
    charges = {},
    paymentOptions = [];
  let title = "",
    receiptTotalCents = null;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const raw of lines) {
    if (raw === "Tax included in item prices") {
      warnings.push(raw + ". Confirm the item names and delivery.");
      continue;
    }
    const line = raw.replace(/(?:\bPKR\b|\bRS\.?|₨)/gi, "").trim();
    const payment = line.match(/^(Card|Cash) tax ([\d.]+) total ([\d.]+)$/);
    if (payment) {
      paymentOptions.push({
        label: payment[1],
        taxCents: toCents(payment[2]),
        taxBasis: null,
        taxRate: null,
        receiptTotalCents: toCents(payment[3]),
      });
      continue;
    }
    const matches = [...line.matchAll(/-?\d[\d,]*(?:\.\d{1,2})?/g)];
    if (!matches.length) {
      if (
        !title &&
        /^[a-z]/i.test(line) &&
        !/receipt|invoice|welcome|thank|address|phone/i.test(line)
      )
        title = line.slice(0, 120);
      continue;
    }
    const last = matches.at(-1),
      amount = toCents(last[0].replaceAll(",", ""));
    if (!Number.isSafeInteger(amount) || Math.abs(amount) > 1e10) continue;
    if (
      /credit\s*card/i.test(line) &&
      !line.includes("%") &&
      amount > 0 &&
      receiptTotalCents != null
    ) {
      receiptTotalCents = amount;
      continue;
    }
    if (
      /\b(sub\s*total|cash|change|balance|tender|card|order|table|invoice|receipt|phone|tel|date|time|ntn|strn|transaction)\b/i.test(
        line,
      )
    )
      continue;
    if (
      /\b(grand\s*total|total\s*(due|payable|amount)?|net\s*(total|amount)|amount\s*due)\b/i.test(
        line,
      )
    ) {
      receiptTotalCents = Math.abs(amount);
      continue;
    }
    if (/discount|saving|promo|voucher/i.test(line)) {
      if (/%/.test(line) && matches.length === 1) {
        charges.discountRate = Number(matches[0][0]);
        warnings.push("Check the discount eligibility and cap.");
      } else {
        charges.discountCents = Math.abs(amount);
        const percent = line.match(/(\d+(?:\.\d+)?)\s*%/);
        if (percent && Number(percent[1]) <= 100)
          charges.discountRate = Number(percent[1]);
        if (/%/.test(line))
          warnings.push(
            "Discount amount extracted; check it against the receipt.",
          );
      }
      continue;
    }
    if (/\b(gst|pst|sst|vat|tax)\b/i.test(line)) {
      if (/%/.test(line) && matches.length === 1)
        charges.taxRate = Number(matches[0][0]);
      else charges.taxCents = Math.abs(amount);
      continue;
    }
    if (/delivery|shipping/i.test(line)) {
      charges.deliveryCents = Math.abs(amount);
      continue;
    }
    if (/service|packaging/i.test(line)) {
      charges.serviceCents = (charges.serviceCents || 0) + Math.abs(amount);
      continue;
    }
    if (/\btip\b/i.test(line)) {
      charges.tipCents = Math.abs(amount);
      continue;
    }
    if (/qty|quantity|unit\s*price|description|rate\s+amount/i.test(line))
      continue;
    let name,
      quantity = 1,
      unitPriceCents = Math.abs(amount),
      uncertain = true;
    const explicit = line.match(
      /^(.*?)\s+(\d+(?:\.\d+)?)\s*[x×@]\s*([\d,]+(?:\.\d{1,2})?)(?:\s+([\d,]+(?:\.\d{1,2})?))?$/i,
    );
    const columns = line.match(
      /^(.*?)\s+(\d+(?:\.\d+)?)\s+([\d,]+(?:\.\d{1,2})?)\s+([\d,]+(?:\.\d{1,2})?)$/,
    );
    const leading = line.match(
      /^(\d+)\s+(.+?[a-z].*?)\s+([\d,]+(?:\.\d{1,2})?)\s+([\d,]+(?:\.\d{1,2})?)$/i,
    );
    if (explicit || columns) {
      const m = explicit || columns;
      name = m[1];
      quantity = Number(m[2]);
      unitPriceCents = toCents(m[3].replaceAll(",", ""));
      uncertain = !explicit;
    } else if (leading) {
      quantity = Number(leading[1]);
      name = leading[2];
      unitPriceCents = toCents(leading[3].replaceAll(",", ""));
    } else {
      name = line.slice(0, last.index).trim();
      const q = name.match(/^([1-9]\d*)\s+(.+)$/);
      if (q) {
        quantity = Number(q[1]);
        name = q[2];
        unitPriceCents = Math.round(Math.abs(amount) / quantity);
      }
    }
    name = (name || "").replace(/[.\-:]+$/, "").trim();
    if (
      !/[a-z]/i.test(name) ||
      name.length < 2 ||
      amount < 0 ||
      quantity <= 0 ||
      quantity > 10000
    ) {
      warnings.push(`Review this line: ${raw}`);
      continue;
    }
    const lineTotal =
      explicit && !explicit[4]
        ? Math.round(quantity * unitPriceCents)
        : Math.abs(amount);
    items.push({
      id: id(),
      name,
      quantity,
      unitPriceCents,
      lineTotalCents:
        lineTotal === Math.round(quantity * unitPriceCents) ? null : lineTotal,
      eligible: true,
      allocations: [],
      uncertain,
    });
  }
  if (!items.length)
    warnings.push(
      "No food items were recognized. Add them manually or try a clearer photo.",
    );
  if (paymentOptions.length === 2)
    return {
      title,
      items,
      charges,
      receiptTotalCents: null,
      paymentOptions,
      warnings: [
        ...warnings,
        "Choose the amount actually paid. Verify quantities and prices.",
      ],
    };
  if (receiptTotalCents == null)
    warnings.push(
      "No final total found. Review the items and enter tax; we’ll calculate the total.",
    );
  return { title, items, charges, receiptTotalCents, warnings };
}

// A single cost column with a percentage card promotion above the tax footer.
// Require independent arithmetic agreement before preferring the enhanced read.
export function reconcileOCR(original, enhanced) {
  const alternatives =
    dualTotals([original, enhanced]) ||
    inclusiveRows([enhanced, original]) ||
    retailRows([original, enhanced]) ||
    unitRows([original, enhanced]);
  if (alternatives) return alternatives;
  const charge = original.match(/credit\s*card\D{0,8}([\d,]+\.\d{2})/i);
  const promotion = enhanced.match(
    /^(.*?(\d+(?:\.\d+)?)%[^\n]*?card[^\d\n]*([\d,]+\.\d{2})).*$/im,
  );
  const tax = enhanced.match(/\btax\D{0,6}([\d,]+\.\d{2})/i);
  const net = enhanced.match(/net\s*total\D{0,6}([\d,]+\.\d{2})/i);
  if (!charge || !promotion || !tax || !net) return original;
  const cents = (s) => toCents(s.replaceAll(",", ""));
  const rate = Number(promotion[2]),
    discount = cents(promotion[3]);
  if (
    rate <= 0 ||
    rate > 100 ||
    cents(net[1]) + cents(tax[1]) !== cents(charge[1])
  )
    return original;
  const rows = [];
  let sum = 0;
  for (const line of enhanced.slice(0, promotion.index).split("\n")) {
    const row = line.match(
      /([a-z][a-z .'-]*(?:\d+ [a-z .'-]+)?)\s+([\d,]+\.\d{2})[^\d]*$/i,
    );
    if (!row || (!cents(row[2]) && /topping|removed|without/i.test(row[1])))
      continue;
    rows.push("1 " + row[1].trim() + " " + row[2]);
    sum += cents(row[2]);
  }
  if (
    sum - discount !== cents(net[1]) ||
    Math.round((sum * rate) / 100) !== discount
  )
    return original;
  return [
    ...rows,
    "Discount " + rate + "% " + promotion[3],
    "Tax " + tax[1],
    "Total " + charge[1],
  ].join("\n");
}

// Reconcile two independent reads of a Qty / Rate / Amount slip. Keep each
// printed tax paired with the total it explains. Never infer a method of payment.
function dualTotals(reads) {
  const number = (s) => Number(s.replace(/[,.](?=\d{3}$)/, ""));
  const rows = new Map(),
    totals = [new Set(), new Set()],
    taxes = [new Set(), new Set()];
  const discounts = new Set(),
    fees = new Set(),
    rates = [new Set(), new Set()];
  for (const text of reads) {
    const counts = new Map();
    for (const line of text.split("\n")) {
      const pair = line.match(
        /c[c oe]\s*total\s*:\s*([\d,.]+)\s+net amount\s*:\s*([\d,.]+)/i,
      );
      const gst = line.match(
        /gst\s*\([^)]*\)\s*:\s*([\d,.]+)\s+gst\s*\([^)]*\)\s*:\s*([\d,.]+)/i,
      );
      const percentages = [...line.matchAll(/gst\s*\(([^)]*)\)/gi)];
      for (const i of [0, 1]) {
        if (gst && percentages.length === 2) {
          const rate = Number(percentages[i][1].replace("%", ""));
          if (rate > 0 && rate <= 100) rates[i].add(rate);
        }
        if (pair) totals[i].add(number(pair[i + 1]));
        if (gst) taxes[i].add(number(gst[i + 1]));
      }
      const dis = line.match(/\b(?:dis|lis|discount).*?%.*?:\s*([\d,.]+)/i);
      const fee = line.match(/pos fee\s*:?\s*([\d,.]+)/i);
      if (dis) discounts.add(number(dis[1]));
      if (fee) fees.add(number(fee[1]));
      const row = line
        .trim()
        .match(/^([a-z][a-z. ]+?)\s+(\d+)\s+([\d,]+)\s+([\d,]+)$/i);
      if (!row || !number(row[4]) || !number(row[2])) continue;
      const key = row[1].toLowerCase() + ":" + row[4];
      counts.set(key, (counts.get(key) || 0) + 1);
      const id = key + ":" + counts.get(key);
      if (!rows.has(id) || number(row[2]) * number(row[3]) === number(row[4]))
        rows.set(id, row);
    }
  }
  const lines = [...rows.values()];
  const base = lines.reduce((s, row) => s + number(row[4]), 0);
  for (const d of discounts)
    for (const f of fees) {
      const amounts = taxes.map((set, i) =>
        [...set].find((t) => totals[i].has(base - d + f + t)),
      );
      if (!base || amounts.every((t) => t == null)) continue;
      for (const i of [0, 1]) {
        if (amounts[i] != null) continue;
        for (const rate of rates[i]) {
          const tax = Math.round((base * rate) / 100);
          if (totals[i].has(base - d + f + tax)) {
            amounts[i] = tax;
            break;
          }
        }
      }
      if (amounts.some((t) => t == null)) continue;
      return [
        ...lines.map((r) => r[0]),
        "Discount " + d,
        "Service fee " + f,
        ...amounts.map(
          (t, i) =>
            (i ? "Cash" : "Card") +
            " tax " +
            t +
            " total " +
            (base - d + f + t),
        ),
      ].join("\n");
    }
}

// Some restaurants print a gross price in the last column, including delivery.
// Accept this interpretation only if the entire column matches the inclusive total.
function inclusiveRows(reads) {
  const combined = reads.join("\n");
  const match = combined.match(/amount inc\.? sales tax\s+(\d+)\b(?![.\d])/i);
  if (!match || !/amount exc/i.test(combined)) return;
  const total = Number(match[1]);
  for (const text of reads) {
    const rows = [];
    for (const line of text.split(/amount inc/i)[0].split("\n")) {
      const m = line.trim().match(/^([^\d]*[a-z][^\d]*?)\s*([\d )|{]+)$/i);
      if (!m) continue;
      const nums = m[2].match(/\d+/g)?.map(Number);
      if (!nums || nums.length < 2) continue;
      if (
        nums.length === 2 &&
        nums[0] === 1 &&
        rows.at(-1)?.price === nums[1] + rows.at(-1)?.tax
      )
        continue;
      const price = nums.at(-1);
      const label = m[1].replace(/[^a-z +]/gi, " ").trim();
      if (!price || label.length < 3) continue;
      rows.push({ label, price, tax: nums.at(-2) });
    }
    if (rows.length < 2 || rows.reduce((s, r) => s + r.price, 0) !== total)
      continue;
    return [
      ...rows.map(
        (r) =>
          (/del.*charges/i.test(r.label) ? "Delivery" : "1 " + r.label) +
          " " +
          r.price,
      ),
      "Tax 0",
      "Total " + total,
      "Tax included in item prices",
    ].join("\n");
  }
}

// Retail slips often put descriptions and zero-GST price rows on separate lines.
function retailRows(reads) {
  const all = reads.join("\n");
  const gross = all.match(/total amount\s*:\s*([\d,]+\.\d\d)/i);
  const payable = all.match(/payable\s*:\s*([\d,]+\.\d\d)/i);
  const fee = all.match(/service fee\s*:\s*(\d+\.\d\d)/i);
  const count = all.match(/total qty\s*:\s*(\d+)/i);
  if (!gross || !payable || !fee || !count || !/sales tax:?\s+0\.00/i.test(all))
    return;
  const values = reads.map((t) => t.split(/total qty/i)[0].split("\n"));
  for (const lines of values) {
    const rows = [];
    for (const [i, l] of lines.entries()) {
      const m = l.match(
        /([\d.]+)\s+(\d+|\S)\s+0\.00\s*\(0%\)\s*([\d,]+(?:\.\d\d)?)/,
      );
      if (!m) continue;
      const name = lines[i - 1]?.match(/[a-z][a-z 0-9().'-]+/i)?.[0]?.trim();
      let total = toCents(m[3].replaceAll(",", ""));
      if (!m[3].includes(".")) {
        const candidates = [
          ...all.matchAll(/0[.]00\s*[(]0%[)]\s+([\d,]+[.]\d\d)/g),
        ];
        const other = candidates.find(
          (x) => x[1].replace(/[.,]/g, "") === m[3],
        );
        if (other) total = toCents(other[1].replaceAll(",", ""));
      }
      const qty = Number(m[2]) || total / toCents(m[1]);
      if (!name || !Number.isInteger(qty) || qty < 1 || qty > 10000) continue;
      rows.push({ name, qty, total });
    }
    if (
      rows.reduce((n, r) => n + r.qty, 0) !== Number(count[1]) ||
      rows.reduce((n, r) => n + r.total, 0) !==
        toCents(gross[1].replaceAll(",", ""))
    )
      continue;
    return [
      ...rows.map(
        (r) => r.qty + " " + r.name.trim() + " " + (r.total / 100).toFixed(2),
      ),
      "Tax 0",
      "Service fee " + fee[1],
      "Total " + payable[1],
    ].join("\n");
  }
}

// Cross-check inline unit prices against independently read totals.
function unitRows(reads) {
  const all = reads.join("\n");
  const tax = all.match(/sales tax\s+[\d.]+%\s+(\d+\.\d\d)/i);
  const fee = all.match(/service fee\s+(\d+\.\d\d)/i);
  const final = all.match(/\btotal\s+([\d,]+\.\d\d)/i);
  if (!tax || !fee || !final) return;
  for (const text of reads) {
    const rows = [];
    for (const line of text.split("\n")) {
      const m = line.match(/(.*?)R[a-z]?\.\s*([\d,]+\.\d\d)\s+([\d,]+\.\d\d)/i);
      if (!m) continue;
      const prefix = m[1].trim().replace(/\s*[@\d]?$/, "");
      const name = prefix.replace(/^.*?\b\d+\s+/, "").trim();
      const qty = Number(prefix.match(/\b(\d+)\s+/)?.[1]) || 1;
      const price = toCents(m[2].replaceAll(",", "")),
        amount = toCents(m[3].replaceAll(",", ""));
      if (!name || !price || !amount) continue;
      rows.push({ name, qty, total: qty > 1 ? qty * price : amount });
    }
    if (
      rows.length &&
      rows.reduce((n, r) => n + r.total, 0) +
        toCents(tax[1]) +
        toCents(fee[1]) ===
        toCents(final[1].replaceAll(",", ""))
    )
      return [
        ...rows.map(
          (r) => r.qty + " " + r.name + " " + (r.total / 100).toFixed(2),
        ),
        "Tax " + tax[1],
        "Service fee " + fee[1],
        "Total " + final[1],
      ].join("\n");
  }
}
