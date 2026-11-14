import { money } from './calculations.js';
export const pairKey = (a, b) => JSON.stringify([a, b].sort());
export const offsetAllocations = row => [...row.a_to_b_allocations, ...row.b_to_a_allocations];
export function offsetRelationship(row, userId, friendName) {
  const outgoing = userId === row.user_a_id ? row.a_to_b_remaining : row.b_to_a_remaining;
  const incoming = userId === row.user_a_id ? row.b_to_a_remaining : row.a_to_b_remaining;
  // Disputes can leave obligations on both sides; never present those as netted.
  if (outgoing && incoming) return `You still owe ${friendName} ${money(outgoing)}; ${friendName} still owes you ${money(incoming)}. Some balances remain separate.`;
  return outgoing ? `You now owe ${friendName} ${money(outgoing)}.` : incoming ? `${friendName} now owes you ${money(incoming)}.` : `Neither of you has a remaining payable balance.`;
}
