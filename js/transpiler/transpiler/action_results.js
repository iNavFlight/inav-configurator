/**
 * Action results
 *
 * Every logic condition (LC), including an action, has a result value that other LCs can read
 * (operand type LC). What the result is depends on the operation (logic_condition.c,
 * logicConditionCompute). This table is the single source of truth for how that result is
 * written in JavaScript:
 *
 *   ASSIGNED       result == the assigned value, so the assignment expression is honest:
 *                    const t = (inav.override.throttle = 1500);
 *   UPDATED        result == the new gvar value, so compound assignment is honest:
 *                    const g = (inav.gvar[1] += 2);
 *   METHOD         result differs from the assigned value (e.g. VTX power returns the new level
 *                  only on the cycle it changes, otherwise 0), so a method call is used instead:
 *                    const changed = inav.override.vtx.setPower(3);
 *   CONSTANT_TRUE  result is 1 whenever the action runs. No syntax is needed; the decompiler
 *                  substitutes the activator condition (or 1).
 *
 * An action that has an activator evaluates to 0 while the activator is false, which is exactly
 * what `cond && action` does in JavaScript.
 *
 * Operations not listed here (RTH, landing, altitude target, port set, heading target, gimbal
 * sensitivity, mag calibration: build-dependent or wrapped results) have no named result.
 */

'use strict';

import { OPERATION } from './inav_constants.js';

export const RESULT_KIND = Object.freeze({
  ASSIGNED: 'assigned',
  UPDATED: 'updated',
  METHOD: 'method',
  CONSTANT_TRUE: 'constantTrue'
});

const { ASSIGNED, UPDATED, METHOD, CONSTANT_TRUE } = RESULT_KIND;

/**
 * Operation -> how its result is written. `name` is the decompiler's default const name.
 * A METHOD entry calls `method`, which writes `property` exactly as the assignment does.
 */
const RESULTS = new Map([
  [OPERATION.GVAR_SET, { kind: ASSIGNED, name: 'gvarResult' }],
  [OPERATION.OVERRIDE_THROTTLE, { kind: ASSIGNED, name: 'throttleResult' }],
  [OPERATION.SET_OSD_LAYOUT, { kind: ASSIGNED, name: 'osdLayoutResult' }],

  [OPERATION.GVAR_INC, { kind: UPDATED, name: 'gvarResult' }],
  [OPERATION.GVAR_DEC, { kind: UPDATED, name: 'gvarResult' }],

  [OPERATION.SET_VTX_POWER_LEVEL, { kind: METHOD, name: 'vtxPowerResult', method: 'override.vtx.setPower', property: 'override.vtx.power' }],
  [OPERATION.SET_VTX_BAND, { kind: METHOD, name: 'vtxBandResult', method: 'override.vtx.setBand', property: 'override.vtx.band' }],
  [OPERATION.SET_VTX_CHANNEL, { kind: METHOD, name: 'vtxChannelResult', method: 'override.vtx.setChannel', property: 'override.vtx.channel' }],
  [OPERATION.SET_PROFILE, { kind: METHOD, name: 'profileResult', method: 'override.setProfile', property: 'override.profile' }],

  [OPERATION.OVERRIDE_ARMING_SAFETY, { kind: CONSTANT_TRUE }],
  [OPERATION.OVERRIDE_THROTTLE_SCALE, { kind: CONSTANT_TRUE }],
  [OPERATION.SWAP_ROLL_YAW, { kind: CONSTANT_TRUE }],
  [OPERATION.INVERT_ROLL, { kind: CONSTANT_TRUE }],
  [OPERATION.INVERT_PITCH, { kind: CONSTANT_TRUE }],
  [OPERATION.INVERT_YAW, { kind: CONSTANT_TRUE }],
  [OPERATION.RC_CHANNEL_OVERRIDE, { kind: CONSTANT_TRUE }],
  [OPERATION.LOITER_OVERRIDE, { kind: CONSTANT_TRUE }],
  [OPERATION.OVERRIDE_MIN_GROUND_SPEED, { kind: CONSTANT_TRUE }],
  [OPERATION.DISABLE_GPS_FIX, { kind: CONSTANT_TRUE }],
  // Axis is always 0-2 from JavaScript, the only case where these return false is an invalid axis
  [OPERATION.FLIGHT_AXIS_ANGLE_OVERRIDE, { kind: CONSTANT_TRUE }],
  [OPERATION.FLIGHT_AXIS_RATE_OVERRIDE, { kind: CONSTANT_TRUE }]
]);

const METHODS = [...RESULTS.values()].filter(r => r.method);
const strip = (path) => String(path).replace(/^inav\./, '');

/** @returns {{kind: string, name?: string, method?: string, property?: string}|null} */
export function getActionResult(operation) {
  return RESULTS.get(operation) || null;
}

/** @returns {string|null} one of RESULT_KIND, or null when the operation has no named result */
export function getResultKind(operation) {
  return getActionResult(operation)?.kind ?? null;
}

/** Property written by a method call path ('inav.' prefix optional), or null. */
export function methodTarget(calleePath) {
  const entry = METHODS.find(r => r.method === strip(calleePath));
  return entry ? `inav.${entry.property}` : null;
}

/** Method path for a writable property ('inav.' prefix optional), or null. */
export function methodForProperty(property) {
  const entry = METHODS.find(r => r.property === strip(property));
  return entry ? `inav.${entry.method}` : null;
}

/** Operations that can be declared as `const x = ...` (they have a value worth naming). */
export function hasNameableResult(operation) {
  const kind = getResultKind(operation);
  return kind !== null && kind !== CONSTANT_TRUE;
}
