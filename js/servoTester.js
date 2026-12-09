'use strict';

/*
 * Servo tester: the parts of the protocol and of the slider handling that need
 * no DOM, so the tests can load them directly.
 *
 * Firmware side: MSP2_INAV_SERVO_TESTER (reply), MSP2_INAV_SET_SERVO_TESTER and
 * MSP2_INAV_SERVO_TESTER_REBOOT, see inav/src/main/flight/servo_tester.c.
 */

import BitHelper from './bitHelper.js';
import { constrain } from './helpers.js';

export const SERVO_TESTER_OUTPUT_PWM = 0;
export const SERVO_TESTER_OUTPUT_SBUS = 1;

// MSP_BOARD_INFO capabilities. Firmware that predates them sends both as 0.
const CAPABILITY_TARGET_UNSUPPORTED = 3;
const CAPABILITY_SERVO_TESTER_ONLY = 4;

// What the firmware accepts; it refuses the whole frame for one value outside
const PULSE_RANGE = { min: 500, max: 2500 };
// The firmware clips S.Bus outputs to 988..2012, see sbusEncodeChannelValue() in inav/src/main/rx/sbus_channels.c
const SBUS_PULSE_RANGE = { min: 1000, max: 2000 };

export const SERVO_TESTER_DEFAULT_LIMIT_MIN = 1000;
export const SERVO_TESTER_DEFAULT_LIMIT_MAX = 2000;
export const SERVO_TESTER_DEFAULT_NEUTRAL = 1500;

// Same pace as the motor sliders on the Outputs tab
const SEND_DELAY_MS = 100;

// The target cannot run the servo tester, whatever firmware variant is flashed
export function isServoTesterUnsupportedByTarget(capabilities) {
    return BitHelper.bit_check(capabilities, CAPABILITY_TARGET_UNSUPPORTED);
}

// The firmware is nothing but the servo tester
export function isServoTesterOnlyFirmware(capabilities) {
    return BitHelper.bit_check(capabilities, CAPABILITY_SERVO_TESTER_ONLY);
}

/**
 * Reads the MSP2_INAV_SERVO_TESTER reply. Throws on one shorter than it announces.
 * @param {DataView} data
 * @returns {{active: boolean, channels: {type: number, number: number}[]}}
 */
export function parseServoTesterReply(data) {
    const channels = [];
    for (let i = 0; i < data.getUint8(1); i++) {
        channels.push({ type: data.getUint8(2 + i * 2), number: data.getUint8(3 + i * 2) });
    }
    return { active: data.getUint8(0) !== 0, channels };
}

// The pulses a channel of this type can put out
export function servoTesterPulseRange(type) {
    return type === SERVO_TESTER_OUTPUT_SBUS ? SBUS_PULSE_RANGE : PULSE_RANGE;
}

// null for anything that is not a number, an emptied input field included
export function clampServoTesterPulse(pulse, range = PULSE_RANGE) {
    const value = Math.round(Number.parseFloat(pulse));
    return Number.isNaN(value) ? null : constrain(value, range.min, range.max);
}

/**
 * The two editable slider ends. Each is held inside the pulse range of the
 * channel; a pair that leaves no travel keeps the previous ends.
 * @returns {{min: number, max: number}}
 */
export function normalizeServoTesterLimits(min, max, previous, range) {
    const low = clampServoTesterPulse(min, range);
    const high = clampServoTesterPulse(max, range);
    if (low === null || high === null || low >= high) {
        return previous;
    }
    return { min: low, max: high };
}

/**
 * The editable neutral position, held between the slider ends. An emptied field
 * keeps the previous one.
 * @returns {number}
 */
export function normalizeServoTesterNeutral(neutral, limits, previous) {
    const pulse = clampServoTesterPulse(neutral) ?? previous;
    return constrain(pulse, limits.min, limits.max);
}

/**
 * Collects slider moves and sends the latest pulse of every moved channel
 * together, at most once per delay.
 * @param {function(number[]): void} send receives the MSP2_INAV_SET_SERVO_TESTER payload: per channel U8 index, U16 pulse
 * @param {function(): boolean} isBusy the last payload is unanswered; a second one would wait and could be overtaken by a third
 */
export function createServoTesterSendBuffer(send, isBusy) {
    const pending = new Map();
    let timer = null;

    function flush() {
        if (isBusy()) {
            timer = setTimeout(flush, SEND_DELAY_MS);
            return;
        }
        timer = null;
        const payload = [...pending].flatMap(([index, pulse]) => [index, BitHelper.lowByte(pulse), BitHelper.highByte(pulse)]);
        pending.clear();
        send(payload);
    }

    return {
        set(index, pulse) {
            pending.set(index, pulse);
            timer ??= setTimeout(flush, SEND_DELAY_MS);
        },
        cancel() {
            clearTimeout(timer);
            timer = null;
            pending.clear();
        },
    };
}
