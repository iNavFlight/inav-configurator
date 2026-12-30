#!/usr/bin/env node
/**
 * Motor reorder dialog (Outputs tab, js/motorReorderDialog.js): the pure parts in
 * js/motorReorder.js and the click targets in js/motorPositions.js.
 *
 * Expected values are worked out by hand from the preset rules in js/model.js and
 * the wire encoding of MSP2_COMMON_SET_MOTOR_MIXER (value + 2, times 1000, fraction
 * dropped), not computed with the code under test.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeHarness } from './helpers/harness.mjs';
import { motorWord } from './helpers/firmwareMotor.mjs';

import {
    MOTOR_REORDER_MAX_MOTORS, REORDER_REASON, motorRuleWireValues, matchRulesToPositions,
    getReorderAvailability, nextUnassignedOutput, assignPosition, isCompleteAssignment, reorderMotorRules,
    isValidMotorPositions, reorderMotorRulesByIndex, motorSpinDirection,
} from '../js/motorReorder.js';
import { getMotorPositions } from '../js/motorPositions.js';

// Real MotorMixRule and the real presets, with the Vite-style imports pointed at files.
const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'motor-reorder.test.mjs', 'motor-reorder-');
const helpersUrl = pathToFileURL(join(repoRoot, 'js/helpers.js')).href;
const servoRuleUrl = pathToFileURL(join(repoRoot, 'js/servoMixRule.js')).href;
const motorRuleUrl = rewriteAndWrite('js/motorMixRule.js',
    [[/'\.\/helpers'/, `'${helpersUrl}'`, './helpers']], 'motorMixRule');
const modelUrl = rewriteAndWrite('js/model.js', [
    [/'\.\/motorMixRule'/, `'${motorRuleUrl}'`, './motorMixRule'],
    [/'\.\/servoMixRule'/, `'${servoRuleUrl}'`, './servoMixRule'],
], 'model');
const { default: MotorMixRule } = await import(motorRuleUrl);
const { mixer, PLATFORM } = await import(modelUrl);

const preset = image => mixer.getList().find(m => m.image === image && m.motorMixer.length > 0);

// What the FC holds after the Configurator sent `rule` and read it back:
// the wire value goes up, MSP2_COMMON_MOTOR_MIXER brings it back (MSPHelper.js).
function viaFc(rule) {
    const [t, r, p, y] = motorRuleWireValues(rule);
    const back = new MotorMixRule(0, 0, 0, 0);
    back.fromMsp(...[t, r, p, y].map((word) => motorWord(word / 1000 - 2)));
    return back;
}

const wire = rules => rules.map(motorRuleWireValues);

// Hand-encoded wire values of the Quad X arms (js/model.js: REAR_R, FRONT_R, REAR_L, FRONT_L)
const QX = {
    REAR_R:  [3000, 1000, 3000, 1000],   // 1, -1,  1, -1
    FRONT_R: [3000, 1000, 1000, 3000],   // 1, -1, -1,  1
    REAR_L:  [3000, 3000, 3000, 3000],   // 1,  1,  1,  1
    FRONT_L: [3000, 3000, 1000, 1000],   // 1,  1, -1, -1
};

describe('wire values', () => {
    test('the fraction is dropped like sendMotorMixer() does', () => {
        // -0.866025 + 2 = 1.133975 -> 1133.975 -> 1133
        assert.deepEqual(motorRuleWireValues(new MotorMixRule(1, -1, 0.5, -0.866025)), [3000, 1000, 2500, 1133]);
    });

    test('Quad X preset encodes as worked out by hand', () => {
        assert.deepEqual(wire(preset('quad_x').motorMixer), [QX.REAR_R, QX.FRONT_R, QX.REAR_L, QX.FRONT_L]);
    });
});

describe('matching FC rules to preset positions', () => {
    const qx = preset('quad_x').motorMixer;

    test('same order -> identity', () => {
        assert.deepEqual(matchRulesToPositions(qx, qx.map(viaFc)), [0, 1, 2, 3]);
    });

    test('FC holds the preset rules in another order', () => {
        // FC rule 0 = FRONT_L, 1 = REAR_R, 2 = FRONT_R, 3 = REAR_L
        const fc = [qx[3], qx[0], qx[1], qx[2]].map(viaFc);
        // REAR_R is FC rule 1, FRONT_R 2, REAR_L 3, FRONT_L 0
        assert.deepEqual(matchRulesToPositions(qx, fc), [1, 2, 3, 0]);
    });

    test('an edited rule, a missing rule or another frame -> null', () => {
        const edited = qx.map(viaFc);
        edited[2] = new MotorMixRule(1, 1, 1, 0.9);
        assert.equal(matchRulesToPositions(qx, edited), null);
        assert.equal(matchRulesToPositions(qx, qx.slice(0, 3).map(viaFc)), null);
        assert.equal(matchRulesToPositions(qx, preset('vtail_quad').motorMixer.map(viaFc)), null);
        assert.equal(matchRulesToPositions(qx, []), null);
        assert.equal(matchRulesToPositions([], []), null);
    });

    test('a rule twice is not a permutation', () => {
        const fc = [qx[0], qx[0], qx[2], qx[3]].map(viaFc);
        assert.equal(matchRulesToPositions(qx, fc), null);
    });

    test('an extra FC rule is not a permutation', () => {
        assert.equal(matchRulesToPositions(qx.slice(0, 3), qx.map(viaFc)), null);
    });

    test('identical rules on two arms are matched to two different FC rules', () => {
        // Like Hex H's RIGHT and LEFT arms (both 1, 0, 0, 0)
        const same = new MotorMixRule(1, 0, 0, 0);
        const presetRules = [same, same, qx[0]];
        assert.deepEqual(matchRulesToPositions(presetRules, presetRules.map(viaFc)), [0, 1, 2]);
    });
});

const ALL_IMAGES = [...new Set(mixer.getList().map(m => m.image))].filter(image => getMotorPositions(image));

describe('every frame with click targets', () => {
    for (const image of ALL_IMAGES) {
        test(`${image}: preset, targets, FC round trip`, () => {
            const p = preset(image);
            const positions = getMotorPositions(image);
            assert.equal(positions.length, p.motorMixer.length);
            assert.ok(positions.length <= MOTOR_REORDER_MAX_MOTORS);

            // Loaded preset on the FC, read back: matched in order, and sending the
            // read-back rules puts exactly the preset's numbers on the wire again.
            const fc = p.motorMixer.map(viaFc);
            assert.deepEqual(matchRulesToPositions(p.motorMixer, fc), positions.map((_, i) => i));
            assert.deepEqual(wire(fc), wire(p.motorMixer));
        });
    }
});

describe('clicks', () => {
    test('outputs are located in order', () => {
        assert.equal(nextUnassignedOutput([], 4), 0);
        assert.equal(nextUnassignedOutput([2], 4), 1);
        assert.equal(nextUnassignedOutput([2, 0, 3, 1], 4), -1);
    });

    test('a click records the position for the output being located', () => {
        assert.deepEqual(assignPosition([], 4, 3), [3]);
        assert.deepEqual(assignPosition([3], 4, 0), [3, 0]);
    });

    test('a second click on a taken position is ignored', () => {
        const a = [3, 0];
        assert.equal(assignPosition(a, 4, 3), a);
        assert.equal(assignPosition(a, 4, 0), a);
    });

    test('a click off the targets or after the last motor is ignored', () => {
        const a = [3];
        assert.equal(assignPosition(a, 4, 4), a);
        assert.equal(assignPosition(a, 4, -1), a);
        assert.equal(assignPosition(a, 4, NaN), a);
        assert.equal(assignPosition(a, 4, undefined), a);
        const full = [3, 0, 1, 2];
        assert.equal(assignPosition(full, 4, 0), full);
    });

    test('complete means every output once and every position once', () => {
        assert.equal(isCompleteAssignment([3, 0, 1, 2], 4), true);
        assert.equal(isCompleteAssignment([3, 0, 1], 4), false);        // a motor missing
        assert.equal(isCompleteAssignment([3, 0, 1, 1], 4), false);     // a position twice
        assert.equal(isCompleteAssignment([3, 0, 1, 4], 4), false);     // off the frame
        assert.equal(isCompleteAssignment([3, 0, 1, 2, 4], 4), false);  // too many
        assert.equal(isCompleteAssignment([3, 0, 1.5, 2], 4), false);
        assert.equal(isCompleteAssignment([], 0), false);
        assert.equal(isCompleteAssignment(null, 4), false);
    });
});

describe('reordering', () => {
    const qx = preset('quad_x').motorMixer;
    // Wiring on the frame: output 0 sits on FRONT_L (position 3), output 1 on REAR_R (0),
    // output 2 on FRONT_R (1), output 3 on REAR_L (2).
    const clicks = [3, 0, 1, 2];
    const expected = [QX.FRONT_L, QX.REAR_R, QX.FRONT_R, QX.REAR_L];

    test('Quad X from the preset order', () => {
        const fc = qx.map(viaFc);
        assert.deepEqual(wire(reorderMotorRules(fc, [0, 1, 2, 3], clicks)), expected);
    });

    test('Quad X when the FC rules are already shuffled: the arms decide, not the old order', () => {
        const fc = [qx[3], qx[0], qx[1], qx[2]].map(viaFc);
        assert.deepEqual(wire(reorderMotorRules(fc, matchRulesToPositions(qx, fc), clicks)), expected);
    });

    test('the FC rule objects are reused, not rebuilt from the preset', () => {
        const fc = qx.map(viaFc);
        const out = reorderMotorRules(fc, [0, 1, 2, 3], clicks);
        assert.equal(out[0], fc[3]);
        assert.equal(out[1], fc[0]);
    });

    test('a missing or a double click gives nothing to save', () => {
        const fc = qx.map(viaFc);
        assert.equal(reorderMotorRules(fc, [0, 1, 2, 3], [3, 0, 1]), null);
        assert.equal(reorderMotorRules(fc, [0, 1, 2, 3], [3, 0, 0, 2]), null);
        assert.equal(reorderMotorRules(fc, [0, 1, 2, 3], []), null);
        assert.equal(reorderMotorRules(fc, null, clicks), null);
        assert.equal(reorderMotorRules(fc, [0, 1, 1, 3], clicks), null);
    });

    test('Octo X8: upper and lower rear right swapped', () => {
        const x8 = preset('octo_x8').motorMixer;
        // output 0 sits on UNDER_REAR_R (position 4), output 4 on REAR_R (position 0)
        const out = wire(reorderMotorRules(x8.map(viaFc), [0, 1, 2, 3, 4, 5, 6, 7], [4, 1, 2, 3, 0, 5, 6, 7]));
        assert.deepEqual(out[0], [3000, 1000, 3000, 3000]);   // UNDER_REAR_R  1, -1,  1,  1
        assert.deepEqual(out[4], [3000, 1000, 3000, 1000]);   // REAR_R        1, -1,  1, -1
        assert.deepEqual(out[1], [3000, 1000, 1000, 3000]);   // FRONT_R unchanged
    });

    test('Y6: upper rear and lower rear swapped', () => {
        const y6 = preset('y6').motorMixer;
        const out = wire(reorderMotorRules(y6.map(viaFc), [0, 1, 2, 3, 4, 5], [3, 1, 2, 0, 4, 5]));
        // UNDER_REAR 1, 0, 1.333333, -1 -> 3000, 2000, 3333, 1000
        assert.deepEqual(out[0], [3000, 2000, 3333, 1000]);
        // REAR 1, 0, 1.333333, 1 -> 3000, 2000, 3333, 3000
        assert.deepEqual(out[3], [3000, 2000, 3333, 3000]);
    });

    test('Y4: rear top and rear bottom swapped', () => {
        const y4 = preset('y4').motorMixer;
        const out = wire(reorderMotorRules(y4.map(viaFc), [0, 1, 2, 3], [2, 1, 0, 3]));
        assert.deepEqual(out[0], [3000, 2000, 3000, 3000]);   // REAR_BOTTOM 1, 0, 1,  1
        assert.deepEqual(out[2], [3000, 2000, 3000, 1000]);   // REAR_TOP    1, 0, 1, -1
    });

    // Every frame, many wirings: the result is always the FC's own rules in a new
    // order (a permutation, values untouched), and output i gets the rule of the arm
    // clicked for it.
    function* permutations(n) {
        const a = [...Array(n).keys()];
        const c = new Array(n).fill(0);
        yield a.slice();
        let i = 1;
        while (i < n) {
            if (c[i] < i) {
                const j = i % 2 ? c[i] : 0;
                [a[j], a[i]] = [a[i], a[j]];
                yield a.slice();
                c[i]++;
                i = 1;
            } else {
                c[i] = 0;
                i++;
            }
        }
    }

    for (const image of ALL_IMAGES) {
        test(`${image}: every wiring gives a permutation of the FC rules`, () => {
            const p = preset(image).motorMixer;
            const fc = p.map(viaFc);
            const positionToCurrent = matchRulesToPositions(p, fc);
            let count = 0;
            for (const clicksForOutputs of permutations(p.length)) {
                if (count++ % 97 !== 0 && p.length > 6) continue;   // sample the 40320 octo wirings
                const out = reorderMotorRules(fc, positionToCurrent, clicksForOutputs);
                assert.deepEqual([...out].sort((a, b) => fc.indexOf(a) - fc.indexOf(b)), fc);
                out.forEach((rule, output) => {
                    assert.deepEqual(motorRuleWireValues(rule), motorRuleWireValues(p[clicksForOutputs[output]]));
                });
            }
        });
    }
});

describe('when the dialog is offered', () => {
    const qx = preset('quad_x');
    const ok = {
        firmwareSupport: true,
        isMultirotor: true,
        preset: qx,
        positions: getMotorPositions('quad_x'),
        motorRules: qx.motorMixer.map(viaFc),
        armed: false,
    };
    const reason = overrides => getReorderAvailability({ ...ok, ...overrides }).reason;

    test('everything fits', () => {
        const result = getReorderAvailability(ok);
        assert.equal(result.available, true);
        assert.deepEqual(result.positionToCurrent, [0, 1, 2, 3]);
    });

    test('firmware probe pending or failed (10.0 without #12247)', () => {
        assert.equal(reason({ firmwareSupport: null }), REORDER_REASON.CHECKING_FIRMWARE);
        assert.equal(reason({ firmwareSupport: false }), REORDER_REASON.FIRMWARE);
        assert.equal(getReorderAvailability({ ...ok, firmwareSupport: false }).available, false);
    });

    test('not a multirotor', () => {
        assert.equal(reason({ isMultirotor: false }), REORDER_REASON.PLATFORM);
    });

    test('preset without a frame picture (custom, Hex H) or no preset', () => {
        const custom = mixer.getList().find(m => m.name === 'Hex H');
        assert.equal(reason({ preset: custom, positions: getMotorPositions(custom.image) }), REORDER_REASON.PRESET);
        assert.equal(reason({ preset: false, positions: null }), REORDER_REASON.PRESET);
    });

    test('custom mixer with another motor count', () => {
        const five = [...qx.motorMixer, new MotorMixRule(1, 0, 0, 0)].map(viaFc);
        assert.equal(reason({ motorRules: five }), REORDER_REASON.MOTOR_COUNT);
        assert.equal(reason({ motorRules: [] }), REORDER_REASON.MOTOR_COUNT);
    });

    test('more than 8 motors', () => {
        const nine = Array.from({ length: 9 }, () => new MotorMixRule(1, 0, 0, 0));
        assert.equal(reason({ motorRules: nine }), REORDER_REASON.TOO_MANY_MOTORS);
    });

    test('same count but edited rules', () => {
        const edited = qx.motorMixer.map(viaFc);
        edited[0] = new MotorMixRule(1, -1, 1, -0.5);
        assert.equal(reason({ motorRules: edited }), REORDER_REASON.RULES_DIFFER);
    });

    test('armed', () => {
        assert.equal(reason({ armed: true }), REORDER_REASON.ARMED);
    });

    test('tricopter preset counts as multirotor frame', () => {
        const tri = preset('tri');
        assert.equal(tri.platform, PLATFORM.TRICOPTER);
        const result = getReorderAvailability({
            ...ok, preset: tri, positions: getMotorPositions('tri'), motorRules: tri.motorMixer.map(viaFc),
        });
        assert.equal(result.available, true);
    });
});

describe('click targets', () => {
    test('every multirotor and tricopter preset with a picture has targets', () => {
        const without = mixer.getList()
            .filter(m => m.platform === PLATFORM.MULTIROTOR || m.platform === PLATFORM.TRICOPTER)
            .filter(m => !getMotorPositions(m.image))
            .map(m => m.name);
        assert.deepEqual(without, ['Hex H']);    // no picture: image 'custom'
        assert.equal(getMotorPositions('custom'), null);
        assert.equal(getMotorPositions('toString'), null);
    });

    // Prop circles as drawn in the SVGs (radius 28). The path of each starts at
    // the circle's rightmost point and goes down, relative ("m <cx+28>,<cy> c 0,15.46")
    // or absolute ("M <cx+28>,<cy> C <cx+28>,<cy+15.46>").
    function svgCircleCentres(image) {
        const svg = readFileSync(join(repoRoot, 'resources/motor_order', image + '.svg'), 'utf8');
        const centres = new Set();
        for (const m of svg.matchAll(/\sd="[mM] ?([\d.]+)[ ,]([\d.]+) (?:c ?0,15\.46|C ?\1,[\d.]+)/g)) {
            centres.add(`${Number(m[1]) - 28},${Number(m[2])}`);
        }
        return centres;
    }

    // Circle of each motor, read off the rendered pictures (motor number i + 1 drawn
    // in circle i), which is also the order of the preset rules in js/model.js.
    const CIRCLES = {
        octo_x8: [[150, 150], [150, 50], [50, 150], [50, 50], [170, 170], [170, 30], [30, 170], [30, 30]],
        y6: [[100, 140], [145, 55], [55, 55], [100, 170], [170, 30], [30, 30]],
        y4: [[100, 140], [160, 40], [100, 170], [40, 40]],
    };
    const R = 28;
    const SMALL_TARGET = 28;
    const dist = (a, b) => Math.hypot(a[0] - b.x, a[1] - b.y);

    for (const image of Object.keys(CIRCLES)) {
        test(`${image}: each target lies on its own prop circle and on no other`, () => {
            const drawn = svgCircleCentres(image);
            assert.deepEqual([...drawn].sort(), CIRCLES[image].map(c => c.join(',')).sort());

            const targets = getMotorPositions(image);
            targets.forEach((target, i) => {
                CIRCLES[image].forEach((circle, j) => {
                    const inside = dist(circle, target) < R;
                    assert.equal(inside, i === j, `target ${i + 1} vs circle ${j + 1}`);
                });
                // the whole target stays on the 200x200 picture
                assert.ok(target.x - SMALL_TARGET / 2 >= 0 && target.x + SMALL_TARGET / 2 <= 200);
                assert.ok(target.y - SMALL_TARGET / 2 >= 0 && target.y + SMALL_TARGET / 2 <= 200);
            });
            // targets do not overlap each other
            for (let i = 0; i < targets.length; i++) {
                for (let j = i + 1; j < targets.length; j++) {
                    assert.ok(Math.hypot(targets[i].x - targets[j].x, targets[i].y - targets[j].y) >= SMALL_TARGET);
                }
            }
        });
    }
});

// Callers other than the Outputs tab (e.g. a VTOL setup) pass their own click
// targets and match positions to rules by index.
describe('own positions from another caller', () => {
    test('positions the dialog accepts', () => {
        assert.equal(isValidMotorPositions([{ x: 0, y: 0 }, { x: 200, y: 200 }]), true);
        assert.equal(isValidMotorPositions([{ x: 100, y: 40 }]), true);
        assert.equal(isValidMotorPositions(Array.from({ length: 8 }, (_, i) => ({ x: 20 * i, y: 50 }))), true);
    });

    test('positions the dialog refuses', () => {
        assert.equal(isValidMotorPositions(null), false);
        assert.equal(isValidMotorPositions([]), false);
        assert.equal(isValidMotorPositions(Array.from({ length: 9 }, (_, i) => ({ x: 20 * i, y: 50 }))), false);
        assert.equal(isValidMotorPositions([{ x: 100 }]), false);
        assert.equal(isValidMotorPositions([{ x: 100, y: NaN }]), false);
        assert.equal(isValidMotorPositions([{ x: '100', y: 50 }]), false);
        assert.equal(isValidMotorPositions([{ x: -1, y: 50 }]), false);
        assert.equal(isValidMotorPositions([{ x: 100, y: 201 }]), false);
        assert.equal(isValidMotorPositions([null]), false);
    });

    // Two mixer profiles of one VTOL with four motors: in the airplane profile all
    // four have the same throttle-only rule, so the values cannot tell them apart;
    // in the multirotor profile they are the Quad X arms. Rule p is motor p in both.
    const airplane = () => [1, 1, 1, 1].map(t => new MotorMixRule(t, 0, 0, 0));
    const hover = () => preset('quad_x').motorMixer.map(viaFc);
    // Output 0 sits on motor 3, output 1 on motor 0, output 2 on motor 1, output 3 on motor 2.
    const clicks = [3, 0, 1, 2];

    test('value matching cannot place the airplane profile', () => {
        const rules = airplane();
        // Any order matches: the matching cannot tell which output is which motor.
        assert.deepEqual(matchRulesToPositions(rules, rules), [0, 1, 2, 3]);
        assert.deepEqual(matchRulesToPositions(rules, [rules[3], rules[0], rules[1], rules[2]]), [0, 1, 2, 3]);
    });

    test('the same clicks reorder both profiles alike', () => {
        const plane = airplane();
        const mc = hover();
        const planeOut = reorderMotorRulesByIndex(plane, clicks);
        const mcOut = reorderMotorRulesByIndex(mc, clicks);
        // the rule objects say which motor each output now drives, in both profiles
        assert.deepEqual(planeOut.map(rule => plane.indexOf(rule)), clicks);
        assert.deepEqual(mcOut.map(rule => mc.indexOf(rule)), clicks);
        assert.deepEqual(wire(mcOut), [QX.FRONT_L, QX.REAR_R, QX.FRONT_R, QX.REAR_L]);
    });

    test('nothing to save from an incomplete or double assignment', () => {
        assert.equal(reorderMotorRulesByIndex(hover(), [3, 0, 1]), null);
        assert.equal(reorderMotorRulesByIndex(hover(), [3, 3, 1, 2]), null);
        assert.equal(reorderMotorRulesByIndex([], []), null);
        assert.equal(reorderMotorRulesByIndex(null, clicks), null);
    });
});

describe('direction each motor has to turn', () => {
    test('from the yaw weight and motor_direction_inverted', () => {
        assert.equal(motorSpinDirection(1, false), 'ccw');
        assert.equal(motorSpinDirection(-1, false), 'cw');
        assert.equal(motorSpinDirection(0.5, 0), 'ccw');
        assert.equal(motorSpinDirection(1, true), 'cw');
        assert.equal(motorSpinDirection(-1, 1), 'ccw');
        assert.equal(motorSpinDirection(0, false), null);
        assert.equal(motorSpinDirection(undefined, false), null);
        assert.equal(motorSpinDirection(NaN, true), null);
    });

    test('Quad X props-in is Betaflight\'s default: rear right CW, front right CCW, rear left CCW, front left CW', () => {
        const dirs = preset('quad_x').motorMixer.map(rule => motorSpinDirection(rule.getYaw(), false));
        assert.deepEqual(dirs, ['cw', 'ccw', 'ccw', 'cw']);
        assert.deepEqual(preset('quad_x').motorMixer.map(rule => motorSpinDirection(rule.getYaw(), true)),
            ['ccw', 'cw', 'cw', 'ccw']);
    });

    test('the rule values survive the round trip through the FC', () => {
        for (const image of ALL_IMAGES) {
            const p = preset(image).motorMixer;
            assert.deepEqual(p.map(viaFc).map(r => motorSpinDirection(r.getYaw(), false)),
                p.map(r => motorSpinDirection(r.getYaw(), false)), image);
        }
    });

    // The frame pictures draw an arrow on every propeller. Its tip and the two
    // strokes of its head ("M tip L a M tip L b") give the direction of travel;
    // the nearest click target is the motor it belongs to.
    function pictureDirections(image) {
        const svg = readFileSync(join(repoRoot, 'resources/motor_order', image + '.svg'), 'utf8');
        const n = '(-?[\\d.]+)';
        const head = new RegExp(`M ?${n}[ ,]${n} L ?${n}[ ,]${n} M ?\\1[ ,]\\2 L ?${n}[ ,]${n}`, 'g');
        const positions = getMotorPositions(image);
        const found = new Array(positions.length).fill(null);
        for (const [, ...v] of svg.matchAll(head)) {
            const [tx, ty, ax, ay, bx, by] = v.map(Number);
            const near = positions.map(p => Math.hypot(p.x - tx, p.y - ty));
            const motor = near.indexOf(Math.min(...near));
            if (near[motor] > 35) {
                continue;    // e.g. the arrow that marks the front
            }
            const travelX = -((ax - tx) + (bx - tx));
            const travelY = -((ay - ty) + (by - ty));
            const cross = (tx - positions[motor].x) * travelY - (ty - positions[motor].y) * travelX;
            found[motor] = cross > 0 ? 'cw' : 'ccw';    // y points down in the picture
        }
        return found;
    }

    for (const image of ['quad_x', 'hex_x', 'hex_p', 'vtail_quad']) {
        test(`${image}: the arrows in the picture agree with the yaw weights`, () => {
            const fromRules = preset(image).motorMixer.map(rule => motorSpinDirection(rule.getYaw(), false));
            assert.deepEqual(pictureDirections(image), fromRules);
        });
    }
});

// Index i of a frame's click targets is the arm of preset rule i (js/motorPositions.js).
// The rule's roll and pitch weights point to that arm: negative roll is right,
// positive pitch is rear, as in the Quad X rules (REAR_R = roll -1, pitch +1).
// Before 12.12.2026 Hex X, Hex +, Octo Flat X and Octo Flat + had their targets in
// another order (45 to 180 degrees off), so clicking the twitching motor gave
// it the rule of another arm.
describe('every click target sits on the arm of its rule', () => {
    for (const image of ALL_IMAGES) {
        test(image, () => {
            const rules = preset(image).motorMixer;
            const positions = getMotorPositions(image);
            rules.forEach((rule, i) => {
                const want = Math.atan2(rule.getPitch(), -rule.getRoll());
                const got = Math.atan2(positions[i].y - 100, positions[i].x - 100);
                let off = Math.abs(want - got) * 180 / Math.PI;
                if (off > 180) {
                    off = 360 - off;
                }
                // A-tail arms sit 34 degrees off the rule direction, the steepest frame
                assert.ok(off < 40, `motor ${i + 1}: ${off.toFixed(0)} degrees off`);
            });
        });
    }
});
