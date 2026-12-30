#!/usr/bin/env node
/**
 * Servo wizard: differential thrust of two (or more) wing motors in the Drive box.
 * The value is the yaw weight of the motor rules x 100. INAV's presets: 30 % with a tail,
 * 10 % on a flying wing (js/model.js presets 26/27). The FC's rules stay until the pilot moves
 * the slider; then the outer motors get the value and the others the same share of it.
 * motor_direction_inverted turns the yaw mix round (inav mixer.c motorYawMultiplier): sign -1.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as generator from '../js/servoWizardGenerator.js';
import { normalizeBuild, planMotorRules, diffThrustFor, motorRulesFor } from '../js/servoWizardGenerator.js';

const m = (yaw, throttle = 1) => ({ throttle, roll: 0, pitch: 0, yaw });
const yaws = (plan) => plan.rules.map((r) => r.yaw);
const TWIN = { tail: 'conventional', drive: 'twin' };
const WING = { tail: 'none', drive: 'twin' };

describe('build field', () => {
    test('only for two wing motors; a number 0..100, empty means not set', () => {
        assert.equal(normalizeBuild({ ...TWIN }).diffThrust, null);
        assert.equal(normalizeBuild({ ...TWIN, diffThrust: '35' }).diffThrust, 35);
        assert.equal(normalizeBuild({ ...TWIN, diffThrust: 150 }).diffThrust, 100);
        assert.equal(normalizeBuild({ ...TWIN, diffThrust: -5 }).diffThrust, 0);
        assert.equal(normalizeBuild({ ...TWIN, diffThrust: 0 }).diffThrust, 0);
        assert.equal(normalizeBuild({ ...TWIN, diffThrust: '' }).diffThrust, null);
        assert.equal(normalizeBuild({ ...TWIN, diffThrust: 'x' }).diffThrust, null);
        assert.equal(normalizeBuild({ drive: 'nose', diffThrust: 40 }).diffThrust, null);
    });
});

describe('the value the slider shows', () => {
    test('the preset value without twin rules on the FC: 30 % with a tail, 10 % on a flying wing', () => {
        assert.equal(diffThrustFor(TWIN, [m(0)]).percent, 30);
        assert.equal(diffThrustFor(WING, []).percent, 10);
    });

    test('the FC\'s twin rules: their outer yaw weight, also 0', () => {
        assert.equal(diffThrustFor(TWIN, [m(0.22), m(-0.22)]).percent, 22);
        assert.equal(diffThrustFor(TWIN, [m(0.3), m(0.1), m(-0.1), m(-0.3)]).percent, 30);
        assert.equal(diffThrustFor(TWIN, [m(0), m(0)]).percent, 0);
    });

    test('the pilot\'s value once set', () => {
        assert.equal(diffThrustFor({ ...TWIN, diffThrust: 55 }, [m(0.22), m(-0.22)]).percent, 55);
    });

    test('motors without yaw: locked, the mixer must give the sides first', () => {
        assert.deepEqual(diffThrustFor(TWIN, [m(0), m(0), m(0), m(0)]), { percent: 0, locked: true });
        assert.deepEqual(diffThrustFor({ ...TWIN, diffThrust: 40 }, [m(0), m(0), m(0)]), { percent: 0, locked: true });
        assert.deepEqual(diffThrustFor(TWIN, [m(0), m(0)]), { percent: 0, locked: true });
        assert.deepEqual(diffThrustFor({ ...TWIN, diffThrust: 30 }, [m(0), m(0)]), { percent: 0, locked: true });
        // one motor or none: new rules, their sides are the wizard's
        for (const rules of [[], [m(0)]]) assert.equal(diffThrustFor(TWIN, rules).locked, false);
    });

    test('rules that steer both ways give their value in any order, also with motor_direction_inverted', () => {
        assert.equal(diffThrustFor(TWIN, [m(-0.25), m(0.25)]).percent, 25);
        assert.equal(diffThrustFor(TWIN, [m(-0.3), m(0), m(0.3)]).percent, 30);
    });
});

describe('motor rules', () => {
    test('fresh twin: the preset rules with the slider\'s value, motor 1 with the sign', () => {
        assert.deepEqual(yaws(planMotorRules(TWIN, [])), [0.3, -0.3]);
        assert.deepEqual(yaws(planMotorRules({ ...TWIN, diffThrust: 45 }, [m(0)])), [0.45, -0.45]);
        assert.deepEqual(yaws(planMotorRules(WING, [], -1)), [-0.1, 0.1]);
        assert.deepEqual(motorRulesFor({ ...TWIN, diffThrust: 0 }).map((r) => r.yaw), [0, 0]);
    });

    test('the FC\'s rules stay while the slider is not moved, or moved to their own value', () => {
        const tuned = [m(0.22), m(-0.22)];
        assert.deepEqual(planMotorRules(TWIN, tuned), { rules: tuned, write: false, slots: 0 });
        assert.deepEqual(planMotorRules({ ...TWIN, diffThrust: 22 }, tuned), { rules: tuned, write: false, slots: 0 });
    });

    test('moved: both twin rules get the new value', () => {
        assert.deepEqual(planMotorRules({ ...TWIN, diffThrust: 40 }, [m(0.22), m(-0.22)]), { rules: [m(0.4), m(-0.4)], write: true, slots: 2 });
    });

    test('0 stays 0, also of two motors: their sides are not known', () => {
        const off = [m(0), m(0)];
        assert.deepEqual(planMotorRules(TWIN, off), { rules: off, write: false, slots: 0 });
        for (const sign of [1, -1]) {
            assert.deepEqual(planMotorRules({ ...TWIN, diffThrust: 30 }, off, sign), { rules: off, write: false, slots: 0 });
        }
        assert.deepEqual(yaws(planMotorRules({ ...TWIN, diffThrust: 0 }, [m(0.3), m(-0.3)])), [0, 0]);
    });

    // the wizard would put the thrust on the wrong side: right rudder, left turn
    for (const sign of [1, -1]) {
        test(`motor 1 on the right, set to 0 % and applied: the next run at 30 % writes no yaw (sign ${sign})`, () => {
            const first = planMotorRules({ ...TWIN, diffThrust: 0 }, [m(-0.3 * sign), m(0.3 * sign)], sign);
            assert.deepEqual([yaws(first), first.write], [[0, 0], true]);
            assert.deepEqual(diffThrustFor({ ...TWIN, diffThrust: 30 }, first.rules), { percent: 0, locked: true });
            const second = planMotorRules({ ...TWIN, diffThrust: 30 }, first.rules, sign);
            assert.deepEqual([yaws(second), second.write], [[0, 0], false]);
            // the way out: yaw values from the Mixer tab give the sides
            const entered = [m(-0.2 * sign), m(0.2 * sign)];
            assert.deepEqual(diffThrustFor(TWIN, entered), { percent: 20, locked: false });
            assert.deepEqual(yaws(planMotorRules({ ...TWIN, diffThrust: 30 }, entered, sign)), [-0.3 * sign, 0.3 * sign]);
        });
    }

    test('new rules of an FC with one motor or none: motor 1 is the left one, at the value set', () => {
        for (const now of [[], [m(0)]]) {
            assert.deepEqual(yaws(planMotorRules({ ...TWIN, diffThrust: 30 }, now)), [0.3, -0.3]);
            assert.deepEqual(yaws(planMotorRules({ ...TWIN, diffThrust: 30 }, now, -1)), [-0.3, 0.3]);
        }
    });

    test('three or more motors without yaw stay as they are, whatever the build says', () => {
        const four = [m(0), m(0), m(0), m(0)];
        assert.deepEqual(planMotorRules({ ...TWIN, diffThrust: 30 }, four), { rules: four, write: false, slots: 0 });
    });

    test('pulled to 0 and up again in the same run: the ratio of the rules before the run comes back', () => {
        const before = [m(0.3), m(0.15), m(-0.15), m(-0.3)];
        // the provisional mixer already wrote the build's rules at 0 %
        const written = [m(0), m(0), m(0), m(0)];
        assert.deepEqual(yaws(planMotorRules({ ...TWIN, diffThrust: 40 }, written, 1, before)), [0.4, 0.2, -0.2, -0.4]);
        assert.deepEqual(planMotorRules({ ...TWIN, diffThrust: 0 }, written, 1, before), { rules: written, write: false, slots: 0 });
        // not moved: the rules before the run go back
        assert.deepEqual(planMotorRules(TWIN, written, 1, before), { rules: before, write: true, slots: 4 });
        assert.deepEqual(diffThrustFor(TWIN, before).percent, 30);
    });

    test('more than two motors stay: the outer ones get the value, the others their share, a middle one 0', () => {
        const four = [m(0.3), m(0.15), m(-0.15), m(-0.3)];
        assert.deepEqual(planMotorRules(TWIN, four), { rules: four, write: false, slots: 0 });
        assert.deepEqual(planMotorRules({ ...TWIN, diffThrust: 60 }, four), { rules: [m(0.6), m(0.3), m(-0.3), m(-0.6)], write: true, slots: 4 });
        assert.deepEqual(yaws(planMotorRules({ ...TWIN, diffThrust: 50 }, [m(0.3), m(0), m(-0.3)])), [0.5, 0, -0.5]);
        assert.deepEqual(yaws(planMotorRules({ ...TWIN, diffThrust: 25 }, [m(0.1), m(0.2), m(-0.2), m(-0.1)])), [0.125, 0.25, -0.25, -0.125]);
    });

    test('rules that steer both ways stay in any order: the wizard never turns round what the pilot did not touch', () => {
        // motor 1 on the right wing, put right with motor_direction_inverted
        const corrected = [m(0.3), m(-0.3)];
        assert.deepEqual(planMotorRules(TWIN, corrected, -1), { rules: corrected, write: false, slots: 0 });
        assert.deepEqual(planMotorRules(TWIN, [m(-0.3), m(0.3)]), { rules: [m(-0.3), m(0.3)], write: false, slots: 0 });
        const three = [m(-0.3), m(0), m(0.3)];
        assert.deepEqual(planMotorRules(TWIN, three), { rules: three, write: false, slots: 0 });
        // moved: the sides stay as they were
        assert.deepEqual(yaws(planMotorRules({ ...TWIN, diffThrust: 40 }, three)), [-0.4, 0, 0.4]);
        assert.deepEqual(yaws(planMotorRules({ ...TWIN, diffThrust: 40 }, corrected, -1)), [0.4, -0.4]);
    });

    // yaw entered for one motor only, or with the same sign: the preset rules could turn round the
    // side the pilot entered
    for (const [a, b] of [[0, 0.3], [-0.3, 0], [0.3, 0.3]]) {
        test(`rules that do not steer both ways (${a} / ${b}) stay as they are, the slider is locked`, () => {
            const rules = [m(a), m(b)];
            for (const sign of [1, -1]) {
                for (const diffThrust of [null, 0, 30]) {
                    assert.deepEqual(planMotorRules({ ...TWIN, diffThrust }, rules, sign), { rules, write: false, slots: 0 });
                }
            }
            assert.deepEqual(diffThrustFor(TWIN, rules), { percent: 0, locked: true });
            assert.deepEqual(diffThrustFor({ ...TWIN, diffThrust: 30 }, rules), { percent: 0, locked: true });
        });
    }

    test('after the boot with the provisional mixer the build\'s rules already on the FC are not written again', () => {
        assert.deepEqual(planMotorRules(TWIN, [m(0.3), m(-0.3)], 1, [m(0)]), { rules: [m(0.3), m(-0.3)], write: false, slots: 0 });
    });
});

describe('sides found by the motor step of this run: measured is known', () => {
    // left +, right -; motor_direction_inverted turns both round
    const sided = (order, sign, weight) => order.map((side) => (side === 'L' ? sign * weight : -sign * weight) || 0);
    // the step of this run found them (sidesFound); an order kept from before does nothing
    const planMotorRules = (build, rules, sign) => {
        assert.deepEqual(generator.planMotorRules(build, rules, sign).rules, rules);
        return generator.planMotorRules(build, rules, sign, rules, true);
    };
    for (const order of [['L', 'R'], ['R', 'L']]) {
        for (const sign of [1, -1]) {
            const build = { ...TWIN, motorOrder: order };
            for (const [a, b] of [[0.3, 0.3], [-0.3, -0.3], [0, 0.3], [-0.3, 0]]) {
                test(`${a} / ${b}, motors ${order.join('')}, sign ${sign}: both sides, the old weight`, () => {
                    assert.deepEqual(yaws(planMotorRules(build, [m(a), m(b)], sign)), sided(order, sign, 0.3));
                    assert.deepEqual(yaws(planMotorRules({ ...build, diffThrust: 40 }, [m(a), m(b)], sign)), sided(order, sign, 0.4));
                    // the build page comes before the step: its slider stays locked for such rules
                    assert.deepEqual(diffThrustFor(build, [m(a), m(b)]), { percent: 0, locked: true });
                });
            }
            test(`0 / 0, motors ${order.join('')}, sign ${sign}: stays 0 without a differential thrust set`, () => {
                const off = [m(0), m(0)];
                assert.deepEqual(planMotorRules(build, off, sign), { rules: off, write: false, slots: 0 });
                assert.deepEqual(yaws(planMotorRules({ ...build, diffThrust: 30 }, off, sign)), sided(order, sign, 0.3));
            });
            test(`behind -1 placeholders, motors ${order.join('')}, sign ${sign}: on the slots of the motors`, () => {
                const hold = m(0, -1);
                assert.deepEqual(planMotorRules(build, [hold, hold, m(0.3), m(0.3)], sign).rules, [hold, hold, ...sided(order, sign, 0.3).map((y) => m(y))]);
                // sides known the other way round: swapped whole, tuned weights and all, measured or not
                const known = sided(order, sign, 1).map((s, i) => m(-s * [0.3, 0.25][i]));
                for (const measured of [false, true]) {
                    assert.deepEqual(generator.planMotorRules(build, [hold, ...known], sign, [hold, ...known], measured).rules, [hold, known[1], known[0]]);
                }
            });
        }
    }
});

// Functions of the tab, cut out of its source (the module needs the browser)
const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
const cut = (start) => { const from = tab.indexOf(start); assert.ok(from >= 0, start); return tab.slice(from, tab.indexOf('\n}', from) + 2); };

describe('the tab', () => {
    test('motor_direction_inverted from the mixer config the tab reads anyway (MSP2_INAV_MIXER)', () => {
        const motorSign = new Function('FC', `${cut('function motorSign() {')}\nreturn motorSign;`);
        assert.equal(motorSign({ MIXER_CONFIG: { yawMotorDirection: 1 } })(), -1);
        assert.equal(motorSign({ MIXER_CONFIG: { yawMotorDirection: 0 } })(), 1);
    });

    test('the build page starts with the FC\'s value: a stored or earlier slider value never overrides it', () => {
        const stored = { ...TWIN, ailerons: 1, diffThrust: 40 };
        const env = { W: {}, fcKey: () => 'FC-1', startBuild: (b) => normalizeBuild(b), loadSavedBuild: () => stored, storedBuild: () => stored, normalizeBuild };
        const pageBuild = new Function(...Object.keys(env), `${cut('function buildPageBuild(preset) {')}\nreturn buildPageBuild;`)(...Object.values(env));
        assert.equal(pageBuild(26).diffThrust, null, 'from the store');
        Object.assign(env.W, { build: { ...stored }, buildFc: 'FC-1', buildPreset: 26 });
        assert.equal(pageBuild(26).diffThrust, null, 'earlier in this session (an aborted run)');
        assert.equal(pageBuild(26).ailerons, 1);
    });
});
