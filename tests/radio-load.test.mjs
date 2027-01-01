/**
 * "Load Settings from Radio": js/radioWizardLoad.js. All model files are written here. Known answers: what the wizard
 * itself generates comes back as the same assignment. Everything else is an own model with own ranges, expected
 * values by hand:
 *   100 % = 1024; CRSF = 992 + value * 4 / 5; INAV us = CRSF * 1024 / 1639 + 881: switch up 989, middle 1500, down 2012
 *   Horus core: SF Down ARM; SD Down NAV RTH; SA Up ANGLE, Mid ACRO, Down MANUAL
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TEMPLATES, PROFILES, STAGES, BOX, PRESETS, templateKnobs, platformProfile, MODES, offeredVariants } from '../js/radioSetup/index.js';
import { applyLoaded } from '../js/radioWizardEdit.js';
import { assignmentModel, presetModel } from '../js/radioWizardKnobs.js';
import { normalizeWizardSetup } from '../js/radioWizardPanel.js';
import { cardSystem, readCard } from '../js/radioWizardCompare.js';
import { loadRadioModel, assignmentErrors, confirmAssignment, stageFor, skippedParams, skippedKey } from '../js/radioWizardLoad.js';
import { stageCells } from './helpers/stageCells.mjs';
import { tabSource, evaluate } from './helpers/tabSource.mjs';

const { ARM, ANGLE, HORIZON, MANUAL, NAV_RTH, NAV_POSHOLD, NAV_CRUISE, NAV_WP, NAV_LAUNCH, BEEPER, BLACKBOX, OSD_ALT_1, OSD_ALT_2, OSD_ALT_3, TURN_ASSIST, NAV_ALTHOLD } = BOX;
const UNKNOWN_BOX = 250;
const TYPES = { '2pos': '2POS', '3pos': '3POS', momentary: 'TOGGLE' };
const BOARDS = { horus: 'x10', gx12: 'gx12', pocket: 'pocket', tx16smk3: 'tx16smk3', tx15: 'tx15', t15: 't15', boxer: 'boxer' };
// The Boxer's six buttons P3 as they come from the factory: multipos_switch, six positions (mid = 5 + border bytes);
// the loader reads the number of steps from the calibration (edgetxEval.js multiposControl)
const KNOB_SETUP = { boxer: 'potsConfig:\n   P3:\n      type: multipos_switch\ncalib:\n   P3:\n      mid: 773\n' };

const radioYml = (transmitter, change = {}, board = BOARDS[transmitter]) => `board: ${board}\nswitchConfig: \n`
    + TEMPLATES[transmitter].inventory.filter((e) => TYPES[e.type]).map((e) => `   ${e.name}:\n      type: ${change[e.name] || TYPES[e.type]}\n`).join('')
    + (KNOB_SETUP[transmitter] || '');

const COMMON = { servoChannels: [], conditionChannels: [], rcMap: [0, 1, 3, 2], linkChannels: 12 };
const presetWizard = (preset, options = {}) => (transmitter) => {
    const { edgetx } = presetModel({ ...COMMON, ...options, transmitter, preset });
    return { transmitter, yaml: edgetx.yaml, ranges: edgetx.fcRanges, hasErrors: edgetx.hasErrors };
};
const ALL_PRESETS = PRESETS.map((preset) => ({ preset, wizard: presetWizard(preset) }));

const load = ({ fc = {}, ...options }) => loadRadioModel({
    radioText: radioYml('horus'), linkChannels: 12, servoChannels: [], presets: ALL_PRESETS, ...options,
    fc: { ranges: null, rcmap: 'AETR', rangeLogic: 'OR', conditions: [], ...fc },
});

function loadGenerated(transmitter, { preset = null, ...options }, more = {}) {
    const input = { ...COMMON, servoChannels: more.servoChannels || [], transmitter, ...options };
    const { view, edgetx } = preset ? presetModel({ ...input, preset }) : assignmentModel(input);
    return load({ modelText: edgetx.yaml, radioText: radioYml(transmitter), fc: { ranges: preset ? edgetx.fcRanges : view.fcRanges }, ...more });
}

const mix = (channel, src, rest = '', weight = 100) => ` -\n   destCh: ${channel - 1}\n   srcRaw: ${src}\n   weight: ${weight}\n${rest}`;
const STICKS = ['Ail', 'Ele', 'Thr', 'Rud'].map((src, i) => mix(i + 1, src)).join('');
const model = (channels, tail = '') => `header:\n   name: Own\nmixData:\n${STICKS}${Object.entries(channels)
    .map(([ch, what]) => (what.startsWith(' -') ? what : mix(Number(ch), what))).join('')}${tail}`;
const repl = (channel, weight, swtch) => mix(channel, 'MAX', `   mltpx: REPL\n   swtch: ${swtch}\n`, weight);
const range = (id, channel, start, end) => ({ id, auxChannelIndex: channel - 5, range: { start, end } });
const up = (id, channel) => range(id, channel, 900, 1250);
const mid = (id, channel) => range(id, channel, 1250, 1750);
const down = (id, channel) => range(id, channel, 1750, 2100);

// The core where the wizard has it: SF ARM on CH5, SA on CH6, SD on CH7
const CORE = { 5: 'SF', 6: 'SA', 7: 'SD' };
const CORE_RANGES = [down(ARM, 5), up(ANGLE, 6), down(MANUAL, 6), down(NAV_RTH, 7)];
const CORE_TAKEN = ['SF Down 0', 'SA Up 1', 'SA Mid ', 'SA Down 12', 'SD Down 10'];
const CORE_WANTED = { SF: { 1: [ARM] }, SA: { 0: [ANGLE], 2: [MANUAL] }, SD: { 2: [NAV_RTH] } };
const own = (channels, ranges, options = {}) => load({
    modelText: model({ ...CORE, ...channels }, options.tail), ...options, fc: { ranges: CORE_RANGES.concat(ranges), ...options.fc },
});
const taken = (result) => result.taken.map((t) => `${t.sw} ${t.label} ${t.ids.join('+')}`);
const added = (result) => taken(result).filter((t) => !CORE_TAKEN.includes(t)).sort();
const left = (result) => result.skipped.map((e) => [e.code, e.sw, e.pos, e.ids, e.channel, e.reason]);

describe('known answer: what the wizard generates comes back', () => {
    for (const transmitter of Object.keys(TEMPLATES)) {
        const [knob, second] = templateKnobs(TEMPLATES[transmitter]).map((e) => e.name);
        for (const stage of STAGES) {
            test(`${transmitter}, stage ${stage}`, () => {
                const result = loadGenerated(transmitter, { stage });
                // The stage comes back as the cells of a Custom model, and the file's name with it
                assert.deepEqual([result.state, result.templateId, result.model, 'stage' in result, result.overrides, result.knobs, result.skipped, result.name],
                    ['done', transmitter, 'assignment', false, stageCells(transmitter, stage), {}, [], 'INAV']);
            });
        }
        test(`${transmitter}, stage with changes`, () => {
            // a free cell taken, a default cleared, several modes, the same mode on a second switch
            const changes = {
                horus: { SB: { 1: BEEPER, 2: null }, SC: { 0: [TURN_ASSIST, BLACKBOX] }, SG: { 2: NAV_RTH }, SH: { 1: BEEPER } },
                // GX12: SF the free switch (SA is half of the ARM pair), all three positions
                gx12: { SC: { 1: null }, GR1: { 0: BEEPER, 5: [NAV_ALTHOLD, TURN_ASSIST] }, SF: { 0: BEEPER, 1: NAV_ALTHOLD, 2: TURN_ASSIST } },
                pocket: { SC: { 1: BEEPER }, SD: { 1: [NAV_ALTHOLD, BEEPER] } },
                tx16smk3: { SB: { 1: BEEPER, 2: null }, SC: { 0: [TURN_ASSIST, BLACKBOX] }, SG: { 2: NAV_RTH }, SH: { 1: BEEPER } },
                tx15: { SC: { 1: null }, GR1: { 0: BEEPER, 5: [NAV_ALTHOLD, TURN_ASSIST] }, SE: { 0: BEEPER } },
                t15: { SD: { 1: null }, GR1: { 0: BEEPER, 5: [NAV_ALTHOLD, TURN_ASSIST] }, SE: { 0: BEEPER } },
                boxer: { SC: { 1: BEEPER }, SD: { 1: [NAV_ALTHOLD, BEEPER] }, SE: { 1: BEEPER }, '6POS': { 0: OSD_ALT_1, 5: OSD_ALT_2 } },
            }[transmitter];
            const result = loadGenerated(transmitter, { stage: 'mission', overrides: changes });
            const sorted = JSON.parse(JSON.stringify(changes), (_, v) => (Array.isArray(v) ? v.sort((a, b) => a - b) : v));
            const cells = stageCells(transmitter, 'mission');
            Object.keys(sorted).forEach((sw) => { cells[sw] = { ...cells[sw], ...sorted[sw] }; });
            assert.deepEqual([result.overrides, result.skipped], [cells, []]);
            assert.deepEqual(normalizeWizardSetup({ overrides: { [transmitter]: result.overrides } }).overrides[transmitter], result.overrides);
        });
        test(`${transmitter}, knobs`, () => {
            for (const steps of [[OSD_ALT_1, null], [OSD_ALT_1, OSD_ALT_1, null, null], [null, OSD_ALT_1, OSD_ALT_2], [null, BEEPER, null, BEEPER, null], [BEEPER, OSD_ALT_1, OSD_ALT_1, null, null, OSD_ALT_3]]) {
                const result = loadGenerated(transmitter, { stage: 'none', knobs: { [knob]: { steps } } });
                assert.deepEqual([result.overrides, result.knobs, result.skipped], [{}, { [knob]: { steps } }, []]);
            }
            const knobs = second ? { [knob]: { channel: 9 }, [second]: { steps: [BEEPER, null, OSD_ALT_2] } } : { [knob]: { channel: 9 } };
            const result = loadGenerated(transmitter, { stage: 'none', knobs }, { servoChannels: [9] });
            assert.deepEqual([result.knobs, result.skipped], [knobs, []]);
            assert.deepEqual(result.taken.filter((t) => t.sw === knob), [{ sw: knob, pos: null, label: 'CH9', ids: [] }]);
        });
        for (const preset of PRESETS) {
            test(`${transmitter}, ${preset} is the preset, with and without knobs`, () => {
                const result = loadGenerated(transmitter, { preset });
                assert.deepEqual([result.model, result.knobs, result.skipped, 'stage' in result, 'overrides' in result], [preset, {}, [], false, false]);
                assert.deepEqual(result.taken, loadGenerated(transmitter, { stage: { maidenTuning: 'proving', flightNav: 'mission' }[preset] }).taken);
                // S1 carries the preset's OSD layouts, the pilot's knob is the second one; the Pocket has none, its S1 steps stay out
                const pilot = second || knob;
                const knobs = { [pilot]: { steps: [null, NAV_ALTHOLD, BEEPER] } };
                // offered with other knobs, or with none: they are no part of the preset
                for (const offered of [{}, { [pilot]: { steps: [OSD_ALT_3, null] } }]) {
                    const again = loadGenerated(transmitter, { preset, knobs }, { presets: PRESETS.map((name) => ({ preset: name, wizard: presetWizard(name, { knobs: offered }) })) });
                    assert.deepEqual([again.model, again.knobs, again.skipped], [preset, second ? knobs : {}, []]);
                }
            });
        }
    }
    test('taken is what the wizard shows, the core included', () => {
        assert.deepEqual(taken(loadGenerated('horus', { stage: 'mission' })), [
            'SF Down 0', 'SA Up 1', 'SA Mid ', 'SA Down 12', 'SD Up 11', 'SD Down 10', 'SB Up 53', 'SB Down 28', 'SC Up 42', 'SC Down 43', 'SE Up 36', 'SH Pressed 61',
        ]);
    });
    test('a mode on two knobs', () => {
        const knobs = { S1: { steps: [BEEPER, null, null] }, S2: { steps: [null, BEEPER] } };
        const result = loadGenerated('horus', { stage: 'none', knobs });
        assert.deepEqual([result.knobs, result.skipped], [knobs, []]);
    });
});

describe('nothing is loaded', () => {
    const blocked = (options) => {
        const { state, code, detail, reason } = load({ modelText: model(CORE), ...options, fc: { ranges: CORE_RANGES, ...options.fc } });
        return [state, code, detail, reason];
    };
    test('FC not read yet, or without saved modes', () => {
        for (const fc of [{ ranges: null }, { ranges: [] }, { rcmap: null }, { rangeLogic: null }, { conditions: null }]) assert.deepEqual(blocked({ fc }), ['blocked', 'FC_UNREAD', '', null]);
        assert.equal(loadRadioModel({ modelText: '', radioText: '', fc: null, linkChannels: 12 }).code, 'FC_UNREAD');
        // 40 slots, none in use
        assert.deepEqual(blocked({ fc: { ranges: Array.from({ length: 40 }, () => range(0, 5, 900, 900)) } }), ['blocked', 'NO_MODES', '', null]);
    });
    test('files, radio, RF module', () => {
        assert.deepEqual(blocked({ radioText: 'text' }).slice(1, 2), ['RADIO_UNREADABLE']);
        assert.deepEqual(blocked({ modelText: 'text' }).slice(1, 2), ['MODEL_UNREADABLE']);
        assert.deepEqual(blocked({ radioText: radioYml('horus', {}, 'nv14') }), ['blocked', 'NO_TEMPLATE', 'nv14', null]);
        assert.deepEqual(blocked({ radioText: radioYml('horus', {}, '""') }).slice(1), ['NO_TEMPLATE', '', null]);
        assert.deepEqual(blocked({ modelText: model(CORE, 'moduleData:\n   0:\n      type: TYPE_XJT_PXX1\n') }), ['blocked', 'MODEL_NOT_EVALUABLE', 'XJT_PXX1', 'MODULE']);
    });
});

describe('only what the model does, nothing else', () => {
    test('an own model: no mode of any stage slips in', () => {
        const result = own({ 8: 'SB', 9: 'SE' }, [down(BEEPER, 8), up(NAV_LAUNCH, 9)]);
        assert.deepEqual([result.overrides, result.name, result.skipped], [{ SB: { 2: BEEPER }, SE: { 0: NAV_LAUNCH } }, 'Own', []]);
        assert.deepEqual(added(result), ['SB Down 13', 'SE Up 36']);
    });
    test('a stage is only used where it saves changes, and its other modes are set free', () => {
        // Horus mission: SB CRUISE - WP, SC OSD 1 - OSD 2, SD POSHOLD, SE LAUNCH, SH MULTI FUNCTION; here without SE and SH.
        // Found on that stage, it comes as a Custom model with its cells and the two set free.
        const result = own({ 8: 'SB', 9: 'SC' }, [up(NAV_POSHOLD, 7), up(NAV_CRUISE, 8), down(NAV_WP, 8), up(OSD_ALT_1, 9), down(OSD_ALT_2, 9)]);
        assert.deepEqual([result.overrides, result.skipped], [{
            SB: { 0: NAV_CRUISE, 2: NAV_WP }, SC: { 0: OSD_ALT_1, 2: OSD_ALT_2 }, SD: { 0: NAV_POSHOLD }, SE: { 0: null }, SH: { 1: null },
        }, []]);
        assert.deepEqual(added(result), ['SB Down 28', 'SB Up 53', 'SC Down 43', 'SC Up 42', 'SD Up 11']);
    });
    test('channel numbers, inverted channels, several positions in one range, first channel of the module', () => {
        const result = own({ 8: mix(8, 'SB', '', -100), 9: 'SC', 16: 'SG' }, [up(BEEPER, 8), range(TURN_ASSIST, 9, 900, 1750), down(BLACKBOX, 16)], { linkChannels: 16 });
        assert.deepEqual(added(result), ['SB Down 13', 'SC Mid 35', 'SC Up 35', 'SG Down 26']);
        const shifted = load({
            modelText: model({ 7: 'SF', 8: 'SA', 9: 'SD', 10: 'SB' }, 'moduleData:\n   0:\n      type: TYPE_CROSSFIRE\n      channelsStart: 2\n'),
            fc: { ranges: CORE_RANGES.concat(down(BEEPER, 8)) },
        });
        assert.deepEqual([added(shifted), shifted.skipped], [['SB Down 13'], []]);
    });
    test('a mode no position reaches', () => {
        const result = own({ 8: 'SB' }, [range(BEEPER, 8, 1600, 1700), down(BLACKBOX, 9)]);
        assert.deepEqual([added(result), left(result)], [[], [['NEVER', null, null, [BEEPER], 8, null], ['NEVER', null, null, [BLACKBOX], 9, null]]]);
    });
    test('a mode that is always on: on an unfed channel it hangs on no switch, on one switch in all positions', () => {
        const unfed = own({}, [mid(TURN_ASSIST, 9)]);
        assert.deepEqual([added(unfed), left(unfed)], [[], [['ALWAYS', null, null, [TURN_ASSIST], 9, null]]]);
        const fed = own({ 9: 'SB' }, [range(TURN_ASSIST, 9, 900, 2100)]);
        assert.deepEqual([added(fed), fed.skipped], [['SB Down 35', 'SB Mid 35', 'SB Up 35'], []]);
        const two = own({ 9: mix(9, 'SB') + repl(9, 0, 'SC2') }, [range(TURN_ASSIST, 9, 900, 2100)]);
        assert.deepEqual([added(two), left(two)], [[], [['ALWAYS', null, null, [TURN_ASSIST], 9, null]]]);
    });
    test('a mode the wizard does not know, next to one it knows', () => {
        const result = own({ 8: 'SB' }, [down(UNKNOWN_BOX, 8), down(BEEPER, 8)]);
        assert.deepEqual([added(result), left(result)], [['SB Down 13'], [['MODE_UNKNOWN', 'SB', 2, [UNKNOWN_BOX], 8, null]]]);
        assert.deepEqual(left(own({ 8: 'P1' }, [down(UNKNOWN_BOX, 8)])), [['MODE_UNKNOWN', 'S1', null, [UNKNOWN_BOX], 8, null]]);
    });
});

describe('several switches and channels', () => {
    test('priority channel: the top switch can be separated, what yields to it cannot', () => {
        // CH8: SB Up -100 %, Mid -44 %, Down 0; SC Up 44 %; SG Down 100 % above all:
        // 989 BEEPER, 1275 nothing, 1500 OSD 1, 1725 OSD 2, 2012 BLACKBOX
        const lines = mix(8, 'MAX', '', -44) + repl(8, -100, 'SB0') + repl(8, 0, 'SB2') + repl(8, 44, 'SC0') + repl(8, 100, 'SG2');
        const result = own({ 8: lines }, [range(BEEPER, 8, 900, 1150), range(OSD_ALT_1, 8, 1400, 1625), range(OSD_ALT_2, 8, 1625, 1875), range(BLACKBOX, 8, 1875, 2100)]);
        assert.deepEqual(added(result), ['SG Down 26']);
        assert.deepEqual(result.skipped.map((e) => [e.code, e.ids, e.channel, e.detail]), [
            ['COMBINED', [BEEPER, OSD_ALT_1], 8, 'SB + SC + SG'], ['COMBINED', [OSD_ALT_2], 8, 'SC + SG'],
        ]);
    });
    test('a mode that needs two switches, or that either of two gives on one channel', () => {
        const both = own({ 8: mix(8, 'MAX', '', -100) + repl(8, 100, 'L1') }, [down(BEEPER, 8)], { tail: 'logicalSw:\n   0:\n      func: FUNC_AND\n      def: "SB2,SC2"\n' });
        assert.deepEqual([added(both), left(both)], [[], [['COMBINED', null, null, [BEEPER], 8, null]]]);
        const either = own({ 8: mix(8, 'MAX', '', -100) + repl(8, 100, 'SB2') + repl(8, 100, 'SC2') }, [down(BEEPER, 8)]);
        assert.deepEqual([added(either), left(either)], [[], [['COMBINED', null, null, [BEEPER], 8, null]]]);
    });
    test('different channels: each with its own switch, or the same switch on both', () => {
        const result = own({ 8: 'SB', 9: 'SC', 10: 'SB' }, [down(BEEPER, 8), up(BEEPER, 9), up(BEEPER, 10)]);
        assert.deepEqual([added(result), result.skipped], [['SB Down 13', 'SB Up 13', 'SC Up 13'], []]);
    });
    test('different channels, one of them not clear: the mode is left out everywhere, its neighbour stays', () => {
        for (const [what, code, reason] of [
            ['T1', 'CHANNEL', 'TRIM'], [mix(9, 'MAX', '', -100) + repl(9, 100, 'SB2') + repl(9, -100, 'SC2'), 'COMBINED', null],
        ]) {
            const result = own({ 8: 'SB', 9: what }, [down(BEEPER, 8), up(OSD_ALT_1, 8), down(BEEPER, 9)]);
            assert.deepEqual([added(result), left(result)], [['SB Up 42'], [[code, null, null, [BEEPER], 9, reason]]]);
        }
    });
    test('a mode that needs all of its ranges at once', () => {
        const result = own({ 8: 'SB', 9: 'SC' }, [down(BEEPER, 8), down(BEEPER, 9), up(OSD_ALT_1, 8)], { fc: { rangeLogic: 'AND' } });
        assert.deepEqual([added(result), left(result)], [['SB Up 42'], [['CHANNEL', null, null, [BEEPER], null, 'RANGE_LOGIC']]]);
    });
});

describe('the core: only filled in, taken over where the card has it', () => {
    // The proposal's places (Horus: SF Down ARM, SA Up ANGLE / Mid ACRO / Down MANUAL, SD Down RTH) are set free where the
    // card has something else; validate.js judges the result (an ARM on a button, ARM twice) as for a model made by hand.
    test('ARM on another switch: taken over there, SF Down set free; SH keeps CH5 by itself', () => {
        const result = own({ 5: 'SH', 8: 'SB' }, [down(BEEPER, 8), range(BLACKBOX, 8, 1600, 1700)]);
        assert.deepEqual(left(result), [['NEVER', null, null, [BLACKBOX], 8, null]]);
        assert.deepEqual([result.overrides, result.channels], [{ SB: { 2: BEEPER }, SF: { 1: null }, SH: { 1: ARM } }, {}]);
        assert.deepEqual([taken(result).filter((t) => t.endsWith(' 0')), added(result)], [['SH Pressed 0'], ['SB Down 13', 'SH Pressed 0']]);
    });
    test('ARM on a second switch as well: both (ARM_COUNT is the wizard\'s error then); on a knob where it switches in equal steps', () => {
        const result = own({ 8: 'SB', 9: 'P1' }, [down(ARM, 8), down(ARM, 9)]);
        assert.deepEqual([left(result), result.overrides], [[['KNOB_STEPS', 'S1', null, [ARM], 9, null]], { SB: { 2: ARM } }]);
        // 1500..2100 is the upper half of the travel: step 2 of 2
        const half = load({ modelText: model({ 6: 'SA', 7: 'SD', 9: 'P1' }), fc: { ranges: CORE_RANGES.slice(1).concat(range(ARM, 9, 1500, 2100)) } });
        assert.deepEqual([left(half), half.overrides, half.knobs], [[], { SF: { 1: null } }, { S1: { steps: [null, ARM] } }]);
    });
    test('ARM inverted: up arms, as the card has it', () => {
        const result = own({ 5: mix(5, 'SF', '', -100) }, []);
        assert.deepEqual([left(result), result.overrides], [[], { SF: { 0: ARM, 1: null } }]);
    });
    test('ARM, RTH and stabilisation all elsewhere: taken over; the unused ACRO of SA goes with it; channels as on the card', () => {
        const result = own({ 5: 'SH', 6: 'SB', 7: 'SC' }, []);
        assert.deepEqual(left(result), []);
        assert.deepEqual(result.overrides, {
            SA: { 0: null, 1: null, 2: null }, SB: { 0: ANGLE, 2: MANUAL }, SC: { 2: NAV_RTH }, SD: { 2: null }, SF: { 1: null }, SH: { 1: ARM },
        });
        // the core's switches come first by themselves: SH CH5, SB CH6, SC CH7, as on the card
        assert.deepEqual(result.channels, {});
    });
    test('a mode of the core the FC does not have, or the model never reaches', () => {
        const result = load({ modelText: model(CORE), fc: { ranges: [down(ARM, 5), up(ANGLE, 6), range(MANUAL, 6, 1600, 1700)] } });
        assert.deepEqual(left(result), [['CORE_NONE', null, null, [NAV_RTH], null, null], ['CORE_NONE', null, null, [MANUAL], 6, null]]);
    });
    test('always on, not evaluable, or dependent on a second switch', () => {
        const result = own({ 5: 'T1', 6: mix(6, 'SA') + repl(6, -100, 'SD2'), 7: mix(7, 'MAX') }, []);
        assert.deepEqual(result.skipped.map((e) => [e.code, e.ids, e.reason, e.detail]), [
            ['CORE_OPEN', [ARM], 'TRIM', 'T1'], ['CORE_ALWAYS', [NAV_RTH], null, ''],
            // RTH forces the ANGLE level, as in the presets
            ['CORE_COMBINED', [ANGLE], null, 'SA + SD'], ['CORE_COMBINED', [MANUAL], null, 'SA + SD'],
        ]);
    });
    test('something else on a position of the core: taken over there', () => {
        const result = own({}, [mid(HORIZON, 6), up(TURN_ASSIST, 6), up(NAV_POSHOLD, 7), down(BEEPER, 7)]);
        assert.deepEqual([added(result), left(result)], [['SA Mid 2', 'SA Up 1+35', 'SD Down 10+13', 'SD Up 11'], []]);
        assert.deepEqual(result.overrides, { SA: { 0: [ANGLE, TURN_ASSIST], 1: HORIZON }, SD: { 0: NAV_POSHOLD, 2: [NAV_RTH, BEEPER] } });
        // ANGLE up and middle: there the proposal has ACRO
        const wide = load({ modelText: model(CORE), fc: { ranges: [down(ARM, 5), range(ANGLE, 6, 900, 1750), down(MANUAL, 6), down(NAV_RTH, 7)] } });
        assert.deepEqual([left(wide), wide.overrides], [[], { SA: { 1: ANGLE } }]);
    });
    test('RTH at its place and on a second switch: both', () => {
        const result = own({ 8: 'SG' }, [down(NAV_RTH, 8)]);
        assert.deepEqual([added(result), result.skipped], [['SG Down 10'], []]);
    });
});

describe('not evaluable', () => {
    test('a channel, with its reason', () => {
        const result = own({ 8: 'T1', 9: 'SB' }, [down(BEEPER, 8), up(OSD_ALT_1, 8), down(BLACKBOX, 9)]);
        assert.deepEqual([added(result), left(result)], [['SB Down 26'], [['CHANNEL', null, null, [BEEPER, OSD_ALT_1], 8, 'TRIM']]]);
        const link = own({ 13: 'SB' }, [down(BEEPER, 13)]);
        assert.deepEqual(left(link), [['CHANNEL', null, null, [BEEPER], 13, 'LINK']]);
        assert.deepEqual(left(own({ 8: 'SB' }, [down(BEEPER, 8)], { fc: { conditions: [{ enabled: 1, operation: 38, operandAType: 0, operandAValue: 8, operandBType: 0, operandBValue: 1 }] } })),
            [['CHANNEL', null, null, [BEEPER], 8, 'FC_OVERRIDE']]);
    });
    test('single positions: the others of the switch are taken over', () => {
        // the input has a line for SB Up and one for SB Down, in the middle it keeps its last value
        const input = (swtch, weight) => ` -\n   mode: 3\n   srcRaw: MAX\n   chn: 7\n   weight: ${weight}\n   swtch: ${swtch}\n`;
        const result = own({ 8: 'I7' }, [up(BEEPER, 8), down(OSD_ALT_1, 8)], { tail: `expoData:\n${input('SB0', -100)}${input('SB2', 100)}` });
        assert.deepEqual([added(result), left(result)], [['SB Down 42', 'SB Up 13'], [['POSITION', 'SB', 1, [BEEPER, OSD_ALT_1], 8, 'INPUT_HOLD']]]);
    });
    test('a position on the edge of a range, only for the modes of that edge', () => {
        // SB middle = 1500
        const result = own({ 8: 'SB' }, [range(BEEPER, 8, 1500, 2100), range(TURN_ASSIST, 8, 1250, 2100)], { linkChannels: 16 });
        assert.deepEqual([added(result), left(result)], [['SB Down 13+35', 'SB Mid 35'], [['POSITION', 'SB', 1, [BEEPER], 8, 'EDGE']]]);
    });
    test('a pulse the FC does not accept', () => {
        // limits +-150 %: 1536 -> CRSF 1984 (its limit) -> 2120 us, above 2115; down to CRSF 0 = 881, below 885
        const result = own({ 8: 'SB' }, [range(BEEPER, 8, 1400, 2150)], { linkChannels: 16, tail: 'extendedLimits: 1\nlimitData:\n   7:\n      min: -500\n      max: 500\n' });
        assert.deepEqual([added(result), left(result)], [['SB Mid 13'], [['POSITION', 'SB', 0, [BEEPER], 8, 'PULSE'], ['POSITION', 'SB', 2, [BEEPER], 8, 'PULSE']]]);
    });
    test('the fixed place itself', () => {
        const result = load({ modelText: model(CORE), linkChannels: 16, fc: { ranges: [down(ARM, 5), range(ANGLE, 6, 1000, 1250), down(MANUAL, 6), range(NAV_RTH, 7, 1500, 2100)] } });
        // SA Up 989 (+-5) is off in INAV, but not in every way the link codes it: only with 12 channels; SD middle 1500
        assert.deepEqual(left(result), [['CORE_OPEN', 'SD', 1, [NAV_RTH], 7, 'EDGE'], ['CORE_NONE', null, null, [ANGLE], 6, null]]);
        const twelve = load({ modelText: model(CORE), fc: { ranges: [down(ARM, 5), range(ANGLE, 6, 1000, 1250), down(MANUAL, 6), down(NAV_RTH, 7)] } });
        assert.deepEqual(left(twelve), [['CORE_OPEN', 'SA', 0, [ANGLE], 6, 'EDGE']]);
    });
});

describe('the radio is not the template', () => {
    test('another switch type: nothing of that switch, core or not', () => {
        const result = own({ 8: 'SB', 9: 'SE' }, [down(BEEPER, 8), up(OSD_ALT_1, 8), down(BLACKBOX, 9)], { radioText: radioYml('horus', { SB: '2POS', SF: '3POS' }) });
        assert.deepEqual(added(result), ['SE Down 26']);
        assert.deepEqual(result.skipped.map((e) => [e.code, e.sw, e.pos, e.ids, e.reason, e.detail]), [
            ['CORE_OPEN', 'SF', null, [ARM], 'TEMPLATE_TYPE', 'SF'], ['SWITCH_TYPE', 'SB', null, [BEEPER, OSD_ALT_1], 'TEMPLATE_TYPE', 'SB'],
        ]);
        // same number of positions, but it does not hold them
        assert.deepEqual(left(own({}, [], { radioText: radioYml('horus', { SF: 'TOGGLE' }) })), [['CORE_OPEN', 'SF', null, [ARM], 5, 'TEMPLATE_TYPE']]);
    });
    test('a switch the template does not have', () => {
        const result = own({ 8: 'SI' }, [down(BEEPER, 8)], { radioText: `${radioYml('horus')}   SI:\n      type: 2POS\n` });
        assert.deepEqual(left(result), [['NOT_IN_WIZARD', 'SI', 1, [BEEPER], 8, null]]);
    });
    test('a preset on a radio with another switch type is no preset', () => {
        const { yaml, ranges } = presetWizard('flightNav')('horus');
        const run = (change) => load({ modelText: yaml, radioText: radioYml('horus', change), fc: { ranges } }).model;
        assert.deepEqual([run({}), run({ SH: '2POS' }), run({ SG: '2POS' })], ['flightNav', 'assignment', 'flightNav']);
    });
});

describe('a preset only when it is one', () => {
    const { yaml, ranges } = presetWizard('maidenTuning')('horus');
    const run = (modelText, fc = {}, options = {}) => load({ modelText, ...options, fc: { ranges, ...fc } });
    test('other channel numbers, same behaviour: still the preset', () => {
        const moved = presetWizard('maidenTuning', { reservedChannels: [8, 9] })('horus');
        assert.notDeepEqual(moved.ranges, ranges);
        assert.equal(run(moved.yaml, { ranges: moved.ranges }).model, 'maidenTuning');
    });
    test('one switch or one range apart: not the preset', () => {
        assert.equal(run(yaml).model, 'maidenTuning');
        assert.equal(yaml.split('"SE0"').length, 2);
        assert.equal(run(yaml.replace('"SE0"', '"SE2"')).model, 'assignment');
        // with AND only where a mode has several ranges
        const [launch] = ranges.filter((r) => r.id === NAV_LAUNCH);
        const split = ranges.filter((r) => r !== launch).concat([[launch.range.start, 1500], [1500, launch.range.end]].map(([a, b]) => range(NAV_LAUNCH, 7, a, b)));
        assert.equal(run(yaml, { rangeLogic: 'AND' }).model, 'maidenTuning');
        assert.equal(run(yaml, { rangeLogic: 'AND', ranges: split }).model, 'assignment');
        assert.equal(run(yaml, {}, { presets: [] }).model, 'assignment');
        assert.equal(run(yaml, {}, { presets: [{ preset: 'maidenTuning', wizard: (t) => ({ ...presetWizard('maidenTuning')(t), hasErrors: true }) }] }).model, 'assignment');
    });
    describe('the flight controller does not have all of it', () => {
        const NAV = [NAV_RTH, NAV_POSHOLD, NAV_CRUISE, NAV_WP, NAV_LAUNCH, NAV_ALTHOLD, BOX.NAV_COURSE_HOLD, BOX.GCS_NAV];
        const missing = (result) => [result.model, result.knobs, result.skipped.map((e) => [e.code, e.ids.slice().sort((a, b) => a - b)])];
        for (const transmitter of Object.keys(TEMPLATES)) {
            for (const preset of PRESETS) {
                test(`${transmitter}, ${preset}: no NAV range stored, and each mode missing alone`, () => {
                    const model = presetWizard(preset)(transmitter);
                    const at = (stored) => missing(load({ modelText: model.yaml, radioText: radioYml(transmitter), fc: { ranges: stored } }));
                    const ids = [...new Set(model.ranges.map((r) => r.id))].sort((a, b) => a - b);
                    const nav = ids.filter((id) => NAV.includes(id));
                    assert.equal(nav.length > 1, true);
                    assert.deepEqual(at(model.ranges.filter((r) => !nav.includes(r.id))), [preset, {}, [['PRESET_MISSING', nav]]]);
                    ids.forEach((id) => assert.deepEqual(at(model.ranges.filter((r) => r.id !== id)), [preset, {}, [['PRESET_MISSING', [id]]]], String(id)));
                });
            }
        }
        test('a mode stored for some of its positions only', () => {
            // ANGLE on CH6 1350-2100, over the levels of POSHOLD 1500-1650, LAUNCH 1650-1875 and RTH 1875-2100
            const model = presetWizard('flightNav')('horus');
            assert.deepEqual(model.ranges.filter((r) => r.id === ANGLE), [range(ANGLE, 6, 1350, 2100)]);
            const at = (...stored) => missing(load({ modelText: model.yaml, fc: { ranges: model.ranges.filter((r) => r.id !== ANGLE).concat(stored) } }));
            assert.deepEqual(at(range(ANGLE, 6, 1350, 1650), range(ANGLE, 6, 1650, 2100)), ['flightNav', {}, []]);
            assert.deepEqual(at(range(ANGLE, 6, 1350, 1650)), ['flightNav', {}, [['PRESET_MISSING', [ANGLE]]]]);
            assert.deepEqual(at(range(ANGLE, 6, 1650, 2100)), ['flightNav', {}, [['PRESET_MISSING', [ANGLE]]]]);
            assert.equal(at(range(ANGLE, 6, 900, 2100))[0], 'assignment');          // with MANUAL as well
        });
        test('a range that contradicts: not the preset', () => {
            const without = ranges.filter((r) => r.id !== NAV_LAUNCH && r.id !== NAV_RTH);
            assert.equal(run(yaml, { ranges: without }).model, 'maidenTuning');
            // launch while armed; on a level no position reaches; RTH at ARM
            for (const wrong of [down(NAV_LAUNCH, 5), range(NAV_LAUNCH, 5, 1300, 1400), down(NAV_RTH, 5)]) {
                assert.equal(run(yaml, { ranges: without.concat(wrong) }).model, 'assignment', JSON.stringify(wrong));
            }
        });
        test('the model must be the preset where the flight controller is silent', () => {
            // SE0 switches the launch: with its range missing only the preset's own one shows the difference
            const without = ranges.filter((r) => r.id !== NAV_LAUNCH);
            assert.equal(run(yaml, { ranges: without }).model, 'maidenTuning');
            assert.equal(run(yaml.replace('"SE0"', '"SE2"'), { ranges: without }).model, 'assignment');
        });
        test('on other channels, with a knob', () => {
            const options = { knobs: { S2: { steps: [null, BEEPER] } }, reservedChannels: [8, 9] };     // S1: the preset's OSD
            const moved = presetWizard('flightNav', options)('horus');
            const nav = [...new Set(moved.ranges.map((r) => r.id))].filter((id) => NAV.includes(id)).sort((a, b) => a - b);
            const result = load({ modelText: moved.yaml, linkChannels: 16, fc: { ranges: moved.ranges.filter((r) => !nav.includes(r.id)) } });
            assert.deepEqual(missing(result), ['flightNav', options.knobs, [['PRESET_MISSING', nav]]]);
        });
        test('a mode the preset does not have: reported, still the preset', () => {
            const more = (extra, fc = {}) => { const result = run(yaml, { ranges: ranges.concat(extra), ...fc }); return [result.model, left(result)]; };
            const { FLAPERON } = BOX;
            // on the place of ARM as anywhere else (no core lock)
            assert.deepEqual(more(range(FLAPERON, 5, 1700, 2100)), ['maidenTuning', [['PRESET_EXTRA', 'SF', 1, [FLAPERON], 5, null]]]);
            assert.deepEqual(more(range(FLAPERON, 5, 900, 1250)), ['maidenTuning', [['PRESET_EXTRA', 'SF', 0, [FLAPERON], 5, null]]]);
            // several ranges at once are asked for only with that mode
            assert.deepEqual(more([range(FLAPERON, 5, 900, 1250), range(FLAPERON, 5, 1700, 2100)], { rangeLogic: 'AND' }), ['maidenTuning', [['CHANNEL', null, null, [FLAPERON], 5, 'RANGE_LOGIC']]]);
            // both at once
            const both = run(yaml, { ranges: ranges.filter((r) => r.id !== NAV_RTH).concat(range(FLAPERON, 5, 1700, 2100)) });
            assert.deepEqual([both.model, left(both)], ['maidenTuning', [['PRESET_EXTRA', 'SF', 1, [FLAPERON], 5, null], ['PRESET_MISSING', null, null, [NAV_RTH], null, null]]]);
        });
        test('an empty flight controller stays blocked', () => {
            const empty = ranges.map((r) => ({ ...r, range: { start: 900, end: 900 } }));
            assert.deepEqual([[], null, empty].map((stored) => run(yaml, { ranges: stored }).code), ['FC_UNREAD', 'FC_UNREAD', 'NO_MODES']);
        });
    });
    test('a knob that gives RTH as well: not the preset', () => {
        assert.equal(run(yaml.replace('limitData:', ' -\r\n   destCh: 9\r\n   srcRaw: P1\r\n   weight: 100\r\nlimitData:'), { ranges: ranges.concat(down(NAV_RTH, 10)) }).model, 'assignment');
    });
    test('read without presets: what hangs on one switch alone', () => {
        // CH6 (with RTH and LAUNCH): RTH over MANUAL over LAUNCH over POSHOLD over SA; only RTH itself is clear, ANGLE
        // and LAUNCH hang on SA, SE and SD, MANUAL on SA and SD; ARM has its own channel; CH7: SC and SG, both off at SD Up
        const result = run(yaml, {}, { presets: [] });
        // S1: the preset's OSD knob, five steps (OSD OFF, none, ALT1-3) as the Custom model's knob
        assert.deepEqual(added(result), ['S1 1 19', 'S1 3 42', 'S1 4 43', 'S1 5 44']);
        assert.deepEqual(result.skipped.map((e) => [e.code, e.ids, e.detail]), [
            ['CORE_COMBINED', [ANGLE], 'SA + SD + SE'], ['CORE_COMBINED', [MANUAL], 'SA + SD'], ['COMBINED', [NAV_POSHOLD, NAV_LAUNCH], 'SA + SD + SE'],
            ['COMBINED', [BOX.AUTO_LEVEL_TRIM, BOX.AUTO_TUNE], 'SC + SD'], ['COMBINED', [BOX.SERVO_AUTOTRIM], 'SG + SD'],
        ]);
    });
});

describe('the button chain, the in-flight tuning and the OSD knob of a preset', () => {
    // As the tab writes it once the FC's arming settings are read: with the stick commands
    const ARMING = { airplane: true, motorStop: true, autoArm: false };
    for (const transmitter of Object.keys(TEMPLATES)) {
        for (const preset of PRESETS) {
            test(`${transmitter}, ${preset} with the stick commands is the preset`, () => {
                const result = loadGenerated(transmitter, { preset, arming: ARMING });
                assert.deepEqual([result.state, result.model, result.knobs, result.skipped], ['done', preset, {}, []]);
            });
        }
    }
    const horus = (preset) => presetModel({ ...COMMON, transmitter: 'horus', preset, arming: ARMING }).edgetx;
    test('the OSD layouts in other steps of S1: not the preset', () => {
        const { yaml, fcRanges } = horus('flightNav');
        // OSD ALT 1 and ALT 3 change places on the knob (thresholds 20 % and 60 %)
        const swapped = yaml.replace('def: "P1,20"', 'def: "P1,X"').replace('def: "P1,60"', 'def: "P1,20"').replace('def: "P1,X"', 'def: "P1,60"');
        assert.notEqual(swapped, yaml);
        assert.equal(load({ modelText: yaml, fc: { ranges: fcRanges } }).model, 'flightNav');
        assert.notEqual(load({ modelText: swapped, fc: { ranges: fcRanges } }).model, 'flightNav');
    });
    test('the parameter variable used another way: not taken as "none chosen", not the preset', () => {
        const { yaml, fcRanges } = horus('maidenTuning');
        const other = yaml.replace(/(def: "L\d+),TrimThrUp"/, '$1,TrimEleUp"');
        assert.notEqual(other, yaml);
        assert.equal(load({ modelText: yaml, fc: { ranges: fcRanges } }).model, 'maidenTuning');
        assert.notEqual(load({ modelText: other, fc: { ranges: fcRanges } }).model, 'maidenTuning');
    });
});

describe('knobs and sliders', () => {
    const knob = (what, ranges, options = {}) => own({ 8: what }, ranges, { linkChannels: 16, ...options });
    test('a plain knob over two ranges: equal steps, borders within 2.5 % of the travel', () => {
        // 1250 us = CRSF 591 = -501 = -49 %, 1750 us = 49 %: four steps, border at 50 %
        assert.deepEqual(knob('P1', [up(OSD_ALT_1, 8), down(OSD_ALT_2, 8)]).knobs, { S1: { steps: [OSD_ALT_1, null, null, OSD_ALT_2] } });
        // 1500 us: two steps. 1325, 1675 us = -34 %, 34 %: three
        assert.deepEqual(knob('SL2', [range(BEEPER, 8, 1500, 2100)]).knobs, { RS: { steps: [null, BEEPER] } });
        assert.deepEqual(knob('P3', [range(OSD_ALT_1, 8, 900, 1325), range(BEEPER, 8, 1325, 1675)]).knobs, { S2: { steps: [OSD_ALT_1, BEEPER, null] } });
        // inverted
        assert.deepEqual(knob(mix(8, 'P1', '', -100), [up(OSD_ALT_1, 8), down(OSD_ALT_2, 8)]).knobs, { S1: { steps: [OSD_ALT_2, null, null, OSD_ALT_1] } });
    });
    test('how far beside a border: 52 of the 2049 positions, 103 where only the switch modes disagree', () => {
        // 1525 us = CRSF 1031 = 48, 1535 us = CRSF 1047 = 68
        assert.deepEqual(knob('P1', [range(BEEPER, 8, 1525, 2100)]).knobs, { S1: { steps: [null, BEEPER] } });
        assert.deepEqual(left(knob('P1', [range(BEEPER, 8, 1535, 2100)])), [['KNOB_STEPS', 'S1', null, [BEEPER], 8, null]]);
        // Hybrid sends exactly 1500 in its whole centre step, about -82 to 82
        assert.deepEqual(knob('P1', [range(BEEPER, 8, 1500, 2100)], { linkChannels: 12 }).knobs, { S1: { steps: [null, BEEPER] } });
    });
    test('other borders are no steps of the wizard', () => {
        // 1100 us = -78 %, 1400 us = -20 % (five steps: -60, -20); 1550 us = 10 %, in the middle between 0 and 20
        for (const r of [range(BEEPER, 8, 900, 1100), range(BEEPER, 8, 1100, 1400), range(BEEPER, 8, 1550, 2100)]) {
            const result = knob('P1', [r]);
            assert.deepEqual([result.knobs, left(result)], [{}, [['KNOB_STEPS', 'S1', null, [BEEPER], 8, null]]]);
        }
        // ExpressLRS Hybrid puts the border between its first two steps, -65 %, the others at -49 %
        assert.deepEqual(left(knob('P1', [up(BEEPER, 8)], { linkChannels: 12 })), [['KNOB_STEPS', 'S1', null, [BEEPER], 8, null]]);
    });
    // three levels of P1, cut at -33 and 33 %
    const levels = (a, b, c) => [mix(8, 'MAX', '', a) + repl(8, b, 'L1') + repl(8, c, 'L2'), 'logicalSw:\n   0:\n      func: FUNC_VPOS\n      def: "P1,-33"\n   1:\n      func: FUNC_VPOS\n      def: "P1,33"\n'];
    const stepped = (list, ranges) => { const [what, tail] = levels(...list); return knob(what, ranges, { tail }); };
    test('a step on the edge of a range: that step is open, the others stay', () => {
        // middle 0 % = 1500 us
        const result = stepped([-100, 0, 100], [up(OSD_ALT_1, 8), range(BEEPER, 8, 1500, 2100)]);
        assert.deepEqual([result.knobs, left(result)], [{ S1: { steps: [OSD_ALT_1, null, BEEPER] } }, [['POSITION', 'S1', 1, [BEEPER], 8, 'EDGE']]]);
    });
    test('a knob that stands on an edge beside a border is no passage', () => {
        // 0 % for P1 from -3 to 2 %: 989, 1500, 2012
        const tail = 'logicalSw:\n   0:\n      func: FUNC_VPOS\n      def: "P1,-3"\n   1:\n      func: FUNC_VPOS\n      def: "P1,2"\n';
        const lines = mix(8, 'MAX', '', -100) + repl(8, 0, 'L1') + repl(8, 100, 'L2');
        const result = knob(lines, [range(BEEPER, 8, 1500, 2100)], { tail });
        assert.deepEqual([result.knobs, left(result)], [{}, [['KNOB_STEPS', 'S1', null, [BEEPER], 8, 'EDGE']]]);
        // clear on both sides of that stop: two steps
        assert.deepEqual(knob(lines, [range(BEEPER, 8, 1600, 2100)], { tail }).knobs, { S1: { steps: [null, BEEPER] } });
    });
    test('several modes in one step, modes that never sit on a knob', () => {
        const result = stepped([-100, 0, 100], [up(OSD_ALT_1, 8), down(BEEPER, 8), down(BLACKBOX, 8), mid(MANUAL, 8), mid(OSD_ALT_2, 8)]);
        assert.deepEqual([result.knobs, left(result)], [{ S1: { steps: [OSD_ALT_1, OSD_ALT_2, null] } }, [
            ['KNOB_MODE', 'S1', null, [MANUAL], 8, null], ['KNOB_MULTI', 'S1', 2, [BEEPER, BLACKBOX], 8, null],
        ]]);
    });
    test('a knob the wizard does not offer; 6POS set up as a plain knob', () => {
        const result = knob('EXT1', [down(BEEPER, 8)]);
        assert.deepEqual([result.knobs, left(result)], [{}, [['NOT_IN_WIZARD', 'EXT1', null, [BEEPER], 8, null]]]);
        const plain = knob('P2', [down(BEEPER, 8)], { radioText: `${radioYml('horus')}potsConfig:\n   P2:\n      type: with_detent\n` });
        assert.deepEqual([plain.knobs, plain.overrides, left(plain)], [{}, {}, [['SWITCH_TYPE', '6POS', null, [BEEPER], 8, 'TEMPLATE_TYPE']]]);
    });
    test('stepless on a servo channel: only plain, only one per knob, only where a servo is', () => {
        const servo = (channels, servoChannels, options = {}) => { const r = own(channels, options.ranges || [], { servoChannels, ...options }); return [r.knobs, left(r)]; };
        assert.deepEqual(servo({ 8: 'P1', 9: 'SL1' }, [8, 9]), [{ S1: { channel: 8 }, LS: { channel: 9 } }, []]);
        assert.deepEqual(servo({ 8: 'P1' }, []), [{}, []]);
        assert.deepEqual(servo({ 8: mix(8, 'P1', '', 80) }, [8]), [{}, [['KNOB_TRAVEL', 'S1', null, [], 8, null]]]);
        assert.deepEqual(servo({ 8: mix(8, 'P1', '', -100) }, [8]), [{}, [['KNOB_TRAVEL', 'S1', null, [], 8, null]]]);
        assert.deepEqual(servo({ 8: 'P1', 9: 'P1' }, [8, 9]), [{ S1: { channel: 8 } }, [['SERVO_CHANNEL', null, null, [], 9, null]]]);
        assert.deepEqual(servo({ 8: 'P1', 9: 'P1' }, [8], { linkChannels: 16, ranges: [range(BEEPER, 9, 1500, 2100)] }), [{ S1: { steps: [null, BEEPER] } }, [['SERVO_CHANNEL', null, null, [], 8, null]]]);
        // a mode the knob cannot take over sits on the same channel; a channel the link does not carry
        assert.deepEqual(servo({ 8: 'P1' }, [8], { linkChannels: 16, ranges: [range(BEEPER, 8, 900, 1100)] }), [{}, [['KNOB_STEPS', 'S1', null, [BEEPER], 8, null], ['SERVO_CHANNEL', null, null, [], 8, null]]]);
        assert.deepEqual(servo({ 14: 'P1' }, [14]), [{}, []]);
        assert.deepEqual(servo({ 14: 'P1' }, [14], { linkChannels: 16 }), [{ S1: { channel: 14 } }, []]);
    });
    test('a switch on a servo channel, a channel a logic condition reads: kept without a mode, else lost and said', () => {
        const condition = { enabled: 1, activatorId: -1, operation: 2, operandAType: 1, operandAValue: 10, operandBType: 0, operandBValue: 1700, flags: 0 };
        const result = own({ 9: 'SB', 10: 'SC', 11: 'SE', 12: 'T1' }, [], { servoChannels: [9, 12], fc: { conditions: [condition] } });
        assert.deepEqual(result.skipped.map((e) => [e.code, e.channel, e.reason, e.detail]), [
            ['SERVO_CHANNEL', 12, 'TRIM', 'T1'],
        ]);
        assert.deepEqual([result.channels.SB, result.channels.SC], [9, 10]);
        // half the travel is not what the wizard sends: lost
        assert.deepEqual(own({ 9: mix(9, 'SB', '', 50) }, [], { servoChannels: [9] }).skipped.map((e) => [e.code, e.channel, e.detail]), [['SERVO_CHANNEL', 9, 'SB']]);
        // the wizard's model gives that switch the next free channel (CH9): CH8 keeps only the servo, so said
        assert.deepEqual(own({ 8: 'SB' }, [down(BEEPER, 8)], { servoChannels: [8] }).skipped.map((e) => [e.code, e.channel]), [['SERVO_CHANNEL', 8]]);
        // a channel that no servo reads: the wizard's model gives it the same switch again, nothing is lost
        assert.deepEqual(own({ 8: 'SB' }, [down(BEEPER, 8)], { servoChannels: [9] }).skipped.map((e) => [e.code, e.channel]), []);
    });
});

describe('counter-check', () => {
    const ranges = CORE_RANGES.concat(down(BEEPER, 8), up(OSD_ALT_1, 9), range(OSD_ALT_2, 10, 1500, 2100));
    const { actual } = cardSystem({
        card: readCard(model({ ...CORE, 8: 'SB', 9: 'SC', 10: 'P1' }), radioYml('horus')), ranges, linkChannels: 16, fc: { rangeLogic: 'OR', conditions: [] },
    });
    // wanted holds the core where the card has it (loadRadioModel() traces it like any mode)
    const RIGHT = { ...CORE_WANTED, SB: { 2: [BEEPER] }, SC: { 0: [OSD_ALT_1] } };
    const KNOB = { S1: { steps: [null, OSD_ALT_2] } };
    const confirm = (wanted, knobs = KNOB, more = {}) => confirmAssignment({
        actual, templateId: 'horus', wanted, knobs, linkChannels: 16, servoChannels: [], conditionChannels: [], ignored: [], reported: [], ...more,
    });
    const removed = (result) => result.removed.map((e) => [e.code, e.sw, e.pos, e.ids]);

    test('the right assignment stays', () => {
        const result = confirm(RIGHT);
        assert.deepEqual([result.removed, result.setup.stage, result.setup.overrides, result.setup.knobs], [[], 'none', { SB: { 2: BEEPER }, SC: { 0: OSD_ALT_1 } }, KNOB]);
    });
    test('a wrong position goes out, the right ones stay', () => {
        const result = confirm({ ...CORE_WANTED, SB: { 1: [BEEPER], 2: [BEEPER] }, SC: { 0: [OSD_ALT_1] }, SG: { 0: [OSD_ALT_1] } });
        assert.deepEqual(removed(result), [['CHECK', 'SG', 0, [OSD_ALT_1]], ['CHECK', 'SB', 1, [BEEPER]]].sort((a, b) => (result.removed[0].sw === a[1] ? -1 : 1)));
        assert.deepEqual(result.setup.overrides, { SB: { 2: BEEPER }, SC: { 0: OSD_ALT_1 } });
    });
    test('a mode that is missing or does not exist on the card', () => {
        assert.deepEqual(removed(confirm({ ...CORE_WANTED, SB: { 2: [BEEPER] } })), [['CHECK', null, null, [OSD_ALT_1]]]);
        assert.deepEqual(removed(confirm({ ...CORE_WANTED, SB: { 2: [BEEPER] } }, KNOB, { reported: [OSD_ALT_1] })), []);
        const result = confirm({ ...RIGHT, SH: { 1: [BLACKBOX] } });
        assert.deepEqual([removed(result), result.setup.overrides.SH], [[['CHECK', 'SH', 1, [BLACKBOX]]], undefined]);
    });
    test('a wrong step of a knob', () => {
        const result = confirm(RIGHT, { S1: { steps: [null, OSD_ALT_2, OSD_ALT_2] } });
        // from -33 % on, the card from 0 on: step 2 is wrong
        assert.deepEqual([removed(result)[0], result.setup.knobs], [['CHECK', 'S1', 1, [OSD_ALT_2]], { S1: { steps: [null, null, OSD_ALT_2] } }]);
        assert.deepEqual(confirm(RIGHT, { S1: { steps: [OSD_ALT_2, null] } }).setup.knobs, {});
    });
    test('a stepless knob that moves its channel another way on the card, or not at all', () => {
        // CH10 is S1 on the card: right. CH11 is not fed. S2 does not move CH10
        assert.deepEqual(confirm(RIGHT, { S1: { channel: 10 } }, { servoChannels: [10], reported: [OSD_ALT_2] }).setup.knobs, { S1: { channel: 10 } });
        for (const [knobs, servoChannels] of [[{ S1: { channel: 11 } }, [11]], [{ S2: { channel: 10 } }, [10]]]) {
            const result = confirm(RIGHT, knobs, { servoChannels, reported: [OSD_ALT_2] });
            assert.deepEqual([removed(result), result.setup.knobs], [[['CHECK', Object.keys(knobs)[0], null, []]], {}]);
        }
    });
    test('the core: where the card has it, or kept on the proposal\'s place when that is not known', () => {
        const moved = cardSystem({ card: readCard(model({ ...CORE, 5: 'SH' }), radioYml('horus')), ranges: CORE_RANGES, linkChannels: 16, fc: { rangeLogic: 'OR', conditions: [] } });
        const others = { SA: CORE_WANTED.SA, SD: CORE_WANTED.SD };
        // ARM where the card has it: nothing to object, SF Down set free
        const there = confirm({ ...others, SH: { 1: [ARM] } }, {}, { actual: moved.actual });
        assert.deepEqual([removed(there), there.setup.overrides], [[], { SF: { 1: null }, SH: { 1: ARM } }]);
        // kept on the proposal's place (its place on the card not known): said once, then left alone
        assert.deepEqual(removed(confirm(others, {}, { actual: moved.actual, keep: [ARM] })), [['CORE_OPEN', 'SF', 1, [ARM]]]);
        assert.deepEqual(removed(confirm(others, {}, { actual: moved.actual, keep: [ARM], ignored: [ARM] })), []);
        // put on SF where the card does not have it (and the card arms where the wizard does not): plain CHECKs, it goes
        const wrong = confirm({ ...others, SF: { 1: [ARM] } }, {}, { actual: moved.actual });
        assert.deepEqual([removed(wrong), wrong.setup.overrides.SF], [[['CHECK', 'SF', 1, [ARM]], ['CHECK', null, null, [ARM]]], { 1: null }]);
    });
    test('the errors themselves', () => {
        const setup = { templateId: 'horus', servoChannels: [], conditionChannels: [], knobs: KNOB };
        assert.deepEqual(assignmentErrors({ actual, linkChannels: 16, setup: { ...setup, ...stageFor('horus', RIGHT) } }), []);
        assert.deepEqual(assignmentErrors({ actual, linkChannels: 16, setup: { ...setup, stage: 'none', overrides: { SB: { 0: BEEPER, 2: BEEPER }, SC: { 0: OSD_ALT_1 } } } }), [{ id: BEEPER, sw: 'SB', pos: 0, reason: null }]);
    });
});

test('stage with the fewest changes', () => {
    assert.deepEqual(stageFor('horus', CORE_WANTED), { stage: 'none', overrides: {}, changes: 0 });
    // proving: SC AUTO LEVEL TRIM / AUTO TUNE, SD Up POSHOLD, SE LAUNCH, SG SERVO AUTOTRIM
    const wanted = { ...CORE_WANTED, SC: { 0: [BOX.AUTO_LEVEL_TRIM], 2: [BEEPER] }, SD: { ...CORE_WANTED.SD, 0: [NAV_POSHOLD] },
        SE: { 0: [NAV_LAUNCH] }, SG: { 0: [BOX.SERVO_AUTOTRIM] } };
    assert.deepEqual(stageFor('horus', wanted), { stage: 'proving', overrides: { SC: { 2: BEEPER } }, changes: 1 });
    // two changes with none, three with proving (SC and SD Up set free): none
    assert.deepEqual(stageFor('horus', { ...CORE_WANTED, SE: { 0: [NAV_LAUNCH] }, SG: { 0: [BOX.SERVO_AUTOTRIM] } }),
        { stage: 'none', overrides: { SE: { 0: NAV_LAUNCH }, SG: { 0: BOX.SERVO_AUTOTRIM } }, changes: 2 });
    // the core's cells as any other: another mode on ARM's place
    assert.deepEqual(stageFor('horus', { ...CORE_WANTED, SF: { 1: [BEEPER] } }).overrides, { SF: { 1: BEEPER } });
    // nothing wanted: the proposal set free, SA's ACRO with it (no mode of SA left beside it)
    assert.deepEqual(stageFor('horus', {}), { stage: 'none', overrides: { SF: { 1: null }, SA: { 0: null, 1: null, 2: null }, SD: { 2: null } }, changes: 5 });
    // kept: the proposal's places stay for those modes
    assert.deepEqual(stageFor('horus', {}, { keep: [ARM, ANGLE, MANUAL, NAV_RTH] }), { stage: 'none', overrides: {}, changes: 0 });
    assert.deepEqual(stageFor('horus', { SA: CORE_WANTED.SA, SD: CORE_WANTED.SD }, { keep: [ARM] }).overrides, {});
});

test('foreign and difficult files end quickly', () => {
    const sources = ['SB', 'SC', 'SE', 'SG', 'P1', 'P3'];
    const wide = Object.fromEntries([8, 9, 10, 11, 12].map((ch) => [ch, mix(ch, 'P1') + sources.slice(0, 4).map((s) => mix(ch, s)).join('')]));
    const start = performance.now();
    const result = own(wide, [8, 9, 10, 11, 12].map((ch) => down(BEEPER, ch)));
    assert.deepEqual([added(result), [...new Set(result.skipped.map((e) => e.reason))]], [[], ['TOO_COMPLEX']]);
    assert.equal(performance.now() - start < 5000, true);
});

test('parameters of the texts', () => {
    const params = (more) => skippedParams('horus', { sw: null, pos: null, ids: [], channel: null, reason: null, detail: '', ...more }, (ids) => ids.join(), (reason, detail) => `${reason} ${detail}`);
    assert.deepEqual(params({ sw: 'SH', pos: 1, ids: [ARM], channel: 5 }), ['0', 'SH Pressed', '5', '', 'SF Down']);
    assert.deepEqual(params({ ids: [MANUAL], channel: 6, detail: 'SA + SD' }), ['12', 'SA + SD', '6', '', 'SA Down']);
    assert.deepEqual(params({ ids: [NAV_RTH], channel: 7, reason: 'TRIM', detail: 'T1' }), ['10', 'CH7', '7', 'TRIM T1', 'SD Down']);
    assert.deepEqual(params({ sw: 'S1', pos: 1, ids: [BEEPER, BLACKBOX] }), ['13,26', 'S1 step 2', '', '', '']);
    assert.deepEqual(params({ sw: 'SF', ids: [ARM], reason: 'TEMPLATE_TYPE', detail: 'SF' }), ['0', 'SF', '', 'TEMPLATE_TYPE SF', 'SF Down']);
    // a switch only this radio has: its positions have no names
    assert.deepEqual(params({ sw: 'SI', pos: 1, ids: [BEEPER], channel: 8 }), ['13', 'SI 2', '8', '', '']);
    assert.deepEqual(params({}), ['', '', '', '', '']);
});

test('every code has its text, and no text is left over', () => {
    const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
    const source = readFileSync(new URL('../js/radioWizardLoad.js', import.meta.url), 'utf8');
    const quoted = [...source.matchAll(/'([A-Z][A-Z_]+)'/g)].map((m) => m[1]);
    const skipped = ['CORE_NONE', 'CORE_ALWAYS', 'CORE_COMBINED', 'CORE_OPEN', 'COMBINED', 'ALWAYS', 'NEVER', 'CHANNEL', 'POSITION', 'SWITCH_TYPE',
        'NOT_IN_WIZARD', 'MODE_UNKNOWN', 'KNOB_STEPS', 'KNOB_STEPS_FRSKY', 'KNOB_MODE', 'KNOB_MULTI', 'KNOB_TRAVEL', 'IDLE_CHANNEL', 'IDLE_REVERSED', 'SERVO_CHANNEL', 'LOGIC_CHANNEL', 'CHECK', 'PRESET_MISSING', 'PRESET_EXTRA'];
    const blocked = ['FC_UNREAD', 'NO_MODES', 'RADIO_UNREADABLE', 'MODEL_UNREADABLE', 'NO_TEMPLATE', 'MODEL_NOT_EVALUABLE', 'CHECK_FAILED'];
    const other = ['OR', 'PULSE', 'RANGE_LOGIC', 'TEMPLATE_TYPE', 'TOO_COMPLEX', 'CORE_', 'CUSTOM_SWITCH', 'RADIO_UNREADABLE', 'MODEL_UNREADABLE', 'MODEL_NOT_EVALUABLE'];
    assert.deepEqual(quoted.filter((code) => !skipped.concat(blocked, other).includes(code)), []);
    // FAILED is set by the dialog
    assert.deepEqual(Object.keys(messages).filter((key) => /^auxiliaryRadioLoad(Skipped|Blocked)_/.test(key)).sort(),
        [...skipped.map((code) => `auxiliaryRadioLoadSkipped_${code}`), ...blocked.concat('FAILED').map((code) => `auxiliaryRadioLoadBlocked_${code}`)].sort());
});

// A preset with the pilot's switch changes on the card: recognised when it is among the candidates the tab
// offers (the plain presets first, then those with the working changes and those of the saved preset models), with the
// changes of the candidate that matched
describe('a changed preset from the radio', () => {
    const CHANGES = { SE: { 0: NAV_POSHOLD } };
    const changed = (preset, changes) => ({ preset, changes, wizard: presetWizard(preset, { changes }) });

    // SC Up of the Pocket and the Boxer: NAV LAUNCH, after the launch POSHOLD (presets.js LEFT)
    for (const transmitter of ['pocket', 'boxer']) {
        test(`${transmitter} Maiden & Tuning: loaded with and without voice; a memory that is not the wizard's is not computed`, () => {
            for (const voice of [false, 'en']) {
                const { edgetx } = presetModel({ ...COMMON, servoChannels: [], transmitter, preset: 'maidenTuning', voice });
                const again = (modelText) => load({ modelText, radioText: radioYml(transmitter), fc: { ranges: edgetx.fcRanges } });
                const result = again(edgetx.yaml);
                assert.deepEqual([result.model, result.changes, result.skipped], ['maidenTuning', {}, []]);
                assert.deepEqual(result.taken.find((t) => t.sw === 'SC' && t.pos === 0).ids, [NAV_LAUNCH, NAV_POSHOLD]);
                const memory = /def: "!SC0,L\d+"\r\n {6}andsw: "L\d+"/;
                assert.match(edgetx.yaml, memory);
                // held by the ARM switch itself instead of the lock, and left at another position
                for (const [from, to] of [[/andsw: "L\d+"/, 'andsw: "SA2"'], [/!SC0/, '!SC1']]) {
                    const other = again(edgetx.yaml.replace(memory, (m) => m.replace(from, to)));
                    assert.notEqual(other.model, 'maidenTuning', String(from));
                }
            }
        });
    }

    test('GX12 with NAV LAUNCH and CRUISE on SE Up (memory beside ARM on the button pair): that preset with its changes', () => {
        const changes = { SE: { 0: [NAV_LAUNCH, NAV_CRUISE] } };
        const result = loadGenerated('gx12', { preset: 'maidenTuning', changes }, { presets: [...ALL_PRESETS, changed('maidenTuning', changes)] });
        assert.deepEqual([result.model, result.changes, result.skipped], ['maidenTuning', changes, []]);
    });

    test('among the candidates: that preset with its changes', () => {
        const result = loadGenerated('horus', { preset: 'maidenTuning', changes: CHANGES }, { presets: [...ALL_PRESETS, changed('maidenTuning', CHANGES)] });
        assert.deepEqual([result.state, result.model, result.changes, result.skipped], ['done', 'maidenTuning', CHANGES, []]);
        // what it shows as taken is the preset with the change (SE Up POSHOLD, no NAV LAUNCH)
        assert.equal(taken(result).includes(`SE Up ${NAV_POSHOLD}`), true);
        assert.equal(taken(result).some((t) => t.endsWith(` ${NAV_LAUNCH}`)), false);
    });

    test('the plain preset still loads as itself, with no changes, also with changed candidates offered', () => {
        const result = loadGenerated('horus', { preset: 'flightNav' }, { presets: [...ALL_PRESETS, changed('maidenTuning', CHANGES)] });
        assert.deepEqual([result.model, result.changes], ['flightNav', {}]);
    });

    test('not among the candidates (changed on another computer): the plain preset, and what differs is listed, never dropped silently', () => {
        // COURSE HOLD, which the plain preset does not have, in place of POSHOLD
        const result = loadGenerated('horus', { preset: 'flightNav', changes: { SD: { 0: BOX.NAV_COURSE_HOLD } } });
        assert.deepEqual([result.model, result.changes], ['flightNav', {}]);
        const codesOf = result.skipped.map((e) => [e.code, e.ids]);
        assert.deepEqual(codesOf.find(([code]) => code === 'PRESET_MISSING'), ['PRESET_MISSING', [NAV_POSHOLD]]);
        assert.equal(result.skipped.some((e) => e.ids.includes(BOX.NAV_COURSE_HOLD)), true);
    });
});

describe('own channels and the platform\'s proposal', () => {
    test('a switch on another channel than the automatic one: Custom with that channel as its own, not an error', () => {
        // SB alone on CH11; automatic it would be CH8 (the first after the core)
        const result = own({ 11: 'SB' }, [down(BEEPER, 11)]);
        assert.deepEqual([result.model, result.overrides, result.channels, left(result)], ['assignment', { SB: { 2: BEEPER } }, { SB: 11 }, []]);
        // ARM's switch on CH9: pinned, and SA / SD with it, as the automatic order would move them onto CH5 / CH6
        const armed = load({ modelText: model({ 9: 'SF', 6: 'SA', 7: 'SD' }), fc: { ranges: [down(ARM, 9), up(ANGLE, 6), down(MANUAL, 6), down(NAV_RTH, 7)] } });
        assert.deepEqual([armed.overrides, armed.channels, left(armed)], [{}, { SF: 9, SA: 6, SD: 7 }, []]);
        // into the store as it is: the setup of the card's transmitter gets them
        const state = { transmitter: 'horus', model: 'assignment', setup: normalizeWizardSetup({}), knobs: {}, customs: {} };
        assert.deepEqual(applyLoaded(state, result, 'x10').setup.channels.horus, { SB: 11 });
    });
    test('known answer: a model with ARM moved and a channel of its own comes back as it was made', () => {
        const overrides = { SB: { 2: BEEPER }, SF: { 1: null }, SH: { 1: ARM } };
        const result = loadGenerated('horus', { stage: 'none', overrides, pins: { SB: 11 } });
        assert.deepEqual([result.overrides, result.channels, result.skipped], [overrides, { SB: 11 }, []]);
    });
    test('a switch the card sends without a mode keeps its channel', () => {
        const result = own({ 8: 'SB', 11: 'SC' }, [down(BEEPER, 11)]);
        assert.deepEqual([result.overrides, result.channels, left(result)], [{ SC: { 2: BEEPER } }, { SB: 8, SC: 11 }, []]);
        assert.deepEqual(result.taken.filter((t) => t.sw === 'SB'), [{ sw: 'SB', pos: null, label: 'CH8', ids: [] }]);
        // known answer: made by the wizard, loaded again
        const back = loadGenerated('horus', { stage: 'none', pins: { SG: 12 } });
        assert.deepEqual([back.overrides, back.channels, back.skipped], [{}, { SG: 12 }, []]);
    });
    test('without a mode: reversed is taken over and said; what the wizard cannot give is said', () => {
        const idle = (channels, options) => { const r = own(channels, [], options); return [r.channels, left(r).map(([code, sw, , , channel]) => [code, sw, channel])]; };
        assert.deepEqual(idle({ 8: mix(8, 'SB', '', -100) }), [{ SB: 8 }, [['IDLE_REVERSED', 'SB', 8]]]);
        assert.deepEqual(idle({ 8: mix(8, 'SB', '', 50) }), [{}, [['IDLE_CHANNEL', 'SB', 8]]]);
        // SD has NAV RTH on CH7 already: one channel per switch
        assert.deepEqual(idle({ 8: 'SD' }), [{}, [['IDLE_CHANNEL', 'SD', 8]]]);
        // on a channel of a servo only just as the card has it, reversed would move the servo the other way; one the link does not carry says nothing
        assert.deepEqual(idle({ 8: 'SB' }, { servoChannels: [8] }), [{ SB: 8 }, []]);
        assert.deepEqual(idle({ 8: mix(8, 'SB', '', -100) }, { servoChannels: [8] }), [{}, [['SERVO_CHANNEL', null, 8]]]);
        // the FC has no ARM, the card its switch on CH9: ARM stays on the wizard's place and channel
        const noArm = load({ modelText: model({ 9: 'SF', 6: 'SA', 7: 'SD' }), fc: { ranges: [up(ANGLE, 6), down(MANUAL, 6), down(NAV_RTH, 7)] } });
        assert.deepEqual([noArm.channels, left(noArm).map(([code, , , ids]) => [code, ids])], [{}, [['CORE_NONE', [ARM]]]]);
        assert.deepEqual(idle({ 14: 'SB' }), [{}, []]);
    });
    test('no own channel onto a servo or logic channel, nor onto a channel two switches share', () => {
        // CH8 read by a servo: SB moves on (SERVO_CHANNEL says what CH8 loses), it does not keep CH8
        const servo = own({ 8: 'SB' }, [down(BEEPER, 8)], { servoChannels: [8] });
        assert.deepEqual([servo.channels, left(servo).map((e) => [e[0], e[4]])], [{}, [['SERVO_CHANNEL', 8]]]);
        // SB and SC mixed onto CH11: no channel of its own for either
        const shared = own({ 11: mix(11, 'SB') + mix(11, 'SC') }, [down(BEEPER, 11)]);
        assert.deepEqual(shared.channels, {});
    });
    test('the proposal of the FC\'s platform: a multirotor model loads without changes on the multirotor proposal', () => {
        // stabilisation Up ANGLE / Mid HORIZON / Down ACRO (profiles.js platformProfile()), no MANUAL on the FC
        const card = { modelText: model(CORE), fc: { ranges: [down(ARM, 5), up(ANGLE, 6), mid(HORIZON, 6), down(NAV_RTH, 7)] } };
        const mr = load({ ...card, profileOf: (id) => platformProfile(PROFILES[id], 'multirotor', null) });
        assert.deepEqual([mr.overrides, mr.channels, left(mr)], [{}, {}, []]);
        // on the fixed-wing proposal the same card is a change of SA Mid, and MANUAL (no range) stays on its place, said so
        const fw = load(card);
        assert.deepEqual([fw.overrides, left(fw)], [{ SA: { 1: HORIZON } }, [['CORE_NONE', null, null, [MANUAL], null, null]]]);
        // without NAV RTH on the FC the proposal has no RTH (core.RTH null): what the wizard makes for it comes back
        const noRth = platformProfile(PROFILES.horus, 'multirotor', [ARM, ANGLE, HORIZON]);
        const { view, edgetx } = assignmentModel({ ...COMMON, transmitter: 'horus', profile: noRth });
        const back = load({ modelText: edgetx.yaml, fc: { ranges: view.fcRanges }, profileOf: () => noRth });
        assert.deepEqual([back.overrides, back.channels, left(back)], [{}, {}, []]);
    });
});

describe('FrSky links', () => {
    test('a model of the wizard comes back over FrSky 16 channels as over ExpressLRS 16', () => {
        for (const transmitter of ['horus', 'gx12', 'pocket']) {
            const result = loadGenerated(transmitter, { stage: 'mission' }, { linkChannels: 'frsky16' });
            assert.deepEqual([result.state, result.model, result.overrides, result.knobs, result.skipped], ['done', 'assignment', stageCells(transmitter, 'mission'), {}, []], transmitter);
        }
    });
    test('stepless knobs only on channels the link carries', () => {
        const servo = (channels, servoChannels, linkChannels) => { const r = own(channels, [], { servoChannels, linkChannels }); return [r.knobs, left(r)]; };
        assert.deepEqual(servo({ 14: 'P1' }, [14], 'frsky8'), [{}, []]);
        assert.deepEqual(servo({ 14: 'P1' }, [14], 'frskyR9'), [{ S1: { channel: 14 } }, []]);
        assert.deepEqual(servo({ 16: 'P1' }, [16], 'frskyR9'), [{}, []]);
        assert.deepEqual(servo({ 16: 'P1' }, [16], 'frsky16'), [{ S1: { channel: 16 } }, []]);
    });
    test('KNOB_STEPS does not speak of ExpressLRS on a FrSky link', () => {
        assert.deepEqual([8, 12, 16, undefined, 'frsky8', 'frsky16', 'frskyR9'].map((link) => skippedKey('KNOB_STEPS', link)),
            ['KNOB_STEPS', 'KNOB_STEPS', 'KNOB_STEPS', 'KNOB_STEPS', 'KNOB_STEPS_FRSKY', 'KNOB_STEPS_FRSKY', 'KNOB_STEPS_FRSKY']);
        assert.deepEqual(['POSITION', 'CORE_OPEN'].map((code) => skippedKey(code, 'frsky8')), ['POSITION', 'CORE_OPEN']);
        const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
        assert.doesNotMatch(messages.auxiliaryRadioLoadSkipped_KNOB_STEPS_FRSKY.message, /ExpressLRS|ELRS/);
    });
});

// showRadioWizardLoadPreview() of the tab. An element here takes text only: html() or markup made from the card's texts fails
test('the preview of the tab: names from the card only as text, the KNOB_STEPS text of the link shown', () => {
    const EVIL = '<img src=x onerror=alert(1)>';
    const preview = (link, loaded) => {
        const texts = [];
        const element = () => { const el = { text: (t) => { texts.push(t); return el; }, append: () => el, appendTo: () => el }; return el; };
        const $ = (markup) => { assert.ok(!markup.includes('img'), markup); return element(); };
        evaluate([tabSource('showRadioWizardLoadPreview')], {
            $, radioForBoard: () => null, radioWizardState: {}, wizardModelPreset: () => null, skippedParams, skippedKey, radioWizardLink: { id: link },
            radioWizardPlainMessage: (key, params = []) => [key, ...params].join(' '), radioWizardModeName: String, ACRO: 'ACRO',
        }, 'showRadioWizardLoadPreview')({}, loaded, 'x10');
        return texts;
    };
    const entry = { code: 'KNOB_STEPS', sw: EVIL, pos: null, ids: [], channel: 8, reason: null, detail: EVIL };
    const loaded = { state: 'done', templateId: 'horus', model: 'assignment', name: EVIL, taken: [{ sw: EVIL, pos: 0, label: EVIL, ids: [] }], skipped: [entry] };
    const shown = preview('frsky8', loaded);
    assert.deepEqual(shown.slice(0, 3), [`auxiliaryRadioLoadCustom ${EVIL}`, EVIL, `${EVIL} ACRO`]);
    assert.ok(shown.at(-1).startsWith('auxiliaryRadioLoadSkipped_KNOB_STEPS_FRSKY '));
    assert.ok(preview(12, loaded).at(-1).startsWith('auxiliaryRadioLoadSkipped_KNOB_STEPS '));
    assert.deepEqual(preview(12, { state: 'blocked', code: 'NO_TEMPLATE', detail: EVIL }), [`auxiliaryRadioLoadBlocked_NO_TEMPLATE ${EVIL}`]);
});

// The radio written with one choice of "Permanently enable Launch Mode" and "Continuously trim servos", the FC with another
describe('a preset loads as this preset, whatever launch mode and servo trim were set to when it was written', () => {
    const settings = offeredVariants(MODES.map((m) => m.id));
    for (const transmitter of Object.keys(TEMPLATES)) {
        for (const preset of PRESETS) {
            test(`${transmitter} ${preset}`, () => {
                for (const now of settings) {
                    const presets = PRESETS.flatMap((p) => offeredVariants(now).map((knownIds) => ({ preset: p, wizard: presetWizard(p, { knownIds }) })));
                    for (const written of settings) {
                        const result = loadGenerated(transmitter, { preset, knownIds: written }, { presets });
                        assert.deepEqual([result.state, result.model], ['done', preset], `${settings.indexOf(written)} -> ${settings.indexOf(now)}`);
                    }
                }
            });
        }
    }
});
