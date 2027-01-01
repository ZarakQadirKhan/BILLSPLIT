import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {
  verifyReceipt,
  receiptRounding,
  checkTaxBasis,
  receiptHints,
  mealGroups,
} from "../shared/receipt-checks.js";
import { calculate, newBill } from "../shared/calculations.js";
import { scannedPart } from "../shared/receipt-groups.js";
import { createOpenAIReceiptScanner } from "../server/openai-receipt.js";
import { receiptSchema } from "../shared/receipt-schema.js";
import { parseReceipt, reconcileOCR } from "../shared/parser.js";

import { layoutGuide, locateRows, parseLayout } from "../server/receipt-layout.js";
import { layoutViews, rowViews } from "../server/receipt-images.js";

function scan(
  prices,
  discountCents,
  taxCents,
  receiptTotalCents,
  serviceCents = 0,
) {
  const charges = Object.fromEntries(
    Object.keys(receiptSchema.properties.charges.properties).map((k) => [
      k,
      null,
    ]),
  );
  return {
    title: "Receipt",
    warnings: [],
    paymentOptions: [],
    receiptTotalCents,
    charges: { ...charges, discountCents, taxCents, serviceCents },
    items: prices.map((price, i) => ({
      name: "Item " + i,
      quantity: 1,
      unitPriceCents: price,
      lineTotalCents: null,
      eligible: true,
      uncertain: false,
      shareLabel: null,
    })),
  };
}
const brim = scan(
  [
    875, 995, 360, 50, 0, 395, 360, 50, 0, 1245, 360, 50, 0, 795, 360, 50, 70,
    99, 99,
  ].map((n) => n * 100),
  248520,
  18639,
  391419,
);
brim.charges.discountRate = 40;
test("Brim repeated add-ons, two dips, tax after card promotion and manual missing dip", () => {
  const {
    results: [r],
    issues,
  } = verifyReceipt(brim);
  assert.deepEqual(
    [r.subtotal, r.discount, r.tax, r.total, r.receiptDifference],
    [621300, 248520, 18639, 391419, 0],
  );
  assert.deepEqual(issues, []);
  const b = {
    ...newBill("a"),
    ...scannedPart(brim, 0),
    items: brim.items.slice(0, -1),
    receiptTotalCents: 372780,
  };
  b.tax.confirmed = true;
  b.discount.type = "percent";
  const before = calculate(b);
  assert.equal(before.receiptDifference, -12699);
  const hints = receiptHints(b, before, 248520);
  assert.match(hints[0], /99.00 missing/);
  assert.match(hints[1], /3,914.19/);
  assert.equal(b.adjustmentCents, 0);
});
test("private OCR preserves both dips only when printed arithmetic agrees", () => {
  const photo = "Credit Card 3,914.19";
  const lines =
    "Meal 6,015.00\nDip 99.00\nDip 99.00\n40% World Card 2,485.20\nNet Total: 3,727.80\nFBR Tax: 186.39";
  const parsed = parseReceipt(reconcileOCR(photo, lines));
  assert.equal(parsed.items.length, 3);
  assert.equal(parsed.receiptTotalCents, 391419);
  assert.equal(reconcileOCR(photo, lines.replace("Dip 99.00", "")), photo);
});
test("both Sumo receipts preserve alternative totals and exact printed discount", () => {
  for (const [items, d, t, totals] of [
    [[825, 550, 3400, 1300, 7000, 3000], 4823, [1286, 2572], [12539, 13825]],
    [[8000], 1200, [640, 1280], [7441, 8081]],
  ]) {
    const receipt = scan(
      items.map((n) => n * 100),
      d * 100,
      null,
      null,
      100,
    );
    receipt.paymentOptions = t.map((tax, i) => ({
      label: i ? "Cash" : "Card",
      taxCents: tax * 100,
      receiptTotalCents: totals[i] * 100,
    }));
    assert.equal(scannedPart(receipt, 0).receiptTotalCents, null);
    const { results, issues } = verifyReceipt(receipt);
    assert.deepEqual(issues, []);
    assert.deepEqual(
      results.map((r) => r.total),
      totals.map((n) => 100 * n),
    );
  }
});
test("pharmacy rounding is flagged without silent adjustment, baked, dahlia and inclusive delivery", () => {
  const pharmacy = scan(
    [7323, 28000, 36798, 29700, 1000],
    null,
    0,
    102900,
    100,
  );
  assert.equal(verifyReceipt(pharmacy).results[0].receiptDifference, -21);
  const baked = scan([249000, 67000], 132720, 15800, 199080, 100);
  const dahlia = scan(
    [229500, 459000, 229500, 129500, 39000, 19500, 19500],
    null,
    56275,
    1181875,
    100,
  );
  const delivery = scan([42200, 36200, 2600, 90500], null, 28500, 206000);
  delivery.charges.deliveryCents = 6000;
  assert.equal(verifyReceipt(baked).results[0].receiptDifference, -100);
  for (const r of [dahlia, delivery])
    assert.deepEqual(verifyReceipt(r).issues, []);
});
test("group suggestion never overwrites assignments or crosses receipt boundaries", () => {
  const items = ["Wrap", "Make it a Meal", "Masala Fries", "Sprite", "Dip"].map(
    (name, id) => ({
      name,
      id,
      quantity: 1,
      unitPriceCents: 100,
      allocations: [],
    }),
  );
  assert.equal(mealGroups(items).get(0).length, 4);
  items[2].allocations.push({ personId: "a", quantity: 1 });
  assert.equal(mealGroups(items).size, 0);
  items[1].receiptIndex = 1;
  assert.equal(mealGroups(items).size, 0);
});
test("independent photo reads and conditional investigation recover a missing repeated row", async () => {
  const image = await sharp({
    create: { width: 160, height: 200, channels: 3, background: "white" },
  })
    .png()
    .toBuffer();
  const db = {
    rateLimit: async () => ({ count: 1 }),
    one: async () => null,
    reserveScanBudget: async () => true,
    settleScanBudget: async () => {},
  };
  for (const missing of [true, false]) {
    const calls = [];
    const scanner = createOpenAIReceiptScanner(db, {
      key: "mock",
      fetch: async (url, init) => {
        if (url.endsWith("input_tokens"))
          return Response.json({ input_tokens: 500 });
        const body = JSON.parse(init.body);
        calls.push(
          body.input[0].content.filter((p) => p.type === "input_image").length,
        );
        const receipt =
          missing && body.model !== "gpt-6-sol"
            ? { ...brim, items: brim.items.slice(0, -1) }
            : brim;
        const text = body.text ? JSON.stringify(receipt) : "| Item | Qty |";
        return Response.json({
          status: "completed",
          output: [
            { type: "message", content: [{ type: "output_text", text }] },
          ],
        });
      },
    });
    const r = await scanner(image, "image/png", "test");
    assert.equal(r.receipt.items.length, 19);
    assert.deepEqual(calls.sort(), missing ? [0, 1, 1, 2, 2, 3] : [0, 1, 1, 2, 2]);
  }
});

