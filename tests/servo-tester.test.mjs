#!/usr/bin/env node
/**
 * Servo tester: reading MSP2_INAV_SERVO_TESTER, building MSP2_INAV_SET_SERVO_TESTER,
 * the editable slider ends and the 100 ms bundling of slider moves.
 *
 * Wire layout from the firmware (inav src/main/fc/fc_msp.c, MSP2_INAV_SERVO_TESTER
 * and MSP2_INAV_SET_SERVO_TESTER): reply U8 active, U8 count, then per channel
 * U8 type (0 pad, 1 S.Bus), U8 number; request per channel U8 index, U16 pulse
 * little endian. The firmware refuses a whole frame for one pulse outside 500..2500.
 */

import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
    SERVO_TESTER_OUTPUT_PWM,
    SERVO_TESTER_OUTPUT_SBUS,
    parseServoTesterReply,
    clampServoTesterPulse,
    servoTesterPulseRange,
    normalizeServoTesterLimits,
    normalizeServoTesterNeutral,
    createServoTesterSendBuffer,
} from '../js/servoTester.js';

const view = bytes => new DataView(Uint8Array.from(bytes).buffer);

describe('parseServoTesterReply', () => {
    test('normal operation: inactive, no channels', () => {
        assert.deepEqual(parseServoTesterReply(view([0, 0])), { active: false, channels: [] });
    });

    test('pads S3 and S4, then S.Bus channel 1', () => {
        const reply = parseServoTesterReply(view([1, 3, 0, 3, 0, 4, 1, 1]));
        assert.deepEqual(reply, {
            active: true,
            channels: [
                { type: 0, number: 3 },
                { type: 0, number: 4 },
                { type: 1, number: 1 },
            ],
        });
    });

    test('a reply shorter than its header is refused', () => {
        assert.throws(() => parseServoTesterReply(view([1])));
        assert.throws(() => parseServoTesterReply(view([])));
    });

    test('a reply with fewer channels than announced is refused', () => {
        assert.throws(() => parseServoTesterReply(view([1, 2, 0, 3])));
    });
});

describe('clampServoTesterPulse', () => {
    test('an emptied field is no value, not 0', () => {
        assert.equal(clampServoTesterPulse(''), null);
        assert.equal(clampServoTesterPulse('  '), null);
        assert.equal(clampServoTesterPulse(undefined), null);
    });
});

describe('normalizeServoTesterLimits', () => {
    const previous = { min: 1000, max: 2000 };

    test('valid ends are taken', () => {
        assert.deepEqual(normalizeServoTesterLimits(900, 2100, previous), { min: 900, max: 2100 });
        assert.deepEqual(normalizeServoTesterLimits('1100', '1900', previous), { min: 1100, max: 1900 });
    });

    test('ends outside the pulse range are held at its edges', () => {
        assert.deepEqual(normalizeServoTesterLimits(400, 2600, previous), { min: 500, max: 2500 });
    });

    test('PWM channels take 500..2500, S.Bus 1000..2000', () => {
        const pwm = servoTesterPulseRange(SERVO_TESTER_OUTPUT_PWM);
        const sbus = servoTesterPulseRange(SERVO_TESTER_OUTPUT_SBUS);
        assert.deepEqual(normalizeServoTesterLimits(500, 2500, previous, pwm), { min: 500, max: 2500 });
        assert.deepEqual(normalizeServoTesterLimits(500, 2500, previous, sbus), { min: 1000, max: 2000 });
        assert.deepEqual(normalizeServoTesterLimits(1100, 1900, previous, sbus), { min: 1100, max: 1900 });
    });

    test('ends that leave no travel keep the previous ones', () => {
        assert.deepEqual(normalizeServoTesterLimits(1600, 1500, previous), previous);
        assert.deepEqual(normalizeServoTesterLimits(1500, 1500, previous), previous);
    });

    test('an emptied field keeps the previous ends', () => {
        assert.deepEqual(normalizeServoTesterLimits('', 1900, previous), previous);
        assert.deepEqual(normalizeServoTesterLimits(1100, '', previous), previous);
    });
});

describe('normalizeServoTesterNeutral', () => {
    const limits = { min: 1000, max: 2000 };

    test('a position between the ends is taken', () => {
        assert.equal(normalizeServoTesterNeutral('1520', limits, 1500), 1520);
    });

    test('a position outside the ends is held at them', () => {
        assert.equal(normalizeServoTesterNeutral(900, limits, 1500), 1000);
        assert.equal(normalizeServoTesterNeutral(2100, limits, 1500), 2000);
    });

    test('an emptied field keeps the previous position, inside the ends', () => {
        assert.equal(normalizeServoTesterNeutral('', limits, 1520), 1520);
        assert.equal(normalizeServoTesterNeutral('', { min: 1600, max: 2000 }, 1520), 1600);
    });
});

describe('createServoTesterSendBuffer', () => {
    let sent;
    let busy;
    let buffer;

    beforeEach(() => {
        mock.timers.enable({ apis: ['setTimeout'] });
        sent = [];
        busy = false;
        buffer = createServoTesterSendBuffer(payload => sent.push(payload), () => busy);
    });
    afterEach(() => mock.timers.reset());

    test('a move goes out after 100 ms: index, pulse low byte, high byte', () => {
        buffer.set(0, 1500);
        mock.timers.tick(99);
        assert.deepEqual(sent, []);
        mock.timers.tick(1);
        assert.deepEqual(sent, [[0, 0xDC, 0x05]]);
    });

    test('moves inside one delay go out once, latest pulse per channel, all channels together', () => {
        buffer.set(0, 1200);
        buffer.set(0, 1300);
        buffer.set(1, 1800);
        mock.timers.tick(1000);
        // 1300 = 0x0514, 1800 = 0x0708
        assert.deepEqual(sent, [[0, 0x14, 0x05, 1, 0x08, 0x07]]);
    });

    test('a move after a send starts the next round', () => {
        buffer.set(0, 1500);
        mock.timers.tick(100);
        buffer.set(0, 1000);
        mock.timers.tick(100);
        assert.deepEqual(sent, [[0, 0xDC, 0x05], [0, 0xE8, 0x03]]);
    });

    test('while a payload is unanswered, moves are collected and only the latest goes out', () => {
        busy = true;
        buffer.set(0, 1200);
        mock.timers.tick(100);
        buffer.set(0, 1300);
        mock.timers.tick(100);
        assert.deepEqual(sent, []);

        busy = false;
        mock.timers.tick(1000);
        assert.deepEqual(sent, [[0, 0x14, 0x05]]);
    });

    test('cancel drops pending moves, also for the next round', () => {
        buffer.set(0, 1500);
        buffer.cancel();
        mock.timers.tick(1000);
        assert.deepEqual(sent, []);

        buffer.set(1, 2000);
        mock.timers.tick(100);
        assert.deepEqual(sent, [[1, 0xD0, 0x07]]);
    });
});
