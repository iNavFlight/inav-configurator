/**
 * Knobs and sliders of the Modes & Radio Wizard: js/radioSetup/knobs.js, js/radioWizardKnobs.js and
 * their way into the model, the mode ranges and the avatar. Expected channels, ranges and file text
 * are written by hand.
 *   Core: Horus SF SA SD, GX12 SF SB SE, Pocket SA SB SC on CH5-7. The Custom model, with and
 *   without a knob, gives a channel from CH8 on only to switches with a mode in the chosen stage
 *   (profiles.js) and the overrides: none: no other switch; mission: Horus SB SC SE SH, GX12 SC SG SH GR1,
 *   Pocket SD SE.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
    TEMPLATES, BOX, MODES, KNOB_SOURCES, KNOB_FORBIDDEN_MODES, RADIOS, RC_CHANNEL_COUNT, templateKnobs, sanitizeKnobs, normalizeKnobs, planKnobs, stepThresholds,
    elrsReceivedCrsf, edgetxToCrsf, edgetxOutput, crsfToInavMicros, ELRS_MODES, LEVEL_WEIGHTS, LEVEL_EDGES, checkLevelMargins,
} from '../js/radioSetup/index.js';
import { assignmentModel, presetModel, servoPlanFunctions, knobChoices, setKnob, setKnobStep, encodeKnob, SERVO_FUNCTIONS } from '../js/radioWizardKnobs.js';
import { planApply } from '../js/radioWizardPanel.js';
import { modeGroups } from '../js/radioWizardEdit.js';
import { buildAvatarModel, avatarElement, avatarLiveState } from '../js/radioAvatar.js';
import { renderAvatarSvg, avatarGeometry } from '../js/radioAvatarSvg.js';
import { servoRuleRcChannels } from '../js/radioWizardPreset.js';
import { wizardSystem } from '../js/radioWizardCompare.js';
import { auditSvg } from './helpers/avatarAudit.mjs';
import { TEXTS as BASE_TEXTS } from './helpers/avatarCheck.mjs';
import { withoutBasics } from './helpers/basics.mjs';

const TEXTS = { ...BASE_TEXTS, proportional: (e) => `CH${e.wanted}` };
const { OSD_ALT_1, OSD_ALT_2, OSD_ALT_3, BEEPER, BLACKBOX } = BOX;
const OSD3 = { steps: [OSD_ALT_1, null, OSD_ALT_2] };

const own = (options) => assignmentModel({ transmitter: 'horus', stage: 'none', servoChannels: [], conditionChannels: [], ...options });
const preset = (options) => presetModel({ transmitter: 'horus', preset: 'maidenTuning', servoChannels: [], conditionChannels: [], ...options });
const codes = (view, level) => view.findings.filter((f) => !level || f.level === level).map((f) => f.code);
const switchChannels = (view) => Object.fromEntries(view.rows.filter((r) => r.channel).map((r) => [r.sw, r.channel]));
const knobChannels = (view) => Object.fromEntries(view.knobs.filter((k) => k.channel).map((k) => [k.sw, k.channel]));
const known = MODES.map((m) => m.id);
const apply = (view) => planApply({ view, knownIds: known, auxChannelCount: 12, slotCount: 40 });
const locked = ({ view, edgetx }) => {
    assert.equal(view.hasErrors === true || edgetx.hasErrors === true, true);
    assert.equal(edgetx.ok, false);
    assert.equal(apply(edgetx.fcRanges ? edgetx : view).ok, false);
};

// Mix lines and logical switches of a model text.
function readModel(yaml) {
    const block = (key) => (new RegExp(`(?:^|\\r\\n)${key}:\\r\\n((?:[ ].*\\r\\n)+)`).exec(yaml) || ['', ''])[1];
    const values = (text) => Object.fromEntries([...text.matchAll(/(\w+): "?([^"\r]*)"?/g)].map(([, k, v]) => [k, v]));
    return {
        mixes: block('mixData').split(/^ -\r\n/m).filter(Boolean).map(values),
        logical: block('logicalSw').split(/^ {3}\d+:\r\n/m).filter(Boolean).map(values),
    };
}

// Weight of the winning line of a channel fed by constant levels, for a knob at raw (-1024..1024):
// lines in order, REPL replaces, "a > x" compares with x % of 1024 (EdgeTX mixer.cpp, switches.cpp).
function winningWeight(model, channel, source, raw) {
    let weight = null;
    model.mixes.filter((m) => Number(m.destCh) === channel - 1).forEach((m) => {
        assert.equal(m.srcRaw, 'MAX');
        if (m.swtch) {
            const ls = model.logical[Number(m.swtch.slice(1)) - 1];
            assert.equal(ls.func, 'FUNC_VPOS');
            const [src, percent] = ls.def.split(',');
            assert.equal(src, source);
            if (!(raw > Math.round((Number(percent) * 1024) / 100))) return;
            assert.equal(m.mltpx, 'REPL');
        }
        weight = Number(m.weight);
    });
    return weight;
}

describe('without an assigned knob the models are those of commit 8f4121b9, byte by byte', () => {
    // [ranges, model text], SHA-256 (first 16 digits) made with the code of that commit; the model text without the
    // basic functions (arm lock, timer, flight modes, switch warning: tests/helpers/basics.mjs,
    // radio-basics.test.mjs), which are the only thing added to the files. null: changed on
    // purpose, the Custom model gives no channel to a switch without a mode in it (the file loses
    // those mix lines, the ranges move where such a switch stood in between); CUSTOM_CHANNELS below says
    // by hand where the switches are now. Every preset entry: changed on purpose (IFWG stage 2: OSD on
    // S1, MULTI FUNCTION only while armed, the button chain, in Maiden & Tuning Adj P / Adj V); the hand tables
    // and golden files of radio-setup-presets.test.mjs and radio-ifwg.test.mjs say what they are now. Here only:
    // every state of the FC without an assigned knob gives the same preset.
    const GOLDEN = {
        'horus none': ['11ae7a9291380fee', null],
        'horus none+': [null, null],
        'horus proving': [null, null],
        // the stage has NAV POSHOLD now (Horus SD Up, Pocket SC Up): the ranges by hand in radio-setup-core and -pocket
        'horus proving+': [null, null],
        'horus mission': [null, null],
        'horus mission+': ['a8be33bd22b0b434', 'f80f9fcd2a6ee723'],
        'horus maidenTuning -': [null, null],
        'horus maidenTuning - voice': [null, null],
        'horus maidenTuning 8/10': [null, null],
        'horus maidenTuning 8/10 voice': [null, null],
        'horus flightNav -': [null, null],
        'horus flightNav - voice': [null, null],
        'horus flightNav 8/10': [null, null],
        'horus flightNav 8/10 voice': [null, null],
        // every GX12 Custom entry changed on purpose: ARM on the push buttons SA + SG (CH5 1500-2100, the
        // arm lock's channel, SF free), MISSION CHANGE of the stage on SD instead of SG; the hand golden of
        // radio-setup-edgetx.test.mjs and CUSTOM_CHANNELS below say what they are now
        'gx12 none': [null, null],
        'gx12 none+': [null, null],
        'gx12 proving': [null, null],
        'gx12 proving+': [null, null],
        'gx12 mission': [null, null],
        'gx12 mission+': [null, null],
        'gx12 maidenTuning -': [null, null],
        'gx12 maidenTuning - voice': [null, null],
        'gx12 maidenTuning 8/10': [null, null],
        'gx12 maidenTuning 8/10 voice': [null, null],
        'gx12 flightNav -': [null, null],
        'gx12 flightNav - voice': [null, null],
        'gx12 flightNav 8/10': [null, null],
        'gx12 flightNav 8/10 voice': [null, null],
        'pocket none': ['11ae7a9291380fee', null],
        'pocket none+': ['e46be8a33af16a60', null],
        'pocket proving': [null, 'e3fd070ced92fc14'],
        'pocket proving+': [null, 'e3fd070ced92fc14'],
        'pocket mission': ['b08aee4ba2443522', 'e3fd070ced92fc14'],
        'pocket mission+': ['ce10b12bc9fb7d74', 'e3fd070ced92fc14'],
        'pocket maidenTuning -': [null, null],
        'pocket maidenTuning - voice': [null, null],
        'pocket maidenTuning 8/10': [null, null],
        'pocket maidenTuning 8/10 voice': [null, null],
        'pocket flightNav -': [null, null],
        'pocket flightNav - voice': [null, null],
        'pocket flightNav 8/10': [null, null],
        'pocket flightNav 8/10 voice': [null, null],
    };
    const sha = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);
    // GX12: SF Mid (free; SA, the free button before, is half of the ARM pair now)
    const CHANGES = { horus: { SB: { 1: 13 }, SG: { 2: 26 } }, gx12: { SF: { 1: 13 } }, pocket: { SD: { 0: 13 } } };
    const common = { rcMap: [0, 1, 3, 2], modelName: 'Test' };
    // Nothing assigned, also with servo rules, triggers or nothing read; a knob with empty steps and one
    // on a channel the FC does not read are no sources either. The Custom model only without servo or
    // condition channels: its switches leave those free (tests of the Custom model below).
    const FC_STATES = [
        { servoChannels: [], conditionChannels: [] }, { servoChannels: [8, 10], conditionChannels: [9] }, { servoChannels: null, conditionChannels: null },
        { servoChannels: [8, 10], conditionChannels: [], knobs: { S1: { steps: [null, null] } } },
        { servoChannels: [8, 10], conditionChannels: [], knobs: { S1: { channel: 11 } } },
    ];
    const CUSTOM_STATES = [FC_STATES[0], FC_STATES[2]];
    // Switches behind the core: the stage's cells (profiles.js) plus CHANGES, in inventory order from CH8
    const CUSTOM_CHANNELS = {
        'horus none': {}, 'horus none+': { SB: 8, SG: 9 },
        'horus proving': { SC: 8, SE: 9, SG: 10 }, 'horus proving+': { SB: 8, SC: 9, SE: 10, SG: 11 },
        'horus mission': { SB: 8, SC: 9, SE: 10, SH: 11 }, 'horus mission+': { SB: 8, SC: 9, SE: 10, SG: 11, SH: 12 },
        'gx12 none': {}, 'gx12 none+': { SF: 8 }, 'gx12 proving': { SC: 8, SF: 9 }, 'gx12 proving+': { SC: 8, SF: 9 },
        'gx12 mission': { SC: 8, SD: 9, SH: 10, GR1: 11 }, 'gx12 mission+': { SC: 8, SD: 9, SF: 10, SH: 11, GR1: 12 },
        'pocket none': {}, 'pocket none+': { SD: 8 }, 'pocket proving': { SD: 8, SE: 9 }, 'pocket proving+': { SD: 8, SE: 9 },
        'pocket mission': { SD: 8, SE: 9 }, 'pocket mission+': { SD: 8, SE: 9 },
    };
    const behindCore = (view) => Object.fromEntries(view.rows.filter((r) => r.channel > 7).map((r) => [r.sw, r.channel]));
    const golden = (actual, expected) => actual.map((value, i) => (expected[i] === null ? null : value));
    let checked = 0;
    const presetSeen = {};
    // The templates of that commit; the beta transmitters have hand-derived tests of their own (radio-beta.test.mjs)
    ['horus', 'gx12', 'pocket'].forEach((transmitter) => {
        test(transmitter, () => {
            FC_STATES.forEach((fc) => {
                if (CUSTOM_STATES.includes(fc)) ['none', 'proving', 'mission'].forEach((stage) => ['', '+'].forEach((changed) => {
                    const { view, edgetx } = assignmentModel({ transmitter, stage, overrides: changed ? CHANGES[transmitter] : {}, ...common, ...fc });
                    const key = `${transmitter} ${stage}${changed}`;
                    assert.deepEqual(golden([sha(view.fcRanges), sha(withoutBasics(edgetx.yaml))], GOLDEN[key]), GOLDEN[key], key);
                    assert.deepEqual(behindCore(view), CUSTOM_CHANNELS[key], key);
                    assert.equal(edgetx.ok, true);
                    checked++;
                }));
                ['maidenTuning', 'flightNav'].forEach((name) => [[], [8, 10]].forEach((reservedChannels) => [false, 'en'].forEach((voice) => {
                    const { edgetx } = presetModel({ transmitter, preset: name, reservedChannels, voice, ...common, ...fc });
                    const key = `${transmitter} ${name} ${reservedChannels.join('/') || '-'}${voice ? ' voice' : ''}`;
                    const got = [sha(edgetx.fcRanges), sha(edgetx.yaml)];
                    if (GOLDEN[key][0] === null) {
                        if (!presetSeen[key]) presetSeen[key] = got;
                        assert.deepEqual(got, presetSeen[key], `${key}: the same in every state of the FC`);
                    } else assert.deepEqual([got[0], sha(withoutBasics(edgetx.yaml))], GOLDEN[key], key);
                    // Maiden & Tuning around CH8 and CH10 (RTH on the mode channel): TUNE 7, OSD 9, Adj P 11,
                    // Adj V 12, inside the 12 channels of the link
                    assert.equal(edgetx.ok, true, key);
                    checked++;
                })));
            });
        });
    });
    // per transmitter 6 Custom entries in 2 states, 8 preset entries in all 5
    test('every entry was compared', () => assert.equal(checked, 3 * (6 * 2 + 8 * 5)));
});

describe('the Custom model takes its channels after the Servo Wizard', () => {
    // Horus, Custom model: the core SF 5, SA 6, SD 7, then only the switches that carry a mode in it, in
    // inventory order (SB SC SE SG SH), on channels no servo, trigger or condition reads
    const CORE = { SF: 5, SA: 6, SD: 7 };
    const beeperOnSb = { SB: { 0: BEEPER } };
    const PLAIN = { ...CORE, SB: 8 };
    const fcChannel = (view, id) => view.fcRanges.filter((r) => r.id === id).map((r) => r.auxChannelIndex + 5);
    const fileChannel = (yaml, source) => readModel(yaml).mixes.filter((m) => m.srcRaw === source).map((m) => Number(m.destCh) + 1);

    test('modes only on SA, SB, SD, SF: no channel for SC, SE, SG, SH; a mode on SH takes the next free one', () => {
        const { view, edgetx } = own({ overrides: beeperOnSb });
        assert.deepEqual(switchChannels(view), PLAIN);
        assert.deepEqual(['SC', 'SE', 'SG', 'SH'].map((sw) => [fileChannel(edgetx.yaml, sw), view.rows.find((r) => r.sw === sw).channel]), [[[], null], [[], null], [[], null], [[], null]]);
        const sh = own({ overrides: { ...beeperOnSb, SH: { 1: BOX.MULTI_FUNCTION } } });
        assert.deepEqual([switchChannels(sh.view), fcChannel(sh.view, BOX.MULTI_FUNCTION), fileChannel(sh.edgetx.yaml, 'SH')], [{ ...PLAIN, SH: 9 }, [9], [9]]);
    });

    test('a servo on CH8 moves the next switch to CH9: the view, the FC ranges, the file and the comparison', () => {
        const { view, edgetx } = own({ overrides: { ...beeperOnSb, SH: { 1: BOX.MULTI_FUNCTION } }, servoChannels: [8] });
        assert.deepEqual(switchChannels(view), { ...CORE, SB: 9, SH: 10 });
        assert.deepEqual([fcChannel(view, BEEPER), fileChannel(edgetx.yaml, 'SB'), fileChannel(edgetx.yaml, 'SH')], [[9], [9], [10]]);
        const compared = wizardSystem({ transmitter: 'horus', yaml: edgetx.yaml, ranges: view.fcRanges }, 16);
        assert.deepEqual([compared.channel(8).controls, compared.channel(9).controls.map((c) => c.id)], [[], ['SB']]);
        assert.deepEqual([edgetx.ok, apply(view).ok, codes(view, 'error')], [true, true, []]);
    });

    test('logic conditions and the Camber / Butterfly triggers are skipped as well; the core stays', () => {
        // modes on all five; servo CH8, condition CH10, trigger CH12: SB 9, SC 11, SE 13, SG 14, SH 15
        const all = { SB: { 0: BEEPER }, SC: { 0: BEEPER }, SE: { 0: BOX.NAV_LAUNCH }, SG: { 0: BOX.SERVO_AUTOTRIM }, SH: { 1: BOX.MULTI_FUNCTION } };
        const { view } = own({ overrides: all, servoChannels: [8], conditionChannels: [10], reservedChannels: [8, 12], linkChannels: 16 });
        assert.deepEqual(switchChannels(view), { ...CORE, SB: 9, SC: 11, SE: 13, SG: 14, SH: 15 });
        // a servo above the switches changes nothing, byte by byte
        const free = own({ overrides: beeperOnSb });
        const above = own({ overrides: beeperOnSb, servoChannels: [16], reservedChannels: [16] });
        assert.deepEqual([above.edgetx.yaml, above.view.fcRanges], [free.edgetx.yaml, free.view.fcRanges]);
    });

    test('a stage gives channels to its own switches only; with a knob the same layout, the knob behind it', () => {
        assert.deepEqual(switchChannels(own({ stage: 'none', servoChannels: [8] }).view), CORE);
        assert.deepEqual(switchChannels(own({ stage: 'proving', servoChannels: [8] }).view), { ...CORE, SC: 9, SE: 10, SG: 11 });
        assert.deepEqual(switchChannels(own({ stage: 'mission', servoChannels: [8] }).view), { ...CORE, SB: 9, SC: 10, SE: 11, SH: 12 });
        // knob S1 with steps on mission: the switches as without it; the knob takes CH13
        const knob = own({ stage: 'mission', servoChannels: [8], knobs: { S1: OSD3 } });
        assert.deepEqual([switchChannels(knob.view), knobChannels(knob.view)], [{ ...CORE, SB: 9, SC: 10, SE: 11, SH: 12 }, { S1: 13 }]);
    });

    test('a servo on a core channel: ARM stays and is an error, nothing applied or written; stabilisation and RTH give way', () => {
        const model = own({ overrides: beeperOnSb, servoChannels: [5], reservedChannels: [5] });
        locked(model);
        assert.deepEqual(model.view.findings.filter((f) => f.level === 'error').map((f) => [f.code, ...f.i18n.params]), [['CORE_CHANNEL_RESERVED', '5', 'SF', 'a servo rule']]);
        assert.deepEqual(switchChannels(model.view), PLAIN);
        const moved = (reservedChannels) => own({ overrides: beeperOnSb, reservedChannels });
        assert.deepEqual(switchChannels(moved([6]).view), { SF: 5, SA: 7, SD: 8, SB: 9 });
        assert.deepEqual(switchChannels(moved([7]).view), { SF: 5, SA: 6, SD: 8, SB: 9 });
        assert.deepEqual([moved([7]).edgetx.ok, apply(moved([7]).view).ok, fcChannel(moved([7]).view, BOX.NAV_RTH)], [true, true, [8]]);
    });

    test('servo rules not read: locked like a preset, said once', () => {
        const model = own({ servoChannels: null, reservedChannels: null, knobs: { S1: { channel: 9 } } });
        locked(model);
        assert.deepEqual(codes(model.view).filter((c) => c === 'SERVO_RULES_UNREAD').length, 1);
        assert.equal(model.view.findings.find((f) => f.code === 'SERVO_RULES_UNREAD').i18n.key, 'auxiliaryRadioWizardServoRulesUnread');
    });

    test('ExpressLRS 12 channels: a servo on CH8 and 6 or 7 switches with modes fit, the 8th is an error there, not with 16', () => {
        const three = { SB: { 0: BEEPER }, SC: { 0: BEEPER }, SE: { 0: BOX.NAV_LAUNCH } };
        const six = own({ overrides: three, servoChannels: [8], linkChannels: 12 });
        assert.deepEqual([switchChannels(six.view), six.edgetx.ok, apply(six.view).ok], [{ ...CORE, SB: 9, SC: 10, SE: 11 }, true, true]);
        const seven = own({ overrides: { ...three, SG: { 0: BOX.SERVO_AUTOTRIM } }, servoChannels: [8], linkChannels: 12 });
        assert.deepEqual([switchChannels(seven.view).SG, seven.edgetx.ok], [12, true]);
        const eight = { ...three, SG: { 0: BOX.SERVO_AUTOTRIM }, SH: { 1: BOX.MULTI_FUNCTION } };
        locked(own({ overrides: eight, servoChannels: [8], linkChannels: 12 }));
        assert.ok(codes(own({ overrides: eight, servoChannels: [8], linkChannels: 12 }).view, 'error').includes('LINK_CHANNELS'));
        assert.equal(own({ overrides: eight, servoChannels: [8], linkChannels: 16 }).edgetx.ok, true);
        assert.equal(own({ overrides: eight, linkChannels: 12 }).edgetx.ok, true);
    });
});

describe('EdgeTX sources', () => {
    test('input names of EdgeTX v2.12.5, not the names on the screen; every knob of the templates has one', () => {
        assert.deepEqual(KNOB_SOURCES, {
            x10: { S1: 'P1', S2: 'P3', LS: 'SL1', RS: 'SL2' },      // P2 is the 6POS element
            gx12: { P1: 'P1', P2: 'P2', S1: 'SL1', S2: 'SL2' },     // S1, S2 are the sliders there
            pocket: { S1: 'P1' },
            // EdgeTX v2.12.6 pot_config.py / legacy_names.py
            tx16smk3: { S1: 'P1', S2: 'P2', LS: 'SL1', RS: 'SL2' },
            tx15: { S1: 'P1', S2: 'P2' },
            t15: { S1: 'P1', S2: 'P2' },
            boxer: { S1: 'P1', S2: 'P2' },     // P3 is the 6POS element
        });
        Object.values(TEMPLATES).forEach((t) => {
            assert.deepEqual(templateKnobs(t).map((e) => e.name), t.inventory.filter((e) => ['pot', 'slider'].includes(e.type)).map((e) => e.name));
            // The inputs of the radio list (radios.js) that are no multi-position element.
            RADIOS.filter((r) => r.template === t.id).forEach((r) => {
                assert.deepEqual(Object.values(KNOB_SOURCES[t.edgetxBoard]).sort(), r.pots.map((p) => p.split(':')).filter(([, type]) => type !== 'MULTIPOS').map(([name]) => name).sort());
            });
        });
    });
});

describe('proportional: a channel of the servo rules', () => {
    test('one mix line, nothing on the FC; switches behind the core leave the channel free', () => {
        const { view, edgetx } = own({ stage: 'mission', knobs: { LS: { channel: 9 } }, servoChannels: [9] });
        assert.deepEqual(codes(view), ['ELRS_HYBRID']);
        assert.deepEqual(switchChannels(view), { SF: 5, SA: 6, SD: 7, SB: 8, SC: 10, SE: 11, SH: 12 });
        assert.deepEqual(knobChannels(view), { LS: 9 });
        assert.ok(edgetx.yaml.includes(' -\r\n   destCh: 7\r\n   srcRaw: "SB"\r\n   weight: 100\r\n -\r\n   destCh: 8\r\n   srcRaw: "SL1"\r\n   weight: 100\r\n -\r\n   destCh: 9\r\n   srcRaw: "SC"\r\n   weight: 100\r\n'));
        assert.ok(edgetx.yaml.includes('   8:\r\n      name: "LS"\r\n'));
        assert.equal(withoutBasics(edgetx.yaml).includes('logicalSw'), false, 'no logical switch but the basic ones');
        assert.equal(edgetx.ok, true);
        const core = own({ knobs: { LS: { channel: 9 } }, servoChannels: [9] }).view;
        assert.deepEqual(core.ranges.map((r) => r.channel), [5, 6, 6, 7]);      // ARM, ANGLE, MANUAL, NAV RTH
        assert.deepEqual(core.fcRanges, own({}).view.fcRanges);
    });

    test('ELRS Hybrid: 7 positions, 16 on CH12; a note, never a lock', () => {
        const note = (channel) => own({ knobs: { LS: { channel } }, servoChannels: [channel] }).view;
        const params = (view, code) => view.findings.filter((f) => f.code === code && f.i18n.params[0] === 'LS').map((f) => [f.level, ...f.i18n.params]);
        assert.deepEqual(params(note(8), 'ELRS_HYBRID'), [['info', 'LS', '8', '7']]);
        assert.deepEqual(params(note(12), 'ELRS_HYBRID'), [['info', 'LS', '12', '16']]);
        assert.deepEqual(params(note(13), 'ELRS_HYBRID'), []);
        assert.deepEqual([note(8).hasErrors, note(12).hasErrors], [false, false]);
    });

    test('core channels and channels behind CH16 are not offered, and a finding says why', () => {
        const servoChannels = [5, 6, 7, 8, 16, 17];
        assert.deepEqual(knobChoices(null, servoChannels).filter((c) => c.channel).map((c) => c.channel), [8, 16]);
        const { view, edgetx } = own({ servoChannels });
        assert.deepEqual(view.findings.map((f) => [f.level, f.code, f.i18n.params[0]]), [
            ['info', 'CORE_CHANNEL', '5'], ['info', 'CORE_CHANNEL', '6'], ['info', 'CORE_CHANNEL', '7'], ['info', 'HIGH_CHANNEL', '17']]);
        assert.equal(edgetx.ok, true);
        [1, 4, 5, 6, 7, 17, 0, -1, 8.5, '9', null].forEach((channel) => {
            assert.deepEqual(sanitizeKnobs(TEMPLATES.horus, { LS: { channel } }), {}, String(channel));
            assert.deepEqual(setKnob(TEMPLATES.horus, {}, 'LS', `ch${channel}`, [channel]), {}, String(channel));
        });
        assert.deepEqual(setKnob(TEMPLATES.horus, {}, 'LS', 'ch9', [8]), {});    // not read by the FC
        assert.deepEqual(setKnob(TEMPLATES.horus, {}, 'LS', 'ch8', [8]), { LS: { channel: 8 } });
    });

    test('a channel the FC does not read: the knob stays out of the model, with a warning', () => {
        const { view, edgetx } = own({ knobs: { LS: { channel: 9 } }, servoChannels: [10] });
        assert.deepEqual(view.findings.map((f) => [f.level, f.code]), [['warn', 'NOT_READ']]);
        assert.deepEqual(knobChannels(view), {});
        assert.equal(edgetx.yaml.includes('SL1'), false);
    });
});

describe('names of the channels: the plan of the Servo Wizard', () => {
    // Rules as the Servo Wizard stores them: [target, input, rate]; input 15 = CH9, 11 = CH8
    const entry = { build: {}, result: {
        rules: [[1, 0, 100], [2, 15, 80], [3, 11, 100]],
        radio: { channels: [{ channel: 8, function: 'free1', name: ' Light ', control: 'proportional' }, { channel: 9, function: 'spoiler', control: 'proportional', high: 'extended' },
            { channel: 10, function: 'gimbalTilt', control: 'proportional' }] },
    } };
    const rules = [{ target: 1, input: 0 }, { target: 2, input: 15 }, { target: 3, input: 11 }];

    test('names while the FC has the rules of the plan; tuned weights do not matter', () => {
        assert.deepEqual(servoPlanFunctions(entry, rules), { 8: [{ name: 'Light' }], 9: [{ function: 'spoiler' }], 10: [{ function: 'gimbalTilt' }] });
    });

    test('failure 1: outdated plan (mixer changed since): no name, and the channels still come from the FC', () => {
        const changed = [
            [{ target: 1, input: 0 }, { target: 2, input: 16 }, { target: 3, input: 11 }],       // CH10 instead of CH9
            [{ target: 1, input: 0 }, { target: 4, input: 15 }, { target: 3, input: 11 }],       // another servo
            rules.slice(0, 2), rules.concat({ target: 4, input: 17 }), [], null,
        ];
        changed.forEach((now) => assert.deepEqual(servoPlanFunctions(entry, now), {}, JSON.stringify(now)));
        const servoChannels = servoRuleRcChannels(changed[0].map((r) => ({ ...r, used: true })));
        assert.deepEqual(servoChannels, [8, 10]);
        const { view } = own({ knobs: { LS: { channel: 9 }, RS: { channel: 10 } }, servoChannels, functions: servoPlanFunctions(entry, changed[0]) });
        assert.deepEqual(knobChannels(view), { RS: 10 });
        assert.deepEqual(view.knobs.map((k) => k.functions), [[], [], [], []]);
        assert.ok(codes(view).includes('NOT_READ'));
        // CH10 is in the plan, but no rule reads it: the plan alone offers nothing.
        assert.deepEqual(knobChoices(null, [8, 9]).filter((c) => c.channel).map((c) => c.channel), [8, 9]);
    });

    test('no or broken store entry: no names, no exception', () => {
        [null, undefined, 1, {}, { result: null }, { result: { rules: 1, radio: {} } }, { result: { rules: [null, 1, 2], radio: { channels: [null] } } },
            { result: { rules: [[1, 0], [2, 15], [3, 11]], radio: { channels: [null, 5, { channel: 'x' }, { channel: 9, function: 'toString' }, { channel: 8, name: 7 }] } } },
        ].forEach((e) => assert.deepEqual(servoPlanFunctions(e, rules), {}, JSON.stringify(e)));
    });

    test('the functions are in the rows of the knobs that feed them', () => {
        const { view } = own({ knobs: { LS: { channel: 9 } }, servoChannels: [8, 9], functions: servoPlanFunctions(entry, rules) });
        assert.deepEqual(view.knobs.map((k) => [k.sw, k.functions]), [['S1', []], ['S2', []], ['LS', [{ function: 'spoiler' }]], ['RS', []]]);
    });
});

describe('steps: own channel, equal parts of the travel, normal mode ranges', () => {
    test('3 steps on S1: channel behind the switches, text and ranges', () => {
        const { view, edgetx } = own({ stage: 'mission', overrides: { SC: { 0: null, 2: BEEPER } }, knobs: { S1: OSD3 } });
        assert.deepEqual(switchChannels(view), { SF: 5, SA: 6, SD: 7, SB: 8, SC: 9, SE: 10, SH: 11 });
        assert.deepEqual(knobChannels(view), { S1: 12 });
        assert.deepEqual(view.findings, []);
        assert.deepEqual(view.ranges.filter((r) => r.sw === 'S1'), [
            { id: OSD_ALT_1, name: 'OSD ALT 1', channel: 12, sw: 'S1', start: 900, end: 1250 },
            { id: OSD_ALT_2, name: 'OSD ALT 2', channel: 12, sw: 'S1', start: 1750, end: 2100 }]);
        assert.ok(edgetx.yaml.includes([' -', '   destCh: 11', '   srcRaw: "MAX"', '   weight: -100',
            ' -', '   destCh: 11', '   srcRaw: "MAX"', '   mltpx: REPL', '   weight: 0', '   swtch: "L1"',
            ' -', '   destCh: 11', '   srcRaw: "MAX"', '   mltpx: REPL', '   weight: 100', '   swtch: "L2"', 'limitData:'].join('\r\n')));
        // the knob's logical switches come first, the basic ones behind them (removed here)
        assert.ok(withoutBasics(edgetx.yaml).endsWith(['      name: "S1"', 'logicalSw:', '   0:', '      func: FUNC_VPOS', '      def: "P1,-33"',
            '   1:', '      func: FUNC_VPOS', '      def: "P1,33"', ''].join('\r\n')));
        // Apply puts exactly the ranges of the preview into the sliders.
        const plan = apply(view);
        assert.equal(plan.ok, true);
        assert.deepEqual(plan.ranges.map((r) => [r.id, r.auxChannelIndex + 5, r.range.start, r.range.end]), view.ranges.map((r) => [r.id, r.channel, r.start, r.end]));
        assert.equal(plan.ranges.filter((r) => r.auxChannelIndex === 7).length, 2);
    });

    test('borders at equal distances, in % of the travel', () => {
        assert.deepEqual([2, 3, 4, 5, 6].map(stepThresholds), [[0], [-33, 33], [-50, 0, 50], [-60, -20, 20, 60], [-67, -33, 0, 33, 67]]);
    });

    test('neighbouring steps with the same mode are one range, empty steps none', () => {
        const { view } = own({ transmitter: 'pocket', knobs: { S1: { steps: [null, BEEPER, BEEPER, null, BEEPER, BLACKBOX] } } });
        assert.deepEqual(view.ranges.filter((r) => r.sw === 'S1').map((r) => [r.id, r.channel, r.start, r.end]),
            [[BEEPER, 8, 1150, 1500], [BEEPER, 8, 1650, 1875], [BLACKBOX, 8, 1875, 2100]]);
    });

    test('levels keep their margin on every channel a knob can get, in every ELRS mode', () => {
        [2, 3, 4, 5, 6].forEach((count) => {
            for (let channel = 8; channel <= 16; channel++) assert.deepEqual(checkLevelMargins(channel, LEVEL_WEIGHTS[count], LEVEL_EDGES[count]), [], `${count} steps CH${channel}`);
        });
    });

    test('whole chain knob -> EdgeTX text -> ELRS Hybrid, Wide, Full Res -> INAV: every point of a step switches its mode only', () => {
        const modes = [OSD_ALT_1, OSD_ALT_2, OSD_ALT_3, BEEPER, BLACKBOX, BOX.OSD_OFF];
        [2, 3, 4, 5, 6].forEach((count) => [{ busy: [], channel: 8 }, { busy: [8, 9, 10, 11, 12], channel: 13 }, { busy: [8, 9, 10, 11], channel: 12 }].forEach(({ busy, channel }) => {
            const { view, edgetx } = own({ transmitter: 'pocket', knobs: { S1: { steps: modes.slice(0, count) } }, servoChannels: busy });
            assert.equal(knobChannels(view).S1, channel);
            const model = readModel(edgetx.yaml);
            const ranges = view.ranges.filter((r) => r.channel === channel);
            for (let raw = -1024; raw <= 1024; raw++) {
                const exact = ((raw + 1024) / 2048) * count;
                // The border is a whole percent of the travel, up to 0.34 % (4 of 1024) beside the exact one.
                if (Math.abs(exact - Math.round(exact)) * (2048 / count) <= 4 && Math.round(exact) > 0 && Math.round(exact) < count) continue;
                const step = Math.min(count - 1, Math.floor(exact));
                const weight = winningWeight(model, channel, 'P1', raw);
                ELRS_MODES.forEach((elrs) => {
                    const received = elrsReceivedCrsf(edgetxToCrsf(edgetxOutput(weight)), channel, elrs);
                    if (received === null) {
                        assert.ok(channel > 12 && elrs !== 'fullRes');
                        return;
                    }
                    const us = crsfToInavMicros(received);
                    const active = ranges.filter((r) => us >= r.start && us < r.end);
                    assert.deepEqual(active.map((r) => r.id), [modes[step]], `${count} steps, raw ${raw}, ${elrs}, ${us} us`);
                    assert.ok(us - active[0].start >= 50 && active[0].end - us >= 50, `${count} steps, raw ${raw}, ${elrs}, ${us} us`);
                });
            }
        }));
    });
});

describe('modes that never sit on a knob or slider', () => {
    test('NAV RTH, MANUAL, FAILSAFE and what takes over or reverses the controls: not in the choice, not settable, not from the store', () => {
        // permanent ids, fc_msp_box.c: 50 MSP RC OVERRIDE, 52 TURTLE, 62 MIXER PROFILE 2, 63 MIXER TRANSITION, 72 THRUST REVERSE
        const forbidden = [10, 12, 27, 50, 52, 62, 63, 72];
        assert.deepEqual([...KNOB_FORBIDDEN_MODES].sort((x, y) => x - y), forbidden);
        const offered = modeGroups(MODES.map(({ id, name }) => ({ id, name, section: 'all' })), { knob: true })[0].modes.map((m) => Number(m.value));
        assert.deepEqual(offered, MODES.map((m) => m.id).filter((id) => !forbidden.includes(id)));
        forbidden.forEach((id) => {
            assert.deepEqual(setKnobStep(TEMPLATES.horus, { S1: OSD3 }, 'S1', 1, String(id)), { S1: OSD3 });
            [id, [id], [OSD_ALT_1, id], String(id)].forEach((value) => {
                const knobs = { S1: { steps: [value, OSD_ALT_3] } };
                assert.deepEqual(sanitizeKnobs(TEMPLATES.horus, knobs), { S1: { steps: [null, OSD_ALT_3] } });
                assert.deepEqual(own({ knobs }).view.ranges.filter((r) => r.sw === 'S1').map((r) => r.id), [OSD_ALT_3]);
                assert.deepEqual(planKnobs({ template: TEMPLATES.horus, knobs, servoChannels: [], conditionChannels: [] }).ranges.map((r) => r.id), [OSD_ALT_3]);
                // in a preset S1 carries the OSD layouts: the same with the pilot's S2
                assert.deepEqual(preset({ knobs: { S2: knobs.S1 } }).edgetx.ranges.filter((r) => r.sw === 'S2').map((r) => r.id), [OSD_ALT_3]);
            });
        });
    });

    test('failure 5: broken store: unknown knobs, modes and shapes fall away, the rest stays', () => {
        const stored = {
            horus: { S1: OSD3, XX: { channel: 9 }, SA: { steps: [1, 2] }, '6POS': { steps: [42, 43] }, S2: { steps: [42] }, LS: { steps: [1, 2, 3, 4, 5, 6, 7] }, RS: 'ch9', __proto__: { LS: { channel: 9 } } },
            gx12: { S1: { steps: [999, -1] }, P1: { steps: 'x', channel: 9 }, P2: [], LS: { channel: 9 } },
            other: { S1: OSD3 },
        };
        const beta = { tx16smk3: {}, tx15: {}, t15: {}, boxer: {} };
        assert.deepEqual(normalizeKnobs(stored), { horus: { S1: OSD3 }, gx12: { S1: { steps: [null, null] } }, pocket: {}, ...beta });
        [null, undefined, 7, 'x', [], { horus: null }, { horus: 3, gx12: [], pocket: 'S1' }].forEach((old) => {
            assert.deepEqual(normalizeKnobs(old), { horus: {}, gx12: {}, pocket: {}, ...beta });
        });
        assert.deepEqual(normalizeKnobs(JSON.parse(JSON.stringify(normalizeKnobs(stored)))), normalizeKnobs(stored));
    });
});

describe('one source per channel', () => {
    test('failure 2: servo rules not read: no proportional choice, every assigned knob locks; no rules: steps only', () => {
        assert.deepEqual(knobChoices(null, null).map((c) => c.value), ['', 'steps2', 'steps3', 'steps4', 'steps5', 'steps6']);
        assert.deepEqual(knobChoices(null, []).map((c) => c.value), ['', 'steps2', 'steps3', 'steps4', 'steps5', 'steps6']);
        assert.deepEqual(setKnob(TEMPLATES.horus, {}, 'LS', 'ch9', null), {});
        [{ LS: { channel: 9 } }, { S2: OSD3 }].forEach((knobs) => [own, preset].forEach((make) => {
            const model = make({ knobs, servoChannels: null });
            assert.ok(codes(model.edgetx.fcRanges ? model.edgetx : model.view, 'error').includes('SERVO_RULES_UNREAD'));
            locked(model);
        }));
        assert.equal(own({ knobs: { S1: OSD3 }, servoChannels: [] }).edgetx.ok, true);
    });

    test('logic conditions not read: an assigned knob locks', () => {
        const model = own({ knobs: { S1: OSD3 }, conditionChannels: null });
        assert.deepEqual(codes(model.view, 'error'), ['CONDITIONS_UNREAD']);
        locked(model);
    });

    test('failure 3: switch and knob want the same channel: the switch gives way, the core never moves', () => {
        // Horus without a knob has SB on CH8 and SC on CH9; both servo channels and the one of a condition get free.
        const { view, edgetx } = own({ stage: 'mission', knobs: { LS: { channel: 8 } }, servoChannels: [6, 8, 9], conditionChannels: [10] });
        assert.deepEqual(switchChannels(view), { SF: 5, SA: 6, SD: 7, SB: 11, SC: 12, SE: 13, SH: 14 });
        const dest = readModel(edgetx.yaml).mixes.map((m) => Number(m.destCh) + 1);
        assert.deepEqual(dest, [1, 2, 3, 4, 5, 5, 5, 6, 7, 8, 11, 12, 13, 14]);   // CH5: the switch and the two arm lock lines
    });

    test('failure 3: a channel that has another source all the same locks Apply, the file and the SD card', () => {
        const taken = planKnobs({ template: TEMPLATES.horus, knobs: { LS: { channel: 9 } }, servoChannels: [9], conditionChannels: [], takenChannels: [8, 9] });
        assert.deepEqual(taken.findings.filter((f) => f.level === 'error').map((f) => [f.code, ...f.i18n.params]), [['CHANNEL_TAKEN', 'LS', '9']]);
        [own, preset].forEach((make) => {
            const two = make({ knobs: { LS: { channel: 9 }, RS: { channel: 9 } }, servoChannels: [9], reservedChannels: [9] });
            assert.deepEqual(codes(two.edgetx.fcRanges ? two.edgetx : two.view, 'error'), ['CHANNEL_TAKEN']);
            locked(two);
            const trigger = make({ knobs: { LS: { channel: 9 } }, servoChannels: [9], conditionChannels: [9], reservedChannels: [{ channel: 9, user: 'Camber' }] });
            assert.deepEqual(codes(trigger.edgetx.fcRanges ? trigger.edgetx : trigger.view, 'error'), ['CHANNEL_RESERVED']);
            locked(trigger);
        });
    });

    test('steps take no channel of a switch, servo rule, logic condition or other knob', () => {
        const { view } = own({ transmitter: 'gx12', stage: 'mission', knobs: { P1: OSD3, P2: { steps: [BEEPER, null] }, S1: { channel: 12 } }, servoChannels: [12, 14], conditionChannels: [15] });
        // ARM on SA + SG, both CH5; SF free and without a mode
        assert.deepEqual(switchChannels(view), { SA: 5, SG: 5, SB: 6, SE: 7, SC: 8, SD: 9, SH: 10, GR1: 11 });
        assert.deepEqual(knobChannels(view), { P1: 13, P2: 16, S1: 12 });
    });

    test('failure 4: no free channel left for steps: error, nothing is written', () => {
        const model = own({ linkChannels: 16, knobs: { S1: OSD3, S2: { steps: [BEEPER, null] } }, servoChannels: [8, 9, 10, 11, 12, 13, 14, 15] });
        assert.deepEqual(knobChannels(model.view), { S1: 16 });
        assert.deepEqual(model.view.findings.filter((f) => f.level === 'error').map((f) => [f.code, ...f.i18n.params]), [['NO_FREE_CHANNEL', 'S2', '8', '16']]);
        locked(model);
        locked(preset({ knobs: { S2: OSD3 }, servoChannels: [9, 10, 11, 12, 13, 14, 15, 16], reservedChannels: [9, 10, 11, 12, 13, 14, 15, 16] }));
        assert.equal(RC_CHANNEL_COUNT, 16);
    });

    test('an element that is not verified locks', () => {
        const template = { ...TEMPLATES.pocket, inventory: TEMPLATES.pocket.inventory.map((e) => (e.name === 'S1' ? { ...e, verified: false } : e)) };
        const find = (knobs) => planKnobs({ template, knobs, servoChannels: [], conditionChannels: [] }).findings.filter((f) => f.level === 'error').map((f) => f.code);
        assert.deepEqual(find({ S1: OSD3 }), ['UNVERIFIED']);
        // ARM alone wants no channel of the element, but the element all the same
        assert.deepEqual(find({ S1: { steps: [null, BOX.ARM] } }), ['UNVERIFIED']);
        assert.deepEqual(find({}), []);
    });
});

describe('preset models keep the knobs of the pilot', () => {
    test('the preset itself is unchanged, the knobs sit on channels it leaves free', () => {
        // Flight & Navigation: CH5-6, FUNC on CH7 and the OSD knob S1 on CH9 (CH8 reserved); the pilot's S2 then CH10
        const options = { preset: 'flightNav', reservedChannels: [8], servoChannels: [8], voice: 'en' };
        const bare = preset(options).edgetx;
        const KNOB3 = { steps: [BEEPER, null, BLACKBOX] };
        const { view, edgetx } = preset({ ...options, knobs: { LS: { channel: 8 }, S2: KNOB3 } });
        assert.equal(edgetx.ok, true);
        assert.deepEqual(knobChannels(view), { LS: 8, S1: 9, S2: 10 });   // S1: the preset's OSD channel, locked
        assert.equal(view.knobs.find((k) => k.sw === 'S1').locked, true);
        assert.deepEqual(edgetx.ranges.filter((r) => r.sw !== 'S2'), bare.ranges);
        assert.deepEqual(edgetx.fcRanges.slice(-2), [
            { id: BEEPER, auxChannelIndex: 5, range: { start: 900, end: 1250 } }, { id: BLACKBOX, auxChannelIndex: 5, range: { start: 1750, end: 2100 } }]);
        const before = readModel(bare.yaml);
        const after = readModel(edgetx.yaml);
        // Channel order, the preset's own lines with the same conditions behind the same logical switches.
        assert.deepEqual(after.mixes.map((m) => Number(m.destCh)), after.mixes.map((m) => Number(m.destCh)).sort((a, b) => a - b));
        // a logical switch by what it tests, down to the switches and sources (the numbers move with the knob's ones)
        // (a switch already on the way becomes "loop": the arm lock reads its re-arm window back, a loop by design)
        const deep = (model, name, seen = []) => name.replace(/L(\d+)/g, (l, n) => (seen.includes(n) ? 'loop'
            : `(${model.logical[Number(n) - 1].func} ${deep(model, model.logical[Number(n) - 1].def, [...seen, n])})`));
        const resolve = (model, m) => ({ ...m, swtch: /^!?L\d+$/.test(m.swtch || '') ? deep(model, m.swtch) : m.swtch });
        assert.deepEqual(after.mixes.filter((m) => !['7', '9'].includes(m.destCh)).map((m) => resolve(after, m)), before.mixes.map((m) => resolve(before, m)));
        assert.deepEqual(after.mixes.filter((m) => m.destCh === '7'), [{ destCh: '7', srcRaw: 'SL1', weight: '100' }]);
        assert.deepEqual([-1024, -400, 0, 400, 1024].map((raw) => winningWeight(after, 10, 'P3', raw)), [-100, -100, 0, 100, 100]);
        assert.equal((edgetx.yaml.match(/^limitData:/gm) || []).length, 1);
        assert.deepEqual([...edgetx.yaml.split('limitData:')[1].split('logicalSw:')[0].matchAll(/^ {3}(\d+):/gm)].map((m) => Number(m[1])), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    test('S1 is the preset\'s: the pilot\'s assignment stays stored, the preset leaves it out and says so', () => {
        const { view, edgetx } = preset({ knobs: { S1: OSD3 } });
        assert.equal(edgetx.ok, true);
        assert.deepEqual(edgetx.findings.filter((f) => f.code === 'PRESET_KNOB').map((f) => [f.level, f.i18n.key, ...f.i18n.params]),
            [['warn', 'auxiliaryRadioWizardKnob_PRESET_KNOB', 'S1']]);
        const row = view.knobs.find((k) => k.sw === 'S1');
        // the OSD channel of Maiden & Tuning on CH8, its 5 steps (OSD OFF, default layout, ALT 1-3) locked
        assert.deepEqual([row.locked, row.channel, row.cells.map((c) => c.modes)], [true, 8, [[BOX.OSD_OFF], [], [OSD_ALT_1], [OSD_ALT_2], [OSD_ALT_3]]]);
        assert.ok(row.cells.every((c) => c.locked));
        assert.deepEqual(edgetx.ranges.filter((r) => r.sw === 'S1'), []);
        assert.equal(preset({}).edgetx.findings.some((f) => f.code === 'PRESET_KNOB'), false);
    });

    test('every board and preset takes knobs (S2; the Pocket has only S1, which carries the OSD layouts)', () => {
        Object.keys(TEMPLATES).forEach((transmitter) => ['maidenTuning', 'flightNav'].forEach((name) => {
            const knobs = { S2: { steps: [BEEPER, null, BLACKBOX, null, BEEPER, null] } };
            const { view, edgetx } = presetModel({ transmitter, preset: name, knobs, servoChannels: [], conditionChannels: [], voice: 'en' });
            assert.equal(edgetx.ok, true, `${transmitter} ${name}`);
            const source = { horus: 'P3', gx12: 'SL2', pocket: null, tx16smk3: 'P2', tx15: 'P2', t15: 'P2', boxer: 'P2' }[transmitter];
            if (!source) {
                assert.equal(knobChannels(view).S2, undefined);
                return;
            }
            assert.deepEqual([-1000, -500, -100, 100, 500, 1000].map((raw) => winningWeight(readModel(edgetx.yaml), knobChannels(view).S2, source, raw)), [-100, -44, -15, 15, 44, 100]);
        }));
    });
});

describe('choices', () => {
    const t = TEMPLATES.horus;
    test('values, another step count keeps the modes, free removes the knob', () => {
        assert.deepEqual([undefined, { channel: 9 }, OSD3].map(encodeKnob), ['', 'ch9', 'steps3']);
        assert.deepEqual(knobChoices({ channel: 9 }, [8]).map((c) => c.value), ['', 'ch8', 'ch9', 'steps2', 'steps3', 'steps4', 'steps5', 'steps6']);
        let knobs = setKnob(t, {}, 'S1', 'steps2', []);
        assert.deepEqual(knobs, { S1: { steps: [null, null] } });
        knobs = setKnobStep(t, knobs, 'S1', 1, String(OSD_ALT_2));
        assert.deepEqual(knobs, { S1: { steps: [null, OSD_ALT_2] } });
        knobs = setKnob(t, knobs, 'S1', 'steps4', []);
        assert.deepEqual(knobs, { S1: { steps: [null, OSD_ALT_2, null, null] } });
        assert.deepEqual(setKnobStep(t, knobs, 'S1', 1, ''), { S1: { steps: [null, null, null, null] } });
        assert.deepEqual(setKnobStep(t, knobs, 'S1', 0, '0'), { S1: { steps: [0, OSD_ALT_2, null, null] } });      // ARM
        [[4, '42'], [-1, '42'], [0.5, '42'], ['0', '42'], [0, '999'], [0, 'x'], [0, null]].forEach(([pos, value]) => assert.deepEqual(setKnobStep(t, knobs, 'S1', pos, value), knobs));
        assert.deepEqual(setKnob(t, knobs, 'S1', '', []), {});
        ['steps1', 'steps7', 'x', null].forEach((value) => assert.deepEqual(setKnob(t, knobs, 'S1', value, []), knobs));
        assert.deepEqual(setKnob(t, {}, 'SA', 'steps2', []), {});      // a switch
        assert.deepEqual(setKnob(t, {}, 'XX', 'steps2', []), {});
    });

    test('failure 6: other radio and back: each template keeps its own knobs', () => {
        let all = normalizeKnobs({ horus: { LS: { channel: 9 }, S1: OSD3 } });
        const before = own({ knobs: all.horus, servoChannels: [9] }).edgetx.yaml;
        const pocket = own({ transmitter: 'pocket', knobs: all.pocket, servoChannels: [9] });
        assert.deepEqual(pocket.view.knobs.map((k) => [k.sw, k.value]), [['S1', '']]);
        all = normalizeKnobs({ ...all, pocket: setKnob(TEMPLATES.pocket, all.pocket, 'S1', 'ch9', [9]) });
        assert.deepEqual(all, { horus: { LS: { channel: 9 }, S1: OSD3 }, gx12: {}, pocket: { S1: { channel: 9 } }, tx16smk3: {}, tx15: {}, t15: {}, boxer: {} });
        assert.equal(own({ knobs: all.horus, servoChannels: [9] }).edgetx.yaml, before);
        // Assignments of the Horus on the Pocket by mistake: what it does not have falls away.
        assert.deepEqual(knobChannels(own({ transmitter: 'pocket', knobs: all.horus, servoChannels: [9] }).view), { S1: 8 });
    });

    test('every text has its message', () => {
        const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
        const source = readFileSync(new URL('../js/radioSetup/knobs.js', import.meta.url), 'utf8');
        const used = [...source.matchAll(/finding\('\w+', '(\w+)'/g)].map((m) => `Knob_${m[1]}`);
        assert.equal(used.length, 10);
        used.concat(SERVO_FUNCTIONS.map((f) => `KnobFunction_${f}`), 'KnobSteps').forEach((key) => assert.ok(messages[`auxiliaryRadioWizard${key}`]?.message, key));
    });
});

describe('avatar', () => {
    const model = (options, radio) => buildAvatarModel(own(options).view, radio ? { radio } : {});
    const count = (text, part) => text.split(part).length - 1;

    test('free knobs: click target, no callout, the drawing stays as it is', () => {
        const free = renderAvatarSvg(model({}), 'front', TEXTS);
        ['S1', 'S2', 'LS', 'RS'].forEach((name) => {
            assert.ok(free.includes(`<g class="radio-avatar-el radio-avatar-analog editable" data-sw="${name}" data-el="${name}"`), name);
            // The click target: at least 44 x 44 around the symbol, and one around the name
            const areas = [...free.matchAll(new RegExp(`radio-avatar-hit editable" data-sw="${name}" x="[\\d.]+" y="[\\d.]+" width="([\\d.]+)" height="([\\d.]+)"`, 'g'))].map((a) => [Number(a[1]), Number(a[2])]);
            assert.equal(areas.length, 2, name);
            assert.ok(areas[0][0] >= 44 && areas[0][1] >= 44, `${name} ${areas}`);
            assert.ok(areas[1][0] >= 23 && areas[1][1] >= 21, `${name} ${areas}`);
            assert.equal(free.includes(`radio-avatar-callout free editable" data-sw="${name}"`), false);
        });
        assert.equal(count(free, 'class="radio-avatar-el radio-avatar-analog"'), 6);       // trims
        const { knobs, ...view } = own({}).view;
        assert.equal(knobs.length, 4);
        const plain = renderAvatarSvg(buildAvatarModel(view), 'front', TEXTS);
        const bare = free.replace(/<rect class="radio-avatar-hit editable"[^>]*>/g, '').replace(/ editable" data-sw="(S1|S2|LS|RS)(?=" data-el)/g, '')
            .replace(/ tabindex="0" role="button" aria-label="(S1|S2|LS|RS): -"/g, '').replace(/<title>(S1|S2|LS|RS): -<\/title>/g, '')
            .replace(/<g class="editable" data-sw="(S1|S2|LS|RS)">(<text[^>]*>\1<\/text>)<\/g>/g, '$2');
        assert.equal(bare, plain);
    });

    test('assigned knobs: callout, leader and colour as a used switch; the switch symbols do not move', () => {
        const m = model({ knobs: { LS: { channel: 9 }, S1: OSD3, RS: { steps: [null, null] } }, servoChannels: [9] });
        const svg = renderAvatarSvg(m, 'front', TEXTS);
        assert.match(svg, />LS → CH9</);
        assert.match(svg, />S1 → CH8</);
        ['LS', 'S1'].forEach((name) => {
            assert.ok(svg.includes(`radio-avatar-callout used editable" data-sw="${name}" tabindex="0"`));
            assert.ok(svg.includes(`radio-avatar-leader used" data-el="${name}"`));
            assert.ok(svg.includes(`radio-avatar-analog editable used" data-sw="${name}"`));
            assert.ok(svg.includes(`<text class="radio-avatar-live" data-sw="${name}"`));
        });
        assert.ok(svg.includes('radio-avatar-callout free editable" data-sw="RS"'));
        assert.equal(count(svg, 'class="radio-avatar-row" data-sw="S1" data-pos='), 3);
        assert.equal(count(svg, 'class="radio-avatar-row" data-sw="LS"><title>LS: CH9</title>'), 1);
        assert.match(svg, /data-mode="42">OSD ALT 1</);
        assert.deepEqual(avatarGeometry(m, 'front').symbols, avatarGeometry(model({}), 'front').symbols);
        assert.match(renderAvatarSvg(m, 'top', TEXTS), /radio-avatar-ghost used" data-el="LS"/);
    });

    test('texts of the pilot are escaped', () => {
        const svg = renderAvatarSvg(model({ knobs: { LS: { channel: 9 } }, servoChannels: [9] }), 'front', { ...TEXTS, proportional: () => '<b onclick="x">' });
        assert.equal(svg.includes('<b '), false);
    });

    test('nothing overlaps: all knobs assigned, every radio with a template', () => {
        const six = { steps: [OSD_ALT_1, null, OSD_ALT_2, null, OSD_ALT_3, null] };
        [['horus', 'horus'], ['tx16s', 'horus'], ['gx12', 'gx12'], ['pocket', 'pocket']].forEach(([radio, transmitter]) => {
            const names = templateKnobs(TEMPLATES[transmitter]).map((e) => e.name);
            [names.map(() => six), names.map(() => OSD3), names.map((_, i) => ({ channel: 9 + i }))].forEach((entries) => {
                const knobs = Object.fromEntries(names.map((name, i) => [name, entries[i]]));
                const m = model({ transmitter, knobs, servoChannels: [9, 10, 11, 12] }, radio);
                ['front', 'top'].forEach((face) => assert.deepEqual(auditSvg(renderAvatarSvg(m, face, TEXTS)), [], `${radio} ${face} ${JSON.stringify(knobs)}`));
            });
        });
    });

    test('live value: step and mode of a stepped knob, only the value of a proportional one', () => {
        const knobs = { LS: { channel: 9 }, S1: OSD3, RS: { channel: 15 } };
        const m = model({ knobs, servoChannels: [9] });
        assert.equal(avatarElement(m, 'S1').channel, 8);
        const channels = Array(16).fill(1500);
        channels[8] = 1234;
        channels[7] = 2000;
        const live = avatarLiveState(m, { channels, activeChannels: 16, isModeActive: (id) => id === OSD_ALT_2 });
        assert.deepEqual(live.LS, { signal: 'ok', us: 1234, pos: null, state: null, modes: [] });
        assert.deepEqual(live.S1, { signal: 'ok', us: 2000, pos: 2, state: 'on', modes: [{ mode: OSD_ALT_2, state: 'on' }] });
        assert.equal(live.S2, undefined);
        assert.equal(live.RS, undefined);       // no servo rule reads CH15
        assert.equal(live.SA.signal, 'ok');
        channels[8] = 0;
        assert.equal(avatarLiveState(m, { channels, activeChannels: 16 }).LS.signal, 'outOfRange');
        assert.equal(avatarLiveState(m, { channels, activeChannels: 8 }).LS.signal, 'noSignal');
        const fixed = buildAvatarModel(preset({ knobs, servoChannels: [9], reservedChannels: [9] }).view, { readOnly: true });
        assert.deepEqual(Object.keys(avatarLiveState(fixed, { channels, activeChannels: 16 })).sort(), ['LS', 'S1']);
    });
});
