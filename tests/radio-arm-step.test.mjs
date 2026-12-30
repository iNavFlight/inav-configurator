/**
 * ARM on an element with steps: one step of a knob or slider, one position of a 6-position switch. The FC's ranges, the
 * EdgeTX model (run by the replica of its logical switches in helpers/basics.mjs, evaluated by radioWizardLoad.js) and
 * the Ethos model arm in exactly that step; the arm lock; one place for ARM; saved and loaded; the notice.
 * Expected by hand: 100 % = 1024; ARM channel 988 or 2012 us, FrSky the same, ExpressLRS CH5 one bit 1000 / 2000 us.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    BOX, TEMPLATES, PROFILES, PRESETS, knobArms, armPlace, resolveAssignment, armKnobs, normalizeKnobs, registerRowTemplates,
} from '../js/radioSetup/index.js';
import { ELRS_MODES, edgetxToCrsf, elrsReceivedCrsf, crsfToInavMicros } from '../js/radioSetup/elrs.js';
import { armStep } from '../js/radioSetup/edgetxModel.js';
import { ethosModel, ethosModelMatches, ethosParts, ethosSweepPlan } from '../js/radioSetup/ethosModel.js';
import { ethosBoard } from '../js/radioSetup/ethosBoards.js';
import { frskyReceivedMicros, LINK_IDS } from '../js/radioWizardLink.js';
import { assignmentModel, presetModel, setKnobStep } from '../js/radioWizardKnobs.js';
import { normalizeWizardSetup } from '../js/radioWizardPanel.js';
import { armOnSlowElement, armNoticeDue, applyControl, openControl, presetEditVerdict, presetToCustom } from '../js/radioWizardEdit.js';
import { withPresetChanges } from '../js/radioWizardCustom.js';
import { modelFileData, serializeModelFile, parseModelFile, resolveModelFile, applyModelFile } from '../js/radioWizardFile.js';
import { loadRadioModel } from '../js/radioWizardLoad.js';
import { buildAvatarModel, avatarLiveState } from '../js/radioAvatar.js';
import { simulate } from './helpers/basics.mjs';
import { ethosFormatErrors } from './helpers/ethosModelFormat.mjs';
import { tabSource as source, evaluate } from './helpers/tabSource.mjs';

registerRowTemplates();
const { ARM, BEEPER, OSD_ALT_1, NAV_RTH } = BOX;
const COMMON = { servoChannels: [], conditionChannels: [], rcMap: [0, 1, 3, 2], linkChannels: 12 };
const errors = (findings) => findings.filter((f) => f.level === 'error').map((f) => f.code);

// The proposal's ARM cells set free
function free(tx) {
    const { cells } = resolveAssignment(TEMPLATES[tx], PROFILES[tx], 'none');
    const place = armPlace(TEMPLATES[tx], cells);
    return Object.fromEntries((place.pair || [place.sw]).map((sw) => [sw, { [cells[sw].length - 1]: null }]));
}
const armAt = (count, pos, other = null) => ({ steps: Array.from({ length: count }, (_, i) => (i === pos ? ARM : other)) });
const custom = (tx, { knobs = {}, cells = {}, ...more }) => assignmentModel({ ...COMMON, transmitter: tx, overrides: { ...free(tx), ...cells }, knobs, ...more });

// us at the FC of an EdgeTX output on a channel, on every link of the wizard
const links = (output, channel) => ELRS_MODES.map((mode) => crsfToInavMicros(elrsReceivedCrsf(edgetxToCrsf(output), channel, mode))).concat(frskyReceivedMicros(output));
const armedOn = (ranges, ch, out) => links(out[ch - 1], ch).map((us) => ranges.some((r) => r.id === ARM && r.channel === ch && us >= r.start && us < r.end));

// Stands in every place (envs), throttle down, no tuning mode on (SC Up and Down in Maiden & Tuning, SG Up of the Horus), 1 s outside the step before each; the places that arm, per link
function armedPlaces({ view, edgetx }, envs, pos) {
    assert.equal(edgetx.ok, true, JSON.stringify(errors(edgetx.findings.concat(view.findings))));
    const ranges = view.ranges.filter((r) => r.id === ARM);
    assert.equal(ranges.length, 1);
    const outside = envs[pos === 0 ? envs.length - 1 : 0];
    return envs.map((env) => {
        const sim = simulate(edgetx.yaml);
        const rest = { Thr: -100, switches: { SC: 'mid', SG: 'mid' } };
        sim.hold({ ...rest, ...outside }, 100);
        const on = armedOn(ranges, ranges[0].channel, sim.hold({ ...rest, ...env }, 100).out);
        assert.ok(on.every((v) => v === on[0]), 'the links agree');
        return on[0];
    });
}
const knobEnvs = (src, count) => Array.from({ length: count }, (_, i) => ({ knobs: { [src]: -100 + (200 * (i + 0.5)) / count } }));
const only = (count, pos) => Array.from({ length: count }, (_, i) => i === pos);
// (the 6POS of the X10 as calibrated: six positions, mid = 5 + border bytes)
const radioYml = (tx, board) => `board: ${board}\npotsConfig:\n   P2:\n      type: multipos_switch\ncalib:\n   P2:\n      mid: 773\n      spanNeg: 5388\n      spanPos: 9758\nswitchConfig: \n` + TEMPLATES[tx].inventory
    .map((e) => [e, { '2pos': '2POS', '3pos': '3POS', momentary: 'TOGGLE' }[e.type]]).filter(([, type]) => type)
    .map(([e, type]) => `   ${e.name}:\n      type: ${type}\n`).join('');
const load = (tx, board, { view, edgetx }, linkChannels) => loadRadioModel({
    modelText: edgetx.yaml, radioText: radioYml(tx, board), linkChannels, servoChannels: [], presets: [],
    fc: { ranges: view.fcRanges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] },
});

describe('armed in exactly the ARM step, on every link', () => {
    test('every step of a knob and a slider, alone and with modes on the other steps', () => {
        for (const [tx, sw, src] of [['horus', 'S1', 'P1'], ['horus', 'LS', 'SL1'], ['pocket', 'S1', 'P1']]) {
            for (const count of [2, 3, 4, 5, 6]) for (let pos = 0; pos < count; pos++) for (const other of [null, BEEPER]) {
                const model = custom(tx, { knobs: { [sw]: armAt(count, pos, other) } });
                const at = `${tx} ${sw} ${count}/${pos} ${other}`;
                assert.deepEqual(armedPlaces(model, knobEnvs(src, count), pos), only(count, pos), at);
                const arm = model.view.ranges.find((r) => r.id === ARM);
                assert.deepEqual([arm.channel, arm.start, arm.end], [5, 1500, 2100], at);
                // the other modes on the knob's own channel, never on CH5
                const own = model.view.ranges.filter((r) => r.id === BEEPER);
                assert.equal(own.length > 0 && own.every((r) => r.channel > 7), other !== null, at);
            }
        }
    });
    test('every position of the 6POS and of the GX12\'s buttons', () => {
        for (let pos = 0; pos < 6; pos++) {
            const six = custom('horus', { cells: { '6POS': { [pos]: ARM } } });
            assert.deepEqual(armedPlaces(six, [-100, -60, -20, 20, 60, 100].map((v) => ({ knobs: { P2: v } })), pos), only(6, pos), `6POS ${pos}`);
            const buttons = custom('gx12', { cells: { GR1: { [pos]: ARM } } });
            assert.deepEqual(armedPlaces(buttons, [1, 2, 3, 4, 5, 6].map((group) => ({ group })), pos), only(6, pos), `GR1 ${pos}`);
        }
    });
    test('read back from the model file by the evaluator, on each link setting: the same assignment', () => {
        for (const link of LINK_IDS) for (const other of [null, OSD_ALT_1]) for (const pos of [0, 1, 2]) {
            const knob = load('horus', 'x10', custom('horus', { knobs: { S1: armAt(3, pos, other) }, linkChannels: link }), link);
            assert.deepEqual([knob.state, knob.skipped, knob.knobs, knob.overrides], ['done', [], { S1: armAt(3, pos, other) }, free('horus')], `${link} S1 ${pos}`);
            const cells = { '6POS': { ...(other === null ? {} : { 5: other }), [pos]: ARM } };
            const six = load('horus', 'x10', custom('horus', { cells, linkChannels: link }), link);
            assert.deepEqual([six.state, six.skipped, six.overrides], ['done', [], { ...free('horus'), ...cells }], `${link} 6POS ${pos}`);
        }
    });
    test('a lock that is not the wizard\'s own does not count as the step: ARM is not taken over', () => {
        // S1 -33..33 %, arming inside -28..28 %; at once only while flying (L12), not within the whole window (L13)
        const model = custom('horus', { knobs: { S1: armAt(3, 1) } });
        const taken = (yaml) => load('horus', 'x10', { ...model, edgetx: { yaml } }, 12).knobs;
        const { yaml } = model.edgetx;
        assert.deepEqual(taken(yaml), { S1: armAt(3, 1) });
        // the memories by their numbers: L6 away, L9 throttle up, L10 airborne, L11 landed, L12 flying, L14 stands, L18 armed, L19 fell
        const changed = (number, from, to) => {
            const start = yaml.indexOf(`   ${number - 1}:`, yaml.indexOf('logicalSw:'));
            const at = yaml.indexOf(from, start);
            assert.ok(at > start && at < yaml.indexOf(`   ${number}:`, start), `L${number} ${from}`);
            return yaml.slice(0, at) + to + yaml.slice(at + from.length);
        };
        for (const [number, from, to] of [
            [6, 'delay: 2', 'delay: 0'], [14, 'delay: 5', 'delay: 0'], [14, 'delay: 5', 'delay: 4'],
            [9, 'Thr,-80', 'P3,-80'], [9, 'Thr,-80', 'Thr,-99'],
            [10, 'L18,L9', 'L9,L9'], [10, 'L18,L9', 'L18,L18'], [10, 'L18,L9', 'L8,L9'], [10, 'L18,L9', 'L18,L1'],
            [11, '!L18,!L18', '!L18,L18'], [11, '!L18,!L18', '!L9,!L18'], [11, 'delay: 1', 'delay: 20'],
            [12, 'L10,L11', 'L9,L11'], [12, 'L10,L11', 'L10,L10'], [15, 'L5,L12', 'L5,L8'], [13, 'L8,L19', 'L8,L3'],
            [19, 'L12,!L18', 'L12,L12'], [19, 'L12,!L18', '!L18,!L18'], [19, 'L12,!L18', 'L9,!L18'],
            [19, 'duration: 50', 'duration: 0'], [19, 'duration: 50', 'duration: 200'],
        ]) assert.deepEqual(taken(changed(number, from, to)), {}, `L${number} ${from} -> ${to}`);
        for (const [from, to] of [['"P1,28"', '"P1,40"'], ['"P1,-28"', '"P1,-40"'], ['"P1,28"', '"P3,28"'], ['"Thr,-98"', '"P3,-98"'], ['"L5,L12"', '"L5,L13"']]) {
            assert.equal(yaml.split(from).length, 2, from);
            assert.deepEqual(taken(yaml.replace(from, to)), {}, `${from} ${to}`);
        }
    });
    test('the borders of the step in the model: hand values', () => {
        // 5 steps of the travel -100..+100: borders -60 -20 20 60; the 6POS sends 100 % x (-1, -0.6, -0.2, 0.2, 0.6, 1), half way between
        const place = (pos) => ({ stepped: true, sw: 'S1', pos, source: 'P1', thresholds: [-60, -20, 20, 60] });
        assert.deepEqual([0, 2, 4].map((pos) => armStep(TEMPLATES.horus, place(pos))), [{ source: 'P1', lo: null, hi: -60 }, { source: 'P1', lo: -20, hi: 20 }, { source: 'P1', lo: 60, hi: null }]);
        assert.deepEqual([0, 3, 5].map((pos) => armStep(TEMPLATES.horus, { stepped: true, sw: '6POS', pos })), [{ source: 'P2', lo: null, hi: -80 }, { source: 'P2', lo: 0, hi: 40 }, { source: 'P2', lo: 80, hi: null }]);
        assert.deepEqual(armStep(TEMPLATES.gx12, { stepped: true, sw: 'GR1', pos: 3 }), { on: 'SW42' });
    });
});

describe('the arm lock with ARM on step 2 of 3 of S1 (-33..+33 %)', () => {
    const { edgetx } = custom('horus', { knobs: { S1: armAt(3, 1) } });
    const at = (p, Thr = -100) => ({ Thr, knobs: { P1: p } });
    const start = () => simulate(edgetx.yaml);
    const on = (r) => r.ch5 === 1024;

    test('powered on in the step: never armed, whatever the throttle does; armed only after leaving it', () => {
        const sim = start();
        for (const thr of [-100, 100, -100, -100]) assert.equal(on(sim.hold(at(0, thr), 200)), false);
        sim.hold(at(-100), 50);
        assert.equal(on(sim.hold(at(0), 100)), true);
    });
    test('powered on in the step with a moment of wrong knob values first: not armed', () => {
        for (let passes = 1; passes <= 10; passes++) {
            const sim = start();
            sim.hold(at(100), passes);
            assert.equal(on(sim.hold(at(0), 300)), false, String(passes));
        }
    });
    test('disarmed in flight and left for more than 5 s: no arming with the throttle up, whenever in the tick the step was left', () => {
        for (let phase = 0; phase < 10; phase++) for (const back of [1, 3, 9, 10, 11]) {
            const sim = start();
            sim.hold(at(-100), 50);
            sim.hold(at(0), 100);
            assert.equal(on(sim.hold(at(0, 20), 100 + phase)), true);
            // out, back for a moment inside the window, out again
            sim.hold(at(60, 20), 7);
            sim.hold(at(0, 20), back);
            sim.hold(at(60, 20), 600);
            assert.equal(on(sim.hold(at(0, 20), 200)), false, `${phase} ${back}`);
        }
    });
    test('throttle up for a moment only before the step is left: the 5 s end as well', () => {
        for (let passes = 1; passes <= 25; passes++) {
            const sim = start();
            sim.hold(at(-100), 50);
            sim.hold(at(0), 100);
            sim.hold(at(0, 20), passes);
            sim.hold(at(60, 20), 620);
            assert.equal(on(sim.hold(at(0, 20), 200)), false, String(passes));
        }
    });
    test('throttle up: no arming, neither when it comes down inside the step', () => {
        const sim = start();
        sim.hold(at(-100), 50);
        sim.hold(at(-100, 0), 50);
        assert.equal(on(sim.hold(at(0, 0), 200)), false);
        assert.equal(on(sim.hold(at(0, -100), 200)), false);
    });
    test('throttle up within the half second in the step: no arming', () => {
        const sim = start();
        sim.hold(at(-100), 50);
        sim.hold(at(0), 30);
        assert.equal(on(sim.hold(at(0, 0), 200)), false);
        assert.equal(on(sim.hold(at(0), 200)), false);
    });
    test('leaving the step disarms in the same 10 ms pass, to both sides, with the throttle up', () => {
        for (const p of [-34, 34, -100, 100]) {
            const sim = start();
            sim.hold(at(-100), 50);
            assert.equal(on(sim.hold(at(0), 100)), true);
            assert.equal(on(sim.hold(at(0, 100), 100)), true);
            assert.equal(on(sim.step(at(p, 100))), false, String(p));
        }
    });
    test('turned through the step in up to 0.4 s: not armed in any pass', () => {
        for (const passes of [1, 5, 9, 10, 11, 25, 40]) for (let phase = 0; phase < 10; phase++) {
            const sim = start();
            sim.hold(at(-100), 50 + phase);
            for (let i = 0; i < passes; i++) assert.equal(on(sim.step(at(-33 + (66 * (i + 0.5)) / passes))), false, `${passes} ${phase}`);
            for (let i = 0; i < 200; i++) assert.equal(on(sim.step(at(100))), false);
        }
    });
    test('noise at a border: does not arm coming from outside, disarms once when armed and stays so on the ground', () => {
        const noisy = (sim, passes) => Array.from({ length: passes }, (_, i) => on(sim.step(at(i % 3 ? 34.5 : 32))));
        const sim = start();
        sim.hold(at(100), 50);
        assert.ok(noisy(sim, 300).every((v) => !v));
        // armed in the middle, noise right at the border: on until the first pass outside, never again
        const armed = start();
        armed.hold(at(100), 50);
        assert.equal(on(armed.hold(at(0), 100)), true);
        const seen = noisy(armed, 300);
        assert.deepEqual([seen[0], seen.slice(1).some(Boolean)], [true, false]);
        // noise that stays inside the step disarms nothing
        const inside = start();
        inside.hold(at(100), 50);
        inside.hold(at(0), 100);
        assert.ok(Array.from({ length: 300 }, (_, i) => on(inside.step(at(i % 2 ? 29 : 33)))).every(Boolean));
    });
    test('a slip out of the step in flight, any length, any tick phase: armed again, the timer runs on, and so after the next slip', () => {
        for (const slip of [1, 5, 9, 10, 11, 14, 17, 20, 23, 26, 29, 32, 50, 200]) for (let phase = 0; phase < 10; phase++) {
            const sim = start();
            sim.hold(at(-100), 50);
            sim.hold(at(0), 100);
            sim.hold(at(0, 20), 300 + phase);
            const text = `${slip} ${phase}`;
            sim.hold(at(60, 20), slip);
            const back = sim.hold(at(0, 20), 100);
            assert.equal(on(back), true, text);
            // 7 s more in flight: the timer counted them all but one, and the window of the first slip is over
            const later = sim.hold(at(0, 20), 700);
            assert.ok(later.timer - back.timer >= 6, `${text} timer`);
            sim.hold(at(60, 20), slip);
            assert.equal(on(sim.hold(at(0, 20), 100)), true, `${text} second`);
        }
    });
    test('the window counts from the first slip: a second one within it has what is left of the 5 s', () => {
        const slips = (outside) => {
            const sim = start();
            sim.hold(at(-100), 50);
            sim.hold(at(0), 100);
            sim.hold(at(0, 20), 300);
            sim.hold(at(60, 20), 100);
            assert.equal(on(sim.hold(at(0, 20), 100)), true);
            sim.hold(at(60, 20), outside);          // from 2 s on
            return on(sim.hold(at(0, 20), 100));
        };
        assert.deepEqual([100, 200, 400].map(slips), [true, true, false]);
    });
    test('the step left in the pass in which the throttle goes up: no flight, so no window', () => {
        for (let phase = 0; phase < 10; phase++) {
            const sim = start();
            sim.hold(at(-100), 50);
            assert.equal(on(sim.hold(at(0), 100 + phase)), true);
            sim.hold(at(60, 20), 100);
            assert.equal(on(sim.hold(at(0, 20), 200)), false, String(phase));
        }
    });
    test('landed, disarmed by leaving the step, turned back through it within 5 s: not armed in any pass', () => {
        for (const outside of [30, 100, 300]) for (const passage of [5, 10, 20, 37, 40]) for (let phase = 0; phase < 10; phase++) {
            const sim = start();
            sim.hold(at(-100), 50);
            sim.hold(at(0), 100);
            sim.hold(at(0, 20), 300);
            assert.equal(on(sim.hold(at(0), 100 + phase)), true);
            sim.hold(at(100), outside);
            for (let i = 0; i < passage; i++) assert.equal(on(sim.step(at(33 - (66 * (i + 0.5)) / passage))), false, `${outside} ${passage} ${phase}`);
            for (let i = 0; i < 100; i++) assert.equal(on(sim.step(at(-100))), false);
        }
    });
    test('random handling: out of the step never armed, with the throttle up only within the window; the right procedure always arms', () => {
        let seed = 1;
        const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        const pick = (list) => list[Math.floor(random() * list.length)];
        for (let run = 0; run < 250; run++) {
            const sim = start();
            let [t, was, flown, disarmedAt] = [0, false, false, -Infinity];
            for (let i = 0; i < 14; i++) {
                const [p, thr] = [pick([0, 0, 100, -100, 34]), pick([-100, -100, 20])];
                for (let n = random() < 0.5 ? 1 + Math.floor(random() * 30) : 50 + Math.floor(random() * 200); n > 0; n--, t++) {
                    const now = on(sim.step(at(p, thr)));
                    if (now) assert.equal(p, 0);
                    if (was && !now) {
                        assert.notEqual(p, 0);
                        disarmedAt = t;
                    }
                    // 5 s and the ticks around them
                    if (now && !was && thr > -98) assert.ok(flown && t - disarmedAt <= 530, `run ${run} pass ${t}`);
                    if (now && thr > -80) flown = true;
                    if (!now && t - disarmedAt > 530) flown = false;
                    was = now;
                }
            }
            sim.hold(at(100), 700);
            assert.equal(on(sim.hold(at(0), 100)), true, `run ${run}`);
        }
    });
    test('left by accident in flight: back in the step within 5 s arms with the throttle up after its 0.5 s, at once after a blink; later not', () => {
        const flying = () => {
            const sim = start();
            sim.hold(at(-100), 50);
            sim.hold(at(0), 100);
            sim.hold(at(0, 20), 200);
            return sim;
        };
        const back = flying();
        assert.equal(on(back.hold(at(60, 20), 100)), false);
        assert.equal(on(back.hold(at(0, 20), 40)), false);
        assert.equal(on(back.hold(at(0, 20), 20)), true);
        const blink = flying();
        assert.equal(on(blink.hold(at(60, 20), 10)), false);
        assert.equal(on(blink.hold(at(0, 20), 2)), true);
        const late = flying();
        late.hold(at(60, 20), 520);
        assert.equal(on(late.hold(at(0, 20), 200)), false);
    });
    test('an unexpected restart of the radio in flight: armed from the first passes on', () => {
        const flying = edgetx.yaml.match(/swtch: "L(\d+)"\r?\n\s+mode: ON/);
        const sim = simulate(edgetx.yaml, { restore: [Number(flying[1])] });
        assert.equal(on(sim.hold(at(0, 20), 2)), true);
    });
});

describe('channels', () => {
    const KNOB = { S1: { steps: [BEEPER, null, ARM] } };
    const at = (view) => Object.fromEntries(view.ranges.filter((r) => [ARM, BEEPER].includes(r.id)).map((r) => [r.id, r.channel]));
    test('the pilot\'s own channels push ARM off CH5: still one channel each', () => {
        // SB, SA, SD pinned to CH5, 6, 7: ARM on the next free one, the knob's BEEPER behind it
        const { view, edgetx } = custom('horus', { knobs: KNOB, pins: { SB: 5, SA: 6, SD: 7 }, cells: { SB: { 0: OSD_ALT_1 } } });
        assert.deepEqual([at(view), edgetx.ok], [{ [ARM]: 8, [BEEPER]: 9 }, true]);
    });
    test('CH5 moves a servo: the error of the core, as with a switch', () => {
        const reserved = (options) => errors(custom('horus', { reservedChannels: [5], ...options }).view.findings);
        assert.deepEqual(reserved({ knobs: KNOB }), ['CORE_CHANNEL_RESERVED']);
        assert.deepEqual(reserved({ cells: { SA: { 1: null }, SB: { 0: ARM } } }), ['CORE_CHANNEL_RESERVED']);
    });
    test('names in the model: ARM for the ARM channel, the element\'s own name for its own', () => {
        const names = custom('horus', { cells: { '6POS': { 0: ARM, 3: BEEPER } } }).edgetx.yaml.match(/limitData:[\s\S]*?\n(?=\w)/)[0].match(/name: "[^"]+"/g);
        assert.deepEqual(names.slice(4), ['ARM', 'STAB', 'RTH', '6POS'].map((n) => `name: "${n}"`));
    });
});

describe('a tuning mode on the element that carries ARM', () => {
    const { AUTO_TUNE, AUTO_LEVEL_TRIM, SERVO_AUTOTRIM } = BOX;
    const told = (findings) => findings.filter((f) => f.code === 'ARM_TUNE').map((f) => [f.level, f.text]);
    test('the lock cannot arm: an error, on a knob and on a multi-position switch, in the Custom model and in a preset', () => {
        for (const [id, name] of [[AUTO_TUNE, 'AUTO TUNE'], [AUTO_LEVEL_TRIM, 'AUTO LEVEL TRIM'], [SERVO_AUTOTRIM, 'SERVO AUTOTRIM']]) {
            const text = (sw) => [['error', `ARM and ${name} are both on ${sw}: the arm lock needs the throttle down and no tuning mode on. Give ${name} another switch`]];
            const knob = custom('horus', { knobs: { S1: { steps: [id, null, ARM] } } });
            assert.deepEqual([told(knob.view.findings), knob.edgetx.ok], [text('S1'), false]);
            const six = custom('horus', { cells: { '6POS': { 0: id, 4: ARM } } });
            assert.deepEqual([told(six.view.findings), six.edgetx.ok], [text('6POS'), false]);
            const inPreset = (changes, knobs) => presetModel({ ...COMMON, transmitter: 'gx12', preset: 'flightNav', changes: { ...free('gx12'), ...changes }, knobs }).edgetx;
            const own = inPreset({}, { S2: { steps: [id, null, ARM] } });
            assert.deepEqual([told(own.findings), own.ok], [text('S2'), false]);
            const group = inPreset({ GR1: { 0: id, 4: ARM } }, {});
            assert.deepEqual([told(group.findings), group.ok], [text('GR1'), false]);
        }
    });
    test('in a preset the change is refused, not offered as a Custom model', () => {
        const findings = (GR1) => presetModel({ ...COMMON, transmitter: 'gx12', preset: 'flightNav', changes: { ...free('gx12'), GR1 } }).edgetx.findings;
        assert.equal(presetEditVerdict(findings({ 4: ARM }), findings({ 0: AUTO_TUNE, 4: ARM })).kind, 'refused');
    });
    test('elsewhere, or with ARM on a switch: nothing said', () => {
        for (const model of [
            custom('horus', { knobs: { S1: { steps: [BEEPER, null, ARM] }, S2: { steps: [AUTO_TUNE, null] } } }),
            assignmentModel({ ...COMMON, transmitter: 'horus', overrides: { '6POS': { 0: AUTO_TUNE } }, knobs: { S1: { steps: [AUTO_TUNE, null] } } }),
        ]) assert.deepEqual([told(model.view.findings), errors(model.view.findings)], [[], []]);
    });
});

describe('one place for ARM, in any order', () => {
    test('Custom: ARM on the knob and on the switch, or on none: ARM_COUNT, no file; on one: fine', () => {
        const S1 = armAt(3, 2);
        const model = (overrides, knobs) => assignmentModel({ ...COMMON, transmitter: 'horus', overrides, knobs });
        const state = ({ view, edgetx }) => [errors(view.findings), edgetx.ok];
        assert.deepEqual(state(model({}, { S1 })), [['ARM_COUNT'], false]);
        assert.deepEqual(state(model(free('horus'), {})), [['ARM_COUNT'], false]);
        assert.deepEqual(state(model(free('horus'), { S1, S2: S1 })), [['ARM_COUNT'], false]);
        assert.deepEqual(state(model(free('horus'), { S1: { steps: [ARM, null, ARM] } })), [['ARM_COUNT'], false]);
        assert.deepEqual(state(model(free('horus'), { S1 })), [[], true]);
    });
    test('the error names the places', () => {
        const S2 = armAt(3, 1);
        const said = (findings) => findings.filter((f) => f.code === 'ARM_COUNT').map((f) => f.text);
        const at = (overrides, knobs) => said(assignmentModel({ ...COMMON, transmitter: 'horus', overrides, knobs }).view.findings);
        assert.deepEqual(at({}, { S2 }), ['ARM is assigned to SF and S2; it must be exactly one position']);
        assert.deepEqual(at({ SB: { 0: ARM } }, { S2 }), ['ARM is assigned to SB, SF and S2; it must be exactly one position']);
        assert.deepEqual(at(free('horus'), {}), ['ARM is assigned to no position; it must be exactly one']);
        assert.deepEqual(at(free('horus'), { S2: { steps: [ARM, null, ARM] } }), ['ARM is assigned to 2 positions of S2; it must be exactly one']);
        const preset = (tx, changes, knobs = {}) => said(presetModel({ ...COMMON, transmitter: tx, preset: 'flightNav', changes, knobs }).edgetx.findings);
        assert.deepEqual(preset('horus', {}, { S2 }), ['ARM is assigned to SF and S2; it must be exactly one position']);
        assert.deepEqual(preset('horus', free('horus')), ['ARM is assigned to no position; it must be exactly one']);
        // one button of the pair left
        assert.deepEqual(preset('gx12', { SG: { 1: null } }), ['ARM is left on the push button SA alone; it must be on both buttons of a pair or on exactly one other position']);
    });
    test('presets: the switch freed first or the knob set first, both ways are kept and end in the same model', () => {
        for (const [tx, sw] of [['horus', 'S2'], ['horus', 'LS'], ['pocket', 'S1'], ['gx12', 'S2']]) for (const preset of PRESETS) {
            const knobs = { [sw]: armAt(3, 2) };
            const model = (changes, k) => presetModel({ ...COMMON, transmitter: tx, preset, changes, knobs: k }).edgetx;
            const [none, freed, both, moved] = [model({}, {}), model(free(tx), {}), model({}, knobs), model(free(tx), knobs)];
            const at = `${tx} ${preset}`;
            if (tx === 'pocket') {
                // the only knob is the preset's own (OSD): not the pilot's to use
                assert.deepEqual([errors(moved.findings), moved.ok], [['ARM_COUNT'], false], at);
                continue;
            }
            assert.deepEqual([errors(freed.findings), freed.ok, errors(both.findings), both.ok], [['ARM_COUNT'], false, ['ARM_COUNT'], false], at);
            assert.equal(presetEditVerdict(none.findings, freed.findings).kind, 'ok', at);
            assert.equal(presetEditVerdict(both.findings, moved.findings).kind, 'ok', at);
            assert.deepEqual([errors(moved.findings), moved.ok], [[], true], at);
            const src = knobArms(TEMPLATES[tx], knobs)[0].source;
            assert.deepEqual(armedPlaces({ view: { ranges: moved.ranges, findings: [] }, edgetx: moved }, knobEnvs(src, 3), 2), only(3, 2), at);
        }
    });
    test('a preset with ARM on GR1 of the GX12', () => {
        for (const preset of PRESETS) {
            const { view, edgetx } = presetModel({ ...COMMON, transmitter: 'gx12', preset, changes: { ...free('gx12'), GR1: { 5: ARM } } });
            if (!edgetx.ok) {
                assert.ok(errors(edgetx.findings).includes('PRESET_EDIT'), preset);      // GR1 taken by the preset
                continue;
            }
            assert.deepEqual(armedPlaces({ view: { ...view, ranges: edgetx.ranges }, edgetx }, [1, 2, 3, 4, 5, 6].map((group) => ({ group })), 5), only(6, 5), preset);
        }
    });
    test('RTH, MANUAL stay off the knob; a missing choice sets nothing', () => {
        const S1 = { S1: { steps: [null, null] } };
        assert.deepEqual(setKnobStep(TEMPLATES.horus, S1, 'S1', 0, String(NAV_RTH)), S1);
        assert.deepEqual([null, undefined, ' '].map((v) => setKnobStep(TEMPLATES.horus, S1, 'S1', 0, v)), [S1, S1, S1]);
        assert.deepEqual(setKnobStep(TEMPLATES.horus, S1, 'S1', 0, '0'), { S1: { steps: [ARM, null] } });
    });
});

const state = ({ transmitter = 'horus', model = 'assignment', overrides = {}, changes = {}, knobs = {} } = {}) => ({
    transmitter, model, customs: { [transmitter]: [] }, knobs: { [transmitter]: knobs }, craftName: '',
    setup: normalizeWizardSetup({ overrides: { [transmitter]: overrides }, presetChanges: { [transmitter]: changes } }),
});

describe('stored, saved and loaded', () => {
    test('the stored setup and the model file keep it', () => {
        const knobs = { S1: armAt(4, 3, BEEPER) };
        assert.deepEqual(normalizeKnobs(JSON.parse(JSON.stringify({ horus: knobs }))).horus, knobs);
        for (const from of [state({ overrides: free('horus'), knobs }), state({ overrides: { ...free('horus'), '6POS': { 2: ARM } } }), state({ model: 'flightNav', changes: { flightNav: free('horus') }, knobs: { S2: armAt(3, 0) } })]) {
            const parsed = parseModelFile(serializeModelFile(modelFileData(from, { version: '10.0.0' })));
            assert.equal(parsed.ok, true);
            const back = applyModelFile(state(), parsed.file, resolveModelFile(parsed.file, []));
            assert.equal(back.dropped, false);
            assert.deepEqual([back.state.knobs.horus, back.state.setup.overrides.horus, back.state.model], [from.knobs.horus, from.setup.overrides.horus, from.model]);
            assert.deepEqual(back.state.setup.presetChanges.horus, from.setup.presetChanges.horus);
        }
    });
    test('a preset with ARM on a knob, loaded from the card: that preset with the change, not the plain one', () => {
        const knobs = { S2: armAt(3, 2) };
        const wizard = (changes, own) => () => {
            const { edgetx } = presetModel({ ...COMMON, transmitter: 'horus', preset: 'flightNav', changes, knobs: own });
            return { transmitter: 'horus', yaml: edgetx.yaml, ranges: edgetx.fcRanges, hasErrors: edgetx.hasErrors };
        };
        const card = wizard(free('horus'), knobs)();
        const read = (presets) => loadRadioModel({
            modelText: card.yaml, radioText: radioYml('horus', 'x10'), linkChannels: 12, servoChannels: [], presets,
            fc: { ranges: card.ranges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] },
        });
        const plain = { preset: 'flightNav', changes: {}, wizard: wizard({}, {}) };
        assert.notEqual(read([plain]).model, 'flightNav');
        const found = read([plain, { preset: 'flightNav', changes: free('horus'), wizard: wizard(free('horus'), armKnobs(TEMPLATES.horus, knobs)) }]);
        assert.deepEqual([found.model, found.knobs, found.skipped], ['flightNav', knobs, []]);
        // ARM on SF and on the knob at once: not the preset that arms with SF alone
        const both = wizard({}, {})();
        const twice = loadRadioModel({
            modelText: both.yaml.replace(/mixData:\r?\n/, (head) => `${head} -\n   destCh: 11\n   srcRaw: P3\n   weight: 100\n`), radioText: radioYml('horus', 'x10'), linkChannels: 12, servoChannels: [], presets: [plain],
            fc: { ranges: both.ranges.concat({ id: ARM, auxChannelIndex: 7, range: { start: 1500, end: 2100 } }), rcmap: 'AETR', rangeLogic: 'OR', conditions: [] },
        });
        assert.notEqual(twice.model, 'flightNav');
        // ARM on another step of the knob than the card has it: not that candidate
        const other = read([{ preset: 'flightNav', changes: free('horus'), wizard: wizard(free('horus'), { S2: armAt(3, 0) }) }]);
        assert.notEqual(other.model, 'flightNav');
        assert.deepEqual(armKnobs(TEMPLATES.horus, { S1: armAt(3, 1, BEEPER), S2: { steps: [BEEPER, null] } }), { S1: armAt(3, 1) });
    });
});

describe('avatar and live state', () => {
    test('ARM alone: the ARM position lights while the radio sends armed, no position else; with other modes the knob\'s own channel tells', () => {
        const live = (view, us) => avatarLiveState(buildAvatarModel(view), { channels: us, activeChannels: 16 });
        const alone = custom('horus', { knobs: { S1: armAt(3, 1) } }).view;
        const row = alone.knobs.find((k) => k.sw === 'S1');
        assert.deepEqual([row.channel, row.channels, row.armOnly], [5, [5], 1]);
        const us = (ch) => Object.assign(Array(16).fill(1500), Object.fromEntries(Object.entries(ch).map(([n, v]) => [n - 1, v])));
        assert.deepEqual([1000, 2000].map((v) => live(alone, us({ 5: v })).S1.pos), [null, 1]);
        const mixed = custom('horus', { knobs: { S1: armAt(3, 1, BEEPER) } }).view;
        const own = mixed.knobs.find((k) => k.sw === 'S1');
        assert.deepEqual([own.channels, own.armOnly], [[5, own.channel], undefined]);
        assert.deepEqual([1000, 1500, 2000].map((v) => live(mixed, us({ 5: 1000, [own.channel]: v })).S1.pos), [0, 1, 2]);
    });
});

describe('the notice', () => {
    const PLACES = (s) => armOnSlowElement(s);
    test('where ARM sits on a slow element', () => {
        assert.deepEqual(PLACES(state()), []);
        assert.deepEqual(PLACES(state({ overrides: { SF: { 1: null }, SA: { 0: ARM } } })), []);
        assert.deepEqual(PLACES(state({ knobs: { S1: armAt(3, 1), LS: armAt(2, 0) } })), ['S1 1', 'LS 0']);
        assert.deepEqual(PLACES(state({ overrides: { '6POS': { 4: [ARM, BEEPER] } } })), ['6POS 4']);
        assert.deepEqual(PLACES(state({ transmitter: 'gx12', overrides: { GR1: { 0: ARM } } })), ['GR1 0']);
        // in a preset: the pilot's change counts; a knob the preset takes for itself does not
        assert.deepEqual(PLACES(state({ transmitter: 'gx12', model: 'maidenTuning', changes: { maidenTuning: { GR1: { 0: ARM } } } })), ['GR1 0']);
        assert.deepEqual(PLACES(state({ transmitter: 'gx12', model: 'maidenTuning', overrides: { GR1: { 0: ARM } } })), []);
        assert.deepEqual(PLACES(state({ transmitter: 'pocket', model: 'maidenTuning', knobs: { S1: armAt(3, 1) } })), []);
        assert.deepEqual(PLACES({ ...state(), transmitter: 'no such radio' }), []);
    });
    test('due when ARM is put there, also from one to another; not for any other change', () => {
        const none = state();
        const s1 = state({ knobs: { S1: armAt(3, 1) } });
        const due = (a, b) => armNoticeDue(armOnSlowElement(a), b);
        assert.equal(due(none, s1), true);
        assert.equal(due(s1, state({ knobs: { S2: armAt(3, 1) } })), true);
        assert.equal(due(s1, state({ knobs: { S1: armAt(3, 2) } })), true);
        assert.equal(due(s1, state({ overrides: { '6POS': { 0: ARM } } })), true);
        assert.equal(due(s1, s1), false);
        assert.equal(due(s1, state({ knobs: { S1: armAt(3, 1, BEEPER) }, overrides: { SB: { 0: BEEPER } } })), false);
        assert.equal(due(s1, none), false);
        assert.equal(due(none, state({ overrides: { SB: { 0: ARM } } })), false);
        assert.equal(due(none, state({ knobs: { S1: { steps: [BEEPER, null] } } })), false);
        // a loaded model file: whatever was there before
        assert.deepEqual([armNoticeDue([], s1), armNoticeDue([], none)], [true, false]);
    });
    // The handlers of the tab with the real notice function; each shows it at most once
    const run = async (from, act, sources, extra = {}) => {
        const h = { shown: [], order: [] };
        let now = from;
        const take = (next) => { now = next; h.order.push('set'); };
        const scope = {
            BOX, TEMPLATES, PROFILES, armOnSlowElement, armNoticeDue, applyControl, setKnobStep, radioWizardShown: true,
            radioWizardAssignment: () => now, setRadioWizardAssignment: take, radioWizardPlainMessage: (key) => key, radioWizardFailed: (err) => { throw err; },
            radioWizardNotice: async (title, what) => { h.shown.push([title, what.intro]); h.order.push('notice'); }, ...extra(() => now, take, h),
        };
        await evaluate([source('radioWizardArmNotice'), ...sources.map((s) => source(s))], scope, sources[0])(...act);
        await new Promise((resolve) => setImmediate(resolve));
        return { ...h, now };
    };
    const NOTICE = ['auxiliaryRadioWizardArmSlowTitle', 'auxiliaryRadioWizardArmSlow'];
    test('from the table: once, after the assignment is set', async () => {
        const table = (from, act) => run(from, act, ['setRadioWizardKnob'], (now) => ({
            radioWizardTemplateId: () => 'horus', radioWizardKnobs: now().knobs, setKnob: () => { throw new Error('not here'); },
            radioWizardKnobServoChannels: [], saveRadioWizardKnobs: () => {}, renderRadioWizard: () => {},
        }));
        const put = await table(state({ knobs: { S1: { steps: [null, null, null] } } }), ['S1', 1, '0']);
        assert.deepEqual([put.shown, put.now.knobs.horus], [[NOTICE], { S1: armAt(3, 1) }]);
        const other = await table(state({ knobs: { S1: armAt(3, 1) } }), ['S1', 0, String(BEEPER)]);
        assert.deepEqual(other.shown, []);
    });
    test('a change on a preset: taken first, then the notice, then the focus', async () => {
        const start = state({ transmitter: 'gx12', model: 'maidenTuning' });
        const next = withPresetChanges(start, 'gx12', 'maidenTuning', { ...free('gx12'), GR1: { 0: ARM } });
        assert.equal(armNoticeDue(armOnSlowElement(start), next), true);
        assert.equal(armNoticeDue(armOnSlowElement(start), presetToCustom(next)), true);
        const body = source('takeRadioWizardPresetEdit');
        const [set, notice, focus] = ['setRadioWizardAssignment(next)', 'await radioWizardArmNotice(armBefore)', 'focusRadioWizardControl(sw)'].map((s) => body.indexOf(s));
        assert.ok(set > 0 && set < notice && notice < focus);
        // from the dialog of a control: applyControl() closes it first (openRadioWizardControl() acts on its answer)
        const dialog = source('openRadioWizardControl');
        assert.ok(dialog.indexOf('radioWizardArmNotice(armBefore)') > dialog.indexOf('setRadioWizardAssignment(result.state)'));
        ['loadRadioWizardFromFile', 'loadRadioWizardFromRadio'].forEach((name) => assert.equal(source(name).split('radioWizardArmNotice([])').length, 2, name));
        // nowhere else: not when the tab opens or draws
        ['renderRadioWizard', 'radioWizardCompute'].forEach((name) => assert.ok(!source(name).includes('ArmNotice')));
    });
    test('the dialog of a control puts ARM on a step', () => {
        const from = state({ overrides: free('horus'), knobs: { S1: { steps: [null, null] } } });
        const view = custom('horus', { knobs: from.knobs.horus }).view;
        const control = openControl(from, view, 'S1');
        const result = applyControl(from, control, { S1: { steps: [null, ARM] } });
        assert.deepEqual([result.status, result.state.knobs.horus], ['changed', { S1: armAt(2, 1) }]);
        assert.equal(armNoticeDue(armOnSlowElement(from), result.state), true);
    });
});

describe('Ethos', () => {
    const view = (steps, tx = 'x20') => custom(tx, { knobs: { S1: { steps } } }).view;
    const build = (steps) => ethosModel({ template: TEMPLATES.x20, view: view(steps), board: 'X20S' });
    const { sources } = ethosBoard('X20S');
    const lsw = (member) => ({ category: 'logic_switch', member });
    const S1 = { category: 'analog', member: 4 };

    test('the logic switches and the mix of the ARM channel, by hand', () => {
        // 5 steps: borders -60 -20 20 60; step 4 = 20..60, arming inside 25..55; delays 0.5 s
        const m = build(armAt(5, 3).steps);
        assert.equal(m.ok, true);
        assert.deepEqual(m.patch.logicSwitches.map((l) => [l.key, l.values, l.negative, l.delayOn, l.delayOff]), [
            ['range', [S1, 20, 60], false, 0, 0], ['range', [S1, 25, 55], false, 0, 0], ['range', [S1, 20, 60], true, 5, 0],
            ['or', [lsw(2), lsw(3)], false, 0, 0], ['and', [lsw(1), lsw(3)], false, 5, 0], ['or', [lsw(4), lsw(6)], false, 0, 0], ['and', [lsw(5), lsw(0)], false, 0, 0],
        ]);
        const mix = m.patch.mixes.find((x) => x.channels[0].index === 5);
        assert.deepEqual([mix.input, mix.actions], [null, [{ activeCondition: lsw(6), key: 'offset', offsetActive: 100, offsetInactive: -100 }]]);
        assert.deepEqual(ethosFormatErrors(m.patch), []);
        assert.match(m.findings.find((f) => f.code === 'NO_BASICS_ARM_STEP').text, /does not check the throttle.*After a restart of the radio.*left the ARM step and come back\. Until then it sends disarm\./);
        assert.ok(m.findings.some((f) => f.code === 'NO_BASICS_ARM_STEP') && !m.findings.some((f) => f.code === 'NO_BASICS'));
        // the first and the last step have one border
        assert.deepEqual(build(armAt(2, 0).steps).patch.logicSwitches.slice(0, 2).map((l) => [l.key, l.values]), [['lt', [S1, 0]], ['lt', [S1, -5]]]);
        assert.deepEqual(build(armAt(2, 1).steps).patch.logicSwitches.slice(0, 2).map((l) => [l.key, l.values]), [['gt', [S1, 0]], ['gt', [S1, 5]]]);
    });
    test('other modes next to ARM: still not available; without ARM on a step no logic switch', () => {
        assert.deepEqual(errors(build([ARM, BEEPER]).findings), ['KNOB_STEPS']);
        const plain = ethosModel({ template: TEMPLATES.x20, view: assignmentModel({ ...COMMON, transmitter: 'x20', overrides: {}, knobs: {} }).view, board: 'X20S' });
        assert.deepEqual(Object.keys(plain.patch), ['name', 'mixes']);
    });
    test('the main process takes only this lock', () => {
        const m = build(armAt(3, 1).steps);
        const fits = (change) => {
            const copy = structuredClone({ patch: m.patch, channels: m.channels });
            change(copy);
            return ethosModelMatches({ ...copy, sources });
        };
        const arm = (c) => c.channels.find((x) => x.kind === 'arm');
        assert.equal(fits(() => {}), true);
        assert.equal(fits((c) => { delete c.patch.logicSwitches; }), false);
        assert.equal(fits((c) => { c.patch.logicSwitches[2].delayOn = 0; }), false);
        assert.equal(fits((c) => { arm(c).lo = -90; }), false);
        assert.equal(fits((c) => { arm(c).values.reverse(); }), false);
        assert.equal(fits((c) => { arm(c).member = 5; }), false);
        // a second channel with ARM, its mix made as the first one's
        assert.equal(fits((c) => {
            c.channels.push({ ...arm(c), channel: 12 });
            Object.assign(c.patch, ethosParts(c.channels));
        }), false);
    });
    test('the sweep: centred at first (here the ARM step, not armed), the other steps, the ARM step after a wait, the others again', () => {
        const m = build(armAt(3, 1).steps);
        const steps = ethosSweepPlan(m.channels, sources);
        assert.deepEqual([steps[0].analogs.find(([i]) => i === 4), steps[0].expect[5]], [[4, 0], -1024]);
        assert.deepEqual(steps.slice(-5).map((s) => [s.analogs[0][1], s.expect[5], s.wait || 0]), [[-66, -1024, 0], [67, -1024, 800], [0, 1024, 800], [-66, -1024, 0], [67, -1024, 0]]);
    });
});
