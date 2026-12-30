/**
 * What reaches the radio and the FC never switches a mode or moves a surface by itself: channels the
 * radio link does not transmit, mode ranges still stored on the FC, channels of logic conditions, too many ranges.
 * js/radioWizardKnobs.js, js/gliderTriggers.js and the functions of tabs/auxiliary.js between them
 * and the FC. Expected values by hand; channels per switch as in radio-knobs.test.mjs.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BOX, MODES, TEMPLATES, templateKnobs } from '../js/radioSetup/index.js';
import { assignmentModel, presetModel, checkStoredRanges, RADIO_WIZARD_LINK_STORE_KEY } from '../js/radioWizardKnobs.js';
import { RADIO_LINKS, LINK_IDS, ELRS_LINK_IDS, linkOf, normalizeLink } from '../js/radioWizardLink.js';
import { runFcApply } from '../js/radioWizardApply.js';
import { planApply } from '../js/radioWizardPanel.js';
import { logicConditionRcChannels, triggerRcChannels, readTriggers, runTriggerSave, withTimeout } from '../js/gliderTriggers.js';
import { readPerFc, writePerFc } from '../js/fcIdentity.js';
import { tab, tabSource, tabBlock as block, evaluate } from './helpers/tabSource.mjs';

const { OSD_ALT_1, OSD_ALT_2, BEEPER } = BOX;
const STEPS = { steps: [OSD_ALT_1, null, OSD_ALT_2] };
const known = MODES.map((m) => m.id);
const own = (options) => assignmentModel({ transmitter: 'horus', stage: 'none', servoChannels: [], conditionChannels: [], ...options });
const preset = (options) => presetModel({ transmitter: 'horus', preset: 'maidenTuning', servoChannels: [], conditionChannels: [], ...options });
const errors = (findings) => findings.filter((f) => f.level === 'error').map((f) => [f.code, ...(f.i18n.params || [])]);
const plan = (view, options) => planApply({ view, knownIds: known, auxChannelCount: 12, slotCount: 40, ...options });
const range = (id, channel, start, end) => ({ id, auxChannelIndex: channel - 5, range: { start, end } });

// Functions of the tab with everything they use handed in; result: expression over them, state: their
// module variables.
const tabFunctions = (names, scope, state, result) => evaluate([state, ...names.map(tabSource)], scope, result);
const tabFunction = (name, scope, helpers = []) => tabFunctions(helpers.concat(name), scope, '', name);

describe('nothing above the channels the radio link transmits', () => {
    const listed = (m) => (m.edgetx.fcRanges ? m.edgetx : m.view);
    const link = (key, list, channels) => [`auxiliaryRadioWizardLink_${key}`, list, String(channels)];
    const linkErrors = (m) => listed(m).findings.filter((f) => f.level === 'error').map((f) => {
        assert.equal(f.code, 'LINK_CHANNELS');
        return [f.i18n.key, ...f.i18n.params];
    });
    // With `channels` locked by `expected` for Apply, file and SD card, with `enough` free: same text
    // and ranges, only the lock differs.
    const locks = (make, options, channels, expected, enough) => {
        const [no, yes] = [make({ ...options, linkChannels: channels }), make({ ...options, linkChannels: enough })];
        assert.deepEqual([linkErrors(no), linkErrors(yes)], [expected, []]);
        assert.deepEqual([no.edgetx.ok, plan(listed(no)).ok, yes.edgetx.ok, plan(listed(yes)).ok], [false, false, true, true]);
        assert.equal(no.edgetx.yaml, yes.edgetx.yaml);
        assert.deepEqual(listed(no).fcRanges, listed(yes).fcRanges);
    };

    test('8 channels: CH9-12 stay at 1500 us, also without knobs and for presets', () => {
        // Pocket, mission: SD on CH8, SE with MULTI FUNCTION on CH9
        const pocket = own({ transmitter: 'pocket', stage: 'mission', linkChannels: 12 }).view;
        assert.deepEqual(pocket.ranges.filter((r) => r.channel > 8).map((r) => [r.sw, r.channel]), [['SE', 9]]);
        locks(own, { transmitter: 'pocket', stage: 'mission' }, 8, [link('center', 'SE (CH9)', 8)], 12);
        // Maiden & Tuning: TUNE CH7, OSD (knob S1) CH8, Adj P CH9, Adj V CH10; the pilot's S2 then CH11
        locks(preset, { knobs: { S2: STEPS } }, 8, [link('center', 'AdjP (CH9), AdjV (CH10), S2 (CH11)', 8)], 12);
        locks(preset, { reservedChannels: [8] }, 8, [link('center', 'OSD (CH9), AdjP (CH10), AdjV (CH11)', 8)], 12);
        locks(own, { knobs: { LS: { channel: 12 } }, servoChannels: [12] }, 8, [link('center', 'LS (CH12)', 8)], 12);
        assert.equal(own({ knobs: { LS: { channel: 8 } }, servoChannels: [8], linkChannels: 8 }).edgetx.ok, true);
    });

    test('12 channels: CH13 at 1500 us, CH14 ARM, CH15 link quality, CH16 signal strength', () => {
        // GX12: ARM on SA + SG (CH5), SF free, MISSION CHANGE of stage mission on SD
        const overrides = { SD: { 1: BEEPER }, SF: { 1: BEEPER } };
        // mission, CH8 for a servo: SC 9, SD 10, SF 11, SH 12, GR1 13
        locks(own, { transmitter: 'gx12', stage: 'mission', overrides: { SF: { 1: BEEPER } }, servoChannels: [8] }, 12, [link('center', 'GR1 (CH13)', 12)], 16);
        // Stage none: only the switches with a mode take a channel behind the core (SD 8, SF 9), GR1 none
        const { view, edgetx } = own({ transmitter: 'gx12', overrides });
        assert.deepEqual(view.rows.filter((r) => r.channel > 7).map((r) => [r.sw, r.channel]), [['SD', 8], ['SF', 9]]);
        assert.equal(view.rows.find((r) => r.sw === 'GR1').channel, null);
        assert.deepEqual([view.hasErrors, edgetx.ok], [false, true]);
        // Adj P / Adj V on a channel that follows ARM or the link would step a PID value all the time
        // (TUNE on CH7 since RTH sits on the mode channel)
        locks(preset, { reservedChannels: [8, 9, 10, 11, 12] }, 12, [link('center', 'OSD (CH13)', 12), link('arm', 'AdjP (CH14)', 12),
            link('quality', 'AdjV (CH15)', 12)], 16);
        locks(own, { knobs: { S1: STEPS }, servoChannels: [8, 9, 10, 11, 12, 13] }, 12, [link('arm', 'S1 (CH14)', 12)], 16);
        locks(preset, { knobs: { LS: { channel: 14 } }, servoChannels: [14] }, 12, [link('arm', 'LS (CH14)', 12)], 16);
        locks(own, { knobs: { LS: { channel: 16 }, RS: { channel: 15 }, S1: { channel: 13 }, S2: { channel: 9 } }, servoChannels: [9, 13, 15, 16] }, 8, [
            link('center', 'S2 (CH9), S1 (CH13)', 8), link('quality', 'RS (CH15)', 8), link('rssi', 'LS (CH16)', 8),
        ], 16);
    });

    test('anything but a link counts as 12; a link also as text (the dropdown)', () => {
        assert.deepEqual([8, 12, 16].map(normalizeLink), [8, 12, 16]);
        assert.deepEqual(['8', '12', '16', 'frsky8', 'frsky16', 'frskyR9'].map(normalizeLink), [8, 12, 16, 'frsky8', 'frsky16', 'frskyR9']);
        [null, undefined, true, 10, 99, '9', '', 'FRSKY16', 'frsky16 ', [16], ['frsky8'], {}].forEach((v) => assert.equal(normalizeLink(v), 12, String(v)));
        const ok = (channel, linkChannels) => own({ knobs: { LS: { channel } }, servoChannels: [channel], linkChannels }).edgetx.ok;
        assert.deepEqual([ok(12), ok(13), ok(13, '16'), ok(13, 16), ok(13, [16])], [true, false, true, true, false]);
    });

    test('the note on the positions of Hybrid only with 12 channels', () => {
        const codes = (linkChannels) => own({ knobs: { LS: { channel: 8 } }, servoChannels: [8], linkChannels }).view.findings.map((f) => f.code);
        assert.deepEqual([codes(8), codes(12), codes(16)], [[], ['ELRS_HYBRID'], []]);
        // no FrSky link has the switch modes of ExpressLRS
        assert.deepEqual(['frsky8', 'frsky16', 'frskyR9'].map(codes), [[], [], []]);
    });

    test('FrSky CH1-8: above CH8 what the receiver puts out is not known', () => {
        locks(own, { transmitter: 'pocket', stage: 'mission' }, 'frsky8', [link('frskyUnknown', 'SE (CH9)', 8)], 'frsky16');
        locks(preset, { reservedChannels: [8, 9, 10, 11, 12] }, 'frsky8', [link('frskyUnknown', 'OSD (CH13), AdjP (CH14), AdjV (CH15)', 8)], 'frskyR9');
        const many = { knobs: { LS: { channel: 16 }, RS: { channel: 15 }, S1: { channel: 13 }, S2: { channel: 9 } }, servoChannels: [9, 13, 15, 16] };
        locks(own, many, 'frsky8', [link('frskyUnknown', 'S2 (CH9), S1 (CH13), RS (CH15), LS (CH16)', 8)], 'frsky16');
        // the English text of the finding
        const text = own({ ...many, linkChannels: 'frsky8' }).view.findings.find((f) => f.code === 'LINK_CHANNELS').text;
        assert.equal(text, 'S2 (CH9), S1 (CH13), RS (CH15), LS (CH16): the radio link transmits only 8 channels; what the receiver puts out on the channel is not known');
    });

    test('FrSky R9: CH16 carries the RSSI, 15 channels for the model', () => {
        const many = { knobs: { LS: { channel: 16 }, RS: { channel: 15 }, S1: { channel: 13 }, S2: { channel: 9 } }, servoChannels: [9, 13, 15, 16] };
        locks(own, many, 'frskyR9', [link('frskyRssi', 'LS (CH16)', 15)], 'frsky16');
        locks(own, { knobs: { S1: STEPS }, servoChannels: [8, 9, 10, 11, 12, 13, 14, 15] }, 'frskyR9', [link('frskyRssi', 'S1 (CH16)', 15)], 16);
        assert.equal(own({ knobs: { LS: { channel: 15 } }, servoChannels: [15], linkChannels: 'frskyR9' }).edgetx.ok, true);
        assert.equal(own({ ...many, linkChannels: 'frskyR9' }).view.findings.find((f) => f.code === 'LINK_CHANNELS').text,
            'LS (CH16): the radio link transmits only 15 channels; the receiver puts its RSSI on the channel');
    });

    test('FrSky 16 channels and ExpressLRS 16: the same model, no error, nothing in the files changes with the link', () => {
        const many = { knobs: { LS: { channel: 16 }, RS: { channel: 15 }, S1: { channel: 13 }, S2: { channel: 9 } }, servoChannels: [9, 13, 15, 16] };
        const models = [8, 12, 16, 'frsky8', 'frsky16', 'frskyR9'].map((linkChannels) => own({ ...many, linkChannels }));
        assert.deepEqual(models.map((m) => m.edgetx.ok), [false, false, true, false, true, false]);
        models.forEach((m) => {
            assert.equal(m.edgetx.yaml, models[0].edgetx.yaml);
            assert.deepEqual(m.view.fcRanges, models[0].view.fcRanges);
        });
    });

    test('the FrSky texts', () => {
        const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
        // and no other: every FrSky key is a link or a row of linkFindings
        assert.deepEqual(Object.keys(messages).filter((key) => key.startsWith('auxiliaryRadioWizardLink_frsky')).sort(),
            ['frsky16', 'frsky8', 'frskyR9', 'frskyRssi', 'frskyUnknown'].map((key) => `auxiliaryRadioWizardLink_${key}`));
        // the ExpressLRS texts as they were
        assert.deepEqual(['8', '12', '16', 'center', 'arm', 'quality', 'rssi'].map((key) => messages[`auxiliaryRadioWizardLink_${key}`].message), [
            '8 (ELRS Full Res 8ch)', '12 (ELRS Hybrid, Wide, Full Res 12ch)', '16 (ELRS Full Res 16ch)',
            '$1: your radio link transmits only $2 channels. With ExpressLRS the channel stays at 1500 µs.',
            '$1: your radio link transmits only $2 channels. With ExpressLRS the channel follows ARM.',
            '$1: your radio link transmits only $2 channels. With ExpressLRS the channel follows the link quality.',
            '$1: your radio link transmits only $2 channels. With ExpressLRS the channel follows the signal strength.',
        ]);
        // no FrSky text speaks of ExpressLRS
        Object.entries(messages).filter(([key]) => /^auxiliaryRadioWizardLink_frsky/.test(key))
            .forEach(([key, { message }]) => assert.doesNotMatch(message, /ExpressLRS|ELRS/, key));
    });

    test('preset findings that speak of ExpressLRS: as they are on ExpressLRS, without that on FrSky', () => {
        // Maiden & Tuning with CH8-12 reserved: OSD CH13, Adj P CH14, Adj V CH15, ExpressLRS sends them in Full Res 16ch only
        const fullRes = (linkChannels) => preset({ reservedChannels: [8, 9, 10, 11, 12], linkChannels }).edgetx.findings
            .filter((f) => f.code === 'ELRS_FULL_RES_16').map((f) => f.text);
        assert.deepEqual(fullRes(16), ['OSD sits on CH13: ExpressLRS sends CH13-CH16 only in Full Res 16ch',
            'AdjP sits on CH14: ExpressLRS sends CH13-CH16 only in Full Res 16ch', 'AdjV sits on CH15: ExpressLRS sends CH13-CH16 only in Full Res 16ch']);
        assert.deepEqual([fullRes(8).length, fullRes(12).length], [3, 3]);
        assert.deepEqual(['frsky8', 'frsky16', 'frskyR9'].map(fullRes), [[], [], []]);
        // a switch change that needs more levels than a channel has (radio-wizard-edit.test.mjs): the limit stays, its reason
        // "ELRS Hybrid" only on ExpressLRS
        const levels = (linkChannels) => preset({ changes: { SC: { 1: BEEPER } }, linkChannels }).edgetx.findings.filter((f) => f.code === 'TOO_MANY_LEVELS');
        const elrs = levels(12);
        assert.equal(elrs.length, 1);
        assert.match(elrs[0].text, / at most fit one channel \(ELRS Hybrid\)$/);
        ['frsky8', 'frsky16', 'frskyR9'].forEach((link) => {
            assert.deepEqual(levels(link), [{ ...elrs[0], text: elrs[0].text.slice(0, -' (ELRS Hybrid)'.length) }], link);
            assert.equal(preset({ changes: { SC: { 1: BEEPER } }, linkChannels: link }).edgetx.ok, false, link);
        });
        assert.deepEqual([levels(8), levels(16)], [elrs, elrs]);
    });

    test('tab: kept per FC, without its unique ID for the connection, never from the FC before', () => {
        const saved = {};
        const store = { get: (key, fallback) => saved[key] ?? fallback, set: (key, value) => { saved[key] = value; } };
        const FC = { CONFIG: null };
        const { open, choose } = tabFunctions(['loadRadioWizardLink', 'setRadioWizardLink'], {
            FC, store, readPerFc, writePerFc, normalizeLink, RADIO_WIZARD_LINK_STORE_KEY,
        }, 'let radioWizardLink = { fc: null, id: null };',
        '{ open: () => { loadRadioWizardLink(); return radioWizardLink.id; }, choose: (v) => { setRadioWizardLink(v); return radioWizardLink.id; } }');
        const connect = (...uid) => { FC.CONFIG = { uid, boardIdentifier: 'TEST' }; return open(); };
        assert.equal(connect(1, 2, 3), 12);
        assert.equal(choose('16'), 16);
        assert.equal(open(), 16);
        assert.equal(connect(1, 2, 4), 12);      // next aircraft
        assert.equal(choose('8'), 8);
        assert.equal(connect(1, 2, 3), 16);
        assert.equal(connect(0, 0, 0), 12);      // no unique ID
        assert.equal(choose('16'), 16);
        assert.equal(open(), 16);                // tab opened again
        assert.equal(connect(0, 0, 0), 12);      // another connection
        assert.deepEqual(saved, { radioWizardLinkChannels: { 'TEST-1-2-3': 16, 'TEST-1-2-4': 8 } });
        // FrSky: the dropdown's text, or the id from a model file; kept as its id
        assert.equal(connect(1, 2, 3), 16);
        assert.equal(choose('frskyR9'), 'frskyR9');
        assert.equal(connect(1, 2, 4), 8);
        assert.equal(choose('frsky8'), 'frsky8');
        assert.equal(connect(1, 2, 3), 'frskyR9');
        assert.deepEqual([choose('FRSKY16'), choose('frsky16 '), choose(''), choose(null), choose(12), choose('frsky16')], [12, 12, 12, 12, 12, 'frsky16']);
        assert.deepEqual(saved, { radioWizardLinkChannels: { 'TEST-1-2-3': 'frsky16', 'TEST-1-2-4': 'frsky8' } });
        // a store that says something else: the default
        saved.radioWizardLinkChannels['TEST-1-2-3'] = 'frsky24';
        assert.equal(connect(1, 2, 3), 12);
    });

    test('the dropdown: ExpressLRS first, then FrSky, each with its text', () => {
        const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
        assert.deepEqual(LINK_IDS.map((id) => messages[`auxiliaryRadioWizardLink_${id}`].message), [
            '8 (ELRS Full Res 8ch)', '12 (ELRS Hybrid, Wide, Full Res 12ch)', '16 (ELRS Full Res 16ch)',
            '8 (FrSky ACCESS/TD/TW CH1-8)', '16 (FrSky ACCESS/TD/TW – SBUS, F.Port, FBUS)', '15 (FrSky R9 900 MHz – CH16 carries RSSI)',
        ]);
        // its channels as the text starts with them
        assert.deepEqual(RADIO_LINKS.map((l) => [l.id, l.system, l.channels, l.switchModes, l.rssi]), [
            [8, 'elrs', 8, false, null], [12, 'elrs', 12, true, null], [16, 'elrs', 16, false, null],
            ['frsky8', 'frsky', 8, false, null], ['frsky16', 'frsky', 16, false, null], ['frskyR9', 'frsky', 15, false, 16],
        ]);
        assert.deepEqual([ELRS_LINK_IDS, linkOf('frskyR9').channels, linkOf('nope').id, linkOf(undefined).id, linkOf('16').id], [[8, 12, 16], 15, 12, 12, 16]);
    });

    test('with a knob only switches with a mode in the stage get a channel: highest channel in use', () => {
        // Steps on the first knob, n servo channels from CH8 on that nobody has to feed.
        const highest = (transmitter, stage) => [0, 1, 2, 3].map((n) => {
            const { view } = own({ transmitter, stage, knobs: { S1: STEPS }, servoChannels: [8, 9, 10].slice(0, n) });
            return Math.max(...view.rows.concat(view.knobs).map((r) => r.channel || 0));
        });
        const table = Object.fromEntries(['horus', 'gx12', 'pocket'].map((t) => [t, ['none', 'proving', 'mission'].map((s) => highest(t, s))]));
        assert.deepEqual(table, {
            horus: [[8, 9, 10, 11], [11, 12, 13, 14], [12, 13, 14, 15]],      // 0, 3 and 4 further switches
            gx12: [[8, 9, 10, 11], [10, 11, 12, 13], [12, 13, 14, 15]],      // 0, 2 and 4
            pocket: [[8, 9, 10, 11], [10, 11, 12, 13], [10, 11, 12, 13]],     // 0, 2 and 2
        });
    });
});

describe('modes stored on the FC before the model goes to the radio', () => {
    // FC as "Apply Settings to Flight Controller" left it for the mission stage without knobs: SB on CH8.
    const before = own({ stage: 'mission' });
    const stored = plan(before.view).ranges.concat(range(0, 5, 900, 900), range(0, 5, 900, 900));
    const check = (model, storedRanges, options = {}) => {
        const view = model.edgetx.fcRanges ? model.edgetx : model.view;
        const p = plan(view, { currentModeRanges: storedRanges || [], ...options });
        return { p, ...checkStoredRanges({ edgetx: model.edgetx, plan: p, storedRanges, knownIds: options.knownIds || known, knobs: model.view.knobs }) };
    };

    test('a stored mode on the channel of a proportional knob locks the file and the SD card, not Apply', () => {
        assert.deepEqual(stored.filter((r) => r.auxChannelIndex === 3), [range(BOX.NAV_CRUISE, 8, 900, 1250), range(BOX.NAV_WP, 8, 1750, 2100)]);
        [own({ stage: 'mission', knobs: { LS: { channel: 8 } }, servoChannels: [8] }), preset({ knobs: { LS: { channel: 8 } }, servoChannels: [8] })].forEach((model) => {
            assert.equal(model.edgetx.ok, true);
            const now = check(model, stored);
            assert.deepEqual(errors(now.findings), [['STORED_MODE', 'LS', 'NAV CRUISE, NAV WP', '8']]);
            assert.deepEqual([now.edgetx.ok, now.outdated, now.p.ok], [false, true, true]);
            // After Apply and Save
            const after = check(model, now.p.ranges);
            assert.deepEqual([after.findings, after.edgetx.ok, after.outdated], [[], true, false]);
            // An empty slot on that channel switches nothing.
            assert.equal(check(model, now.p.ranges.concat(range(BEEPER, 8, 900, 900))).edgetx.ok, true);
        });
    });

    test('other ranges than Apply would give: outdated, the pilot decides', () => {
        assert.equal(check(before, stored).outdated, false);
        assert.equal(check(before, stored.slice().reverse()).outdated, false);
        const steps = check(own({ stage: 'mission', knobs: { S1: STEPS } }), stored);
        assert.deepEqual([steps.findings, steps.edgetx.ok, steps.outdated], [[], true, true]);
        assert.equal(check(before, []).outdated, true);
        assert.equal(check(before, stored.slice(1)).outdated, true);
        assert.equal(check(before, stored.concat(range(BEEPER, 12, 900, 1250))).outdated, true);
    });

    test('modes Apply keeps or does not apply on this FC are no difference', () => {
        assert.equal(check(before, stored.concat(range(250, 9, 900, 1300))).outdated, false);
        const knownIds = known.filter((id) => id !== BOX.MULTI_FUNCTION);
        const without = stored.filter((r) => r.id !== BOX.MULTI_FUNCTION);
        assert.equal(check(before, without, { knownIds }).outdated, false);
        assert.equal(check(before, without).outdated, true);
        // Receiver with 8 channels: Apply is locked, the modes up to CH8 are compared all the same.
        const eight = check(before, stored.filter((r) => r.auxChannelIndex < 4), { auxChannelCount: 4 });
        assert.deepEqual([eight.p.ok, eight.outdated], [false, false]);
    });

    test('a kept mode on the channel of the knob still locks: Apply does not remove it', () => {
        const model = own({ knobs: { LS: { channel: 8 } }, servoChannels: [8] });
        const now = check(model, plan(model.view).ranges.concat(range(250, 8, 900, 1300)));
        assert.deepEqual(errors(now.findings), [['STORED_MODE_KEPT', 'LS', 'box #250', '8']]);
        assert.deepEqual([now.edgetx.ok, now.outdated], [false, false]);
    });

    test('stored ranges not known: outdated, and a proportional knob locks', () => {
        assert.deepEqual([check(before, null).edgetx.ok, check(before, null).outdated], [true, true]);
        const now = check(own({ knobs: { LS: { channel: 8 } }, servoChannels: [8] }), null);
        assert.deepEqual([errors(now.findings), now.edgetx.ok], [[['STORED_UNKNOWN']], false]);
    });

    test('more ranges than the FC holds lock the file and the SD card too', () => {
        // Horus: core 4 ranges, 9 positions of SB, SC, SE, 3 of SG and 2 of SH, 4 knobs with 6 steps.
        const ids = [BEEPER, OSD_ALT_1, OSD_ALT_2];
        const six = [0, 1, 2, 0, 1, 2].map((k) => ids[k]);
        const cells = (n) => Object.fromEntries(Array.from({ length: n }, (_, p) => [p, ids[p]]));
        const model = own({
            linkChannels: 16, overrides: { SB: cells(3), SC: cells(3), SE: cells(3), SG: cells(3), SH: cells(2) },
            knobs: Object.fromEntries(templateKnobs(TEMPLATES.horus).map((e) => [e.name, { steps: six }])),
        });
        assert.equal(model.view.fcRanges.length, 4 + 14 + 24);
        const now = check(model, []);
        assert.deepEqual(now.p.findings.map((f) => f.code), ['TOO_MANY_RANGES']);
        assert.deepEqual([model.edgetx.ok, now.edgetx.ok], [true, false]);
        // 30 kept ranges use up the slots of a smaller model.
        const small = check(before, stored.concat(Array.from({ length: 30 }, () => range(250, 9, 900, 1300))));
        assert.deepEqual([small.p.findings.map((f) => f.code), small.edgetx.ok], [['TOO_MANY_RANGES'], false]);
    });
});

describe('tab: what the wizard and Save say about the FC', () => {
    test('Apply: the model has to go to the radio too whenever the stored modes change or are not known', async () => {
        // FC and radio have the knob on CH8; then it is freed and only Apply and Save follow.
        // Without the servo rule on CH8 the switches start there again (SB 8), with it SB is on CH9
        const bare = own({ stage: 'mission' });
        const knob = own({ stage: 'mission', servoChannels: [8], knobs: { S1: { channel: 8 } } });
        const notes = async (model, storedRanges) => {
            let shown = null;
            const p = plan(model.view, { currentModeRanges: storedRanges || [] });
            const compute = () => ({ view: model.view, plan: p, ...checkStoredRanges({ edgetx: model.edgetx, plan: p, storedRanges, knownIds: known, knobs: model.view.knobs }) });
            tabFunction('applyRadioWizardToFc', {
                radioWizardCompute: compute, radioWizardTab: { knownIds: known }, FC: { CONFIG: { armingFlags: 0 }, MODE_RANGES: storedRanges || [] }, CONFIGURATOR: { connectionValid: true },
                radioWizardVideo: null, radioWizardVideoWriter: { isBusy: () => false }, glider: { busy: false }, isArmed: () => false, runFcApply, modeRangesChanged: () => false,
                radioWizardSliderRanges: () => [], gliderChanged: () => false, radioWizardFindingTexts: () => [], radioWizardPlainMessage: (key) => key,
                radioWizardAsk: async (o) => { shown = o.notes; return null; }, MSPCodes: {}, MSP: { blockedWriteSource: () => false },
                radioWizardEthosShown: () => false,
            }, ['fcWriteBlocker', 'radioWizardWriteBlocked', 'radioWizardCancelOr', 'radioWizardAdjustmentRows', 'radioWizardFcConfirmation', 'finishRadioWizardFcApply'])();
            return shown;
        };
        const note = ['auxiliaryRadioWizardApplyRadioToo'];
        assert.deepEqual(await notes(bare, knob.view.fcRanges), note);
        assert.deepEqual(await notes(knob, bare.view.fcRanges), note);
        assert.deepEqual(await notes(bare, null), note);
        assert.deepEqual(await notes(bare, bare.view.fcRanges), []);
        assert.deepEqual(await notes(knob, knob.view.fcRanges), []);
    });

    const SAVED = 'auxiliaryEepromSaved';
    const REFUSED = 'auxiliaryRadioWizardSaveRefused';
    const OLD = [range(BEEPER, 8, 900, 1300), range(BOX.NAV_WP, 8, 1750, 2100)];
    const EMPTY = [range(0, 5, 900, 900), range(0, 5, 900, 900)];      // the sliders are empty: what Save sends
    const tick = () => new Promise((resolve) => { setTimeout(resolve, 0); });

    // The tab's Save handler and the real sendModeRanges() with an FC that answers in order. refuse:
    // MSP codes answered with an error; hold: no answer until release(). glider: a save with logic
    // conditions, its value is what blocks it.
    const saving = ({ enabled = true, glider = false } = {}) => {
        const helper = readFileSync(new URL('../js/msp/MSPHelper.js', import.meta.url), 'utf8');
        const h = { refuse: [], hold: false, waiting: [], sent: [], logs: [], glider, dialogs: 0 };
        const FC = { CONFIG: { armingFlags: 0 }, MODE_RANGES: OLD };
        const MSPCodes = { MSP_SET_MODE_RANGE: 'range', MSP_EEPROM_WRITE: 'eeprom' };
        const MSP = {
            send_message: (code, data, _, callback) => {
                h.sent.push(code);
                const first = code === 'range' && h.sent.length === 1;
                const answer = () => callback({ unsupported: h.refuse.includes(code) || (first && h.refuse.includes('first')) ? 1 : 0 });
                if (h.hold) h.waiting.push(answer);
                else answer();
                return true;
            },
            promise: (code) => new Promise((resolve) => { MSP.send_message(code, false, false, resolve); }),
        };
        const send = /self\.sendModeRanges = (function [\s\S]*?\n {4}});/.exec(helper)[1];
        // The button and the wizard share it
        const handler = /\n {8}(function saveModes\(done\) \{[\s\S]*?\n {8}\})\n/.exec(tab)[1];
        assert.match(tab, /\$\('a\.save'\)\.on\('click', function \(\) \{\n {12}saveModes\(\);\n {8}\}\);/);
        const $ = () => ({ each: () => {} });
        const t = tabFunctions(
            ['setRadioWizardStoredRanges', 'loadRadioWizardStoredRanges', 'mspAccepted', 'fcWriteBlocker', 'radioWizardSliderRanges', 'beginModesSave', 'finishModesSave', 'cancelModesSave', 'runGliderSave', 'finishGliderSave'],
            {
                FC, MSP, MSPCodes, $, runTriggerSave, withTimeout, LOCAL_AUX_CONFIG_IDS: known, CONFIGURATOR: { connectionValid: true },
                mspHelper: { sendModeRanges: new Function('FC', 'MSP', 'MSPCodes', `return ${send}`)(FC, MSP, MSPCodes) },
                GUI: { log: (text) => h.logs.push(text) }, i18n: { getMessage: (key) => key }, radioWizardState: { enabled }, renderRadioWizard: () => {},
                glider: { shown: false, busy: false, read: null, roles: null }, GLIDER_READ_TIMEOUT_MS: 1000, GLIDER_WRITE_TIMEOUT_MS: 1000,
                prepareGliderSave: () => ({ writes: h.glider === false ? [] : [1], wanted: null }), isArmed: () => h.glider === 'armed',
                readGliderConditions: async () => [], readTriggers: () => null, sameReading: () => true,
                planTriggerWrites: () => ({ writes: [], problems: [] }), encodeLogicConditionWrite: () => [],
                gliderText: (key) => key, gliderNotice: () => { h.dialogs++; }, renderGliderTriggers: () => {}, loadGliderTriggers: () => {},
                radioWizardFailed: (err) => { throw err; },
            },
            'let radioWizardStoredRanges = null; let radioWizardPendingSave = null;',
            `{ click: () => (${handler})(), wizard: ${handler}, open: loadRadioWizardStoredRanges, stored: () => radioWizardStoredRanges }`,
        );
        t.open();
        assert.equal(t.stored(), OLD);
        return Object.assign(h, t, { FC, release: () => h.waiting.shift()() });
    };

    test('the save counts as stored once the FC confirmed it, with and without logic conditions', async () => {
        for (const glider of [false, 'none']) {
            const h = saving({ glider });
            h.click();
            await tick();
            assert.deepEqual([h.stored(), h.sent, h.logs], [EMPTY, ['range', 'range', 'eeprom'], [SAVED]]);
        }
    });

    test('EEPROM write or a range refused: not stored, also after the tab is opened again, until a save goes through', async () => {
        for (const glider of [false, 'none']) {
            for (const code of ['eeprom', 'range', 'first']) {
                const h = saving({ glider });
                h.refuse = [code];
                h.click();
                await tick();
                assert.equal(h.stored(), null);
                assert.equal(h.logs.includes(SAVED), false);
                assert.deepEqual([h.logs.includes(REFUSED), h.dialogs], glider ? [false, 1] : [true, 0]);
                h.FC.MODE_RANGES = EMPTY.slice();      // read again: from the RAM of the FC
                h.open();
                assert.equal(h.stored(), null);
                h.refuse = [];
                h.click();
                await tick();
                assert.deepEqual([h.stored(), h.logs.at(-1)], [EMPTY, SAVED]);
            }
        }
    });

    test('the tab read the ranges again while they went out: the answer does not count', () => {
        const h = saving();
        h.hold = true;
        h.click();
        h.release();
        h.FC.MODE_RANGES = OLD.slice();
        h.open();
        while (h.waiting.length) h.release();
        assert.deepEqual([h.sent, h.stored()], [['range', 'range', 'eeprom'], null]);
    });

    test('a save of the FC before changes nothing on the next one', async () => {
        const h = saving({ glider: 'armed' });
        h.click();
        const other = [range(BEEPER, 9, 900, 1300)];
        Object.assign(h.FC, { CONFIG: { armingFlags: 0 }, MODE_RANGES: other });
        h.open();
        await tick();
        assert.deepEqual([h.stored() === other, h.FC.MODE_RANGES === other, h.dialogs], [true, true, 1]);
    });

    test('another connection reads what the FC has stored', () => {
        const h = saving();
        h.refuse = ['eeprom'];
        h.click();
        h.FC.CONFIG = { armingFlags: 0 };
        h.FC.MODE_RANGES = OLD;
        h.open();
        assert.equal(h.stored(), OLD);
    });

    test('a second save blocked before it sends keeps what was known', async () => {
        const once = saving({ glider: 'armed' });
        once.click();
        await tick();
        assert.deepEqual([once.stored(), once.FC.MODE_RANGES, once.sent], [OLD, OLD, []]);
        // The first save is not answered yet
        const h = saving();
        h.hold = true;
        h.click();
        const first = h.FC.MODE_RANGES;
        h.glider = 'armed';
        h.click();
        await tick();
        assert.deepEqual([h.stored(), h.FC.MODE_RANGES === first], [null, true]);
        // Its late answer does not count: meanwhile sendModeRanges() may have read other ranges.
        while (h.waiting.length) h.release();
        assert.deepEqual([h.sent, h.stored()], [['range', 'range', 'eeprom'], null]);
        // Refused before
        const refused = saving();
        refused.refuse = ['eeprom'];
        refused.click();
        refused.glider = 'armed';
        refused.click();
        await tick();
        assert.equal(refused.stored(), null);
        refused.open();
        assert.equal(refused.stored(), null);
    });

    test('of two saves only the newest confirms', () => {
        const h = saving();
        h.hold = true;
        h.click();
        h.release();
        h.release();                     // both ranges of the first one, its EEPROM write waits
        h.click();
        h.release();
        assert.equal(h.stored(), null);
        while (h.waiting.length) h.release();
        assert.equal(h.stored(), h.FC.MODE_RANGES);
    });

    test('wizard off: the same messages and the same log as ever, and a refusal is still no stored state', async () => {
        for (const glider of [false, 'none']) {
            for (const refuse of [[], ['eeprom'], ['range']]) {
                const h = saving({ enabled: false, glider });
                h.refuse = refuse;
                h.click();
                await tick();
                assert.deepEqual([h.sent, h.logs, h.dialogs], [['range', 'range', 'eeprom'], [SAVED], 0]);
                assert.deepEqual(h.stored(), refuse.length ? null : EMPTY);
            }
        }
    });

    test('"Apply Settings to Flight Controller" takes the same save and hears how it ended', async () => {
        const run = async (options, refuse = []) => {
            const h = saving(options);
            const ends = [];
            h.refuse = refuse;
            h.wizard((end) => ends.push(end));
            await tick();
            assert.equal(ends.length, 1);
            return { ...h, end: ends[0], known: h.stored() };
        };
        for (const glider of [false, 'none']) {
            const told = glider ? { status: 'notStored', told: true } : { status: 'notStored', reason: 'refused' };
            const saved = await run({ glider });
            assert.deepEqual([saved.end, saved.sent, saved.known], [{ status: 'saved' }, ['range', 'range', 'eeprom'], EMPTY]);
            const eeprom = await run({ glider }, ['eeprom']);
            assert.deepEqual([eeprom.end, eeprom.sent, eeprom.known], [told, ['range', 'range', 'eeprom'], null]);
            // A refused range: half of the ranges is never stored
            for (const code of ['range', 'first']) {
                const half = await run({ glider }, [code]);
                assert.deepEqual([half.end, half.sent.includes('eeprom'), half.known], [told, false, null]);
            }
        }
        const armed = await run({ glider: 'armed' });
        assert.deepEqual([armed.end, armed.sent, armed.known, armed.FC.MODE_RANGES], [{ status: 'nothingSent', told: true }, [], OLD, OLD]);
        // Other ranges were read while these went out: nobody knows what is stored
        const h = saving();
        let end = null;
        h.hold = true;
        h.wizard((e) => { end = e; });
        h.FC.MODE_RANGES = OLD.slice();
        while (h.waiting.length) h.release();
        assert.deepEqual(end, { status: 'unconfirmed', reason: 'changed' });
    });

    test('an error reply of the FC reaches the callback', () => {
        const helper = readFileSync(new URL('../js/msp/MSPHelper.js', import.meta.url), 'utf8');
        const source = /var completeRequest = (function [\s\S]*?\n {4}});/.exec(helper)[1];
        const run = (unsupported) => {
            let got = null;
            const queue = { putRoundtrip() {}, putHardwareRoundtrip() {}, remove() {}, add() {} };
            new Function('mspQueue', 'mspStatistics', 'mspDeduplicationQueue', `return ${source}`)(queue, queue, queue)(
                { code: 250, unsupported, message_length_expected: 0, callbacks: [{ code: 250, onFinish: (r) => { got = r; } }] }, null);
            return tabFunction('mspAccepted', {})(got);
        };
        assert.deepEqual([run(0), run(1), tabFunction('mspAccepted', {})(false)], [true, false, false]);
    });
});

describe('channels of logic conditions have their source already', () => {
    const free = () => ({ enabled: 0, activatorId: -1, operation: 0, operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 });
    const condition = (operation, a, b, more) => ({ ...free(), enabled: 1, operation, operandAType: a[0], operandAValue: a[1], operandBType: b[0], operandBValue: b[1], ...more });
    const slots = (...list) => list.concat(Array.from({ length: 64 - list.length }, free));
    // Operand types: 0 value, 1 RC channel, 4 logic condition (logic_condition.h:100-104)
    const camber = (more) => [condition(2, [1, 10], [0, 1666], more), condition(3, [1, 10], [0, 1333])];
    const roles = { camberSpeed: 0, camberThermal: 1, butterfly: 2 };
    const butterfly = (more) => condition(2, [1, 11], [0, 1666], more);

    const conditionChannels = (glider) => tabFunction('radioWizardConditionChannels', { glider, logicConditionRcChannels, FIRST_AUX_CHANNEL: 5 }, ['gliderChannelNumber'])();

    test('every enabled condition counts, used operands only', () => {
        assert.deepEqual(logicConditionRcChannels(slots()), []);
        assert.deepEqual(logicConditionRcChannels(slots(
            condition(2, [0, 12], [1, 9]), condition(1, [1, 8], [1, 6]), { ...condition(2, [1, 14], [0, 1500]), enabled: 0 },
            condition(6, [1, 13], [1, 15]),      // High: operand B is not used
            condition(7, [4, 10], [4, 11]),      // AND of two conditions
            condition(38, [0, 16], [0, 1500]),   // Override RC Channel 16
        )), [6, 8, 9, 13, 16]);
    });

    test('changed in the Programming tab, moved but not saved, no Servo Wizard entry: all taken', () => {
        const state = (conditions, channel = { camber: -1, butterfly: -1 }) => ({ loading: false, conditions, channel });
        // a) not the form of the boxes any more, so the tab shows no Butterfly
        const changed = slots(...camber(), butterfly({ flags: 1 }));
        assert.equal(readTriggers(changed, roles).butterfly.ok, false);
        assert.deepEqual(conditionChannels(state(changed, { camber: 5, butterfly: -1 })), [10, 11]);
        // b) Camber moved to CH12, the FC still reads CH10
        assert.deepEqual(conditionChannels(state(slots(...camber(), butterfly()), { camber: 7, butterfly: 6 })), [10, 11, 12]);
        // c) nothing in the store
        assert.deepEqual(conditionChannels({ ...state(slots(...camber())), roles: null }), [10]);
        // not read
        assert.equal(conditionChannels({ ...state(null), roles: null }), null);
        assert.equal(conditionChannels({ ...state(slots()), loading: true }), null);
    });

    test('steps, switches and preset channels leave them free', () => {
        const pocket = own({ transmitter: 'pocket', stage: 'mission', knobs: { S1: STEPS }, conditionChannels: [6, 8, 10, 11] }).view;
        assert.deepEqual(pocket.rows.filter((r) => r.channel).map((r) => [r.sw, r.channel]), [['SA', 5], ['SB', 6], ['SC', 7], ['SD', 9], ['SE', 12]]);
        assert.equal(pocket.knobs[0].channel, 13);
        // Flight & Navigation: FUNC on CH7, the OSD knob S1 skips CH8, the pilot's S2 skips CH10 and takes CH11
        const p = preset({ preset: 'flightNav', knobs: { S2: STEPS }, conditionChannels: [6, 8, 10] });
        assert.deepEqual([p.edgetx.ok, p.edgetx.channels.map((c) => c.channel), p.view.knobs.find((k) => k.sw === 'S2').channel], [true, [5, 6, 7, 9], 11]);
        assert.deepEqual(preset({ preset: 'flightNav', conditionChannels: [6, 8, 10] }).edgetx.channels.map((c) => c.channel), [5, 6, 7, 8]);   // no knob: as before
    });

    test('proportional knob: a foreign condition only warns, Camber, Butterfly and overrides lock', () => {
        [own, preset].forEach((make) => {
            const run = (soft) => {
                const model = make({ knobs: { LS: { channel: 9 } }, servoChannels: [9], conditionChannels: [9], reservedChannels: [9, { channel: 9, user: 'X', soft }] });
                const listed = model.edgetx.fcRanges ? model.edgetx : model.view;
                const found = listed.findings.filter((f) => f.level === 'error' || f.code.startsWith('CHANNEL')).map((f) => [f.level, f.code, ...f.i18n.params]);
                return [found, model.edgetx.ok, plan(listed).ok];
            };
            assert.deepEqual(run(true), [[['warn', 'CHANNEL_SHARED', '9', 'LS', 'X']], true, true]);
            assert.deepEqual(run(false), [[['error', 'CHANNEL_RESERVED', 'LS', '9', 'X']], false, false]);
        });
        // Steps still leave the channel alone
        assert.equal(own({ knobs: { S1: STEPS }, conditionChannels: [8, 9] }).view.knobs[0].channel, 10);
    });

    test('which channels lock', () => {
        const foreign = condition(2, [1, 9], [0, 1500]);
        const locking = triggerRcChannels;
        assert.deepEqual(locking(slots(...camber(), butterfly(), foreign), roles), [10, 11]);
        assert.deepEqual(locking(slots(...camber(), butterfly({ flags: 1 }), foreign), roles), [10, 11]);        // changed in the Programming tab
        assert.deepEqual(locking(slots(...camber(), butterfly(), foreign), null), []);
        // Butterfly between two limits: AND of the helpers 4 and 5; the operand B of High (6) is not used
        const and = condition(7, [4, 4], [4, 5]);
        assert.deepEqual(locking(slots(...camber(), and, foreign, condition(2, [1, 12], [0, 1300]), condition(3, [1, 12], [0, 1700])), roles), [10, 12]);
        assert.deepEqual(locking(slots(...camber(), condition(6, [1, 11], [4, 3]), foreign), roles), [10, 11]);
        assert.deepEqual(locking(slots(...camber(), butterfly({ activatorId: 3 }), foreign), roles), [10, 11]);   // only switched on by it
        assert.deepEqual(locking(slots(...camber(), { ...condition(7, [4, 3], [4, 3]), enabled: 0 }, foreign), roles), [10]);
        // Override of CH16 with the value of CH14; a disabled one
        assert.deepEqual(locking(slots(foreign, condition(38, [0, 16], [1, 14]), { ...condition(38, [0, 15], [0, 1500]), enabled: 0 }), null), [16]);
        // Conditions that hang on each other do not loop
        assert.deepEqual(locking(slots(condition(7, [4, 1], [4, 1]), condition(7, [4, 0], [1, 13])), { butterfly: 0 }), [13]);
    });

    test('tab: opening it on another FC forgets the channels of the one before, with and without roles', () => {
        const open = (enabled, entry, busy = false) => {
            let loads = 0;
            let flaps = 0;
            const glider = { channel: { camber: 5, butterfly: 6 }, conditions: [1], loading: true, busy, rules: [] };
            tabFunction('initGliderTriggers', {
                glider, rolesFromBuild: () => entry, readPerFc: () => null, store: null, SERVO_WIZARD_BUILDS_KEY: '', FC: null,
                radioWizardState: { enabled }, loadGliderTriggers: () => { loads++; }, loadGliderFlaps: () => { flaps++; },
            })(12);
            assert.deepEqual([glider.channel, glider.conditions, glider.rules], [{ camber: -1, butterfly: -1 }, null, null]);
            return [loads, glider.loading, flaps];
        };
        // without roles the servo rules are read for the flaps hint
        assert.deepEqual(open(false, null), [0, false, 1]);
        assert.deepEqual(open(true, null), [1, false, 1]);      // the wizard needs the conditions without boxes too
        assert.deepEqual(open(false, roles), [1, false, 0]);
        assert.deepEqual(open(true, roles, true), [0, true, 0]);
    });
});

test('every new text has its message', () => {
    const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
    [
        'Link', 'Link_8', 'Link_12', 'Link_16', 'Link_center', 'Link_arm', 'Link_quality', 'Link_rssi', 'StoredUnknown', 'StoredMode',
        'StoredModeKept', 'StoredOutdated', 'SaveRefused', 'ApplyRadio',
    ]
        .forEach((key) => assert.ok(messages[`auxiliaryRadioWizard${key}`]?.message, key));
});

describe('the servo rules of the FC: one read per opening of the tab', () => {
    test('the radio wizard and the glider boxes share one MSP read; a new opening reads again', async () => {
        let reads = 0;
        const answers = [];
        const mspHelper = { loadServoMixRules: (done) => { reads++; answers.push(done); } };
        const { read, reopen } = tabFunctions(['mspAccepted', 'readServoMixRules'], { mspHelper, radioWizardFailed: (err) => { throw err; } }, 'let servoRulesRead = null;',
            '{ read: readServoMixRules, reopen: () => { servoRulesRead = null; } }');
        const got = [];
        read(() => got.push('wizard'));
        read(() => got.push('flaps'));
        assert.equal(reads, 1);
        answers[0]({ unsupported: false });
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.deepEqual(got, ['wizard', 'flaps']);
        read(() => got.push('later'));
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.deepEqual([reads, got.at(-1)], [1, 'later']);
        reopen();
        // no answer, or an error: the rules stay unread
        read(() => got.push('unread'));
        assert.equal(reads, 2);
        answers[1](false);
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.equal(got.at(-1), 'later');
    });
});

describe('the RSSI channel and the adjustment ranges of the FC: only an answer counts as read', () => {
    const FC = { CONFIG: {}, MISC: { rssi_channel: 9 }, ADJUSTMENT_RANGES: Array.from({ length: 20 }, () => ({ auxChannelIndex: 0, range: { start: 900, end: 900 } })) };
    const run = async (response) => {
        let shown = 0;
        const scope = {
            FC, MAX_ADJUSTMENT_RANGES: 20, MSPCodes: {}, MSP: { send_message: (...args) => args[3](response) },
            mspHelper: { loadMiscV2: (done) => done(response) }, renderRadioWizard: () => { shown++; },
        };
        const tab = tabFunctions(['mspAccepted', 'readRadioWizardAdjustments', 'loadRadioWizardRssiChannel'], scope, 'let radioWizardRssiChannel = null;',
            '{ adjustments: readRadioWizardAdjustments, rssi: () => { loadRadioWizardRssiChannel(); return radioWizardRssiChannel; } }');
        return [tab.rssi(), shown, (await tab.adjustments())?.length ?? null];
    };
    test('no answer and an error leave them unread', async () => {
        assert.deepEqual([await run({ unsupported: 0 }), await run(false), await run({ unsupported: 1 })], [[9, 1, 20], [null, 0, null], [null, 0, null]]);
    });
});

describe('the settings of the FC with an RC channel', () => {
    // settings.yaml: fw_auto_speed_channel 4 (the throttle) and gimbal_*_channel 0 (none) are the defaults
    const DEFAULTS = { fw_auto_speed_channel: 4, gimbal_pan_channel: 0, gimbal_tilt_channel: 0, gimbal_roll_channel: 0 };
    const run = async (values, other = false) => {
        const FC = { CONFIG: {} };
        const failed = [];
        const scope = {
            FC, FIRST_AUX_CHANNEL: 5, renderRadioWizard: () => {}, radioWizardFailed: (err) => failed.push(err.message),
            mspHelper: { getSetting: async (name) => {
                if (values[name] instanceof Error) throw values[name];
                return name in values ? { setting: {}, value: values[name] } : null;   // null: not in this firmware
            } },
        };
        const tab = evaluate(['let radioWizardSettingChannels = null;', block(/^const CHANNEL_SETTINGS = .*$/m), tabSource('keepRadioWizardRead'), tabSource('loadRadioWizardSettingChannels')], scope,
            '{ load: loadRadioWizardSettingChannels, now: () => radioWizardSettingChannels }');
        tab.load();
        if (other) FC.CONFIG = {};
        await new Promise((resolve) => { setImmediate(resolve); });
        return [tab.now(), failed];
    };
    test('in use from CH5 on; the defaults and a firmware without them use none', async () => {
        assert.deepEqual(await run(DEFAULTS), [[], []]);
        assert.deepEqual(await run({}), [[], []]);
        assert.deepEqual(await run({ ...DEFAULTS, fw_auto_speed_channel: 5, gimbal_tilt_channel: 12 }),
            [[{ name: 'fw_auto_speed_channel', channel: 5 }, { name: 'gimbal_tilt_channel', channel: 12 }], []]);
    });
    test('read with every opening of the tab, unread until then', () => {
        const init = tabSource('initRadioWizard');
        assert.ok(init.includes('radioWizardSettingChannels = null;') && init.includes('loadRadioWizardSettingChannels();'));
    });
    test('no answer: unread and said; an answer of another FC does not count', async () => {
        assert.deepEqual(await run({ ...DEFAULTS, gimbal_roll_channel: new Error('no answer') }), [null, ['no answer']]);
        assert.deepEqual(await run(DEFAULTS, true), [null, []]);
    });
});
