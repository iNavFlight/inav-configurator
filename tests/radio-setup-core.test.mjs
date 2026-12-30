#!/usr/bin/env node
/**
 * Unit tests for the Modes & Radio Wizard data/logic core (js/radioSetup/).
 * All expected values are written by hand from the firmware/EdgeTX facts cited in
 * js/radioSetup/ranges.js, never computed with the code under test:
 *   EdgeTX: 2-pos 988/2012 us, 3-pos 988/1500/2012 us (1500 + value/2, value -1024/0/+1024).
 *   INAV:   900..2100, 25 us steps, active for start <= us < end.
 *   3-pos edges: mid(988,1500)=1244 -> 1250, mid(1500,2012)=1756 -> 1750; 2-pos edge 1500.
 *   6-pos (assumed even spacing): 988, 1193, 1398, 1602, 1807, 2012 us,
 *         edges 1090.4->1100, 1295.2->1300, 1500, 1704.8->1700, 1909.6->1900.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    BOX, ACRO, MODES, TEMPLATES, PROFILES, STAGES,
    positionMicros, edgetxMultiposValues, positionRanges, isRangeActive,
    buildModeRanges, channelMap, toFcModeRanges, validateStage, validateProfile, validateRanges,
} from '../js/radioSetup/index.js';

const r = (id, aux, start, end) => ({ id, auxChannelIndex: aux, range: { start, end } });
const fc = (tpl, stage, overrides) => toFcModeRanges(buildModeRanges(TEMPLATES[tpl], PROFILES[tpl], stage, overrides).ranges);
const sortKey = (x) => `${x.auxChannelIndex}:${x.range.start}:${x.id}`;
const sorted = (list) => [...list].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));
const codes = (findings) => findings.map((f) => f.code).sort();

describe('box permanent ids (fc_msp_box.c, maintenance-10.x)', () => {
    test('ids used by the profiles match the firmware table', () => {
        // Hand-copied from inav/src/main/fc/fc_msp_box.c:60-114.
        const expected = {
            ARM: 0, ANGLE: 1, NAV_RTH: 10, NAV_POSHOLD: 11, MANUAL: 12, AUTO_TUNE: 21, NAV_WP: 28,
            NAV_LAUNCH: 36, SERVO_AUTOTRIM: 37, OSD_ALT_1: 42, OSD_ALT_2: 43, OSD_ALT_3: 44,
            NAV_CRUISE: 53, AUTO_LEVEL_TRIM: 54, MISSION_CHANGE: 59, MULTI_FUNCTION: 61,
        };
        for (const [k, v] of Object.entries(expected)) assert.equal(BOX[k], v, k);
        assert.equal(new Set(MODES.map((m) => m.id)).size, MODES.length, 'ids unique');
    });
});

describe('templates', () => {
    test('layout is presentation-neutral and covers the switches', () => {
        for (const tpl of Object.values(TEMPLATES)) {
            assert.equal(tpl.layout.outline, undefined);
            assert.equal(tpl.layout.decor, undefined);
            for (const [name, el] of Object.entries(tpl.layout.elements)) {
                assert.equal(el.color, undefined, `${tpl.id}.${name} colour`);
                assert.ok(tpl.inventory.some((e) => e.name === name), `${tpl.id}.${name} in inventory`);
            }
        }
        assert.equal(TEMPLATES.gx12.inventory.find((e) => e.name === 'GR1').verified, undefined);
        assert.equal(TEMPLATES.horus.inventory.find((e) => e.name === '6POS').verified, undefined);
    });
});

describe('position microseconds and ranges', () => {
    const sw = (type, n) => ({ name: 'X', type, positions: Array(n).fill('p') });

    test('EdgeTX output per position', () => {
        assert.deepEqual(positionMicros(sw('2pos', 2)), [988, 2012]);
        assert.deepEqual(positionMicros(sw('momentary', 2)), [988, 2012]);
        assert.deepEqual(positionMicros(sw('3pos', 3)), [988, 1500, 2012]);
        assert.throws(() => positionMicros(sw('6pos', 6)), /No EdgeTX output values/);
        // Knob with six steps (hal/adc_driver.cpp:387-403, 263-273): i * 65568 / 5 = 0, 13113, 26227, 39340, 52454, the
        // last one 65536; / 32 = 0, 409, 819, 1229, 1639, 2048; - 1024.
        const six = TEMPLATES.horus.inventory.find((e) => e.name === '6POS');
        assert.deepEqual(six.edgetxValues, [-1024, -615, -205, 205, 615, 1024]);
        assert.deepEqual(positionMicros(six), [988, 1193, 1398, 1603, 1808, 2012]);
        // Three steps: 32784 / 32 = 1024.5; four: 21856 / 32 = 683, 43712 / 32 = 1366.
        assert.deepEqual([2, 3, 4].map(edgetxMultiposValues), [[-1024, 1024], [-1024, 0, 1024], [-1024, -341, 342, 1024]]);
        // GX12 front buttons, group GR1 always on: EdgeTX integer math (mixer.cpp:460-481),
        // stepsize 2048/5 = 409 -> -1024 -615 -206 203 612 1021 -> us = 1500 + v/2, rounded.
        assert.deepEqual(TEMPLATES.gx12.inventory.find((e) => e.name === 'GR1').edgetxValues, [-1024, -615, -206, 203, 612, 1021]);
        assert.deepEqual(positionMicros(TEMPLATES.gx12.inventory.find((e) => e.name === 'GR1')), [988, 1193, 1397, 1602, 1806, 2011]);
        assert.deepEqual(positionRanges(TEMPLATES.gx12.inventory.find((e) => e.name === 'GR1')).map((x) => [x.start, x.end]),
            [[900, 1100], [1100, 1300], [1300, 1500], [1500, 1700], [1700, 1900], [1900, 2100]]);
    });

    test('ranges per position', () => {
        assert.deepEqual(positionRanges(sw('2pos', 2)), [{ start: 900, end: 1500 }, { start: 1500, end: 2100 }]);
        assert.deepEqual(positionRanges(sw('3pos', 3)), [{ start: 900, end: 1250 }, { start: 1250, end: 1750 }, { start: 1750, end: 2100 }]);
        assert.deepEqual(positionRanges(TEMPLATES.horus.inventory.find((e) => e.name === '6POS')).map((x) => [x.start, x.end]),
            [[900, 1100], [1100, 1325], [1325, 1500], [1500, 1675], [1675, 1900], [1900, 2100]]);
    });

    test('boundary values follow rc_modes.c (start <= us < end)', () => {
        const full = { start: 900, end: 2100 };
        assert.equal(isRangeActive(full, 881), false, '881 us (CRSF raw 0) matches no range');
        assert.equal(isRangeActive(full, 2120), false, '2120 us matches no range');
        assert.equal(isRangeActive(full, 900), true);
        assert.equal(isRangeActive(full, 2099), true);
        assert.equal(isRangeActive(full, 2100), false, 'end is exclusive');
        assert.equal(isRangeActive({ start: 900, end: 1250 }, 1250), false);
        assert.equal(isRangeActive({ start: 1250, end: 1750 }, 1250), true);
        assert.equal(isRangeActive({ start: 1500, end: 1500 }, 1500), false, 'empty range unusable');
    });
});

describe('channel map', () => {
    test('horus: core fixed, stage switches in inventory order, same in every stage', () => {
        for (const stage of STAGES) {
            const { channels } = buildModeRanges(TEMPLATES.horus, PROFILES.horus, stage);
            assert.deepEqual(channels, { SF: 5, SA: 6, SD: 7, SB: 8, SC: 9, SE: 10, SG: 11, SH: 12 }, stage);
        }
    });

    test('gx12: core fixed, stage switches after it', () => {
        // The core ARM on the push buttons SA + SG, both on CH5 (the arm lock's channel); SF with
        // AUTO LEVEL TRIM of stage proving. MISSION CHANGE of stage mission on SD.
        assert.deepEqual(channelMap(TEMPLATES.gx12, PROFILES.gx12), { SA: 5, SG: 5, SB: 6, SE: 7, SC: 8, SD: 9, SF: 10, SH: 11, GR1: 12 });
    });
});

describe('mode ranges per stage', () => {
    const coreHorus = [r(0, 0, 1500, 2100), r(1, 1, 900, 1250), r(12, 1, 1750, 2100), r(10, 2, 1750, 2100)];
    // GX12 ARM on the pair SA + SG: CH5 two levels, edges 900 / 1500 / 2100, ARM the upper one, once
    const coreGx12 = [r(0, 0, 1500, 2100), r(1, 1, 900, 1250), r(12, 1, 1750, 2100), r(10, 2, 1750, 2100)];

    test('horus none / proving / mission', () => {
        assert.deepEqual(sorted(fc('horus', 'none')), sorted(coreHorus));
        assert.deepEqual(sorted(fc('horus', 'proving')), sorted([...coreHorus,
            r(11, 2, 900, 1250), r(54, 4, 900, 1250), r(21, 4, 1750, 2100), r(36, 5, 900, 1250), r(37, 6, 900, 1250)]));
        assert.deepEqual(sorted(fc('horus', 'mission')), sorted([...coreHorus,
            r(11, 2, 900, 1250), r(53, 3, 900, 1250), r(28, 3, 1750, 2100),
            r(42, 4, 900, 1250), r(43, 4, 1750, 2100), r(36, 5, 900, 1250), r(61, 7, 1500, 2100)]));
    });

    test('gx12 none / proving / mission', () => {
        assert.deepEqual(sorted(fc('gx12', 'none')), sorted(coreGx12));
        assert.deepEqual(sorted(fc('gx12', 'proving')), sorted([...coreGx12,
            r(36, 2, 900, 1250), r(11, 3, 900, 1250), r(21, 3, 1750, 2100), r(54, 5, 1750, 2100)]));
        assert.deepEqual(sorted(fc('gx12', 'mission')), sorted([...coreGx12,
            r(36, 2, 900, 1250), r(53, 3, 900, 1250), r(11, 3, 1250, 1750), r(28, 3, 1750, 2100),
            r(59, 4, 1500, 2100), r(61, 6, 1500, 2100),
            r(42, 7, 900, 1100), r(43, 7, 1100, 1300), r(44, 7, 1300, 1500)]));
    });

    test('ACRO (STAB middle) never produces a range', () => {
        for (const tpl of ['horus', 'gx12']) {
            for (const stage of STAGES) {
                const onStab = fc(tpl, stage).filter((x) => x.auxChannelIndex === 1);
                assert.deepEqual(onStab.map((x) => x.id).sort((a, b) => a - b), [1, 12], `${tpl}/${stage}`);
            }
        }
    });

    test('ARM covers only its one position', () => {
        // horus SF 2-pos: Up 988 (disarmed), Down 2012 (armed). gx12 the pair's lock on CH5: MAX -100 % 988 (disarmed),
        // +100 % 2012 (armed); it sends no 1500
        const cases = { horus: { armed: [2012], disarmed: [988] }, gx12: { armed: [2012], disarmed: [988] } };
        for (const [tpl, us] of Object.entries(cases)) {
            for (const stage of STAGES) {
                const arm = fc(tpl, stage).filter((x) => x.id === BOX.ARM);
                assert.equal(arm.length, 1);
                us.armed.forEach((v) => assert.equal(isRangeActive(arm[0].range, v), true, `${tpl}/${stage} ${v}`));
                us.disarmed.forEach((v) => assert.equal(isRangeActive(arm[0].range, v), false, `${tpl}/${stage} ${v}`));
            }
        }
    });

    test('equal neighbours merge into one range', () => {
        // horus mission SC: Up OSD ALT 1, Mid (override) OSD ALT 1, Down OSD ALT 2.
        const out = fc('horus', 'mission', { SC: { 1: BOX.OSD_ALT_1 } }).filter((x) => x.auxChannelIndex === 4);
        assert.deepEqual(sorted(out), sorted([r(42, 4, 900, 1750), r(43, 4, 1750, 2100)]));
        // gx12 GR1: 1+2 = OSD ALT 1 -> 900-1300.
        const six = fc('gx12', 'mission', { GR1: { 1: BOX.OSD_ALT_1 } }).filter((x) => x.auxChannelIndex === 7);
        assert.deepEqual(sorted(six), sorted([r(42, 7, 900, 1300), r(44, 7, 1300, 1500)]));
        // Non-neighbours stay separate: SC Up and Down both NAV WP.
        const split = fc('horus', 'proving', { SC: { 0: BOX.NAV_WP, 2: BOX.NAV_WP } }).filter((x) => x.auxChannelIndex === 4);
        assert.deepEqual(sorted(split), sorted([r(28, 4, 900, 1250), r(28, 4, 1750, 2100)]));
    });

    test('a switch shared by RTH and a stage mode stays on the RTH channel', () => {
        const out = fc('gx12', 'proving').filter((x) => x.id === BOX.NAV_RTH || x.id === BOX.NAV_LAUNCH);
        assert.deepEqual(out.map((x) => x.auxChannelIndex), [2, 2]);
    });
});

describe('validation', () => {
    test('shipped profiles: no findings', () => {
        assert.deepEqual(validateProfile(TEMPLATES.horus, PROFILES.horus), []);
        assert.deepEqual(validateProfile(TEMPLATES.gx12, PROFILES.gx12), []);
    });

    const broken = {
        core: { ARM: { sw: 'SH', pos: 1 }, RTH: { sw: 'SD', pos: 2 }, STAB: { sw: 'SA', modes: [BOX.ANGLE, ACRO, BOX.MANUAL] } },
        stages: {
            none: {},
            proving: { SC: [[BOX.ANGLE, BOX.MANUAL], null, null], SD: [null, BOX.NAV_RTH, null] },
            mission: { SH: [null, BOX.MULTI_FUNCTION], SA: [BOX.HORIZON, null, null] },
        },
    };

    test('broken profile: ARM on momentary SH, overlapping modes, core drift', () => {
        const f = validateProfile(TEMPLATES.horus, broken);
        const at = (stage) => codes(f.filter((x) => x.stage === stage));
        assert.deepEqual(at('none'), ['ARM_NOT_LATCHING']);
        assert.deepEqual(at('proving'), ['ARM_NOT_LATCHING', 'CORE_DIFFERS', 'OVERLAP_EXCLUSIVE']);
        assert.deepEqual(at('mission'), ['ARM_NOT_LATCHING', 'STAGE_ON_CORE', 'STAGE_ON_CORE']);
    });

    test('ARM count and overlap with ARM', () => {
        const noArm = validateStage(TEMPLATES.horus, PROFILES.horus, 'none', { SF: { 1: null } });
        assert.deepEqual(codes(noArm), ['ARM_COUNT']);
        const twoArm = validateStage(TEMPLATES.horus, PROFILES.horus, 'none', { SB: { 2: BOX.ARM } });
        assert.deepEqual(codes(twoArm), ['ARM_COUNT']);
        const armPlus = validateStage(TEMPLATES.horus, PROFILES.horus, 'none', { SF: { 1: [BOX.ARM, BOX.BEEPER] } });
        assert.deepEqual(codes(armPlus), ['OVERLAP_ARM']);
    });

    test('legal simultaneous modes are not reported; raw range overlaps are', () => {
        assert.deepEqual(validateRanges([r(1, 1, 900, 1250), r(3, 1, 900, 1250)]), [], 'ANGLE + NAV ALTHOLD is legal');
        assert.deepEqual(codes(validateRanges([r(10, 2, 1500, 2100), r(28, 2, 1750, 2100)])), ['OVERLAP_EXCLUSIVE']);
        assert.deepEqual(validateRanges([r(10, 2, 1250, 1750), r(28, 2, 1750, 2100)]), [], 'touching ranges do not overlap');
        assert.deepEqual(validateRanges([r(10, 2, 1250, 1750), r(28, 3, 1250, 1750)]), [], 'other channel');
        assert.deepEqual(codes(validateRanges([r(1, 0, 910, 1250)])), ['BAD_RANGE']);
        assert.deepEqual(codes(validateRanges([r(1, 0, 900, 2125)])), ['BAD_RANGE']);
    });

    test('more channels than available', () => {
        const names = Array.from({ length: 14 }, (_, i) => `S${String.fromCharCode(65 + i)}`);
        const tpl = { id: 'big', inventory: names.map((name) => ({ name, type: '3pos', positions: ['Up', 'Mid', 'Down'] })) };
        const stage = {};
        names.slice(3).forEach((n) => { stage[n] = [BOX.BEEPER, null, null]; });
        const prof = { core: { ARM: { sw: 'SA', pos: 2 }, RTH: { sw: 'SC', pos: 2 }, STAB: { sw: 'SB', modes: [BOX.ANGLE, ACRO, BOX.MANUAL] } }, stages: { x: stage } };
        // 14 switches -> CH5..CH18; 16 RC channels -> only CH5..CH16.
        assert.deepEqual(codes(validateStage(tpl, prof, 'x')), ['TOO_MANY_CHANNELS']);
        const ok = { ...prof, stages: { x: Object.fromEntries(Object.entries(stage).slice(0, 9)) } };
        assert.deepEqual(validateStage(tpl, ok, 'x'), [], '12 switches = CH16 fits');
    });

    test('unknown references are errors', () => {
        const f = validateStage(TEMPLATES.gx12, PROFILES.gx12, 'none', { SX: { 0: BOX.BEEPER }, SB: { 5: BOX.BEEPER }, S1: { 0: BOX.BEEPER } });
        assert.deepEqual(codes(f), ['BAD_POSITION', 'UNKNOWN_SWITCH', 'UNKNOWN_SWITCH']);
        assert.deepEqual(codes(validateStage(TEMPLATES.gx12, PROFILES.gx12, 'nope')), ['UNKNOWN_STAGE']);
    });
});
