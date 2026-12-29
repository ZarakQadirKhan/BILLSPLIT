// Offline image smoke test. No provider calls or persistence of receipt contents.
import sharp from "sharp";
import { createWorker } from "tesseract.js";
import { paperBounds, enhancePaper } from "../shared/paper.js";
import { parseReceipt, reconcileOCR } from "../shared/parser.js";
import { scannedPart } from "../shared/receipt-groups.js";
import { calculate, newBill } from "../shared/calculations.js";
const worker = await createWorker("eng", 1, {
  langPath: "node_modules/@tesseract.js-data/eng/4.0.0_best_int",
  cacheMethod: "none",
});
try {
  for (const [index, file] of process.argv.slice(2).entries()) {
    const { width, height } = await sharp(file).metadata();
    const {
      data,
      info: { width: w, height: h },
    } = await sharp(file)
      .rotate(width > height ? 90 : 0)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const [a, bx] = paperBounds(data, w, h);
    enhancePaper(data, w, h);
    const image = await sharp(data, {
      raw: { width: w, height: h, channels: 4 },
    })
      .extract({ left: a, top: 0, width: bx - a, height: h })
      .png()
      .toBuffer();
    const {
      data: { text },
    } = await worker.recognize(image);
    const original = await worker.recognize(
      width > height ? await sharp(file).rotate(90).png().toBuffer() : file,
    );
    const parsed = parseReceipt(reconcileOCR(original.data.text, text));
    const b = {
      ...newBill("test"),
      ...scannedPart(parsed, 0),
      items: parsed.items,
    };
    b.tax.confirmed = true;
    const r = calculate(b);
    const expected = process.env.EXPECTED_PAISA?.split(",")[index];
    if (
      expected &&
      (r.total !== Number(expected) || b.receiptTotalCents !== Number(expected))
    )
      process.exitCode = 1;
    console.log(
      index,
      r.subtotal,
      r.total,
      b.receiptTotalCents,
      parsed.paymentOptions?.map((o) => o.receiptTotalCents),
    );
  }
} finally {
  await worker.terminate();
}
