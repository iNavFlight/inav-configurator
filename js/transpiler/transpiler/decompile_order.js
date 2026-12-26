/**
 * What an LC reads and writes, for keeping decompiled code in the order the firmware runs LCs.
 *
 * The firmware evaluates LCs in index order. Decompiled code evaluates an inlined LC where it
 * is read and an if body where the if is, so an LC that moves past a write to something it
 * reads would see a different value.
 */

'use strict';

import { OPERATION, OPERAND_TYPE, FLIGHT_PARAM } from './inav_constants.js';

const GVAR_WRITE_OPS = [OPERATION.GVAR_SET, OPERATION.GVAR_INC, OPERATION.GVAR_DEC];

// Actions that change a flight operand within the same cycle
const FLIGHT_WRITES = new Map([
  [OPERATION.SET_PROFILE, FLIGHT_PARAM.ACTIVE_PROFILE],
  [OPERATION.LOITER_OVERRIDE, FLIGHT_PARAM.LOITER_RADIUS],
  [OPERATION.OVERRIDE_MIN_GROUND_SPEED, FLIGHT_PARAM.MIN_GROUND_SPEED],
]);

/**
 * @param {Array} conditions - enabled LCs (gap markers allowed)
 * @returns {Map<number, Object>} LC index -> LC
 */
export function indexLcs(conditions) {
  return new Map(conditions.filter(lc => !lc._gap).map(lc => [lc.index, lc]));
}

function operandReads(type, value, byIndex, seen, reads) {
  if (type === OPERAND_TYPE.GVAR) reads.add(`g${value}`);
  else if (type === OPERAND_TYPE.RC_CHANNEL) reads.add('rc');
  else if (type === OPERAND_TYPE.FLIGHT) reads.add(`f${value}`);
  else if (type === OPERAND_TYPE.LC && byIndex) addReads(byIndex.get(value), byIndex, seen, reads);
}

function addReads(lc, byIndex, seen, reads) {
  if (!lc || seen.has(lc.index)) return;
  seen.add(lc.index);
  // The written gvar index is a target, not a read, when it is a constant
  if (!(GVAR_WRITE_OPS.includes(lc.operation) && lc.operandAType === OPERAND_TYPE.VALUE)) {
    operandReads(lc.operandAType, lc.operandAValue, byIndex, seen, reads);
  }
  operandReads(lc.operandBType, lc.operandBValue, byIndex, seen, reads);
  if (lc.activatorId !== -1) addReads(byIndex.get(lc.activatorId), byIndex, seen, reads);
}

/**
 * Everything an LC's value depends on: gvars and rc channels it reads, through the LCs it reads
 * and its activator chain.
 * @returns {Set<string>} 'g<n>' per gvar, 'rc' for any rc channel, 'f<n>' per flight operand
 */
export function readsOf(lc, byIndex) {
  const reads = new Set();
  addReads(lc, byIndex, new Set(), reads);
  return reads;
}

/** The gvars, rc channels and flight operands an LC's own operands read, not through other LCs */
export function directReads(lc) {
  const reads = new Set();
  const target = GVAR_WRITE_OPS.includes(lc.operation) && lc.operandAType === OPERAND_TYPE.VALUE;
  if (!target) operandReads(lc.operandAType, lc.operandAValue, null, null, reads);
  operandReads(lc.operandBType, lc.operandBValue, null, null, reads);
  return reads;
}

/**
 * Activators known to be true where code gated by `activatorId` runs. An activator with a higher
 * index than the LC it gates holds the previous cycle's value, so the chain stops there.
 * @returns {Set<number>}
 */
export function activatorChain(activatorId, byIndex) {
  const chain = new Set();
  for (let index = activatorId; index !== -1 && byIndex.has(index);) {
    chain.add(index);
    const next = byIndex.get(index).activatorId;
    if (next >= index) break;
    index = next;
  }
  return chain;
}

/**
 * The LCs whose expressions are evaluated where `lc` is inlined: lc, the LCs it reads, and each
 * activator not known true there (rendered as `activator ? value : 0`).
 * @param {Set<number>} context - activators known true at the reading site
 * @param {function(number): boolean} isNamed - LCs read by a variable name instead of inlined
 * @returns {{inlined: Array<Object>, named: Array<Object>}}
 */
