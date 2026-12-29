import { calculate, newBill, money } from "./calculations.js";
import { scannedPart, receiptChoices, paymentCharges } from "./receipt-groups.js";

// Only offer the exact difference to the nearest whole rupee. Other
// discrepancies and unresolved prices still need a manual review.
export function receiptRounding(bill, result) {
  const delta = result.receiptDifference;
  if (
    !delta ||
    result.taxMissing ||
    bill.adjustmentCents ||
    !bill.receiptTotalCents ||
    bill.items.some((i) => i.priceMissing) ||
    Math.abs(delta) > 50 ||
    bill.receiptTotalCents % 100 !== 0 ||
    delta === -bill.serviceCents ||
    delta === -result.tax
  )
    return null;
  return {
    adjustmentCents: delta,
    adjustmentReason: "Confirmed receipt rounding",
  };
}

// A printed amount remains authoritative. If no rate was printed, only use
// a unique whole-percent match as a basis hint on a reconciled receipt.
export function checkTaxBasis(receipt, transcription = "") {
  const netLine = transcription.match(
    /\bnet\s+total\b[ |:.-]*(?:(?:PKR|Rs\.?)\s*)?([\d,]+(?:\.\d{1,2})?)[^\n]*\n[^\n]*\btax\b/i,
  );
  const printedNet = netLine
    ? Math.round(Number(netLine[1].replaceAll(",", "")) * 100)
    : null;
  const { results } = verifyReceipt(receipt);
  const warnings = [...(receipt.warnings || [])];
  function check(c, index) {
    const r = results[index];
    if (!r.discount || receipt.items.some((i) => i.priceMissing)) return c;
    const total =
      c === receipt.charges ? receipt.receiptTotalCents : c.receiptTotalCents;
    const impliedTax =
      total == null ? null : total - (r.subtotal - r.discount + r.fees);
    const tax = c.taxCents ?? (c.taxRate ? impliedTax : null);
    if (!(tax > 0) || (c.taxCents != null && r.receiptDifference)) return c;
    const bases = [
      ["before", r.subtotal],
      ["after", r.subtotal - r.discount],
    ];
    const matches = bases.filter(([, base]) => {
      if (base <= 0) return false;
      const rate = c.taxRate ?? Math.round((100 * tax) / base);
      return rate > 0 && rate <= 100 && Math.round((base * rate) / 100) === tax;
    });
    if (
      matches.length === 2 &&
      !c.taxRate &&
      printedNet === r.subtotal - r.discount &&
      total === printedNet + tax
    ) {
      warnings.push(
        "Tax follows the discounted net total. Both bases are possible. Check the suggested after-discount basis.",
      );
      return { ...c, taxBasis: "after" };
    }
    if (matches.length !== 1) {
      if (!c.taxRate || matches.length === 2)
        warnings.push(
          "Check whether tax applies before or after discount. The amounts alone are inconclusive.",
        );
      if (!matches.length && c.taxRate)
        warnings.push(
          "Printed tax does not match the rate before or after discount. Check the taxable items and fees.",
        );
      return c;
    }
    const taxBasis = matches[0][0];
    if (c.taxBasis !== taxBasis && (c.taxBasis || !c.taxRate))
      warnings.push(
        (c.label ? c.label + " · " : "") +
          "Tax appears to apply " +
          taxBasis +
          " discount. Check the basis before splitting.",
      );
    return { ...c, taxBasis };
  }
  const selected =
    receipt.paymentOptions?.length > 1
      ? { paymentOptions: receipt.paymentOptions.map(check) }
      : { charges: check(receipt.charges, 0) };
  return {
    ...receipt,
    ...selected,
    warnings: [...new Set(warnings)].slice(-30),
  };
}

