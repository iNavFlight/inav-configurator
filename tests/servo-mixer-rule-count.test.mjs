#!/usr/bin/env node
/**
 * Tests for the servo mixer rule capacity.
 *
 * Firmware that reports MAX_SERVO_RULES in MSP2_INAV_MIXER sets the capacity
 * directly. Older firmware does not send it and has two rules per servo.
 * The capacity is also the boundary between the rules of mixer profile 1
 * (active list) and profile 2 (inactive list) in MSP2_INAV_SERVO_MIXER.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import ServoMixRule from '../js/servoMixRule.js';
import ServoMixerRuleCollection from '../js/servoMixerRuleCollection.js';

function fillFromReply(collection, ruleCount) {
    collection.flush();
    for (let i = 0; i < ruleCount; i++) {
        collection.put(new ServoMixRule(i % 18, 0, 100, 0));
    }
}

describe('servo mixer rule capacity', () => {
    test('two rules per servo until the firmware reports a count, and again without one', () => {
        const rules = ServoMixerRuleCollection();
        rules.setServoCount(18);
        assert.equal(rules.getServoRulesCount(), 36);
        rules.setServoRulesCount(42);
        assert.equal(rules.getServoRulesCount(), 42);
        rules.setServoRulesCount(null);
        assert.equal(rules.getServoRulesCount(), 36);
    });

    test('2 profiles x 42 rules: 42 active, 42 of the other profile', () => {
        const rules = ServoMixerRuleCollection();
        rules.setServoCount(18);
        rules.setServoRulesCount(42);
        fillFromReply(rules, 84);
        assert.deepEqual([rules.get().length, rules.getInactive().length], [42, 42]);
        assert.equal(rules.hasFreeSlots(), false);
    });

    test('inflate fills up to the reported count', () => {
        const rules = ServoMixerRuleCollection();
        rules.setServoCount(18);
        rules.setServoRulesCount(42);
        rules.inflate();
        assert.equal(rules.get().length, 42);
    });
});