test("whole rupee rounding needs confirmation and never hides an unresolved price", () => {
  const pharmacy = scan(
    [7323, 28000, 36798, 29700, 1000],
    null,
    0,
    102900,
    100,
  );
  pharmacy.items[0].uncertain = true;
  assert.deepEqual(verifyReceipt(pharmacy).investigations, []);
  const bill = {
    ...newBill("a"),
    ...scannedPart(pharmacy, 0),
    items: pharmacy.items,
  };
  bill.tax.confirmed = true;
  const patch = receiptRounding(bill, calculate(bill));
  assert.equal(patch.adjustmentCents, -21);
  assert.equal(calculate({ ...bill, ...patch }).receiptDifference, 0);
  assert.equal(bill.adjustmentCents, 0);
  bill.items[0].priceMissing = true;
  assert.equal(receiptRounding(bill, calculate(bill)), null);
  assert.ok(verifyReceipt(pharmacy).investigations.length);
});
test("free items stay in review, unexplained differences still need a second look", () => {
  const r = scan([0, 50000], null, 0, 50000);
  Object.assign(r.items[0], {
    name: "Welcome Drink",
    priceMissing: true,
    uncertain: true,
  });
  assert.ok(verifyReceipt(r).issues.length);
  assert.deepEqual(verifyReceipt(r).investigations, []);
  r.receiptTotalCents = 59900;
  assert.ok(verifyReceipt(r).investigations.length);
  assert.deepEqual(
    verifyReceipt(scan([249000, 67000], 132720, 15800, 199080, 100))
      .investigations,
    [],
  );
});
test("tax basis follows unique arithmetic evidence for Brim and alternative payments", () => {
  const r = structuredClone(brim);
  r.charges.taxBasis = "before";
  assert.match(checkTaxBasis(r).warnings.join(" "), /inconclusive/);
  const table = "| NET TOTAL | 3,727.80 | | |\n| FBR TAX | 186.39 | | |";
  assert.equal(checkTaxBasis(r, table).charges.taxBasis, "after");
  assert.equal(checkTaxBasis(r).charges.taxCents, 18639);
  assert.equal(r.charges.taxBasis, "before");
  const s = scan([800000], 120000, null, null, 100);
  s.paymentOptions = [
    { taxCents: 64000, taxRate: 8, receiptTotalCents: 744100 },
    { taxCents: 128000, taxRate: 16, receiptTotalCents: 808100 },
  ];
  assert.deepEqual(
    checkTaxBasis(s).paymentOptions.map((o) => o.taxBasis),
    ["before", "before"],
  );
  const rateOnly = scan([100000], 20000, null, 85000);
  rateOnly.charges.taxRate = 5;
  assert.equal(checkTaxBasis(rateOnly).charges.taxBasis, "before");
  const ambiguous = scan([100000], 50000, 5000, 55000);
  assert.equal(checkTaxBasis(ambiguous).charges.taxBasis, null);
});

