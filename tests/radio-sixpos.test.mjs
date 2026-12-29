/**
 * 6POS of the Horus template: the knob with six detents of the X10, the six buttons of the TX16S; EdgeTX type "Multipos
 * Switch", mix source P2, switch positions 6P10 to 6P15. Expected values by hand:
 *   Outputs -1024, -615, -205, 205, 615, 1024 (js/radioSetup/ranges.js). CRSF = 992 + value * 4 / 5; INAV us =
 *   CRSF * 1024 / 1639 + 881.
 *   ExpressLRS Hybrid sends CH6-11 in six steps: 1000, 1275, 1425, 1575, 1725, 2000 us, CH12 in sixteen.
 *   Edges 900, 1100, 1325, 1500, 1675, 1900, 2100. Closest: 1275 to 1325 and 1725 to 1675, 50 us.
 * Calibration: the lowest byte of "mid" is the number of steps - 1, the next one the first border. TX16S by default
 * { 3, 12, 21, 30, 38 }: mid = 5 + 3 * 256 = 773.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES, STAGES, BOX, findElement, edgetxToCrsf, elrsReceivedCrsf, crsfToInavMicros } from '../js/radioSetup/index.js';
import { assignmentModel } from '../js/radioWizardKnobs.js';
import { cardSystem, readCard } from '../js/radioWizardCompare.js';
import { assignmentErrors, loadRadioModel } from '../js/radioWizardLoad.js';
import { stageCells } from './helpers/stageCells.mjs';

const { ARM, ANGLE, MANUAL, NAV_RTH, NAV_ALTHOLD, BEEPER, BLACKBOX, OSD_ALT_1, OSD_ALT_2, OSD_ALT_3, TURN_ASSIST } = BOX;
const EDGES = [900, 1100, 1325, 1500, 1675, 1900, 2100];
const TYPES = { '2pos': '2POS', '3pos': '3POS', momentary: 'TOGGLE' };
const COMMON = { transmitter: 'horus', servoChannels: [], conditionChannels: [], triggerChannels: [], rcMap: [0, 1, 3, 2], linkChannels: 12 };

const radioYml = ({ board = 'x10', type = 'multipos_switch', mid = 773 } = {}) => `board: ${board}\n${mid === null ? '' : `calib:\n   P2:\n      mid: ${mid}\n      spanNeg: 5388\n      spanPos: 9758\n`}`
    + `potsConfig:\n   P2:\n      type: ${type}\nswitchConfig:\n${TEMPLATES.horus.inventory.filter((e) => TYPES[e.type]).map((e) => `   ${e.name}:\n      type: ${TYPES[e.type]}\n`).join('')}`;
const load = ({ modelText, ranges, radio = {}, ...more }) => loadRadioModel({
    modelText, radioText: radioYml(radio), linkChannels: 12, servoChannels: [], ...more, fc: { ranges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] },
});
const build = (options) => assignmentModel({ ...COMMON, ...options });
const channelOf = (view, sw) => view.rows.find((row) => row.sw === sw).channel;
// Every generated file has the warning that its radio module is not set
const problems = ({ view, edgetx }) => view.findings.concat(edgetx.findings).filter((f) => f.level !== 'info' && f.code !== 'MODULE_NOT_SET').map((f) => f.code);

describe('6POS in the wizard', () => {
    test('every position at least 50 us inside its range, in every ExpressLRS switch mode and without ExpressLRS', () => {
        const six = findElement(TEMPLATES.horus, '6POS');
        assert.deepEqual(six.edges, EDGES);
        const received = (channel, mode) => six.edgetxValues.map((value) => {
            const crsf = edgetxToCrsf(value);
            return crsfToInavMicros(mode ? elrsReceivedCrsf(crsf, channel, mode) : crsf);
        });
        assert.deepEqual(received(6, null), [989, 1193, 1398, 1603, 1808, 2012]);
        assert.deepEqual(received(6, 'hybrid'), [1000, 1275, 1425, 1575, 1725, 2000]);
        for (let channel = 6; channel <= 12; channel++) {
            for (const mode of [null, 'hybrid', 'wide', 'fullRes']) {
                received(channel, mode).forEach((us, pos) => assert.ok(us - EDGES[pos] >= 50 && EDGES[pos + 1] - us >= 50, `CH${channel} ${mode} position ${pos + 1}: ${us}`));
            }
        }
    });

    test('a channel the link carries in every stage, source P2, its own ranges', () => {
        // Behind the switches with a mode in this stage: none SF SA SD; proving + SC SE SG; mission + SB SC SE SH
        Object.entries({ none: 8, proving: 11, mission: 12 }).forEach(([stage, channel]) => {
            const model = build({ stage, overrides: { '6POS': { 0: BEEPER, 1: OSD_ALT_1, 2: OSD_ALT_2, 3: OSD_ALT_3, 4: BLACKBOX, 5: TURN_ASSIST } } });
            assert.equal(channelOf(model.view, '6POS'), channel, stage);
            assert.deepEqual(problems(model), [], stage);
            assert.equal(model.edgetx.ok, true);
            assert.match(model.edgetx.yaml, new RegExp(` -\\r\\n   destCh: ${channel - 1}\\r\\n   srcRaw: "P2"\\r\\n   weight: 100\\r\\n`));
            assert.doesNotMatch(model.edgetx.yaml, /srcRaw: "6POS"/);
            assert.deepEqual(model.view.fcRanges.filter((r) => r.auxChannelIndex === channel - 5).map((r) => [r.id, r.range.start, r.range.end]),
                [BEEPER, OSD_ALT_1, OSD_ALT_2, OSD_ALT_3, BLACKBOX, TURN_ASSIST].map((id, i) => [id, EDGES[i], EDGES[i + 1]]));
        });
    });

    test('keeps clear of servo channels; free or cleared it changes nothing', () => {
        const model = build({ stage: 'none', overrides: { '6POS': { 5: BEEPER } }, servoChannels: [8], knobs: { S1: { channel: 8 } } });
        assert.deepEqual([channelOf(model.view, '6POS'), problems(model)], [9, []]);
        const plain = build({ stage: 'mission' });
        [{ '6POS': {} }, { '6POS': { 0: null } }].forEach((overrides) => {
            const same = build({ stage: 'mission', overrides });
            assert.deepEqual([same.edgetx.yaml, same.view.fcRanges], [plain.edgetx.yaml, plain.view.fcRanges]);
        });
    });

    test('it holds its position: modes that need that are no warning', () => {
        assert.deepEqual(problems(build({ stage: 'none', overrides: { '6POS': { 5: NAV_RTH, 4: MANUAL } } })), []);
        assert.ok(problems(build({ stage: 'none', overrides: { SH: { 1: NAV_RTH } } })).includes('NEEDS_LATCHING'));
    });
});

describe('6POS written and loaded again', () => {
    for (const board of ['x10', 'x10express', 'tx16s']) {
        for (const stage of STAGES) {
            test(`${board}, stage ${stage}`, () => {
                for (const sixPos of [{ 0: BEEPER }, { 5: NAV_RTH }, { 1: OSD_ALT_1, 2: [BLACKBOX, TURN_ASSIST], 4: NAV_ALTHOLD }, { 0: BEEPER, 1: OSD_ALT_1, 2: OSD_ALT_2, 3: OSD_ALT_3, 4: BLACKBOX, 5: BEEPER }]) {
                    const { view, edgetx } = build({ stage, overrides: { '6POS': sixPos } });
                    const result = load({ modelText: edgetx.yaml, ranges: view.fcRanges, radio: { board } });
                    const sorted = JSON.parse(JSON.stringify(sixPos), (_, v) => (Array.isArray(v) ? v.sort((a, b) => a - b) : v));
                    // The stage comes back as cells of the Custom model
                    assert.deepEqual([result.state, result.model, 'stage' in result, result.overrides, result.knobs, result.skipped],
                        ['done', 'assignment', false, { ...stageCells('horus', stage), '6POS': sorted }, {}, []]);
                }
            });
        }
    }
    test('beside knobs', () => {
        const knobs = { S1: { channel: 8 }, S2: { steps: [BEEPER, null, OSD_ALT_2] } };
        const { view, edgetx } = build({ stage: 'none', overrides: { '6POS': { 3: BEEPER } }, knobs, servoChannels: [8] });
        const result = load({ modelText: edgetx.yaml, ranges: view.fcRanges, servoChannels: [8] });
        assert.deepEqual([result.overrides, result.knobs, result.skipped], [{ '6POS': { 3: BEEPER } }, knobs, []]);
    });
});

describe('6POS in a model of the pilot', () => {
    const mix = (channel, src, rest = '', weight = 100) => ` -\n   destCh: ${channel - 1}\n   srcRaw: ${src}\n   weight: ${weight}\n${rest}`;
    const range = (id, channel, start, end) => ({ id, auxChannelIndex: channel - 5, range: { start, end } });
    const core = [range(ARM, 5, 1750, 2100), range(ANGLE, 6, 900, 1250), range(MANUAL, 6, 1750, 2100), range(NAV_RTH, 7, 1750, 2100)];
    const own = (lines, ranges, radio) => load({
        modelText: `header:\n   name: Own\nmixData:\n${mix(1, 'Ail')}${mix(2, 'Ele')}${mix(3, 'Thr')}${mix(4, 'Rud')}${mix(5, 'SF')}${mix(6, 'SA')}${mix(7, 'SD')}${lines}`,
        ranges: core.concat(ranges), radio,
    });
    const left = (result) => result.skipped.map((e) => [e.code, e.sw, e.pos, e.ids, e.channel, e.reason]);
    // CH8 low, high while the switch is on
    const when = (swtch) => mix(8, 'MAX', '', -100) + mix(8, 'MAX', `   mltpx: REPL\n   swtch: ${swtch}\n`);
    const high = [range(BEEPER, 8, 1750, 2100)];

    test('as mix source, also under its older name; a range over two positions', () => {
        // 1193 and 1398 us direct, 1275 and 1425 us in Hybrid
        ['P2', '6POS'].forEach((src) => {
            const result = own(mix(8, src), [range(BEEPER, 8, 1100, 1500)]);
            assert.deepEqual([result.overrides, result.skipped], [{ '6POS': { 1: BEEPER, 2: BEEPER } }, []], src);
        });
    });

    test('as a switch: 6P1 and the position from 0', () => {
        for (let pos = 0; pos < 6; pos++) {
            assert.deepEqual([own(when(`6P1${pos}`), high)].map((r) => [r.overrides, r.skipped]), [[{ '6POS': { [pos]: BEEPER } }, []]]);
        }
        const not = own(when('"!6P12"'), high);
        assert.deepEqual([not.overrides, not.skipped], [{ '6POS': { 0: BEEPER, 1: BEEPER, 3: BEEPER, 4: BEEPER, 5: BEEPER } }, []]);
    });

    test('positions of a knob that is none, and of one the radio does not have', () => {
        // 6P0 = P1, a plain knob here; 6P7 is behind the last one
        assert.deepEqual(left(own(when('6P02'), high)), [['CHANNEL', null, null, [BEEPER], 8, 'SWITCH_TYPE']]);
        assert.deepEqual(left(own(when('6P12'), high, { type: 'without_detent' })), [['CHANNEL', null, null, [BEEPER], 8, 'SWITCH_TYPE']]);
        assert.deepEqual(left(own(when('6P72'), high)), [['CHANNEL', null, null, [BEEPER], 8, 'SOURCE']]);
    });

    test('not calibrated: nothing is said about it', () => {
        // no entry (EdgeTX writes none of zeros), 0 steps, the default of a plain knob (1023: lowest byte 255), 7 steps
        [null, 0, 1023, 6].forEach((mid) => {
            assert.deepEqual(left(own(mix(8, 'P2'), high, { mid })), [['CHANNEL', null, null, [BEEPER], 8, 'SWITCH_TYPE']], String(mid));
        });
    });

    test('calibrated with other than six positions: not the switch of the template', () => {
        [1, 2, 4].forEach((mid) => {
            assert.deepEqual(left(own(mix(8, 'P2'), [range(BEEPER, 8, 1900, 2100)], { mid })), [['SWITCH_TYPE', '6POS', null, [BEEPER], 8, 'TEMPLATE_TYPE']], String(mid));
        });
    });

    test('a position near the border of a range: only that one is left out', () => {
        // position 4: 1603 us direct, 1575 us in Hybrid
        const result = own(mix(8, 'P2'), [range(BEEPER, 8, 1600, 2100)]);
        assert.deepEqual([result.overrides, left(result)], [{ '6POS': { 4: BEEPER, 5: BEEPER } }, [['POSITION', '6POS', 3, [BEEPER], 8, 'EDGE']]]);
    });

    test('set up as a plain knob on a servo channel: not taken for a knob of the wizard', () => {
        const result = load({
            modelText: `header:\n   name: Own\nmixData:\n${mix(5, 'SF')}${mix(6, 'SA')}${mix(7, 'SD')}${mix(8, 'P2')}`, ranges: core, radio: { type: 'with_detent' }, servoChannels: [8],
        });
        assert.deepEqual([result.knobs, left(result)], [{}, [['SERVO_CHANNEL', null, null, [], 8, null]]]);
    });

    test('the counter-check names the position that is not true on the card', () => {
        const built = build({ stage: 'none', overrides: { '6POS': { 1: BEEPER } } });
        const { actual } = cardSystem({ card: readCard(built.edgetx.yaml, radioYml()), fc: { rangeLogic: 'OR', conditions: [] }, ranges: built.view.fcRanges, linkChannels: 12 });
        const errors = (sixPos) => assignmentErrors({ actual, linkChannels: 12, setup: { templateId: 'horus', stage: 'none', overrides: { '6POS': sixPos }, knobs: {}, servoChannels: [], conditionChannels: [] } });
        assert.deepEqual(errors({ 1: BEEPER }), []);
        assert.deepEqual(errors({ 1: BEEPER, 4: BEEPER }), [{ id: BEEPER, sw: '6POS', pos: 4, reason: null }]);
    });

    test('the core on 6POS: named with its position', () => {
        const result = load({
            modelText: `header:\n   name: Own\nmixData:\n${mix(1, 'Ail')}${mix(6, 'SA')}${mix(7, 'SD')}${mix(8, 'P2')}`, ranges: [range(ARM, 8, 1900, 2100), ...core.slice(1)],
        });
        // taken over (no core lock): ARM on 6POS 5; SF Down set free. The card's CH8 is not kept: with ARM alone the 6POS
        // has no channel of its own, CH5 is the arm lock's; so SA and SD have CH6 and CH7 by themselves
        assert.deepEqual([left(result), result.overrides, result.channels], [[], { SF: { 1: null }, '6POS': { 5: ARM } }, {}]);
    });
});
