/**
 * What a model from the radio's SD card does with the mode ranges: js/radioSetup/edgetxRead.js,
 * js/radioSetup/edgetxEval.js, js/radioWizardCompare.js, seen through what "Load Settings from Radio" uses. All
 * model files are written here. Expected values
 * are calculated by hand from the EdgeTX, ExpressLRS and INAV sources named in those files:
 *   100 % = 1024; CRSF = 992 + value * 4 / 5; INAV us = CRSF * 1024 / 1639 + 881
 *   Horus, stage mission: CH5 SF ARM 1500-2100; CH6 SA ANGLE 900-1250, MANUAL 1750-2100; CH7 SD POSHOLD
 *   900-1250, RTH 1750-2100; CH8 SB CRUISE / WP; CH9 SC OSD ALT 1 / 2; CH10 SE LAUNCH; CH11 SG; CH12 SH MULTI
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TEMPLATES, BOX, PRESETS, templateKnobs } from '../js/radioSetup/index.js';
import { parseEdgetxYaml, modelNameFromHead, UnreadableYaml, EDGETX_FILE_MAX } from '../js/radioSetup/edgetxRead.js';
import { createEvaluator, moduleLink, Unevaluable } from '../js/radioSetup/edgetxEval.js';
import { MAX_EVALUATIONS, cardSystem, eachCombination, overriddenChannels, readCard, usable } from '../js/radioWizardCompare.js';
import { loadRadioModel } from '../js/radioWizardLoad.js';
import { frskyReceivedMicros } from '../js/radioWizardLink.js';
import { assignmentModel, presetModel } from '../js/radioWizardKnobs.js';
import { stageCells } from './helpers/stageCells.mjs';
import { withoutBasics } from './helpers/basics.mjs';

const { ARM, ANGLE, MANUAL, NAV_RTH, NAV_POSHOLD, OSD_ALT_1, OSD_ALT_2, OSD_ALT_3 } = BOX;
const TYPES = { '2pos': '2POS', '3pos': '3POS', momentary: 'TOGGLE' };
const BOARDS = { horus: 'x10', gx12: 'gx12', pocket: 'pocket' };

const radioYml = (transmitter, change = {}, board = BOARDS[transmitter]) => `board: ${board}\nsemver: 2.12.5\nswitchConfig: \n`
    + TEMPLATES[transmitter].inventory.filter((e) => TYPES[e.type])
        .map((e) => `   ${e.name}:\n      type: ${change[e.name] || TYPES[e.type]}\n      name: ""\n`).join('');

const COMMON = { servoChannels: [], conditionChannels: [], triggerChannels: [], rcMap: [0, 1, 3, 2], linkChannels: 12 };
function wizardModel(transmitter, { preset = null, stage = 'mission', knobs = {} } = {}) {
    const options = { ...COMMON, transmitter, knobs };
    const { view, edgetx } = preset ? presetModel({ ...options, preset }) : assignmentModel({ ...options, stage });
    const hasErrors = view.findings.concat(edgetx.findings).some((f) => f.level === 'error');
    assert.equal(hasErrors, false);
    return { transmitter, yaml: edgetx.yaml, ranges: preset ? edgetx.fcRanges : view.fcRanges, hasErrors };
}

const HORUS = wizardModel('horus');
// The same model without the basic functions (arm lock, timer, flight modes, switch warning); the changed spots below
// are made in it, so CH5 is one plain switch line.
const HORUS_OLD = withoutBasics(HORUS.yaml);
const FC = { ranges: HORUS.ranges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] };
// The card's model with the ranges of the FC, opened as "Load Settings from Radio" does it
const open = ({ modelText = HORUS.yaml, radioText = radioYml('horus'), linkChannels = 12, fc = {} } = {}) => {
    const card = readCard(modelText, radioText);
    const all = { ...FC, ...fc };
    return card.state ? card : cardSystem({ card, fc: all, ranges: usable(all.ranges), linkChannels });
};
// One channel: [positions, [min, max] us, modes, reason] for every combination of its switches, or the reason alone
const cells = (number, options) => {
    const channel = open(options).actual.channel(number);
    if (channel.reason) return channel.reason;
    const controls = channel.controls.slice().sort((a, b) => (a.id < b.id ? -1 : 1));
    const out = [];
    assert.equal(eachCombination(controls, { left: MAX_EVALUATIONS }, (_, state) => {
        const { us, ids, reason = null } = channel.in(state);
        out.push([controls.map((c) => `${c.id} ${c.positions[state[c.id]].label}`).join(' + '), us, ids, reason]);
    }), true);
    return out;
};
const modesAt = (number, options) => cells(number, options).map(([where, , ids, reason]) => [where, reason || ids]);
const AUX = [5, 6, 7, 8, 9, 10, 11, 12];
// Channels with any position that is not evaluable
const openChannels = (options) => AUX.filter((ch) => {
    const found = cells(ch, options);
    return typeof found === 'string' || found.some((cell) => cell[3]);
});
const PRESET_WIZARDS = PRESETS.map((preset) => ({ preset, wizard: (transmitter) => wizardModel(transmitter, { preset }) }));
const load = (options = {}) => loadRadioModel({
    modelText: HORUS.yaml, radioText: radioYml('horus'), linkChannels: 12, servoChannels: [], presets: PRESET_WIZARDS, ...options, fc: { ...FC, ...options.fc },
});
const left = (result) => result.skipped.map((e) => [e.code, e.ids, e.reason]);
const replaced = (from, to, text = HORUS_OLD) => {
    assert.equal(text.split(from).length, 2, `${from} stands exactly once`);
    return text.replace(from, () => to);
};
const line = (destCh, src, rest = '') => ` -\r\n   destCh: ${destCh}\r\n   srcRaw: "${src}"\r\n   weight: 100\r\n${rest}`;

// The way the radio writes the same model: every attribute, its defaults, other order, LF.
function edgetxSpelling(yaml) {
    const model = parseEdgetxYaml(yaml);
    const mapOf = (entry, defaults) => ({ ...defaults, ...Object.fromEntries(entry) });
    const attributes = (values, indent) => Object.entries(values).map(([k, v]) => (v instanceof Map
        ? `${indent}${k}: \n${attributes(Object.fromEntries(v), indent + '   ')}` : `${indent}${k}: ${v}\n`)).join('');
    const quoted = (values) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, ['srcRaw', 'swtch', 'def', 'andsw', 'name'].includes(k) ? `"${v}"` : v]));
    const block = (key, defaults) => (model.has(key) ? `${key}: \n` + [...model.get(key)].map(([i, e]) => `   ${i}:\n${attributes(quoted(mapOf(e, defaults)), '      ')}`).join('') : '');
    return 'semver: 2.12.5\nheader: \n   name: "Rewritten"\n   bitmap: ""\n   labels: ""\ntelemetryProtocol: 0\nthrTrim: 0\nnoGlobalFunctions: 0\n'
        + 'flightModeData: \n   0:\n      swtch: "NONE"\n      name: ""\n      fadeIn: 0\n      fadeOut: 0\nmixData: \n'
        + model.get('mixData').map((m) => ' -\n' + attributes(quoted(mapOf(m, {
            carryTrim: 0, mixWarn: 0, mltpx: 'ADD', delayPrec: 0, speedPrec: 0, flightModes: '000000000', weight: 0, offset: 0, swtch: 'NONE',
            delayUp: 0, delayDown: 0, speedUp: 0, speedDown: 0, name: '',
        })), '   ')).join('')
        + block('limitData', { min: 0, max: 0, ppmCenter: 0, offset: 0, symetrical: 0, revert: 0, curve: 0, name: '' })
        + block('logicalSw', { func: 'FUNC_NONE', def: '', andsw: 'NONE', lsPersist: 0, lsState: 0, delay: 0, duration: 0 })
        + block('customFn', {}) + block('customSwitches', {}) + block('cfsGroupOn', {})
        + 'moduleData: \n   0:\n      type: TYPE_CROSSFIRE\n      subType: 0\n      channelsStart: 0\n      channelsCount: 16\n      failsafeMode: NOT_SET\n'
        + '      mod: \n         crsf: \n            telemetryBaudrate: 0\n            crsfArmingMode: 0\n';
}

describe('known answer: a generated model, as the wizard and as the radio writes it', () => {
    for (const transmitter of ['horus', 'gx12', 'pocket']) {
        const [knob, second] = templateKnobs(TEMPLATES[transmitter]).map((e) => e.name);
        const steps = { [knob]: { steps: [OSD_ALT_1, null, OSD_ALT_2] } };
        for (const [name, options] of Object.entries({
            'stage none': { stage: 'none' },
            'stage mission': { stage: 'mission' },
            'preset maidenTuning': { preset: 'maidenTuning' },
            'preset flightNav': { preset: 'flightNav' },
            'knob in steps': { stage: 'none', knobs: steps },
            // S1 carries the preset's OSD layouts: the Pocket has no second knob, its S1 steps stay out of the preset
            'knob in steps with preset': { preset: 'maidenTuning', knobs: second ? { [second]: { steps: [OSD_ALT_3, null] } } : steps, back: second ? undefined : {} },
        })) {
            test(`${transmitter}, ${name}`, () => {
                const wizard = wizardModel(transmitter, options);
                for (const modelText of [wizard.yaml, edgetxSpelling(wizard.yaml)]) {
                    const result = load({ modelText, radioText: radioYml(transmitter), fc: { ranges: wizard.ranges } });
                    // A stage comes back as the cells of a Custom model
                    assert.deepEqual([result.state, result.model, 'stage' in result, result.overrides, result.knobs, result.skipped],
                        ['done', options.preset || 'assignment', false, options.preset ? undefined : stageCells(transmitter, options.stage), options.back || options.knobs || {}, []]);
                }
            });
        }
    }

    test('what each position sends, by hand', () => {
        // -1024: CRSF 173 -> 989 us, ExpressLRS 191 -> 1000; 1024: CRSF 1811 -> 2012, 1792 -> 2000
        assert.deepEqual(cells(7, { linkChannels: 16 }), [
            ['SD Up', [988, 989], [NAV_POSHOLD], null], ['SD Mid', [1500, 1500], [], null], ['SD Down', [2011, 2012], [NAV_RTH], null],
        ]);
        // Wide has 64 steps: the middle is (992 - 191) * 63 / 1601 -> 32 -> CRSF 1004 -> 1508 us
        assert.deepEqual(cells(7), [['SD Up', [988, 1000], [NAV_POSHOLD], null], ['SD Mid', [1500, 1508], [], null], ['SD Down', [2000, 2012], [NAV_RTH], null]]);
        assert.deepEqual(openChannels(), []);
    });
});

describe('the basic functions of the wizard models', () => {
    // The arm lock (edgetxBasics.js) is read as the ARM switch itself: the comparison assumes the pilot arms the way
    // the lock wants it. Timer, flight modes and switch warning change no channel.
    test('every channel reads as in the file without them; CH5 by hand', () => {
        AUX.forEach((ch) => assert.deepEqual(cells(ch, { modelText: HORUS.yaml }), cells(ch, { modelText: HORUS_OLD }), `CH${ch}`));
        // -1024: CRSF 173 -> 173 * 1024 / 1639 + 881 = 989.1, ExpressLRS 191 -> 1000.3; 1024: 1811 -> 2012.4, 1792 -> 2000.6
        assert.deepEqual(cells(5), [['SF Up', [989, 1000], [], null], ['SF Down', [2000, 2012], [ARM], null]]);
        assert.deepEqual(load().skipped, []);
    });

    test('a lock that differs in one input is not taken for one: memory, not evaluable', () => {
        const lock = (from, to) => {
            assert.equal(HORUS.yaml.split(from).length, 2, from);
            return HORUS.yaml.replace(from, to);
        };
        // L2 flown, L3 seen, L4 primed, L5 may, L6 hold, L7 armed, L8 throttle up, L9 airborne, L10 ended
        for (const [from, to] of [['"!SF2,L4"', '"SA0,L4"'], ['"Thr,-98"', '"ch(2),-98"'], ['"L3,L1"', '"L3,L8"'], ['"Thr,-80"', '"Thr,-99"'],
            ['"L9,L10"', '"L8,L10"'], ['"L9,L10"', '"L9,L8"'], ['"L7,L8"', '"L8,L8"'], ['"!L7,L4"', '"!L8,L4"'], ['"!L7,L4"', '"!L7,L1"'],
            ['delay: 50', 'delay: 60'], ['delay: 2', 'delay: 5']]) {
            assert.equal(typeof cells(5, { modelText: lock(from, to) }), 'string', `${from} ${to}`);
        }
    });

    // Written by the generator of commit cc5c4531 (Horus, stage mission); ad4ae3a7 and the beta 1.3 write the same bytes
    const BETA13 = readFileSync(new URL('./helpers/armLockBeta13.yml', import.meta.url), 'utf8').replace(/\r?\n/g, '\r\n');
    test('a model with the arm lock of the beta 1.3 still loads, the same as one of today', () => {
        assert.match(BETA13, /func: FUNC_STICKY\r\n {6}def: "L5,!SF2"/);
        AUX.forEach((ch) => assert.deepEqual(cells(ch, { modelText: BETA13 }), cells(ch), `CH${ch}`));
        assert.deepEqual(load({ modelText: BETA13 }), load());
        // ... and is told from anything else: latch reset by SF Up; primed without the switch off; throttle on a channel;
        // the re-arm window without the switch off (L13 = AND(!SF2, L12 fell))
        for (const [from, to] of [['"L5,!SF2"', '"L5,!SF0"'], ['"!SF2,L1"', '"SA0,L1"'], ['"Thr,-98"', '"ch(2),-98"'], ['"!SF2,L12"', '"SA0,L12"']]) {
            assert.equal(BETA13.split(from).length, 2, from);
            assert.equal(cells(5, { modelText: BETA13.replace(from, to) }), 'MEMORY');
        }
    });

    test('AUTO TUNE beside ARM on a 2-position switch comes back from the file, with the warning for the next write', () => {
        const overrides = { SF: { 0: BOX.AUTO_TUNE } };
        const { view, edgetx } = assignmentModel({ ...COMMON, transmitter: 'horus', stage: 'none', knobs: {}, overrides });
        const back = load({ modelText: edgetx.yaml, fc: { ranges: view.fcRanges } });
        assert.deepEqual([back.state, back.overrides, back.skipped], ['done', overrides, []]);
        const again = assignmentModel({ ...COMMON, transmitter: 'horus', knobs: back.knobs, overrides: back.overrides }).edgetx;
        assert.ok(again.findings.some((f) => f.level === 'warn' && f.code === 'ARM_LOCK_DISARM_MODE' && /AUTO TUNE is on then/.test(f.text)));
    });
});

describe('one changed spot changes exactly that channel', () => {
    const same = (modelText, except, options = {}) => AUX.filter((ch) => ch !== except)
        .forEach((ch) => assert.deepEqual(cells(ch, { modelText, ...options }), cells(ch, options), `CH${ch}`));
    test('ARM on another switch', () => {
        // the switch line and the lock together (the lock reads the ARM switch as well)
        const modelText = HORUS.yaml.replaceAll('SF', 'SH');
        assert.deepEqual(modesAt(5, { modelText }), [['SH Released', []], ['SH Pressed', [ARM]]]);
        same(modelText, 5);
    });
    test('a channel inverted: the position triggers the other mode', () => {
        const modelText = replaced('   5:\r\n', '   5:\r\n      revert: 1\r\n');
        assert.deepEqual(modesAt(6, { modelText }), [['SA Up', [MANUAL]], ['SA Mid', []], ['SA Down', [ANGLE]]]);
        same(modelText, 6);
    });
    test('limits tighter: the position reaches its mode no more', () => {
        // max 30 % (stored -700) = 307 -> CRSF 992 + 245 = 1237 -> 1653 us, below MANUAL 1750
        const modelText = replaced('   5:\r\n', '   5:\r\n      max: -700\r\n');
        assert.deepEqual(cells(6, { modelText, linkChannels: 16 })[2], ['SA Down', [1653, 1653], [], null]);
        same(modelText, 6, { linkChannels: 16 });
    });
    test('several switches on one channel are combined', () => {
        const modelText = replaced(line(5, 'SA'), line(5, 'SA') + line(5, 'MAX', '   mltpx: REPL\r\n   swtch: "SD2"\r\n'));
        assert.deepEqual(modesAt(6, { modelText }), [
            ['SA Up + SD Up', [ANGLE]], ['SA Mid + SD Up', []], ['SA Down + SD Up', [MANUAL]], ['SA Up + SD Mid', [ANGLE]], ['SA Mid + SD Mid', []], ['SA Down + SD Mid', [MANUAL]],
            ['SA Up + SD Down', [MANUAL]], ['SA Mid + SD Down', [MANUAL]], ['SA Down + SD Down', [MANUAL]],
        ]);
        same(modelText, 6);
    });
});

describe('ranges of the flight controller', () => {
    const { BEEPER } = BOX;
    const range = (id, channel, start, end) => ({ id, auxChannelIndex: channel - 5, range: { start, end } });
    // Own model: ARM on SH (CH9), RTH on SB down (CH5), ANGLE on SC up and middle (CH6); SA on CH7, a flap channel
    const OWN = 'header:\n   name: Own\nmixData:\n' + [[0, 'Ail'], [1, 'Ele'], [2, 'Thr'], [3, 'Rud'], [4, 'SB'], [5, 'SC'], [6, 'SA'], [8, 'SH']]
        .map(([ch, src]) => ` -\n   destCh: ${ch}\n   srcRaw: ${src}\n   weight: 100\n`).join('');
    const OWN_RANGES = [range(ANGLE, 6, 900, 1700), range(NAV_RTH, 5, 1700, 2100), range(ARM, 9, 1700, 2100)];
    const own = (options = {}) => ({ modelText: OWN, ...options, fc: { ranges: OWN_RANGES, ...options.fc } });

    test('an own model: what every position triggers', () => {
        assert.deepEqual([9, 5, 6, 7].map((ch) => modesAt(ch, own())), [
            [['SH Released', []], ['SH Pressed', [ARM]]],
            [['SB Up', []], ['SB Mid', []], ['SB Down', [NAV_RTH]]],
            [['SC Up', [ANGLE]], ['SC Mid', [ANGLE]], ['SC Down', []]],
            [['SA Up', []], ['SA Mid', []], ['SA Down', []]],
        ]);
        // a channel without a line stays at 1500 us, in Wide 1508
        assert.deepEqual(cells(8, own({ fc: { ranges: OWN_RANGES.concat(range(BEEPER, 8, 1300, 1700)) } })), [['', [1500, 1508], [BEEPER], null]]);
    });

    test('a radio without a template', () => {
        const nv14 = own({ radioText: radioYml('horus', {}, 'nv14') });
        assert.deepEqual([5, 6, 7, 9].map((ch) => cells(ch, nv14)), [5, 6, 7, 9].map((ch) => cells(ch, own())));
        // its function switches are not known well enough, nor is a 6-position switch radio.yml says nothing about
        const on = (src, board) => cells(9, own({ modelText: OWN.replace('srcRaw: SH', `srcRaw: ${src}`), radioText: radioYml('horus', {}, board) + '   SW1:\n      type: 2POS\n' }));
        assert.equal(on('SW1', 'nv14'), 'CUSTOM_SWITCH');
        assert.equal(on('P2', 'x10'), 'SOURCE');
    });

    test('near the edge: SA up is 989 us, in the ExpressLRS switch modes 1000 us', () => {
        assert.deepEqual(modesAt(7, own({ fc: { ranges: OWN_RANGES.concat(range(MANUAL, 7, 1000, 2100)) } })), [['SA Up', 'EDGE'], ['SA Mid', [MANUAL]], ['SA Down', [MANUAL]]]);
    });

    test('a knob over a border', () => {
        // 1695 us from CRSF 1303 = 389 on, 1705 us in Full Res from CRSF 1320 = 410 on
        const { actual } = open(own({ modelText: `${OWN} -\n   destCh: 7\n   srcRaw: P1\n   weight: 100\n`, linkChannels: 16, fc: { ranges: OWN_RANGES.concat(range(BEEPER, 8, 1700, 2100)) } }));
        const at = (P1) => { const { ids, sets, reason = null } = actual.channel(8).in({ P1 }); return reason ? [reason, sets.slice().sort()] : ids; };
        assert.deepEqual([-1024, 388, 389, 409, 410, 1024].map(at), [[], [], ['EDGE', ['', String(BEEPER)]], ['EDGE', ['', String(BEEPER)]], [BEEPER], [BEEPER]]);
    });

    test('a value near the border stays open', () => {
        // 39 % = 399 -> CRSF 1311 -> 1700 us
        const at = (weight, rest = '') => modesAt(8, own({ modelText: `${OWN} -\n   destCh: 7\n   srcRaw: SA\n   weight: ${weight}\n${rest}`, linkChannels: 16, fc: { ranges: OWN_RANGES.concat(range(BEEPER, 8, 1700, 2100)) } }));
        assert.deepEqual(at(39), [['SA Up', []], ['SA Mid', []], ['SA Down', 'EDGE']]);
        assert.deepEqual(at(50, '   offset: 39\n'), [['SA Up', []], ['SA Mid', 'EDGE'], ['SA Down', [BEEPER]]]);         // -113, 399, 911
    });
});

describe('not evaluable is never taken over', () => {
    const logical = (func, def, rest = '') => `logicalSw:\r\n   0:\r\n      func: ${func}\r\n      def: "${def}"\r\n${rest}`;
    const armBy = (src, extra = '') => replaced('srcRaw: "SF"', `srcRaw: "${src}"`) + extra;
    const curve = (type) => `   curve:\r\n      type: ${type}\r\n      value: 1\r\n`;
    const input = (rest) => `expoData:\r\n -\r\n   mode: 3\r\n   srcRaw: SF\r\n   chn: 4\r\n   weight: 100\r\n${rest}`;
    const cases = {
        MEMORY: armBy('ls(1)', logical('FUNC_STICKY', 'SF2,SF0')),
        'MEMORY ': armBy('ls(1)', logical('FUNC_EDGE', 'SF2,0,<')),
        'MEMORY  ': armBy('ls(1)', logical('FUNC_TIMER', '10,10')),
        TIME: armBy('ls(1)', logical('FUNC_AND', 'SF2,NONE', '      delay: 5\r\n')),
        LOOP: armBy('ls(1)', logical('FUNC_AND', 'L2,SF2', '   1:\r\n      func: FUNC_AND\r\n      def: "L1,SF2"\r\n')),
        'LOOP ': armBy('ch(4)'),
        TELEMETRY: armBy('tele(1)'),
        LUA: armBy('lua(0,1)'),
        TRIM: armBy('T1'),
        'TRIM ': armBy('I4', input('   trimSource: -1\r\n')),
        'TRIM  ': armBy('ls(1)', logical('FUNC_VPOS', 'I4,50') + input('   trimSource: -1\r\n')),
        STICK: armBy('Thr'),
        'STICK ': armBy('ls(1)', logical('FUNC_VPOS', 'Ele,50')),
        'STICK  ': armBy('I4', input('').replace('srcRaw: SF', 'srcRaw: Ele')),
        TRAINER: armBy('tr(1)'),
        SOURCE: armBy('NewThing'),
        OVERRIDE: HORUS.yaml + 'customFn:\r\n   0:\r\n      swtch: "SA2"\r\n      func: OVERRIDE_CHANNEL\r\n      def: "4,100,1"\r\n',
        GVAR_CHANGED: armBy('gv(0)', 'customFn:\r\n   0:\r\n      swtch: "SA2"\r\n      func: ADJUST_GVAR\r\n      def: "0,IncDec,10,1"\r\n'),
        GVAR: replaced('   4:\r\n', '   4:\r\n      max: 1020\r\n'),
        CURVE: replaced('   4:\r\n', '   4:\r\n      curve: 1\r\n'),
        'CURVE ': replaced(line(4, 'SF'), line(4, 'SF', curve(3))),
        'CURVE  ': replaced(line(4, 'SF'), line(4, 'SF', curve(1))),
        'CURVE   ': armBy('I4', input(curve(1))),
        LIMITS: replaced('   4:\r\n', '   4:\r\n      ppmCenter: 20\r\n'),
        'TIME ': replaced(line(4, 'SF'), line(4, 'SF', '   delayUp: 5\r\n')),
        'TIME   ': replaced(line(4, 'SF'), line(4, 'SF', '   speedUp: 5\r\n')),
        'TIME  ': replaced(line(4, 'SF'), line(4, 'SF', '   flightModes: 010000000\r\n')) + 'flightModeData:\r\n   1:\r\n      swtch: "SA2"\r\n      fadeIn: 5\r\n',
        ARM_SWITCH: HORUS.yaml + 'moduleData:\r\n   0:\r\n      type: TYPE_CROSSFIRE\r\n      mod:\r\n         crsf:\r\n            crsfArmingMode: 1\r\n',
    };
    for (const [code, modelText] of Object.entries(cases)) {
        test(`ARM: ${code}`, () => {
            assert.equal(cells(5, { modelText }), code.trim());
            assert.deepEqual(openChannels({ modelText }), [5]);
            const result = load({ modelText });
            assert.deepEqual([result.overrides, left(result)], [stageCells('horus', 'mission'), [['CORE_OPEN', [ARM], code.trim()]]]);
        });
    }

    test('ARM: an input that keeps its last value, only where it does', () => {
        const modelText = armBy('I4', input('   swtch: "SA0"\r\n'));
        assert.deepEqual(cells(5, { modelText }), [
            ['SA Up + SF Up', [989, 1000], [], null], ['SA Mid + SF Up', null, [], 'INPUT_HOLD'], ['SA Down + SF Up', null, [], 'INPUT_HOLD'],
            ['SA Up + SF Down', [2000, 2012], [ARM], null], ['SA Mid + SF Down', null, [], 'INPUT_HOLD'], ['SA Down + SF Down', null, [], 'INPUT_HOLD'],
        ]);
    });

    test('the same elsewhere in the file does not matter', () => {
        const modelText = HORUS_OLD + logical('FUNC_STICKY', 'SF2,SF0')
            + 'customFn:\r\n   0:\r\n      swtch: "SA2"\r\n      func: OVERRIDE_CHANNEL\r\n      def: "20,100,1"\r\n';
        AUX.forEach((ch) => assert.deepEqual(cells(ch, { modelText }), cells(ch)));
        assert.deepEqual(load({ modelText }).skipped, []);
    });

    test('a special function of the radio settings overrides channels as well', () => {
        const radioText = radioYml('horus') + 'customFn: \n   0:\n      swtch: "ON"\n      func: OVERRIDE_CHANNEL\n      def: "4,100,1"\n';
        assert.equal(cells(5, { radioText }), 'OVERRIDE');
        assert.deepEqual(openChannels({ radioText }), [5]);
    });

    test('a switch the radio settings say nothing about', () => {
        assert.equal(cells(5, { radioText: 'board: x10\n' }), 'SWITCH_TYPE');
    });

    test('FC: overridden channel, AND between ranges, channel the link does not carry', () => {
        const override = { enabled: 1, operation: 38, operandAType: 0, operandAValue: 7 };
        assert.equal(cells(7, { fc: { conditions: [override] } }), 'FC_OVERRIDE');
        assert.deepEqual(openChannels({ fc: { conditions: [override] } }), [7]);
        assert.deepEqual(overriddenChannels([override, { ...override, enabled: 0, operandAValue: 8 }, { ...override, operation: 1 }]), [7]);
        assert.equal(overriddenChannels([{ ...override, operandAType: 4 }]), null);
        assert.deepEqual(openChannels({ fc: { conditions: [{ ...override, operandAType: 4 }] } }), AUX);

        assert.deepEqual(openChannels({ fc: { rangeLogic: 'AND' } }), []);
        const ranges = HORUS.ranges.concat({ id: ARM, auxChannelIndex: 1, range: { start: 900, end: 1250 } });
        assert.deepEqual([5, 6].map((ch) => cells(ch, { fc: { rangeLogic: 'AND', ranges } })), ['RANGE_LOGIC', 'RANGE_LOGIC']);
        assert.deepEqual(openChannels({ fc: { rangeLogic: 'AND', ranges } }), [5, 6]);

        assert.deepEqual([openChannels({ linkChannels: 8 }), cells(9, { linkChannels: 8 }), cells(17, { linkChannels: 32 })], [[9, 10, 11, 12], 'LINK', 'LINK']);
    });

    test('near the edge of a range through the ExpressLRS steps', () => {
        // 50 % = 512 -> CRSF 1401 -> 1756 us, Full Res 1400 -> 1755; Hybrid CH7 bin 4 = 1351 -> 1725 us
        const modelText = replaced(line(6, 'SD'), line(6, 'SD').replace('100', '50'));
        assert.deepEqual(cells(7, { modelText, linkChannels: 16 })[2], ['SD Down', [1755, 1756], [NAV_RTH], null]);
        const [where, us, , reason] = cells(7, { modelText })[2];
        assert.deepEqual([where, us[0], reason], ['SD Down', 1725, 'EDGE']);
        // the plain value itself on the edge
        const ranges = HORUS.ranges.map((r) => (r.id === NAV_RTH ? { ...r, range: { start: 2000, end: 2100 } } : r));
        assert.equal(cells(7, { fc: { ranges } })[2][3], 'EDGE');
    });

    test('a value INAV ignores', () => {
        // 150 %: limits +-150 %, but the mixer stops at 100 % -> 1536 -> CRSF 1984 (limit) -> 2120 us
        const modelText = replaced('   4:\r\n', '   4:\r\n      min: -500\r\n      max: 500\r\n');
        assert.deepEqual(cells(5, { modelText, linkChannels: 16 }).map((cell) => cell[3]), ['PULSE', 'PULSE']);
    });
});

describe('files that cannot be opened, and the first channel of the link', () => {
    test('unreadable files and modules', () => {
        const code = (options) => {
            assert.deepEqual(load(options), open(options));
            return [open(options).state, open(options).code];
        };
        assert.deepEqual(code({ modelText: '' }), ['blocked', 'MODEL_UNREADABLE']);
        assert.deepEqual(code({ modelText: 'mixData:\n\u0000\u0001' }), ['blocked', 'MODEL_UNREADABLE']);
        assert.deepEqual(code({ radioText: 'x' }), ['blocked', 'RADIO_UNREADABLE']);
        assert.deepEqual(code({ modelText: HORUS.yaml + 'moduleData:\r\n   0:\r\n      type: TYPE_XJT_PXX1\r\n' }), ['blocked', 'MODEL_NOT_EVALUABLE']);
        assert.deepEqual(code({ modelText: 'mixData: 5\n' }), ['blocked', 'MODEL_NOT_EVALUABLE']);
    });
    test('the model is sent from another first channel', () => {
        // CH5 of the link is CH6 of the model: SA
        const modelText = HORUS.yaml + 'moduleData:\r\n   0:\r\n      type: TYPE_CROSSFIRE\r\n      channelsStart: 1\r\n';
        assert.deepEqual(cells(5, { modelText, linkChannels: 16 }).map((cell) => cell[0]), ['SA Up', 'SA Mid', 'SA Down']);
        assert.deepEqual(moduleLink(parseEdgetxYaml('header:\n   name: x\n')), { start: 0, armSwitch: false });
    });
});

describe('evaluation, values by hand', () => {
    const RADIO = parseEdgetxYaml('board: x10\nswitchConfig:\n   SA:\n      type: 3POS\n   SF:\n      type: 2POS\n   SH:\n      type: TOGGLE\n');
    const evaluator = (text, board = 'x10') => createEvaluator({ model: parseEdgetxYaml(text), radio: RADIO, board });
    const mix = (src, rest = '') => ` -\n   destCh: 4\n   srcRaw: ${src}\n${rest}`;
    const weight = (n) => `   weight: ${n}\n`;
    const values = (text, states = [{ SA: 0 }, { SA: 1 }, { SA: 2 }]) => {
        const channel = evaluator(text).channel(5);
        return states.map((state) => channel.output(state));
    };
    test('weight, offset, inverted source', () => {
        assert.deepEqual(values('mixData:\n' + mix('SA', weight(50) + '   offset: 25\n')), [-256, 256, 768]);
        assert.deepEqual(values('mixData:\n' + mix('"!SA"', weight(100))), [1024, 0, -1024]);
        assert.deepEqual(values('mixData:\n' + mix('SA')), [0, 0, 0]);      // weight left out = 0
    });
    test('an inverted channel: lost in a mix (mixer.cpp:924-941), kept in an input and a logical switch', () => {
        const helper = ' -\n   destCh: 7\n   srcRaw: SA\n   weight: 100\n';
        assert.deepEqual(values('mixData:\n' + mix('ch(7)', weight(100)) + helper), [-1024, 0, 1024]);
        for (const text of [mix('"!ch(7)"', weight(100)) + helper, helper.replace('7', '2') + mix('"!ch(2)"', weight(100))]) {
            assert.throws(() => values('mixData:\n' + text), (e) => e instanceof Unevaluable && e.reason === 'SOURCE' && e.detail.startsWith('!ch('));
        }
        const expo = 'expoData:\n -\n   srcRaw: "!ch(7)"\n   chn: 3\n   mode: 3\n   weight: 100\n';
        assert.deepEqual(values('mixData:\n' + mix('I3', weight(100)) + helper + expo), [1024, 0, -1024]);
        const logic = 'logicalSw:\n   0:\n      func: FUNC_VPOS\n      def: "!ch(7),50"\n';
        assert.deepEqual(values('mixData:\n' + mix('ls(1)', weight(100)) + helper + logic), [1024, -1024, -1024]);
    });
    test('multiplex: the first line ignores it, ADD, MUL, REPL; inactive lines are skipped', () => {
        const max = mix('MAX', weight(50) + '   mltpx: MUL\n');             // 512
        assert.deepEqual(values('mixData:\n' + max), [512, 512, 512]);
        assert.deepEqual(values('mixData:\n' + max + mix('SA', weight(25))), [256, 512, 768]);
        assert.deepEqual(values('mixData:\n' + max + mix('SA', weight(50) + '   mltpx: MUL\n')), [-256, 0, 256]);
        assert.deepEqual(values('mixData:\n' + max + mix('SA', weight(100) + '   mltpx: REPL\n   swtch: "!SA1"\n')), [-1024, 512, 1024]);
    });
    test('limits: end points, offset, symmetrical, reversed', () => {
        const out = (limit) => values('mixData:\n' + mix('SA', weight(100)) + `limitData:\n   4:\n${limit}`);
        assert.deepEqual(out('      min: 500\n      max: -250\n'), [-512, 0, 768]);
        assert.deepEqual(out('      offset: 250\n'), [-1024, 256, 1024]);
        assert.deepEqual(out('      offset: 250\n      symetrical: 1\n'), [-768, 256, 1024]);
        assert.deepEqual(out('      min: 500\n      revert: 1\n'), [512, 0, -1024]);
        // symmetrical is a build option, not looked up for every board
        const text = 'mixData:\n' + mix('SA', weight(100)) + 'limitData:\n   4:\n      offset: 250\n      symetrical: 1\n';
        assert.throws(() => evaluator(text, 'nv14').channel(5), (e) => e instanceof Unevaluable && e.reason === 'LIMITS');
    });
    test('the CRSF centre is moved by the position in the link, not by the model channel', () => {
        const text = 'mixData:\n' + [0, 4, 12].map((ch) => ` -\n   destCh: ${ch}\n   srcRaw: ${ch ? 'SA' : 'Ail'}\n   weight: 100\n`).join('');
        const at = (index, start) => createEvaluator({ model: parseEdgetxYaml(`${text}limitData:\n   ${index}:\n      ppmCenter: -400\n`), radio: RADIO, board: 'x10', start });
        const limits = (e) => e instanceof Unevaluable && e.reason === 'LIMITS';
        assert.throws(() => at(4, 8).channel(13), limits);          // CH5 of the link = model CH13, centre of index 4
        assert.deepEqual([0, 1, 2].map((SA) => at(12, 8).channel(13).output({ SA })), [-1024, 0, 1024]);
        assert.throws(() => at(4, 0).channel(5), limits);
        const modelText = replaced('mixData:', 'moduleData:\r\n   0:\r\n      type: TYPE_CROSSFIRE\r\n      channelsStart: 8\r\nmixData:',
            HORUS.yaml.replace(/destCh: (\d+)/g, (m, ch) => `destCh: ${Number(ch) + 8}`).replace(/limitData[^]*/, 'limitData:\r\n   6:\r\n      ppmCenter: -400\r\n'));
        assert.deepEqual([openChannels({ modelText }), cells(7, { modelText })], [[7], 'LIMITS']);
    });
    test('old inputs: carryTrim is the trim source (0 = its stick, 1 = none, -n = trim n)', () => {
        const at = (rest) => values(`mixData:\n${mix('I3', weight(100))}expoData:\n -\n   srcRaw: SA\n   mode: 3\n   chn: 3\n   weight: 100\n${rest}`);
        ['', '   carryTrim: 0\n', '   carryTrim: 1\n', '   trimSource: 1\n', '   carryTrim: 1\n   trimSource: 1\n'].forEach((rest) => assert.deepEqual(at(rest), [-1024, 0, 1024]));
        const reason = (code) => (e) => e instanceof Unevaluable && e.reason === code;
        ['   carryTrim: -5\n', '   trimSource: -1\n'].forEach((rest) => assert.throws(() => at(rest), reason('TRIM'), rest));
        ['   carryTrim: 0\n   trimSource: 1\n', '   carryTrim: 60\n', '   trimSource: 59\n'].forEach((rest) => assert.throws(() => at(rest), reason('UNKNOWN'), rest));
    });
    test('numbers wider than their field and fields in another order are not guessed', () => {
        const base = 'mixData:\n' + mix('SA', weight(100));
        const input = (rest) => `mixData:\n${mix('I3', weight(100))}expoData:\n -\n   srcRaw: SA\n   weight: 100\n${rest}`;
        const good = input('   mode: 3\n   chn: 3\n');
        assert.deepEqual(values(good), [-1024, 0, 1024]);
        const logic = (block) => `mixData:\n${mix('ls(1)', weight(100))}logicalSw:\n   0:\n${block}`;
        assert.deepEqual(values(logic('      func: FUNC_AND\n      def: "SA2,ON"\n')), [-1024, -1024, 1024]);
        for (const text of [
            base + 'limitData:\n   4:\n      revert: 2\n',            // stored as 0
            base + 'limitData:\n   4:\n      symetrical: 2\n',
            base + ' -\n   destCh: 36\n   srcRaw: MAX\n   weight: 100\n', // stored as 4
            input('   mode: 7\n   chn: 3\n'),
            good + ' -\n   srcRaw: MAX\n   weight: 100\n   mode: 3\n   chn: 35\n',
            good.replace('expoData:\n', 'expoData:\n -\n   srcRaw: SA\n   chn: 1\n   mode: 4\n'),   // stored as 0, ends the list
            logic('      def: "SA2,ON"\n      func: FUNC_AND\n'),      // read as a comparison of two sources
        ]) {
            assert.throws(() => values(text), (e) => e instanceof Unevaluable && e.reason === 'UNKNOWN', text);
        }
        assert.throws(() => values('mixData:\n -\n   destCh: 4\n   srcRaw: SA \n   weight: 100\n'), (e) => e instanceof Unevaluable && e.reason === 'SOURCE');
        assert.throws(() => values('mixData:\n' + mix('ch(32)', weight(100))), (e) => e instanceof Unevaluable && e.reason === 'SOURCE');
        const fn = (block) => evaluator(`${base}customFn:\n   0:\n      swtch: "SA2"\n${block}`).channel(5);
        fn('      func: OVERRIDE_CHANNEL\n      def: "20,100,1"\n');
        assert.throws(() => fn('      def: "20,100,1"\n      func: OVERRIDE_CHANNEL\n'), (e) => e instanceof Unevaluable && e.reason === 'OVERRIDE');
        assert.throws(() => fn('      def: "sticks,1"\n      func: TRAINER\n'), (e) => e instanceof Unevaluable && e.reason === 'TRAINER');
    });
    test('inputs: weight, offset, side, first active line wins', () => {
        const expo = (rest) => ` -\n   srcRaw: SA\n   chn: 3\n${rest}`;
        const head = 'mixData:\n' + mix('I3', weight(100)) + 'expoData:\n';
        assert.deepEqual(values(head + expo('   mode: 3\n   weight: 50\n   offset: 10\n')), [-410, 102, 614]);
        assert.deepEqual(values(head + expo('   mode: 2\n   weight: 100\n')), [0, 0, 1024]);
        assert.deepEqual(values(head + expo('   mode: 3\n   weight: 25\n   swtch: SA2\n') + expo('   mode: 3\n   weight: 100\n')), [-1024, 0, 256]);
    });
    test('logical switches without memory', () => {
        const ls = (func, def, rest = '') => values(`mixData:\n${mix('ls(1)', weight(100))}logicalSw:\n   0:\n      func: ${func}\n      def: "${def}"\n${rest}`)
            .map((v) => v > 0);
        assert.deepEqual(ls('FUNC_AND', '!SA0,!SA1'), [false, false, true]);
        assert.deepEqual(ls('FUNC_OR', 'SA0,SA1'), [true, true, false]);
        assert.deepEqual(ls('FUNC_XOR', 'SA0,ON'), [false, true, true]);
        assert.deepEqual(ls('FUNC_VPOS', 'SA,0'), [false, false, true]);
        assert.deepEqual(ls('FUNC_VNEG', 'SA,50'), [true, true, false]);
        assert.deepEqual(ls('FUNC_APOS', 'SA,50'), [true, false, true]);
        assert.deepEqual(ls('FUNC_ANEG', 'SA,50'), [false, true, false]);
        assert.deepEqual(ls('FUNC_VEQUAL', 'SA,100'), [false, false, true]);
        assert.deepEqual(ls('FUNC_GREATER', 'SA,MIN'), [false, true, true]);
        assert.deepEqual(ls('FUNC_OR', 'SA0,SA1', '      andsw: "!SA1"\n'), [true, false, false]);
    });
    test('older file without semver: S1, LS, RS, unquoted, fields left out, dash in front of the key', () => {
        const old = (src) => evaluator(`header:\n  name: Old one\nmixData:\n  - weight: 100\n    srcRaw: ${src}\n    destCh: 4\n`).channel(5);
        for (const [name, id] of [['S1', 'P1'], ['S2', 'P3'], ['LS', 'SL1'], ['RS', 'SL2'], ['SL1', 'SL1']]) {
            assert.deepEqual(old(name).controls.map((c) => c.id), [id]);
            assert.equal(old(name).output({ [id]: -300 }), -300);
        }
        // S1 is no name of the GX12 and no one looked up for other boards
        assert.throws(() => evaluator('mixData:\n' + mix('S1', weight(100)), 'gx12').channel(5), (e) => e instanceof Unevaluable && e.reason === 'MIX_END');
    });
    test('an old file on the radio, loaded', () => {
        // The channels of the Custom model of stage mission: only switches with a mode, SB 8, SC 9, SE 10, SH 11
        const modelText = 'header:\n  name: Old\nmixData:\n' + ['Ail', 'Ele', 'Thr', 'Rud', 'SF', 'SA', 'SD', 'SB', 'SC', 'SE', 'SH']
            .map((src, i) => `  - destCh: ${i}\n    srcRaw: ${src}\n    weight: 100\n`).join('');
        const result = load({ modelText });
        assert.deepEqual([result.overrides, result.name, result.skipped], [stageCells('horus', 'mission'), 'Old', []]);
        const knob = load({ modelText: modelText.replace('srcRaw: SF', 'srcRaw: LS') });
        // ARM on a slider: CH5 is one bit, so its upper half arms
        assert.deepEqual([knob.skipped, knob.knobs, knob.overrides.SF], [[], { LS: { steps: [null, ARM] } }, { 1: null }]);
    });
    test('a source the radio does not know counts by channel, not by its place in the file', () => {
        const row = (destCh, src) => ` -\n   destCh: ${destCh}\n   srcRaw: ${src}\n   weight: 100\n`;
        const model = parseEdgetxYaml('mixData:\n' + row(0, 'Ail') + row(4, 'SA') + row(6, 'SC') + row(5, 'SL1'));
        const on = (board) => createEvaluator({ model, radio: parseEdgetxYaml(radioYml(board === 'x10' ? 'horus' : board)), board });
        const lost = (e) => e instanceof Unevaluable && e.reason === 'MIX_END';
        assert.throws(() => on('pocket').channel(7), lost);
        assert.throws(() => on('pocket').channel(6), lost);
        assert.deepEqual(on('pocket').channel(5).controls.map((c) => c.id), ['SA']);
        assert.deepEqual(on('x10').channel(7).controls.map((c) => c.id), ['SC']);
    });
    test('a source the radio does not know: without a colour display the mixer stops there (mixer.cpp:867-872)', () => {
        const row = (destCh, src) => ` -\n   destCh: ${destCh}\n   srcRaw: ${src}\n   weight: 100\n`;
        const reasons = (transmitter, src, board) => {
            const model = `mixData:\n${row(0, 'Ail') + row(4, 'SC') + row(5, src) + row(6, 'SB') + row(7, 'Thr') + row(8, 'ch(6)') + row(9, 'ch(4)').replace('9', '3')}`;
            const e = createEvaluator({ model: parseEdgetxYaml(model), radio: parseEdgetxYaml(radioYml(transmitter, {}, board)), board: board || BOARDS[transmitter] });
            const why = (fn) => {
                try {
                    fn();
                    return '';
                } catch (err) {
                    return err.reason;
                }
            };
            return [5, 6, 7, 9, 1, 8].map((ch) => why(() => e.channel(ch)));
        };
        // CH1 and CH8 are sticks: read, not computed
        const [END, SOURCE, STICK] = ['MIX_END', 'SOURCE', 'STICK'];
        const stopped = ['', END, END, END, STICK, END];
        const all = ['', '', '', '', STICK, STICK];
        ['SL1', 'P3', 'P2', 'SH', 'NONE', '""', 'EXT1', 'GR1', 'SW1', 'I32', 'ls(65)', 'ch(32)', 'NewThing'].forEach((src) => assert.deepEqual(reasons('pocket', src), stopped, src));
        ['SL5', 'SL3', 'P3'].forEach((src) => assert.deepEqual(reasons('gx12', src), stopped, src));
        ['P1', 'S1', 'SL5', 'NewThing'].forEach((src) => assert.deepEqual(reasons('horus', src, 'nv14'), stopped, src));
        // known sources do not stop it, computed or not
        ['P1', 'POT1', '"!SB"', 'MAX'].forEach((src) => assert.deepEqual(reasons('pocket', src), all, src));
        assert.deepEqual(reasons('pocket', 'gv(0)'), all);
        assert.deepEqual(reasons('pocket', 'T1'), ['', 'TRIM', '', '', STICK, STICK]);
        ['SL1', 'SL2', 'P2', 'SW3'].forEach((src) => assert.equal(reasons('gx12', src)[2], '', src));
        // with a colour display only the line itself is lost
        ['SL5', 'P4', 'EXT3', 'NewThing', 'NONE'].forEach((src) => assert.deepEqual(reasons('horus', src), ['', SOURCE, '', '', STICK, STICK], src));
    });
    test('knobs of a board that is not looked up: only those its radio.yml lists', () => {
        const radio = parseEdgetxYaml(radioYml('horus', {}, 'nv14') + 'calib:\n   P4:\n      mid: 2\npotsConfig:\n   P1:\n      type: with_detent\n   P2:\n      type: multipos_switch\n   P4:\n      type: multipos_switch\n');
        const at = (src) => createEvaluator({ model: parseEdgetxYaml('mixData:\n' + mix(src, weight(100))), radio, board: 'nv14' }).channel(5);
        assert.equal(at('P1').output({ P1: 77 }), 77);
        assert.throws(() => at('P2'), Unevaluable);
        assert.throws(() => at('P3'), Unevaluable);
        assert.deepEqual([0, 1, 2].map((P4) => at('P4').output({ P4 })), [-1024, 0, 1024]);        // three steps; P2 is not calibrated
    });
    test('GX12: the six buttons are one group, a group that can be off has one state more', () => {
        const wizard = wizardModel('gx12');
        const at = (yaml) => createEvaluator({ model: parseEdgetxYaml(yaml), radio: parseEdgetxYaml(radioYml('gx12')), board: 'gx12' }).control('GR1').positions.map((p) => p.label);
        assert.deepEqual(at(wizard.yaml), ['1', '2', '3', '4', '5', '6']);
        assert.deepEqual(at(replaced('v: 1', 'v: 0', wizard.yaml)), ['1', '2', '3', '4', '5', '6', 'Off']);
        assert.throws(() => at(wizard.yaml.slice(0, wizard.yaml.indexOf('customSwitches:'))), Unevaluable);
    });
});

