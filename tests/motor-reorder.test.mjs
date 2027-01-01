#!/usr/bin/env node
/**
 * Motor reorder dialog: its pure logic (js/motorReorder.js) and the click targets it shares with the
 * Mixer Wizard (js/motorPositions.js), against the presets of js/model.js and the frame pictures.
 *
 * Expected wire values are worked out by hand: (value + 2) * 1000, fraction dropped.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeHarness } from './helpers/harness.mjs';
import { motorWord } from './helpers/firmwareMotor.mjs';

import {
    REORDER_REASON, motorRuleWireValues, matchRulesToPositions, getReorderAvailability, reorderMotorRules, motorSpinDirection,
} from '../js/motorReorder.js';
import { getMotorPositions } from '../js/motorPositions.js';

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
const IMAGES = [...new Set(mixer.getList().map(m => m.image))].filter(getMotorPositions);

// The rule as the FC gives it back after the Configurator sent it
function viaFc(rule) {
    const back = new MotorMixRule(0, 0, 0, 0);
    back.fromMsp(...motorRuleWireValues(rule).map((word) => motorWord(word / 1000 - 2)));
    return back;
}
const wire = rules => rules.map(motorRuleWireValues);

const qx = preset('quad_x').motorMixer;
const REAR_R = [3000, 1000, 3000, 1000];    // 1, -1,  1, -1
const FRONT_R = [3000, 1000, 1000, 3000];   // 1, -1, -1,  1
const REAR_L = [3000, 3000, 3000, 3000];    // 1,  1,  1,  1
const FRONT_L = [3000, 3000, 1000, 1000];   // 1,  1, -1, -1

describe('matching FC rules to preset positions', () => {
    test('wire values: the fraction is dropped', () => {
        assert.deepEqual(wire(qx), [REAR_R, FRONT_R, REAR_L, FRONT_L]);
        assert.deepEqual(motorRuleWireValues(new MotorMixRule(1, -1, 0.5, -0.866025)), [3000, 1000, 2500, 1133]);
    });

    for (const image of IMAGES) {
        test(`${image}: the preset read back from the FC matches in order`, () => {
            const rules = preset(image).motorMixer;
            assert.deepEqual(matchRulesToPositions(rules, rules.map(viaFc)), getMotorPositions(image).map((_, i) => i));
        });
    }

    test('the preset rules in another order', () => {
        const fc = [qx[3], qx[0], qx[1], qx[2]].map(viaFc);
        assert.deepEqual(matchRulesToPositions(qx, fc), [1, 2, 3, 0]);
    });

    test('identical rules on two arms go to two different FC rules', () => {
        const side = new MotorMixRule(1, 0, 0, 0);  // like the left and right arm of Hex H
        assert.deepEqual(matchRulesToPositions([side, side, qx[0]], [side, qx[0], side]), [0, 2, 1]);
    });

    for (const [name, fc] of [
        ['an edited rule', [qx[0], qx[1], new MotorMixRule(1, 1, 1, 0.9), qx[3]]],
        ['a missing rule', qx.slice(0, 3)],
        ['an extra rule', [...qx, qx[0]]],
        ['a rule twice', [qx[0], qx[0], qx[2], qx[3]]],
        ['no rules', []],
    ]) {
        test(`${name}: no match`, () => {
            assert.equal(matchRulesToPositions(qx, fc), null);
        });
    }
});

describe('reordering', () => {
    // Output 0 sits front left, 1 rear right, 2 front right, 3 rear left
    const clicks = [3, 0, 1, 2];

    test('every output gets the rule of its arm, whatever order the FC had before', () => {
        for (const fc of [qx, [qx[3], qx[0], qx[1], qx[2]]]) {
            assert.deepEqual(wire(reorderMotorRules(fc, matchRulesToPositions(qx, fc), clicks)), [FRONT_L, REAR_R, FRONT_R, REAR_L]);
        }
    });

    test('Y4: rear top and rear bottom swapped', () => {
        const y4 = preset('y4').motorMixer;
        const out = wire(reorderMotorRules(y4, [0, 1, 2, 3], [2, 1, 0, 3]));
        assert.deepEqual(out[0], [3000, 2000, 3000, 3000]);   // REAR_BOTTOM 1, 0, 1,  1
        assert.deepEqual(out[2], [3000, 2000, 3000, 1000]);   // REAR_TOP    1, 0, 1, -1
    });

    test('a position missing, twice or off the frame: nothing to save', () => {
        for (const wrong of [[], [3, 0, 1], [3, 0, 0, 2], [3, 0, 1, 4], [3, 0, 1, 2, 2]]) {
            assert.equal(reorderMotorRules(qx, [0, 1, 2, 3], wrong), null);
        }
    });
});

describe('when the dialog is offered', () => {
    const ok = {
        firmwareSupport: true,
        isMultirotor: true,
        preset: preset('quad_x'),
        positions: getMotorPositions('quad_x'),
        motorRules: qx.map(viaFc),
        armed: false,
    };

    test('everything fits', () => {
        assert.deepEqual(getReorderAvailability(ok), { available: true, reason: null, positionToCurrent: [0, 1, 2, 3] });
    });

    for (const [name, change, reason] of [
        ['firmware without the motor wizard commands', { firmwareSupport: false }, REORDER_REASON.FIRMWARE],
        ['not a multirotor', { isMultirotor: false }, REORDER_REASON.PLATFORM],
        ['no preset', { preset: false, positions: null }, REORDER_REASON.PRESET],
        ['another motor count', { motorRules: [...qx, qx[0]] }, REORDER_REASON.MOTOR_COUNT],
        ['no motor rules', { motorRules: [] }, REORDER_REASON.MOTOR_COUNT],
        ['edited rules', { motorRules: [new MotorMixRule(1, -1, 1, -0.5), ...qx.slice(1)] }, REORDER_REASON.RULES_DIFFER],
        ['armed', { armed: true }, REORDER_REASON.ARMED],
    ]) {
        test(`${name}: refused`, () => {
            assert.deepEqual(getReorderAvailability({ ...ok, ...change }), { available: false, reason, positionToCurrent: null });
        });
    }
});

describe('click targets', () => {
    const angle = (x, y) => Math.atan2(y, x) * 180 / Math.PI;

    test('every multirotor and tricopter preset with a picture has one per motor', () => {
        const copters = mixer.getList().filter(m => [PLATFORM.MULTIROTOR, PLATFORM.TRICOPTER].includes(m.platform));
        assert.deepEqual(copters.filter(m => getMotorPositions(m.image)?.length !== m.motorMixer.length).map(m => m.name), ['Hex H']);
    });

    // Negative roll is right, positive pitch is rear, as in the Quad X rules
    for (const image of IMAGES) {
        test(`${image}: each target sits on the arm of its rule`, () => {
            preset(image).motorMixer.forEach((rule, i) => {
                const { x, y } = getMotorPositions(image)[i];
                const off = Math.abs(angle(-rule.getRoll(), rule.getPitch()) - angle(x - 100, y - 100));
                // A-tail arms sit 34 degrees off the direction of their rule, the most of all frames
                assert.ok(Math.min(off, 360 - off) < 40, `motor ${i + 1}: ${off.toFixed(0)} degrees off`);
            });
        });
    }

    // Prop circles as drawn in the pictures. The path of each starts at its rightmost point and goes down,
    // relative ("m <cx+28>,<cy> c 0,15.46") or absolute ("M <cx+28>,<cy> C <cx+28>,<cy+15.46>").
    const R = 28;
    function drawnCircles(image) {
        const svg = readFileSync(join(repoRoot, 'resources/motor_order', image + '.svg'), 'utf8');
        return new Set(Array.from(svg.matchAll(/\sd="[mM] ?([\d.]+)[ ,]([\d.]+) (?:c ?0,15\.46|C ?\1,[\d.]+)/g),
            m => `${Number(m[1]) - R},${Number(m[2])}`));
    }

    // Circle of each motor, read off the picture
    const CIRCLES = {
        octo_x8: [[150, 150], [150, 50], [50, 150], [50, 50], [170, 170], [170, 30], [30, 170], [30, 30]],
        y6: [[100, 140], [145, 55], [55, 55], [100, 170], [170, 30], [30, 30]],
        y4: [[100, 140], [160, 40], [100, 170], [40, 40]],
    };
    const BUTTON = 42;
    for (const [image, circles] of Object.entries(CIRCLES)) {
        test(`${image}: each target lies on its own prop circle only, and the buttons do not overlap`, () => {
            assert.deepEqual([...drawnCircles(image)].sort(), circles.map(String).sort());
            const targets = getMotorPositions(image);
            targets.forEach((target, i) => {
                circles.forEach(([x, y], j) => {
                    assert.equal(Math.hypot(x - target.x, y - target.y) < R, i === j, `target ${i + 1}, circle ${j + 1}`);
                });
                targets.slice(0, i).forEach((other, j) => {
                    assert.ok(Math.hypot(other.x - target.x, other.y - target.y) >= BUTTON, `targets ${i + 1} and ${j + 1}`);
                });
            });
        });
    }
});

describe('direction each motor has to turn', () => {
    test('from the yaw weight and motor_direction_inverted', () => {
        assert.equal(motorSpinDirection(1, 0), 'ccw');
        assert.equal(motorSpinDirection(-1, 0), 'cw');
        assert.equal(motorSpinDirection(1, 1), 'cw');
        assert.equal(motorSpinDirection(-1, 1), 'ccw');
        assert.equal(motorSpinDirection(0, 0), null);
    });

    // The pictures draw an arrow on every propeller. Its tip and the two strokes of its head
    // ("M tip L a M tip L b") give the direction of travel, the nearest target is its motor.
    function drawnDirections(image) {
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
                continue;    // the arrow that marks the front
            }
            const cross = (tx - positions[motor].x) * (2 * ty - ay - by) - (ty - positions[motor].y) * (2 * tx - ax - bx);
            found[motor] = cross > 0 ? 'cw' : 'ccw';    // y points down in the picture
        }
        return found;
    }

    for (const image of ['quad_x', 'hex_x', 'hex_p', 'vtail_quad']) {
        test(`${image}: the arrows in the picture agree with the yaw weights`, () => {
            assert.deepEqual(drawnDirections(image), preset(image).motorMixer.map(rule => motorSpinDirection(rule.getYaw(), 0)));
        });
    }
});
