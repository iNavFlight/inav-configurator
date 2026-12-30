#!/usr/bin/env node
/**
 * The presets "Maiden & Tuning" and "Flight & Navigation" on the FrSky X20 rows (js/radioSetup/radios.js layoutOf: the
 * layout of the Horus X10): offered, the FC ranges, and the Ethos model (js/radioSetup/ethosModel.js) with several
 * switches on one channel, the OSD knob and the in-flight tuning.
 *
 * Expected values written by hand, never computed with the code under test: the modes of every switch combination in
 * tests/helpers/ethosPresetRules.mjs; the model is run by a small reading of the format below (rates: the first true
 * condition wins; measured in the 26.2.1 simulators).
 *   Weights -100 -44 -15 15 44 100 % = 988 1275 1423 1577 1725 2012 us (1500 + 5.12 us per %).
 *   X20 members: SA 0 .. SH 7, analog S1 4, trims throttle 2 / rudder 0.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
    TEMPLATES, PROFILES, PRESETS, PRESET_DEFS, ETHOS_BOARDS, registerRowTemplates, unregisterRowTemplates, templateWithoutPresets, ethosModel, ethosModelMatches,
    ethosSounds, ethosSweepPlan, ethosCheckRun, ethosRowTargets, resolveAssignment, cellModes,
} from '../js/radioSetup/index.js';
import { presetModel } from '../js/radioWizardKnobs.js';
import { presetShownOverrides } from '../js/radioWizardPreset.js';
import { ethosFormatErrors } from './helpers/ethosModelFormat.mjs';
import { PRESET_RULES, PRESET_SWITCHES, everyCombination } from './helpers/ethosPresetRules.mjs';

before(() => { registerRowTemplates(); });
after(() => { unregisterRowTemplates(); });

const ROWS = { x20: ['X20', 'X20S', 'X20HD', 'X20SHD'], x20r: ['X20R', 'X20RS'], x20pro: ['X20PRO'], x20proaw: ['X20PROAW'] };
const TARGETS = Object.entries(ROWS).flatMap(([row, targets]) => targets.map((target) => [row, target]));
const twoPositions = (row) => (row === 'x20proaw' ? ['SF', 'SG', 'SH'] : ['SF', 'SH']);
const made = (row, preset, more = {}, target = ROWS[row][0]) => {
    const { view, edgetx } = presetModel({ transmitter: row, preset, reservedChannels: [], linkChannels: 12, ...more });
    return { view, edgetx, model: ethosModel({ template: TEMPLATES[row], view, board: target, rcmap: 'AETR', modelName: 'Glider', preset: edgetx.channels, voice: more.voice }) };
};
const codes = (model) => model.findings.map((f) => `${f.level} ${f.code}`);

// The channel outputs in % of a patch: at = switch positions by member, analog by member, vars, pressed trim buttons
function outputs(patch, { positions, analog = {}, vars = [0, 0], pressed = [] }, logic = []) {
    const channels = {};
    const value = (s) => {
        if (typeof s === 'number') return s;
        const v = s.category === 'always_on' ? true
            : s.category === 'special' ? 100
                : s.category === 'switch_position' ? positions[Math.floor(s.member / 3)] === s.member % 3
                    : s.category === 'logic_switch' ? logic[s.member]
                        : s.category === 'analog' ? analog[s.member] || 0
                            : s.category === 'channel' ? channels[s.member + 1] || 0
                                : s.category === 'var' ? vars[s.member]
                                    : s.category === 'trim_position' ? pressed.includes(s.member) : assert.fail(s.category);
        return s.options === 1 ? !v : v;
    };
    const TESTS = {
        gt: ([a, b]) => a > b, lt: ([a, b]) => a < b, range: ([a, lo, hi]) => a >= lo && a <= hi,
        and: (list) => list.every(Boolean), or: (list) => list.some(Boolean),
    };
    // twice: a logic switch that reads a channel sees the channel of this state
    for (let pass = 0; pass < 2; pass++) {
        (patch.logicSwitches || []).forEach((l, i) => { logic[i] = TESTS[l.key](l.values.map(value)) !== l.negative; });
        patch.mixes.forEach((mix) => {
            channels[mix.channels[0].index] = mix.actions.reduce((sum, action) => {
                if (action.key === 'offset') return sum + (value(action.activeCondition) ? action.offsetActive : action.offsetInactive);
                const { rates, defaultValue } = action.weight;
                const rate = rates.find((r) => value(r.condition));
                return (sum * (rate ? rate.value : defaultValue)) / 100;
            }, mix.input ? value(mix.input) : 0);
        });
    }
    return channels;
}

const modesOn = (ranges, channels) => ranges.filter((r) => 1500 + 5.12 * channels[r.channel] >= r.start && 1500 + 5.12 * channels[r.channel] < r.end).map((r) => r.id).sort((a, b) => a - b);

describe('the X20 rows have the presets of the Horus X10', () => {
    test('offered on the four rows, a Custom model keeps its proposal (RTH SB Down); the other Ethos rows without', () => {
        Object.keys(ROWS).forEach((row) => {
            assert.equal(templateWithoutPresets(row), false, row);
            assert.deepEqual(Object.keys(PRESET_DEFS[row]).sort(), PRESETS.slice().sort(), row);
            const { ARM, STAB, RTH } = PROFILES[row].core;
            assert.deepEqual([ARM.sw, ARM.pos, STAB.sw, RTH.sw, RTH.pos], ['SF', 1, 'SA', 'SB', 2], row);
            assert.deepEqual(ethosRowTargets(row).usable, ROWS[row]);
        });
        ['x18', 'xe', 'twxlite', 'x14', 'kavan_v15', 'kavan_v20'].forEach((row) => assert.equal(templateWithoutPresets(row), true, row));
    });

    test('the FC gets the same ranges and tuning channels as with the Horus; no EdgeTX file, no button chain', () => {
        PRESETS.forEach((preset) => {
            const horus = made('horus', preset, {}, 'X20').edgetx;
            Object.keys(ROWS).forEach((row) => {
                const { edgetx, view } = made(row, preset);
                assert.deepEqual([edgetx.fcRanges, edgetx.tuning], [horus.fcRanges, horus.tuning], `${row} ${preset}`);
                assert.deepEqual([edgetx.hasErrors, edgetx.yaml, edgetx.path, edgetx.chain], [false, null, null, null], `${row} ${preset}`);
                assert.ok(view.rows.every((r) => !r.chain), `${row} ${preset}`);
            });
        });
    });
});

describe('the Ethos model of a preset', () => {
    test('every target: every combination of the switches and every step of S1 gives the modes written by hand', () => {
        TARGETS.forEach(([row, target]) => PRESETS.forEach((preset) => {
            const { model, edgetx } = made(row, preset, {}, target);
            assert.equal(model.ok, true, `${target} ${preset}`);
            const { switches } = ETHOS_BOARDS[target].sources;
            everyCombination(PRESET_SWITCHES[preset], twoPositions(row)).forEach((at, i) => {
                const knob = [-80, -40, 0, 40, 80][i % 5];
                const positions = Object.fromEntries(Object.entries(switches).map(([sw, [member]]) => [member, at[sw] || 0]));
                const sent = outputs(model.patch, { positions, analog: { 4: knob } });
                assert.deepEqual(modesOn(edgetx.ranges, sent), PRESET_RULES[preset]({ ...at, knob, chosen: false }), `${target} ${preset} ${JSON.stringify(at)} ${knob}`);
            });
        }));
    });

    test('in-flight tuning: S1 at the top, not in MANUAL; a chosen parameter takes the tuning modes away', () => {
        const { model, edgetx } = made('x20', 'maidenTuning');
        assert.deepEqual(edgetx.tuning, { selectChannel: 9, valueChannel: 10 });
        const at = { SA: 0, SC: 2, SD: 1, SE: 1, SF: 2, SG: 0 };                  // ANGLE, AUTO TUNE, SERVO AUTOTRIM, armed
        const positions = { 0: 0, 1: 0, 2: 2, 3: 1, 4: 1, 5: 2, 6: 0, 7: 0, 8: 0, 9: 0 };
        const send = (more) => outputs(model.patch, { positions, analog: { 4: 80 }, ...more });
        assert.deepEqual([0, 1, 2, 3, 4, 5].map((p) => send({ vars: [p, 0] })[9]), [-100, -44, -15, 15, 44, 100]);
        assert.deepEqual([-100, 0, 100].map((v) => send({ vars: [1, v] })[10]), [-100, 0, 100]);
        assert.deepEqual(modesOn(edgetx.ranges, send({ vars: [0, 0] })), PRESET_RULES.maidenTuning({ ...at, knob: 80, chosen: false }));
        assert.deepEqual(modesOn(edgetx.ranges, send({ vars: [1, 0] })), PRESET_RULES.maidenTuning({ ...at, knob: 80, chosen: true }));
        // the value only while tuning: S1 below the top, MANUAL
        assert.equal(send({ vars: [1, 100], analog: { 4: 40 } })[10], 0);
        assert.equal(send({ vars: [1, 100], positions: { ...positions, 0: 2 } })[10], 0);
        const [parameter, adjust] = model.patch.vars;
        assert.deepEqual([parameter.min, parameter.max, adjust.min, adjust.max], [0, 50, -1000, 1000]);
        // "repurpose trim" (8) of the throttle trim in steps of 1, of the rudder trim in steps of 100
        assert.deepEqual([parameter, adjust].map((v) => v.actions.filter((a) => a.function === 8).map((a) => [a.source, a.step])),
            [[[{ category: 'trim', member: 2 }, 10]], [[{ category: 'trim', member: 0 }, 1000]]]);
        assert.equal(made('x20', 'flightNav').model.patch.vars, undefined);
    });

    test('only keys and values Ethos takes; the notes of an Ethos model with it', () => {
        TARGETS.forEach(([row, target]) => PRESETS.forEach((preset) => {
            const { model } = made(row, preset, {}, target);
            assert.deepEqual(ethosFormatErrors(model.patch), [], `${target} ${preset}`);
            assert.deepEqual(codes(model), ['warn KNOB_ASSUMED', 'info NO_BASICS', 'info NO_BASICS_PRESET', 'warn RF_NOT_SET'], `${target} ${preset}`);
        }));
    });

    test('the pilot\'s changes: a mode moved to a free switch; NAV LAUNCH with another navigation mode on one position is refused', () => {
        const moved = made('x20', 'flightNav', { changes: { SG: { 0: 61 } } });
        assert.equal(moved.model.ok, true);
        assert.deepEqual(moved.model.channels.filter((c) => c.sw === 'SG').map((c) => c.modes), [[[61], [], []]]);
        const both = made('x20', 'maidenTuning', { changes: { SE: { 0: [36, 11] } } });
        assert.deepEqual([both.model.ok, codes(both.model).filter((c) => c.startsWith('error'))], [false, ['error LAUNCH_THEN']]);
    });

    test('ARM on a step of a slider: its arm lock arms, and MULTI FUNCTION follows it', () => {
        const { model, edgetx } = made('x20', 'flightNav', { changes: { SF: { 1: null } }, knobs: { SL1: { steps: [null, null, 0] } } });
        assert.equal(edgetx.hasErrors, false, JSON.stringify(edgetx.findings));
        assert.equal(model.ok, true, JSON.stringify(model.findings));
        assert.equal(model.channels.find((c) => c.channel === 5).kind, 'arm');
        const armed = model.patch.logicSwitches.findIndex((l) => l.name === 'Arm armed');
        const button = model.patch.logicSwitches.find((l) => l.name === 'SH+armed');
        assert.deepEqual(button.values, [{ category: 'switch_position', member: 23 }, { category: 'logic_switch', member: armed }]);
        const plan = ethosSweepPlan(model.channels, ETHOS_BOARDS.X20.sources);
        assert.ok(plan.some((s) => s.expect[5] === 1024 && s.expect[7] !== -1024 && s.switches.some(([m, v]) => m === 7 && v === 100)));
    });
});

describe('the sweep of a preset', () => {
    const plan = (row, preset, target) => {
        const { model, edgetx } = made(row, preset, {}, target);
        return { model, edgetx, steps: ethosSweepPlan(model.channels, ETHOS_BOARDS[target].sources) };
    };
    const answer = (steps, change = () => {}) => {
        const json = JSON.stringify({ name: 'Glider' });
        const run = { target: json, readback: json, running: json, loaded: { status: 0 }, errors: [], outputs: steps.map((s) => Array.from({ length: 12 }, (_, i) => s.expect[i + 1] || 0)) };
        change(run.outputs);
        return run;
    };

    test('every combination of the switches on a channel is set, and expects the modes written by hand', () => {
        TARGETS.forEach(([row, target]) => PRESETS.forEach((preset) => {
            const { steps, edgetx } = plan(row, preset, target);
            const { switches } = ETHOS_BOARDS[target].sources;
            const position = Object.fromEntries(Object.values(switches).map(([member]) => [member, 0]));
            let knob = 0;
            const seen = new Set();
            steps.filter((s) => !s.taps && !s.trims).forEach((s) => {
                s.switches.forEach(([member, value]) => { position[member] = { '-100': 0, 0: 1, 100: 2 }[value]; });
                s.analogs.forEach(([index, value]) => { if (index === 4) knob = value; });
                const at = Object.fromEntries(PRESET_SWITCHES[preset].map((sw) => [sw, position[switches[sw][0]]]));
                seen.add(preset === 'flightNav' ? `${at.SA}${at.SB}${at.SD}${at.SE}` : `${at.SA}${at.SD}${at.SE}`);
                const percent = Object.fromEntries(Object.entries(s.expect).map(([ch, v]) => [ch, v / 10.24]));
                if (s.expect[9] === undefined || s.expect[9] === -1024) assert.deepEqual(modesOn(edgetx.ranges, percent), PRESET_RULES[preset]({ ...at, knob, chosen: false }), `${target} ${preset} ${s.label}`);
            });
            assert.equal(seen.size, preset === 'flightNav' ? 81 : 27, `${target} ${preset}`);
        }));
    });

    test('the tuning: five parameters up, one down, values both ways, nothing in MANUAL, gone after S1 was turned back', () => {
        const { steps } = plan('x20', 'maidenTuning', 'X20');
        const from = steps.findIndex((s) => s.taps);
        const sent = steps.slice(from).map((s) => [s.taps ? 'tap' : s.trims ? 'hold' : 'set', s.expect[9], s.expect[10]]);
        assert.deepEqual(sent, [
            ['tap', -451, 0], ['tap', -154, 0], ['tap', 154, 0], ['tap', 451, 0], ['tap', 1024, 0], ['tap', 1024, 0], ['tap', 451, 0],
            ['hold', 451, -1024], ['hold', 451, 0], ['hold', 451, 1024], ['hold', 451, 0],
            ['set', -1024, 0], ['tap', -1024, 0], ['hold', -1024, 0], ['hold', -1024, 0],      // MANUAL
            ['set', -1024, 0], ['tap', -451, 0], ['set', -1024, 0], ['set', -1024, 0], ['set', -1024, 0],
        ]);
    });

    test('a run as planned passes; a wrong level, ARM without its switch or a mode of another line fails', () => {
        const { steps, model, edgetx } = plan('x20proaw', 'flightNav', 'X20PROAW');
        const judge = (change) => ethosCheckRun({ run: answer(steps, change), steps, channels: model.channels, ranges: edgetx.ranges });
        assert.deepEqual(judge(), { ok: true, problems: [] });
        const noRth = ethosCheckRun({ run: answer(steps), steps, channels: model.channels, ranges: edgetx.ranges.filter((r) => r.id !== 10) });
        assert.deepEqual([...new Set(noRth.problems.map((p) => p.code))], ['RANGES']);
        const at = steps.findIndex((s) => s.expect[6] === 1024);                  // RTH
        assert.deepEqual([...new Set(judge((o) => { o[at][5] = 451; }).problems.map((p) => p.code))], ['VALUE']);
        assert.ok(judge((o) => { o[0][4] = 1024; }).problems.some((p) => p.code === 'ARM'));
    });

    test('after the pilot\'s changes: MANUAL on a channel of its own stops the tuning; no MANUAL, no tuning mode', () => {
        const run = (changes) => {
            const { model } = made('x20', 'maidenTuning', { changes });
            assert.equal(model.ok, true, JSON.stringify(model.findings));
            return { model, steps: ethosSweepPlan(model.channels, ETHOS_BOARDS.X20.sources) };
        };
        const own = run({ SE: { 0: null }, SB: { 0: 12 } });
        const at = own.model.channels.find((c) => c.sw === 'SB').channel;
        assert.ok(own.steps.some((s) => s.taps && s.expect[at] === -1024 && s.expect[9] === -1024), 'tuning tried in MANUAL');
        const tuning = own.model.patch.logicSwitches.find((l) => l.name === 'Tuning');
        assert.equal(tuning.values.filter((v) => v.options === 1).length, 2);
        // without MANUAL: nothing after the last parameter expects it to be gone while the knob stays at the top
        const { steps: none, model } = run({ SA: { 2: null } });
        model.patch.logicSwitches.filter((l) => l.key === 'and').forEach((l) => assert.ok(l.values.length > 1, l.name));    // Ethos drops a single condition
        const from = none.findIndex((s) => s.taps);
        assert.deepEqual(none.slice(from).filter((s) => s.taps).map((s) => s.expect[9]), [-451, -154, 154, 451, 1024, 1024, 451]);
        // MANUAL with all switches up and no tuning mode left: the taps are tried where MANUAL is off
        const up = run({ SA: { 0: 12 }, SD: { 0: null }, SE: { 0: null }, SC: { 0: null, 2: null }, SG: { 0: null } });
        assert.equal(up.steps.find((s) => s.taps).expect[6] !== up.steps[0].expect[6], true);
    });

    test('more than nine lines on a channel: lines of the same level share a rate, else it is refused', () => {
        const { model, edgetx } = made('x20', 'maidenTuning', { changes: { SC: { 2: 54 }, SG: { 1: 37 } } });
        assert.equal(model.ok, true, JSON.stringify(model.findings));
        assert.ok(model.channels.find((c) => c.channel === 7).lines.length > 9);
        model.patch.mixes.forEach((mix) => mix.actions.forEach((a) => assert.ok(!a.weight || a.weight.rates.length <= 9, mix.name)));
        everyCombination(['SA', 'SC', 'SD', 'SE', 'SG'], []).forEach((at) => {
            const sent = outputs(model.patch, { positions: { 0: at.SA, 1: 0, 2: at.SC, 3: at.SD, 4: at.SE, 5: 0, 6: at.SG, 7: 0, 8: 0, 9: 0 } });
            const want = at.SD === 0 ? [] : [...(at.SG === 2 ? [] : [37]), ...(at.SC === 1 ? [] : [54])];
            assert.deepEqual(modesOn(edgetx.ranges.filter((r) => r.channel === 7), sent), want, JSON.stringify(at));
        });
        const long = structuredClone(model.channels);
        const mode = long.find((c) => c.channel === 7);
        mode.lines = Array.from({ length: 12 }, (_, i) => ({ when: mode.lines[0].when, level: i % 2 }));
        assert.equal(ethosModelMatches({ patch: { name: 'X', mixes: [] }, channels: long, sources: ETHOS_BOARDS.X20.sources }), false);
    });

    test('a preset taken over as Custom shows the same modes, though the proposal of the row has RTH elsewhere', () => {
        PRESETS.forEach((preset) => {
            const cells = resolveAssignment(TEMPLATES.x20, PROFILES.x20, 'none', presetShownOverrides('x20', preset)).cells;
            const at = (sw, pos) => cellModes(cells[sw][pos] && cells[sw][pos].value);
            assert.deepEqual([at('SD', 2), at('SD', 0), at('SF', 1), at('SA', 2)], [[10], [11], [0], [12]], preset);
            assert.deepEqual(at('SB', 2), preset === 'flightNav' ? [28] : [], preset);
        });
    });

    test('the main process takes only the model of its channels', () => {
        const { sources } = ETHOS_BOARDS.X20;
        PRESETS.forEach((preset) => {
            const { model } = made('x20', preset);
            const { patch, channels } = structuredClone({ patch: model.patch, channels: model.channels });
            assert.equal(ethosModelMatches({ patch, channels, sources }), true, preset);
            const refused = (what, change) => {
                const copy = structuredClone({ patch, channels });
                change(copy);
                assert.equal(ethosModelMatches({ ...copy, sources }), false, `${preset} ${what}`);
            };
            const mode = (copy) => copy.channels.find((c) => c.channel === 6);
            refused('a rate changed', (c) => { c.patch.mixes[5].actions[0].weight.rates[0].value = 44; });
            refused('ARM on a shared channel', (c) => { mode(c).modes[0] = [0]; });
            refused('a position the switch does not have', (c) => { mode(c).lines[0].when = [['SA', 3]]; });
            refused('a switch the radio does not have', (c) => { mode(c).lines[0].when = [['SX', 0]]; });
            refused('an unknown condition', (c) => { mode(c).lines[0].when = ['@other']; });
            refused('a step of a knob on another channel', (c) => { mode(c).lines[0].when = ['@step1']; });
            refused('modes on a stick', (c) => { c.channels[0].modes = [null]; });
            refused('a step beyond the knob', (c) => { const osd = c.channels.find((o) => o.knob); osd.lines.push({ when: ['@step5'], level: 4 }); });
            refused('a level that does not exist', (c) => { mode(c).lines[0].level = 6; });
            if (preset === 'flightNav') refused('tuning without its channels', (c) => { mode(c).lines[0].when = ['@chosen']; });
            if (preset === 'maidenTuning') refused('a variable changed', (c) => { c.patch.vars[0].max = 60; });
        });
    });

    test('voice output: each switch position plays the file of its mode, once and not at load', () => {
        // Written by hand: [switch, position] -> file (SC and SG on CH7, next to the acro of SA on CH6; SB: CH7 next to its ANGLE on CH6; S1 off says osdoff); the other switches in the middle, SG at the bottom, S1 at the first step
        const SAYS = {
            maidenTuning: { SA0: 'angmod', SA1: 'acrmod', SA2: 'manmod', SD0: 'navpos', SD2: 'navrth', SE0: 'lncmod', SC0: 'altrim', SC1: null, SC2: 'autotn', SG0: 'satrim' },
            flightNav: { SB0: 'navcrs', SB2: 'navwp', SD0: 'navpos', SD2: 'navrth', SE0: 'lncmod' },
        };
        PRESETS.forEach((preset) => {
            const { model } = made('x20', preset, { voice: 'es' });
            assert.deepEqual(ethosFormatErrors(model.patch), [], preset);
            assert.ok(model.patch.functions.every((f) => f.skipOnModelLoad === 1 && f.repeat === 0));
            Object.entries(SAYS[preset]).forEach(([at, say]) => {
                const positions = { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 0, 6: 2, 7: 0, 8: 0, 9: 0, [['SA', 'SB', 'SC', 'SD', 'SE', 'SF', 'SG'].indexOf(at.slice(0, 2))]: Number(at[2]) };
                const logic = [];
                outputs(model.patch, { positions, analog: { 4: -100 } }, logic);
                const plays = model.patch.functions.filter((f) => logic[f.activeCondition.member]).map((f) => f.elements[0].filename);
                const want = [...(/^S[CG]/.test(at) ? ['acrmod'] : at[1] === 'B' ? ['angmod'] : []), ...(say ? [say] : []), 'osdoff'];
                assert.deepEqual(plays.sort(), want.map((name) => `es${name}`).sort(), `${preset} ${at}`);
            });
            const files = ethosSounds(model.patch);
            assert.equal(new Set(files.map((f) => f.file)).size, files.length);
            assert.ok(files.every((f) => f.voice === 'es' && /^es[a-z0-9]{3,6}\.wav$/.test(f.file)));
        });
        // S1 steps, and a mode on every position of a channel: nothing to announce there
        const osd = made('x20', 'maidenTuning', { voice: 'es' }).model.patch;
        [[-100, 'osdoff'], [40, 'osd2'], [80, 'osd3']].forEach(([s1, say]) => {
            const logic = [];
            outputs(osd, { positions: { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 0, 6: 2, 7: 0, 8: 0, 9: 0 }, analog: { 4: s1 } }, logic);
            assert.deepEqual(osd.functions.filter((f) => logic[f.activeCondition.member]).map((f) => f.elements[0].filename), ['esacrmod', `es${say}`]);
        });
        const everywhere = made('x20', 'flightNav', { voice: 'es', changes: { SC: { 0: 28, 1: 28, 2: 28 } } }).model;
        assert.equal(everywhere.ok, true);
        assert.ok(everywhere.patch.logicSwitches.every((l) => !(l.values[1] === -110 && l.values[2] === 110)));
        const silent = made('x20', 'flightNav').model.patch;
        assert.deepEqual([silent.functions, ethosSounds(silent)], [undefined, []]);
    });

    test('voice output: the main process takes only the announcements of the wizard', () => {
        const { model } = made('x20', 'maidenTuning', { voice: 'en' });
        const { sources } = ETHOS_BOARDS.X20;
        const matches = (change) => {
            const copy = structuredClone({ patch: model.patch, channels: model.channels });
            change(copy);
            return ethosModelMatches({ ...copy, sources });
        };
        const mode = (copy) => copy.channels.find((c) => c.channel === 6);
        assert.equal(matches(() => {}), true);
        assert.equal(matches((c) => { c.patch.functions[0].elements[0].filename = '../../x'; }), false);
        assert.equal(matches((c) => { delete c.patch.functions; }), false);
        for (const says of [['../../../x'], 'enangmod', null, mode(model).says.slice(1), mode(model).says.map(() => 'enother'), mode(model).says.map(() => 'enangmod'), mode(model).says.map(() => 'xxangmod')]) {
            // the patch made of the same wrong names: refused for the names, not for the difference
            assert.equal(matches((c) => { mode(c).says = says; c.patch.functions.forEach((f) => { f.elements[0].filename = [says].flat()[0]; }); }), false, JSON.stringify(says));
        }
    });
});
