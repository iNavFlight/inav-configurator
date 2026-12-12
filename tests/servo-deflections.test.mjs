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
import { generate, SW_INPUT, positionOutput, positionRate } from '../js/servoWizardGenerator.js';
import { servoBoxes, limitValue, sliderRange, changedServos, beyondAutotrim, surfaceDeflection, rampToward, RAMP_MS, RAMP_STEP_US,
    positionRules, loadedPositions, setPosition, changedRules, positionMemory } from '../js/servoDeflections.js';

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

/*
 * Camber and butterfly positions: the output of a MAX rule (500) alone in its switch position,
 * middle + trunc(trunc(servo rate x 5 x rate / 100) x scale of that side), clamped to min..max.
 * Spans of 125, 250, 375, 500 us give scales 0.25, 0.5, 0.75, 1 (exact as float).
 */
describe('a position and its rule rate', () => {
    const asym = cfgOf({ min: 1125, max: 1750 });   // below the middle 375 us (0.75), above 250 us (0.5)

    test('output of a rule rate: symmetric, asymmetric endpoints, reversed servo', () => {
        assert.deepEqual([10, -20, -40].map((r) => positionOutput(cfgOf(), r)), [1550, 1400, 1300]);
        assert.deepEqual([10, -20].map((r) => positionOutput(asym, r)), [1525, 1425]);
        // reversed servo: the same rule rate goes the other way, onto the other endpoint's scale:
        // -50 x 0.75 = -37.5, truncated to -37
        assert.deepEqual([10, -20].map((r) => positionOutput({ ...asym, rate: -100 }, r)), [1463, 1550]);
        // beyond the endpoint: clamped; 120 % x 500 = 600 us x 0.25
        assert.equal(positionOutput(cfgOf({ max: 1625 }), 120), 1625);
    });

    test('the scale is a float as in the firmware: 105 us / 500 and 72 us / 500 lose the last us (measured in SITL)', () => {
        // exact 300 x 0.21 = 63 and 375 x 0.144 = 54; SITL (maintenance-10.x) put out 1562 and 1553
        assert.equal(positionOutput(cfgOf({ max: 1605 }), 60), 1562);
        assert.equal(positionOutput(cfgOf({ max: 1572 }), 75), 1553);
    });

    test('rule rate of an output: the inverse, both servo directions, asymmetric endpoints', () => {
        assert.deepEqual([1550, 1400, 1300].map((us) => positionRate(cfgOf(), us)), [10, -20, -40]);
        assert.deepEqual([1525, 1425].map((us) => positionRate(asym, us)), [10, -20]);
        assert.deepEqual([1463, 1550].map((us) => positionRate({ ...asym, rate: -100 }, us)), [10, -20]);
    });

    test('whole %: the closest output (5 us per % here)', () => {
        assert.equal(positionRate(cfgOf(), 1523), 5);   // 1525 is 2 us off, 1520 3 us
        assert.equal(positionRate(cfgOf(), 1522), 4);   // 1520 is 2 us off
        assert.equal(positionRate(cfgOf(), 1477), -5);
    });

    test('limited to the endpoints and to +-1000 %, never 0 (it would end the rule list)', () => {
        assert.equal(positionRate(cfgOf(), 2400), 100);
        assert.equal(positionRate(cfgOf(), 600), -100);
        // servo rate 5 %, 125 us span: the endpoint needs 2000 %; 1000 % gives 5 x 5000 / 100 = 250 x 0.25 = 62 us
        const slow = cfgOf({ min: 1375, max: 1625, rate: 5 });
        assert.equal(positionRate(slow, 1625), 1000);
        assert.equal(positionRate(slow, 1375), -1000);
        assert.equal(positionOutput(slow, 1000), 1562);
        // on the middle: 1 % in the loaded rate's direction
        assert.equal(positionRate(cfgOf(), 1500), 1);
        assert.equal(positionRate(cfgOf(), 1500, -20), -1);
    });

    test('a rate that gives the wanted output stays (an untouched position is not rewritten)', () => {
        assert.equal(positionRate(cfgOf({ max: 1625 }), 1625, 120), 120);
        assert.equal(positionRate(cfgOf(), 1550, 10), 10);
        assert.equal(positionRate(cfgOf(), 1555, 10), 11);
    });

    test('a step on the page goes on to the next output that way, also across the middle; at the endpoint it stays', () => {
        const rule = { rate: 10 };
        assert.equal(setPosition(cfgOf(), 1551, rule, 1550).us, 1555);
        assert.equal(setPosition(cfgOf(), 1549, rule, 1550).us, 1545);
        assert.equal(setPosition(cfgOf({ rate: -100 }), 1551, { rate: -10 }, 1550).us, 1555);
        assert.equal(setPosition(cfgOf(), 1504, { rate: 1 }, 1505).us, 1495);
        assert.equal(setPosition(cfgOf(), 2001, { rate: 100 }, 2000).us, 2000);
        assert.equal(setPosition(cfgOf(), 1600, rule, 1550).us, 1600);
    });
});

