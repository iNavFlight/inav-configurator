#!/usr/bin/env node
/**
 * Servo wizard: free logic condition slots. An empty slot is not free when something on the FC
 * refers to it: an enabled condition (activator or LC operand) or a servo rule of the other mixer
 * profile (its condition; the active profile's rules are replaced by the wizard's). Whatever refers
 * to it would act on what the wizard writes there, in flight too.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planLogicConditions, EMPTY_LOGIC_CONDITION, LC } from '../js/servoWizardGenerator.js';

const E = EMPTY_LOGIC_CONDITION;
const EDF = { ailerons: 1, tail: 'conventional', drive: 'edf' };   // motor lock: 4 conditions
const CAMBER = { ailerons: 1, flaps: 1, camberFlaps: true, tail: 'conventional', drive: 'nose' };
const empty = (n = 64) => Array.from({ length: n }, () => ({ ...E }));
const slots = (p) => p.conditions.map((c) => c.index);

describe('slots something refers to', () => {
    test('motor lock: never an empty slot an enabled condition uses as activator or operand', () => {
        const lc = empty();
        lc[10] = { ...E, enabled: 1, activatorId: 0, operation: 1, operandAType: LC.OPERAND_LC, operandAValue: 2 };
        lc[11] = { ...E, activatorId: 1 }; // disabled: refers to nothing
        assert.deepEqual(slots(planLogicConditions(EDF, lc, null)), [1, 3, 4, 5]);
    });

    test('camber conditions: the same', () => {
        const lc = empty();
        lc[20] = { ...E, enabled: 1, operation: 1, operandBType: LC.OPERAND_LC, operandBValue: 0 };
        const p = planLogicConditions(CAMBER, lc, null);
        assert.ok(p.conditions.length > 0);
        assert.ok(!slots(p).includes(0), `slots ${slots(p)}`);
    });

    test('nor a slot a servo rule of the other mixer profile switches with', () => {
        const other = [{ target: 3, input: 0, rate: 100, speed: 0, condition: 1 }, { target: 4, input: 0, rate: 0, speed: 0, condition: 2 }];
        assert.deepEqual(slots(planLogicConditions(EDF, empty(), null, other)), [0, 2, 3, 4]);
    });

    test('too few slots left by that: the existing message', () => {
        const lc = empty(5);
        lc[4] = { ...E, enabled: 1, activatorId: 0, operation: 1 };
        const p = planLogicConditions(EDF, lc, null);
        assert.equal(p.problems[0]?.code, 'NO_FREE_LOGIC_CONDITIONS');
        assert.deepEqual(p.conditions, []);
    });

    test('the wizard\'s own previous conditions do not block their slots for the next run', () => {
        const first = planLogicConditions(EDF, empty(), null);
        const fc = empty();
        first.conditions.forEach(({ index, role, ...c }) => { fc[index] = c; });
        const again = planLogicConditions(EDF, fc, { lc: first.all, roles: first.roles });
        assert.deepEqual(slots(again), [0, 1, 2, 3]);
    });

    // the same build run again: what refers to the wizard's own slots finds its condition there again
    const again = (build, refer) => {
        const first = planLogicConditions(build, empty(), null);
        const fc = empty();
        first.conditions.forEach(({ index, role, ...c }) => { fc[index] = c; });
        const { lc = fc, otherRules = [] } = refer(first, fc);
        return { first, next: planLogicConditions(build, lc, { lc: first.all, roles: first.roles }, otherRules) };
    };

    test('A: a user condition gated on the motor lock\'s delay keeps working on a repeat run', () => {
        const { first, next } = again(EDF, (p, fc) => {
            fc[20] = { ...E, enabled: 1, activatorId: 1, operation: 1, operandAType: LC.OPERAND_RC_CHANNEL, operandAValue: 5, operandBValue: 1500 };
            return { lc: fc };
        });
        assert.deepEqual(slots(first), [0, 1, 2, 3]);
        assert.deepEqual(next.clears, []);
        assert.deepEqual(next.problems, []);
        assert.deepEqual(next.all.map((c) => c.index), [0, 1, 2, 3]);
    });

    test('B: the other profile\'s rules on the wizard\'s camber conditions keep them on a repeat run', () => {
        const GLIDER = { ailerons: 1, flaps: 1, camberFlaps: true, butterfly: true, fullSpanAilerons: true, tail: 'conventional', drive: 'nose' };
        const { first, next } = again(GLIDER, (p) => ({ otherRules: Object.values(p.ruleConditions).map((condition, i) => ({ target: i, input: 0, rate: 100, speed: 0, condition })) }));
        assert.ok(Object.keys(first.ruleConditions).length >= 3, JSON.stringify(first.ruleConditions));
        assert.deepEqual(next.clears, []);
        assert.deepEqual(next.ruleConditions, first.ruleConditions);
        assert.deepEqual(next.all.map((c) => c.index).sort((a, b) => a - b), first.all.map((c) => c.index).sort((a, b) => a - b));
    });

    test('the tab gives the planner the other profile\'s servo rules', () => {
        const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
        const from = tab.indexOf('function planLogic(');
        assert.match(tab.slice(from, tab.indexOf('\n}', from)), /planLogicConditions\([^;]*W\.otherRules, spoilerServos\)/s);
    });
});
