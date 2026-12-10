#!/usr/bin/env node
/**
 * Throws Wizard (js/servoDeflections.js): per control surface, left and right on their own, the
 * servo's min, middle and max in us, each independent of the others; nothing else of the servo
 * or the mixer.
 *
 * Which endpoint a direction uses: the generator's surface direction (up / right / extended
 * = +1) times the sign of the servo rate; +1 is max, -1 is min.
 * Firmware (inav maintenance-10.x servos.c:155-156, :840-871): scaleMax = (max - middle) / 500,
 * scaleMin = (middle - min) / 500; a mix of +-500 lands on the endpoint, a mix of 250 halfway.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { generate, SW_INPUT } from '../js/servoWizardGenerator.js';
import { servoBoxes, limitValue, sliderRange, changedServos, beyondAutotrim, surfaceDeflection, rampToward, RAMP_MS, RAMP_STEP_US } from '../js/servoDeflections.js';

const BUILD = { ailerons: 2, aileronFactors: [80, 100], flaps: 1, tail: 'conventional', spoilers: 'wing', drive: 'nose' };

// Servo per surface in build order (0, 1, ...); left side and elevator servo rate -100, the rest +100
function boxesOf(build = BUILD) {
    const { surfaces } = generate(build);
    const servoOf = Object.fromEntries(surfaces.map((s, i) => [s.id, i]));
    const servoConfig = Object.fromEntries(surfaces.map((s, i) => [i, { min: 1000, max: 2000, middle: 1500, rate: s.side === 'L' || s.role === 'elevator' ? -100 : 100 }]));
    return { surfaces, servoOf, servoConfig, boxes: servoBoxes(surfaces, servoOf, servoConfig) };
}
const rowsOf = ({ boxes }, id) => boxes.find((b) => b.surface.id === id).rows.map((r) => `${r.id}:${r.field}`);
const cfgOf = (patch = {}) => ({ min: 1000, max: 2000, middle: 1500, rate: 100, ...patch });

describe('boxes', () => {
    test('one per surface, left and right on their own, a pair side by side, outer aileron segment first', () => {
        const { boxes, servoOf } = boxesOf();
        assert.deepEqual(boxes.map((b) => b.surface.id),
            ['flap1L', 'flap1R', 'aileron2L', 'aileron2R', 'aileron1L', 'aileron1R', 'spoilerL', 'spoilerR', 'elevator', 'rudder']);
        for (const b of boxes) assert.equal(b.index, servoOf[b.surface.id]);
    });

    test('each with its two endpoints and the neutral point between them; the servo rate decides which endpoint is min', () => {
        const all = boxesOf();
        assert.deepEqual(rowsOf(all, 'aileron1R'), ['up:max', 'neutral:middle', 'down:min']);
        assert.deepEqual(rowsOf(all, 'aileron1L'), ['up:min', 'neutral:middle', 'down:max']);
        assert.deepEqual(rowsOf(all, 'elevator'), ['up:min', 'neutral:middle', 'down:max']);
        assert.deepEqual(rowsOf(all, 'rudder'), ['left:min', 'neutral:middle', 'right:max']);
        assert.deepEqual(rowsOf(all, 'spoilerR'), ['retracted:min', 'neutral:middle', 'extended:max']);
        assert.deepEqual(rowsOf(all, 'spoilerL'), ['retracted:max', 'neutral:middle', 'extended:min']);
    });

    test('V-tail panels and elevons: up / down', () => {
        assert.deepEqual(rowsOf(boxesOf({ ailerons: 1, tail: 'vtail', drive: 'nose' }), 'vtailR'), ['up:max', 'neutral:middle', 'down:min']);
        assert.deepEqual(rowsOf(boxesOf({ ailerons: 1, tail: 'none', drive: 'pusher' }), 'elevon1L'), ['up:min', 'neutral:middle', 'down:max']);
    });

    test('surfaces without a servo (skipped) are left out', () => {
        const { surfaces, servoOf, servoConfig } = boxesOf();
        const { rudder, ...rest } = servoOf;
        assert.ok(rudder > 0);
        assert.equal(servoBoxes(surfaces, rest, servoConfig).some((b) => b.surface.id === 'rudder'), false);
    });
});

describe('a value is limited by the other two and by the firmware, and moves neither', () => {
    test('the PWM range reaches 500..2500 us as on the Outputs tab', () => {
        assert.equal(limitValue(cfgOf(), 'min', 900), 900);
        assert.equal(limitValue(cfgOf(), 'max', 2100), 2100);
        assert.equal(limitValue(cfgOf(), 'min', 300), 500);
        assert.equal(limitValue(cfgOf(), 'max', 2600), 2500);
    });

    test('endpoints stop at the neutral point, the neutral point at the endpoints', () => {
        const cfg = cfgOf({ min: 1300, middle: 1540, max: 1700 });
        assert.equal(limitValue(cfg, 'min', 1600), 1540);
        assert.equal(limitValue(cfg, 'max', 1400), 1540);
        assert.equal(limitValue(cfg, 'middle', 1200), 1300);
        assert.equal(limitValue(cfg, 'middle', 1800), 1700);
        assert.equal(limitValue(cfg, 'middle', 1601), 1601);
        assert.equal(limitValue(cfg, 'max', 1650.4), 1650);
        assert.deepEqual(cfg, cfgOf({ min: 1300, middle: 1540, max: 1700 }));
    });

    test('from every valid start, any value keeps 500 <= min <= middle <= max <= 2500', () => {
        for (const start of [cfgOf(), cfgOf({ min: 500, middle: 500 }), cfgOf({ middle: 2500, max: 2500 }), cfgOf({ min: 1500, max: 1500 })]) {
            for (const field of ['min', 'middle', 'max']) {
                for (const us of [0, 500, 999, 1500, 1777, 2400, 9999]) {
                    const c = { ...start, [field]: limitValue(start, field, us) };
                    assert.ok(c.min >= 500 && c.min <= c.middle && c.middle <= c.max && c.max <= 2500, `${field} ${us}: ${JSON.stringify(c)}`);
                }
            }
        }
    });
});

describe('sliders', () => {
    test('1000..2000 us, wider only as far as a value lies outside', () => {
        assert.deepEqual(sliderRange(cfgOf({ min: 1300, max: 1700 })), { min: 1000, max: 2000 });
        assert.deepEqual(sliderRange(cfgOf({ min: 900, max: 2150 })), { min: 900, max: 2150 });
    });
});

describe('saving', () => {
    const loaded = { 1: cfgOf(), 2: cfgOf({ rate: -100, max: 1873 }), 3: cfgOf({ middle: 1520 }) };
    const edit = (index, patch) => ({ ...structuredClone(loaded), [index]: { ...loaded[index], ...patch } });

    test('only the changed servo is written, only the changed value differs, the servo rate stays', () => {
        assert.deepEqual(changedServos(loaded, edit(2, { middle: 1540 })), [{ index: 2, min: 1000, max: 1873, middle: 1540, rate: -100 }]);
        assert.deepEqual(changedServos(loaded, edit(1, { max: 2100 })), [{ index: 1, min: 1000, max: 2100, middle: 1500, rate: 100 }]);
    });

    test('nothing changed, or put back: nothing to write', () => {
        assert.deepEqual(changedServos(loaded, structuredClone(loaded)), []);
        assert.deepEqual(changedServos(loaded, edit(3, { middle: 1520 })), []);
    });
});

describe('autotrim', () => {
    const surfaceOf = (build) => (id) => generate(build).surfaces.find((s) => s.id === id);
    const byId = surfaceOf({ ...BUILD, differential: 'none' });

    test('warns beyond 1300..1700 us on surfaces with a stabilized roll or pitch rule only', () => {
        assert.equal(beyondAutotrim(byId('aileron1L'), cfgOf({ middle: 1701 })), true);
        assert.equal(beyondAutotrim(byId('elevator'), cfgOf({ middle: 1299 })), true);
        assert.equal(beyondAutotrim(byId('aileron1L'), cfgOf({ middle: 1700 })), false);
        assert.equal(beyondAutotrim(byId('elevator'), cfgOf({ middle: 1300 })), false);
        assert.equal(beyondAutotrim(byId('rudder'), cfgOf({ middle: 1800 })), false);
        assert.equal(beyondAutotrim(byId('spoilerL'), cfgOf({ middle: 1100 })), false);
        // differential by rules: they act on ROLL+ / ROLL-, which the firmware's autotrim passes over
        assert.equal(beyondAutotrim(surfaceOf({ ...BUILD, differential: 'rules' })('aileron1L'), cfgOf({ middle: 1800 })), false);
    });
});

describe('the 3D model follows the unlocked value', () => {
    test('an endpoint from the neutral point, the neutral point from 1500, in the surface direction, at most 1', () => {
        const cfg = cfgOf({ min: 1300, middle: 1550, max: 1800 });
        assert.equal(surfaceDeflection(cfg, 'max'), 0.5);
        assert.equal(surfaceDeflection(cfg, 'min'), -0.5);
        assert.equal(surfaceDeflection(cfg, 'middle'), 0.1);
        assert.equal(surfaceDeflection({ ...cfg, rate: -100 }, 'max'), -0.5);
        assert.equal(surfaceDeflection(cfgOf({ max: 2400 }), 'max'), 1);
    });
});

// Why endpoints and not weights: the endpoint is the output of a full mix on that side,
// whatever the rule weights (independent firmware mix, servos.c:840-871)
describe('the three values and the firmware mix', () => {
    function firmware(cfg, rate, stick) {
        const f32 = Math.fround;
        let s = Math.trunc(500 * stick * rate / 100);
        s = Math.trunc(cfg.rate * s / 100);
        const scale = s > 0 ? f32((cfg.max - cfg.middle) / 500) : f32((cfg.middle - cfg.min) / 500);
        s = Math.trunc(f32(s * scale));
        return Math.max(cfg.min, Math.min(cfg.max, s + cfg.middle));
    }

    test('full stick reaches each endpoint, the centred stick the neutral point, also beyond 1000..2000; weight 50 half the throw', () => {
        const cfg = cfgOf({ min: 900, middle: 1540, max: 2100 });
        assert.deepEqual([firmware(cfg, 100, 1), firmware(cfg, 100, 0), firmware(cfg, 100, -1)], [2100, 1540, 900]);
        assert.deepEqual([firmware(cfg, 50, 1), firmware(cfg, 50, -1)], [1820, 1220]);
    });
});

describe('slow servo movement', () => {
    test('at most 10 us per 50 ms step (200 us/s), exactly onto the goal, both ways', () => {
        assert.equal(RAMP_STEP_US * 1000 / RAMP_MS, 200);
        assert.equal(rampToward(1500, 1650), 1510);
        assert.equal(rampToward(1645, 1650), 1650);
        assert.equal(rampToward(1500, 1350), 1490);
        assert.equal(rampToward(1500, 1500), 1500);
        // 500 us of travel take 50 steps = 2.5 s
        let pos = 1500, n = 0;
        while (pos !== 2000) { pos = rampToward(pos, 2000); n++; }
        assert.equal(n, 50);
    });
});