describe('positions of a build', () => {
    // logic condition of each role's rules (lcRules in the store), by hand
    const LC_RULES = { camberSpeed: 4, camberThermal: 5, camberMid: 6, butterfly: 7 };
    // servo per surface in build order from 1; the FC's rules as the servo wizard writes them
    function onFc(build, lcRules = LC_RULES) {
        const { surfaces } = generate({ tail: 'conventional', drive: 'nose', ...build });
        const servoOf = Object.fromEntries(surfaces.map((s, i) => [s.id, i + 1]));
        const rules = surfaces.flatMap((s) => s.rules.map((r) => ({ target: servoOf[s.id], input: r.input, rate: r.weight, speed: 0,
            condition: r.when ? lcRules[r.when] : -1 })));
        const servoConfig = Object.fromEntries(surfaces.map((s) => [servoOf[s.id], cfgOf()]));
        return { surfaces, servoOf, rules, servoConfig };
    }
    const rolesOf = (fc, positions) => Object.fromEntries(Object.entries(fc.servoOf).filter(([, i]) => positions[i])
        .map(([id, i]) => [id, Object.keys(positions[i])]));
    const found = (build, lcRules) => {
        const fc = onFc(build, lcRules);
        return rolesOf(fc, positionRules(fc.surfaces, fc.servoOf, fc.rules, LC_RULES));
    };

    test('camber flaps: speed and thermal on the flaps; with butterfly also butterfly on flaps and ailerons, not on the elevator', () => {
        assert.deepEqual(found({ ailerons: 1, flaps: 1, butterfly: false }),
            { flap1L: ['camberSpeed', 'camberThermal'], flap1R: ['camberSpeed', 'camberThermal'] });
        assert.deepEqual(found({ ailerons: 1, flaps: 1 }), {
            flap1L: ['butterfly', 'camberSpeed', 'camberThermal'], aileron1L: ['butterfly'],
            flap1R: ['butterfly', 'camberSpeed', 'camberThermal'], aileron1R: ['butterfly'] });
    });

    test('flaperons: speed and thermal on the ailerons, also without flaps', () => {
        assert.deepEqual(found({ ailerons: 1, flaperons: true }),
            { aileron1L: ['camberSpeed', 'camberThermal'], aileron1R: ['camberSpeed', 'camberThermal'] });
    });

    test('none without camber or butterfly, with one servo for both ailerons, or without the role conditions', () => {
        assert.deepEqual(found({ ailerons: 2, flaps: 0 }), {});
        assert.deepEqual(found({ ailerons: 1, singleAileron: true, flaperons: true }), {});
        const fc = onFc({ ailerons: 1, flaps: 1 });
        assert.deepEqual(positionRules(fc.surfaces, fc.servoOf, fc.rules, undefined), {});
    });

    test('a rule changed on the Mixer tab to another condition is no longer a position; the slot is the FC rule\'s', () => {
        const fc = onFc({ ailerons: 1, flaps: 1, butterfly: false });
        // flap1L on servo 1: roll (camber middle), speed, thermal in slots 0..2
        fc.rules[1].condition = 9;
        const p = positionRules(fc.surfaces, fc.servoOf, fc.rules, LC_RULES);
        assert.deepEqual(Object.keys(p[1]), ['camberThermal']);
        assert.deepEqual(p[1].camberThermal, { slot: 2, target: 1, input: SW_INPUT.MAX, rate: -20, speed: 0, condition: 5 });
    });

    test('boxes: the positions after the endpoints and the neutral point, speed, thermal, butterfly', () => {
        const fc = onFc({ ailerons: 1, flaps: 1 });
        const boxes = servoBoxes(fc.surfaces, fc.servoOf, fc.servoConfig, positionRules(fc.surfaces, fc.servoOf, fc.rules, LC_RULES));
        const rows = (id) => boxes.find((b) => b.surface.id === id).rows.map((r) => `${r.id}:${r.field}`);
        assert.deepEqual(rows('flap1R'), ['up:max', 'neutral:middle', 'down:min', 'camberSpeed:camberSpeed', 'camberThermal:camberThermal', 'butterfly:butterfly']);
        assert.deepEqual(rows('aileron1R'), ['up:max', 'neutral:middle', 'down:min', 'butterfly:butterfly']);
        assert.deepEqual(rows('elevator'), ['up:max', 'neutral:middle', 'down:min']);
    });

    describe('saving positions', () => {
        const fc = onFc({ ailerons: 1, flaps: 1, butterfly: false });
        const positions = positionRules(fc.surfaces, fc.servoOf, fc.rules, LC_RULES);
        const loaded = loadedPositions(positions, fc.servoConfig);
        const write = (edited, us) => changedRules(positions, { ...fc.servoConfig, ...edited }, { ...structuredClone(loaded), ...us })
            .map((r) => [r.slot, r.rate, r.loaded]);

        test('as loaded: speed 10 % = 1550 us, thermal -20 % = 1400 us, nothing to write', () => {
            assert.deepEqual(loaded[1], { camberSpeed: 1550, camberThermal: 1400 });
            assert.deepEqual(write({}, {}), []);
        });

        test('a moved position: its rule with the new rate, the loaded one for the restore', () => {
            assert.deepEqual(write({}, { 1: { ...loaded[1], camberSpeed: 1575 } }), [[1, 15, 10]]);
        });

        test('an endpoint moved: the position keeps its output, the rate follows; the other side changes nothing', () => {
            // max 1750: 50 us above the middle need 20 % at a scale of 0.5
            assert.deepEqual(write({ 1: cfgOf({ max: 1750 }) }, {}), [[1, 20, 10]]);
            assert.deepEqual(write({ 1: cfgOf({ min: 1100 }) }, {}), [[2, -25, -20]]);
            // max 1900 (0.8): 13 % -> 1552 and 12 % -> 1548 are both 2 us off, the rounded 12.5 wins;
            // flap1R on servo 3, thermal in slot 7: 100 us below at 0.8 need -25 %
            assert.deepEqual(write({ 1: cfgOf({ max: 1900 }), 3: cfgOf({ min: 1100 }) }, {}), [[1, 13, 10], [7, -25, -20]]);
        });

        test('memory for the next run: output, rate and condition of every position', () => {
            assert.deepEqual(positionMemory(positions, { ...fc.servoConfig, 1: cfgOf({ max: 1750 }) }, loaded)[1],
                { camberSpeed: { rate: 20, us: 1550, condition: 4 }, camberThermal: { rate: -20, us: 1400, condition: 5 } });
        });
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
