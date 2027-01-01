'use strict';

// Pure logic of the motor reorder dialog (js/motorReorderDialog.js, js/motorReorderOutputs.js), free of DOM and MSP.
//
//   output        motor output index, the slot of its motor mix rule on the FC
//   position      place of a motor on the frame, the click target with that index
//   assignment    assignment[output] = position the user clicked while that output was twitching
//
// Saving gives every output the rule of the place it sits on. The rules come from the FC, not from the preset,
// so the result is always a permutation of what the FC already holds.

// Why the dialog is not offered; each one is a key in locale/en/messages.json.
export const REORDER_REASON = {
    FIRMWARE: 'motorReorderReasonFirmware',
    PLATFORM: 'motorReorderReasonPlatform',
    PRESET: 'motorReorderReasonPreset',
    MOTOR_COUNT: 'motorReorderReasonMotorCount',
    RULES_DIFFER: 'motorReorderReasonRulesDiffer',
    ARMED: 'motorReorderReasonArmed',
};

// The four values as mspHelper.sendMotorMixer() puts them on the wire, which drops the fraction. Comparing
// these instead of the floats makes "same rule" mean "the FC stores the same numbers".
export function motorRuleWireValues(rule) {
    return [
        rule.getThrottleForMsp(),
        rule.getRollForMsp(),
        rule.getPitchForMsp(),
        rule.getYawForMsp(),
    ].map(value => Math.trunc(value) & 0xFFFF);
}

// For every preset rule the index of the same rule on the FC, or null if the FC does not hold exactly the
// preset's rules in some order.
export function matchRulesToPositions(presetRules, currentRules) {
    const current = currentRules.map(rule => motorRuleWireValues(rule).join());
    const positionToCurrent = presetRules.map(rule => {
        const match = current.indexOf(motorRuleWireValues(rule).join());
        if (match !== -1) {
            current[match] = null;  // two arms may have the same rule
        }
        return match;
    });
    return isPermutation(positionToCurrent, currentRules.length) ? positionToCurrent : null;
}

// Whether the dialog may be offered, and if not, why.
//   firmwareSupport  the firmware knows the motor wizard commands
//   isMultirotor     platform is multirotor or tricopter
//   preset           the applied mixer preset
//   positions        click targets for its picture, or null
//   motorRules       motor mix rules of the active mixer profile
//   armed            FC is armed
export function getReorderAvailability({ firmwareSupport, isMultirotor, preset, positions, motorRules, armed }) {
    const refuse = reason => ({ available: false, reason, positionToCurrent: null });

    if (!firmwareSupport) {
        return refuse(REORDER_REASON.FIRMWARE);
    }
    if (!isMultirotor) {
        return refuse(REORDER_REASON.PLATFORM);
    }
    if (!positions) {
        return refuse(REORDER_REASON.PRESET);
    }
    if (motorRules.length !== preset.motorMixer.length) {
        return refuse(REORDER_REASON.MOTOR_COUNT);
    }
    const positionToCurrent = matchRulesToPositions(preset.motorMixer, motorRules);
    if (positionToCurrent === null) {
        return refuse(REORDER_REASON.RULES_DIFFER);
    }
    if (armed) {
        return refuse(REORDER_REASON.ARMED);
    }
    return { available: true, reason: null, positionToCurrent };
}

// Every index from 0 to count - 1 exactly once
function isPermutation(list, count) {
    return list.length === count && list.every((_, i) => list.includes(i));
}

// The FC's motor mix rules in their new order, or null if an output or a position is missing or there twice:
// two outputs with the same rule can flip the craft at take-off.
export function reorderMotorRules(currentRules, positionToCurrent, assignment) {
    if (!isPermutation(assignment, currentRules.length)) {
        return null;
    }
    return assignment.map(position => currentRules[positionToCurrent[position]]);
}

// Direction a motor has to turn, seen from above, for the yaw weight of its rule: 'cw', 'ccw', or null if the
// rule has no yaw. A positive weight speeds the motor up for a clockwise yaw request (docs/Mixer.md of the
// firmware). The frame turns against the motor's torque, so that motor turns counter-clockwise.
// motor_direction_inverted negates every yaw weight.
export function motorSpinDirection(yaw, directionInverted) {
    if (yaw === 0) {
        return null;
    }
    return (yaw > 0) !== Boolean(directionInverted) ? 'ccw' : 'cw';
}