// Printed values are evidence only. Never balance the bill by changing an item.
export function receiptHints(bill, result, printedDiscount) {
  if(bill.items.some(i=>i.priceMissing)) return [];
  const hints = [];
  const d = bill.discount;
  let net = result.subtotal - result.discount;
  if (
    d.type === "percent" &&
    d.rate > 0 &&
    printedDiscount > 0 &&
    d.eligibleCapCents == null &&
    d.maxDiscountCents == null &&
    result.eligibleSubtotal === result.subtotal &&
    Math.abs(printedDiscount - result.discount) > 50
  ) {
    const expected = Math.round((printedDiscount * 100) / d.rate);
    const gap = expected - result.subtotal;
    hints.push(
      `The printed discount suggests ${money(expected)} of items. Check for ${money(Math.abs(gap))} ${gap > 0 ? "missing" : "extra"}, or a discount cap.`,
    );
    net = expected - printedDiscount;
  }
  const diff = result.receiptDifference;
  if (
    !result.taxMissing &&
    result.tax &&
    bill.receiptTotalCents === net + result.fees
  )
    hints.push(
      `This looks like the pre-tax net amount. Check the amount paid including ${money(result.tax)} tax (${money(net + result.fees + result.tax)}).`,
    );
  else if (diff && diff === -result.tax)
    hints.push(
      "Check whether prices already include tax or the entered total excludes it.",
    );
  if (diff && diff === -bill.serviceCents)
    hints.push(
      "The difference equals the service fee. Check if it is already included in the amount paid.",
    );
  if (receiptRounding(bill, result))
    hints.push(
      "Possible whole-rupee rounding. Verify the payable amount before adjusting.",
    );
  if (diff && !result.taxMissing && !hints.length) {
    const item = bill.items.find((i) => i.unitPriceCents === Math.abs(diff));
    if (item)
      hints.push(`The difference equals one ${item.name}. Check its quantity.`);
    else
      hints.push(
        "Check repeated items, POS fees, discount eligibility and the amount actually paid.",
      );
  }
  return hints;
}

export function verifyReceipt(receipt) {
  const part = scannedPart(receipt, 0);
  const issues = [],
    investigations = [];
  const report = (message, investigate = true) => {
    issues.push(message);
    if (investigate) investigations.push(message);
  };
  for (const i of receipt.items) {
    const conflict =
      i.lineTotalCents != null &&
      Math.round(i.unitPriceCents * i.quantity) !== i.lineTotalCents;
    const complimentary =
      /\b(complimentary|welcome drink|free)\b/i.test(i.name) &&
      !i.unitPriceCents &&
      !i.lineTotalCents;
    if (i.priceMissing || i.uncertain || conflict)
      report(
        "Check quantity and price for " + i.name,
        conflict || (!!i.priceMissing && !complimentary),
      );
  }
  const choices =
    receipt.paymentOptions.length > 1 ? receiptChoices(receipt) : [null];
  const results = choices.map((option) => {
    const c = option ?? receipt.charges;
    const bill = {
      ...newBill("review"),
      ...part,
      ...(option ? paymentCharges(option) : {}),
      items: receipt.items,
      receiptTotalCents: option
        ? option.receiptTotalCents
        : part.receiptTotalCents,
      tax: {
        confirmed: true,
        type: c.taxCents == null ? "percent" : "fixed",
        rate: c.taxRate ?? 0,
        amountCents: c.taxCents ?? 0,
        basis: c.taxBasis || "after",
      },
    };
    const r = calculate(bill);
    if (bill.receiptTotalCents == null) report("Final charged amount unclear", !receipt.cropped);
    if (receiptRounding(bill, r))
      report(
        "Possible whole-rupee rounding. Confirm the printed payable amount.",
        false,
      );
    else if (
      r.receiptDifference &&
      r.receiptDifference === -bill.serviceCents &&
      bill.serviceCents <= 100
    )
      report("Check whether the small POS fee is already included.", false);
    else if (r.receiptDifference)
      report(
        `${option?.label || "Receipt"} printed minus calculated: ${money(r.receiptDifference)}. Check rows, discounts, fees and tax.`,
      );
    return r;
  });
  const d = part.discount;
  if (
    d.rate &&
    d.type === "fixed" &&
    !d.maxDiscountCents &&
    Math.abs(
      Math.round((results[0].eligibleBase * d.rate) / 100) - d.amountCents,
    ) > 50
  )
    report(
      "Printed percentage and discount amount disagree. Check duplicate rows and caps.",
    );
  return {
    results,
    issues: [...new Set(issues)],
    investigations: [...new Set(investigations)],
  };
}

export function mealGroups(items) {
  const groups = new Map();
  for (let index = 1; index < items.length; index++) {
    const upgrade = items[index],
      main = items[index - 1];
    if (
      !/^make\s*it\s*a\s*meal\b/i.test(upgrade.name) ||
      main.quantity !== 1 ||
      main.receiptIndex !== upgrade.receiptIndex ||
      !main.unitPriceCents
    )
      continue;
    const group = [main, upgrade];
    for (const addon of items.slice(index + 1, index + 3)) {
      if (
        addon.receiptIndex !== main.receiptIndex ||
        !/\b(fries|water|sprite|cola|pepsi|ice[dt]? tea)\b/i.test(addon.name)
      )
        break;
      group.push(addon);
    }
    if (
      group.every(
        (i) => i.quantity === 1 && !i.allocations.length && !i.priceMissing,
      )
    )
      groups.set(main.id, group);
  }
  return groups;
}
