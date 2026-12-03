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
 * sensitivity: build-dependent or wrapped results) have no named result.
 */

'use strict';

import { OPERATION } from './inav_constants.js';

export const RESULT_KIND = Object.freeze({
  ASSIGNED: 'assigned',
  UPDATED: 'updated',
  METHOD: 'method',
  CONSTANT_TRUE: 'constantTrue'
});

const KINDS = new Map([
  [OPERATION.GVAR_SET, RESULT_KIND.ASSIGNED],
  [OPERATION.OVERRIDE_THROTTLE, RESULT_KIND.ASSIGNED],
  [OPERATION.SET_OSD_LAYOUT, RESULT_KIND.ASSIGNED],

  [OPERATION.GVAR_INC, RESULT_KIND.UPDATED],
  [OPERATION.GVAR_DEC, RESULT_KIND.UPDATED],

  [OPERATION.SET_VTX_POWER_LEVEL, RESULT_KIND.METHOD],
  [OPERATION.SET_VTX_BAND, RESULT_KIND.METHOD],
  [OPERATION.SET_VTX_CHANNEL, RESULT_KIND.METHOD],
  [OPERATION.SET_PROFILE, RESULT_KIND.METHOD],

  [OPERATION.OVERRIDE_ARMING_SAFETY, RESULT_KIND.CONSTANT_TRUE],
  [OPERATION.OVERRIDE_THROTTLE_SCALE, RESULT_KIND.CONSTANT_TRUE],
  [OPERATION.SWAP_ROLL_YAW, RESULT_KIND.CONSTANT_TRUE],
  [OPERATION.INVERT_ROLL, RESULT_KIND.CONSTANT_TRUE],
  [OPERATION.INVERT_PITCH, RESULT_KIND.CONSTANT_TRUE],
  [OPERATION.INVERT_YAW, RESULT_KIND.CONSTANT_TRUE],
  [OPERATION.RC_CHANNEL_OVERRIDE, RESULT_KIND.CONSTANT_TRUE],
  [OPERATION.LOITER_OVERRIDE, RESULT_KIND.CONSTANT_TRUE],
  [OPERATION.OVERRIDE_MIN_GROUND_SPEED, RESULT_KIND.CONSTANT_TRUE],
  [OPERATION.DISABLE_GPS_FIX, RESULT_KIND.CONSTANT_TRUE],
  [OPERATION.RESET_MAG_CALIBRATION, RESULT_KIND.CONSTANT_TRUE],
  // Axis is always 0-2 from JavaScript, the only case where these return false is an invalid axis
  [OPERATION.FLIGHT_AXIS_ANGLE_OVERRIDE, RESULT_KIND.CONSTANT_TRUE],
  [OPERATION.FLIGHT_AXIS_RATE_OVERRIDE, RESULT_KIND.CONSTANT_TRUE]
]);

/**
 * Method name (without the inav. prefix) -> writable property it calls.
 * `inav.override.vtx.setPower(3)` is exactly `inav.override.vtx.power = 3`, but the expression
 * evaluates to the firmware's result instead of the argument.
 */
export const ACTION_METHODS = Object.freeze({
  'override.vtx.setPower': 'override.vtx.power',
  'override.vtx.setBand': 'override.vtx.band',
  'override.vtx.setChannel': 'override.vtx.channel',
  'override.setProfile': 'override.profile'
});

const METHOD_FOR_PROPERTY = Object.freeze(
  Object.fromEntries(Object.entries(ACTION_METHODS).map(([method, prop]) => [prop, method]))
);

/** @returns {string|null} one of RESULT_KIND, or null when the operation has no named result */
export function getResultKind(operation) {
  return KINDS.get(operation) || null;
}

/** Property targeted by a method call path ('inav.' prefix optional), or null. */
export function methodTarget(calleePath) {
  const key = String(calleePath).replace(/^inav\./, '');
  return Object.prototype.hasOwnProperty.call(ACTION_METHODS, key) ? `inav.${ACTION_METHODS[key]}` : null;
}

/** Method path for a writable property ('inav.' prefix optional), or null. */
export function methodForProperty(property) {
  const key = String(property).replace(/^inav\./, '');
  return Object.prototype.hasOwnProperty.call(METHOD_FOR_PROPERTY, key) ? `inav.${METHOD_FOR_PROPERTY[key]}` : null;
}

/** Operations that can be declared as `const x = ...` (they have a value worth naming). */
export function hasNameableResult(operation) {
  const kind = getResultKind(operation);
  return kind !== null && kind !== RESULT_KIND.CONSTANT_TRUE;
}
