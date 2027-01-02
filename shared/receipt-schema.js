import { MAX_ROUNDING_CENTS } from "./receipt-review.js";
import { id } from "./calculations.js";

const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const text = (maxLength) => ({ type: "string", maxLength });
const amount = { type: ["integer", "null"], minimum: 0, maximum: 10000000000 };
const rate = { type: ["number", "null"], minimum: 0, maximum: 100 };
const rounding = {type:["integer","null"],minimum:-MAX_ROUNDING_CENTS,maximum:MAX_ROUNDING_CENTS};
const paymentOption = object({
  discountCents:amount, discountRate:rate, roundingCents:rounding,
  label: {...text(80),minLength:1}, taxCents:amount,taxRate:rate,
  taxBasis:{type:["string","null"],enum:["before","after",null]}, receiptTotalCents:amount,
});
export const receiptSchema = object({
  cropped:{type:"boolean"}, roundingCents:rounding,
  title: text(120),
  items: {
    type: "array",
    minItems: 1,
    maxItems: 200,
    items: object({
      shareLabel:{type:["string","null"],maxLength:90},
      name: { ...text(200), minLength: 1 },
      quantity: { type: "number", exclusiveMinimum: 0, maximum: 10000 },
      unitPriceCents: amount,
      lineTotalCents: amount,
      eligible: { type: "boolean" },
      uncertain: { type: "boolean" },
    }),
  },
  charges: object({
    discountCents: amount,
    discountRate: rate,
    eligibleCapCents: amount,
    maxDiscountCents: amount,
    taxCents: amount,
    taxRate: rate,
    taxBasis: { type: ["string", "null"], enum: ["before", "after", null] },
    deliveryCents: amount,
    serviceCents: amount,
    tipCents: amount,
  }),
  receiptTotalCents: amount,
  paymentOptions:{type:"array",maxItems:6,items:paymentOption},
  warnings: { type: "array", maxItems: 30, items: text(300) },
});

// Validate the same schema sent to Gemini. Never trust model output as bill data.
function check(value, schema, path = "receipt") {
  if (value === null && [].concat(schema.type).includes("null")) return;
  const type =
    schema.type instanceof Array
      ? schema.type.find((t) => t !== "null")
      : schema.type;
  if (schema.enum && !schema.enum.includes(value))
    throw Error(`Invalid receipt enum at ${path}`);
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error(`Invalid receipt object at ${path}`);
    if (Object.keys(value).some((k) => !Object.hasOwn(schema.properties, k)))
      throw Error("Unexpected receipt field");
    for (const key of schema.required)
      check(value[key], schema.properties[key], `${path}.${key}`);
  } else if (type === "array") {
    if (
      !Array.isArray(value) ||
      value.length < (schema.minItems || 0) ||
      value.length > schema.maxItems
    )
      throw Error(`Invalid receipt list at ${path}`);
    value.forEach((v) => check(v, schema.items, `${path}[]`));
  } else if (type === "string") {
    if (
      typeof value !== "string" ||
      value.length > schema.maxLength ||
      value.trim().length < (schema.minLength || 0)
    )
      throw Error(`Invalid receipt text at ${path}`);
  } else if (type === "boolean") {
    if (typeof value !== "boolean") throw Error(`Invalid receipt flag at ${path}`);
  } else if (
    !Number.isFinite(value) ||
    (type === "integer" && !Number.isSafeInteger(value)) ||
    value < (schema.minimum ?? -Infinity) ||
    value <= (schema.exclusiveMinimum ?? -Infinity) ||
    value > schema.maximum
  )
    throw Error(`Invalid receipt number at ${path}`);
}

export const footerSchema = {...receiptSchema,properties:{...receiptSchema.properties,
  items:{...receiptSchema.properties.items,minItems:0,maxItems:0}}};

export function normalizeReceipt(value,footerOnly=false) {
  // Older deployed clients/providers have no paymentOptions field.
  value={cropped:false,roundingCents:null,...value,items:value.items?.map(i=>({...i,shareLabel:i.shareLabel??null})),paymentOptions:(value.paymentOptions??[]).map(o=>({discountCents:null,discountRate:null,roundingCents:null,...o}))};
  check(value, footerOnly?footerSchema:receiptSchema);
  for(const option of value.paymentOptions)
    for(const key of ["discountCents","discountRate","roundingCents"])
      if(option[key]===null) delete option[key];
  const warnings = [...new Set(value.warnings)];
  const items = value.items.map((item) => {
    const priceMissing=item.unitPriceCents == null && item.lineTotalCents == null;
    const unitPriceCents =
      priceMissing ? 0 : item.unitPriceCents ?? Math.round(item.lineTotalCents / item.quantity);
    check(unitPriceCents, amount);
    if (
      item.lineTotalCents != null &&
      item.lineTotalCents !== Math.round(item.quantity * unitPriceCents)
    )
      warnings.push(
        `Check ${item.name}: printed line total differs from quantity × price.`,
      );
    return { ...item, id: id(), unitPriceCents, priceMissing, allocations: [] };
  });
  if (value.receiptTotalCents == null && !value.paymentOptions.length && !value.cropped)
    warnings.push(
      "No final total found. Review the items and enter tax; we’ll calculate the total.",
    );
  if (
    value.charges.taxCents == null &&
    value.charges.taxRate != null &&
    value.charges.taxBasis == null
  )
    warnings.push("Check whether tax applies before or after the discount.");
  return { ...value, items, warnings: [...new Set(warnings)].slice(0, 30) };
}

// A printed diner label must belong to the purchased row. Ignore receipt headers,
// staff names and text that merely resembles a profile name.
export function printedDiner(item,title){
  const match=/^(?:for|diner|ordered by)\s*:\s*([\p{L}][\p{L}\p{M} .’'-]{0,59})$/iu.exec(item.shareLabel?.trim()||'');
  const name=match?.[1].trim();
  if(!name||[title,item.name,'me','i','main','maine'].some(v=>v?.trim().toLowerCase()===name.toLowerCase()))return null;
  return name;
}