export function inlinedLcs(lc, byIndex, context, isNamed) {
  const inlined = [];
  const named = [];
  const seen = new Set();
  const visit = (index) => {
    const x = byIndex.get(index);
    if (!x || seen.has(index)) return;
    seen.add(index);
    if (index !== lc.index && isNamed(index)) { named.push(x); return; }
    inlined.push(x);
    if (x.operandAType === OPERAND_TYPE.LC) visit(x.operandAValue);
    if (x.operandBType === OPERAND_TYPE.LC) visit(x.operandBValue);
    if (x.activatorId !== -1 && !(context.has(x.activatorId) && x.activatorId < x.index)) visit(x.activatorId);
  };
  visit(lc.index);
  return { inlined, named };
}

/** Whether an inlined LC evaluated at `at` reads a value written after the firmware evaluated it */
export function isStaleAt(inlined, at, byIndex) {
  return inlined.some(x => {
    const lo = Math.min(x.index, at);
    const hi = Math.max(x.index, at);
    return overlaps(writesBetween(lo, hi, byIndex), directReads(x));
  });
}

/** @returns {number|undefined} the flight operand an operation changes within the cycle */
export const flightParamWrittenBy = (operation) => FLIGHT_WRITES.get(operation);

/**
 * The operand whose value an operation changes within the cycle.
 * @param {number} operation
 * @param {{type: number, value: number}} [operandA] - the index, for a gvar or rc channel
 * @returns {{type: number, value: number|null}|null} value is null when the index is not a constant
 */
export function writtenOperand(operation, operandA) {
  if (FLIGHT_WRITES.has(operation)) return { type: OPERAND_TYPE.FLIGHT, value: FLIGHT_WRITES.get(operation) };
  const index = operandA?.type === OPERAND_TYPE.VALUE ? operandA.value : null;
  if (GVAR_WRITE_OPS.includes(operation)) return { type: OPERAND_TYPE.GVAR, value: index };
  if (operation === OPERATION.RC_CHANNEL_OVERRIDE) return { type: OPERAND_TYPE.RC_CHANNEL, value: index };
  return null;
}

/**
 * @returns {Set<string>} 'g<n>', or 'g*' when the gvar index is not a constant; 'rc' for an RC override;
 *   'f<n>' for an action that changes flight operand n
 */
export function writesOf(lc) {
  const written = writtenOperand(lc.operation, { type: lc.operandAType, value: lc.operandAValue });
  if (!written) return new Set();
  if (written.type === OPERAND_TYPE.RC_CHANNEL) return new Set(['rc']);
  if (written.type === OPERAND_TYPE.FLIGHT) return new Set([`f${written.value}`]);
  return new Set([`g${written.value ?? '*'}`]);
}

/** Whether a write set touches a read (or write) set */
export function overlaps(writes, other) {
  for (const w of writes) {
    if (other.has(w)) return true;
    if (w === 'g*' && [...other].some(k => k.startsWith('g'))) return true;
    if (w.startsWith('g') && other.has('g*')) return true;
  }
  return false;
}

/** Union of the writes of the LCs with lo < index < hi */
export function writesBetween(lo, hi, byIndex) {
  const writes = new Set();
  for (const [index, lc] of byIndex) {
    if (index > lo && index < hi) for (const w of writesOf(lc)) writes.add(w);
  }
  return writes;
}

/**
 * Reads and writes of a set of LCs (a rendered statement)
 * @param {Iterable<number>} indices
 */
export function effectsOf(indices, byIndex) {
  const reads = new Set();
  const writes = new Set();
  for (const index of indices) {
    const lc = byIndex.get(index);
    if (!lc) continue;
    for (const r of readsOf(lc, byIndex)) reads.add(r);
    for (const w of writesOf(lc)) writes.add(w);
  }
  return { reads, writes };
}

/** Whether running a and b in either order can give different results */
export function conflicts(a, b) {
  return overlaps(a.writes, b.reads) || overlaps(b.writes, a.reads) || overlaps(a.writes, b.writes);
}
