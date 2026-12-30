#!/usr/bin/env node
/**
 * Unit tests for the channel-saving EdgeTX preset models (js/radioSetup/presets.js) and the
 * signal chain model (js/radioSetup/elrs.js).
 *
 * Expected values are hand-derived, never produced with the code under test:
 *  - microseconds per mix weight and ELRS mode: worked through the C sources by hand
 *    (EdgeTX v2.12.5 mixer.cpp:1006-1007, 1056-1057, 267-335, pulses/crossfire.cpp:116;
 *    ExpressLRS 4.1.0 include/crsf_protocol.h:439-484, lib/OTA/OTA.cpp:81-85, 165-169, 186-190,
 *    306-331, 380-388, 418-421; INAV maintenance-10.x rx/crsf.c:284) and cross-checked with a
 *    separate throw-away script, see the tables below;
 *  - level/range tables and the mode priority: from the preset rules (CH5 ARM, CH6 priority channel
 *    RTH > MANUAL > LAUNCH > WP > POSHOLD > CRUISE > ANGLE/ACRO after inav navigation.c:6134-6145, 6213-6274;
 *    RTH and NAV LAUNCH are levels of CH6, as the IFWG models) and the stages in profiles.js;
 *  - YAML keys: hand-copied from the EdgeTX v2.12.5 schema files (line numbers next to them).
 * The switch simulation below re-implements the EdgeTX rules the files rely on (mix lines in order,
 * inactive lines skipped, REPLACE overwrites, first line of a channel sets; logical switch AND,
 * a>x, a<x with calc100toRESX; mixer.cpp:877-1081, switches.cpp:485-580) independently of the
 * generator and runs it on the generated text.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    TEMPLATES, BOX, generatePresetModel, checkLevelMargins, checkSchemaKeys, resolveAssignment,
    PROFILES, PRESET_DEFS, PRESET_STAGE, cellModes, ACRO, toFcModeRanges,
    edgetxOutput, edgetxToCrsf, elrsReceivedCrsf, crsfToInavMicros, levelMicros,
} from '../js/radioSetup/index.js';
import { SOUND_FILES, ACRO_SOUND } from '../js/radioSetup/presets.js';
import { presetExport, planApply, decodeCell } from '../js/radioWizardPanel.js';
import { presetShownOverrides } from '../js/radioWizardPreset.js';
import { presetModel } from '../js/radioWizardKnobs.js';
import { simulate as runInTime } from './helpers/basics.mjs';
import { goldenLogical, goldenLockLines, goldenTimer, goldenFlightModes, goldenWarnings } from './helpers/basics.mjs';
import { crlf, mix, repl, lim, lsLine, POCKET_CHAIN_LS, POCKET_CHAIN_FN } from './helpers/presetFiles.mjs';

// --- hand tables (weight % -> value) --------------------------------------------------------------
// -16 / 16: the seven levels of the mode channel (presets.js MODE_LEVELS_7), by hand from the same sources:
//   weight256 = round(16 * 2560 / 100) = 410; dv = 1024 * 410 / 10 = 41984; output = 41984 * 1024 / 2^18 = 164 exactly;
//   source value 41984 / 256 = 164; CRSF 992 + trunc(+-656 / 5) = 1123 / 861.
//   Hybrid: 1123 > 992 + 68 -> bin trunc(932 * 6 / 1602) = 3 -> 3 * 240 + 391 = 1111 -> 1575 us; 861 -> bin 2 -> 871 -> 1425.
//   Hybrid CH12: trunc(932 * 16 / 1602) = 9 -> trunc(9 * 1601 / 15) + 191 = 1151 -> 1600; 861 -> 6 -> 831 -> 1400.
//   Wide: trunc(932 * 64 / 1602) = 37 -> trunc(37 * 1601 / 63) + 191 = 1131 -> 1587; 861 -> 26 -> 851 -> 1412.
//   Full Res: 1122 -> 1581; 860 -> 1418.   us = trunc(crsf * 1024 / 1639) + 881.
const OUTPUT = { '-100': -1024, '-44': -450, '-16': -164, '-15': -154, 0: 0, 15: 154, 16: 164, 44: 450, 100: 1024 };
const CRSF = { '-100': 173, '-44': 632, '-16': 861, '-15': 869, 0: 992, 15: 1115, 16: 1123, 44: 1352, 100: 1811 };
const US_HYBRID = { '-100': 1000, '-44': 1275, '-16': 1425, '-15': 1425, 0: 1500, 15: 1575, 16: 1575, 44: 1725, 100: 2000 };
const US_HYBRID_CH12 = { '-100': 1000, '-44': 1266, '-16': 1400, '-15': 1400, 0: 1533, 15: 1600, 16: 1600, 44: 1733, 100: 2000 };
const US_WIDE = { '-100': 1000, '-44': 1270, '-16': 1412, '-15': 1428, 0: 1508, 15: 1571, 16: 1587, 44: 1730, 100: 2000 };
const US_FULL = { '-100': 988, '-44': 1275, '-16': 1418, '-15': 1423, 0: 1500, 15: 1576, 16: 1581, 44: 1725, 100: 2011 };
const SOURCE_VALUE = { '-100': -1024, '-44': -450, '-16': -164, '-15': -153, 0: 0, 15: 153, 16: 164, 44: 450, 100: 1024 };
const WEIGHTS = [-100, -44, -16, -15, 0, 15, 16, 44, 100];

function micros(weight, channel, mode) {
    if (channel === 5) return weight > 0 ? 2000 : 1000;      // ELRS AUX1 is one bit
    if (mode === 'fullRes') return US_FULL[weight];
    if (channel > 12) return null;
    if (mode === 'wide') return US_WIDE[weight];
    return channel === 12 ? US_HYBRID_CH12[weight] : US_HYBRID[weight];
}

// --- minimal reader for the generated subset of EdgeTX YAML -----------------------------------------
function parseModel(text) {
    assert.ok(text.endsWith('\r\n'), 'CRLF at the end');
    assert.ok(!/\t/.test(text), 'no tabs');
    const lines = text.slice(0, -2).split('\r\n');
    const root = {};
    let top = null;
    let item = null;
    let skip = false;
    const value = (raw) => {
        let m = /^"([^"\\]*)"$/.exec(raw);
        if (m) return m[1];
        if (/^-?\d+$/.test(raw)) return Number(raw);
        assert.match(raw, /^[A-Z][A-Z0-9_]*$/, `bad value ${raw}`);
        return raw;
    };
    lines.forEach((l, i) => {
        const where = `line ${i + 1} "${l}"`;
        assert.ok(!/ $/.test(l), `${where}: trailing space`);
        let m;
        if ((m = /^([A-Za-z]+):$/.exec(l))) {
            assert.ok(!(m[1] in root), `${where}: duplicate`);
            top = m[1];
            root[top] = null;
            item = null;
            // covered by radio-setup-edgetx tests (custom switches) and the basic function tests below (radio-basics)
            skip = ['customSwitches', 'cfsGroupOn', 'timers', 'flightModeData', 'switchWarning'].includes(top);
        } else if (skip) {
            // nested blocks of the shared GX12 custom switch writer
        } else if (l === ' -') {
            root[top] = root[top] || [];
            item = {};
            root[top].push(item);
        } else if ((m = /^ {3}(\d+):$/.exec(l))) {
            root[top] = root[top] || {};
            item = {};
            root[top][m[1]] = item;
        } else if ((m = /^ {3}([A-Za-z]+): (.+)$/.exec(l)) && top === 'header') {
            root.header = root.header || {};
            root.header[m[1]] = value(m[2]);
        } else if ((m = /^( {3}| {6})([A-Za-z]+): (.+)$/.exec(l))) {
            assert.ok(item, `${where}: attribute outside an entry`);
            assert.ok(!(m[2] in item), `${where}: duplicate attribute`);
            item[m[2]] = value(m[3]);
        } else {
            throw new Error(`${where}: not well formed`);
        }
    });
    return root;
}

// Keys hand-copied from the schema (EdgeTX v2.12.5 radio/src/storage/yaml/yaml_datastructs_*.cpp).
const SCHEMA = {
    x10: {   // struct_MixData 490-510, struct_LimitData 511-523, struct_LogicalSwitchData 553-566, struct_CustomFunctionData 318-327
        mixData: ['destCh', 'srcRaw', 'carryTrim', 'mixWarn', 'mltpx', 'delayPrec', 'speedPrec', 'flightModes', 'weight',
            'offset', 'swtch', 'curve', 'delayUp', 'delayDown', 'speedUp', 'speedDown', 'name'],
        limitData: ['min', 'max', 'ppmCenter', 'offset', 'symetrical', 'revert', 'curve', 'name'],
        logicalSw: ['func', 'def', 'andsw', 'lsPersist', 'lsState', 'delay', 'duration'],
        customFn: ['swtch', 'func', 'def'],
        // EdgeTX v2.12.6 x10:898, 899, 918, 919, 923, 924, 926, 929, 930 (gx12:849-881, 128x64:811-843 in the same order)
        top: ['header', 'timers', 'mixData', 'limitData', 'logicalSw', 'customFn', 'flightModeData', 'switchWarning', 'gvars'],
        // EdgeTX v2.12.6 struct_GVarData x10:595-601 (in-flight tuning, IFWG stage 2)
        gvars: ['name', 'min', 'max', 'popup', 'prec'],
    },
};
SCHEMA.gx12 = { ...SCHEMA.x10, top: [...SCHEMA.x10.top, 'customSwitches', 'cfsGroupOn'] };  // gx12:445-465, 508-521, 279-288, 909-910
SCHEMA.pocket = SCHEMA.x10;   // 128x64:421-441, 484-497, 266-275, 831-837
// EdgeTX v2.12.6, same keys at: tx16smk3 mixData 516-, top 958-964, customSwitches 999, cfsGroupOn 1000; tx15 :957-963,
// 998-999; t15 :936-942, 975-976; boxer = 128x64
SCHEMA.tx16smk3 = SCHEMA.gx12;
SCHEMA.tx15 = SCHEMA.gx12;
SCHEMA.t15 = SCHEMA.gx12;
SCHEMA.boxer = SCHEMA.x10;
const BOARD = { horus: 'x10', gx12: 'gx12', pocket: 'pocket', tx16smk3: 'tx16smk3', tx15: 'tx15', t15: 't15', boxer: 'boxer' };

// --- independent EdgeTX simulation ------------------------------------------------------------------
// state: { SA: 0|1|2, SF: 0|2, SH: 0|2, GR1: 0..5 (selected front button) }; missing = 0 (Up/released).
// Knobs and sliders (P1, SL1 ...): state.<source> in %, missing = -40 (the step of the default OSD layout, no mode).
// state.gv: values of the global variables (missing 0 = no tuning parameter chosen); state.trims: trim buttons held
// ({ TrimRudLeft: true }). EDGE is a pulse in time, false here (the button chain: radio-ifwg.test.mjs).
function switchOn(name, state, ls) {
    if (name.startsWith('!')) return !switchOn(name.slice(1), state, ls);
    let m;
    if (/^Trim[A-Z][a-z]+[A-Z][a-z]+$/.test(name)) return Boolean((state.trims || {})[name]);
    if ((m = /^L(\d+)$/.exec(name))) return ls[Number(m[1]) - 1];
    if ((m = /^SW(\d)2$/.exec(name))) return (state.GR1 || 0) === Number(m[1]) - 1;
    m = /^(S[A-Z])([0-2])$/.exec(name);
    assert.ok(m, `unknown switch ${name}`);
    return (state[m[1]] || 0) === Number(m[2]);
}

function switchSourceWeight(src, state, template) {
    const element = template.inventory.find((e) => e.name === src);
    const pos = state[src] || 0;
    if (element.type === '3pos') return [-100, 0, 100][pos];
    return pos === 0 ? -100 : 100;
}

// Returns { weights: {channel: weight}, ls: [bool] } after the mixer has settled.
// The arm lock's memories (STICKY, edgetxBasics.js) are taken as set unless state.sticky === false: the pilot armed
// the way the lock wants it (switch off, throttle down, then on). state.flown === false: but without throttle since, so the
// memory behind the flight timer (STICKY of "armed and throttle above 10 %") is not set. state.Thr = throttle stick % (default -100, down).
// Its sequence in time is simulated tick by tick in radio-basics.test.mjs.
// from: the result of the state before this one (a logical switch that reads itself holds what it had).
function simulate(model, state, template, from = null) {
    const logical = model.logicalSw ? Object.keys(model.logicalSw).map(Number).sort((a, b) => a - b).map((k) => model.logicalSw[k]) : [];
    const ls = from ? from.ls.slice() : logical.map(() => false);
    const resx = (p) => Math.round(p * 1024 / 100);
    const entry = (name) => logical[Number(name.slice(1)) - 1];
    const isFlown = (l) => { const set = entry(l.def.split(',')[0]); return set.func === 'FUNC_AND' && /^L\d+$/.test(set.def.split(',')[1]) && /^Thr,/.test(entry(set.def.split(',')[1]).def) && entry(set.def.split(',')[1]).func === 'FUNC_VPOS'; };
    let weights = null;
    // Value comparisons on channels read the value of the LAST run (ex_chans): three passes settle everything here.
    const cmp = (l) => {
        const [src, v] = l.def.split(',');
        if (src === 'Thr') return l.func === 'FUNC_VPOS' ? resx(state.Thr ?? -100) > resx(Number(v)) : resx(state.Thr ?? -100) < resx(Number(v));
        if (/^(P|SL)\d$/.test(src)) return l.func === 'FUNC_VPOS' ? resx(state[src] ?? -40) > resx(Number(v)) : resx(state[src] ?? -40) < resx(Number(v));
        let g;
        if ((g = /^gv\((\d)\)$/.exec(src))) {
            // a global variable compares as it is, without the % scaling (EdgeTX v2.12.6 switches.cpp:556-557)
            const x = (state.gv || {})[g[1]] ?? 0;
            return l.func === 'FUNC_VPOS' ? x > Number(v) : x < Number(v);
        }
        const ch = Number(/^ch\((\d+)\)$/.exec(src)[1]) + 1;
        if (!weights) return false;
        const x = SOURCE_VALUE[weights[ch]];
        const y = resx(Number(v));
        return l.func === 'FUNC_VPOS' ? x > y : x < y;
    };
    for (let pass = 0; pass < 3; pass++) {
        logical.forEach((l, i) => {
            const and = !l.andsw || switchOn(l.andsw, state, ls);
            const [a, b] = l.def.split(',');
            if (l.func === 'FUNC_AND') ls[i] = and && switchOn(a, state, ls) && switchOn(b, state, ls);
            else if (l.func === 'FUNC_OR') ls[i] = and && (switchOn(a, state, ls) || switchOn(b, state, ls));
            else if (l.func === 'FUNC_STICKY') ls[i] = state.sticky !== false && !(state.flown === false && isFlown(l));
            else if (l.func === 'FUNC_EDGE') ls[i] = false;
            else ls[i] = and && cmp(l);
        });
        const chans = {};
        model.mixData.forEach((mix, i) => {
            const first = i === 0 || model.mixData[i - 1].destCh !== mix.destCh;
            if (first) chans[mix.destCh] = 0;
            if (mix.swtch && !switchOn(mix.swtch, state, ls)) return;
            if (mix.destCh < 4) return;   // sticks are not simulated
            const w = mix.srcRaw === 'MAX' ? mix.weight : switchSourceWeight(mix.srcRaw, state, template) * mix.weight / 100;
            if (first || mix.mltpx === 'REPL') chans[mix.destCh] = w;
            else chans[mix.destCh] += w;
        });
        weights = {};
        Object.keys(chans).forEach((k) => { if (Number(k) >= 4) weights[Number(k) + 1] = chans[k]; });
    }
    return { weights, ls };
}

function activeModes(result, weights, mode) {
    const ids = new Set();
    result.modeRanges.forEach((r) => {
        const us = micros(weights[r.channel], r.channel, mode);
        if (us !== null && us >= r.range.start && us < r.range.end) ids.add(r.id);
    });
    return [...ids].sort((a, b) => a - b);
}

// The flight mode INAV flies with these boxes on, written from inav maintenance-10.x, not from the generator; home fix,
// GPS and a mission assumed (navigation.c:6134-6145 LAUNCH while launching, 6233-6244 RTH, 6246-6249 MANUAL, 6262-6274
// WP / POSHOLD / CRUISE; fc_core.c:750-763, 810-819 ANGLE and MANUAL). launching: armed with LAUNCH on.
function inavMode(ids, launching = false) {
    const on = (id) => ids.includes(id);
    if (launching && on(BOX.NAV_LAUNCH)) return 'LAUNCH';
    if (on(BOX.NAV_RTH)) return 'RTH';
    if (on(BOX.MANUAL)) return 'MANUAL';
    if (on(BOX.NAV_WP)) return 'WP';
    if (on(BOX.NAV_POSHOLD)) return 'POSHOLD';
    if (on(BOX.NAV_CRUISE)) return 'CRUISE';
    return on(BOX.ANGLE) ? 'ANGLE' : 'ACRO';
}

function playing(model, sim) {
    const out = [];
    Object.values(model.customFn || {}).forEach((f) => {
        if (switchOn(f.swtch, {}, sim.ls)) out.push(f.def.split(',')[0]);
    });
    return out.sort();
}

// The FC as read by the wizard: an airplane with motor stop, fixed-wing auto arm off (the default, settings.yaml), so
// the button chain gets its stick commands. Unread and auto arm: radio-ifwg.test.mjs.
const ARMING = Object.freeze({ airplane: true, motorStop: true, autoArm: false });
const gen = (tpl, preset, extra = {}) => generatePresetModel({ template: TEMPLATES[tpl], preset, arming: ARMING, ...extra });
const codes = (findings) => findings.map((f) => f.code).sort();
const sorted = (ids) => ids.slice().sort((a, b) => a - b);

// Every mode id of the stage that the preset must carry (ACRO excluded: it is no box).
function stageModeIds(template, stage) {
    const { cells } = resolveAssignment(template, PROFILES[template.id], stage);
    const ids = new Set();
    Object.values(cells).forEach((list) => list.forEach((cell) => { if (cell) cellModes(cell.value).forEach((id) => ids.add(id)); }));
    return ids;
}
const ELRS = ['hybrid', 'wide', 'fullRes'];

// --- signal chain ------------------------------------------------------------------------------------
describe('signal chain EdgeTX -> CRSF -> ELRS -> INAV', () => {
    test('EdgeTX output and CRSF value per weight', () => {
        WEIGHTS.forEach((w) => {
            assert.equal(edgetxOutput(w), OUTPUT[w], `output ${w}`);
            assert.equal(edgetxToCrsf(OUTPUT[w]), CRSF[w], `crsf ${w}`);
        });
    });

    test('INAV microseconds per ELRS mode and channel', () => {
        WEIGHTS.forEach((w) => {
            assert.equal(levelMicros(w, 6, 'hybrid'), US_HYBRID[w], `hybrid CH6 ${w}`);
            assert.equal(levelMicros(w, 11, 'hybrid'), US_HYBRID[w], `hybrid CH11 ${w}`);
            assert.equal(levelMicros(w, 12, 'hybrid'), US_HYBRID_CH12[w], `hybrid CH12 ${w}`);
            assert.equal(levelMicros(w, 6, 'wide'), US_WIDE[w], `wide CH6 ${w}`);
            assert.equal(levelMicros(w, 12, 'wide'), US_WIDE[w], `wide CH12 ${w}`);
            assert.equal(levelMicros(w, 8, 'fullRes'), US_FULL[w], `full CH8 ${w}`);
            assert.equal(levelMicros(w, 16, 'fullRes'), US_FULL[w], `full CH16 ${w}`);
            assert.equal(levelMicros(w, 13, 'hybrid'), null, 'CH13 not sent in hybrid');
            assert.equal(levelMicros(w, 13, 'wide'), null, 'CH13 not sent in wide');
            assert.equal(levelMicros(w, 5, 'hybrid'), w > 0 ? 2000 : 1000, `CH5 bit ${w}`);
        });
    });

    test('ELRS hybrid bin edges and INAV conversion', () => {
        // bins: (ch - 191) * 6 / 1602, centre window 992 +- 68 -> 1500 us
        assert.equal(elrsReceivedCrsf(457, 6, 'hybrid'), 191);
        assert.equal(elrsReceivedCrsf(458, 6, 'hybrid'), 631);
        assert.equal(elrsReceivedCrsf(923, 6, 'hybrid'), 871);
        assert.equal(elrsReceivedCrsf(924, 6, 'hybrid'), 992);
        assert.equal(elrsReceivedCrsf(1060, 6, 'hybrid'), 992);
        assert.equal(elrsReceivedCrsf(1061, 6, 'hybrid'), 1111);
        assert.equal(crsfToInavMicros(172), 988);
        assert.equal(crsfToInavMicros(992), 1500);
        assert.equal(crsfToInavMicros(1811), 2012);
        assert.deepEqual([191, 631, 871, 992, 1111, 1351, 1792].map(crsfToInavMicros), [1000, 1275, 1425, 1500, 1575, 1725, 2000]);
    });
});

// --- presets: tables ------------------------------------------------------------------------------------
const R = (id, channel, start, end) => ({ id, channel, start, end });
// OSD on the knob S1 (IFWG stage 2): 5 levels, edges 900/1150/1400/1625/1875/2100 by hand: OSD OFF (19) level 0,
// default layout level 1 (no range), OSD ALT 1-3 (42-44) levels 2-4
const OSD_ON = (ch) => [R(19, ch, 900, 1150), R(42, ch, 1400, 1625), R(43, ch, 1625, 1875), R(44, ch, 1875, 2100)];
const PRESET_OSD_IDS = [19, 42, 43, 44];
// Channels as the IFWG models: CH6 carries RTH (top level, with ANGLE) and NAV LAUNCH (with ANGLE).
// CH6 of Maiden & Tuning and of Flight & Navigation, 6 levels MANUAL / ACRO / ANGLE / POSHOLD+ANGLE / LAUNCH+ANGLE / RTH+ANGLE, edges
// 900/1150/1350/1500/1650/1875/2100: MANUAL 900-1150, ANGLE 1350-2100, POSHOLD 1500-1650, LAUNCH 1650-1875, RTH 1875-2100.
const CH6_NAV = [R(12, 6, 900, 1150), R(1, 6, 1350, 2100), R(11, 6, 1500, 1650), R(36, 6, 1650, 1875), R(10, 6, 1875, 2100)];
// CH6 Flight & Navigation of the GX12 family, 7 levels MANUAL / ACRO / ANGLE / POSHOLD+ANGLE / WP+ANGLE /
// LAUNCH+ANGLE / RTH+ANGLE, edges 900/1150/1350/1475/1550/1650/1875/2100 (25 us to the edges, IFWG): MANUAL 900-1150,
// ANGLE 1350-2100, POSHOLD 1475-1550, WP 1550-1650, LAUNCH 1650-1875, RTH 1875-2100.
const CH6_NAV7 = [R(12, 6, 900, 1150), R(1, 6, 1350, 2100), R(11, 6, 1475, 1550), R(28, 6, 1550, 1650), R(36, 6, 1650, 1875), R(10, 6, 1875, 2100)];
const EXPECTED_RANGES = {
    // TUNE on CH7, 6 levels ALT / ALT+SERVO / SERVO / AT+SERVO / AT / none: ALT 900-1350, SERVO 1150-1650, AT 1500-1875
    'horus/maidenTuning': [R(0, 5, 1500, 2100), ...CH6_NAV, R(54, 7, 900, 1350), R(37, 7, 1150, 1650), R(21, 7, 1500, 1875), ...OSD_ON(8)],
    // FUNC on CH7, 6 levels none / CRUISE / CRUISE+MF / MF / WP+MF / WP: CRUISE 1150-1500, MF 1350-1875, WP 1650-2100
    'horus/flightNav': [R(0, 5, 1500, 2100), ...CH6_NAV, R(53, 7, 1150, 1500), R(61, 7, 1350, 1875), R(28, 7, 1650, 2100), ...OSD_ON(8)],
    // TUNE on CH7, 3 levels ALT / none / AT. ARM on the toggle of SA + SG: CH5 2 levels off / ARM, edges
    // 900/1500/2100, ARM 1500-2100
    'gx12/maidenTuning': [R(0, 5, 1500, 2100), ...CH6_NAV, R(54, 7, 900, 1250), R(21, 7, 1750, 2100), ...OSD_ON(8)],
    // WP on CH6 (7 levels); FUNC on CH7, 6 levels none / MC / MC+MF / MF / CRUISE+MF / CRUISE, edges
    // 900/1150/1350/1500/1650/1875/2100: MC 1150-1500, MF 1350-1875, CRUISE 1650-2100
    'gx12/flightNav': [R(0, 5, 1500, 2100), ...CH6_NAV7, R(59, 7, 1150, 1500), R(61, 7, 1350, 1875), R(53, 7, 1650, 2100), ...OSD_ON(8)],
    // FUNC on CH7, 4 levels none / AT / AT+MF / MF
    'pocket/maidenTuning': [R(0, 5, 1500, 2100), ...CH6_NAV, R(21, 7, 1150, 1875), R(61, 7, 1500, 2100), ...OSD_ON(8)],
    // FUNC on CH7, MULTI FUNCTION alone (2 levels)
    'pocket/flightNav': [R(0, 5, 1500, 2100), ...CH6_NAV, R(61, 7, 1500, 2100), ...OSD_ON(8)],
};
const TUNING = [[8, 'OSD'], [9, 'AdjP'], [10, 'AdjV']];
// AUX channels: Maiden & Tuning 6 (IFWG Pro: ARM, MODE with RTH, TUNE, OSD, Adj P, Adj V), Flight & Navigation 4 (IFWG
// Std: ARM, MODE with RTH, FUNC, OSD), the GX12 family too (WP on the seventh level of CH6)
const EXPECTED_CHANNELS = {
    'horus/maidenTuning': [[5, 'ARM'], [6, 'MODE'], [7, 'TUNE'], ...TUNING],
    'horus/flightNav': [[5, 'ARM'], [6, 'MODE'], [7, 'FUNC'], [8, 'OSD']],
    'gx12/maidenTuning': [[5, 'ARM'], [6, 'MODE'], [7, 'TUNE'], ...TUNING],
    'gx12/flightNav': [[5, 'ARM'], [6, 'MODE'], [7, 'FUNC'], [8, 'OSD']],
    'pocket/maidenTuning': [[5, 'ARM'], [6, 'MODE'], [7, 'FUNC'], ...TUNING],
    'pocket/flightNav': [[5, 'ARM'], [6, 'MODE'], [7, 'FUNC'], [8, 'OSD']],
};

describe('preset models: channels and mode ranges', () => {
    Object.keys(EXPECTED_RANGES).forEach((key) => {
        const [tpl, preset] = key.split('/');
        test(`${key}: hand-derived ranges, channels, findings`, () => {
            const result = gen(tpl, preset);
            assert.deepEqual(codes(result.findings), ['MODULE_NOT_SET']);
            assert.ok(result.yaml);
            assert.deepEqual(result.modeRanges.map((r) => R(r.id, r.channel, r.range.start, r.range.end)), EXPECTED_RANGES[key]);
            result.modeRanges.forEach((r) => assert.equal(r.auxChannelIndex, r.channel - 5));
            assert.deepEqual(result.channels.map((c) => [c.channel, c.name]), EXPECTED_CHANNELS[key]);
            // the same modes as the stage of profiles.js (ACRO is no box), the OSD layouts of S1 in every preset
            const ids = new Set(result.modeRanges.map((r) => r.id));
            assert.deepEqual(sorted([...ids]), sorted([...new Set([...stageModeIds(TEMPLATES[tpl], PRESET_STAGE[preset]), ...PRESET_OSD_IDS])]));
        });
    });

    test('every switch line carries the modes of its stage cells (RTH and the ANGLE fallback lines excluded)', () => {
        Object.keys(PRESET_DEFS).filter((id) => TEMPLATES[id]).forEach((tpl) => Object.keys(PRESET_DEFS[tpl]).forEach((preset) => {
            const { cells } = resolveAssignment(TEMPLATES[tpl], PROFILES[tpl], PRESET_STAGE[preset]);
            // conditions the generator makes itself (ARMED, CHOSEN) are no switch of the stage; a line of only those (the
            // tuning channel neutral while a parameter is chosen) has nothing to compare
            const switches = (l) => l.when.filter((w) => typeof w !== 'string');
            // a fallback line of CH6 gives exactly ANGLE, for a position whose modes a line of another channel carries
            PRESET_DEFS[tpl][preset].filter((c) => c.lines).forEach((c) => c.lines.filter((l) => l.fallback).forEach((l) => {
                assert.equal(c.role, 'MODE', `${tpl}/${preset}: fallback only on CH6`);
                assert.deepEqual([...c.levels[l.level].modes], [BOX.ANGLE], `${tpl}/${preset}: fallback level`);
                const [[sw, pos]] = switches(l);
                const elsewhere = PRESET_DEFS[tpl][preset].filter((o) => o !== c && o.lines && o.lines.some((m) => m.when.length === 1
                    && m.when[0][0] === sw && m.when[0][1] === pos && cellModes(cells[sw][pos].value).every((id) => o.levels[m.level].modes.includes(id))));
                assert.equal(elsewhere.length, 1, `${tpl}/${preset}: ${sw}${pos} carried elsewhere`);
            }));
            PRESET_DEFS[tpl][preset].filter((c) => c.lines).forEach((c) => c.lines.filter((l) => !l.rth && !l.fallback && switches(l).length).forEach((l) => {
                const level = c.levels[l.level].modes;
                switches(l).forEach(([sw, pos]) => {
                    const cell = cells[sw][pos];
                    assert.ok(cell, `${tpl}/${preset} ${c.name}: ${sw}${pos} is free in the stage`);
                    // NAV LAUNCH and POSHOLD on one position: two lines, each with one of them
                    const both = c.role === 'MODE' && l.when.length === 2;
                    const has = (id) => level.includes(id) || (both && c.lines.some((o) => o !== l && o.when[0] === l.when[0] && c.levels[o.level].modes.includes(id)));
                    cellModes(cell.value).forEach((id) => assert.ok(has(id), `${tpl}/${preset} ${c.name}: ${sw}${pos} mode ${id} missing`));
                    if (cell.value === ACRO) assert.deepEqual([...level], [], `${tpl}/${preset}: ACRO level must be empty`);
                });
            }));
        }));
    });

    test('total channels: no more than the IFWG models (Std 4 AUX, Pro 6 AUX), the GX12 family included', () => {
        const count = (tpl, preset) => gen(tpl, preset).channels.length;
        ['horus', 'tx16smk3', 'pocket', 'boxer', 'gx12', 'tx15', 't15'].forEach((tpl) => assert.equal(count(tpl, 'flightNav'), 4, tpl));
        Object.keys(PRESET_DEFS).filter((id) => TEMPLATES[id]).forEach((tpl) => assert.equal(count(tpl, 'maidenTuning'), 6, tpl));
    });
});

// --- preset models: switch simulation --------------------------------------------------------------
describe('preset models: switch simulation', () => {
    // Independent statement of the rule for the Horus Flight & Navigation preset: CH6 RTH > MANUAL > LAUNCH >
    // POSHOLD > (ANGLE for CRUISE / WP) > ANGLE / ACRO; FUNC CRUISE (SB Up) / WP (SB Down), INAV decides between those
    // and CH6.
    function oracleHorusNav(s) {
        const m = [];
        if (s.SD === 2) m.push(BOX.ANGLE, BOX.NAV_RTH);
        else if (s.SA === 2) m.push(BOX.MANUAL);
        else if (s.SE === 0) m.push(BOX.ANGLE, BOX.NAV_LAUNCH);
        else if (s.SD === 0) m.push(BOX.ANGLE, BOX.NAV_POSHOLD);
        else if (s.SB !== 1 || s.SA === 0) m.push(BOX.ANGLE);
        if (s.SB === 0) m.push(BOX.NAV_CRUISE);
        if (s.SB === 2) m.push(BOX.NAV_WP);
        return m;
    }

    test('Horus Flight & Navigation: all 81 SA/SB/SD/SE combinations in every ELRS mode', () => {
        const result = gen('horus', 'flightNav');
        const model = parseModel(result.yaml);
        for (const SA of [0, 1, 2]) for (const SB of [0, 1, 2]) for (const SD of [0, 1, 2]) for (const SE of [0, 1, 2]) {
            const state = { SA, SB, SD, SE, SC: 1 };
            const sim = simulate(model, state, TEMPLATES.horus);
            ELRS.forEach((mode) => {
                assert.deepEqual(activeModes(result, sim.weights, mode), sorted(oracleHorusNav(state)), `SA${SA} SB${SB} SD${SD} SE${SE} ${mode}`);
            });
        }
    });

    test('RTH wins over every other mode, also with LAUNCH and MANUAL selected', () => {
        const result = gen('horus', 'flightNav');
        const model = parseModel(result.yaml);
        const sim = simulate(model, { SA: 2, SB: 2, SD: 2, SE: 0, SF: 2, SC: 1 }, TEMPLATES.horus);
        // WP stays on (FUNC); INAV takes RTH before it (navigation.c:6233-6244)
        assert.deepEqual(activeModes(result, sim.weights, 'hybrid'), sorted([BOX.ARM, BOX.ANGLE, BOX.NAV_RTH, BOX.NAV_WP]));
        assert.equal(inavMode(activeModes(result, sim.weights, 'hybrid')), 'RTH');
        assert.equal(sim.weights[6], 100, 'CH6 at its top level');
        const launch = simulate(model, { SA: 1, SB: 1, SD: 1, SE: 0, SC: 1 }, TEMPLATES.horus);
        assert.deepEqual(activeModes(result, launch.weights, 'hybrid'), sorted([BOX.ANGLE, BOX.NAV_LAUNCH]));
        // MANUAL takes LAUNCH away
        const manual = simulate(model, { SA: 2, SB: 1, SD: 1, SE: 0, SC: 1 }, TEMPLATES.horus);
        assert.deepEqual(activeModes(result, manual.weights, 'hybrid'), [BOX.MANUAL]);
    });

    test('power-up with every switch in the middle: ACRO, nothing else, from the first mixer run', () => {
        const result = gen('horus', 'flightNav');
        const model = parseModel(result.yaml);
        const sim = simulate(model, { SA: 1, SB: 1, SC: 1, SD: 1, SE: 1, SG: 1 }, TEMPLATES.horus);
        ELRS.forEach((mode) => assert.deepEqual(activeModes(result, sim.weights, mode), [], mode));
        // nothing with state: no GVar, no special function in the value path, no delay or slow
        model.mixData.forEach((m) => ['delayUp', 'delayDown', 'speedUp', 'speedDown', 'flightModes', 'offset', 'curve']
            .forEach((k) => assert.ok(!(k in m), `${k} in a mix line`)));
        // without voice only the button chain has special functions, and none of them is on at power-up
        assert.ok(!('gvars' in model), 'no global variable outside Maiden & Tuning');
        Object.values(model.customFn).forEach((f) => {
            assert.ok(['RESET', 'PLAY_SOUND', 'OVERRIDE_CHANNEL'].includes(f.func), f.func);
            assert.equal(switchOn(f.swtch, {}, sim.ls), false, `${f.func} ${f.def} on at power-up`);
        });
    });

    test('Horus Flight & Navigation: OSD layouts on S1, MULTI FUNCTION only armed, Horus Maiden & Tuning: tuning pairs', () => {
        const nav = gen('horus', 'flightNav');
        const navModel = parseModel(nav.yaml);
        // S1 (source P1) steps by hand: > -60 / -20 / 20 / 60 % = level 1-4; SC carries no mode any more
        const cases = [[{ P1: -100 }, [BOX.OSD_OFF]], [{ P1: -40 }, []], [{ P1: 0 }, [BOX.OSD_ALT_1]], [{ P1: 40 }, [BOX.OSD_ALT_2]],
            [{ P1: 100 }, [BOX.OSD_ALT_3]], [{ SC: 0 }, []], [{ SC: 2 }, []],
            [{ SH: 2 }, []], [{ SF: 2 }, [BOX.ARM]], [{ SF: 2, SH: 2 }, [BOX.ARM, BOX.MULTI_FUNCTION]],
            [{ SF: 2, SH: 2, P1: 100 }, [BOX.ARM, BOX.MULTI_FUNCTION, BOX.OSD_ALT_3]]];
        cases.forEach(([sw, want]) => {
            const sim = simulate(navModel, { SA: 1, SB: 1, SD: 1, SE: 1, ...sw }, TEMPLATES.horus);
            ELRS.forEach((mode) => assert.deepEqual(activeModes(nav, sim.weights, mode), sorted(want), `${JSON.stringify(sw)} ${mode}`));
        });
        const tune = gen('horus', 'maidenTuning');
        const tuneModel = parseModel(tune.yaml);
        [[{ SC: 0, SG: 0 }, [BOX.AUTO_LEVEL_TRIM, BOX.SERVO_AUTOTRIM]], [{ SC: 2, SG: 0 }, [BOX.AUTO_TUNE, BOX.SERVO_AUTOTRIM]],
            [{ SC: 2, SG: 1 }, [BOX.AUTO_TUNE]], [{ SC: 1, SG: 0 }, [BOX.SERVO_AUTOTRIM]], [{ SC: 0, SG: 2 }, [BOX.AUTO_LEVEL_TRIM]],
            // a tuning parameter chosen: the tuning channel neutral whatever SC / SG say
            [{ SC: 0, SG: 0, gv: { 0: 1 } }, []], [{ SC: 2, SG: 1, gv: { 0: 5 } }, []]].forEach(([sw, want]) => {
            const sim = simulate(tuneModel, { SA: 1, SD: 1, SE: 1, ...sw }, TEMPLATES.horus);
            ELRS.forEach((mode) => assert.deepEqual(activeModes(tune, sim.weights, mode), sorted(want), `${JSON.stringify(sw)} ${mode}`));
        });
    });

    test('GX12 Flight & Navigation: SC navigation, OSD on the slider S1, SH/SG, RTH on SE', () => {
        const result = gen('gx12', 'flightNav');
        const model = parseModel(result.yaml);
        // S1 of the GX12 is the slider SL1 (knobs.js KNOB_SOURCES); the front buttons carry nothing any more.
        // SC Up CRUISE on FUNC (CH7), SC Mid POSHOLD and SC Down WP on CH6 (WP on its seventh level, so MANUAL
        // takes WP away there, as INAV's priority would); INAV decides between FUNC and CH6
        // The GX12 arms with the toggle of SA + SG (a STICKY memory, its timing in radio-basics.test.mjs):
        // armed = the memories set (simulate's default), disarmed = sticky: false. MISSION CHANGE on SD, SF free.
        const off = { sticky: false };
        const cases = [
            [{ ...off, SB: 0, SC: 1, SE: 1, GR1: 1 }, [BOX.ANGLE, BOX.NAV_POSHOLD]],
            [{ ...off, SB: 2, SC: 2, SE: 1 }, [BOX.MANUAL]],
            // CRUISE beats MISSION CHANGE on FUNC (WP is off while SC is Up, so MC would do nothing), MULTI FUNCTION stays
            [{ ...off, SB: 1, SC: 0, SE: 1, SD: 2 }, [BOX.ANGLE, BOX.NAV_CRUISE]],
            [{ SB: 1, SC: 0, SE: 1, SD: 2, SH: 2 }, [BOX.ARM, BOX.ANGLE, BOX.NAV_CRUISE, BOX.MULTI_FUNCTION]],
            [{ SB: 1, SC: 1, SE: 1, SD: 2, SH: 2 }, [BOX.ARM, BOX.ANGLE, BOX.NAV_POSHOLD, BOX.MULTI_FUNCTION, BOX.MISSION_CHANGE]],
            [{ SB: 2, SC: 0, SE: 2 }, [BOX.ARM, BOX.ANGLE, BOX.NAV_RTH, BOX.NAV_CRUISE]],
            [{ ...off, SB: 1, SC: 0, SE: 0 }, [BOX.ANGLE, BOX.NAV_CRUISE, BOX.NAV_LAUNCH]],
            [{ ...off, SB: 1, SC: 1, SE: 0 }, [BOX.ANGLE, BOX.NAV_LAUNCH]],     // LAUNCH beats POSHOLD on CH6: arming possible
            [{ ...off, SB: 1, SC: 2, SE: 1, SL1: 40 }, [BOX.ANGLE, BOX.NAV_WP, BOX.OSD_ALT_2]],
            [{ ...off, SB: 1, SC: 2, SE: 1, SH: 2, SD: 2 }, [BOX.ANGLE, BOX.NAV_WP, BOX.MISSION_CHANGE]],   // disarmed: no MULTI FUNCTION
            [{ SB: 1, SC: 2, SE: 1, SH: 2, SD: 2 }, [BOX.ARM, BOX.ANGLE, BOX.NAV_WP, BOX.MULTI_FUNCTION, BOX.MISSION_CHANGE]],
            [{ SB: 1, SC: 2, SE: 1, SH: 2 }, [BOX.ARM, BOX.ANGLE, BOX.NAV_WP, BOX.MULTI_FUNCTION]],
            [{ ...off, SB: 1, SC: 2, SE: 1, SL1: 100, SD: 2 }, [BOX.ANGLE, BOX.NAV_WP, BOX.OSD_ALT_3, BOX.MISSION_CHANGE]],
            // SF is free: Down arms nothing and carries no MULTI FUNCTION; SG alone is no MISSION CHANGE any more
            [{ ...off, SB: 1, SC: 2, SE: 1, SF: 2, SL1: 0 }, [BOX.ANGLE, BOX.NAV_WP, BOX.OSD_ALT_1]],
            [{ ...off, SB: 1, SC: 2, SE: 1, SF: 2, SH: 2 }, [BOX.ANGLE, BOX.NAV_WP]],
            [{ ...off, SB: 1, SC: 2, SE: 1, SG: 2 }, [BOX.ANGLE, BOX.NAV_WP]],
            // holding the pair is no ARM by itself: only the toggle (the memory) gives it
            [{ ...off, SB: 1, SC: 2, SE: 1, SA: 2, SG: 2 }, [BOX.ANGLE, BOX.NAV_WP]],
        ];
        cases.forEach(([sw, want]) => {
            const sim = simulate(model, sw, TEMPLATES.gx12);
            ELRS.forEach((mode) => assert.deepEqual(activeModes(result, sim.weights, mode), sorted(want), `${JSON.stringify(sw)} ${mode}`));
        });
    });

    test('Pocket Flight & Navigation: POSHOLD, LAUNCH on SD, RTH beats LAUNCH', () => {
        const result = gen('pocket', 'flightNav');
        const model = parseModel(result.yaml);
        [[{ SB: 0, SC: 0 }, [BOX.ANGLE, BOX.NAV_POSHOLD]], [{ SB: 0, SC: 1, SD: 2 }, [BOX.ANGLE, BOX.NAV_LAUNCH]],
            [{ SB: 1, SC: 0, SD: 2 }, [BOX.ANGLE, BOX.NAV_LAUNCH]], [{ SB: 2, SC: 1, SD: 2 }, [BOX.MANUAL]],
            [{ SB: 2, SC: 2, SD: 2, SA: 2 }, [BOX.ARM, BOX.ANGLE, BOX.NAV_RTH]], [{ SB: 1, SC: 1, SE: 2 }, []],
            [{ SB: 1, SC: 1, SE: 2, SA: 2 }, [BOX.ARM, BOX.MULTI_FUNCTION]], [{ SB: 1, SC: 1, P1: -100 }, [BOX.OSD_OFF]]].forEach(([sw, want]) => {
            const sim = simulate(model, sw, TEMPLATES.pocket);
            ELRS.forEach((mode) => assert.deepEqual(activeModes(result, sim.weights, mode), sorted(want), `${JSON.stringify(sw)} ${mode}`));
        });
    });
});

// --- YAML -------------------------------------------------------------------------------------------------
// Pocket Flight & Navigation, written by hand (RTH and NAV LAUNCH on CH6): CH6 6 levels (weights
// -100/-44/-15/15/44/100: MANUAL / ACRO / ANGLE / POSHOLD+ANGLE / LAUNCH+ANGLE / RTH+ANGLE), base ANGLE (-15), lines in
// rising priority SB Mid ACRO, SC Up POSHOLD, SD Down LAUNCH, SB Down MANUAL, SC Down RTH last; CH7 MULTI FUNCTION while
// armed (2 levels -100/100, L1 = SE pressed AND armed), CH8 the OSD layouts on S1 (source P1, 5 levels -100/-44/0/44/100
// from > -60/-20/20/60 %, L2-L5).
// Basic functions (L6-L19): arm lock on SA Down (disarm = SA Up = -100); MANUAL is the CH6 level -100 (1000 us, range up
// to 1150 us: (1150 - 1500) / 5.12 = -68.4 -> below -68 %), RTH the CH6 level 100 (range from 1875 us: 375 / 5.12 = 73.2
// -> above 73 %); warnings SA Up (ARM off), SC Mid (RTH off, Mid free), SD Up (LAUNCH is Down); SB has three modes, SE
// is a push button. Timer name of 3, flight mode name of 6 characters (128x64 schema).
// Button chain (IFWG stage 2, L20-L32): safe = L21 = (SA not Down AND throttle down (L6), AND switch not armed (L12))
// AND no re-arm window (L7); release after <= 1.5 s reset timer 1, a tone at 1.5 / 3.0 / 4.5 / 6.0 s, release
// within 1.5-3.0 s OSD menu (0.5 s), 3.0-4.5 s save (1 s), 4.5-6.0 s mission (1 s), the override on AND(window, safe).
// Override values per channel of AETR: menu A 0 E 100 T 0 R -100, save 100 -100 -100 -100, mission 100 100 -100 0.
const goldenPocketNav = (button) => crlf([
    'header:', '   name: "MYPLANE"', ...goldenTimer('Flt', 5), 'mixData:',
    ...mix(0, 'Ail', 100), ...mix(1, 'Ele', 100), ...mix(2, 'Thr', 100), ...mix(3, 'Rud', 100),
    ...mix(4, 'SA', 100), ...goldenLockLines('SA2', -100, 5),
    ...mix(5, 'MAX', -15), ...repl(5, -44, 'SB1'), ...repl(5, 15, 'SC0'), ...repl(5, 44, 'SD2'), ...repl(5, -100, 'SB2'), ...repl(5, 100, 'SC2'),
    ...mix(6, 'MAX', -100), ...repl(6, 100, 'L1'),
    ...mix(7, 'MAX', -100), ...repl(7, -44, 'L2'), ...repl(7, 0, 'L3'), ...repl(7, 44, 'L4'), ...repl(7, 100, 'L5'),
    'limitData:', ...lim(0, 'Ail'), ...lim(1, 'Ele'), ...lim(2, 'Thr'), ...lim(3, 'Rud'),
    ...lim(4, 'ARM'), ...lim(5, 'MODE'), ...lim(6, 'FUNC'), ...lim(7, 'OSD'),
    'logicalSw:', ...lsLine(0, 'FUNC_AND', `${button},L12`),
    ...lsLine(1, 'FUNC_VPOS', 'P1,-60'), ...lsLine(2, 'FUNC_VPOS', 'P1,-20'), ...lsLine(3, 'FUNC_VPOS', 'P1,20'), ...lsLine(4, 'FUNC_VPOS', 'P1,60'),
    ...goldenLogical({ base: 5, on: 'SA2', manual: ['FUNC_VNEG', 'ch(5),-68'], rth: ['FUNC_VPOS', 'ch(5),73'] }),
    ...POCKET_CHAIN_LS(button),
    'customFn:', ...POCKET_CHAIN_FN,
    ...goldenFlightModes('Stab', 5), ...goldenWarnings([['SA', 'up'], ['SC', 'mid'], ['SD', 'up']]),
]);
const GOLDEN_POCKET_NAV = goldenPocketNav('SE2');

describe('preset models: YAML', () => {
    test('golden file Pocket Flight & Navigation', () => {
        const result = gen('pocket', 'flightNav', { modelName: 'MYPLANE' });
        assert.equal(result.yaml, GOLDEN_POCKET_NAV);
        assert.equal(result.path, 'MODELS/model00.yml');
        assert.equal(result.name, 'MYPLANE');
    });

    test('every emitted key exists in the board schema, mixes sorted by channel', () => {
        Object.keys(PRESET_DEFS).filter((id) => TEMPLATES[id]).forEach((tpl) => ['maidenTuning', 'flightNav'].forEach((preset) => [false, 'en'].forEach((voice) => {
            const result = gen(tpl, preset, { voice });
            const model = parseModel(result.yaml);
            const schema = SCHEMA[BOARD[tpl]];
            Object.keys(model).forEach((k) => assert.ok(schema.top.includes(k), `${tpl}: top key ${k}`));
            const at = Object.keys(model).map((k) => schema.top.indexOf(k));
            assert.deepEqual(at, at.slice().sort((a, b) => a - b), `${tpl}: top level in schema order`);
            ['header', 'timers', 'mixData', 'limitData', 'logicalSw', 'flightModeData', 'switchWarning'].forEach((k) => assert.ok(k in model, `${tpl}: ${k}`));
            model.mixData.forEach((m) => Object.keys(m).forEach((k) => assert.ok(schema.mixData.includes(k), `${tpl}: mixData.${k}`)));
            Object.values(model.limitData).forEach((m) => Object.keys(m).forEach((k) => assert.ok(schema.limitData.includes(k), `limitData.${k}`)));
            Object.values(model.logicalSw || {}).forEach((m) => Object.keys(m).forEach((k) => assert.ok(schema.logicalSw.includes(k), `logicalSw.${k}`)));
            Object.values(model.customFn || {}).forEach((m) => Object.keys(m).forEach((k) => assert.ok(schema.customFn.includes(k), `customFn.${k}`)));
            Object.values(model.gvars || {}).forEach((m) => Object.keys(m).forEach((k) => assert.ok(schema.gvars.includes(k), `gvars.${k}`)));
            assert.equal('gvars' in model, preset === 'maidenTuning', `${tpl}/${preset}: the variable of the tuning`);
            const dest = model.mixData.map((m) => m.destCh);
            assert.deepEqual(dest, dest.slice().sort((a, b) => a - b), 'mix lines grouped by channel');
            assert.equal('customSwitches' in model, ['gx12', 'tx16smk3', 'tx15', 't15'].includes(tpl));
        })));
    });

    test('checkSchemaKeys rejects unknown keys and blocks', () => {
        assert.deepEqual(checkSchemaKeys('x10', { mixData: [['destCh', 'weight']], logicalSw: [['func', 'def', 'andsw']] }), []);
        assert.deepEqual(codes(checkSchemaKeys('x10', { mixData: [['destCh', 'gvar']] })), ['SCHEMA_KEY']);
        assert.deepEqual(codes(checkSchemaKeys('x10', { customSwitches: [] })), ['SCHEMA_KEY']);
        assert.deepEqual(codes(checkSchemaKeys('pocket', { cfsGroupOn: [] })), ['SCHEMA_KEY']);
        assert.deepEqual(checkSchemaKeys('gx12', { customSwitches: [], cfsGroupOn: [] }), []);
        assert.deepEqual(codes(checkSchemaKeys('x9d', { header: [['name']] })), ['SCHEMA_KEY']);
    });
});

// --- reserved channels and failure cases ---------------------------------------------------------------
describe('preset models: reserved channels and invalid input', () => {
    test('Servo Wizard channels are never used, the core stays on CH5-6', () => {
        const result = gen('horus', 'flightNav', { reservedChannels: [8, 9, 1, 2] });
        assert.deepEqual(result.channels.map((c) => c.channel), [5, 6, 7, 10]);
        const used = parseModel(result.yaml).mixData.map((m) => m.destCh + 1);
        assert.ok(!used.includes(8) && !used.includes(9), 'CH8/CH9 untouched');
        assert.ok(result.modeRanges.every((r) => r.channel !== 8 && r.channel !== 9));
    });

    test('too few free channels: error, no YAML, no ranges', () => {
        // FUNC and OSD need two free channels from CH7 on: CH16 and none
        const result = gen('gx12', 'flightNav', { reservedChannels: [7, 8, 9, 10, 11, 12, 13, 14, 15] });
        assert.ok(codes(result.findings).includes('NO_FREE_CHANNEL'));
        assert.equal(result.yaml, null);
        assert.deepEqual(result.modeRanges, []);
    });

    test('a reserved core channel is an error; CH7 is no core channel any more', () => {
        const result = gen('horus', 'maidenTuning', { reservedChannels: [6] });
        assert.deepEqual(codes(result.findings), ['CORE_CHANNEL_RESERVED']);
        assert.equal(result.yaml, null);
        const seven = gen('horus', 'maidenTuning', { reservedChannels: [7] });
        assert.deepEqual([codes(seven.findings), seven.channels.map((c) => c.channel)], [['MODULE_NOT_SET'], [5, 6, 8, 9, 10, 11]]);
    });

    test('CH13 and up: allowed, but only ELRS Full Res 16ch sends them', () => {
        const result = gen('horus', 'flightNav', { reservedChannels: [8, 9, 10, 11, 12] });
        assert.deepEqual(result.channels.map((c) => c.channel), [5, 6, 7, 13]);
        assert.ok(codes(result.findings).includes('ELRS_FULL_RES_16'));
        assert.ok(result.yaml);
    });

    test('unknown board, transmitter without presets, unknown preset, bad rcmap', () => {
        const unknown = generatePresetModel({ template: { ...TEMPLATES.horus, edgetxBoard: 'x9d' }, preset: 'flightNav' });
        assert.deepEqual(codes(unknown.findings), ['UNKNOWN_BOARD']);
        assert.equal(unknown.yaml, null);
        const noPreset = generatePresetModel({ template: { ...TEMPLATES.horus, id: 'tx12' }, preset: 'flightNav' });
        assert.deepEqual(codes(noPreset.findings), ['NO_PRESET_SUPPORT']);
        assert.deepEqual(codes(gen('horus', 'racing').findings), ['UNKNOWN_PRESET']);
        assert.deepEqual(codes(gen('horus', 'flightNav', { rcmap: 'AETX' }).findings), ['BAD_RCMAP']);
        assert.deepEqual(codes(generatePresetModel({ template: null, preset: 'flightNav' }).findings), ['UNKNOWN_BOARD']);
    });

    test('a level too close to its range edge is refused', () => {
        // MODE edges moved: 1450 instead of 1500 -> level -15 (1423 / 1425 / 1428 us) is 22-27 us from it.
        const defs = { horus: { ...PRESET_DEFS.horus, flightNav: PRESET_DEFS.horus.flightNav.map((c) => (
            c.role === 'MODE' ? { ...c, edges: [900, 1150, 1350, 1450, 1650, 1875, 2100] } : c)) } };
        const result = generatePresetModel({ template: TEMPLATES.horus, preset: 'flightNav', definitions: defs });
        const margin = result.findings.filter((f) => f.code === 'MARGIN');
        assert.equal(margin.length, 3, 'one per ELRS mode');
        assert.equal(result.yaml, null);
        // direct check: hand values 1425 (hybrid) -> 25 us, 1428 (wide) -> 22 us, 1423 (full) -> 27 us
        assert.deepEqual(checkLevelMargins(6, [-100, -44, -15, 15, 44, 100], [900, 1150, 1350, 1450, 1650, 1875, 2100])
            .map((p) => [p.level, p.mode, p.us, p.margin]), [[2, 'hybrid', 1425, 25], [2, 'wide', 1428, 22], [2, 'fullRes', 1423, 27]]);
        // a value outside its own range
        assert.deepEqual(checkLevelMargins(6, [-100, 100], [900, 2050, 2100]).map((p) => [p.level, p.mode, p.margin]),
            [[1, 'hybrid', null], [1, 'wide', null], [1, 'fullRes', null]]);
        assert.deepEqual(checkLevelMargins(6, [-100, -44, -15, 15, 44, 100], [900, 1150, 1350, 1500, 1650, 1875, 2100]), []);
        assert.deepEqual(checkLevelMargins(12, [-100, -44, -15, 15, 44, 100], [900, 1150, 1350, 1500, 1650, 1875, 2100]), [],
            'CH12 (16 positions in Hybrid): 1400 / 1600 us keep exactly 50 us');
    });

    test('RTH must be the top line of the mode channel', () => {
        const defs = { horus: { ...PRESET_DEFS.horus, flightNav: PRESET_DEFS.horus.flightNav.map((c) => (
            c.role === 'MODE' ? { ...c, lines: [c.lines[c.lines.length - 1], ...c.lines.slice(0, -1)] } : c)) } };
        const result = generatePresetModel({ template: TEMPLATES.horus, preset: 'flightNav', definitions: defs });
        assert.ok(codes(result.findings).includes('RTH_PRIORITY'));
        assert.equal(result.yaml, null);
    });

    test('definition guards: ARM not alone on CH5, more than 6 levels', () => {
        const noArm = { pocket: { ...PRESET_DEFS.pocket, flightNav: PRESET_DEFS.pocket.flightNav.map((c) => (
            c.role === 'ARM' ? { ...c, direct: 'SD' } : c)) } };
        assert.ok(codes(generatePresetModel({ template: TEMPLATES.pocket, preset: 'flightNav', definitions: noArm }).findings).includes('CORE_ARM'));
        const seven = { pocket: { ...PRESET_DEFS.pocket, flightNav: PRESET_DEFS.pocket.flightNav.map((c) => (
            c.role === 'MODE' ? { ...c, levels: [...c.levels, ...c.levels.slice(0, 3)] } : c)) } };
        const result = generatePresetModel({ template: TEMPLATES.pocket, preset: 'flightNav', definitions: seven });
        assert.ok(codes(result.findings).includes('TOO_MANY_LEVELS'));
        assert.equal(result.yaml, null);
    });

    test('an unverified switch is refused', () => {
        const defs = { horus: { ...PRESET_DEFS.horus, flightNav: PRESET_DEFS.horus.flightNav.map((c) => (
            c.role === 'FUNC' ? { ...c, lines: [...c.lines.slice(0, 4), { when: [['6POS', 0]], level: 3, rth: false }] } : c)) } };
        const result = generatePresetModel({ template: TEMPLATES.horus, preset: 'flightNav', definitions: defs });
        assert.ok(codes(result.findings).includes('UNKNOWN_SWITCH'));
        assert.equal(result.yaml, null);
    });
});

// --- voice --------------------------------------------------------------------------------------------------
const SOUNDS = [...Object.values(SOUND_FILES), ACRO_SOUND];

describe('preset models: voice', () => {
    test('one announcement per flight mode, only files the voices have', () => {
        const result = gen('horus', 'flightNav', { voice: 'en' });
        const model = parseModel(result.yaml);
        // the announcements; the other special functions are those of the button chain (radio-ifwg.test.mjs)
        const tracks = Object.values(model.customFn).filter((f) => f.func === 'PLAY_TRACK');
        const files = tracks.map((f) => f.def);
        assert.deepEqual(files.map((d) => d.split(',')[0]).sort(),
            ['enacrmod', 'enangmod', 'enlncmod', 'enmanmod', 'ennavcrs', 'ennavpos', 'ennavrth', 'ennavwp', 'enosd1', 'enosd2', 'enosd3', 'enosdoff']);
        // no announcement of arming, also not of the arm lock: the radio cannot know whether INAV accepted it
        assert.ok(!files.some((d) => /^(armed|disarm|arm)/.test(d)));
        files.forEach((d) => {
            assert.ok(SOUNDS.includes(d.split(',')[0].slice(2)));
            assert.match(d, /^[a-z0-9]{1,8},1,!1x$/, 'enabled, once, not at power-up');
        });
        Object.values(model.customFn).forEach((f) => assert.ok(['PLAY_TRACK', 'RESET', 'PLAY_SOUND', 'OVERRIDE_CHANNEL'].includes(f.func), f.func));
        assert.match(result.findings.find((f) => f.code === 'VOICE_NO_FILE').text, /MULTI FUNCTION/);
    });

    test('the announcement follows the channel value; RTH and LAUNCH are announced by CH6', () => {
        const result = gen('horus', 'flightNav', { voice: 'en' });
        const model = parseModel(result.yaml);
        const play = (state) => playing(model, simulate(model, { SB: 1, SC: 1, SD: 1, SE: 1, ...state }, TEMPLATES.horus));
        assert.deepEqual(play({ SA: 2 }), ['enmanmod']);
        assert.deepEqual(play({ SA: 1 }), ['enacrmod']);
        assert.deepEqual(play({ SA: 0 }), ['enangmod']);
        // CRUISE / WP on FUNC, CH6 on ANGLE for them
        assert.deepEqual(play({ SA: 0, SB: 0 }), ['enangmod', 'ennavcrs']);
        assert.deepEqual(play({ SA: 1, SD: 0, SB: 0 }), ['ennavcrs', 'ennavpos']);
        assert.deepEqual(play({ SA: 1, SB: 2 }), ['enangmod', 'ennavwp']);
        assert.deepEqual(play({ SA: 2, SD: 2 }), ['ennavrth']);
        assert.deepEqual(play({ SA: 1, SE: 0, P1: 0 }), ['enlncmod', 'enosd1']);
        assert.deepEqual(play({ SA: 2, SE: 0 }), ['enmanmod'], 'MANUAL beats LAUNCH');
        assert.deepEqual(play({ SA: 1, SC: 2, SH: 2, P1: 40 }), ['enacrmod', 'enosd2']);
        assert.deepEqual(play({ SA: 1, P1: 100 }), ['enacrmod', 'enosd3']);
        assert.deepEqual(play({ SA: 1, P1: -100 }), ['enacrmod', 'enosdoff']);
    });

    test('Maiden & Tuning announces the trims and AUTO TUNE as well', () => {
        const result = gen('horus', 'maidenTuning', { voice: 'en' });
        const files = Object.values(parseModel(result.yaml).customFn).filter((f) => f.func === 'PLAY_TRACK').map((f) => f.def.split(',')[0]);
        ['enaltrim', 'enautotn', 'ensatrim'].forEach((f) => assert.ok(files.includes(f), `${f} in ${files}`));
        const silent = result.findings.find((f) => f.code === 'VOICE_NO_FILE');
        assert.ok(!silent || !/AUTO LEVEL TRIM|AUTO TUNE|SERVO AUTOTRIM|OSD OFF/.test(silent.text), silent && silent.text);
    });

    test('without voice: no announcement; GX12 reports the modes without a sound file', () => {
        const plain = parseModel(gen('gx12', 'flightNav').yaml);
        assert.ok(!Object.values(plain.customFn).some((f) => f.func === 'PLAY_TRACK'));
        // SH pressed AND armed, that AND SD, that AND SC Up: 3; the slider S1 in 4 steps: 4; the 16 basic ones (since
        // the pair lock of SA + SG: thrLow, both, ready, primed, primeAny, go, armed, run, armed AND run,
        // flying, fell, quick, rescue = 13; the flight mode on CH6: 3); the button chain: 13
        assert.equal(Object.keys(plain.logicalSw).length, 3 + 4 + 16 + 13);
        const voiced = gen('gx12', 'flightNav', { voice: 'en' });
        assert.match(voiced.findings.find((f) => f.code === 'VOICE_NO_FILE').text, /^No announcement for MISSION CHANGE, MULTI FUNCTION: the voices have no file for it$/);
        const model = parseModel(voiced.yaml);
        assert.deepEqual(playing(model, simulate(model, { SB: 1, SC: 1, SE: 2, SL1: 100 }, TEMPLATES.gx12)), ['ennavrth', 'enosd3']);
    });
});

// --- panel export -----------------------------------------------------------------------------------------
describe('presetExport (radioWizardPanel.js)', () => {
    test('feeds planApply unchanged and carries the craft name', () => {
        const view = presetExport({ transmitter: 'horus', preset: 'flightNav', rcMap: [0, 1, 3, 2], modelName: ' Ka 8b ', reservedChannels: [8] });
        assert.equal(view.ok, true);
        assert.equal(view.stage, 'mission');
        assert.equal(view.modelName, 'Ka 8b');
        assert.equal(view.rcmap, 'AETR');
        assert.deepEqual(view.fcRanges, toFcModeRanges(gen('horus', 'flightNav', { reservedChannels: [8] }).modeRanges));
        assert.ok(view.fcRanges.every((r) => r.auxChannelIndex !== 3), 'CH8 reserved');
        const ids = [...new Set(view.fcRanges.map((r) => r.id))];
        const plan = planApply({ view, knownIds: ids, auxChannelCount: 12, slotCount: 40 });
        assert.equal(plan.ok, true);
        // ARM 1, MODE 5 (MANUAL, ANGLE, POSHOLD, LAUNCH, RTH), FUNC 3 (CRUISE, MULTI FUNCTION, WP), OSD on S1 4
        assert.equal(plan.ranges.length, 13);
        const bad = presetExport({ transmitter: 'horus', preset: 'flightNav', reservedChannels: [6] });
        assert.equal(bad.ok, false);
        assert.equal(bad.yaml, null);
        assert.equal(planApply({ view: bad, knownIds: ids, auxChannelCount: 12 }).ok, false);
    });
});

// --- beta transmitters (TX16S Mark III, TX15, Jumper T15, Boxer) -----------------------------------------
// Expected by hand from the core of profiles.js and the three preset
// patterns: Mark III = Horus, TX15 and T15 = GX12 with SW1-SW6, Boxer = Pocket with its button SF. The ranges are the
// hand tables of the pattern, because each switch has the same kind and position as there:
//   Mark III: ARM SF Down (2-pos), STAB SA, RTH SD Down, as on the Horus.
//   TX15: ARM SB Down (3-pos, like SF of the GX12), STAB SA, RTH SD Down + Up NAV LAUNCH, nav SC, SF pressed MULTI
//         FUNCTION, SE Down MISSION CHANGE, SW1-SW3 OSD ALT 1-3.
//   T15:  ARM SC Down, STAB SA, RTH SB Down + Up NAV LAUNCH, nav SD, rest as TX15.
//   Boxer: ARM SA Down (2-pos), STAB SB, RTH SC Down + Up NAV LAUNCH (Maiden), SD Down AUTO TUNE / NAV LAUNCH, SF MULTI.
const BETA_RANGES = {
    'tx16smk3/maidenTuning': EXPECTED_RANGES['horus/maidenTuning'],
    'tx16smk3/flightNav': EXPECTED_RANGES['horus/flightNav'],
    // TX15 / T15 keep their ARM switch (3-pos, Down: 1750-2100); only the GX12 arms with a button pair
    'tx15/maidenTuning': [R(0, 5, 1750, 2100), ...EXPECTED_RANGES['gx12/maidenTuning'].slice(1)],
    'tx15/flightNav': [R(0, 5, 1750, 2100), ...EXPECTED_RANGES['gx12/flightNav'].slice(1)],
    't15/maidenTuning': [R(0, 5, 1750, 2100), ...EXPECTED_RANGES['gx12/maidenTuning'].slice(1)],
    't15/flightNav': [R(0, 5, 1750, 2100), ...EXPECTED_RANGES['gx12/flightNav'].slice(1)],
    'boxer/maidenTuning': EXPECTED_RANGES['pocket/maidenTuning'],
    'boxer/flightNav': EXPECTED_RANGES['pocket/flightNav'],
};

// What the FC sees for a switch state, stated without the generator: { ids } per preset. CH6: RTH >
// MANUAL > LAUNCH > POSHOLD > (ANGLE for a navigation mode of another channel) > ANGLE / ACRO, each with ANGLE but
// MANUAL / ACRO; CRUISE / WP of another channel are on whatever CH6 says (INAV decides).
const B = BOX;
// CH6: { rth, manual, launch, wp, poshold, angle } true for the positions of the state (wp: the GX12 family's seventh level)
const ch6 = ({ rth, manual, launch, wp = false, poshold = false, angle }) => {
    if (rth) return [B.ANGLE, B.NAV_RTH];
    if (manual) return [B.MANUAL];
    if (launch) return [B.ANGLE, B.NAV_LAUNCH];
    if (wp) return [B.ANGLE, B.NAV_WP];
    if (poshold) return [B.ANGLE, B.NAV_POSHOLD];
    return angle ? [B.ANGLE] : [];
};
const oracle = {
    tx16smk3: {
        maidenTuning: (s) => {
            const m = ch6({ rth: s.SD === 2, manual: s.SA === 2, launch: s.SE === 0, poshold: s.SD === 0, angle: s.SA === 0 });
            if (s.SF === 2) m.push(B.ARM);
            if (s.SD === 0) return m;       // POSHOLD: no tuning mode
            if (s.SC === 0) m.push(B.AUTO_LEVEL_TRIM);
            if (s.SC === 2) m.push(B.AUTO_TUNE);
            if (s.SG === 0) m.push(B.SERVO_AUTOTRIM);
            return m;
        },
        flightNav: (s) => {
            const m = ch6({ rth: s.SD === 2, manual: s.SA === 2, launch: s.SE === 0, poshold: s.SD === 0, angle: s.SA === 0 || s.SB !== 1 });
            if (s.SF === 2) m.push(B.ARM);
            if (s.SB === 0) m.push(B.NAV_CRUISE);
            if (s.SB === 2) m.push(B.NAV_WP);
            // SC without a mode (OSD on S1, default step here); MULTI FUNCTION only while armed (SF Down)
            if (s.SH === 2 && s.SF === 2) m.push(B.MULTI_FUNCTION);
            return m;
        },
    },
};
// TX15 and T15: arm, rth, nav switch of the transmitter
const buttonsOracle = ({ arm, rth, nav }) => ({
    maidenTuning: (s) => {
        const m = ch6({ rth: s[rth] === 2, manual: s.SA === 2, launch: s[rth] === 0, poshold: s[nav] === 0, angle: s.SA === 0 });
        if (s[arm] === 2) m.push(B.ARM);
        if (s[nav] === 2) m.push(B.AUTO_TUNE);
        else if (s[nav] === 1 && s.SE === 2) m.push(B.AUTO_LEVEL_TRIM);
        return m;
    },
    flightNav: (s) => {
        // the nav switch is always somewhere: Mid POSHOLD and Down WP on CH6 (WP its seventh level, below
        // LAUNCH, MANUAL and RTH), Up CRUISE on FUNC with CH6 on ANGLE
        const m = ch6({ rth: s[rth] === 2, manual: s.SA === 2, launch: s[rth] === 0, wp: s[nav] === 2, poshold: s[nav] === 1, angle: true });
        if (s[arm] === 2) m.push(B.ARM);
        if (s[nav] === 0) m.push(B.NAV_CRUISE);
        // the function buttons carry nothing (OSD on S1, default step here); MULTI FUNCTION only while armed
        if (s.SF === 2 && s[arm] === 2) m.push(B.MULTI_FUNCTION);
        // SE Down MISSION CHANGE, but CRUISE beats it on FUNC: WP is off then, so MISSION CHANGE would do nothing
        if (s.SE === 2 && s[nav] !== 0) m.push(B.MISSION_CHANGE);
        return m;
    },
});
oracle.tx15 = buttonsOracle({ arm: 'SB', rth: 'SD', nav: 'SC' });
oracle.t15 = buttonsOracle({ arm: 'SC', rth: 'SB', nav: 'SD' });
oracle.boxer = {
    maidenTuning: (s) => {
        const m = ch6({ rth: s.SC === 2, manual: s.SB === 2, launch: s.SC === 0, angle: s.SB === 0 });
        if (s.SA === 2) m.push(B.ARM);
        if (s.SD === 2 && s.SC !== 0) m.push(B.AUTO_TUNE);
        if (s.SF === 2 && s.SA === 2) m.push(B.MULTI_FUNCTION);   // only while armed
        return m;
    },
    flightNav: (s) => {
        const m = ch6({ rth: s.SC === 2, manual: s.SB === 2, launch: s.SD === 2, poshold: s.SC === 0, angle: s.SB === 0 });
        if (s.SA === 2) m.push(B.ARM);
        if (s.SF === 2 && s.SA === 2) m.push(B.MULTI_FUNCTION);   // only while armed
        return m;
    },
};
// Every state of the switches the presets read: 3-pos 0/1/2, 2-pos and buttons 0/2, GR1 the selected button 0..5
const STATES = {
    tx16smk3: { SA: 3, SB: 3, SC: 3, SD: 3, SE: 3, SF: 2, SG: 3, SH: 2 },
    tx15: { SA: 3, SB: 3, SC: 3, SD: 3, SE: 2, SF: 2, GR1: 6 },
    t15: { SA: 3, SB: 3, SC: 3, SD: 3, SE: 2, SF: 2, GR1: 6 },
    boxer: { SA: 2, SB: 3, SC: 3, SD: 2, SF: 2 },
};
function* allStates(spec) {
    const names = Object.keys(spec);
    const values = (n) => (n === 'GR1' ? [0, 1, 2, 3, 4, 5] : spec[n] === 3 ? [0, 1, 2] : [0, 2]);
    const walk = function* (i, state) {
        if (i === names.length) { yield state; return; }
        for (const v of values(names[i])) yield* walk(i + 1, { ...state, [names[i]]: v });
    };
    yield* walk(0, {});
}

describe('preset models: beta transmitters', () => {
    Object.keys(BETA_RANGES).forEach((key) => {
        const [tpl, preset] = key.split('/');
        test(`${key}: hand-derived ranges and channels`, () => {
            const result = gen(tpl, preset);
            assert.deepEqual(codes(result.findings), ['MODULE_NOT_SET']);
            assert.deepEqual(result.modeRanges.map((r) => R(r.id, r.channel, r.range.start, r.range.end)), BETA_RANGES[key]);
            const pattern = { tx16smk3: 'horus', tx15: 'gx12', t15: 'gx12', boxer: 'pocket' }[tpl];
            assert.deepEqual(result.channels.map((c) => [c.channel, c.name]), EXPECTED_CHANNELS[`${pattern}/${preset}`]);
            const ids = new Set(result.modeRanges.map((r) => r.id));
            assert.deepEqual(sorted([...ids]), sorted([...new Set([...stageModeIds(TEMPLATES[tpl], PRESET_STAGE[preset]), ...PRESET_OSD_IDS])]));
        });
        test(`${key}: every switch state, every ELRS mode, against the hand rule`, () => {
            const result = gen(tpl, preset, { voice: 'en' });
            const model = parseModel(result.yaml);
            let n = 0;
            for (const state of allStates(STATES[tpl])) {
                const sim = simulate(model, state, TEMPLATES[tpl]);
                const want = sorted([...new Set(oracle[tpl][preset](state))]);
                ELRS.forEach((mode) => assert.deepEqual(activeModes(result, sim.weights, mode), want, `${JSON.stringify(state)} ${mode}`));
                n++;
            }
            const count = Object.entries(STATES[tpl]).reduce((p, [, v]) => p * v, 1);
            assert.equal(n, count);
        });
    });

    test('the core switches of the files are those of profiles.js; Mark III and Horus write the same mixes', () => {
        const mixes = (tpl, preset) => parseModel(gen(tpl, preset).yaml).mixData.filter((m) => m.destCh === 4);
        // behind the switch line the arm lock: the disarm position (2-pos Up -100, 3-pos Mid 0) in the ARM position, the
        // switch again while armed; armed = the 7th lock switch behind the model's own logical switches, with tuning
        // windows and ok behind the first one (thrLow, [windows], [ok], flown, seen, primed, may, hold, armed):
        // own ones since IFWG stage 2: the S1 steps 4, Adj P 5 (gv > 0..4), Adj V 2 (tuning AND trim), button AND armed 1
        // tx16smk3: SH+armed, that+SB Up, that+SB Down 3 (FUNC), S1 4 = 7 own -> L14;
        // tx15: SF+armed, that+SE, that+SC Up 3 (FUNC), S1 4 = 7 own -> L14;
        // t15 maidenTuning: S1 4, Adj P 5, Adj V 2 = 11 own, 3 tuning (Up, Down, OR) + ok -> L22;
        // boxer maidenTuning: SC Up before / after it was left 2, SF+armed, that+SD, that+SC Up, that+chosen 4, S1 4, Adj P 5,
        // Adj V 2 = 17 own, 2 tuning + ok -> L27
        const lines = (sw, weight, n) => [{ destCh: 4, srcRaw: sw, weight: 100 }, { destCh: 4, srcRaw: 'MAX', mltpx: 'REPL', weight, swtch: `${sw}2` },
            { destCh: 4, srcRaw: sw, mltpx: 'REPL', weight: 100, swtch: `L${n}` }];
        assert.deepEqual(mixes('tx16smk3', 'flightNav'), lines('SF', -100, 14));
        assert.deepEqual(mixes('tx15', 'flightNav'), lines('SB', 0, 14));
        assert.deepEqual(mixes('t15', 'maidenTuning'), lines('SC', 0, 22));
        assert.deepEqual(mixes('boxer', 'maidenTuning'), lines('SA', -100, 27));
        ['maidenTuning', 'flightNav'].forEach((preset) => {
            assert.deepEqual(parseModel(gen('tx16smk3', preset).yaml).mixData, parseModel(gen('horus', preset).yaml).mixData, preset);
        });
    });

    test('golden file Boxer Flight & Navigation: the Pocket file with the button SF', () => {
        const result = gen('boxer', 'flightNav', { modelName: 'MYPLANE' });
        assert.equal(result.yaml, goldenPocketNav('SF2'));
        assert.equal(result.path, 'MODELS/model00.yml');
    });
});

// --- channels as the IFWG models ----------------------------------------------------------------------------
describe('preset models: no more channels than the IFWG models, RTH and NAV LAUNCH on CH6', () => {
    // By hand from presets.js PRESET_DEFS: the core CH5 / CH6, the others in definition order from CH7, past the Servo
    // Wizard's channels. Horus / TX16S Mark III and Pocket / Boxer as their pattern; TX15 and T15 as the GX12.
    const TABLE = {
        horus: { maidenTuning: ['ARM', 'MODE', 'TUNE', 'OSD', 'AdjP', 'AdjV'], flightNav: ['ARM', 'MODE', 'FUNC', 'OSD'] },
        gx12: { maidenTuning: ['ARM', 'MODE', 'TUNE', 'OSD', 'AdjP', 'AdjV'], flightNav: ['ARM', 'MODE', 'FUNC', 'OSD'] },
        pocket: { maidenTuning: ['ARM', 'MODE', 'FUNC', 'OSD', 'AdjP', 'AdjV'], flightNav: ['ARM', 'MODE', 'FUNC', 'OSD'] },
    };
    const PATTERN = { horus: 'horus', tx16smk3: 'horus', gx12: 'gx12', tx15: 'gx12', t15: 'gx12', pocket: 'pocket', boxer: 'pocket' };
    const FREE = [5, 6, 7, 8, 9, 10, 11];
    const SERVO_ON_8 = [5, 6, 7, 9, 10, 11, 12];
    Object.keys(PATTERN).forEach((tpl) => ['maidenTuning', 'flightNav'].forEach((preset) => {
        test(`${tpl} ${preset}: channel table, also with a servo on CH8`, () => {
            const names = TABLE[PATTERN[tpl]][preset];
            assert.deepEqual(gen(tpl, preset).channels.map((c) => [c.channel, c.name]), names.map((n, i) => [FREE[i], n]));
            const servo = gen(tpl, preset, { reservedChannels: [8] });
            assert.deepEqual(codes(servo.findings), ['MODULE_NOT_SET']);
            assert.deepEqual(servo.channels.map((c) => [c.channel, c.name]), names.map((n, i) => [SERVO_ON_8[i], n]));
        });
    }));

    test('CH6 levels in us for every ELRS mode, by hand, each inside its range with 50 us to the edge (seven levels: 25 us)', () => {
        // Hand tables (top of this file): Hybrid / Wide / Full Res per weight; ranges 900-1150-1350-1500-1650-1875-2100
        // (6 levels) and 900-1150-1350-1475-1550-1650-1875-2100 (7 levels, the
        // GX12 family's Flight & Navigation, 25 us to the edges as the IFWG models)
        const GX12_FAMILY = ['gx12', 'tx15', 't15'];
        const seven = [[-100, [1000, 1000, 988], 900, 1150], [-44, [1275, 1270, 1275], 1150, 1350], [-16, [1425, 1412, 1418], 1350, 1475],
            [0, [1500, 1508, 1500], 1475, 1550], [16, [1575, 1587, 1581], 1550, 1650], [44, [1725, 1730, 1725], 1650, 1875],
            [100, [2000, 2000, 2011], 1875, 2100]];
        const sevenModes = [[12], [], [1], [1, 11], [1, 28], [1, 36], [1, 10]];
        const six = [[-100, [1000, 1000, 988], 900, 1150], [-44, [1275, 1270, 1275], 1150, 1350], [-15, [1425, 1428, 1423], 1350, 1500],
                [15, [1575, 1571, 1576], 1500, 1650], [44, [1725, 1730, 1725], 1650, 1875], [100, [2000, 2000, 2011], 1875, 2100]];
        const sixModes = [[12], [], [1], [1, 11], [1, 36], [1, 10]];
        Object.keys(PATTERN).forEach((tpl) => ['maidenTuning', 'flightNav'].forEach((preset) => {
            const ch6 = gen(tpl, preset).channels.find((c) => c.channel === 6);
            const isSeven = preset === 'flightNav' && GX12_FAMILY.includes(tpl);
            const table = isSeven ? seven : six;
            const margin = isSeven ? 25 : 50;
            assert.deepEqual(ch6.levels.map((l) => [l.weight, ELRS.map((m) => l.micros[m]), l.range.start, l.range.end]), table, `${tpl} ${preset}`);
            assert.deepEqual(ch6.levels.map((l) => sorted(l.modes)), isSeven ? sevenModes : sixModes, `${tpl} ${preset}`);
            table.forEach(([, us, start, end]) => us.forEach((v) => assert.ok(v - start >= margin && end - v >= margin, `${tpl} ${preset} ${v}`)));
        }));
        // exactly 25 us somewhere: the centre level's Wide value 1508 to 1550 is 42, Hybrid / Full Res 1500 to 1475 is 25
        assert.equal(Math.min(...seven.flatMap(([, us, start, end]) => us.map((v) => Math.min(v - start, end - v)))), 25);
    });

    test('a seventh level (the centre of ELRS "7pos") keeps 25 us, never 50: only the mode channel may have it, with 25 us', () => {
        // 1425 / 1500 / 1575 us (Hybrid) are 75 us apart: any 25 us grid edge between them is 25 us from one of them
        const best = [900, 1150, 1350, 1475, 1550, 1650, 1875, 2100];
        assert.ok(checkLevelMargins(6, [-100, -44, -15, 0, 15, 44, 100], best).some((p) => p.mode === 'hybrid' && p.margin === 25));
        // the IFWG Std model's own CH6 ranges: ANGLE 1375-1450 around 1425, HORIZON 1475-1550 around 1500: 25 us
        assert.deepEqual([1425 - 1375, 1450 - 1425, 1500 - 1475, 1550 - 1500], [50, 25, 25, 50]);
        // -15 / 15 do not keep 25 us in Wide (1428 to 1475 is 47, but 1508 to 1550 is 42 and 1571 to 1550 is 21); -16 / 16 do
        assert.deepEqual(checkLevelMargins(6, [-100, -44, -15, 0, 15, 44, 100], best, null, 25).map((p) => [p.level, p.mode, p.us, p.margin]),
            [[4, 'wide', 1571, 21]]);
        assert.deepEqual(checkLevelMargins(6, [-100, -44, -16, 0, 16, 44, 100], best, null, 25), []);
        assert.equal(checkLevelMargins(6, [-100, -44, -16, 0, 16, 44, 100], best).length > 0, true, '50 us: refused');
        // seven levels on another channel than the mode channel: refused, as more than six anywhere else
        const defs = { horus: { ...PRESET_DEFS.horus, flightNav: PRESET_DEFS.horus.flightNav.map((c) => (c.role === 'FUNC'
            ? { ...c, levels: [...c.levels, c.levels[0]] } : c)) } };
        assert.ok(codes(generatePresetModel({ template: TEMPLATES.horus, preset: 'flightNav', definitions: defs }).findings).includes('TOO_MANY_LEVELS'));
        // eight on the mode channel: refused
        const eight = { gx12: { ...PRESET_DEFS.gx12, flightNav: PRESET_DEFS.gx12.flightNav.map((c) => (c.role === 'MODE'
            ? { ...c, levels: [...c.levels, c.levels[2]] } : c)) } };
        assert.ok(codes(generatePresetModel({ template: TEMPLATES.gx12, preset: 'flightNav', definitions: eight }).findings).includes('TOO_MANY_LEVELS'));
    });

    test('every mode one range in every preset: works with mode_range_logic_operator AND as with OR', () => {
        Object.keys(PATTERN).forEach((tpl) => ['maidenTuning', 'flightNav'].forEach((preset) => {
            const ids = gen(tpl, preset).modeRanges.map((r) => r.id);
            assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], `${tpl} ${preset}`);
        }));
    });

    // Every state of the switches the presets read (3-pos 0/1/2, 2-pos and buttons 0/2)
    const ALL_STATES = {
        horus: { SA: 3, SB: 3, SC: 3, SD: 3, SE: 3, SF: 2, SG: 3, SH: 2 },
        tx16smk3: { SA: 3, SB: 3, SC: 3, SD: 3, SE: 3, SF: 2, SG: 3, SH: 2 },
        gx12: { SB: 3, SC: 3, SE: 3, SF: 3, SG: 2, SH: 2 },
        tx15: { SA: 3, SB: 3, SC: 3, SD: 3, SE: 2, SF: 2 },
        t15: { SA: 3, SB: 3, SC: 3, SD: 3, SE: 2, SF: 2 },
        pocket: { SA: 2, SB: 3, SC: 3, SD: 2, SE: 2 },
        boxer: { SA: 2, SB: 3, SC: 3, SD: 2, SF: 2 },
    };
    // The state value of a profile position: 3-pos as it is, 2-pos position 1 = 2
    const stateOf = (tpl, sw, pos) => (TEMPLATES[tpl].inventory.find((e) => e.name === sw).type === '3pos' ? pos : pos * 2);
    function* states(spec) {
        const names = Object.keys(spec);
        const walk = function* (i, state) {
            if (i === names.length) { yield state; return; }
            for (const v of (spec[names[i]] === 3 ? [0, 1, 2] : [0, 2])) yield* walk(i + 1, { ...state, [names[i]]: v });
        };
        yield* walk(0, {});
    }

    test('RTH beats everything, LAUNCH never with RTH or MANUAL: every switch state, every ELRS mode, every preset', () => {
        let n = 0;
        Object.keys(ALL_STATES).forEach((tpl) => ['maidenTuning', 'flightNav'].forEach((preset) => {
            const result = gen(tpl, preset);
            const model = parseModel(result.yaml);
            const { RTH, STAB } = PROFILES[tpl].core;
            for (const state of states(ALL_STATES[tpl])) {
                const sim = simulate(model, state, TEMPLATES[tpl]);
                const rthSelected = state[RTH.sw] === stateOf(tpl, RTH.sw, RTH.pos);
                const manualSelected = state[STAB.sw] === 2;
                ELRS.forEach((mode) => {
                    const ids = activeModes(result, sim.weights, mode);
                    const where = `${tpl} ${preset} ${JSON.stringify(state)} ${mode}`;
                    if (ids.includes(BOX.NAV_LAUNCH)) assert.ok(!ids.includes(BOX.NAV_RTH) && !ids.includes(BOX.MANUAL), where);
                    if (rthSelected) {
                        assert.ok(ids.includes(BOX.NAV_RTH) && ids.includes(BOX.ANGLE) && !ids.includes(BOX.MANUAL), where);
                        assert.equal(inavMode(ids, true), 'RTH', where);           // also armed with the launch switch on
                    } else {
                        assert.ok(!ids.includes(BOX.NAV_RTH), where);
                        if (manualSelected) assert.deepEqual([inavMode(ids, true), ids.includes(BOX.NAV_LAUNCH)], ['MANUAL', false], where);
                    }
                });
                n++;
            }
        }));
        assert.equal(n, 2 * (2 * 3 ** 6 * 4 + 3 ** 4 * 4 * 1 + 2 * 3 ** 4 * 4 + 2 * 3 ** 2 * 8));
    });

    test('NAV LAUNCH only where its switch is, never in flight by another switch; RTH and MANUAL take it away', () => {
        // the launch position by hand: Horus / Mark III SE Up, GX12 SE Up, TX15 SD Up, T15 SB Up; Pocket / Boxer Maiden SC
        // Up, Flight & Navigation SD Down
        const LAUNCH = { horus: ['SE', 0], tx16smk3: ['SE', 0], gx12: ['SE', 0], tx15: ['SD', 0], t15: ['SB', 0] };
        Object.keys(ALL_STATES).forEach((tpl) => ['maidenTuning', 'flightNav'].forEach((preset) => {
            const [sw, value] = LAUNCH[tpl] || (preset === 'maidenTuning' ? ['SC', 0] : ['SD', 2]);
            const result = gen(tpl, preset);
            const model = parseModel(result.yaml);
            const { RTH, STAB } = PROFILES[tpl].core;
            for (const state of states(ALL_STATES[tpl])) {
                const ids = activeModes(result, simulate(model, state, TEMPLATES[tpl]).weights, 'hybrid');
                const want = state[sw] === value && state[RTH.sw] !== stateOf(tpl, RTH.sw, RTH.pos) && state[STAB.sw] !== 2;
                assert.equal(ids.includes(BOX.NAV_LAUNCH), want, `${tpl} ${preset} ${JSON.stringify(state)}`);
                if (want) assert.ok(ids.includes(BOX.ANGLE), 'LAUNCH with ANGLE');
            }
        }));
    });

    test('guards: RTH only on CH6, with ANGLE; LAUNCH only on CH6, below MANUAL, never with RTH or MANUAL', () => {
        const withDefs = (tpl, preset, change) => generatePresetModel({
            template: TEMPLATES[tpl], preset, definitions: { [tpl]: { ...PRESET_DEFS[tpl], [preset]: change(PRESET_DEFS[tpl][preset]) } },
        });
        const mode = (fn) => (list) => list.map((c) => (c.role === 'MODE' ? fn(c) : c));
        const levelsAt = (c, i, levels) => ({ ...c, levels: c.levels.map((l, k) => (k === i ? { ...l, modes: levels } : l)) });
        // the LAUNCH line above the MANUAL line: LAUNCH would beat MANUAL
        const swap = mode((c) => {
            const lines = c.lines.slice();
            const li = lines.findIndex((l) => c.levels[l.level].modes.includes(BOX.NAV_LAUNCH));
            const mi = lines.findIndex((l) => c.levels[l.level].modes.includes(BOX.MANUAL));
            [lines[li], lines[mi]] = [lines[mi], lines[li]];
            return { ...c, lines };
        });
        const probes = [
            ['LAUNCH above MANUAL', 'horus', 'maidenTuning', swap, 'LAUNCH_EXCLUSIVE'],
            ['LAUNCH above MANUAL (6 levels)', 'pocket', 'flightNav', swap, 'LAUNCH_EXCLUSIVE'],
            ['LAUNCH level with MANUAL', 'horus', 'maidenTuning', mode((c) => levelsAt(c, 4, [BOX.NAV_LAUNCH, BOX.MANUAL])), 'LAUNCH_EXCLUSIVE'],
            ['LAUNCH level with RTH', 'horus', 'maidenTuning', mode((c) => levelsAt(c, 4, [BOX.NAV_LAUNCH, BOX.NAV_RTH, BOX.ANGLE])), 'LAUNCH_EXCLUSIVE'],
            ['LAUNCH on FUNC', 'pocket', 'flightNav', (list) => list.map((c) => (c.role === 'FUNC' ? levelsAt(c, 1, [BOX.MULTI_FUNCTION, BOX.NAV_LAUNCH]) : c)), 'LAUNCH_EXCLUSIVE'],
            ['RTH level without ANGLE', 'horus', 'flightNav', mode((c) => levelsAt(c, 5, [BOX.NAV_RTH])), 'CORE_RTH'],
            ['RTH level with MANUAL', 'horus', 'flightNav', mode((c) => levelsAt(c, 5, [BOX.NAV_RTH, BOX.ANGLE, BOX.MANUAL])), 'CORE_RTH'],
            ['RTH also on FUNC', 'pocket', 'flightNav', (list) => list.map((c) => (c.role === 'FUNC' ? levelsAt(c, 1, [BOX.MULTI_FUNCTION, BOX.NAV_RTH]) : c)), 'CORE_RTH'],
            ['no RTH on CH6', 'pocket', 'flightNav', mode((c) => levelsAt(c, 5, [BOX.ANGLE])), 'CORE_RTH'],
        ];
        probes.forEach(([name, tpl, preset, change, code]) => {
            const result = withDefs(tpl, preset, change);
            assert.ok(codes(result.findings).includes(code), `${name}: ${codes(result.findings)}`);
            assert.equal(result.yaml, null, name);
        });
        // unchanged definitions pass
        assert.deepEqual(codes(withDefs('horus', 'flightNav', (list) => list).findings), ['CHAIN_ARMING_UNREAD', 'MODULE_NOT_SET']);
    });
});

// --- a preset with the pilot's switch changes (applyPresetChanges) ------------------------------------------------------
// Goldens by hand from the preset definitions (presets.js horusStyle, LV_NAV) and the level tables above. Horus core:
// ARM SF Down, STAB SA (Up ANGLE / Mid ACRO / Down MANUAL), RTH SD Down. Maiden & Tuning: ARM 5, MODE 6, TUNE 7, OSD 8,
// Adj P 9, Adj V 10, so the first free channel is CH11.
describe('a preset with the pilot\'s switch changes', () => {
    const { MANUAL, ANGLE, NAV_POSHOLD, NAV_RTH, NAV_LAUNCH, NAV_WP, BEEPER, MULTI_FUNCTION, ARM } = BOX;
    const edited = (preset, changes, extra = {}) => gen('horus', preset, { changes, ...extra });
    const rangesOf = (result, channel) => result.modeRanges.filter((r) => r.channel === channel).map((r) => R(r.id, r.channel, r.range.start, r.range.end));
    const errors = (result) => result.findings.filter((f) => f.level === 'error');
    const channelsOf = (result) => result.channels.map((c) => [c.channel, c.role]);
    const result7Weights = (result) => result.channels.find((c) => c.channel === 6).levels.map((l) => l.weight);
    const MAIDEN_CHANNELS = [[5, 'ARM'], [6, 'MODE'], [7, 'TUNE'], [8, 'OSD'], [9, 'ADJP'], [10, 'ADJV']];
    // The flight-mode boxes of a state, through the generated file (EdgeTX mixer -> ELRS -> INAV ranges)
    const FLIGHT = [MANUAL, ANGLE, NAV_POSHOLD, NAV_RTH, NAV_LAUNCH, NAV_WP];
    const flying = (result, state, mode = 'hybrid') => {
        const sim = simulate(parseModel(result.yaml), state, TEMPLATES.horus);
        return activeModes(result, sim.weights, mode).filter((id) => FLIGHT.includes(id));
    };

    test('a changed cell on a switch the preset uses stays on that switch\'s channel: SE Up NAV LAUNCH -> POSHOLD', () => {
        const plain = gen('horus', 'maidenTuning');
        const result = edited('maidenTuning', { SE: { 0: NAV_POSHOLD } });
        assert.deepEqual(errors(result), []);
        assert.deepEqual(channelsOf(result), MAIDEN_CHANNELS);
        // CH6 MANUAL / ACRO / ANGLE / POSHOLD+ANGLE / RTH+ANGLE: still 5 levels, the same weights and edges
        assert.deepEqual(result.channels[1].levels.map((l) => l.weight), [-100, -44, 0, 44, 100]);
        assert.deepEqual(rangesOf(result, 6), [R(12, 6, 900, 1150), R(1, 6, 1400, 2100), R(11, 6, 1625, 1875), R(10, 6, 1875, 2100)]);
        // every other channel exactly as the preset's
        [7, 8, 9, 10].forEach((ch) => assert.deepEqual(rangesOf(result, ch), rangesOf(plain, ch), `CH${ch}`));
        assert.equal(result.modeRanges.some((r) => r.id === NAV_LAUNCH), false);
        // RTH > MANUAL > POSHOLD > ACRO / ANGLE, in every ELRS mode (oracle by hand, inav navigation.c:6233-6274)
        for (const SA of [0, 1, 2]) for (const SD of [0, 1, 2]) for (const SE of [0, 1, 2]) {
            let want = SA === 1 ? [] : [ANGLE];
            if (SE === 0 || SD === 0) want = [ANGLE, NAV_POSHOLD];      // SD Up POSHOLD of the preset
            if (SA === 2) want = [MANUAL];
            if (SD === 2) want = [ANGLE, NAV_RTH];
            ELRS.forEach((mode) => assert.deepEqual(flying(result, { SA, SD, SE, SC: 1, SG: 1 }, mode), sorted(want), `SA${SA} SD${SD} SE${SE} ${mode}`));
        }
    });

    test('a cell set free shrinks its channel: SE Up free -> CH6 with 5 levels', () => {
        const result = edited('maidenTuning', { SE: { 0: null } });
        assert.deepEqual(errors(result), []);
        assert.deepEqual(channelsOf(result), MAIDEN_CHANNELS);
        // 5 levels: weights -100/-44/0/44/100, edges 900/1150/1400/1625/1875/2100 (level table above)
        assert.deepEqual(result.channels[1].levels.map((l) => [l.weight, l.modes]), [[-100, [MANUAL]], [-44, []], [0, [ANGLE]], [44, [NAV_POSHOLD, ANGLE]], [100, [NAV_RTH, ANGLE]]]);
        assert.deepEqual(rangesOf(result, 6), [R(12, 6, 900, 1150), R(1, 6, 1400, 2100), R(11, 6, 1625, 1875), R(10, 6, 1875, 2100)]);
        // SE Up does nothing any more: SA Mid stays ACRO
        assert.deepEqual(flying(result, { SA: 1, SD: 1, SE: 0, SC: 1, SG: 1 }), []);
        assert.deepEqual(flying(result, { SA: 0, SD: 1, SE: 0, SC: 1, SG: 1 }), [ANGLE]);
    });

    test('a switch the preset does not use gets the next free channel, past the Servo Wizard\'s', () => {
        const result = edited('maidenTuning', { SB: { 0: NAV_WP } });
        assert.deepEqual(errors(result), []);
        assert.deepEqual(channelsOf(result), [...MAIDEN_CHANNELS, [11, 'SWITCH']]);
        assert.equal(result.channels[6].source, 'SB');
        // 3 positions as the mix source itself: Up 900-1250
        assert.deepEqual(rangesOf(result, 11), [R(NAV_WP, 11, 900, 1250)]);
        // a servo on CH8: OSD moves on as before, the new channel after Adj V
        const servo = edited('maidenTuning', { SB: { 0: NAV_WP } }, { reservedChannels: [8] });
        assert.deepEqual(channelsOf(servo), [[5, 'ARM'], [6, 'MODE'], [7, 'TUNE'], [9, 'OSD'], [10, 'ADJP'], [11, 'ADJV'], [12, 'SWITCH']]);
        // WP elsewhere puts CH6 on ANGLE (from ACRO), under MANUAL and RTH
        assert.deepEqual(flying(result, { SA: 1, SB: 0, SD: 1, SE: 1, SC: 1, SG: 1 }), sorted([ANGLE, NAV_WP]));
        assert.deepEqual(flying(result, { SA: 1, SB: 1, SD: 1, SE: 1, SC: 1, SG: 1 }), []);
        assert.deepEqual(flying(result, { SA: 2, SB: 0, SE: 1, SC: 1, SG: 1 }), sorted([MANUAL, NAV_WP]));
        assert.deepEqual(flying(result, { SA: 2, SB: 0, SD: 2, SE: 1, SC: 1, SG: 1 }), sorted([ANGLE, NAV_RTH, NAV_WP]));
    });

    test('the stage\'s proposals on a switch the preset does not use stay out (Horus Flight & Navigation SC)', () => {
        // the mission stage proposes SC Up OSD ALT 1 / Down OSD ALT 2, the preset has its OSD layouts on S1 only
        const result = gen('horus', 'flightNav', { changes: { SC: { 1: BEEPER } } });
        assert.deepEqual(errors(result), []);
        assert.deepEqual(rangesOf(result, 9), [R(BEEPER, 9, 1250, 1750)]);
        assert.deepEqual(result.modeRanges.filter((r) => [BOX.OSD_ALT_1, BOX.OSD_ALT_2].includes(r.id)).map((r) => r.channel), [8, 8]);
    });

    test('too many levels: an error, no file; never something else', () => {
        // SC Mid BEEPER on TUNE: BEEPER and BEEPER + SERVO AUTOTRIM -> 8 levels
        const tune = edited('maidenTuning', { SC: { 1: BEEPER } });
        assert.deepEqual([tune.yaml, codes(errors(tune))], [null, ['TOO_MANY_LEVELS']]);
        // SB Mid BEEPER on FUNC of Flight & Navigation: BEEPER, BEEPER + MULTI FUNCTION -> 8
        const func = edited('flightNav', { SB: { 1: BEEPER } });
        assert.deepEqual([func.yaml, codes(errors(func))], [null, ['TOO_MANY_LEVELS']]);
    });

    test('the mode channel takes a seventh level (25 us, MODE_LEVELS_7), an eighth is too many and only that', () => {
        const { NAV_CRUISE } = BOX;
        // SE Up LAUNCH / Mid POSHOLD / Down WP: MANUAL, ACRO, ANGLE, LAUNCH, RTH, POSHOLD, WP = 7 levels on CH6
        const seven = edited('maidenTuning', { SE: { 1: NAV_POSHOLD, 2: NAV_WP } });
        assert.deepEqual(errors(seven), []);
        assert.deepEqual(result7Weights(seven), [-100, -44, -16, 0, 16, 44, 100]);
        for (const SA of [0, 1, 2]) for (const SD of [0, 2]) for (const SE of [0, 1, 2]) {
            let want = [[ANGLE, NAV_LAUNCH], [ANGLE, NAV_POSHOLD], [ANGLE, NAV_WP]][SE];
            if (SA === 2) want = [MANUAL];
            if (SD === 2) want = [ANGLE, NAV_RTH];
            ELRS.forEach((mode) => assert.deepEqual(flying(seven, { SA, SD, SE, SC: 1, SG: 1 }, mode), sorted(want), `SA${SA} SD${SD} SE${SE} ${mode}`));
        }
        // and CRUISE on SD Up: 8 levels. Only TOO_MANY_LEVELS, not the guards about a channel that was never built
        const eight = edited('maidenTuning', { SE: { 1: NAV_POSHOLD, 2: NAV_WP }, SD: { 0: NAV_CRUISE } });
        assert.deepEqual([eight.yaml, codes(errors(eight))], [null, ['TOO_MANY_LEVELS']]);
    });

    test('a mode that cannot share the mode channel: an error naming the place', () => {
        const result = edited('flightNav', { SE: { 2: BEEPER } });
        assert.equal(result.yaml, null);
        assert.deepEqual(errors(result).map((f) => [f.code, f.reason, f.i18n.key, f.i18n.params]),
            [['PRESET_EDIT', 'MODE_CHANNEL', 'auxiliaryRadioWizardPresetEdit_MODE_CHANNEL', ['SE Down', 'BEEPER', '6']]]);
    });

    test('the guards hold on a changed preset: refused, never corrected', () => {
        // RTH on a new channel: not taken (PRESET_EDIT RTH_CHANNEL, not the guard, so the pilot may
        // continue as Custom model, where RTH may sit on any switch)
        assert.deepEqual(errors(edited('maidenTuning', { SB: { 0: NAV_RTH } })).map((f) => [f.code, f.reason]), [['PRESET_EDIT', 'RTH_CHANNEL']]);
        // MANUAL or LAUNCH on TUNE while the preset has NAV LAUNCH on CH6
        assert.deepEqual(codes(errors(edited('maidenTuning', { SG: { 0: MANUAL } }))), ['LAUNCH_EXCLUSIVE']);
        assert.deepEqual(codes(errors(edited('maidenTuning', { SG: { 0: NAV_LAUNCH } }))), ['LAUNCH_EXCLUSIVE']);
        assert.deepEqual(codes(errors(edited('flightNav', { SG: { 0: NAV_LAUNCH } }))), ['LAUNCH_EXCLUSIVE']);
        [{ SB: { 0: NAV_RTH } }, { SG: { 0: MANUAL } }].forEach((changes) => assert.equal(edited('maidenTuning', changes).yaml, null));
    });

    test('a second RTH position on CH6 is RTH above everything, also MANUAL', () => {
        const result = edited('maidenTuning', { SE: { 0: NAV_RTH } });
        assert.deepEqual(errors(result), []);
        assert.deepEqual(flying(result, { SA: 2, SE: 0, SC: 1, SG: 1 }), sorted([ANGLE, NAV_RTH]));
        assert.deepEqual(flying(result, { SA: 2, SE: 1, SC: 1, SG: 1 }), [MANUAL]);
        assert.equal(result.channels[1].levels.length, 5);   // MANUAL / ACRO / ANGLE / POSHOLD+ANGLE / RTH+ANGLE: the RTH level is shared
    });

    test('MULTI FUNCTION taken off the button: its ARM condition goes; put on a position: it gets one', () => {
        // EdgeTX names the button pressed SH2 and the 2-position SF Down SF2: state SH: 2, SF: 2
        const all = (result, state) => activeModes(result, simulate(parseModel(result.yaml), state, TEMPLATES.horus).weights, 'hybrid');
        const plain = gen('horus', 'flightNav');
        assert.equal(all(plain, { SH: 2, SC: 1 }).includes(MULTI_FUNCTION), false, 'disarmed: no MULTI FUNCTION');
        const beeper = edited('flightNav', { SH: { 1: BEEPER } });
        assert.deepEqual(errors(beeper), []);
        assert.equal(all(beeper, { SH: 2, SC: 1 }).includes(BEEPER), true, 'BEEPER also disarmed');
        assert.equal(all(beeper, { SH: 2, SC: 1 }).includes(MULTI_FUNCTION), false);
        const mf = edited('flightNav', { SB: { 1: MULTI_FUNCTION } });
        assert.deepEqual(errors(mf), []);
        assert.equal(all(mf, { SB: 1, SC: 1 }).includes(MULTI_FUNCTION), false, 'disarmed');
        assert.deepEqual(all(mf, { SB: 1, SF: 2, SC: 1 }).filter((id) => [ARM, MULTI_FUNCTION].includes(id)), [ARM, MULTI_FUNCTION]);
    });

    test('no changes: byte for byte the preset', () => {
        ['maidenTuning', 'flightNav'].forEach((preset) => {
            assert.equal(edited(preset, {}).yaml, gen('horus', preset).yaml);
            // the preset's own value as a change is no change
            assert.equal(edited(preset, { SE: { 0: NAV_LAUNCH } }).yaml, gen('horus', preset).yaml);
        });
    });
});

// --- the preset view shows what the file does ------------------------------------------------------------
// For every radio and preset: the cells of the view (radioWizardKnobs.js presetModel(), presetAvatarView()) against the
// file, run through the independent simulation above over every combination of the switches the view gives a channel,
// armed (the memories set) and disarmed. (1) No phantom: every mode a cell shows comes on in the file in some state with
// the switch in that position. (2) Nothing hidden: every mode the file switches on comes from a position whose cell shows
// it. Left out of (2): ARM (the lock's memory, shown on its switch or button pair; radio-basics / radio-arm-pair), ANGLE
// (the mode channel's ANGLE level under CRUISE / RTH, the fallback lines, by design) and the OSD layouts (on the knob S1).
describe('preset view = preset file, every radio and preset', () => {
    const COMMON_VIEW = { servoChannels: [], conditionChannels: [], linkChannels: 16 };
    const EXEMPT = new Set([BOX.ARM, BOX.ANGLE, ...PRESET_OSD_IDS]);
    for (const tpl of Object.keys(TEMPLATES)) {
        for (const preset of Object.keys(PRESET_STAGE)) {
            test(`${tpl} ${preset}`, () => {
                const template = TEMPLATES[tpl];
                const { view, edgetx } = presetModel({ ...COMMON_VIEW, transmitter: tpl, preset });
                // the file and the FC ranges of the same call
                const result = { modeRanges: edgetx.fcRanges.map((r) => ({ id: r.id, channel: r.auxChannelIndex + 5, range: r.range })) };
                const model = parseModel(edgetx.yaml);
                const element = (sw) => template.inventory.find((e) => e.name === sw);
                // view position -> state of the simulation: a 2-position switch or button is 0 / 2, a 3-position one 0 / 1 / 2
                const stateOf = (sw, pos) => (element(sw).positions.length === 2 ? pos * 2 : pos);
                const shown = {};
                view.rows.forEach((row) => row.cells.forEach((cell) => {
                    const ids = cellModes(decodeCell(cell.value));
                    if (ids.length) shown[`${row.sw}:${stateOf(row.sw, cell.pos)}`] = ids;
                }));
                // a switch without a channel shows nothing
                view.rows.filter((row) => !row.channels.length).forEach((row) => assert.deepEqual(row.cells.map((c) => c.value).filter(Boolean), [], `${row.sw}`));
                const used = view.rows.filter((row) => row.channels.length).map((row) => row.sw);
                const states = used.reduce((list, sw) => list.flatMap((s) => element(sw).positions.map((_, pos) => ({ ...s, [sw]: stateOf(sw, pos) }))), [{}]);
                const seen = new Set();
                // also after every switch was somewhere else while armed (Pocket and Boxer SC Up: POSHOLD instead of LAUNCH)
                const middle = simulate(model, Object.fromEntries(used.map((sw) => [sw, element(sw).positions.length === 2 ? 2 : 1])), template);
                for (const [sticky, from] of [[true, null], [false, null], [true, middle]]) {
                    states.forEach((s) => {
                        const state = { ...s, sticky };
                        const active = activeModes(result, simulate(model, state, template, from).weights, 'hybrid');
                        active.forEach((id) => {
                            used.forEach((sw) => { if ((shown[`${sw}:${state[sw]}`] || []).includes(id)) seen.add(`${sw}:${state[sw]}:${id}`); });
                            if (EXEMPT.has(id)) return;
                            assert.ok(used.some((sw) => (shown[`${sw}:${state[sw]}`] || []).includes(id)), `${JSON.stringify(state)}: mode ${id} shown nowhere`);
                        });
                    });
                }
                Object.entries(shown).forEach(([key, ids]) => ids.filter((id) => id !== BOX.ARM).forEach((id) => {
                    assert.ok(seen.has(`${key}:${id}`), `${key} shows mode ${id}, the file never switches it there`);
                }));
            });
        }
    }

    test('Horus / TX16S MK3 Flight & Navigation show no OSD on SC, the OSD runs on S1', () => {
        ['horus', 'tx16smk3'].forEach((tpl) => {
            const { view } = presetModel({ ...COMMON_VIEW, transmitter: tpl, preset: 'flightNav' });
            const sc = view.rows.find((row) => row.sw === 'SC');
            assert.deepEqual(sc.cells.map((c) => c.value), ['', '', ''], tpl);
            // the stage itself has OSD ALT 1 / 2 there (profiles.js), so the filter is what makes the difference
            assert.deepEqual(cellModes(resolveAssignment(TEMPLATES[tpl], PROFILES[tpl], 'mission').cells.SC[0].value), [BOX.OSD_ALT_1]);
        });
    });
});

// --- modes the FC leaves out -----------------------------------------------------------------------------
// "Permanently enable Launch Mode" and "Continuously trim servos": the FC has no NAV LAUNCH / SERVO AUTOTRIM box. The
// position is free in the file, the ranges, the view and the announcements; every other position keeps its channel
// value, so a radio written before the setting was changed still fits the new ranges and the other way round.
describe('NAV LAUNCH and SERVO AUTOTRIM left out when the FC does not offer them', () => {
    const { NAV_LAUNCH, SERVO_AUTOTRIM, NAV_COURSE_HOLD, ANGLE } = BOX;
    const INPUT = { servoChannels: [], conditionChannels: [], linkChannels: 16, voice: 'en' };
    const ALL = Object.values(BOX);
    const model = (transmitter, preset, missing, more = {}) => presetModel({
        ...INPUT, transmitter, preset, knownIds: ALL.filter((id) => !missing.includes(id)), ...more,
    });
    const errors = (edgetx) => edgetx.findings.filter((f) => f.level === 'error');
    const positionsWith = (view, ids) => view.rows.flatMap((row) => row.cells
        .filter((cell) => cellModes(decodeCell(cell.value)).some((id) => ids.includes(id))).map((cell) => [row.sw, cell.pos]));

    for (const tpl of Object.keys(PRESET_DEFS).filter((id) => TEMPLATES[id])) {
        for (const preset of Object.keys(PRESET_STAGE)) {
            const plain = presetModel({ ...INPUT, transmitter: tpl, preset });

            test(`${tpl} ${preset}: every box offered, or no FC: the preset as it is`, () => {
                for (const knownIds of [null, [], ALL]) {
                    assert.deepEqual(presetModel({ ...INPUT, transmitter: tpl, preset, knownIds }), plain);
                }
            });

            for (const missing of [[NAV_LAUNCH], [SERVO_AUTOTRIM], [NAV_LAUNCH, SERVO_AUTOTRIM]]) {
                test(`${tpl} ${preset}: without ${missing.join(' + ')}`, () => {
                    const template = TEMPLATES[tpl];
                    const { view, edgetx } = model(tpl, preset, missing);
                    assert.deepEqual(errors(edgetx), []);
                    assert.equal(edgetx.ok, true);
                    // the ranges: those of the preset without the left out modes, nothing moved
                    assert.deepEqual(edgetx.fcRanges, plain.edgetx.fcRanges.filter((r) => !missing.includes(r.id)));
                    // the view: the positions are free, all others as before
                    const freed = positionsWith(plain.view, missing);
                    if (missing.includes(NAV_LAUNCH)) assert.ok(freed.length > 0);
                    const values = (v) => Object.fromEntries(v.rows.flatMap((row) => row.cells.map((c) => [`${row.sw}:${c.pos}`, c.value])));
                    const expected = values(plain.view);
                    // a position that carries POSHOLD after the launch keeps it (Pocket and Boxer SC Up)
                    const keeps = freed.filter(([sw, pos]) => expected[`${sw}:${pos}`] === '36+11');
                    freed.forEach(([sw, pos]) => { expected[`${sw}:${pos}`] = ''; });
                    keeps.forEach(([sw, pos]) => { expected[`${sw}:${pos}`] = '11'; });
                    assert.deepEqual(values(view), expected);
                    // the announcements
                    if (missing.includes(NAV_LAUNCH)) assert.ok(plain.edgetx.yaml.includes('lncmod') && !edgetx.yaml.includes('lncmod'));
                    // the file: a freed position does what a position without a mode does, every other what it did
                    const [before, after] = [parseModel(plain.edgetx.yaml), parseModel(edgetx.yaml)];
                    const switches = plain.view.rows.filter((row) => row.channels.length).map((row) => row.sw);
                    const count = (sw) => template.inventory.find((e) => e.name === sw).positions.length;
                    const stateOf = (state) => Object.fromEntries(Object.entries(state).map(([sw, pos]) => [sw, count(sw) === 2 ? pos * 2 : pos]));
                    const free = (sw) => plain.view.rows.find((row) => row.sw === sw).cells.find((c) => c.value === '').pos;
                    const states = switches.reduce((list, sw) => list.flatMap((s) => Array.from({ length: count(sw) }, (_, pos) => ({ ...s, [sw]: pos }))), [{}]);
                    states.forEach((state) => {
                        const same = { ...state };
                        const kept = keeps.some(([sw, pos]) => state[sw] === pos);
                        if (!kept) freed.forEach(([sw, pos]) => { if (state[sw] === pos) same[sw] = free(sw); });
                        for (const sticky of [true, false]) {
                            const want = simulate(before, { ...stateOf(same), sticky }, template).weights;
                            // without NAV LAUNCH Pocket and Boxer SC Up is POSHOLD at once (level 15 %) unless SB is on MANUAL
                            if (kept && state.SB !== 2) want[6] = 15;
                            assert.deepEqual(simulate(after, { ...stateOf(state), sticky }, template).weights, want, JSON.stringify(state));
                        }
                    });
                });
            }
        }
    }

    test('the pilot puts another mode on the free position: the same file as with NAV LAUNCH offered', () => {
        for (const [tpl, sw, pos] of [['horus', 'SE', 0], ['gx12', 'SE', 0], ['pocket', 'SD', 1]]) {
            const changes = { [sw]: { [pos]: NAV_COURSE_HOLD } };
            const without = model(tpl, 'flightNav', [NAV_LAUNCH], { changes });
            assert.deepEqual(errors(without.edgetx), [], tpl);
            assert.deepEqual(without, model(tpl, 'flightNav', [], { changes }), tpl);
        }
    });

    test('a mode the pilot moved is left out as well, also in the Custom model made of the preset', () => {
        const launch = { SE: { 0: null, 2: NAV_LAUNCH } };
        const { view, edgetx } = model('horus', 'flightNav', [NAV_LAUNCH], { changes: launch });
        assert.deepEqual(errors(edgetx), []);
        assert.ok(!edgetx.fcRanges.some((r) => r.id === NAV_LAUNCH));
        assert.deepEqual(view.rows.find((row) => row.sw === 'SE').cells.map((c) => c.value), ['', '', '']);
        assert.equal(presetShownOverrides('horus', 'flightNav', launch, [ANGLE]).SE, undefined);
        assert.deepEqual(presetShownOverrides('horus', 'flightNav', launch).SE, { 2: NAV_LAUNCH });
        // SERVO AUTOTRIM on a switch of its own: the channel stays, so the pilot's knob keeps its own
        const more = { changes: { SG: { 0: SERVO_AUTOTRIM } }, knobs: { S2: { steps: [BOX.BEEPER, null] } } };
        const [own, full] = [[SERVO_AUTOTRIM], []].map((missing) => model('horus', 'flightNav', missing, more).edgetx);
        assert.deepEqual(errors(own), []);
        assert.deepEqual(own.fcRanges, full.fcRanges.filter((r) => r.id !== SERVO_AUTOTRIM));
    });
});

describe('logical switches: EdgeTX holds 64', () => {
    // With the stick commands of the button chain, the largest files.
    // [Tuning, Tuning with voice, Flight & Navigation, the same with voice]
    const COUNT = {
        horus: [45, 57, 34, 45], tx16smk3: [45, 57, 34, 45], gx12: [47, 55, 36, 47], tx15: [45, 53, 34, 45], t15: [45, 53, 34, 45],
        pocket: [51, 59, 32, 40], boxer: [51, 59, 32, 40],
    };
    const count = (yaml) => yaml.split('\r\nlogicalSw:')[1].split(/\r\n(?=\S)/)[0].match(/^ {3}\d+:/gm).length;
    test('every preset on every radio fits', () => {
        for (const [tx, want] of Object.entries(COUNT)) {
            const made = ['maidenTuning', 'flightNav'].flatMap((preset) => [null, 'en'].map((voice) => generatePresetModel({
                template: TEMPLATES[tx], preset, voice, arming: { airplane: true, motorStop: true, autoArm: false },
            })));
            assert.deepEqual(made.map((r) => count(r.yaml)), want, tx);
            assert.ok(made.every((r) => !r.findings.some((f) => f.level === 'error')), tx);
        }
    });
});

// --- NAV POSHOLD in Maiden & Tuning ------------------------------------------------------------------------------------
// By hand: the places per transmitter as [switch, value] (value 0 Up / released, 1 Mid, 2 Down / pressed). Order of the modes
// from inav navigation.c:6233-6274; INAV refuses to arm with POSHOLD on (navigation.c:6397-6400), NAV LAUNCH has to be on
// before arming.
describe('Maiden & Tuning: NAV POSHOLD on every transmitter', () => {
    const { ARM, ANGLE, MANUAL, NAV_RTH, NAV_POSHOLD, NAV_LAUNCH, AUTO_TUNE, AUTO_LEVEL_TRIM, SERVO_AUTOTRIM, MULTI_FUNCTION, NAV_CRUISE, BEEPER } = BOX;
    const HORUS = { arm: ['SF', 2], stab: 'SA', rth: ['SD', 2], poshold: ['SD', 0], launch: ['SE', 0], tune: ['SC', 2], trim: ['SC', 0], servo: ['SG', 0] };
    const POCKET = { arm: ['SA', 2], stab: 'SB', rth: ['SC', 2], poshold: ['SC', 0], launch: ['SC', 0], tune: ['SD', 2] };
    const PLACES = {
        horus: HORUS, tx16smk3: HORUS,
        gx12: { arm: null, stab: 'SB', rth: ['SE', 2], poshold: ['SC', 0], launch: ['SE', 0], tune: ['SC', 2], trim: ['SF', 2] },
        tx15: { arm: ['SB', 2], stab: 'SA', rth: ['SD', 2], poshold: ['SC', 0], launch: ['SD', 0], tune: ['SC', 2], trim: ['SE', 2] },
        t15: { arm: ['SC', 2], stab: 'SA', rth: ['SB', 2], poshold: ['SD', 0], launch: ['SB', 0], tune: ['SD', 2], trim: ['SE', 2] },
        pocket: { ...POCKET, multi: ['SE', 2] }, boxer: { ...POCKET, multi: ['SF', 2] },
    };
    const SPEC = {
        horus: STATES.tx16smk3, tx16smk3: STATES.tx16smk3, gx12: { SA: 2, SB: 3, SC: 3, SD: 2, SE: 3, SF: 3, SG: 2, SH: 2 },
        tx15: { ...STATES.tx15, GR1: 1 }, t15: { ...STATES.t15, GR1: 1 }, pocket: { SA: 2, SB: 3, SC: 3, SD: 2, SE: 2 }, boxer: STATES.boxer,
    };
    // left: the launch position was left since the throttle was up, armed (only asked where one position carries both)
    const expected = (p, s, armed, left) => {
        const on = (place) => Boolean(place) && s[place[0]] === place[1];
        const shared = p.launch.join() === p.poshold.join();
        const launch = on(p.launch) && !(shared && armed && left);
        const poshold = on(p.poshold) && !(shared && !(armed && left));
        const ids = armed ? [ARM] : [];
        if (on(p.rth)) ids.push(NAV_RTH, ANGLE);
        else if (s[p.stab] === 2) ids.push(MANUAL);
        else if (launch) ids.push(NAV_LAUNCH, ANGLE);
        else if (poshold) ids.push(NAV_POSHOLD, ANGLE);
        else if (s[p.stab] === 0) ids.push(ANGLE);
        if (!on(p.poshold)) {
            if (on(p.tune)) ids.push(AUTO_TUNE);
            else if (on(p.trim)) ids.push(AUTO_LEVEL_TRIM);
            if (on(p.servo)) ids.push(SERVO_AUTOTRIM);
        }
        if (on(p.multi) && armed) ids.push(MULTI_FUNCTION);
        return sorted(ids);
    };
    const TUNING_MODES = [AUTO_TUNE, AUTO_LEVEL_TRIM, SERVO_AUTOTRIM];

    for (const [tpl, p] of Object.entries(PLACES)) {
        test(`${tpl}: every switch state, armed and not, with and without throttle since, the launch position left or not, every ELRS mode`, () => {
            const result = gen(tpl, 'maidenTuning', { voice: 'en' });
            const model = parseModel(result.yaml);
            const counts = { [NAV_POSHOLD]: 0, [NAV_LAUNCH]: 0 };
            for (const state of allStates(SPEC[tpl])) {
                for (const sticky of p.arm ? [true] : [true, false]) {
                    const armed = p.arm ? state[p.arm[0]] === p.arm[1] : sticky;
                    for (const [out, flown] of [[false, false], [false, true], [true, false], [true, true]]) {
                        // before this state: disarmed without a tuning mode, then armed at the launch position or somewhere else,
                        // with the throttle down all the time or not
                        const off = Object.fromEntries(Object.keys(state).map((sw) => [sw, [p.arm, p.tune, p.trim, p.servo].some((x) => x && x[0] === sw) ? 1 : state[sw]]));
                        if (p.arm) off[p.arm[0]] = 0;
                        [p.tune, p.trim, p.servo].filter(Boolean).forEach(([sw, pos]) => { if (off[sw] === pos) off[sw] = 0; });
                        const before = { ...off, flown, sticky: true, ...(p.arm ? { [p.arm[0]]: p.arm[1] } : {}), [p.launch[0]]: out ? 1 : p.launch[1] };
                        const ready = simulate(model, { ...off, flown, sticky: false }, TEMPLATES[tpl]);
                        const from = simulate(model, before, TEMPLATES[tpl], ready);
                        assert.ok(activeModes(result, from.weights, 'hybrid').includes(ARM), `${JSON.stringify(before)} arms`);
                        const { weights } = simulate(model, { ...state, sticky, flown }, TEMPLATES[tpl], from);
                        const left = out && flown;
                        const want = expected(p, state, armed, left);
                        ELRS.forEach((mode) => {
                            const ids = activeModes(result, weights, mode);
                            assert.deepEqual(ids, want, `${JSON.stringify(state)} armed ${armed} out ${out} flown ${flown} ${mode}`);
                            if (ids.includes(NAV_POSHOLD)) assert.ok(!ids.some((id) => [...TUNING_MODES, NAV_RTH, MANUAL, NAV_LAUNCH].includes(id)));
                        });
                        [NAV_POSHOLD, NAV_LAUNCH].forEach((id) => { if (want.includes(id)) counts[id]++; });
                    }
                }
            }
            assert.ok(counts[NAV_POSHOLD] > 0 && counts[NAV_LAUNCH] > 0);
        });
    }

    // Pocket / Boxer in time (helpers/basics.mjs: mixer runs of 4 ms, logical switches every 10 ms, 100 ms ticks). CH6 by level:
    // POSHOLD+ANGLE 15 % = 154, LAUNCH+ANGLE 44 % = 451 (x 1024 / 100, rounded).
    const level = (r) => (Math.abs(r.ch[5] - 154) <= 1 ? 'POSHOLD' : Math.abs(r.ch[5] - 451) <= 1 ? 'LAUNCH' : 'other');
    const env = (switches, Thr = -100) => ({ switches: { SA: 'up', SB: 'up', SC: 'mid', SD: 'up', SE: 'up', SF: 'up', ...switches }, Thr });
    const spoken = (list) => list.flatMap((r) => r.sounds).filter((name) => ['ennavpos', 'enlncmod'].includes(name));
    for (const tpl of ['pocket', 'boxer']) {
        test(`${tpl} in time: SC Up is NAV LAUNCH, from the first way out in flight POSHOLD, disarmed NAV LAUNCH again; never the wrong announcement`, () => {
            const sim = runInTime(gen(tpl, 'maidenTuning', { voice: 'en' }).yaml, { period: 4 });
            const during = (e, n) => Array.from({ length: n }, () => sim.step(e));
            const armedNow = (r) => r.ch5 === 1024;
            during(env({}), 200);
            const ground = during(env({ SC: 'up' }), 100);
            assert.deepEqual([level(ground.at(-1)), spoken(ground)], ['LAUNCH', ['enlncmod']]);
            // on the ground, armed, throttle down: LAUNCH however often SC moves, armed at Up or at Mid (a navigation mode would
            // start the motor, inav mixer.c:975-1007)
            const taxi = [...during(env({ SA: 'down', SC: 'up' }), 100), ...during(env({ SA: 'down' }), 100), ...during(env({ SA: 'down', SC: 'up' }), 250),
                ...during(env({ SA: 'down', SC: 'down' }), 100), ...during(env({ SA: 'down', SC: 'up' }), 250)];
            assert.ok(armedNow(taxi.at(-1)) && level(taxi.at(-1)) === 'LAUNCH' && taxi.every((r) => level(r) !== 'POSHOLD'));
            during(env({}), 1500);
            const mid = [...during(env({ SA: 'down' }), 250), ...during(env({ SA: 'down', SC: 'up' }), 250)];
            assert.ok(armedNow(mid.at(-1)) && level(mid.at(-1)) === 'LAUNCH' && mid.every((r) => level(r) !== 'POSHOLD'));
            during(env({ SC: 'up' }), 1500);
            // armed, throttle up, a minute with SC still Up: LAUNCH stays
            const start = [...during(env({ SA: 'down', SC: 'up' }), 100), ...during(env({ SA: 'down', SC: 'up' }, 60), 15000)];
            assert.ok(armedNow(start.at(-1)) && start.every((r) => level(r) === 'LAUNCH'));
            // out for 12 ms, one pass of the logical switches: enough. Back: POSHOLD, not one run with LAUNCH
            assert.equal(level(during(env({ SA: 'down' }, 60), 3).at(-1)), 'other');
            const back = during(env({ SA: 'down', SC: 'up' }, 60), 250);
            assert.deepEqual([level(back.at(-1)), back.some((r) => level(r) === 'LAUNCH'), spoken(back)], ['POSHOLD', false, ['ennavpos']]);
            // throttle down in a glide, 30 s: still POSHOLD, also after a way out
            const glide = [...during(env({ SA: 'down', SC: 'up' }), 7500), ...during(env({ SA: 'down' }), 50), ...during(env({ SA: 'down', SC: 'up' }), 250)];
            assert.deepEqual([level(glide.at(-1)), glide.some((r) => level(r) === 'LAUNCH')], ['POSHOLD', false]);
            // the same by RTH and back, and with AUTO TUNE on: neutral at SC Up (CH7 -100 % = -1024)
            during(env({ SA: 'down', SC: 'down' }, 60), 50);
            const again = during(env({ SA: 'down', SC: 'up', SD: 'down' }, 60), 100);
            assert.deepEqual([level(again.at(-1)), again.at(-1).ch[6], again.some((r) => level(r) === 'LAUNCH')], ['POSHOLD', -1024, false]);
            // disarmed at SC Up: CH5 off at once, POSHOLD at most 20 ms longer (two passes), then LAUNCH, ready for the next start
            const off = during(env({ SC: 'up' }), 250);
            assert.ok(off.every((r) => !armedNow(r)));
            assert.ok(off.filter((r) => level(r) === 'POSHOLD').length * 4 <= 24, `${off.filter((r) => level(r) === 'POSHOLD').length} runs`);
            assert.deepEqual([level(off.at(-1)), spoken(off)], ['LAUNCH', ['enlncmod']]);
            // disarmed nothing of the way out is kept
            during(env({}), 100);
            assert.ok(during(env({ SC: 'up' }), 100).every((r) => level(r) !== 'POSHOLD'));
        });
    }

    test('changes on the Pocket: SC Up CRUISE, free, LAUNCH alone, LAUNCH with CRUISE', () => {
        const at = (changes, state, left) => {
            const result = gen('pocket', 'maidenTuning', { changes });
            assert.deepEqual(result.findings.filter((f) => f.level === 'error'), []);
            const model = parseModel(result.yaml);
            const from = simulate(model, { SA: 2, SB: 1, SC: left ? 1 : 0 }, TEMPLATES.pocket);
            return activeModes(result, simulate(model, { SA: 2, SB: 1, SC: 0, ...state }, TEMPLATES.pocket, from).weights, 'hybrid');
        };
        const cruise = { SC: { 0: NAV_CRUISE } };
        [false, true].forEach((left) => assert.deepEqual(at(cruise, { SD: 2 }, left), sorted([ARM, ANGLE, NAV_CRUISE]), `cruise ${left}`));
        // no navigation mode at SC Up any more: AUTO TUNE is not kept off
        [false, true].forEach((left) => assert.deepEqual(at({ SC: { 0: null } }, { SD: 2 }, left), sorted([ARM, AUTO_TUNE]), `free ${left}`));
        [false, true].forEach((left) => assert.deepEqual(at({ SC: { 0: NAV_LAUNCH } }, { SD: 2 }, left), sorted([ARM, ANGLE, NAV_LAUNCH, AUTO_TUNE]), `launch ${left}`));
        const both = { SC: { 0: [NAV_LAUNCH, NAV_CRUISE] } };
        assert.deepEqual([at(both, {}, false), at(both, {}, true)], [sorted([ARM, ANGLE, NAV_LAUNCH]), sorted([ARM, ANGLE, NAV_CRUISE])]);
        // a mode of the pilot's next to AUTO TUNE stays on at SC Up, with MULTI FUNCTION as well
        assert.deepEqual(at({ SD: { 0: BEEPER } }, { SE: 2 }, true), sorted([ARM, ANGLE, NAV_POSHOLD, BEEPER, MULTI_FUNCTION]));
        // the position keeps its own other mode while the switch of AUTO TUNE is on
        assert.deepEqual(at({ SE: { 0: [BEEPER, NAV_POSHOLD] } }, { SC: 1, SE: 0, SD: 2 }, true), sorted([ARM, ANGLE, NAV_POSHOLD, BEEPER]));
    });

    // Whatever the pilot moves: no tuning mode with a navigation mode, in any switch state; every other mode stays
    const NAV = [NAV_POSHOLD, NAV_CRUISE, BOX.NAV_WP, BOX.NAV_COURSE_HOLD];
    const MOVED = {
        'pocket SC turned round': ['pocket', { SC: { 0: NAV_RTH, 2: [NAV_LAUNCH, NAV_POSHOLD] } }],
        'horus POSHOLD on SB Up instead of SD Up': ['horus', { SD: { 0: null }, SB: { 0: NAV_POSHOLD } }],
        'horus POSHOLD on SE Up as well': ['horus', { SE: { 0: NAV_POSHOLD } }],
        'horus CRUISE on SG Up, on the tuning channel': ['horus', { SG: { 0: NAV_CRUISE } }],
        'horus BEEPER on SG Up, on the tuning channel': ['horus', { SG: { 0: BEEPER } }],
        'horus AUTO TUNE and BEEPER on SB, a channel of its own': ['horus', { SB: { 0: AUTO_TUNE, 2: BEEPER } }],
        'gx12 WP on SC Mid': ['gx12', { SC: { 1: BOX.NAV_WP } }],
        'tx15 POSHOLD on SF': ['tx15', { SF: { 1: NAV_POSHOLD } }],
        'boxer BEEPER beside MULTI FUNCTION, CRUISE on SE': ['boxer', { SD: { 0: BEEPER }, SE: { 1: NAV_CRUISE } }],
    };
    for (const [name, [tpl, changes]] of Object.entries(MOVED)) {
        test(`moved: ${name}`, () => {
            const result = gen(tpl, 'maidenTuning', { changes });
            assert.deepEqual(result.findings.filter((f) => f.level === 'error'), []);
            const model = parseModel(result.yaml);
            const { cells } = resolveAssignment(TEMPLATES[tpl], PROFILES[tpl], 'proving', changes);
            const count = (sw) => TEMPLATES[tpl].inventory.find((e) => e.name === sw).positions.length;
            const used = Object.keys(cells).filter((sw) => count(sw) <= 3 && cells[sw].some((c) => c && cellModes(c.value).length));
            let together = 0;
            for (const at of allStates(Object.fromEntries(used.map((sw) => [sw, count(sw)])))) {
                const wanted = used.flatMap((sw) => { const c = cells[sw][count(sw) === 2 ? at[sw] / 2 : at[sw]]; return c ? cellModes(c.value) : []; });
                const ids = activeModes(result, simulate(model, { ...at, sticky: true }, TEMPLATES[tpl]).weights, 'hybrid');
                const nav = wanted.some((id) => NAV.includes(id));
                const tuning = wanted.filter((id) => TUNING_MODES.includes(id));
                if (nav && tuning.length) together++;
                if (nav) assert.ok(!ids.some((id) => TUNING_MODES.includes(id)), `${JSON.stringify(at)}: ${ids}`);
                else assert.equal(ids.some((id) => TUNING_MODES.includes(id)), tuning.length > 0, `${JSON.stringify(at)}: ${ids}`);
                assert.equal(ids.includes(BEEPER), wanted.includes(BEEPER), `${JSON.stringify(at)}: BEEPER`);
            }
            assert.ok(together > 0);
        });
    }

    test('GX12 Flight & Navigation has a navigation mode on every SC position: AUTO TUNE the pilot puts on SD still comes on, where MISSION CHANGE did', () => {
        const result = gen('gx12', 'flightNav', { changes: { SD: { 1: AUTO_TUNE } } });
        const model = parseModel(result.yaml);
        // CRUISE (SC Up) beats the button on FUNC, as in the preset
        [0, 1, 2].forEach((SC) => [0, 2].forEach((SD) => assert.equal(
            activeModes(result, simulate(model, { SB: 1, SC, SD, SE: 1 }, TEMPLATES.gx12).weights, 'hybrid').includes(AUTO_TUNE), SD === 2 && SC !== 0, `${SC} ${SD}`)));
    });

    test('without the NAV LAUNCH box: Pocket SC Up is POSHOLD at once, LAUNCH with HORIZON keeps HORIZON', () => {
        const knownIds = Object.values(BOX).filter((id) => id !== NAV_LAUNCH);
        const flies = (tpl, changes, state) => {
            const result = gen(tpl, 'maidenTuning', { changes, knownIds });
            assert.deepEqual(result.findings.filter((f) => f.level === 'error'), []);
            return activeModes(result, simulate(parseModel(result.yaml), state, TEMPLATES[tpl]).weights, 'hybrid');
        };
        assert.deepEqual(flies('pocket', {}, { SA: 0, SB: 1, SC: 0, SD: 2 }), sorted([ANGLE, NAV_POSHOLD]));
        assert.deepEqual(flies('pocket', {}, { SA: 2, SB: 1, SC: 0, SD: 2 }), sorted([ARM, ANGLE, NAV_POSHOLD]));
        const horizon = { SE: { 0: [NAV_LAUNCH, BOX.HORIZON] } };
        assert.deepEqual(flies('horus', horizon, { SA: 1, SC: 1, SD: 1, SE: 0, SG: 1 }), [BOX.HORIZON]);
        // below POSHOLD, as HORIZON alone is
        assert.deepEqual(flies('horus', horizon, { SA: 1, SC: 1, SD: 0, SE: 0, SG: 1 }), sorted([ANGLE, NAV_POSHOLD]));
    });

    test('NAV LAUNCH with CRUISE beside ARM on a button pair: disarmed the memory ends in the pass ARM does', () => {
        const sim = runInTime(gen('gx12', 'maidenTuning', { changes: { SE: { 0: [NAV_LAUNCH, NAV_CRUISE] } } }).yaml, { period: 4 });
        const pads = (switches, Thr) => ({ switches: { SA: 'up', SB: 'up', SC: 'mid', SD: 'up', SE: 'up', SF: 'up', SG: 'up', SH: 'up', ...switches }, Thr });
        const run = (switches, Thr, n) => Array.from({ length: n }, () => sim.step(pads(switches, Thr)));
        const PAIR = { SA: 'down', SG: 'down' };
        run({}, -100, 200);
        run(PAIR, -100, 50);
        const launch = run({}, -100, 100).at(-1);
        const ground = [...run({ SE: 'mid' }, -100, 100), ...run({}, -100, 100)].at(-1);
        assert.deepEqual([launch.ch5, ground.ch5, ground.ch[5]], [1024, 1024, launch.ch[5]]);
        run({}, 60, 200);
        run({ SE: 'mid' }, 60, 50);
        const flight = run({}, 60, 100).at(-1);
        assert.notEqual(flight.ch[5], launch.ch[5]);
        const off = run(PAIR, 60, 100);
        const first = off.findIndex((r) => r.ch5 !== 1024);
        assert.ok(first >= 0 && off.slice(first).filter((r) => r.ch[5] === flight.ch[5]).length * 4 <= 24);
    });

    test('changes on the Horus: SD Up free or BEEPER on SG Down without the servo trim', () => {
        const free = gen('horus', 'maidenTuning', { changes: { SD: { 0: null } } });
        assert.deepEqual(activeModes(free, simulate(parseModel(free.yaml), { SA: 1, SC: 2, SD: 0, SE: 1, SG: 1 }, TEMPLATES.horus).weights, 'hybrid'), [AUTO_TUNE]);
        const cruise = gen('horus', 'maidenTuning', { changes: { SD: { 0: NAV_CRUISE } } });
        assert.deepEqual(activeModes(cruise, simulate(parseModel(cruise.yaml), { SA: 1, SC: 2, SD: 0, SE: 1, SG: 0 }, TEMPLATES.horus).weights, 'hybrid'), sorted([ANGLE, NAV_CRUISE]));
    });
});
