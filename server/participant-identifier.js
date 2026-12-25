// Resolve only person slots already extracted from the expense. Directory hints
// and the optional second transcript can never introduce another participant.
import { resolveParticipant, CREATE_GUEST } from "../shared/guests.js";
import { activeGuests, guestProfile } from "./guests.js";

export const normalizeName = (value) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u064b-\u065f\u0670\u0640]/g, "")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .trim()
    .replace(/\s+/g, " ");

const variants = [
  "emaan iman imaan eman ایمان",
  "umaima omaima umaimah omaimah امیمہ",
  "aleeshay alishay aleeshai alishai علیشے",
  "fatima fatma fatimah فاطمہ",
  "hamza hamzah حمزہ",
  "saad sad سعد",
  "kamran کامران",
  "ahmad ahmed احمد",
  "ali علی",
  "zarak زرک",
  "ayesha aisha عائشہ",
  "sara sarah سارہ",
  "hassan hasan حسن",
  "usman osman عثمان",
  "muhammad mohammed mohammad محمد",
];
const dictionary = new Map(
  variants.flatMap((group) =>
    group.split(" ").map((word) => [word, group.split(" ")[0]]),
  ),
);
function pronunciation(name) {
  return name
    .split(" ")
    .map(
      (word) =>
        dictionary.get(word) ??
        word
          .replace(/ph/g, "f")
          .replace(/ee/g, "i")
          .replace(/oo/g, "u")
          .replace(/aa/g, "a")
          .replace(/([a-z])\1/g, "$1"),
    )
    .join(" ");
}
const self = new Set(["@self", "i", "me", "main", "maine", "میں", "میں نے"]);
const first = (name) => name.split(" ")[0];

export async function directory(db, owner, selected = [], existing = []) {
  const contacts = await db.many("contacts", { owner_id: owner });
  const ids = [owner, ...existing, ...contacts.map((c) => c.person_id)];
  const users = await db.many(
    "users",
    { id: { $in: ids }, $or: [{ claimed: true }, { id: { $in: existing } }] },
    { projection: { id: 1, name: 1, username: 1, claimed: 1, _id: 0 } },
  );
  const guests = await db.many("guests", {
    owner_id: owner,
    $or: [activeGuests, { id: { $in: existing } }],
  });
  const preferred = new Set(selected);
  return [...users, ...guests.map(guestProfile)].sort(
    (a, b) => Number(preferred.has(b.id)) - Number(preferred.has(a.id)),
  );
}

export async function rememberName(db, owner, heard, target, people) {
  if (typeof heard !== "string" || typeof target !== "string") return false;
  const name = normalizeName(heard);
  if (
    !/^[\p{L}][\p{L} '.-]{1,59}$/u.test(name) ||
    self.has(name) ||
    !people.some((p) => p.id === target)
  )
    return false;
  // Never train a global preference for an exact name shared by two people.
  if (
    people.some((p) =>
      [p.name, p.username].some((v) => v && normalizeName(v) === name),
    )
  )
    return false;
  const id = JSON.stringify([owner, name]);
  await db.update(
    "participant_aliases",
    { id },
    { $set: { owner, name, target } },
    { upsert: true },
  );
  return true;
}

function personSlots(patch) {
  if (Object.hasOwn(patch, "person")) return patch.person ? [[patch, "person"]] : [];
  const slots = [];
  for (const list of [patch.passengers, patch.nonDiners]) {
    list?.forEach((_, index) => slots.push([list, index]));
  }
  for (const payer of patch.payers || []) slots.push([payer, "person"]);
  for (const item of patch.items)
    for (const group of item.servings || [])
      for (const share of group) slots.push([share, "person"]);
  return slots;
}

export async function identifyParticipants(
  patch,
  people,
  aliases = [],
  listenAgain,
) {
  const result = structuredClone(patch),
    slots = personSlots(result);
  const matches = new Map(),
    uncertain = [];
  const roster = people.map((p) => ({
    ...p,
    full: normalizeName(p.rawName || p.name),
  }));
  const byId = new Map(roster.map((p) => [p.id, p]));
  for (const token of new Set(slots.map(([obj, k]) => obj[k]))) {
    const name = normalizeName(token);
    if (self.has(name)) {
      matches.set(token, "@self");
      continue;
    }
    if (!name || name.length > 60 || !people.length) continue;
    const exact = resolveParticipant(token, people);
    const names = roster.filter(
      (p) => p.full === name || first(p.full) === name,
    );
    if (exact.id) {
      if (names.length <= 1) matches.set(token, exact.id);
      continue;
    }
    if (name.startsWith("@") || names.length > 1) continue;
    const alias = aliases.find((a) => a.name === name && byId.has(a.target));
    if (alias && !names.length) {
      matches.set(token, alias.target);
      continue;
    }
    const same = roster.filter((p) =>
      [p.full, first(p.full)].some(
        (label) => pronunciation(label) === pronunciation(name),
      ),
    );
    if (
      same.length === 1 &&
      (names.length === 1 || name.length >= 4 || dictionary.has(name)) &&
      name !== "sad"
    ) {
      matches.set(token, same[0].id);
      continue;
    }
    if (same.length > 1 || !listenAgain) continue;
    // An ordinary edit-distance match alone is insufficient. Require independent
    // audio support and never resolve two competing candidates by directory order.
    const candidates = exact.options
      .filter(([id]) => id !== CREATE_GUEST && byId.has(id))
      .map(([id]) => byId.get(id))
      .filter((p) =>
        [p.full, first(p.full)].some((label) => closeName(name, label)),
      );
    if (candidates.length === 1)
      uncertain.push({ token, person: candidates[0] });
  }
  if (uncertain.length) {
    const evidence = normalizeName(await listenAgain()).replace(
      /[^\p{L}]+/gu,
      " ",
    );
    // A name in an exclusion or correction is not independent confirmation.
    if (
      !/\b(?:not|didn t|wasn t|except|instead|nahi|nahin|nhi)\b|نہیں/u.test(
        evidence,
      )
    )
      for (const { token, person } of uncertain) {
        const labels = [person.full, first(person.full)];
        const words = " " + evidence + " ";
        const heard = labels.some(
          (label) =>
            words.includes(" " + label + " ") &&
            roster.filter((p) => first(p.full) === label || p.full === label)
              .length === 1,
        );
        if (
          heard &&
          !Array.from(matches.values()).includes(person.id) &&
          uncertain.filter((u) => u.person.id === person.id).length === 1
        )
          matches.set(token, person.id);
      }
  }
  for (const [obj, k] of slots) obj[k] = matches.get(obj[k]) ?? obj[k];
  return result;
}

function closeName(a, b) {
  if (Math.min(a.length, b.length) < 4 || a[0] !== b[0]) return false;
  const skeleton = (s) => s.replace(/[aeiouyh]+/g, "").replace(/(.)\1+/g, "$1");
  return (
    skeleton(a).length >= 2 &&
    skeleton(a) === skeleton(b) &&
    Math.abs(a.length - b.length) <= 2
  );
}
