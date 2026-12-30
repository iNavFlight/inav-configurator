#!/usr/bin/env node
/**
 * Unit tests for the EdgeTX model file generator (js/radioSetup/edgetxModel.js).
 * Expected texts and values are written by hand from the EdgeTX v2.12.5 schema
 * (radio/src/storage/yaml/yaml_datastructs_x10.cpp / _gx12.cpp) and the writer layout
 * (yaml_tree_walker.cpp generate()), never produced with the code under test.
 * Channel order (hand-derived from profiles.js + channelMap rule "core first, then used
 * switches in inventory order"):
 *   horus: CH5 SF ARM, CH6 SA STAB, CH7 SD RTH, CH8 SB, CH9 SC, CH10 SE, CH11 SG, CH12 SH
 *   gx12:  CH5 ARM (the lock of the push buttons SA + SG,; SF before), CH6 SB STAB, CH7 SE RTH,
 *          CH8 SC, CH9 SD, CH10 SH, CH11 GR1 (6 front buttons; SD: MISSION CHANGE of stage mission, SG
 *          before)
 *   pocket: CH5 SA ARM, CH6 SB STAB, CH7 SC RTH, CH8 SD, CH9 SE (schema 128x64, no custom switches)
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES, generateEdgetxModel, nextModelPath } from '../js/radioSetup/index.js';
import {
    goldenLogical, goldenLockLines, goldenTimer, goldenFlightModes, goldenWarnings, goldenPairLogical, goldenPairLines, goldenPairTimer, goldenPairFlightModes,
} from './helpers/basics.mjs';

const crlf = (lines) => lines.join('\r\n') + '\r\n';
const mix = (ch, src) => [' -', `   destCh: ${ch}`, `   srcRaw: "${src}"`, '   weight: 100'];
const lim = (ch, name) => [`   ${ch}:`, `      name: "${name}"`];
const cfs = (sw, type, group, start) => [`   ${sw}:`, `      type: ${type}`, `      group: ${group}`, `      start: ${start}`,
    '      onColor:', '         r: 255', '         g: 255', '         b: 255'];
const gen = (tpl, stage, extra = {}) => generateEdgetxModel({ template: TEMPLATES[tpl], stage, ...extra });
const codes = (findings) => findings.map((f) => f.code).sort();

// Basic functions (edgetxBasics.js), written by hand from the lock design in its header, for a model without
// tuning modes, MANUAL on CH6 Down and RTH on CH7 Down (both 1750-2100 us: (1750 - 1500) / 5.12 = 48.8 -> 49 %).
// on: the ARM position; disarm: weight of the switch position the lock sends instead (-100 Up, 0 Mid).
const LOCK = (on) => ['logicalSw:', ...goldenLogical({ on, manual: ['FUNC_VPOS', 'ch(5),49'], rth: ['FUNC_VPOS', 'ch(6),49'] })];
const lockLines = goldenLockLines;
const timer = (name) => goldenTimer(name);
const FLIGHT_MODES = (name) => goldenFlightModes(name);
const warn = goldenWarnings;

// horus, stage mission: SB CRUISE / - / WP, SC OSD 1 / - / OSD 2, SD POSHOLD / - / RTH, SE LAUNCH / - / -: Mid;
// SF ARM Down: Up; SA all three taken, SG no mode in this stage, SH a push button: none
const GOLDEN_HORUS_MISSION = crlf([
    'header:',
    '   name: "INAV"',
    ...timer('Flight'),
    'mixData:',
    ...mix(0, 'Ail'), ...mix(1, 'Ele'), ...mix(2, 'Thr'), ...mix(3, 'Rud'),
    ...mix(4, 'SF'), ...lockLines('SF2', -100), ...mix(5, 'SA'), ...mix(6, 'SD'), ...mix(7, 'SB'),
    ...mix(8, 'SC'), ...mix(9, 'SE'), ...mix(10, 'SG'), ...mix(11, 'SH'),
    'limitData:',
    ...lim(0, 'Ail'), ...lim(1, 'Ele'), ...lim(2, 'Thr'), ...lim(3, 'Rud'),
    ...lim(4, 'ARM'), ...lim(5, 'STAB'), ...lim(6, 'RTH'), ...lim(7, 'SB'),
    ...lim(8, 'SC'), ...lim(9, 'SE'), ...lim(10, 'SG'), ...lim(11, 'SH'),
    ...LOCK('SF2'), ...FLIGHT_MODES('Stabilized'),
    ...warn([['SB', 'mid'], ['SC', 'mid'], ['SD', 'mid'], ['SE', 'mid'], ['SF', 'up']]),
]);

// gx12, stage none: ARM on the push buttons SA + SG, CH5 the arm lock's (MAX -100, MAX REPL +100 on
// "armed" L7), no switch feeds it; SE RTH Down -> Mid; SF free and without a mode: no channel, no warning; SA / SG / SD
// / SH push buttons: no warning; names of 6 / 3 characters
const GOLDEN_GX12_NONE = crlf([
    'header:',
    '   name: "INAV"',
    ...goldenPairTimer('Flt'),
    'mixData:',
    ...mix(0, 'Ail'), ...mix(1, 'Ele'), ...mix(2, 'Thr'), ...mix(3, 'Rud'),
    ...goldenPairLines(), ...mix(5, 'SB'), ...mix(6, 'SE'), ...mix(7, 'SC'),
    ...mix(8, 'SD'), ...mix(9, 'SF'), ...mix(10, 'SH'), ...mix(11, 'GR1'),
    'limitData:',
    ...lim(0, 'Ail'), ...lim(1, 'Ele'), ...lim(2, 'Thr'), ...lim(3, 'Rud'),
    ...lim(4, 'ARM'), ...lim(5, 'STAB'), ...lim(6, 'RTH'), ...lim(7, 'SC'),
    ...lim(8, 'SD'), ...lim(9, 'SF'), ...lim(10, 'SH'), ...lim(11, 'GR1'),
    'logicalSw:', ...goldenPairLogical({ pressed: ['SA2', 'SG2'], manual: ['FUNC_VPOS', 'ch(5),49'], rth: ['FUNC_VPOS', 'ch(6),49'] }),
    ...goldenPairFlightModes('Stab'), ...warn([['SE', 'mid']]),
    // EdgeTX default of a new GX12 model (model_init.cpp:105-131), schema gx12:824-836, 909-910.
    'customSwitches:',
    ...cfs('SW1', '2POS', 1, 'START_ON'), ...cfs('SW2', '2POS', 1, 'START_OFF'),
    ...cfs('SW3', '2POS', 1, 'START_OFF'), ...cfs('SW4', '2POS', 1, 'START_OFF'),
    ...cfs('SW5', '2POS', 1, 'START_OFF'), ...cfs('SW6', '2POS', 1, 'START_OFF'),
    ...cfs('SD', 'GLOBAL', 0, 'START_PREVIOUS'), ...cfs('SA', 'GLOBAL', 0, 'START_PREVIOUS'),
    'cfsGroupOn:',
    '   1:',
    '      v: 1',
]);

// Pocket, schema yaml_datastructs_128x64.cpp: same mix/limit layout as gx12, no customSwitches key
// in struct_ModelData (128x64:809-878) -> the file ends after limitData. Identical for every stage.
// The switch warning depends on the stage: none SA ARM Down -> Up, SC RTH Down -> Mid (Up free too);
// mission adds SD (2 positions, LAUNCH Down) -> Up; SE is a push button.
const GOLDEN_POCKET = (warnings) => crlf([
    'header:',
    '   name: "INAV"',
    ...timer('Flt'),
    'mixData:',
    ...mix(0, 'Ail'), ...mix(1, 'Ele'), ...mix(2, 'Thr'), ...mix(3, 'Rud'),
    ...mix(4, 'SA'), ...lockLines('SA2', -100), ...mix(5, 'SB'), ...mix(6, 'SC'), ...mix(7, 'SD'), ...mix(8, 'SE'),
    'limitData:',
    ...lim(0, 'Ail'), ...lim(1, 'Ele'), ...lim(2, 'Thr'), ...lim(3, 'Rud'),
    ...lim(4, 'ARM'), ...lim(5, 'STAB'), ...lim(6, 'RTH'), ...lim(7, 'SD'), ...lim(8, 'SE'),
    ...LOCK('SA2'), ...FLIGHT_MODES('Stab'), ...warn(warnings),
]);
const POCKET_WARNINGS = { none: [['SA', 'up'], ['SC', 'mid']], mission: [['SA', 'up'], ['SC', 'mid'], ['SD', 'up']] };

// Keys per struct, hand-copied from the schema (x10 / gx12 identical for these structs except
// header bitmap/labels, which exist only on x10). Anything emitted must be in here.
const SCHEMA_KEYS = {
    x10: {
        header: ['name', 'modelId', 'bitmap', 'labels'],                     // x10:462-468
        mixData: ['destCh', 'srcRaw', 'carryTrim', 'mixWarn', 'mltpx', 'delayPrec', 'speedPrec',
            'flightModes', 'weight', 'offset', 'swtch', 'curve', 'delayUp', 'delayDown',
            'speedUp', 'speedDown', 'name'],                                    // x10:490-510
        limitData: ['min', 'max', 'ppmCenter', 'offset', 'symetrical', 'revert', 'curve', 'name'], // x10:511-523
        // EdgeTX v2.12.6, basic functions (edgetxBasics.js)
        timers: ['start', 'swtch', 'value', 'mode', 'countdownBeep', 'minuteBeep', 'persistent', 'countdownStart',
            'showElapsed', 'extraHaptic', 'name'],                             // x10:469-484
        logicalSw: ['func', 'def', 'andsw', 'lsPersist', 'lsState', 'delay', 'duration'], // x10:553-565
        flightModeData: ['trim', 'name', 'swtch', 'fadeIn', 'fadeOut', 'gvars'], // x10:584-594
    },
    gx12: {
        header: ['name', 'modelId'],                                           // gx12:419-423
        mixData: ['destCh', 'srcRaw', 'carryTrim', 'mixWarn', 'mltpx', 'delayPrec', 'speedPrec',
            'flightModes', 'weight', 'offset', 'swtch', 'curve', 'delayUp', 'delayDown',
            'speedUp', 'speedDown', 'name'],                                    // gx12:445-465
        limitData: ['min', 'max', 'ppmCenter', 'offset', 'symetrical', 'revert', 'curve', 'name'], // gx12:466-478
        // EdgeTX v2.12.6, basic functions (edgetxBasics.js)
        timers: ['start', 'swtch', 'value', 'mode', 'countdownBeep', 'minuteBeep', 'persistent', 'countdownStart',
            'showElapsed', 'extraHaptic', 'name'],                             // gx12:424-438
        logicalSw: ['func', 'def', 'andsw', 'lsPersist', 'lsState', 'delay', 'duration'], // gx12:508-520
        flightModeData: ['trim', 'name', 'swtch', 'fadeIn', 'fadeOut', 'gvars'], // gx12:539-548
        customSwitches: ['name', 'type', 'group', 'start', 'state', 'onColorLuaOverride',
            'offColorLuaOverride', 'onColor', 'offColor'],                     // gx12:824-836
        cfsGroupOn: ['v'],                                                     // funcs.cpp:2743-2747
    },
    pocket: {
        header: ['name', 'modelId'],                                           // 128x64:395-399
        mixData: ['destCh', 'srcRaw', 'carryTrim', 'mixWarn', 'mltpx', 'delayPrec', 'speedPrec',
            'flightModes', 'weight', 'offset', 'swtch', 'curve', 'delayUp', 'delayDown',
            'speedUp', 'speedDown', 'name'],                                    // 128x64:421-441
        limitData: ['min', 'max', 'ppmCenter', 'offset', 'symetrical', 'revert', 'curve', 'name'], // 128x64:442-454
        // EdgeTX v2.12.6, basic functions (edgetxBasics.js)
        timers: ['start', 'swtch', 'value', 'mode', 'countdownBeep', 'minuteBeep', 'persistent', 'countdownStart',
            'showElapsed', 'extraHaptic', 'name'],                             // 128x64:400-414
        logicalSw: ['func', 'def', 'andsw', 'lsPersist', 'lsState', 'delay', 'duration'], // 128x64:484-496
        flightModeData: ['trim', 'name', 'swtch', 'fadeIn', 'fadeOut', 'gvars'], // 128x64:515-524
    },
};

// Minimal parser for exactly the subset EdgeTX's writer produces (and this generator emits):
//   "<key>:"            top-level container (col 0)
//   " -"                list element marker (col 1) inside a list container
//   "   <key>: <val>"   attribute of a struct or list element (col 3)
//   "   <n>:"           index key of an index map (col 3)
//   "      <key>: <val>" attribute of an index map entry (col 6)
//   "   <NAME>:"        named index key (customSwitches: switch name) (col 3)
//   "      <key>:"      nested struct inside an index entry (col 6), its attributes at col 9
//   "         <n>:"     index map inside that nested struct (flightModeData trim), its attributes at col 12
// values: "quoted" (no inner quote/backslash), integer or enum word (A-Z, 0-9, _).
// Throws on anything else.
function parseEdgetxYaml(text) {
    assert.ok(text.endsWith('\r\n'), 'ends with CRLF');
    assert.ok(!/\t/.test(text), 'no tabs');
    const lines = text.slice(0, -2).split('\r\n');
    lines.forEach((l, i) => {
        assert.ok(!/[\r\n]/.test(l), `line ${i + 1}: bare CR or LF`);
        assert.ok(!/ $/.test(l), `line ${i + 1}: trailing space`);
    });
    const value = (raw, where) => {
        let m = /^"([^"\\]*)"$/.exec(raw);
        if (m) return m[1];
        m = /^-?\d+$/.exec(raw);
        if (m) return Number(raw);
        if (/^[A-Z][A-Z0-9_]*$/.test(raw) || /^\d[A-Z][A-Z0-9_]*$/.test(raw)) return raw;
        if (['up', 'mid', 'down'].includes(raw)) return raw;           // enum_SwitchWarnPos, yaml_datastructs_funcs.cpp:1542-1548
        throw new Error(`${where}: bad value ${raw}`);
    };
    const root = {};
    let top = null;      // name of the current top-level container
    let item = null;     // current struct/list element/index entry receiving attributes
    let itemIndent = 0;
    let entry = null;    // current index entry (parent of a nested struct)
    let nested = null;   // current nested struct (parent of a nested index map)
    lines.forEach((l, i) => {
        const where = `line ${i + 1} "${l}"`;
        let m;
        if ((m = /^([A-Za-z]+):$/.exec(l))) {
            assert.ok(!(m[1] in root), `${where}: duplicate key`);
            top = m[1];
            root[top] = undefined;
            item = null;
            entry = null;
            nested = null;
        } else if (l === ' -') {
            assert.ok(top !== null, `${where}: list marker outside a container`);
            if (root[top] === undefined) root[top] = [];
            assert.ok(Array.isArray(root[top]), `${where}: list marker in a non-list`);
            item = {};
            itemIndent = 3;
            entry = null;
            nested = null;
            root[top].push(item);
        } else if ((m = /^ {6}([A-Za-z]+):$/.exec(l)) && entry !== null) {
            assert.ok(!(m[1] in entry), `${where}: duplicate nested struct`);
            item = {};
            itemIndent = 9;
            entry[m[1]] = item;
            nested = item;
        } else if ((m = /^ {9}(\d+):$/.exec(l)) && nested !== null && itemIndent >= 9) {
            // index map inside a nested struct (flightModeData trim), its attributes at col 12
            assert.ok(!(m[1] in nested), `${where}: duplicate index`);
            item = {};
            itemIndent = 12;
            nested[m[1]] = item;
        } else if ((m = /^ {3}([A-Za-z0-9]+):$/.exec(l))) {
            assert.ok(top !== null, `${where}: index outside a container`);
            if (root[top] === undefined) root[top] = {};
            assert.ok(!Array.isArray(root[top]), `${where}: index key in a list`);
            assert.ok(!(m[1] in root[top]), `${where}: duplicate index`);
            item = {};
            itemIndent = 6;
            entry = item;
            nested = null;
            root[top][m[1]] = item;
        } else if ((m = /^( +)([A-Za-z]+): (.+)$/.exec(l))) {
            const indent = m[1].length;
            if (indent === 3 && (root[top] === undefined || (item === null))) {
                // plain struct (header)
                if (root[top] === undefined) root[top] = {};
                assert.ok(!Array.isArray(root[top]), `${where}: struct attribute in a list without marker`);
                item = root[top];
                itemIndent = 3;
            }
            if (indent === 6 && itemIndent >= 9) item = entry, itemIndent = 6;
            assert.ok(item !== null && indent === itemIndent, `${where}: wrong indentation (${indent}, expected ${itemIndent})`);
            assert.ok(!(m[2] in item), `${where}: duplicate attribute`);
            item[m[2]] = value(m[3], where);
        } else {
            throw new Error(`${where}: not well formed`);
        }
    });
    Object.keys(root).forEach((k) => assert.ok(root[k] !== undefined, `empty container ${k}`));
    return root;
}

describe('EdgeTX model generator: golden files', () => {
    test('horus / mission (x10 schema)', () => {
        const r = gen('horus', 'mission');
        assert.equal(r.yaml, GOLDEN_HORUS_MISSION);
        assert.equal(r.path, 'MODELS/model1.yml');
        assert.deepEqual(codes(r.findings), ['MODULE_NOT_SET']);
    });

    test('gx12 / none (gx12 schema): GR1 on CH12, custom switches in the EdgeTX default', () => {
        const r = gen('gx12', 'none');
        assert.equal(r.yaml, GOLDEN_GX12_NONE);
        assert.equal(r.path, 'MODELS/model00.yml');
        assert.deepEqual(codes(r.findings), ['MODULE_NOT_SET']);
    });

    test('pocket / none and mission (128x64 schema): five switches on CH5-CH9, slot model00.yml', () => {
        for (const stage of ['none', 'mission']) {
            const r = gen('pocket', stage);
            assert.equal(r.yaml, GOLDEN_POCKET(POCKET_WARNINGS[stage]), stage);
            assert.equal(r.path, 'MODELS/model00.yml');
            assert.deepEqual(codes(r.findings), ['MODULE_NOT_SET']);
        }
    });

    test('x10 and pocket files carry no custom switch block', () => {
        for (const tpl of ['horus', 'pocket']) {
            const text = gen(tpl, 'mission').yaml;
            assert.ok(!/^customSwitches:/m.test(text) && !/^cfsGroupOn:/m.test(text), tpl);
        }
    });

    test('the mixer of the radio file does not depend on the stage', () => {
        // The logical switches (tuning modes of the arm lock), flight modes and switch warning follow
        // the stage's cells; the mix lines and channel names do not, but for the number of the lock's switch (behind
        // the logical switches of the tuning modes).
        const mixer = (text) => text.slice(0, text.indexOf('logicalSw:')).replace(/swtch: "L\d+"/g, 'swtch: "L?"');
        for (const tpl of ['horus', 'gx12', 'pocket']) {
            const ref = mixer(gen(tpl, 'none').yaml);
            for (const stage of ['proving', 'mission']) assert.equal(mixer(gen(tpl, stage).yaml), ref, `${tpl}/${stage}`);
        }
    });

    test('unknown stage is an error finding', () => {
        assert.ok(codes(gen('horus', 'nope').findings).includes('UNKNOWN_STAGE'));
    });
});

describe('EdgeTX model generator: structure', () => {
    for (const [tpl, board] of [['horus', 'x10'], ['gx12', 'gx12'], ['pocket', 'pocket']]) {
        for (const stage of ['none', 'proving', 'mission']) {
            test(`${tpl}/${stage}: well formed, schema keys only, no limits/curves/trims`, () => {
                const doc = parseEdgetxYaml(gen(tpl, stage).yaml);
                const allowed = SCHEMA_KEYS[board];
                const basicsKeys = ['header', 'timers', 'mixData', 'limitData', 'logicalSw', 'flightModeData', 'switchWarning'];
                assert.deepEqual(Object.keys(doc), board === 'gx12' ? [...basicsKeys, 'customSwitches', 'cfsGroupOn'] : basicsKeys);
                Object.values(doc.timers).forEach((t) => Object.keys(t).forEach((k) => assert.ok(allowed.timers.includes(k), `timers.${k}`)));
                Object.values(doc.logicalSw).forEach((t) => Object.keys(t).forEach((k) => assert.ok(allowed.logicalSw.includes(k), `logicalSw.${k}`)));
                Object.values(doc.flightModeData).forEach((t) => Object.keys(t).forEach((k) => assert.ok(allowed.flightModeData.includes(k), `flightModeData.${k}`)));
                Object.values(doc.flightModeData).forEach((t) => Object.values(t.trim || {}).forEach((x) => assert.deepEqual(Object.keys(x), ['mode'])));
                Object.values(doc.switchWarning).forEach((t) => assert.deepEqual(Object.keys(t), ['pos']));
                if (doc.customSwitches) {
                    Object.values(doc.customSwitches).forEach((c) => Object.keys(c).forEach((k) => assert.ok(allowed.customSwitches.includes(k), `customSwitches.${k}`)));
                    Object.values(doc.cfsGroupOn).forEach((g) => Object.keys(g).forEach((k) => assert.ok(allowed.cfsGroupOn.includes(k), `cfsGroupOn.${k}`)));
                }
                Object.keys(doc.header).forEach((k) => assert.ok(allowed.header.includes(k), `header.${k}`));
                doc.mixData.forEach((m) => Object.keys(m).forEach((k) => assert.ok(allowed.mixData.includes(k), `mixData.${k}`)));
                Object.values(doc.limitData).forEach((l) => Object.keys(l).forEach((k) => assert.ok(allowed.limitData.includes(k), `limitData.${k}`)));

                // Only the keys that must differ from the zeroed default.
                // the arm lock lines behind the ARM switch line (CH5) are the only ones with more: the disarm value in the
                // ARM position, the switch while armed. GX12 (ARM on the pair SA + SG): CH5 has no switch line, MAX -100
                // and one lock line MAX REPL +100
                const lock = doc.mixData.filter((m) => m.mltpx === 'REPL');
                assert.deepEqual(lock.map((m) => [m.destCh, m.srcRaw]), { horus: [[4, 'MAX'], [4, 'SF']], pocket: [[4, 'MAX'], [4, 'SA']], gx12: [[4, 'MAX']] }[tpl]);
                lock.forEach((m) => assert.deepEqual(Object.keys(m), ['destCh', 'srcRaw', 'mltpx', 'weight', 'swtch']));
                const base = doc.mixData.filter((m) => m.srcRaw === 'MAX' && !lock.includes(m));
                assert.deepEqual(base, tpl === 'gx12' ? [{ destCh: 4, srcRaw: 'MAX', weight: -100 }] : []);
                const plain = doc.mixData.filter((m) => !lock.includes(m) && !base.includes(m));
                plain.forEach((m) => assert.deepEqual(Object.keys(m), ['destCh', 'srcRaw', 'weight']));
                Object.values(doc.limitData).forEach((l) => assert.deepEqual(Object.keys(l), ['name']));
                const text = gen(tpl, stage).yaml;
                for (const key of ['min', 'max', 'offset', 'ppmCenter', 'symetrical', 'revert', 'curve',
                    'extendedLimits', 'carryTrim', 'expoData', 'curves', 'customFn', 'moduleData']) {
                    assert.ok(!new RegExp(`^ *${key}:`, 'm').test(text), `${key} must not be emitted`);
                }
                assert.equal(text.match(/^ *trim:/gm).length, 1, 'trim only in flight mode 1');

                // CH5+ : switch sources, weight 100, ascending channels, CH1-4 sticks.
                const sticks = plain.slice(0, 4).map((m) => m.srcRaw).sort();
                assert.deepEqual(sticks, ['Ail', 'Ele', 'Rud', 'Thr']);
                plain.forEach((m, i) => {
                    assert.equal(m.weight, 100);
                    if (i > 0) assert.ok(m.destCh > plain[i - 1].destCh, 'sorted by channel');
                    if (m.destCh >= 4) assert.match(m.srcRaw, /^(S[A-H]|GR1)$/);
                });
                // every mix channel is named, no name for an empty channel
                assert.deepEqual(Object.keys(doc.limitData).map(Number), plain.concat(base).map((m) => m.destCh).sort((x, y) => x - y));
            });
        }
    }
});

describe('EdgeTX model generator: rcmap', () => {
    test('TAER moves the sticks, switches stay', () => {
        const doc = parseEdgetxYaml(gen('horus', 'mission', { rcmap: 'TAER' }).yaml);
        assert.deepEqual(doc.mixData.slice(0, 4).map((m) => [m.destCh, m.srcRaw]), [[0, 'Thr'], [1, 'Ail'], [2, 'Ele'], [3, 'Rud']]);
        assert.deepEqual(['0', '1', '2', '3'].map((k) => doc.limitData[k].name), ['Thr', 'Ail', 'Ele', 'Rud']);
        assert.deepEqual(doc.mixData[4], { destCh: 4, srcRaw: 'SF', weight: 100 });
    });

    test('lower case is accepted, invalid maps throw', () => {
        const doc = parseEdgetxYaml(gen('horus', 'none', { rcmap: 'raet' }).yaml);
        assert.deepEqual(doc.mixData.slice(0, 4).map((m) => m.srcRaw), ['Rud', 'Ail', 'Ele', 'Thr']);
        for (const bad of ['AETT', 'AET', 'AETR1', 'XETR', '']) {
            assert.throws(() => gen('horus', 'none', { rcmap: bad }), /permutation of AETR/, bad);
        }
    });
});

describe('EdgeTX model generator: names', () => {
    test('model name is cut to the board limit and cleaned', () => {
        const x10 = gen('horus', 'none', { modelName: 'Mojito "Long" Name XL' });
        // x10 max 15: 'Mojito _Long_ N' (quotes replaced by _)
        assert.match(x10.yaml, /^header:\r\n {3}name: "Mojito _Long_ N"\r\n/);
        assert.ok(codes(x10.findings).includes('NAME_ADJUSTED'));
        const gx = gen('gx12', 'none', { modelName: 'Chupito Wing' });
        assert.match(gx.yaml, /^header:\r\n {3}name: "Chupito Wi"\r\n/);   // gx12 max 10
        const pocket = gen('pocket', 'none', { modelName: 'Chupito Wing' });
        assert.match(pocket.yaml, /^header:\r\n {3}name: "Chupito Wi"\r\n/);   // 128x64 max 10
        assert.ok(codes(pocket.findings).includes('NAME_ADJUSTED'));
        const ok = gen('horus', 'none', { modelName: 'Chupito' });
        assert.ok(!codes(ok.findings).includes('NAME_ADJUSTED'));
    });
});

describe('EdgeTX model path', () => {
    test('x10: smallest free model<N>.yml, case-insensitive, never an existing name', () => {
        assert.equal(nextModelPath('x10', []), 'MODELS/model1.yml');
        assert.equal(nextModelPath('x10', ['model1.yml', 'MODEL2.YML', 'models.yml', 'model4.yml', 'labels.yml']), 'MODELS/model3.yml');
        assert.equal(nextModelPath('x10', ['MODELS/model1.yml']), 'MODELS/model2.yml');
        const existing = [];
        for (let i = 0; i < 25; i++) {
            const p = nextModelPath('x10', existing);
            const file = p.slice('MODELS/'.length);
            assert.ok(!existing.includes(file), `${file} returned twice`);
            assert.notEqual(file.toLowerCase(), 'models.yml');
            assert.match(file, /^model\d+\.yml$/);
            existing.push(file);
        }
    });

    test('gx12: first free slot model00..model59, error when full', () => {
        assert.equal(nextModelPath('gx12', ['model00.yml', 'model01.yml', 'model03.yml']), 'MODELS/model02.yml');
        const all = Array.from({ length: 60 }, (_, i) => `model${String(i).padStart(2, '0')}.yml`);
        assert.equal(nextModelPath('gx12', all.slice(0, 59)), 'MODELS/model59.yml');
        assert.throws(() => nextModelPath('gx12', all), /All 60 model slots/);
        assert.throws(() => nextModelPath('gx12', all.map((f) => f.toUpperCase())), /All 60 model slots/);
        const r = gen('gx12', 'none', { existingFiles: all });
        assert.equal(r.path, null);
        assert.ok(codes(r.findings).includes('NO_FREE_SLOT'));
    });

    test('pocket: slots model00..model59 like the GX12, error when full', () => {
        assert.equal(nextModelPath('pocket', []), 'MODELS/model00.yml');
        assert.equal(nextModelPath('pocket', ['MODEL00.YML', 'model01.yml']), 'MODELS/model02.yml');
        const all = Array.from({ length: 60 }, (_, i) => `model${String(i).padStart(2, '0')}.yml`);
        assert.equal(nextModelPath('pocket', all.slice(1)), 'MODELS/model00.yml');
        assert.throws(() => nextModelPath('pocket', all), /All 60 model slots of pocket/);
        const r = gen('pocket', 'none', { existingFiles: all });
        assert.equal(r.path, null);
        assert.ok(codes(r.findings).includes('NO_FREE_SLOT'));
    });

    test('generator passes existing files through; unknown board throws', () => {
        assert.equal(gen('horus', 'none', { existingFiles: ['model1.yml'] }).path, 'MODELS/model2.yml');
        assert.throws(() => nextModelPath('t16', []), /Unknown EdgeTX board/);
    });
});
