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
    test('old firmware without a reported count: two rules per servo', () => {
        const rules = ServoMixerRuleCollection();
        rules.setServoCount(18);
        assert.equal(rules.getServoRulesCount(), 36);
    });

    test('reported count wins over two rules per servo', () => {
        const rules = ServoMixerRuleCollection();
        rules.setServoCount(18);
        rules.setServoRulesCount(42);
        assert.equal(rules.getServoRulesCount(), 42);
    });

    test('reconnecting to old firmware drops the reported count', () => {
        const rules = ServoMixerRuleCollection();
        rules.setServoCount(18);
        rules.setServoRulesCount(42);
        rules.setServoRulesCount(null);
        assert.equal(rules.getServoRulesCount(), 36);
    });

    test('2 profiles x 42 rules: all 42 rules of profile 1 are active', () => {
        const rules = ServoMixerRuleCollection();
        rules.setServoCount(18);
        rules.setServoRulesCount(42);
        fillFromReply(rules, 84);
        assert.equal(rules.get().length, 42);
        assert.equal(rules.hasFreeSlots(), false);
    });

    test('without the reported count, rules 37 to 42 of profile 1 would be lost', () => {
        const rules = ServoMixerRuleCollection();
        rules.setServoCount(18);
        fillFromReply(rules, 84);
        assert.equal(rules.get().length, 36);
    });

    test('inflate fills up to the reported count', () => {
        const rules = ServoMixerRuleCollection();
        rules.setServoCount(18);
        rules.setServoRulesCount(42);
        rules.inflate();
        assert.equal(rules.get().length, 42);
    });
});