test('Dan Dan card discount, cash, signed rounding and follow-up receipts',async()=>{
  const {receiptChoices,paymentCharges,footerChanges}=await import('../shared/receipt-groups.js');
  const {normalizeReceipt}=await import('../shared/receipt-schema.js');
  const {draftSnapshot}=await import('../shared/bill-snapshot.js');
  const receipt=scan([2050000,1,1],null,null,null);
  receipt.roundingCents=-2;
  receipt.paymentOptions=[
    {label:'Card',taxCents:102500,taxRate:5,taxBasis:'before',discountCents:500000,discountRate:24.4,receiptTotalCents:1652500},
    {label:'Cash',taxCents:328000,taxRate:16,taxBasis:'before',discountCents:0,receiptTotalCents:2378000}
  ];
  const parsed=normalizeReceipt(receipt);
  assert.deepEqual(verifyReceipt(parsed).results.map(r=>r.receiptDifference),[0,0]);
  const bill=draftSnapshot({...newBill('a'),...scannedPart(parsed,0),items:parsed.items,
    receiptReview:{options:receiptChoices(parsed),selectedOption:null,needsTotal:false}});
  const [card,cash]=bill.receiptReview.options;
  for(const option of [card,cash,card]){
    Object.assign(bill,paymentCharges(option));
    assert.equal(calculate(bill).total,option.receiptTotalCents);
  }
  const patch=footerChanges({...parsed,items:[]});
  assert.equal(patch.items,undefined);
  assert.equal(patch.adjustmentCents,-2);
  assert.equal(patch.receiptReview.options[0].discountCents,500000);
  assert.throws(()=>normalizeReceipt({...receipt,roundingCents:-500000}));
  assert.equal(paymentCharges({...cash,roundingCents:2}).adjustmentCents,2);
});

test('cropped scans skip full investigation and only accept matching independent price reads',async()=>{
  const image=await sharp({create:{width:160,height:240,channels:3,background:'white'}}).png().toBuffer();
  const db={rateLimit:async()=>({count:1}),one:async()=>null,reserveScanBudget:async()=>true,settleScanBudget:async()=>{}};
  for(const scenario of ['cropped','agree','disagree','footer']){
    const receipt=scan([10000],null,0,null);
    receipt.cropped=true;
    if(scenario==='footer'){receipt.items=[];receipt.receiptTotalCents=10000;}
    if(['agree','disagree'].includes(scenario))receipt.items[0].unitPriceCents=null;
    const formats=[];
    const scanner=createOpenAIReceiptScanner(db,{key:'mock',fetch:async(url,init)=>{
      if(url.endsWith('input_tokens'))return Response.json({input_tokens:50});
      const format=JSON.parse(init.body).text?.format.name;
      if(format)formats.push(format);
      const price=scenario==='disagree'&&formats.filter(f=>f==='receipt_prices').length===2?36000:20000;
      const text=!format?'| Item | Qty |':JSON.stringify(format==='receipt_prices'?
        {rows:[{index:0,name:'Item 0',quantity:1,unitPriceCents:price,lineTotalCents:price}]}:receipt);
      return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]});
    }});
    const result=await scanner(image,'image/png','test',scenario==='footer');
    assert.equal(result.source,'openai');
    if(scenario==='footer'){assert.deepEqual(formats,['receipt_footer']);continue;}
    if(scenario==='cropped'){assert.deepEqual(formats,['receipt_layout','receipt']);continue;}
    assert.deepEqual(formats,['receipt_layout','receipt','receipt_prices','receipt_prices']);
    assert.equal(result.receipt.items[0].priceMissing,scenario==='disagree');
    if(scenario==='agree')assert.equal(result.receipt.items[0].unitPriceCents,20000);
  }
});

