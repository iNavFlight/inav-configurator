#!/usr/bin/env node
/**
 * Ethos model of the Modes & Radio Wizard (js/radioSetup/ethosModel.js) and the Ethos targets of the rows
 * (js/radioSetup/ethosBoards.js): the model JSON part per target and its format
 * (helpers/ethosModelFormat.mjs); the sweep plan; the judgement of a simulator run; the free model number.
 *
 * Expected values written by hand, never computed with the code under test:
 *   X20 row, default assignment (tests/radio-ethos.test.mjs): ARM SF Down on CH5, ANGLE SA Up / MANUAL SA Down on CH6,
 *   NAV RTH SB Down on CH7. FC ranges: ARM 1500-2100 on CH5, ANGLE 900-1250 and MANUAL 1750-2100 on CH6, NAV RTH
 *   1750-2100 on CH7; box ids ARM 0, ANGLE 1, NAV RTH 10, MANUAL 12.
 *   Target X20S (measured, ethosBoards.js): switch members SA 0, SB 1, SF 5 (SF 2POS, SA SB 3POS); analog members
 *   Rudder 0, Elevator 1, Throttle 2, Aileron 3; setAnalogPosition() indexes member 0 -> 0, 1 -> 2, 2 -> 1, 3 -> 3.
 *   switch_position member = 3 * switch member + position (2-position switch: 0 and 2), so SF 15 / 17, SA 0 / 1 / 2,
 *   SB 3 / 4 / 5. Channel values in output units: 100 % = 1024; switch positions -100 / 0 / +100 %.
 *   Stick order AETR: CH1 Aileron, CH2 Elevator, CH3 Throttle, CH4 Rudder.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
    TEMPLATES, ETHOS_BOARDS, ETHOS_RADIOS, registerRowTemplates, unregisterRowTemplates, ethosModel, ethosSweepPlan, ethosCheckRun,
    nextEthosModelFile, ethosRowTargets, ethosAssetUrl, ethosSimulatorFiles, ethosSwitchPosition, ethosBoard, BOX, ethosModelMatches,
} from '../js/radioSetup/index.js';
import { assignmentModel } from '../js/radioWizardKnobs.js';
import { ethosFormatErrors } from './helpers/ethosModelFormat.mjs';

before(() => { registerRowTemplates(); });
after(() => { unregisterRowTemplates(); });

const viewOf = (knobs = {}, servoChannels = []) => assignmentModel({
    transmitter: 'x20', linkChannels: 12, servoChannels, conditionChannels: [], reservedChannels: [], knobs,
}).view;
const model = (more = {}) => ethosModel({ template: TEMPLATES.x20, view: viewOf(), board: 'X20S', rcmap: 'AETR', modelName: 'Glider', ...more });

const ALWAYS = { category: 'always_on', member: 0 };
const MODES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
const stick = (name, channel, member) => ({
    actions: [{ activeCondition: ALWAYS, key: 'weight', weight: { defaultValue: 100, rates: [] } }],
    activeCondition: ALWAYS, activeFlightModes: MODES, channels: [{ index: channel, invert: false }],
    input: { category: 'analog', member }, key: 'free', name, operation: 0,
});
const sw = (name, channel, positions) => ({
    actions: positions.map(([member, offset]) => ({ activeCondition: { category: 'switch_position', member }, key: 'offset', offsetActive: offset, offsetInactive: 0 })),
    activeCondition: ALWAYS, activeFlightModes: MODES, channels: [{ index: channel, invert: false }], input: null, key: 'free', name, operation: 0,
});

describe('Ethos targets (ethosBoards.js)', () => {
    test('every target belongs to an Ethos row; the asset address is the pinned release of FrSky\'s feedback repository', () => {
        const rows = new Set(ETHOS_RADIOS.map((r) => r.id));
        Object.entries(ETHOS_BOARDS).forEach(([name, b]) => {
            assert.ok(rows.has(b.row), name);
            assert.match(b.zipSha256, /^[0-9a-f]{64}$/, name);
            assert.match(b.glueSha256, /^[0-9a-f]{64}$/, name);
        });
        assert.equal(ethosAssetUrl('X20S'), 'https://github.com/FrSkyRC/ETHOS-Feedback-Community/releases/download/26.2.1/X20S-FCC-WebSimulator.zip');
        assert.deepEqual(ethosSimulatorFiles('X20S'), { folder: 'X20S', glue: 'X20S_FCC.js', wasm: 'X20S_FCC.wasm' });
        assert.equal(ethosAssetUrl('TWXLITEP'), 'https://github.com/FrSkyRC/ETHOS-Feedback-Community/releases/download/26.2.1/TWXLITEP-EU-WebSimulator.zip');
        // no lookup outside the table, no path tricks through the name
        ['x20s', '../X20S', 'X20S/..', 'constructor', '__proto__', ''].forEach((name) => {
            assert.equal(ethosBoard(name), null, name);
            assert.equal(ethosAssetUrl(name), null, name);
        });
    });

    test('targets of the rows, each on its own (a model file is made for one target); the X20 Pro AW is a row of its own', () => {
        assert.deepEqual(ethosRowTargets('x20'), { all: ['X20', 'X20S', 'X20HD', 'X20SHD'], usable: ['X20', 'X20S', 'X20HD', 'X20SHD'], missing: [] });
        assert.deepEqual(ethosRowTargets('xe').usable, ['XE', 'XES', 'XERS', 'XERSHD']);
        assert.deepEqual(ethosRowTargets('x20pro').usable, ['X20PRO']);
        assert.deepEqual(ethosRowTargets('x20proaw').usable, ['X20PROAW']);
        assert.deepEqual(ethosRowTargets('x14').usable, ['X14', 'X14S', 'X14RS', 'T14']);
        assert.deepEqual(ethosRowTargets('kavan_v15').usable, ['V15']);
        assert.deepEqual(ethosRowTargets('horus'), { all: [], usable: [], missing: [] });
        // the source tables carry what the model uses, nothing else
        Object.values(ETHOS_BOARDS).forEach((b) => assert.deepEqual(Object.keys(b.sources).sort(), ['analogIndex', 'analogs', 'keys', 'switches']));
        // XE RS: L1 behind the four external stick inputs
        assert.deepEqual([ETHOS_BOARDS.XE.sources.analogs.L1, ETHOS_BOARDS.XERS.sources.analogs.L1], [10, 14]);
    });

    test('every row agrees with the firmware of each of its targets: switch kinds, knob and slider sources', () => {
        const KIND = { '3pos': '3POS', '2pos': '2POS', momentary: 'TOGGLE' };
        ETHOS_RADIOS.forEach((row) => {
            const template = TEMPLATES[row.id];
            const targets = ethosRowTargets(row.id);
            assert.deepEqual([targets.all.length > 0, targets.missing], [true, []], row.id);
            targets.all.forEach((name) => {
                const { sources } = ETHOS_BOARDS[name];
                template.inventory.filter((e) => KIND[e.type]).forEach((e) => {
                    assert.deepEqual(sources.switches[e.name] && sources.switches[e.name][1], KIND[e.type], `${row.id} ${name} ${e.name}`);
                });
                template.inventory.filter((e) => e.type === 'pot' || e.type === 'slider').forEach((e) => {
                    const [firmware, status] = sources.keys[e.edgetxSource] || [];
                    assert.ok(Object.hasOwn(sources.analogs, firmware) && status !== 'unclear', `${row.id} ${name} ${e.name}`);
                });
            });
        });
    });
});

describe('the model (ethosModel())', () => {
    test('X20S, default assignment: sticks CH1-4 in the stick order, one mix per switch with an offset per position', () => {
        const m = model();
        assert.equal(m.ok, true);
        assert.deepEqual(m.patch, {
            name: 'Glider',
            mixes: [
                stick('Ail', 1, 3), stick('Ele', 2, 1), stick('Thr', 3, 2), stick('Rud', 4, 0),
                sw('SF', 5, [[15, -100], [17, 100]]),
                sw('SA', 6, [[0, -100], [1, 0], [2, 100]]),
                sw('SB', 7, [[3, -100], [4, 0], [5, 100]]),
            ],
        });
        assert.deepEqual(m.findings.map((f) => [f.level, f.code]), [['info', 'NO_BASICS'], ['warn', 'RF_NOT_SET']]);
    });

    test('another stick order moves the sticks, not the switches', () => {
        const m = model({ rcmap: 'TAER' });
        assert.deepEqual(m.patch.mixes.slice(0, 4).map((x) => [x.name, x.channels[0].index, x.input.member]), [['Thr', 1, 2], ['Ail', 2, 3], ['Ele', 3, 1], ['Rud', 4, 0]]);
        assert.deepEqual(m.patch.mixes[4].channels, [{ index: 5, invert: false }]);
    });

    test('the generated part has only keys and values Ethos takes', () => {
        assert.deepEqual(ethosFormatErrors(model().patch), []);
        assert.deepEqual(ethosFormatErrors(model({ view: viewOf({ S1: { channel: 9 } }, [9]) }).patch), []);
    });

    test('the format check finds what does not belong there', () => {
        const good = model().patch;
        const bad = (change) => {
            const copy = structuredClone(good);
            change(copy);
            return ethosFormatErrors(copy);
        };
        assert.notDeepEqual(bad((p) => { p.name = 'A name too long!'; }), []);
        assert.notDeepEqual(bad((p) => { p.mixes[0].extra = 1; }), []);
        assert.notDeepEqual(bad((p) => { delete p.mixes[4].actions[0].offsetInactive; }), []);
        assert.notDeepEqual(bad((p) => { p.mixes[4].actions[0].activeCondition.category = 'bogus'; }), []);
        assert.notDeepEqual(bad((p) => { p.mixes[0].channels[0].index = 0; }), []);
        assert.notDeepEqual(bad((p) => { p.mixes[0].operation = 4; }), []);
        assert.notDeepEqual(bad((p) => { delete p.mixes[0].input; }), []);
        assert.notDeepEqual(bad((p) => { p.mixes[0].actions[0].weight.extra = 1; }), []);
        assert.notDeepEqual(bad((p) => { p.timers = []; }), []);
        assert.notDeepEqual(bad((p) => { p.mixes[0].actions[0].offsetActive = 5; }), []);
    });

    test('a knob: one mix with its analog source; a source only assumed is said', () => {
        const m = model({ view: viewOf({ S1: { channel: 9 } }, [9]) });
        assert.equal(m.ok, true);
        assert.deepEqual(m.patch.mixes[7], stick('S1', 9, 4));
        assert.deepEqual(m.findings.find((f) => f.code === 'KNOB_ASSUMED').i18n, { key: 'auxiliaryRadioWizardEthos_KNOB_ASSUMED', params: ['S1', 'S1'] });
        // the third slider of the X20 is S3 in the firmware (analog member 6), and so named in the row
        const s3 = model({ view: viewOf({ S3: { channel: 10 } }, [10]) });
        assert.deepEqual([s3.ok, s3.patch.mixes[7]], [true, stick('S3', 10, 6)]);
    });

    test('locked: a knob whose source is unclear, knob steps, a target without a table', () => {
        // a knob the target's table does not know (the Twin X Lite has no S1)
        const unclear = model({ view: viewOf({ S1: { channel: 9 } }, [9]), board: 'TWXLITE' });
        assert.deepEqual([unclear.ok, unclear.patch], [false, null]);
        assert.deepEqual(unclear.findings.find((f) => f.code === 'KNOB_SOURCE').level, 'error');
        const steps = model({ view: viewOf({ S2: { steps: [BOX.ANGLE, null] } }) });
        assert.deepEqual([steps.ok, steps.findings[0].code], [false, 'KNOB_STEPS']);
        const none = model({ board: 'X99' });
        assert.deepEqual([none.ok, none.patch, none.channels, none.findings.map((f) => f.code)], [false, null, [], ['NO_TABLE']]);
    });

    test('a long model name is cut to 15 characters and said', () => {
        const m = model({ modelName: 'A very long model name' });
        assert.equal(m.patch.name, 'A very long mod');
        assert.ok(m.findings.some((f) => f.code === 'NAME_ADJUSTED'));
    });

    test('the model of every row and target is one the main process takes as it is (ethosModelMatches())', () => {
        let checked = 0;
        ETHOS_RADIOS.forEach((row) => {
            const view = assignmentModel({ transmitter: row.id, linkChannels: 12, servoChannels: [], conditionChannels: [], reservedChannels: [], knobs: {} }).view;
            ethosRowTargets(row.id).usable.forEach((target) => {
                const m = ethosModel({ template: TEMPLATES[row.id], view, board: target, rcmap: 'TAER', modelName: row.id });
                assert.equal(m.ok, true, `${row.id} ${target}`);
                assert.equal(ethosModelMatches({ patch: m.patch, channels: m.channels, sources: ETHOS_BOARDS[target].sources }), true, `${row.id} ${target}`);
                checked++;
            });
        });
        assert.equal(checked, Object.keys(ETHOS_BOARDS).length);
        const knob = model({ view: viewOf({ S1: { channel: 9 } }, [9]) });
        assert.equal(ethosModelMatches({ patch: knob.patch, channels: knob.channels, sources: ETHOS_BOARDS.X20S.sources }), true);
        // a model of the XE (L1 = analog 10) is not one of the XE RS (L1 = analog 14)
        registerRowTemplates();
        const xeView = assignmentModel({ transmitter: 'xe', linkChannels: 12, servoChannels: [9], conditionChannels: [], reservedChannels: [], knobs: { L1: { channel: 9 } } }).view;
        const xe = ethosModel({ template: TEMPLATES.xe, view: xeView, board: 'XE', rcmap: 'AETR', modelName: 'XE' });
        assert.equal(xe.ok, true);
        assert.equal(ethosModelMatches({ patch: xe.patch, channels: xe.channels, sources: ETHOS_BOARDS.XE.sources }), true);
        assert.equal(ethosModelMatches({ patch: xe.patch, channels: xe.channels, sources: ETHOS_BOARDS.XERS.sources }), false);
    });

    test('switch_position members', () => {
        assert.deepEqual([0, 1, 2].map((p) => ethosSwitchPosition(4, '3POS', p)), [12, 13, 14]);
        assert.deepEqual([0, 1].map((p) => ethosSwitchPosition(5, '2POS', p)), [15, 17]);
        assert.deepEqual([0, 1].map((p) => ethosSwitchPosition(7, 'TOGGLE', p)), [21, 23]);
    });
});

// The run of a correct model of the default assignment, step by step: CH1..CH7
const GOOD = [
    [0, 0, 0, 0, -1024, -1024, -1024],   // start
    [0, 0, 0, 0, 1024, -1024, -1024],    // SF down
    [0, 0, 0, 0, -1024, -1024, -1024],   // SF up
    [0, 0, 0, 0, -1024, 0, -1024],       // SA middle
    [0, 0, 0, 0, -1024, 1024, -1024],    // SA down
    [0, 0, 0, 0, -1024, -1024, -1024],   // SA up
    [0, 0, 0, 0, -1024, -1024, 0],       // SB middle
    [0, 0, 0, 0, -1024, -1024, 1024],    // SB down
    [0, 0, 0, 0, -1024, -1024, -1024],   // SB up
    [1024, 0, 0, 0, -1024, -1024, -1024], [0, 0, 0, 0, -1024, -1024, -1024],   // aileron
    [0, 1024, 0, 0, -1024, -1024, -1024], [0, 0, 0, 0, -1024, -1024, -1024],   // elevator
    [0, 0, 1024, 0, -1024, -1024, -1024], [0, 0, 0, 0, -1024, -1024, -1024],   // throttle
    [0, 0, 0, 1024, -1024, -1024, -1024], [0, 0, 0, 0, -1024, -1024, -1024],   // rudder
];

describe('the sweep and its judgement', () => {
    const m = model();
    const view = viewOf();
    const steps = ethosSweepPlan(m.channels, ETHOS_BOARDS.X20S.sources);
    const json = JSON.stringify({ name: 'Glider', mixes: [] });
    const run = (more = {}) => ({ target: json, readback: json, running: json, loaded: { status: 0 }, outputs: structuredClone(GOOD), errors: [], ...more });
    const judge = (r) => ethosCheckRun({ run: r, steps, channels: m.channels, ranges: view.ranges });
    const codes = (r) => [...new Set(judge(r).problems.map((p) => p.code))].sort();

    test('the plan: all up and centred, every position of every switch on its own, every stick to its end', () => {
        assert.equal(steps.length, 17);
        assert.deepEqual(steps[0].switches, [[5, -100], [0, -100], [1, -100]]);
        assert.deepEqual(steps[0].analogs, [[3, 0], [2, 0], [1, 0], [0, 0]]);
        assert.deepEqual(steps.slice(1, 9).map((s) => s.switches), [[[5, 100]], [[5, -100]], [[0, 0]], [[0, 100]], [[0, -100]], [[1, 0]], [[1, 100]], [[1, -100]]]);
        assert.deepEqual(steps.slice(9).map((s) => s.analogs), [[[3, 100]], [[3, 0]], [[2, 100]], [[2, 0]], [[1, 100]], [[1, 0]], [[0, 100]], [[0, 0]]]);
        steps.forEach((s, i) => assert.deepEqual(s.expect, Object.fromEntries(GOOD[i].map((v, k) => [k + 1, v])), s.label));
    });

    test('a correct run passes', () => {
        assert.deepEqual(judge(run()), { ok: true, problems: [] });
        // within the tolerance of 8 units
        const near = run();
        near.outputs[3][5] = 8;
        assert.equal(judge(near).ok, true);
    });

    test('a deviation in the sweep fails: value, mode ranges, ARM where the switch has none', () => {
        const off = run();
        off.outputs[3][5] = 9;
        assert.deepEqual(codes(off), ['VALUE']);
        const noArm = run();
        noArm.outputs[1][4] = -1024;   // SF down does not arm
        assert.deepEqual(codes(noArm), ['VALUE']);
        const armsUp = run();
        armsUp.outputs[0][4] = 1024;   // SF up arms
        assert.deepEqual(codes(armsUp), ['ARM', 'VALUE']);
        const stray = run();
        stray.outputs[0].push(50);     // CH8 carries something
        assert.deepEqual(codes(stray), ['STRAY']);
    });

    test('the converter, the read-back and the load are checked', () => {
        assert.deepEqual(codes(run({ errors: ['bad mix'] })), ['CONVERT']);
        assert.deepEqual(codes(run({ readback: null })), ['CONVERT']);
        assert.deepEqual(codes(run({ readback: JSON.stringify({ name: 'Other', mixes: [] }) })), ['READBACK', 'RUNNING']);
        assert.deepEqual(codes(run({ running: JSON.stringify({ name: 'Glider', mixes: [{}] }) })), ['RUNNING']);
        assert.deepEqual(codes(run({ loaded: { status: 1 } })), ['LOAD']);
        assert.deepEqual(codes(run({ loaded: null })), ['LOAD']);
        assert.deepEqual(codes(run({ outputs: GOOD.slice(1) })), ['SWEEP_INCOMPLETE']);
        assert.deepEqual(codes(run({ outputs: null })), ['SWEEP_INCOMPLETE']);
        // a step that does not report every channel of the model (CH7 here): never taken as 0
        const short = run();
        short.outputs[0] = short.outputs[0].slice(0, 6);
        assert.deepEqual(codes(short), ['SWEEP_INCOMPLETE']);
        const notList = run();
        notList.outputs[2] = { length: 7 };
        assert.deepEqual(codes(notList), ['SWEEP_INCOMPLETE']);
        const notNumber = run();
        notNumber.outputs[2][6] = null;
        assert.deepEqual(codes(notNumber), ['SWEEP_INCOMPLETE']);
        assert.deepEqual(codes(run({ target: '{' })), ['UNREADABLE']);
        assert.deepEqual(codes(null), ['CONVERT']);
        // key order does not matter
        assert.deepEqual(codes(run({ readback: JSON.stringify({ mixes: [], name: 'Glider' }), running: JSON.stringify({ mixes: [], name: 'Glider' }) })), []);
    });
});

test('free model number: the smallest of model01..model99.bin not taken, any case; none when all are', () => {
    assert.equal(nextEthosModelFile([]), 'model01.bin');
    assert.equal(nextEthosModelFile(['model00.bin']), 'model01.bin');
    assert.equal(nextEthosModelFile(['model00.bin', 'MODEL01.BIN', 'model03.bin']), 'model02.bin');
    assert.equal(nextEthosModelFile(Array.from({ length: 99 }, (_, n) => `model${String(n + 1).padStart(2, '0')}.bin`)), null);
});