// Own models: CH5 (or CH6) is MAX with a global variable as weight, as many models put their flight modes on one channel.
// By hand, default limits: 90 % -> weight 2304 -> 235930 -> 922; 60 % -> 614; 30 % -> 307; 100 % -> 1024; the same below zero
describe('global variables', () => {
    const RADIO = 'board: x10\nswitchConfig:\n' + ['SA', 'SB', 'SC', 'SD'].map((name) => `   ${name}:\n      type: 3POS\n`).join('');
    const block = (key, list) => `${key}:\n` + Object.entries(list).map(([i, rows]) => `   ${i}:\n` + rows.map((row) => `      ${row}\n`).join('')).join('');
    const fn = (swtch, def, func = 'ADJUST_GVAR') => [`swtch: "${swtch}"`, `func: ${func}`, `def: "${def}"`];
    const functions = (list) => block('customFn', list);
    const logic = (...list) => block('logicalSw', list.map(([func, def, ...rest]) => [`func: ${func}`, `def: "${def}"`, ...rest]));
    const gvals = (...values) => ['gvars:', ...values.flatMap((v, i) => (v === null ? [] : [`   ${i}:`, `      val: ${v}`]))];
    const modes = (list) => block('flightModeData', list);
    const on = (weight, src = 'MAX', rest = '') => `mixData:\n -\n   destCh: 4\n   srcRaw: "${src}"\n   weight: ${weight}\n${rest}`;
    // Output per state, the reason where there is none; one string when the channel cannot be built
    const outputs = (text, id = 'SA', { radio = RADIO, states = [0, 1, 2].map((i) => ({ SA: 0, SB: 0, SC: 0, SD: 0, [id]: i })) } = {}) => {
        const why = (get) => {
            try {
                return get();
            } catch (e) {
                if (!(e instanceof Unevaluable)) throw e;
                return `${e.reason} ${e.detail}`;
            }
        };
        const channel = why(() => createEvaluator({ model: parseEdgetxYaml(text), radio: parseEdgetxYaml(radio), board: 'x10' }).channel(5));
        return typeof channel === 'string' ? channel : states.map((state) => why(() => channel.output(state)));
    };
    const HOLD = 'GVAR_HOLD GV1';
    // -100 with SA up, 0 in the middle, 100 down
    const SET = { 4: fn('SA0', '0,Cst,-100,1'), 5: fn('SA1', '0,Cst,0,1'), 6: fn('SA2', '0,Cst,100,1') };

    describe('seven values on three switches', () => {
        // SD down 90 %; SB down -90 %; SD up -60 %; SB up -30 %; all in the middle: SA 0, 30, 60 %
        const LOGIC = logic(['FUNC_AND', 'SD2,ON'], ['FUNC_AND', 'SB2,!SD2'], ['FUNC_AND', 'SD0,!SB2'], ['FUNC_AND', 'SB0,SD1'],
            ['FUNC_AND', 'SB1,SD1', 'andsw: "SA0"'], ['FUNC_AND', 'SB1,SD1', 'andsw: "SA1"'], ['FUNC_AND', 'SB1,SD1', 'andsw: "SA2"']);
        const VALUES = [90, -90, -60, -30, 0, 30, 60];
        const OUTPUTS = [922, -922, -614, -307, 0, 307, 614];
        const meant = ({ SA, SB, SD }) => {
            if (SD === 2) return 0;
            if (SB === 2) return 1;
            if (SD === 0) return 2;
            return SB === 0 ? 3 : 4 + SA;
        };
        const model = (prec, change = (x) => x) => change(on('GV3').replace('destCh: 4', 'destCh: 5') + LOGIC
            + functions(Object.fromEntries(VALUES.map((v, i) => [20 + i, fn(`L${i + 1}`, `2,Cst,${v * (prec ? 10 : 1)},1`)])))
            + block('gvars', { 2: ['name: "Pos"', `min: ${prec ? 124 : 924}`, `max: ${prec ? 124 : 924}`, 'popup: 0', `prec: ${prec}`, 'unit: 0'] })
            + modes({ 0: ['swtch: "NONE"', ...gvals(0, 0, prec ? 600 : 60)], 1: ['swtch: "L4"'], 2: ['swtch: "!L1"', 'fadeIn: 0'] }));
        const range = (id, channel, start, end) => ({ id, auxChannelIndex: channel - 5, range: { start, end } });
        const { HORIZON, NAV_COURSE_HOLD, BEEPER } = BOX;
        const RANGES = [range(NAV_RTH, 6, 1900, 2100), range(MANUAL, 6, 900, 1100), range(NAV_POSHOLD, 6, 1125, 1250), range(NAV_COURSE_HOLD, 6, 1300, 1400),
            range(HORIZON, 6, 1600, 1700), range(ANGLE, 6, 1750, 1850)];
        const inFc = (modelText, ranges = RANGES) => cells(6, { modelText, linkChannels: 16, fc: { ranges } });
        const stateOf = (where) => Object.fromEntries(where.split(' + ').map((part) => [part.slice(0, 2), ['Up', 'Mid', 'Down'].indexOf(part.slice(3))]));

        test('each of the 27 positions gives the value of its function, whole numbers and one decimal', () => {
            for (const prec of [0, 1]) {
                const channel = createEvaluator({ model: parseEdgetxYaml(model(prec)), radio: parseEdgetxYaml(RADIO), board: 'x10' }).channel(6);
                assert.deepEqual(channel.controls.map((c) => c.id).sort(), ['SA', 'SB', 'SD']);
                for (let i = 0; i < 27; i++) {
                    const state = { SA: i % 3, SB: Math.floor(i / 3) % 3, SD: Math.floor(i / 9) };
                    assert.equal(channel.output(state), OUTPUTS[meant(state)], JSON.stringify(state));
                }
            }
        });

        test('what INAV receives in each of them', () => {
            // CRSF 992 +- value * 4 / 5 -> 1729, 255, 501, 747, 992, 1237, 1483; * 1024 / 1639 + 881
            const US = [1961, 1040, 1194, 1347, 1500, 1653, 1807];
            const MODES = [[NAV_RTH], [MANUAL], [NAV_POSHOLD], [NAV_COURSE_HOLD], [], [HORIZON], [ANGLE]];
            for (const prec of [0, 1]) {
                const found = inFc(model(prec));
                assert.equal(found.length, 27);
                found.forEach(([where, us, ids, reason]) => {
                    const i = meant(stateOf(where));
                    assert.deepEqual([ids, reason, us[0] <= US[i] && US[i] <= us[1] && us[1] - us[0] < 2], [MODES[i], null, true], `${where} ${us}`);
                });
            }
        });

        test('a mode between the values is never on; one function missing leaves only its positions open', () => {
            const ranges = RANGES.concat(range(BEEPER, 6, 1420, 1460));
            assert.equal(inFc(model(0), ranges).some((cell) => cell[2].includes(BEEPER) || cell[3]), false);
            inFc(model(0, (text) => replaced('swtch: "L3"', 'swtch: "OFF"', text)), ranges)
                .forEach(([where, us, , reason]) => assert.deepEqual([us === null, reason], meant(stateOf(where)) === 2 ? [true, 'GVAR_HOLD'] : [false, null], where));
        });
    });

    test('no function on: that position keeps what was there before', () => {
        const { 4: up, 6: down } = SET;
        assert.deepEqual(outputs(on('GV1') + functions({ 4: up, 6: down })), [-1024, HOLD, 1024]);
        assert.deepEqual(outputs(on('GV1') + functions(SET)), [-1024, 0, 1024]);
        // also when every function has the stored value, or when the only one is never on for long
        assert.deepEqual(outputs(on('GV1') + functions({ 4: fn('SA0', '0,Cst,50,1') }) + modes({ 0: gvals(50) })), [512, HOLD, HOLD]);
        assert.deepEqual(outputs(on('GV1') + functions({ 4: fn('L1', '0,Cst,50,1') }) + logic(['FUNC_AND', 'SA0,SA2'])), [HOLD, HOLD, HOLD]);
        const modelText = replaced(line(4, 'SF'), line(4, 'MAX').replace('100', 'GV1')) + functions({ 4: fn('L1', '0,Cst,50,1') }) + logic(['FUNC_AND', 'SA0,SA2']);
        assert.equal(cells(5, { modelText }).every(([, us, , reason]) => us === null && reason === 'GVAR_HOLD'), true);
        assert.deepEqual(load({ modelText }).skipped.map((e) => [e.code, e.sw, e.pos, e.ids, e.reason]), [0, 1, 2].map((pos) => ['CORE_OPEN', 'SA', pos, [ARM], 'GVAR_HOLD']));
        // a line that is off does not ask for it
        assert.deepEqual(outputs(on('GV1', 'MAX', '   swtch: "!SA1"\n') + functions({ 4: up, 6: down })), [-1024, 0, 1024]);
    });

    test('that position of ARM is never taken as known', () => {
        const arm = (list) => replaced(line(4, 'SF'), line(4, 'MAX').replace('100', 'GV1')) + functions(list);
        const both = { 0: fn('SF0', '0,Cst,-100,1'), 1: fn('SF2', '0,Cst,100,1') };
        assert.deepEqual([modesAt(5, { modelText: arm(both) }), load({ modelText: arm(both) }).skipped], [[['SF Up', []], ['SF Down', [ARM]]], []]);
        assert.deepEqual(modesAt(5, { modelText: arm({ 0: both[0] }) }), [['SF Up', []], ['SF Down', 'GVAR_HOLD']]);
        assert.deepEqual(modesAt(5, { modelText: arm({ 1: both[1] }) }), [['SF Up', 'GVAR_HOLD'], ['SF Down', [ARM]]]);
        // never seen on, or never seen off
        for (const i of [0, 1]) assert.deepEqual(left(load({ modelText: arm({ [i]: both[i] }) })), [['CORE_OPEN', [ARM], 'GVAR_HOLD']]);
    });

    test('several functions on: the highest number counts, whatever the order in the file', () => {
        const always = fn('ON', '0,Cst,20,1');
        const down = fn('SA2', '0,Cst,80,1');
        // 20 % -> 512 -> 52429 -> 205; 80 % -> 2048 -> 209715 -> 819
        assert.deepEqual(outputs(on('GV1') + functions({ 3: always, 10: down })), [205, 205, 819]);
        assert.deepEqual(outputs(on('GV1') + functions({ 3: down, 10: always })), [205, 205, 205]);
        const text = (first, second) => `customFn:\n   ${first[0]}:\n${first[1].map((x) => `      ${x}\n`).join('')}   ${second[0]}:\n${second[1].map((x) => `      ${x}\n`).join('')}`;
        assert.deepEqual(outputs(on('GV1') + text([10, down], [3, always])), [205, 205, 819]);
        assert.deepEqual(outputs(on('GV1') + text([9, down], [10, always])), [205, 205, 205]);
    });

    test('functions that are switched off do not count', () => {
        const stored = modes({ 0: gvals(50) });
        for (const def of ['0,Cst,-100,0', '0,IncDec,10,0', '0,Src,SB,0']) assert.deepEqual(outputs(on('GV1') + stored + functions({ 0: fn('SA0', def) })), [512, 512, 512], def);
        for (const swtch of ['OFF', '!ON', 'NONE']) assert.deepEqual(outputs(on('GV1') + stored + functions({ 0: fn(swtch, '0,Cst,-100,1') })), [512, 512, 512], swtch);
        // the older form without the last number is on
        assert.deepEqual(outputs(on('GV1') + stored + functions({ 0: fn('ON', '0,Cst,0') })), [0, 0, 0]);
        // the whole tab, in the model or in the radio settings
        const set = on('GV1') + stored + functions(SET);
        assert.deepEqual(outputs(set + 'modelSFDisabled: OFF\n'), [512, 512, 512]);
        assert.deepEqual(outputs(set + 'modelSFDisabled: GLOBAL\n', 'SA', { radio: `${RADIO}modelSFDisabled: 1\n` }), [512, 512, 512]);
        assert.deepEqual(outputs(set + 'modelSFDisabled: ON\n', 'SA', { radio: `${RADIO}modelSFDisabled: 1\n` }), [-1024, 0, 1024]);
        assert.equal(outputs(set + 'modelSFDisabled: 1\n'), 'UNKNOWN modelSFDisabled');
    });

    test('functions of the radio settings change it as well, before those of the model', () => {
        const radio = RADIO + functions({ 63: fn('SA2', '0,Cst,60,1') });
        const at = (text, setting = '') => outputs(on('GV1') + text, 'SA', { radio: radio + setting });
        assert.deepEqual(at(''), [HOLD, HOLD, 614]);
        assert.deepEqual(at(functions(SET)), [-1024, 0, 1024]);
        assert.deepEqual(at(functions({ 0: fn('!SA2', '0,Cst,30,1') })), [307, 307, 614]);
        for (const off of ['noGlobalFunctions: 1\n', 'radioGFDisabled: OFF\n']) assert.deepEqual(at(off), [0, 0, 0], off);
        assert.deepEqual(at('', 'radioGFDisabled: 1\n'), [0, 0, 0]);
        assert.deepEqual(at('radioGFDisabled: ON\n', 'radioGFDisabled: 1\n'), [HOLD, HOLD, 614]);
        assert.equal(outputs(on('GV1') + functions(SET), 'SA', { radio: RADIO + functions({ 0: fn('SB2', '0,IncDec,1,1') }) }), 'GVAR_CHANGED GV1');
    });

    test('changed in steps, from a source, by a memory or by a script: not evaluable at all', () => {
        const also = (entry, rest = '') => outputs(on('GV1') + functions({ ...SET, 0: entry }) + rest);
        for (const def of ['0,IncDec,10,1', '0,IncDec,-10', '0,Src,SB,1', '0,SrcRaw,SB,1', '0,Src,T1,1', '0,Src,lua(0,0)', '0,GVar,gv(1),1', '0,C,50,1']) {
            assert.equal(also(fn('SB2', def)), 'GVAR_CHANGED GV1', def);
        }
        assert.deepEqual(also(fn('SB2', '1,IncDec,10,1')), [-1024, 0, 1024]);         // another variable
        for (const def of ['x,Cst,10,1', '0,Cst,ten,1', '0,Cst,10,1,1', '0,Cst,10,x', '']) assert.equal(also(fn('SB2', def)), 'UNKNOWN ADJUST_GVAR', def);
        assert.equal(outputs(on('GV1') + functions({ ...SET, 64: fn('SB2', '0,Cst,1,1') })), 'UNKNOWN ADJUST_GVAR');
        assert.equal(also(fn('L1', '0,Cst,10,1'), logic(['FUNC_STICKY', 'SB2,SB0'])), 'MEMORY L1');
        assert.equal(also(fn('L1', '0,Cst,10,1'), logic(['FUNC_AND', 'SB2,ON', 'duration: 5'])), 'TIME L1');
        assert.equal(also(fn('TrimThrUp', '0,Cst,10,1')), 'TRIM TrimThrUp');
        assert.equal(also(fn('TELEMETRY_STREAMING', '0,Cst,10,1')), 'TELEMETRY TELEMETRY_STREAMING');
        assert.equal(also(fn('ONE', '0,Cst,10,1')), 'SOURCE ONE');
        // its own switch hangs on the variable
        assert.equal(also(fn('L1', '0,Cst,10,1'), logic(['FUNC_VPOS', 'gv(0),5'])), 'LOOP GV1');
    });

    test('a Lua script can change it', () => {
        const zones = (name) => `zones:\n            0:\n               widgetName: "${name}"\n`;
        const screen = (name) => `screenData:\n   0:\n      LayoutId: "Layout1x1"\n      layoutData:\n         ${zones(name)}`;
        const top = (name) => `topbarData:\n   ${zones(name)}`;
        for (const [rest, name] of [
            ['scriptsData:\n   0:\n      file: "mix"\n      name: ""\n', 'mix'], [screen('Map'), 'Map'], [top('Map'), 'Map'],
            ['screens:\n   1:\n      type: SCRIPT\n', 'SCRIPT'],
        ]) {
            assert.equal(outputs(on('GV1') + functions(SET) + rest), `LUA ${name}`, rest);
            assert.equal(outputs(on('GV1') + rest), `LUA ${name}`, rest);
            assert.deepEqual(outputs(on(100, 'SA') + rest), [-1024, 0, 1024]);
        }
        for (const func of ['PLAY_SCRIPT', 'RGB_LED']) {
            const script = { 1: fn('SB2', 'tune,1,1x', func) };
            assert.equal(outputs(on('GV1') + functions({ ...SET, ...script })), 'LUA tune');
            assert.equal(outputs(on('GV1') + functions(SET), 'SA', { radio: RADIO + functions(script) }), 'LUA tune');
        }
        const own = screen('Outputs') + top('Radio Info') + 'scriptsData:\n   0:\n      file: ""\nscreens:\n   0:\n      type: VALUES\n';
        assert.deepEqual(outputs(on('GV1') + functions(SET) + own), [-1024, 0, 1024]);
    });

    test('decimals, sign, limits', () => {
        const data = (prec, limits = 0) => block('gvars', { 0: [`min: ${limits}`, `max: ${limits}`, `prec: ${prec}`] });
        const one = (weight, value, rest) => outputs(on(weight) + functions({ 0: fn('ON', `0,Cst,${value},1`) }) + rest)[0];
        // 45.5 % -> 455 tenths -> 1165 -> 119296 -> 466; 45 tenths -> 4.5 % -> 115 -> 11776 -> 46; 45 % -> 1152 -> 117965 -> 461
        assert.equal(one('GV1', 455, data(1)), 466);
        assert.equal(one('GV1', 45, data(1)), 46);
        assert.equal(one('GV1', 45, data(0)), 461);
        ['-GV1', '"!gv(0)"'].forEach((weight) => assert.equal(one(weight, 455, data(1)), -466));
        assert.equal(one('"gv(0)"', 455, data(1)), 466);
        // as offset: 45.5 % -> 4659 -> 466
        assert.deepEqual(outputs(on('0', 'MAX', '   offset: GV1\n') + functions({ 0: fn('ON', '0,Cst,455,1') }) + data(1))[0], 466);
        // the channel stops at 100 %, the variable does not: half of 160 % is 80 %
        assert.equal(outputs(on('GV1', 'SB') + ' -\n   destCh: 4\n   srcRaw: MAX\n   weight: 50\n   mltpx: MUL\n' + functions({ 0: fn('ON', '0,Cst,160,1') }) + data(0), 'SB')[2], 819);
        // limits stored as distance from -1024 and 1024: 924 = -100 and 100
        assert.equal(one('GV1', 100, data(0, 924)), 1024);
        assert.equal(outputs(on('GV1') + functions({ 0: fn('ON', '0,Cst,101,1') }) + data(0, 924)), 'GVAR_LIMITS GV1');
        assert.deepEqual(outputs(on('GV1') + modes({ 0: gvals(-101) }) + data(0, 924)), ['GVAR_LIMITS GV1', 'GVAR_LIMITS GV1', 'GVAR_LIMITS GV1']);
        assert.equal(outputs(on('GV1') + block('gvars', { 0: ['prec: 2'] })), 'UNKNOWN prec');
        ['GV0', 'GV10', '"gv(9)"'].forEach((weight) => assert.match(outputs(on(weight)), /^GVAR /, weight));
    });

    test('as source: its number as it is; in a logical switch compared as it is', () => {
        const prec = block('gvars', { 0: ['prec: 1'] });
        assert.deepEqual(outputs(on(100, 'gv(0)') + functions(SET) + prec), [-100, 0, 100]);
        assert.deepEqual(outputs(on(100, '!gv(0)') + functions(SET)), [100, 0, -100]);
        const ls = (func, def) => outputs(on(100, 'ls(1)') + functions(SET) + logic([func, def]));
        assert.deepEqual(ls('FUNC_VEQUAL', 'gv(0),100'), [-1024, -1024, 1024]);
        assert.deepEqual(ls('FUNC_VPOS', 'gv(0),99'), [-1024, -1024, 1024]);
        assert.deepEqual(ls('FUNC_VALMOSTEQUAL', 'gv(0),99'), [-1024, -1024, -1024]);
        assert.deepEqual(ls('FUNC_GREATER', 'gv(0),SB'), [1024, 1024, 1024]);           // SB up = -1024
        assert.equal(ls('FUNC_VPOS', '!gv(0),5'), 'UNKNOWN L1');
        // in an input, limited to 100 %: 50 % of SB
        const expo = (weight) => `expoData:\n -\n   srcRaw: SB\n   chn: 3\n   mode: 3\n   weight: ${weight}\n`;
        assert.deepEqual(outputs(on(100, 'I3') + expo('GV1') + modes({ 0: gvals(50) }), 'SB'), [-512, 0, 512]);
        assert.deepEqual(outputs(on(50, 'I3') + expo('-GV1') + modes({ 0: gvals(300) }), 'SB'), [512, 0, -512]);
    });

    describe('flight modes', () => {
        test('each has its own value or a link; missing is a link to mode 0', () => {
            const at = (one, two, rest = '') => outputs(on('GV1') + modes({ 0: gvals(90), 1: ['swtch: "SA1"', ...one], 2: ['swtch: "SA2"', ...two] }) + rest);
            assert.deepEqual(at(gvals(60), gvals(30)), [922, 614, 307]);
            assert.deepEqual(at([], gvals(30)), [922, 922, 307]);
            // the link counts without the mode itself: in mode 2, 1025 is mode 0 and 1026 mode 1; in mode 1, 1026 is mode 2
            assert.deepEqual(at(gvals(60), gvals(1026)), [922, 614, 614]);
            assert.deepEqual(at(gvals(1026), gvals(30)), [922, 307, 307]);
            assert.deepEqual(at(gvals(1026), gvals(1026)), [922, 922, 922]);           // a circle ends at mode 0
            assert.equal(at(gvals(1033), gvals(30)), 'UNKNOWN val');
            assert.equal(outputs(on('GV1') + modes({ 0: gvals(1025) })), 'UNKNOWN val');
            // the lowest number wins
            assert.deepEqual(outputs(on('GV1') + modes({ 0: gvals(90), 1: ['swtch: "!SA0"', ...gvals(60)], 2: ['swtch: "SA2"', ...gvals(30)] })), [922, 614, 614]);
        });

        test('a function writes where the active mode reads, and nowhere else', () => {
            const OWN = { 0: gvals(90), 1: ['swtch: "SA1"', ...gvals(60)], 2: ['swtch: "SA2"', ...gvals(1026)] };
            const by = (swtch, list = OWN, rest = '') => outputs(on('GV1') + modes(list) + functions({ 0: fn(swtch, '0,Cst,30,1') }) + rest);
            // only in mode 1: mode 0 keeps its stored value, mode 2 reads what mode 1 left
            assert.deepEqual(by('FM1'), [922, 307, HOLD]);
            assert.deepEqual(by('FM2'), [922, HOLD, 307]);
            assert.deepEqual(by('FM0'), [307, 614, 614]);
            assert.deepEqual(by('FM5'), [922, 614, 614]);                              // has no switch, is never active
            // on a switch or a logical switch it can hit the mode before
            assert.deepEqual(by('SA1'), [HOLD, 307, HOLD]);
            assert.deepEqual(by('L1', OWN, logic(['FUNC_AND', 'SA1,ON'])), [HOLD, 307, HOLD]);
            // all modes share one value
            assert.deepEqual(by('FM1', { 0: gvals(90), 1: ['swtch: "SA1"'], 2: ['swtch: "SA2"'] }), [HOLD, 307, HOLD]);
            assert.deepEqual(by('ON'), [307, 307, 307]);
        });

        test('lines for some modes only, a mode as switch', () => {
            const two = { 1: ['swtch: "SB2"'], 2: ['swtch: "SA2"'] };
            const line2 = (mask) => on(100, 'MAX') + ` -\n   destCh: 4\n   srcRaw: MIN\n   weight: 100\n   mltpx: REPL\n   flightModes: ${mask}\n`;
            assert.deepEqual(outputs(line2('110000000') + modes(two)), [1024, 1024, -1024]);
            assert.deepEqual(outputs(line2('001000000') + modes(two)), [-1024, -1024, 1024]);
            assert.deepEqual(outputs(line2('000111111') + modes({ ...two, 3: ['swtch: "NONE"'] })), [-1024, -1024, -1024]);
            assert.deepEqual(outputs(line2('111111111') + modes(two)), [1024, 1024, 1024]);
            assert.deepEqual(outputs(on(100, 'MAX', '   swtch: "FM2"\n') + modes(two)), [0, 0, 1024]);
            assert.deepEqual(outputs(on(100, 'MAX', '   swtch: "!FM0"\n') + modes(two)), [0, 0, 1024]);
            assert.deepEqual(outputs(on(100, 'MAX', '   swtch: "FM0"\n')), [1024, 1024, 1024]);
            // an input without a line for the active mode keeps its value
            const expo = 'expoData:\n -\n   srcRaw: MAX\n   chn: 3\n   mode: 3\n   weight: 50\n   flightModes: 100000000\n';
            assert.deepEqual(outputs(on(100, 'I3') + expo + modes(two)), ['INPUT_HOLD I3', 'INPUT_HOLD I3', 512]);
        });

        test('a mode with a memory, a fade, or one that hangs on itself', () => {
            const own = (...rest) => ({ 0: gvals(90), 1: ['swtch: "L1"', ...rest, ...gvals(60)] });
            const sticky = logic(['FUNC_STICKY', 'SA2,SA0']);
            assert.equal(outputs(on('GV1') + modes(own()) + sticky), 'MEMORY L1');
            assert.equal(outputs(on('GV1') + modes(own()) + logic(['FUNC_VPOS', 'gv(0),70'])), 'LOOP GV1');
            const plain = logic(['FUNC_AND', 'SA2,ON']);
            for (const fade of ['fadeIn: 3', 'fadeOut: 3']) {
                assert.equal(outputs(on('GV1') + modes(own(fade)) + plain), 'TIME FM1', fade);
                assert.equal(outputs(on('GV1') + modes({ 1: ['swtch: "L1"', fade] }) + plain + functions(SET)), 'TIME FM1', fade);
                // nothing hangs on the mode
                assert.deepEqual(outputs(on('GV1') + modes({ 0: gvals(90), 1: ['swtch: "L1"', fade] }) + plain), [922, 922, 922], fade);
            }
            assert.deepEqual(outputs(on('GV1') + modes({ 0: gvals(90), 1: ['swtch: "L1"'] }) + sticky), [922, 922, 922]);
        });
    });
});