const beef = "T Beef Teppanyaki";
const sumoMap = {
  rotation: 0,
  columns: ["description", "quantity", "unit_price", "line_total"].map(
    (role, i) => ({ role, left: [0,470,540,700][i], right: [470,540,700,990][i] }),
  ),
  rows: [{ name: beef, kind: "item", top: 615, bottom: 655 }],
  summary: [
    { role: "discount", left: 500, right: 990, top: 730, bottom: 750 },
    { role: "card", left: 10, right: 490, top: 760, bottom: 860 },
    { role: "cash", left: 500, right: 990, top: 760, bottom: 860 },
  ],
};

test("layout rejects bad geometry and avoids guessing repeated row positions", async () => {
  const parse = overrides => parseLayout(JSON.stringify({...sumoMap, ...overrides}));
  assert.equal(parse({rotation: 45}), null);
  assert.equal(parse({rows: [{...sumoMap.rows[0], bottom: 1001}], summary: []}), null);
  const rows = [...sumoMap.rows, {...sumoMap.rows[0], top: 700, bottom: 720}];
  const map = parse({rotation: 90, rows});
  assert.ok(!layoutGuide(map).includes(beef));
  assert.equal(locateRows(map, rows.slice(0,1), [{index:0,name:beef}]), null);
  assert.deepEqual(locateRows(map, rows, [{index:1,name:beef}]), [rows[1]]);
  const photo = await sharp({create:{width:1000,height:500,channels:3,background:"white"}}).png().toBuffer();
  const {upright} = await layoutViews(photo,map);
  const [zoom] = await rowViews(upright, [rows[0]]);
  assert.equal((await sharp(zoom).metadata()).height,260);
});

test("Sumo layout guides the section readers and zoom, with an independent full read", async () => {
  const photo = await sharp({create:{width:500,height:1000,channels:3,background:"white"}}).png().toBuffer();
  const db = {rateLimit:async()=>({count:1}),one:async()=>null,reserveScanBudget:async()=>true,settleScanBudget:async()=>{}};
  const receipt = scan([400000],120000,null,null,100);
  Object.assign(receipt.items[0], {name:beef,quantity:2,lineTotalCents:800000,uncertain:true});
  receipt.paymentOptions = [64000,128000].map((taxCents,i)=>({
    label:i?"Cash":"Card",taxCents,taxRate:i?16:8,taxBasis:"before",receiptTotalCents:i?808100:744100
  }));
  const calls = [];
  const scanner = createOpenAIReceiptScanner(db,{key:"mock",fetch:async(url,init)=>{
    if(url.endsWith("input_tokens")) return Response.json({input_tokens:500});
    const body = JSON.parse(init.body);
    calls.push(body);
    const format = body.text?.format.name;
    const text = !format ? "| Item | Qty |" : JSON.stringify(
      format==="receipt_layout" ? sumoMap : format==="receipt_prices" ?
      {rows:[{index:0,name:beef,quantity:2,unitPriceCents:400000,lineTotalCents:800000}]} : receipt
    );
    return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text}]}]});
  }});
  const result = await scanner(photo,"image/png","test");
  assert.deepEqual(verifyReceipt(result.receipt).results.map(r=>r.total),[744100,808100]);
  const sections = calls.filter(c=>c.instructions.includes("Only output the"));
  assert.equal(sections.length,2);
  for(const c of sections) assert.match(c.instructions,/unit_price.*line_total.*card.*cash/);
  const height = async c => (await sharp(Buffer.from(c.input[0].content.at(-1).image_url.split(",")[1],"base64")).metadata()).height;
  const page = await height(calls.find(c=>c.text?.format.name==="receipt_layout"));
  const zoom = await height(calls.find(c=>c.text?.format.name==="receipt_prices"));
  assert.ok(zoom < page*0.3);
  receipt.paymentOptions = [];
  receipt.items[0].uncertain = false;
  const incomplete = await scanner(photo,"image/png","test");
  assert.match(incomplete.receipt.warnings.join(" "),/both cash and card/);
});

test("Sumo conflicts surface both a misread rate and a misread card amount", () => {
  const receipt = scan([82500,55000,340000,130000,700000,300000],482300,null,null,100);
  Object.assign(receipt.items[4], {name:"Sumo Sunset Roll",quantity:2,unitPriceCents:380000,lineTotalCents:700000});
  receipt.paymentOptions = [
    {label:"Card",taxCents:128600,receiptTotalCents:1263900},
    {label:"Cash",taxCents:257200,receiptTotalCents:1382500},
  ];
  const {issues,results} = verifyReceipt(receipt);
  assert.match(issues.join(" "),/Sunset Roll/);
  assert.equal(results[0].receiptDifference,10000);
});
