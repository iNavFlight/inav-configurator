/**
 * What an LC reads and writes, for keeping decompiled code in the order the firmware runs LCs.
 *
 * The firmware evaluates LCs in index order. Decompiled code evaluates an inlined LC where it
 * is read and an if body where the if is, so an LC that moves past a write to something it
 * reads would see a different value.
 */

'use strict';

import { OPERATION, OPERAND_TYPE } from './inav_constants.js';

const GVAR_WRITE_OPS = [OPERATION.GVAR_SET, OPERATION.GVAR_INC, OPERATION.GVAR_DEC];

/**
 * @param {Array} conditions - enabled LCs (gap markers allowed)
 * @returns {Map<number, Object>} LC index -> LC
 */
export function indexLcs(conditions) {
  return new Map(conditions.filter(lc => !lc._gap).map(lc => [lc.index, lc]));
}

function operandReads(type, value, byIndex, seen, reads) {
  if (type === OPERAND_TYPE.GVAR) reads.add(`g${value}`);
  else if (type === OPERAND_TYPE.RC) reads.add('rc');
  else if (type === OPERAND_TYPE.LC) addReads(byIndex.get(value), byIndex, seen, reads);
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
 * @returns {Set<string>} 'g<n>' per gvar, 'rc' for any rc channel
 */
export function readsOf(lc, byIndex) {
  const reads = new Set();
  addReads(lc, byIndex, new Set(), reads);
  return reads;
}

/**
 * @returns {Set<string>} 'g<n>', or 'g*' when the gvar index is not a constant; 'rc' for an RC override
 */
export function writesOf(lc) {
  if (GVAR_WRITE_OPS.includes(lc.operation)) {
    return new Set([lc.operandAType === OPERAND_TYPE.VALUE ? `g${lc.operandAValue}` : 'g*']);
  }
  if (lc.operation === OPERATION.RC_CHANNEL_OVERRIDE) return new Set(['rc']);
  return new Set();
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