describe('files from the card are foreign data', () => {
    test('reader: what EdgeTX writes, and nothing guessed', () => {
        const map = parseEdgetxYaml('a: \n   b: "x \\"y\\" \\x41"\n   c: 5\nl: \n -\n   d: 1\n - d: 2\n');
        assert.equal(map.get('a').get('b'), 'x "y" A');
        assert.deepEqual(map.get('l').map((e) => e.get('d')), ['1', '2']);
        ['a: 1\na: 2\n', 'a: 1\n   b: 2\n', 'a:\n   b: 1\n  c: 2\n', 'a: "x\n', 'text\n', '- 5\n', '\tb: 1\n', ' a: 1\n', '\u0000'].forEach((text) => {
            assert.throws(() => parseEdgetxYaml(text), UnreadableYaml, JSON.stringify(text));
        });
        assert.equal(parseEdgetxYaml('__proto__:\n   x: 1\n').get('__proto__').get('x'), '1');
        assert.equal({}.x, undefined);
    });
    test('huge, deep and endless files end quickly', () => {
        const deep = Array.from({ length: 900 }, (_, i) => ' '.repeat(i) + 'a:').join('\n');
        const long = `a: "${'\\'.repeat(400001)}`;
        const start = performance.now();
        [' '.repeat(EDGETX_FILE_MAX + 1), deep, long, 'a:\n'.repeat(100000), ' '.repeat(500000) + 'a'].forEach((text) => assert.throws(() => parseEdgetxYaml(text), UnreadableYaml));
        assert.equal(performance.now() - start < 2000, true);
    });
    test('too many combinations are not evaluable, and fast', () => {
        const add = (src) => line(5, src);
        const knobs = replaced(line(5, 'SA'), add('P1') + add('P3'));
        const switches = replaced(line(5, 'SA'), ['P1', 'SB', 'SC', 'SE', 'SG'].map(add).join('') + line(5, 'MAX', '   mltpx: REPL\r\n'));
        const logical = Array.from({ length: 64 }, (_, i) => `   ${i}:\r\n      func: FUNC_XOR\r\n      def: "${i < 63 ? `L${i + 2},L${i + 2}` : 'SA0,SB0'}"\r\n`).join('');
        const all = HORUS_OLD.replace(/srcRaw: "S([A-H])"\r\n {3}weight: 100\r\n/g, (m) => m + '   swtch: "L1"\r\n')
            .replace(/( -\r\n {3}destCh: (\d+)\r\n {3}srcRaw: "S[A-H]")/g, (m, all1, ch) => `${line(ch, 'P1')}${all1}`) + `logicalSw:\r\n${logical}`;
        const start = performance.now();
        for (const modelText of [switches, knobs]) {
            assert.deepEqual(left(load({ modelText })), [['CORE_OPEN', [ANGLE], 'TOO_COMPLEX'], ['CORE_OPEN', [MANUAL], 'TOO_COMPLEX']]);
        }
        assert.equal(left(load({ modelText: all })).some(([code, ids]) => code.startsWith('CORE_') && ids.includes(ARM)), true);
        assert.equal(performance.now() - start < 5000, true);
    });
    test('name for the list', () => {
        assert.equal(modelNameFromHead('semver: 2.12.5\r\nheader: \r\n   name: "<img src=x>"\r\n   bitmap: ""\r\n'), '<img src=x>');
        assert.equal(modelNameFromHead('header:\n   name: Plain one\n'), 'Plain one');
        assert.equal(modelNameFromHead('timers:\n   name: "no"\n'), null);
        assert.equal(modelNameFromHead('header:\n   name: "cut'), null);
        assert.equal(modelNameFromHead('\u0000\u0001'), null);
    });
    test('names from the card only reach the page as text', () => {
        const tab = readFileSync(new URL('../tabs/auxiliary.js', import.meta.url), 'utf8');
        const part = tab.slice(tab.indexOf('function loadRadioWizardRangeLogic'), tab.indexOf('// ---- Camber and Butterfly'));
        assert.equal(part.includes('function showRadioWizardLoadPreview'), true);
        assert.doesNotMatch(part, /\.html\(|innerHTML|\$\(`/);
    });
});

describe('FrSky links: what INAV receives over SBUS, F.Port, FBUS', () => {
    // By hand: SBUS = 993 + output * 4 / 5, rounded down and up (radioWizardLink.js); INAV us = 5 * SBUS / 8 + 880, SBUS
    // limited to 0..2047 (inav sbus_channels.c:134-145)
    test('the SBUS value of an output, both roundings', () => {
        // 0 -> 993 -> 620.6 -> 1500; 512 -> 409.6 -> 1402 / 1403 -> 1756; 1024 -> 819.2 -> 1812 / 1813 -> 2012 / 2013;
        // -1024 -> -819.2 -> 173 / 174 -> 988; 1536 -> 1228.8 -> 2221 / 2222 -> 2047 -> 2159; -1536 -> below 0 -> 0 -> 880
        assert.deepEqual([0, 512, 1024, -1024, 1536, -1536].map(frskyReceivedMicros),
            [[1500, 1500], [1756, 1756], [2012, 2013], [988, 988], [2159, 2159], [880, 880]]);
    });

    test('CH5 is not one bit, CH6-12 have no Hybrid steps', () => {
        // ExpressLRS: CH5 plain and one bit (Up 173 -> 989, bit 191 -> 1000; Down 1811 -> 2012, bit 1792 -> 2000)
        assert.deepEqual(cells(5, { linkChannels: 16 }).map((cell) => cell[1]), [[989, 1000], [2000, 2012]]);
        ['frsky8', 'frsky16', 'frskyR9'].forEach((link) => {
            assert.deepEqual(cells(5, { linkChannels: link }).map((cell) => cell[1]), [[988, 988], [2012, 2013]], link);
            assert.deepEqual(cells(6, { linkChannels: link }).map((cell) => cell[1]), [[988, 988], [1500, 1500], [2012, 2013]], link);
        });
        // SA on CH5 with a mode at its middle: over ExpressLRS INAV gets 1500 us (plain) or 1000 us (the bit), with the
        // mode and without (reason EDGE); over FrSky 1500 us
        const modelText = replaced(line(4, 'SF'), line(4, 'SA'));
        // (ARM leaves CH5: its border 1500 us would be there)
        const ranges = HORUS.ranges.filter((r) => r.auxChannelIndex !== 0).concat({ id: OSD_ALT_1, auxChannelIndex: 0, range: { start: 1300, end: 1700 } });
        assert.deepEqual(cells(5, { modelText, linkChannels: 16, fc: { ranges } })[1], ['SA Mid', [1000, 1500], [OSD_ALT_1], 'EDGE']);
        assert.deepEqual(cells(5, { modelText, linkChannels: 'frsky16', fc: { ranges } })[1], ['SA Mid', [1500, 1500], [OSD_ALT_1], null]);
        // 50 % on CH7: the Hybrid bin of ExpressLRS 12 is 1725 us, at the border of RTH (1750); FrSky 1756 us
        const half = replaced(line(6, 'SD'), line(6, 'SD').replace('100', '50'));
        assert.equal(cells(7, { modelText: half })[2][3], 'EDGE');
        assert.deepEqual(cells(7, { modelText: half, linkChannels: 'frsky8' })[2], ['SD Down', [1756, 1756], [NAV_RTH], null]);
    });

    test('the channels the link carries', () => {
        assert.deepEqual([cells(9, { linkChannels: 'frsky8' }), open({ linkChannels: 'frsky8' }).actual.channel(9).detail], ['LINK', 8]);
        assert.notEqual(cells(9, { linkChannels: 'frsky16' }), 'LINK');
        const at16 = (link) => open({ linkChannels: link }).actual.channel(16);
        assert.deepEqual([at16('frskyR9').reason, at16('frskyR9').detail], ['LINK', 15]);
        assert.notEqual(at16('frsky16').reason, 'LINK');
        // an ExpressLRS link: its channel count as before
        assert.deepEqual([open({ linkChannels: 8 }).actual.channel(9).detail, at16(12).detail], [8, 12]);
    });
});

test('every reason has its text', () => {
    const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
    const source = ['js/radioSetup/edgetxEval.js', 'js/radioWizardCompare.js', 'js/radioWizardLoad.js'].map((f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')).join('\n');
    const codes = (pattern) => [...new Set([...source.matchAll(pattern)].map((m) => m[1]))];
    const reasons = codes(/(?:\bno\(|new Unevaluable\(|reason: |reason = )'([A-Z_]+)'/g).concat('LUA');
    assert.equal(reasons.length > 25, true);
    reasons.forEach((r) => assert.equal(typeof messages[`auxiliaryRadioCompareReason_${r}`]?.message, 'string', r));
    // and no text is left over
    Object.keys(messages).filter((key) => key.startsWith('auxiliaryRadioCompareReason_'))
        .forEach((key) => assert.equal(reasons.includes(key.slice('auxiliaryRadioCompareReason_'.length)), true, key));
    ['MODEL_GONE', 'MODEL_TOO_LARGE'].forEach((code) => assert.equal(typeof messages[`auxiliaryRadioWizardSdCode_${code}`]?.message, 'string'));
});
