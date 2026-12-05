'use strict';

// Pure logic of the motor reorder dialog (Outputs tab), kept free of DOM, MSP and
// imports so it can be unit tested (tests/motor-reorder.test.mjs).
//
// Terms:
//   output    - motor output index i, the motor the firmware twitches for
//               MSP2_INAV_MOTOR_WIZARD_START(i) and the slot of FC motor mix rule i
//   position  - physical arm p of the frame preset, i.e. preset motorMixer[p] and the
//               click target motorPositions[p]
//   assignment[i] = p - while output i was twitching, the user clicked position p
//
// Saving gives output i the motor mix rule of the arm it sits on. The rules are
// taken from the FC, not from the preset, so the result is a permutation of what
// the FC already holds.

// MSP_SET_MOTOR, Betaflight's dialog and every INAV multirotor preset stop at 8.
export const MOTOR_REORDER_MAX_MOTORS = 8;

// Reasons for a refusal; each one is a key in locale/en/messages.json.
export const REORDER_REASON = {
    CHECKING_FIRMWARE: 'motorReorderReasonCheckingFirmware',
    FIRMWARE: 'motorReorderReasonFirmware',
    PLATFORM: 'motorReorderReasonPlatform',
    PRESET: 'motorReorderReasonPreset',
    MOTOR_COUNT: 'motorReorderReasonMotorCount',
    TOO_MANY_MOTORS: 'motorReorderReasonTooManyMotors',
    RULES_DIFFER: 'motorReorderReasonRulesDiffer',
    ARMED: 'motorReorderReasonArmed',
};

// The four values exactly as MSP2_COMMON_SET_MOTOR_MIXER puts them on the wire:
// mspHelper.sendMotorMixer() sends lowByte/highByte of get*ForMsp(), which drops
// the fraction. Comparing these instead of the floats makes "same rule" mean
// "the FC stores the same numbers".
export function motorRuleWireValues(rule) {
    return [
        rule.getThrottleForMsp(),
        rule.getRollForMsp(),
        rule.getPitchForMsp(),
        rule.getYawForMsp(),
    ].map(value => Math.trunc(value) & 0xFFFF);
}

function sameWireValues(a, b) {
    return a.length === b.length && a.every((value, i) => value === b[i]);
}

// For every preset position p the index of the FC rule that equals preset rule p,
// or null if the FC rules are not exactly a permutation of the preset rules
// (different count, a custom or edited rule, a rule from another preset).
export function matchRulesToPositions(presetRules, currentRules) {
    if (!Array.isArray(presetRules) || !Array.isArray(currentRules) ||
        presetRules.length === 0 || presetRules.length !== currentRules.length) {
        return null;
    }

    const currentWire = currentRules.map(motorRuleWireValues);
    const taken = new Array(currentRules.length).fill(false);
    const positionToCurrent = [];

    for (const presetRule of presetRules) {
        const presetWire = motorRuleWireValues(presetRule);
        const match = currentWire.findIndex((wire, i) => !taken[i] && sameWireValues(wire, presetWire));
        if (match === -1) {
            return null;
        }
        taken[match] = true;
        positionToCurrent.push(match);
    }

    return positionToCurrent;
}

// Whether the dialog may be offered, and if not, why. Checked in the order a user
// can fix things: firmware first, then frame, then state.
//   context.firmwareSupport  true | false | null (probe still running or unanswered)
//   context.isMultirotor     platform is multirotor or tricopter
//   context.preset           the applied mixer preset (or a falsy value)
//   context.positions        click targets for preset.image, or null
//   context.motorRules       FC motor mix rules of the active mixer profile
//   context.armed            FC is armed
export function getReorderAvailability(context) {
    const refuse = reason => ({ available: false, reason, positionToCurrent: null });

    if (context.firmwareSupport === null || context.firmwareSupport === undefined) {
        return refuse(REORDER_REASON.CHECKING_FIRMWARE);
    }
    if (context.firmwareSupport !== true) {
        return refuse(REORDER_REASON.FIRMWARE);
    }
    if (!context.isMultirotor) {
        return refuse(REORDER_REASON.PLATFORM);
    }
    if (!context.preset || !Array.isArray(context.positions) || !Array.isArray(context.preset.motorMixer) ||
        context.positions.length !== context.preset.motorMixer.length) {
        return refuse(REORDER_REASON.PRESET);
    }

    const motorCount = Array.isArray(context.motorRules) ? context.motorRules.length : 0;
    if (motorCount > MOTOR_REORDER_MAX_MOTORS) {
        return refuse(REORDER_REASON.TOO_MANY_MOTORS);
    }
    if (motorCount !== context.preset.motorMixer.length) {
        return refuse(REORDER_REASON.MOTOR_COUNT);
    }

    const positionToCurrent = matchRulesToPositions(context.preset.motorMixer, context.motorRules);
    if (positionToCurrent === null) {
        return refuse(REORDER_REASON.RULES_DIFFER);
    }
    if (context.armed) {
        return refuse(REORDER_REASON.ARMED);
    }

    return { available: true, reason: null, positionToCurrent };
}

// The next output to locate: the first one without a position, or -1 when done.
export function nextUnassignedOutput(assignment, motorCount) {
    for (let output = 0; output < motorCount; output++) {
        if (!Number.isInteger(assignment[output])) {
            return output;
        }
    }
    return -1;
}

// Records a click on `position` for the output being located. A click that
// cannot be meant for it is ignored and the assignment comes back unchanged:
// a position out of range, a position already taken (double click), or a click
// after every output has its position.
export function assignPosition(assignment, motorCount, position) {
    const output = nextUnassignedOutput(assignment, motorCount);
    if (output === -1 || !Number.isInteger(position) || position < 0 || position >= motorCount ||
        assignment.includes(position)) {
        return assignment;
    }
    const next = assignment.slice();
    next[output] = position;
    return next;
}

// Every output has exactly one position and every position exactly one output.
export function isCompleteAssignment(assignment, motorCount) {
    if (!Array.isArray(assignment) || assignment.length !== motorCount || motorCount === 0) {
        return false;
    }
    const seen = new Set();
    for (const position of assignment) {
        if (!Number.isInteger(position) || position < 0 || position >= motorCount || seen.has(position)) {
            return false;
        }
        seen.add(position);
    }
    return true;
}

// The FC motor mix rules in their new order (new rule i = rule of the arm output i
// sits on), or null if the assignment is not complete and unique or does not fit
// the matching. Never returns a partial result.
export function reorderMotorRules(currentRules, positionToCurrent, assignment) {
    const motorCount = Array.isArray(currentRules) ? currentRules.length : 0;
    if (!isCompleteAssignment(assignment, motorCount) ||
        !isCompleteAssignment(positionToCurrent, motorCount)) {
        return null;
    }
    return assignment.map(position => currentRules[positionToCurrent[position]]);
}
