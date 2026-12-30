#!/usr/bin/env node
/**
 * The servo wizard counts its rules against the capacity the FC reports (tests of the capacity
 * itself: servo-mixer-rule-count.test.mjs), and the tabs read it before they read the rules.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cut, cutLoose, read } from './helpers/cut.mjs';

const wizard = read('tabs/servoWizard.js');
const FC = { SERVO_RULES: { getServoRulesCount: () => 72, get: () => [] } };

describe('72 rules on the FC', () => {
    test('are the limit of the build', () => {
        const generateForFc = cut(wizard, 'function generateForFc(build) {', { FC, W: {}, generateBuild: (build, opts) => opts.maxRules,
            motorPlanFor: () => ({ outputs: 0 }), servoOutputs: () => ({ available: [] }) });
        assert.equal(generateForFc({}), 72);
    });

    test('are the room of the final mixer', () => {
        const planFinal = cut(wizard, 'function planFinal() {', { FC, buildMixer: (g, assignment, opts) => opts.maxRules, FIRST_SERVO: 1,
            W: { backup: { logicConditions: [], servoConfig: {}, servoRules: [] }, assignment: [], gen: { servoCount: 0 } },
            savedEntry: () => null, runGen: () => ({ surfaces: [], lcBuild: {} }), endStopServos: () => [], logicBeforeRun: () => [],
            readLogicConditionsPlain: () => [], planLogic: () => ({ conditions: [], clears: [], all: [], ruleConditions: {} }), logicRestoreWrites: () => [], isVtol: () => false });
        assert.equal(planFinal().mixer, 72);
    });

    test('are the budget shown on the build page: 40 rules are fine', () => {
        const none = Object.fromEntries(['outputsText', 'warningP', 'outputRow', 'buildLogicWarnings', 'switchStays', 'button'].map((name) => [name, () => '']));
        const resultRows = cutLoose(wizard, 'function resultRows(g, plan, errors) {', { ...none, FC, W: {}, isVtol: () => false, SW_LIMITS: { MAX_SERVOS: 18 }, t: (key) => key,
            servoOutputs: () => ({ known: true }), budgetState: (ok) => (ok ? 'ok' : 'bad'), valueRow: (value, label, state) => `[${label} ${value} ${state}]` });
        assert.ok(resultRows({ problems: [], servoCount: 8, ruleCount: 40, outputs: {} }, { outputs: 0 }, []).includes('[servoWizardBudgetRules 40 / 72 ok]'));
    });
});

test('the OSD and the Outputs tab read the rule count before the rules', () => {
    assert.match(read('tabs/osd.js'), /loadMixerConfig\(\(\) => mspHelper\.loadServoMixRules\(\)\)/);
    const outputs = read('tabs/outputs.js');
    const [count, rules] = ['mspHelper.loadMixerConfig,', 'mspHelper.loadServoMixRules,'].map((step) => outputs.indexOf(step));
    assert.ok(count > 0 && count < rules);
});
