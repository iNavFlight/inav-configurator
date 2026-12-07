#!/usr/bin/env node
/**
 * Throws Wizard (js/servoDeflections.js): per control surface the neutral point (middle) in %
 * of 500 us from 1500 us, and the servo endpoints (min / max) of each direction in % of 500 us
 * from the middle; nothing else of the servo or the mixer.
 *
 * Expected values by hand: value = |endpoint - middle| / 5, endpoint = middle +- 5 us per %.
 * Which endpoint a direction uses: the generator's surface direction (up / right / extended
 * = +1) times the sign of the servo rate; +1 is max, -1 is min.
 * Firmware (inav maintenance-10.x servos.c:155-156, :840-871): scaleMax = (max - middle) / 500,
 * scaleMin = (middle - min) / 500; a mix of +-500 lands on the endpoint, a mix of 250 halfway.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { generate, SW_INPUT } from '../js/servoWizardGenerator.js';
import { deflectionGroups, plannedGroups, planEndpoints, holdTargets, surfaceDeflections, surfaceDirections, rampToward, RAMP_MS, RAMP_STEP_US } from '../js/servoDeflections.js';

const BUILD = { ailerons: 2, aileronFactors: [80, 100], flaps: 1, tail: 'conventional', spoilers: 'wing', drive: 'nose' };

// Servo per surface in build order (0, 1, ...); right side servo rate +100, left side -100,
// elevator -100, rudder +100; all 1000..2000 around 1500 unless patched
function fcOf(build = BUILD, patch = {}) {
    const surfaces = generate(build).surfaces;
    const servoOf = Object.fromEntries(surfaces.map((s, i) => [s.id, i]));
    const servoConfig = Object.fromEntries(surfaces.map((s, i) => {
        const rate = s.side === 'L' || s.role === 'elevator' ? -100 : 100;
        return [i, { min: 1000, max: 2000, middle: 1500, rate, ...(patch[s.id] || {}) }];
    }));
    return { surfaces, servoOf, servoConfig };
}

const valuesOf = (groups) => Object.fromEntries(groups.map((g) => [g.key, Object.fromEntries(g.functions.map((f) => [f.id, f.value]))]));
const byServo = (plan) => Object.fromEntries(plan.servos.map((s) => [s.index, s]));

describe('boxes and directions', () => {
    const fc = fcOf();
    const groups = deflectionGroups(fc);

    test('one box per surface, both sides together, outer aileron segment first, in build order', () => {
        assert.deepEqual(groups.map((g) => [g.key, g.surfaces]), [
            ['flap1', ['flap1L', 'flap1R']], ['aileron2', ['aileron2L', 'aileron2R']], ['aileron1', ['aileron1L', 'aileron1R']],
            ['spoiler', ['spoilerL', 'spoilerR']], ['elevator', ['elevator']], ['rudder', ['rudder']]]);
    });

    test('the neutral point and the directions: up / down, left / right; retracted / extended rest retracted, without a neutral point', () => {
        assert.deepEqual(groups.map((g) => [g.key, g.functions.map((f) => f.id)]), [
            ['flap1', ['neutral', 'up', 'down']], ['aileron2', ['neutral', 'up', 'down']], ['aileron1', ['neutral', 'up', 'down']],
            ['spoiler', ['retracted', 'extended']], ['elevator', ['neutral', 'up', 'down']], ['rudder', ['neutral', 'left', 'right']]]);
        for (const role of ['aileron', 'elevator', 'elevon', 'flap', 'vtail']) assert.deepEqual(surfaceDirections(role).map((d) => d.id), ['up', 'down'], role);
        for (const role of ['spoiler', 'gear', 'motorMast', 'edfMast']) assert.deepEqual(surfaceDirections(role).map((d) => d.id), ['retracted', 'extended'], role);
        assert.deepEqual(surfaceDirections('gimbal'), []);
    });

    test('V-tail panels and elevons: neutral point, up / down only (no yaw, no roll values)', () => {
        assert.deepEqual(deflectionGroups(fcOf({ ailerons: 1, tail: 'vtail', drive: 'nose' })).map((g) => [g.key, g.functions.map((f) => f.id)]),
            [['aileron1', ['neutral', 'up', 'down']], ['vtail', ['neutral', 'up', 'down']]]);
        assert.deepEqual(deflectionGroups(fcOf({ ailerons: 1, tail: 'none', drive: 'pusher' })).map((g) => [g.key, g.functions.map((f) => f.id)]),
            [['elevon1', ['neutral', 'up', 'down']]]);
    });
});

describe('values from the endpoints', () => {
    // right aileron (rate +100): up -> max 1750 = 50 %, down -> min 1300 = 40 %;
    // left aileron (rate -100) mirrored: up -> min 1250 = 50 %, down -> max 1700 = 40 %
    const fc = fcOf(BUILD, {
        aileron1R: { min: 1300, max: 1750 }, aileron1L: { min: 1250, max: 1700 },
        elevator: { min: 1300, max: 1650 },   // rate -100: up -> min 200 us = 40 %, down -> max 150 us = 30 %
        rudder: { min: 1150, max: 1800 },     // rate +100: left -> min 70 %, right -> max 60 %
        spoilerR: { min: 1100, max: 1900 }, spoilerL: { min: 1100, max: 1900 },  // R: retracted min 80 %, extended max 80 %
    });
    const v = valuesOf(deflectionGroups(fc));

    test('both servo rate signs: aileron up 50 / down 40, the same on the reversed left servo', () => {
        assert.deepEqual(v.aileron1, { neutral: 0, up: 50, down: 40 });
        assert.ok(deflectionGroups(fc).find((g) => g.key === 'aileron1').functions.every((f) => !f.differs));
    });

    test('elevator (rate -100): up from min 40, down from max 30; rudder left 70, right 60; spoiler 80 / 80; untouched 100', () => {
        assert.deepEqual(v.elevator, { neutral: 0, up: 40, down: 30 });
        assert.deepEqual(v.rudder, { neutral: 0, left: 70, right: 60 });
        assert.deepEqual(v.spoiler, { retracted: 80, extended: 80 });
        assert.deepEqual(v.flap1, { neutral: 0, up: 100, down: 100 });
    });

    test('sides that differ: the mean, flagged per direction (left up 1260 = 240 us, right up 1750 = 250 us -> 49 %)', () => {
        const g = deflectionGroups(fcOf(BUILD, { aileron1R: { min: 1300, max: 1750 }, aileron1L: { min: 1260, max: 1700 } })).find((x) => x.key === 'aileron1');
        assert.deepEqual(g.functions.map((f) => [f.id, f.value, f.differs]), [['neutral', 0, false], ['up', 49, true], ['down', 40, false]]);
    });

    test('an endpoint off the 5 us grid shows rounded (max 1873 = 373 us -> 75 %); one on the wrong side of the middle shows 0', () => {
        assert.equal(valuesOf(deflectionGroups(fcOf(BUILD, { rudder: { max: 1873 } }))).rudder.right, 75);
        assert.equal(valuesOf(deflectionGroups(fcOf(BUILD, { rudder: { max: 1400 } }))).rudder.right, 0);
    });
});

describe('a throw changes min and max only', () => {
    const fc = fcOf();
    const plan = planEndpoints(fc, { aileron1: { up: 30, down: 20 } });
    const s = byServo(plan);
    const sv = (id) => s[fc.servoOf[id]];

    test('right aileron (rate +100): max 1500 + 150 = 1650, min 1500 - 100 = 1400; left mirrored: min 1350, max 1600', () => {
        assert.deepEqual(plan.problems, []);
        assert.deepEqual(sv('aileron1R'), { index: fc.servoOf.aileron1R, min: 1400, max: 1650, middle: 1500, rate: 100 });
        assert.deepEqual(sv('aileron1L'), { index: fc.servoOf.aileron1L, min: 1350, max: 1600, middle: 1500, rate: -100 });
    });

    test('middle and servo rate of every servo bit-equal to the loaded ones; untouched servos not written', () => {
        for (const x of plan.servos) {
            assert.equal(x.middle, fc.servoConfig[x.index].middle);
            assert.equal(x.rate, fc.servoConfig[x.index].rate);
        }
        assert.deepEqual(plan.servos.map((x) => x.index), [fc.servoOf.aileron1L, fc.servoOf.aileron1R]);
        assert.deepEqual(Object.keys(plan).sort(), ['problems', 'servos'], 'a plan holds no servo rules');
    });

    test('no change at all: nothing to write, whatever the endpoints are', () => {
        const odd = fcOf(BUILD, { rudder: { min: 900, max: 2100 }, elevator: { middle: 2100 }, aileron1R: { max: 1751 } });
        assert.deepEqual(planEndpoints(odd, {}), { servos: [], problems: [] });
    });

    test('endpoints outside 1000..2000: cut only in the direction the user set, the other one and other surfaces stay', () => {
        const wide = fcOf(BUILD, { rudder: { min: 900, max: 2100 }, elevator: { min: 850, max: 2150 } });
        // rudder rate +100: right 80 % = max 1900; left was not set: min stays 900
        assert.deepEqual(planEndpoints(wide, { rudder: { right: 80 } }).servos,
            [{ index: wide.servoOf.rudder, min: 900, max: 1900, middle: 1500, rate: 100 }]);
    });

    test('a slider moved and put back on its loaded value keeps an endpoint off the 5 us grid (1873 stays, not 1875)', () => {
        const odd = fcOf(BUILD, { rudder: { max: 1873 } });
        assert.deepEqual(planEndpoints(odd, { rudder: { right: 75 } }).servos,
            [{ index: odd.servoOf.rudder, min: 1000, max: 1873, middle: 1500, rate: 100 }]);
    });

    test('elevator (rate -100): up 40 % goes to min 1300, down 30 % to max 1650', () => {
        const e = byServo(planEndpoints(fc, { elevator: { up: 40, down: 30 } }))[fc.servoOf.elevator];
        assert.deepEqual([e.min, e.max, e.middle, e.rate], [1300, 1650, 1500, -100]);
    });

    test('rudder (rate +100): left 60 % min 1200, right 70 % max 1850', () => {
        const r = byServo(planEndpoints(fc, { rudder: { left: 60, right: 70 } }))[fc.servoOf.rudder];
        assert.deepEqual([r.min, r.max], [1200, 1850]);
    });

    test('spoiler retracted 80 %, extended 60 %: the middle stays 1500 (right min 1100 / max 1800, left mirrored 1200 / 1900)', () => {
        const p = byServo(planEndpoints(fc, { spoiler: { retracted: 80, extended: 60 } }));
        assert.deepEqual([p[fc.servoOf.spoilerR].min, p[fc.servoOf.spoilerR].max, p[fc.servoOf.spoilerR].middle], [1100, 1800, 1500]);
        assert.deepEqual([p[fc.servoOf.spoilerL].min, p[fc.servoOf.spoilerL].max, p[fc.servoOf.spoilerL].middle], [1200, 1900, 1500]);
    });

    test('mirroring: sides that differ become equal in the direction the user set (left 1260 -> 1500 - 5 x 49 = 1255, right 1750 -> 1745)', () => {
        const trimmed = fcOf(BUILD, { aileron1R: { min: 1300, max: 1750 }, aileron1L: { min: 1260, max: 1700 } });
        const p = byServo(planEndpoints(trimmed, { aileron1: { up: 49 } }));
        assert.equal(p[trimmed.servoOf.aileron1L].min, 1255);
        assert.equal(p[trimmed.servoOf.aileron1R].max, 1745);
        // down was not set: kept
        assert.equal(p[trimmed.servoOf.aileron1L].max, 1700);
        assert.equal(p[trimmed.servoOf.aileron1R].min, 1300);
    });
});

describe('endpoints stay within 1000..2000 and on their side of the middle', () => {
    test('middle 1800: up 60 % would be 2100, cut to 2000; down 0 % puts min on the middle', () => {
        const fc = fcOf(BUILD, { rudder: { middle: 1800, min: 1300, max: 2000 } });
        const r = byServo(planEndpoints(fc, { rudder: { right: 60, left: 0 } }))[fc.servoOf.rudder];
        assert.deepEqual([r.min, r.max, r.middle], [1800, 2000, 1800]);
    });

    test('an endpoint on the wrong side of the middle is not kept: max 1400 (middle 1500) is saved as 1500', () => {
        const fc = fcOf(BUILD, { rudder: { max: 1400 } });
        const r = byServo(planEndpoints(fc, { rudder: { right: 0 } }))[fc.servoOf.rudder];
        assert.equal(r.max, 1500);
        assert.equal(r.min, 1000);
    });

    test('a middle outside 1000..2000 leaves no valid endpoint: reported, that servo not written', () => {
        const fc = fcOf(BUILD, { rudder: { middle: 2100, min: 1500, max: 2200 } });
        const p = planEndpoints(fc, { rudder: { right: 50 } });
        assert.deepEqual(p.problems, [{ code: 'MIDDLE_RANGE', surface: 'rudder', value: 2100 }]);
        // it does not block the other surfaces
        assert.deepEqual(planEndpoints(fc, { elevator: { up: 40 } }).problems, []);
        assert.equal(p.servos.some((x) => x.index === fc.servoOf.rudder), false);
    });

    test('every planned endpoint over many values: 1000 <= min <= middle <= max <= 2000', () => {
        for (const middle of [1000, 1200, 1500, 1850, 2000]) {
            const fc = fcOf(BUILD, { rudder: { middle }, elevator: { middle } });
            for (const pct of [0, 1, 37, 100, 150]) {
                const p = byServo(planEndpoints(fc, { rudder: { left: pct, right: pct }, elevator: { up: pct, down: pct } }));
                for (const id of ['rudder', 'elevator']) {
                    const x = p[fc.servoOf[id]];
                    assert.ok(x.min >= 1000 && x.min <= x.middle && x.middle <= x.max && x.max <= 2000, `${id} middle ${middle} ${pct} %: ${x.min} ${x.max}`);
                }
            }
        }
    });
});

// Neutral point: offset of the middle from 1500 in the surface direction, 1 us = 0.2 %
describe('neutral point', () => {
    const at = (fc, targets, id) => {
        const { min, middle, max } = byServo(planEndpoints(fc, targets))[fc.servoOf[id]];
        return [min, middle, max];
    };
    const rowOf = (groups, key, fn) => groups.find((g) => g.key === key).functions.find((f) => f.id === fn);

    test('loaded from the middle, mirrored: right 1540 and left 1460 are both 40 us up = +8 %', () => {
        const fc = fcOf(BUILD, { aileron1R: { middle: 1540 }, aileron1L: { middle: 1460 }, elevator: { middle: 1507 } });
        assert.equal(rowOf(deflectionGroups(fc), 'aileron1', 'neutral').value, 8);
        assert.equal(rowOf(deflectionGroups(fc), 'elevator', 'neutral').value, -1.4, 'servo rate -100: above 1500 is down');
    });

    test('the endpoints move along, the throws stay: up 30 / down 20 with neutral +10 % (50 us)', () => {
        const fc = fcOf(BUILD, { aileron1R: { min: 1400, max: 1650 }, aileron1L: { min: 1350, max: 1600 } });
        assert.deepEqual(at(fc, { aileron1: { neutral: 10 } }, 'aileron1R'), [1450, 1550, 1700]);
        assert.deepEqual(at(fc, { aileron1: { neutral: 10 } }, 'aileron1L'), [1300, 1450, 1550]);
        assert.deepEqual(valuesOf(plannedGroups(fc, { aileron1: { neutral: 10 } })).aileron1, { neutral: 10, up: 30, down: 20 });
        // together with a new throw, whichever was set first
        assert.deepEqual(at(fc, { aileron1: { up: 40, neutral: 10 } }, 'aileron1R'), [1450, 1550, 1750]);
    });

    test('the trim between the sides stays: right 1510, left 1530 (+10 and -30 us, mean -2 %) moved to 0 %', () => {
        const fc = fcOf(BUILD, { aileron1R: { middle: 1510 }, aileron1L: { middle: 1530 } });
        assert.equal(rowOf(deflectionGroups(fc), 'aileron1', 'neutral').value, -2);
        assert.equal(at(fc, { aileron1: { neutral: 0 } }, 'aileron1R')[1], 1520);
        assert.equal(at(fc, { aileron1: { neutral: 0 } }, 'aileron1L')[1], 1520);
    });

    test('put back on its loaded value nothing changes, also with an odd mean and endpoints off the grid or outside', () => {
        const fc = fcOf(BUILD, { aileron1R: { middle: 1511, max: 1873 }, aileron1L: { middle: 1490, min: 900 } });
        const { value } = rowOf(deflectionGroups(fc), 'aileron1', 'neutral');
        for (const s of planEndpoints(fc, { aileron1: { neutral: value } }).servos) assert.deepEqual(s, { index: s.index, ...fc.servoConfig[s.index] });
    });

    test('full travel: the endpoint on the near side is cut, its slider shows and allows what is left, the far side gains range', () => {
        const fc = fcOf();
        assert.deepEqual(at(fc, { rudder: { neutral: 20 } }, 'rudder'), [1100, 1600, 2000]);
        const groups = plannedGroups(fc, { rudder: { neutral: 20 } });
        assert.deepEqual([rowOf(groups, 'rudder', 'right').value, rowOf(groups, 'rudder', 'right').max], [80, 80]);
        assert.deepEqual([rowOf(groups, 'rudder', 'left').value, rowOf(groups, 'rudder', 'left').max], [100, 120]);
        // and back: the full throw again
        assert.deepEqual(at(fc, { rudder: { neutral: 0 } }, 'rudder'), [1000, 1500, 2000]);
    });

    test('the slider keeps every middle within the autotrim range 1300..1700 (servos.h:176-177), both sides with their trim', () => {
        assert.deepEqual([rowOf(deflectionGroups(fcOf()), 'rudder', 'neutral').min, rowOf(deflectionGroups(fcOf()), 'rudder', 'neutral').max], [-40, 40]);
        const fc = fcOf(BUILD, { aileron1R: { middle: 1510 }, aileron1L: { middle: 1530 } });
        const { min, max } = rowOf(deflectionGroups(fc), 'aileron1', 'neutral');
        assert.deepEqual([at(fc, { aileron1: { neutral: max } }, 'aileron1R')[1], at(fc, { aileron1: { neutral: max } }, 'aileron1L')[1]], [1700, 1340]);
        assert.deepEqual([at(fc, { aileron1: { neutral: min } }, 'aileron1R')[1], at(fc, { aileron1: { neutral: min } }, 'aileron1L')[1]], [1340, 1700]);
        // set beyond it on the Outputs tab: shown as it is, only the way back, and that range stays during a drag
        const beyond = fcOf(BUILD, { rudder: { middle: 1800 } });
        const range = (groups) => { const f = rowOf(groups, 'rudder', 'neutral'); return [f.min, f.value, f.max]; };
        assert.deepEqual(range(deflectionGroups(beyond)), [-40, 60, 60]);
        assert.deepEqual(range(plannedGroups(beyond, { rudder: { neutral: 50 } })), [-40, 50, 60]);
    });

    test('held: both sides on the planned middle; a throw afterwards counts from the new neutral point', () => {
        const fc = fcOf();
        assert.deepEqual(holdTargets(fc, 'aileron1', 'neutral', 10), [{ index: fc.servoOf.aileron1L, us: 1450 }, { index: fc.servoOf.aileron1R, us: 1550 }]);
        assert.deepEqual(holdTargets(fc, 'aileron1', 'up', 30, { neutral: 10 }), [{ index: fc.servoOf.aileron1R, us: 1700 }]);
        assert.deepEqual(surfaceDeflections(fc, 'aileron1', 'neutral', -10), { aileron1L: -0.1, aileron1R: -0.1 });
    });
});

describe('holding the unlocked slider', () => {
    const fc = fcOf();

    test('aileron up / down: the right side only, outer segment too (right 1650 for up 30 %, 1400 for down 20 %)', () => {
        assert.deepEqual(holdTargets(fc, 'aileron1', 'up', 30), [{ index: fc.servoOf.aileron1R, us: 1650 }]);
        assert.deepEqual(holdTargets(fc, 'aileron1', 'down', 20), [{ index: fc.servoOf.aileron1R, us: 1400 }]);
        assert.deepEqual(holdTargets(fc, 'aileron2', 'up', 40), [{ index: fc.servoOf.aileron2R, us: 1700 }]);
    });

    test('other surfaces both sides, each its own way: flap down 20 % left 1600 (rate -100), right 1400; spoiler extended 50 % left 1250, right 1750', () => {
        assert.deepEqual(holdTargets(fc, 'flap1', 'down', 20), [{ index: fc.servoOf.flap1L, us: 1600 }, { index: fc.servoOf.flap1R, us: 1400 }]);
        assert.deepEqual(holdTargets(fc, 'spoiler', 'extended', 50), [{ index: fc.servoOf.spoilerL, us: 1250 }, { index: fc.servoOf.spoilerR, us: 1750 }]);
        assert.deepEqual(holdTargets(fc, 'elevator', 'up', 40), [{ index: fc.servoOf.elevator, us: 1300 }]);
        assert.deepEqual(holdTargets(fc, 'nope', 'up', 10), []);
    });

    test('the held position is the endpoint saving writes, for every box, direction and value (also an unchanged 1873)', () => {
        const odd = fcOf(BUILD, { rudder: { max: 1873 } });
        assert.deepEqual(holdTargets(odd, 'rudder', 'right', 75), [{ index: odd.servoOf.rudder, us: 1873 }]);
        for (const g of deflectionGroups(odd)) {
            for (const f of g.functions.filter((x) => x.id !== 'neutral')) {
                for (const pct of [0, 25, f.value, 100]) {
                    const plan = byServo(planEndpoints(odd, { [g.key]: { [f.id]: pct } }));
                    for (const h of holdTargets(odd, g.key, f.id, pct)) {
                        const cfg = plan[h.index];
                        assert.ok(h.us === (h.us > cfg.middle ? cfg.max : cfg.min) || (h.us === cfg.middle && (cfg.min === h.us || cfg.max === h.us)),
                            `${g.key} ${f.id} ${pct}: hold ${h.us}, plan ${cfg.min} / ${cfg.max}`);
                    }
                }
            }
        }
    });
});

describe('the 3D model follows the slider', () => {
    test('share of the full throw: ailerons on the right side only, other surfaces both sides', () => {
        const fc = fcOf();
        assert.deepEqual(surfaceDeflections(fc, 'aileron1', 'up', 30), { aileron1R: 0.3 });
        assert.deepEqual(surfaceDeflections(fc, 'aileron1', 'down', 50), { aileron1R: -0.5 });
        assert.deepEqual(surfaceDeflections(fc, 'flap1', 'down', 40), { flap1L: -0.4, flap1R: -0.4 });
        assert.deepEqual(surfaceDeflections(fc, 'spoiler', 'extended', 50), { spoilerL: 0.5, spoilerR: 0.5 });
        assert.deepEqual(surfaceDeflections(fc, 'rudder', 'left', 100), { rudder: -1 });
        assert.deepEqual(surfaceDeflections(fc, 'nope', 'up', 10), {});
    });
});

// Why endpoints and not weights: the endpoint is the output of a full mix on that side,
// whatever the rule weights (independent firmware mix, servos.c:840-871)
describe('endpoints and the firmware mix', () => {
    function firmware(cfg, rules, inputs) {
        const f32 = Math.fround;
        let s = 0;
        for (const r of rules) s += Math.trunc(500 * (inputs[r.input] || 0) * r.rate / 100);
        s = Math.trunc(cfg.rate * s / 100);
        const scale = s > 0 ? f32((cfg.max - cfg.middle) / 500) : f32((cfg.middle - cfg.min) / 500);
        s = Math.trunc(f32(s * scale));
        return Math.max(cfg.min, Math.min(cfg.max, s + cfg.middle));
    }

    test('right aileron up 30 / down 20: full roll right gives 1650, left 1400; a weight of 50 on the Mixer tab half of it (1575)', () => {
        const fc = fcOf();
        const cfg = byServo(planEndpoints(fc, { aileron1: { up: 30, down: 20 } }))[fc.servoOf.aileron1R];
        const ROLL_R = { [SW_INPUT.STABILIZED_ROLL]: 1 };
        const ROLL_L = { [SW_INPUT.STABILIZED_ROLL]: -1 };
        assert.equal(firmware(cfg, [{ input: SW_INPUT.STABILIZED_ROLL, rate: 100 }], ROLL_R), 1650);
        assert.equal(firmware(cfg, [{ input: SW_INPUT.STABILIZED_ROLL, rate: 100 }], ROLL_L), 1400);
        assert.equal(firmware(cfg, [{ input: SW_INPUT.STABILIZED_ROLL, rate: 50 }], ROLL_R), 1575);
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
