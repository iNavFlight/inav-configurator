#!/usr/bin/env node
/**
 * Modes & Radio Wizard, the functions of tabs/auxiliary.js and js/radioWizardDialog.js as they are, with
 * everything they use handed in: which video system is written, what the dialogs say about a model, what
 * locks the buttons, writes MSP would refuse, and where the keyboard starts in a dialog.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import MSPCodes from '../js/msp/MSPCodes.js';
import {
    BOX, MODES, planAdjustments, adjustmentsWritten, tuningRanges, otherAdjustmentChannels, dependsOnChannel, planOsdLayouts, OSD_NONE, OSD_SCREENS, decodeOsdLayoutCounts, decodeOsdLayout, PROFILES, platformProfile, wizardPlatform, offeredVariants, PRESETS, TEMPLATES, armKnobs,
} from '../js/radioSetup/index.js';
import { encodeLayoutItem } from '../js/osdLayouts.js';
import { radioModelBoard } from '../js/radioSetup/radios.js';
import { planApply, rcMapToString } from '../js/radioWizardPanel.js';
import { assignmentModel, presetModel, checkStoredRanges } from '../js/radioWizardKnobs.js';
import { presetUsedSwitches } from '../js/radioWizardPreset.js';
import { wizardModelPreset } from '../js/radioWizard.js';
import {
    customModelName, customNameText, setCustomName, linkCustoms, RADIO_WIZARD_NAMES_STORE_KEY, aircraftNames, withAircraftNames, withoutSuggestedName, presetChangesOf, withPresetChanges,
} from '../js/radioWizardCustom.js';
import { logicConditionChannelUses, logicConditionRcChannels, triggerRcChannels } from '../js/gliderTriggers.js';
import { readPerFc, writePerFc } from '../js/fcIdentity.js';
import { presetEditVerdict, presetToCustom, editKey, armOnSlowElement, armNoticeDue, modeAfterLaunch, groundMotorMode } from '../js/radioWizardEdit.js';
import { normalizeWizardSetup } from '../js/radioWizardPanel.js';
import { videoSystemChoices, hasMspDisplayPort, hasLegacyDjiPort } from '../js/osdVideoSystems.js';
import { compareVideoSystem, encodeVideoSystem, videoSystemLocks, isArmed, createVideoSystemWriter } from '../js/radioWizardVideo.js';
import { runFcApply, writeOsdLayouts } from '../js/radioWizardApply.js';
import { tab, tabSource as source, tabBlock as block, evaluate } from './helpers/tabSource.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const messages = JSON.parse(read('locale/en/messages.json'));
const text = (key, params = []) => params.reduce((t, p, i) => t.replaceAll(`$${i + 1}`, p), messages[key]?.message ?? `no text ${key}`);
const settled = () => new Promise((resolve) => { setTimeout(resolve, 5); });

// Firmware order, inav src/main/fc/settings.yaml:77
const VIDEO_TYPES = ['AUTO', 'PAL', 'NTSC', 'HDZERO', 'DJIWTF', 'AVATAR', 'BF43COMPAT', 'BFHDCOMPAT', 'DJI_NATIVE'];

// The select of the video system as a browser has it: the first option that can be chosen is selected
// until val() says otherwise, also for a disabled one; val([]) selects none.
function videoSelect() {
    const select = {
        options: [], value: null, change: null,
        empty() { select.options = []; select.value = null; return select; },
        append(option) {
            select.options.push(option);
            if (select.value === null && !option.disabled) select.value = option.value;
            return select;
        },
        val(v) {
            if (v === undefined) return select.value;
            select.value = select.options.some((o) => o.value === v) ? v : null;
            return select;
        },
        on(_, handler) { select.change = handler; return select; },
        choose(v) { select.value = v; select.change.call(select); },
    };
    return select;
}

// The tab connected to an FC with this video system. sent: every MSP write
function fcTab({ video = 0, displayPort = false, types = VIDEO_TYPES, blocked = [], glider = false, eeprom = { unsupported: 0 }, radio = true, outdated = false, preset = 'flightNav' } = {}) {
    const select = videoSelect();
    const confirmed = [];
    const sent = [];
    const seen = [];
    const asked = [];
    const notes = [];
    const fc = { video };
    const other = new Proxy(() => other, { get: () => () => other });
    const $ = (what) => {
        if (what === select) return select;
        if (what === '#radio-wizard-video-system') return select;
        if (String(what).includes('radio-wizard-apply-radio')) return { length: radio ? 1 : 0, text: () => 'Save Settings to Radio' };
        if (what !== '<option>') return other;
        const option = { val(v) { option.value = v; return option; }, text: () => option, prop(_, off) { option.disabled = off; return option; } };
        return option;
    };
    const scope = {
        $, MSPCodes, compareVideoSystem, encodeVideoSystem, videoSystemLocks, isArmed, createVideoSystemWriter, runFcApply, videoSystemChoices, hasMspDisplayPort,
        hasLegacyDjiPort, VIDEO_SYSTEM_SETTING: 'osd_video_system', CONFIGURATOR: { connectionValid: true },
        FC: {
            CONFIG: { armingFlags: 0 }, MODE_RANGES: [], SERIAL_CONFIG: { ports: displayPort ? [{ functions: ['MSP_DISPLAYPORT'] }] : [] }, isFeatureEnabled: () => true,
        },
        MSP: {
            blockedWriteSource: (code) => (blocked.includes(code) ? 1 : false),
            promise: async (code) => { sent.push(code === MSPCodes.MSP_EEPROM_WRITE ? 'eeprom' : code); return eeprom; },
        },
        mspHelper: {
            loadFeatures: (done) => done(), loadSerialPorts: (done) => done(),
            getSetting: async () => ({ value: fc.video, setting: { table: { values: types } } }),
            setSetting: async (_, value) => { sent.push(`video ${types[value]}`); fc.video = value; return true; },
        },
        radioWizardShown: true, showRadioWizardVideo: () => {}, radioWizardPlainMessage: text, modeRangesChanged: () => false, radioWizardSliderRanges: () => [],
        radioWizardEthosShown: () => false, gliderChanged: () => glider, glider: { busy: false }, radioWizardCompute: () => ({ plan: { ok: true, ranges: [] }, preset, outdated, fcFindings: [] }),
        radioWizardTab: { knownIds: [], saveModes: (done) => { sent.push('modes'); done({ status: 'saved' }); } },
        radioWizardProgress: () => ({ close() {} }), setRadioWizardSliders: () => {}, radioWizardFindingTexts: () => [],
        radioWizardAsk: async (o) => { seen.push({ rows: o.rows.map((r) => r[1]), findings: o.findings }); confirmed.push(o.notes); return true; },
        radioWizardNotice: (_, o) => { seen.push(o.error || o.intro); notes.push(o.notes); },
        askRadioWizardRadioToo: async (title) => { asked.push(title); },
        GUI: { log() {}, tab_switch_cleanup: () => seen.push('reboot') }, console: { error() {} },
    };
    const api = evaluate([
        'let radioWizardVideo = null;', block(/^const radioWizardVideoWriter = [\s\S]*?^}\);/m),
        ...['mspAccepted', 'radioWizardWriteBlocked', 'loadRadioWizardVideoSystems', 'fillRadioWizardVideoSystems', 'radioWizardVideoContext', 'radioWizardFcVideoLabel',
            'writeRadioWizardVideoSystem', 'fcWriteBlocker', 'radioWizardVideoLockText', 'radioWizardVideoFailureText', 'applyRadioWizardToFc', 'radioWizardAdjustmentRows', 'radioWizardFcConfirmation',
            'finishRadioWizardFcApply', 'radioWizardCancelOr'].map(source),
        block(/^ {4}\$\('#radio-wizard-video-system'\)\.on\('change'[\s\S]*?^ {4}}\);/m),
    ], scope, '{ open: loadRadioWizardVideoSystems, apply: () => applyRadioWizardToFc("Apply") }');
    return { ...api, select, sent, seen, asked, notes, confirmed, fc };
}

describe('the video system is the one of this aircraft', () => {
    test("the FC's value is preselected, also one that cannot be chosen; one it does not name leaves the box empty", async () => {
        const shown = async (options) => { const t = fcTab(options); t.open(); await settled(); return t.select.val(); };
        assert.equal(await shown({ video: 2 }), 'NTSC');
        assert.equal(await shown({ video: 3 }), 'HDZERO');                         // greyed out without MSP DisplayPort
        assert.equal(await shown({ video: 0, displayPort: true }), 'AUTO');        // greyed out with it
        assert.equal(await shown({ video: 9, types: [...VIDEO_TYPES, 'FUTURE_HD'] }), 'FUTURE_HD');
        assert.equal(await shown({ video: 12 }), null);
    });

    test('without a choice of the pilot only the modes are written, whatever the FC holds', async () => {
        for (const options of [{ video: 2 }, { video: 3 }, { video: 0, displayPort: true }, { video: 12 }]) {
            const t = fcTab(options);
            t.open();
            await settled();
            await t.apply();
            assert.deepEqual([t.sent, t.seen], [['modes'], [{ rows: [], findings: [] }, text('auxiliaryRadioWizardFcSaved')]], JSON.stringify(options));
        }
    });

    test('"Save settings to radio?" follows a complete save where the tab stays, else the note stands for it', async () => {
        const apply = async (options, choice) => {
            const t = fcTab({ video: 2, outdated: true, ...options });
            t.open();
            await settled();
            if (choice) {
                t.select.choose(choice);
            }
            await t.apply();
            return [t.asked, t.notes.at(-1).includes(text('auxiliaryRadioWizardApplyRadioToo')), t.seen.at(-1)];
        };
        const saved = text('auxiliaryRadioWizardFcSaved');
        assert.deepEqual(await apply(), [['Save Settings to Radio'], false, saved]);
        assert.deepEqual(await apply({ radio: false }), [[], true, saved]);
        assert.deepEqual(await apply({}, 'PAL'), [[], true, 'reboot']);
        const [asked, noted] = await apply({ eeprom: { unsupported: 1 } }, 'PAL');
        assert.deepEqual([asked, noted], [[], true], 'the video system was not stored');
    });

    test('yes to "Save settings to radio?" takes the radio button\'s way and tells its failure under its title', async () => {
        const run = async (answer, applyRadioWizardToRadio = async () => {}) => {
            const ran = [];
            await evaluate(['radioWizardFailed', 'askRadioWizardRadioToo'].map(source), {
                radioWizardProgressDialog: { close: () => ran.push('progress closed') },
                radioWizardPlainMessage: text, radioWizardCancelOr: (key) => key, radioWizardAsk: async () => answer, radioWizardSdText: (code) => code, console: { error() {} },
                applyRadioWizardToRadio: async (title) => { ran.push(title); await applyRadioWizardToRadio(); },
                radioWizardNotice: (title, o) => ran.push([title, o.error]),
            }, 'askRadioWizardRadioToo')('Radio');
            return ran;
        };
        assert.deepEqual(await run(true), ['Radio']);
        assert.deepEqual(await run(null), []);
        assert.deepEqual(await run(true, async () => { throw new Error(); }), ['Radio', 'progress closed', ['Radio', 'FAILED']]);
    });

    test('a choice is written after the modes, with the reboot; the FC\'s own value is not', async () => {
        const t = fcTab({ video: 2 });
        t.open();
        await settled();
        t.select.choose('PAL');
        await t.apply();
        assert.deepEqual([t.sent, t.seen[0].rows, t.seen.at(-1)], [['modes', 'video PAL', 'eeprom'], ['NTSC → PAL'], 'reboot']);
        const back = fcTab({ video: 2 });
        back.open();
        await settled();
        back.select.choose('PAL');
        back.select.choose('NTSC');
        await back.apply();
        assert.deepEqual(back.sent, ['modes']);
    });

    test('the dialog of a switch in a preset says how NAV LAUNCH becomes the navigation mode, as long as a position has both', () => {
        const note = { on: null, said: '', text(t) { note.said = t; return note; }, toggle(on) { note.on = on; return note; }, appendTo: () => note };
        const rows = { on: (_, f) => { rows.change = f; } };
        const selects = ['36+11', '', '10'].map((value) => ({ value, val() { return this.value; } }));
        const run = (preset) => evaluate([block(/^ {8}if \(wizardModelPreset\(radioWizardModel\)\) {\n {12}const \$launchNote[\s\S]*?^ {8}}\n/m)], {
            $: () => note, $box: {}, $rows: rows, wizardModelPreset: () => preset, radioWizardModel: '', selects, sw: 'SC', modeAfterLaunch, groundMotorMode,
            control: { cells: ['Up', 'Mid', 'Down'].map((label, pos) => ({ label, pos })) }, radioWizardPlainMessage: text, radioWizardCellText: (v) => ({ 11: 'NAV POSHOLD', 53: 'NAV CRUISE' })[v],
        }, 'null');
        run(null);
        assert.equal(note.on, null);          // Custom: no such position
        run('maidenTuning');
        assert.deepEqual([note.on, note.said], [true, 'SC Up: NAV LAUNCH before the launch. After the launch move SC out of Up and back for NAV POSHOLD. On the ground NAV POSHOLD can start the motor, even with the throttle closed.']);
        selects[0].value = '36';
        rows.change();
        assert.equal(note.on, false);
        // a position of its own for loiter: only that it can start the motor, said once
        selects[0].value = selects[1].value = '11';
        rows.change();
        assert.deepEqual([note.on, note.said], [true, 'On the ground NAV POSHOLD can start the motor, even with the throttle closed.']);
        selects[0].value = selects[1].value = '';
        selects[2].value = '53+36';
        rows.change();
        assert.deepEqual([note.on, note.said.startsWith('SC Down: '), note.said.includes('out of Down and back for NAV CRUISE.')], [true, true, true]);
    });

    test('the confirmation of Maiden & Tuning says what an older model on the radio would do, the other preset does not', async () => {
        const notesOf = async (options) => { const t = fcTab({ video: 2, ...options }); t.open(); await settled(); await t.apply(); return t.confirmed; };
        const [radioToo, poshold] = [text('auxiliaryRadioWizardApplyRadioToo'), 'Also write the model to the radio before you fly: with an older Maiden & Tuning model, ANGLE would turn on NAV LOITER.'];
        assert.deepEqual(await notesOf({ preset: 'maidenTuning', outdated: true }), [[radioToo, poshold]]);
        assert.deepEqual(await notesOf({ preset: 'flightNav', outdated: true }), [[radioToo]]);
        assert.deepEqual(await notesOf({ preset: 'maidenTuning' }), [[]]);
    });

    test('a choice ends when the FC is read again: next aircraft, next opening of the tab', async () => {
        const t = fcTab({ video: 2 });
        t.open();
        await settled();
        t.select.choose('PAL');
        t.open();
        await settled();
        assert.equal(t.select.val(), 'NTSC');
        await t.apply();
        assert.deepEqual(t.sent, ['modes']);
    });

    test('an error reply to the EEPROM write, or none, is not saved: no reboot', async () => {
        for (const eeprom of [{ unsupported: 1 }, false]) {
            const t = fcTab({ video: 2, eeprom });
            t.open();
            await settled();
            t.select.choose('PAL');
            await t.apply();
            assert.deepEqual(t.seen.slice(1), [text('auxiliaryRadioWizardVideoStoreUnconfirmed', [text('auxiliaryRadioWizardVideoReason_refused')])]);
        }
    });
});

describe('writes MSP would refuse without an answer', () => {
    const run = async (options) => {
        const t = fcTab({ video: 2, ...options });
        t.open();
        await settled();
        t.select.choose('PAL');
        await t.apply();
        return t;
    };
    test('mode ranges: told at once, no question, nothing sent', async () => {
        const t = await run({ blocked: [MSPCodes.MSP_SET_MODE_RANGE] });
        assert.deepEqual([t.sent, t.seen], [[], [text('auxiliaryRadioWizardFcFailed_unreadable')]]);
    });
    test('logic conditions: only while Camber or Butterfly have changes to write', async () => {
        const blocked = [MSPCodes.MSP2_INAV_SET_LOGIC_CONDITIONS];
        assert.deepEqual((await run({ blocked, glider: true })).sent, []);
        assert.deepEqual((await run({ blocked })).sent, ['modes', 'video PAL', 'eeprom']);
    });
    test('setting: the modes are written, the question says why the video system stays', async () => {
        const t = await run({ blocked: [MSPCodes.MSPV2_SET_SETTING] });
        assert.deepEqual(t.sent, ['modes']);
        assert.deepEqual(t.seen[0].findings, ['The video system stays NTSC. ' + messages.auxiliaryRadioWizardVideoLock_unreadable.message]);
    });
});

describe('the OSD layouts ALT 1-3 of a preset', () => {
    const ITEMS = 172;
    const OSD_IDS = [BOX.OSD_OFF, BOX.OSD_ALT_1, BOX.OSD_ALT_2, BOX.OSD_ALT_3];
    const view = (bytes) => new DataView(Uint8Array.from(bytes).buffer);
    // The tab connected to an FC with an OSD: layouts 0-3 ({ [layout]: { [item]: word } }), answers
    // MSP2_INAV_OSD_LAYOUTS, takes MSP2_INAV_OSD_SET_LAYOUT_ITEM. osd false: firmware without OSD. sent: every write
    function osdTab({ video = 1, displayPort = false, layouts = {}, osd = true, feature = true, ids = OSD_IDS, adjust = null, osdEeprom = { unsupported: 0 } } = {}) {
        const select = videoSelect();
        const sent = [];
        const seen = [];
        const fc = { video, layouts: [0, 1, 2, 3].map((l) => Array.from({ length: ITEMS }, (_, i) => (layouts[l] && layouts[l][i]) || 0)) };
        let osdWrites = 0;
        const other = new Proxy(() => other, { get: () => () => other });
        const $ = (what) => {
            if (what === select || what === '#radio-wizard-video-system') return select;
            if (what !== '<option>') return other;
            const option = { val(v) { option.value = v; return option; }, text: () => option, prop(_, off) { option.disabled = off; return option; } };
            return option;
        };
        const scope = {
            $, MSPCodes, compareVideoSystem, encodeVideoSystem, videoSystemLocks, isArmed, createVideoSystemWriter, runFcApply, videoSystemChoices, hasMspDisplayPort,
            hasLegacyDjiPort, VIDEO_SYSTEM_SETTING: 'osd_video_system', CONFIGURATOR: { connectionValid: true },
            FC: {
                CONFIG: { armingFlags: 0 }, MODE_RANGES: [], SERIAL_CONFIG: { ports: displayPort ? [{ functions: ['MSP_DISPLAYPORT'] }] : [] }, isFeatureEnabled: () => feature,
            },
            MSP: {
                blockedWriteSource: () => false,
                promise: async (code, data) => {
                    if (code === MSPCodes.MSP2_INAV_OSD_LAYOUTS) {
                        if (!osd) return { unsupported: 1, data: view([]) };
                        return { unsupported: 0, data: data ? view(fc.layouts[data[0]].flatMap((w) => [w & 0xFF, w >> 8])) : view([4, ITEMS]) };
                    }
                    if (code === MSPCodes.MSP2_INAV_OSD_SET_LAYOUT_ITEM) {
                        sent.push(`osd ${data.join(',')}`);
                        osdWrites++;
                        fc.layouts[data[0]][data[1]] = data[2] | (data[3] << 8);
                        return { unsupported: 0 };
                    }
                    sent.push(code === MSPCodes.MSP_EEPROM_WRITE ? 'eeprom' : code);
                    // the EEPROM write right after the OSD layouts
                    return osdWrites && sent.at(-2)?.startsWith('osd') ? osdEeprom : { unsupported: 0 };
                },
            },
            mspHelper: {
                loadFeatures: (done) => done(), loadSerialPorts: (done) => done(),
                getSetting: async () => ({ value: fc.video, setting: { table: { values: VIDEO_TYPES } } }),
                setSetting: async (_, value) => { sent.push(`video ${VIDEO_TYPES[value]}`); fc.video = value; return true; },
            },
            radioWizardShown: true, showRadioWizardVideo: () => {}, radioWizardPlainMessage: text, i18n: { getMessage: text }, modeRangesChanged: () => false,
            radioWizardSliderRanges: () => [], gliderChanged: () => false, glider: { busy: false }, renderRadioWizard: () => {}, radioWizardEthosShown: () => false,
            IDS: ids, ADJUST: adjust, adjustmentName: () => 'ROLL FF', FIRST_AUX_CHANNEL: 5,
            writeRadioWizardAdjustments: async () => { sent.push('adjust'); return { status: 'saved', reason: null }; },
            planOsdLayouts, OSD_NONE, OSD_SCREENS, decodeOsdLayoutCounts, decodeOsdLayout, encodeLayoutItem, writeOsdLayouts,
            radioWizardTab: { knownIds: [], saveModes: (done) => { sent.push('modes'); done({ status: 'saved' }); } },
            radioWizardProgress: () => ({ close() {} }), setRadioWizardSliders: () => {},
            radioWizardAsk: async (o) => { seen.push({ rows: o.rows, findings: o.findings }); return true; },
            radioWizardNotice: (_, o) => { seen.push(o); },
            askRadioWizardRadioToo: async () => {}, radioWizardFailed: (err) => { throw err; },
            GUI: { log() {}, tab_switch_cleanup: () => seen.push('reboot') }, console: { error() {} },
        };
        // A preset with these modes; its OSD plan as radioWizardCompute() makes it
        const compute = `function radioWizardCompute() {
            const plan = { ok: true, ranges: [], wanted: IDS.map(function (id) { return { id: id }; }) };
            const osd = radioWizardOsdPlan(plan, radioWizardVideo && radioWizardVideo.chosen);
            return { plan: plan, preset: 'flightNav', outdated: false, edgetx: { tuning: null }, adjust: ADJUST, osd: osd, fcFindings: osd.findings };
        }`;
        const api = evaluate([
            'let radioWizardVideo = null; let radioWizardOsd = null;', block(/^const radioWizardVideoWriter = [\s\S]*?^}\);/m), compute,
            ...['mspAccepted', 'radioWizardWriteBlocked', 'loadRadioWizardVideoSystems', 'fillRadioWizardVideoSystems', 'radioWizardVideoContext', 'radioWizardFcVideoLabel',
                'writeRadioWizardVideoSystem', 'fcWriteBlocker', 'radioWizardVideoLockText', 'radioWizardVideoFailureText', 'applyRadioWizardToFc', 'radioWizardAdjustmentRows', 'radioWizardFcConfirmation',
                'finishRadioWizardFcApply', 'radioWizardOsdPlan', 'radioWizardOsdVideo', 'readRadioWizardOsdLayouts', 'keepRadioWizardRead', 'loadRadioWizardOsd', 'writeRadioWizardOsd',
                'radioWizardFindingText', 'radioWizardFindingTexts', 'radioWizardCancelOr'].map(source),
            block(/^ {4}\$\('#radio-wizard-video-system'\)\.on\('change'[\s\S]*?^ {4}}\);/m),
        ], scope, '{ open: () => { loadRadioWizardVideoSystems(); loadRadioWizardOsd(); }, apply: () => applyRadioWizardToFc("Apply") }');
        return { ...api, select, sent, seen, fc };
    }
    const run = async (options, choose = null) => {
        const t = osdTab(options);
        t.open();
        await settled();
        if (choose) t.select.choose(choose);
        await t.apply();
        return t;
    };
    const note = (key, params) => text('auxiliaryRadioWizardLevel_info') + ': ' + text(key, params);
    const ADJUST = { ok: true, writes: [{ index: 0, slotIndex: 0, auxChannelIndex: 5, range: { start: 1150, end: 1350 }, adjustmentFunction: 17, auxSwitchChannelIndex: 6 }], cleared: [] };

    test('empty ALT 1-3: the question says so; written after the modes and the adjustment ranges, stored, then the video system and the reboot', async () => {
        const t = await run({ video: 1, displayPort: true, adjust: ADJUST }, 'HDZERO');
        const osd = t.sent.filter((s) => s.startsWith('osd'));
        assert.equal(osd.length, 39);
        assert.deepEqual(t.sent.filter((s) => !s.startsWith('osd')), ['modes', 'adjust', 'eeprom', 'video HDZERO', 'eeprom']);
        assert.deepEqual([t.sent.indexOf(osd[0]), t.sent.indexOf(osd.at(-1)) + 1], [2, t.sent.indexOf('eeprom')]);
        // the screens of the HD grid, by hand: RSSI at 1,1; MESSAGES at 11,16 = 0x240B
        assert.deepEqual([osd[0], osd.includes('osd 1,30,11,36'), osd.some((s) => s.startsWith('osd 0,'))], ['osd 1,0,65,32', true, false]);
        assert.deepEqual(t.seen[0].rows.at(-2), [text('auxiliaryRadioWizardOsdLayouts'), text('auxiliaryRadioWizardOsdFill', ['HDZERO', '50', '18'])]);
        assert.deepEqual(t.seen[1].notes, [text('auxiliaryRadioWizardVideoSaved', ['HDZERO']), text('auxiliaryRadioWizardAdjustSaved'), text('auxiliaryRadioWizardOsdSaved')]);
        assert.equal(t.seen.at(-1), 'reboot');
    });
    test('no video system chosen: the grid of the FC\'s (PAL), no reboot; layout 0 as it was', async () => {
        const layout0 = { 7: 0x2000 | (12 << 6) | 13, 30: 0x2000 | (13 << 6) | 1 };
        const t = await run({ video: 1, layouts: { 0: layout0 } });
        assert.deepEqual([t.sent.length, t.sent[0], t.sent.at(-1), t.sent.includes('osd 1,15,85,33')], [1 + 39 + 1, 'modes', 'eeprom', true]);   // ALTITUDE 0x2155
        assert.deepEqual([t.fc.layouts[0][7], t.fc.layouts[0][30], t.fc.layouts[0].filter(Boolean).length], [layout0[7], layout0[30], 2]);
        assert.equal(t.seen.includes('reboot'), false);
    });
    test('MSP DisplayPort with AUTO on the FC and no HD system chosen: nothing written, the note asks for the HD system', async () => {
        const t = await run({ video: 0, displayPort: true });
        assert.deepEqual([t.sent, t.seen[0].rows, t.seen[0].findings], [['modes'], [], [note('auxiliaryRadioWizardOsd_VIDEO_NEEDS_HD', ['AUTO'])]]);
        assert.deepEqual(t.seen[1].notes, [text('auxiliaryRadioWizardOsd_VIDEO_NEEDS_HD', ['AUTO'])]);
        // analog OSD with AUTO: the 13 rows as before (ALTITUDE at 21,3 = 0x20D5)
        const analog = await run({ video: 0 });
        assert.deepEqual([analog.sent.length, analog.sent.includes('osd 1,15,213,32')], [1 + 39 + 1, true]);
    });
    test('ALT 1-3 set up already: untouched, said in the question and in the result', async () => {
        const t = await run({ layouts: { 2: { 12: 0x2000 | 0x105 } } });
        assert.deepEqual(t.sent, ['modes']);
        assert.deepEqual([t.seen[0].rows, t.seen[0].findings], [[], [note('auxiliaryRadioWizardOsd_CONFIGURED')]]);
        assert.deepEqual(t.seen[1].notes, [text('auxiliaryRadioWizardOsd_CONFIGURED')]);
        assert.deepEqual(t.fc.layouts[2][12], 0x2000 | 0x105);
    });
    test('without OSD on the FC, or with the OSD feature off: nothing written, a note', async () => {
        for (const [options, code] of [[{ osd: false }, 'NO_OSD'], [{ feature: false }, 'OSD_OFF']]) {
            const t = await run(options);
            assert.deepEqual([t.sent, t.seen[0].findings, t.seen[1].notes], [['modes'], [note(`auxiliaryRadioWizardOsd_${code}`)], [text(`auxiliaryRadioWizardOsd_${code}`)]], code);
        }
    });
    test('MULTI FUNCTION while layout 0 does not show its element: a note in the question', async () => {
        const t = await run({ ids: OSD_IDS.concat(BOX.MULTI_FUNCTION) });
        assert.deepEqual(t.seen[0].findings, [note('auxiliaryRadioWizardOsd_MULTI_FUNCTION', ['S1'])]);
        const shown = await run({ ids: OSD_IDS.concat(BOX.MULTI_FUNCTION), layouts: { 0: { 144: 0x2000 | 0x104 } } });
        assert.deepEqual(shown.seen[0].findings, []);
    });
    test('the OSD layouts not stored: said, no video system, no reboot', async () => {
        const t = await run({ video: 1, displayPort: true, osdEeprom: { unsupported: 1 } }, 'HDZERO');
        assert.deepEqual([t.sent.includes('video HDZERO'), t.seen.includes('reboot')], [false, false]);
        assert.deepEqual([t.seen[1].intro, t.seen[1].error], [text('auxiliaryRadioWizardFcSaved'), text('auxiliaryRadioWizardOsdFailed_notStored')]);
    });
    test('a model without tuning sets the wizard\'s earlier ranges free: the result says removed, not saved', () => {
        const told = (cleared) => {
            const seen = [];
            const scope = {
                radioWizardPlainMessage: text, $: () => ({ length: 0 }), GUI: { log() {} }, radioWizardNotice: (_, o) => seen.push(o), radioWizardShown: false, CONFIGURATOR: { connectionValid: false },
            };
            evaluate(['radioWizardVideoLockText', 'radioWizardVideoFailureText', 'finishRadioWizardFcApply'].map(source), scope, 'finishRadioWizardFcApply')(
                'Apply', { status: 'saved', adjust: { status: 'saved', reason: null }, video: null }, false, null, { adjust: { cleared }, osd: null });
            return seen[0].notes;
        };
        assert.deepEqual(told([0, 1, 2, 3, 4]), [text('auxiliaryRadioWizardAdjustRemoved')]);
        assert.deepEqual(told([]), [text('auxiliaryRadioWizardAdjustSaved')]);
        assert.match(text('auxiliaryRadioWizardAdjustRemoved'), /removed/);
    });
});

describe('what the dialogs and the locks say about the model', () => {
    const { BEEPER, NAV_RTH, FAILSAFE, FLAPERON } = BOX;
    // what the FC has: all adjustment ranges free, conditions that read the channels (RC channel > 1500)
    const FREE_RANGE = { slotIndex: 0, auxChannelIndex: 0, range: { start: 900, end: 900 }, adjustmentFunction: 0, auxSwitchChannelIndex: 0 };
    const adjustmentList = (...used) => used.concat(new Array(20 - used.length).fill(FREE_RANGE));
    const reading = (channel) => ({ enabled: 1, activatorId: -1, operation: 2, operandAType: 1, operandAValue: channel, operandBType: 0, operandBValue: 1500, flags: 0 });
    const compute = ({ model = 'assignment', overrides = {}, knobs = {}, servo = [], conditions = [], logic = 'OR', aux = 12, known = MODES.map((m) => m.id), name = '', presetName = '', arming = null, adjustments = adjustmentList(), osd = null, video = null, connected = false,
        triggers = {}, roles = null, rssi = 0, settings = [], ranges = [], stored = [], pins = {}, loading = false, link = 12 }) => evaluate(
        [block(/^const RADIO_WIZARD_FILE_FINDINGS = .*$/m), ...['radioWizardCompute', 'radioWizardAssignment', 'radioWizardModelInput', 'radioWizardPresetModel', 'radioWizardReservedChannels', 'radioWizardConditionChannels', 'gliderChannelNumber', 'radioWizardFindingText', 'radioWizardFindingTexts', 'radioWizardOsdPlan', 'radioWizardOsdVideo', 'radioWizardPlatform', 'radioWizardProfile', 'radioWizardOfferedIds', 'radioWizardEthosModel'].map(source)],
        {
            radioWizardTemplateId: () => 'horus', radioWizardTab: { knownIds: known, auxChannelCount: aux }, FC: { AUX_CONFIG_IDS: known, MIXER_CONFIG: { platformType: 1 }, MODE_RANGES: ranges.concat(ranges.length ? new Array(40 - ranges.length).fill({ id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } }) : []), RC_MAP: [0, 1, 3, 2], CONFIG: { name: 'Test' } },
            wizardModelPreset, radioWizardModel: model, checkStoredRanges, radioWizardStoredRanges: stored, planApply, assignmentModel, presetModel, presetUsedSwitches,
            radioWizardKnobs: { horus: knobs }, radioWizardSetup: { overrides: { horus: overrides }, channels: { horus: pins }, names: { horus: name }, saved: { horus: null }, presetNames: { horus: presetName }, presetSaved: { horus: null } },
            radioWizardState: { voice: false, transmitter: 'horus' }, radioWizardCustoms: { horus: [] }, customModelName, radioModelBoard, presetChangesOf,
            radioWizardKnobServoChannels: servo, radioWizardRssiChannel: rssi, radioWizardSettingChannels: settings, adjustmentsWritten, otherAdjustmentChannels, dependsOnChannel, logicConditionChannelUses, logicConditionRcChannels, triggerRcChannels,
            glider: { loading, conditions: conditions && conditions.map((c) => (typeof c === 'number' ? reading(c) : c)), roles, channel: { camber: -1, butterfly: -1, ...triggers } },
            gliderLabel: (trigger) => text('auxiliaryRadioWizardKnobFunction_' + trigger), radioWizardModeName: (id) => `box ${id}`,
            radioWizardKnobFunctions: {}, radioWizardLink: { id: link }, radioWizardRangeLogic: logic, FIRST_AUX_CHANNEL: 5,
            radioWizardPlainMessage: text, i18n: { getMessage: text }, planAdjustments, radioWizardArming: arming, radioWizardAdjustments: adjustments,
            planOsdLayouts, radioWizardOsd: osd, radioWizardVideo: video,
            // the core proposal of the FC's platform: without FC the fixed-wing proposal
            CONFIGURATOR: { connectionValid: connected }, PROFILES, platformProfile, wizardPlatform, radioWizardEthosShown: () => false,
        },
        '(() => { const c = radioWizardCompute(); return { ...c, texts: radioWizardFindingTexts(c.radioFindings, false), errors: radioWizardFindingTexts(c.radioFindings, true) }; })()');
    const codes = (findings) => [...new Set(findings.map((f) => f.code))].sort();
    const coreError = (channel, name, user) => text('auxiliaryRadioWizardLevel_error') + ': ' + text('auxiliaryRadioWizardCoreChannelReserved', [channel, name, user]);

    test('launch mode and servo trim always on (no box on the FC): the preset leaves them out, nothing to warn about', () => {
        const known = MODES.map((m) => m.id).filter((id) => ![BOX.NAV_LAUNCH, BOX.SERVO_AUTOTRIM].includes(id));
        const c = compute({ model: 'maidenTuning', known, connected: true });
        assert.deepEqual([c.plan.ok, c.edgetx.ok, codes(c.fcFindings).includes('MODE_NOT_ON_FC')], [true, true, false]);
        const cells = (sw) => c.view.rows.find((row) => row.sw === sw).cells.map((cell) => cell.value);
        assert.deepEqual([cells('SE'), cells('SG')], [['', '', ''], ['', '', '']]);
        assert.ok(!c.usedSwitches.includes('SE') && !c.usedSwitches.includes('SG'));
    });

    test('warnings about the model stand in the dialogs for the radio and the file too, each text once', () => {
        // SH: momentary; S1 feeds CH9, which nothing reads; LS feeds CH8, which a servo and a condition read
        const own = compute({ overrides: { SH: { 1: FAILSAFE } }, knobs: { S1: { channel: 9 }, LS: { channel: 8 } }, servo: [8], conditions: [8] });
        ['NOT_READ', 'NEEDS_LATCHING', 'CHANNEL_SHARED', 'ELRS_HYBRID'].forEach((code) => {
            assert.equal(codes(own.radioFindings).includes(code), true, code);
            assert.equal(codes(own.fcFindings).includes(code), true, code);
        });
        assert.equal(new Set(own.texts).size, own.texts.length);
        assert.equal(own.edgetx.ok, true);
    });

    test('the Custom model after the Servo Wizard: switches give way, the core locks, unread rules lock', () => {
        // SB (CH8 without servos) moves to CH9 when a servo reads CH8; nothing locked
        const plain = compute({ overrides: { SB: { 0: BEEPER } } });
        const moved = compute({ overrides: { SB: { 0: BEEPER } }, servo: [8] });
        const sb = (c) => c.view.rows.find((row) => row.sw === 'SB').channel;
        assert.deepEqual([sb(plain), sb(moved), moved.plan.ok, moved.edgetx.ok], [8, 9, true, true]);
        // CH7 (SD, RTH) moves a servo: RTH gives way
        const rth = compute({ servo: [7] });
        assert.deepEqual([rth.plan.ok, rth.edgetx.ok, rth.errors, rth.view.rows.find((row) => row.sw === 'SD').channel], [true, true, [], 8]);
        // CH5 (SF, ARM) does: ARM stays, the FC, the radio and the file are locked, said once
        const core = compute({ servo: [5] });
        assert.deepEqual([core.plan.ok, core.edgetx.ok, core.errors, core.view.rows.find((row) => row.sw === 'SF').channel],
            [false, false, [coreError('5', 'SF', text('auxiliaryRadioWizardUser_servo'))], 5]);
        // Servo rules not read: locked like a preset, one text also with a knob that wants a channel
        const unread = compute({ servo: null, knobs: { S1: { channel: 9 } } });
        const unreadText = text('auxiliaryRadioWizardLevel_error') + ': ' + text('auxiliaryRadioWizardServoRulesUnread');
        assert.deepEqual([unread.plan.ok, unread.edgetx.ok, unread.errors], [false, false, [unreadText]]);
        const presetUnread = compute({ model: 'flightNav', servo: null });
        assert.deepEqual([presetUnread.edgetx.ok, presetUnread.errors], [false, [unreadText]]);
    });

    // Everything on the FC that can have a channel, on CH ch: what the tab is given and who the finding names
    const range = (id, ch, start = 1500, end = 2100) => ({ id, auxChannelIndex: ch - 5, range: { start, end } });
    const adjustment = (activation, value) => ({ ...FREE_RANGE, auxChannelIndex: activation - 5, range: { start: 1500, end: 2100 }, adjustmentFunction: 14, auxSwitchChannelIndex: value - 5 });
    const override = (ch) => ({ enabled: 1, activatorId: -1, operation: 38, operandAType: 0, operandAValue: ch, operandBType: 0, operandBValue: 2000, flags: 0 });
    const USERS = {
        servo: [(ch) => ({ servo: [ch] }), 'servo mixer rule'],
        camber: [(ch) => ({ triggers: { camber: ch - 5 } }), 'Camber'],
        butterfly: [(ch) => ({ triggers: { butterfly: ch - 5 } }), 'Butterfly'],
        override: [(ch) => ({ conditions: [reading(16), override(ch)] }), 'logic condition 1 (Override RC Channel)'],
        rssi: [(ch) => ({ rssi: ch }), 'RSSI channel (Receiver tab)'],
        activation: [(ch) => ({ adjustments: adjustmentList(FREE_RANGE, adjustment(ch, 16)) }), 'adjustment range 2'],
        value: [(ch) => ({ adjustments: adjustmentList(FREE_RANGE, adjustment(16, ch)) }), 'adjustment range 2'],
        setting: [(ch) => ({ settings: [{ name: 'gimbal_pan_channel', channel: ch }] }), 'setting gimbal_pan_channel'],
        // Camber as changed in the Programming tab: the boxes cannot show it, the condition still holds the channel
        trigger: [(ch) => ({ conditions: [reading(ch)], roles: { camberSpeed: 0 } }), 'logic condition 0'],
    };
    const SOFT = {
        condition: [(ch) => ({ conditions: [reading(ch)] }), 'logic condition 0'],
        mode: [(ch) => ({ ranges: [range(999, ch)] }), 'mode box 999'],
    };
    const shared = (channel, names, user) => `${text('auxiliaryRadioWizardLevel_warn')}: ${text('auxiliaryRadioWizardChannelShared', [channel, names, user])}`;
    const skipped = (channel, user) => `${text('auxiliaryRadioWizardLevel_info')}: ${text('auxiliaryRadioWizardChannelSkipped', [channel, user])}`;
    const notes = (c) => c.texts.filter((line) => / is (also used by|left free)/.test(line));
    const channelOf = (c, sw) => c.view.rows.find((row) => row.sw === sw).channel;

    test('every user of a channel is known and named: ARM and the core of a preset lock, RTH and stabilisation give way', () => {
        Object.entries(USERS).forEach(([kind, [on, user]]) => {
            const lock = (options, error) => {
                const c = compute(options);
                assert.deepEqual([c.plan.ok, c.plan.ranges, c.edgetx.ok, c.errors], [false, [], false, [error]], kind);
            };
            lock(on(5), coreError('5', 'SF', user));
            lock({ model: 'flightNav', ...on(5) }, coreError('5', 'ARM', user));
            lock({ model: 'flightNav', ...on(6) }, coreError('6', 'MODE', user));
            const rth = compute(on(7));
            assert.deepEqual([rth.plan.ok, rth.edgetx.ok, channelOf(rth, 'SA'), channelOf(rth, 'SD'), notes(rth)], [true, true, 6, 8, [skipped('7', user)]], kind);
            assert.deepEqual([channelOf(compute(on(6)), 'SA'), channelOf(compute(on(6)), 'SD')], [7, 8], kind);
            assert.ok(!compute({ model: 'flightNav', ...on(8) }).plan.ranges.some((r) => r.auxChannelIndex === 3), kind);
            // a channel the pilot chose himself: said with the user, not moved
            const pinned = compute({ pins: { SD: 9 }, ...on(9) });
            assert.equal(channelOf(pinned, 'SD'), 9, kind);
            assert.equal(pinned.errors.length, 1, kind);
            assert.ok(pinned.errors[0].includes(user) && !pinned.plan.ok && !pinned.edgetx.ok, `${kind}: ${pinned.errors[0]}`);
        });
    });

    test('a proportional knob shares its channel with servo rules only', () => {
        const knobs = { LS: { channel: 9 } };
        assert.deepEqual([compute({ knobs, servo: [9] }).errors, compute({ knobs, servo: [9], conditions: [9] }).errors], [[], []]);
        ['rssi', 'activation', 'value', 'camber', 'override', 'setting', 'trigger'].forEach((kind) => {
            const c = compute({ knobs, ...USERS[kind][0](9), servo: [9] });
            assert.deepEqual([c.errors.length, c.plan.ok, c.edgetx.ok], [1, false, false], kind);
        });
        assert.deepEqual(compute({ knobs, servo: [9], rssi: 9 }).errors,
            [text('auxiliaryRadioWizardLevel_error') + ': ' + text('auxiliaryRadioWizardKnob_CHANNEL_RESERVED', ['LS', '9', USERS.rssi[1]])]);
        // steps go to the next free channel
        const steps = compute({ knobs: { LS: { steps: [BEEPER, null] } }, rssi: 8 });
        assert.deepEqual([steps.errors, steps.view.knobs.find((k) => k.sw === 'LS').channel], [[], 9]);
    });

    test('a soft user moves the switches outside the core of a Custom model, nothing else; said once either way', () => {
        const sb = { overrides: { SB: { 0: BEEPER } } };
        const plain = compute(sb);
        assert.deepEqual(notes(plain), []);
        Object.entries(SOFT).forEach(([kind, [on, user]]) => {
            [[5, 'SF'], [6, 'SA'], [7, 'SD']].forEach(([ch, sw]) => {
                const core = compute({ ...sb, ...on(ch) });
                assert.deepEqual([core.errors, core.edgetx.yaml, core.plan.wanted, notes(core)], [[], plain.edgetx.yaml, plain.plan.wanted, [shared(String(ch), sw, user)]], `${kind} ${ch}`);
            });
            const eight = compute({ ...sb, ...on(8) });
            assert.deepEqual([eight.errors, channelOf(eight, 'SB'), notes(eight)], [[], 9, [skipped('8', user)]], kind);
            assert.deepEqual(notes(compute({ ...sb, ...on(12) })), [], `${kind}: a channel the model does not get to`);
        });
    });

    test('a soft user moves and locks nothing in a preset, also on a link with 8 channels', () => {
        // Flight & Navigation on the Horus: ARM on SF, the modes on SA, SB, SD and SE, functions on SB and SH, OSD layouts on S1
        const names = { 5: 'SF', 6: 'SA, SB, SD, SE', 7: 'SB, SH', 8: 'S1' };
        const plain = compute({ model: 'flightNav', link: 8 });
        assert.ok(plain.edgetx.ok && plain.plan.ok);
        Object.entries(SOFT).forEach(([kind, [on, user]]) => Object.entries(names).forEach(([ch, sws]) => {
            const c = compute({ model: 'flightNav', link: 8, ...on(Number(ch)) });
            assert.deepEqual([c.errors, c.edgetx.ok, c.plan.ok, c.edgetx.yaml, c.plan.wanted], [[], true, true, plain.edgetx.yaml, plain.plan.wanted], `${kind} ${ch}`);
            assert.deepEqual(notes(c).map((line) => line.replace(/\(.*?\)/, '')), [shared(ch, '', user).replace('()', '')], kind);
            sws.split(', ').forEach((sw) => assert.ok(notes(c)[0].includes(sw), `${ch} ${sw}: ${notes(c)[0]}`));
        }));
    });

    test('a preset saved, then the launch mode on for good or the GPS off: the hidden range is its own, nothing locks', () => {
        const all = MODES.map((m) => m.id);
        [['maidenTuning', [BOX.NAV_LAUNCH]], ['flightNav', [BOX.NAV_RTH, BOX.NAV_POSHOLD, BOX.NAV_LAUNCH, BOX.NAV_CRUISE, BOX.NAV_WP]]].forEach(([model, hidden]) => {
            const saved = compute({ model, link: 16 });
            const stored = saved.plan.ranges.filter((r) => hidden.includes(r.id));
            assert.ok(saved.plan.ok && stored.length > 0, model);
            const known = all.filter((id) => !hidden.includes(id));
            const after = compute({ model, known, link: 16, connected: true, ranges: saved.plan.ranges });
            assert.deepEqual([after.errors, after.plan.ok, after.edgetx.ok], [[], true, true], model);
            [...new Set(stored.map((r) => String(r.auxChannelIndex + 5)))].forEach((ch) => assert.equal(notes(after).filter((line) => line.includes(`CH${ch} `)).length, 1, `${model} CH${ch}`));
        });
    });

    test('the radio model needs a save first while the tuning ranges of an earlier preset are still on the FC', () => {
        const left = adjustmentList(...tuningRanges(8, 9, 0));
        // the modes are on the FC already, so only the adjustment ranges can make it outdated
        const outdated = (model, adjustments) => compute({ model, link: 16, adjustments, stored: compute({ model, link: 16 }).plan.ranges }).outdated;
        assert.deepEqual([outdated('assignment', adjustmentList()), outdated('assignment', left)], [false, true]);
        // no room for the tuning ranges: nothing to write, but the FC does not match the model either
        assert.equal(outdated('maidenTuning', new Array(20).fill(adjustment(16, 16))), true);
        const maiden = compute({ model: 'maidenTuning', link: 16 });
        const own = adjustmentList();
        maiden.adjust.writes.forEach(({ index, ...write }) => { own[index] = write; });
        assert.deepEqual([outdated('maidenTuning', adjustmentList()), outdated('maidenTuning', own)], [true, false]);
    });

    test('the conditions of Camber: named by the box while it shows the channel, by themselves when it does not', () => {
        const roles = { camberSpeed: 0 };
        const rth = (triggers) => notes(compute({ conditions: [reading(7), reading(7)], roles, triggers }));
        assert.deepEqual([rth({ camber: 2 }), rth({})], [[skipped('7', 'Camber, logic condition 0, logic condition 1')], [skipped('7', 'logic condition 0, logic condition 1')]]);
        // chosen in the box, not saved yet: both channels
        const moved = compute({ conditions: [reading(6)], roles, triggers: { camber: 2 } });
        assert.deepEqual([channelOf(moved, 'SA'), channelOf(moved, 'SD')], [8, 9]);
        const core = compute({ conditions: [reading(5)], roles, triggers: { camber: 0 } });
        assert.deepEqual(core.errors, [coreError('5', 'SF', 'Camber')]);
    });

    test('not read: nothing applied or written, said once, whatever is missing', () => {
        const unreadText = text('auxiliaryRadioWizardLevel_error') + ': ' + text('auxiliaryRadioWizardServoRulesUnread');
        [{ servo: null }, { conditions: null }, { loading: true }, { rssi: null }, { settings: null }, { adjustments: null }].forEach((missing) => ['assignment', 'flightNav', 'maidenTuning'].forEach((model) => {
            const c = compute({ model, knobs: { S2: { steps: [BEEPER, null] } }, ...missing });
            const errors = c.fcFindings.concat(c.radioFindings).filter((f) => f.level === 'error').map((f) => f.code);
            assert.deepEqual([c.plan.ok, c.plan.ranges, c.edgetx.ok, c.errors, [...new Set(errors)]], [false, [], false, [unreadText], ['SERVO_RULES_UNREAD']], `${model} ${JSON.stringify(missing)}`);
        }));
    });

    test('nothing reserves against itself: after a save the same setup gets the same channels', () => {
        const known = MODES.map((m) => m.id);
        const setup = { overrides: { SB: { 0: BEEPER } }, knobs: { S2: { steps: [BEEPER, null] } }, rssi: 12, servo: [8], link: 16 };
        ['assignment', 'maidenTuning', 'flightNav'].forEach((model) => {
            const first = compute({ ...setup, model, known });
            assert.ok(first.plan.ok && first.adjust.ok && first.edgetx.ok, `${model}: ${first.errors}`);
            // as the FC has it afterwards: the ranges and the adjustment ranges written
            const adjustments = adjustmentList();
            first.adjust.writes.forEach(({ index, ...write }) => { adjustments[index] = write; });
            const second = compute({ ...setup, model, known, ranges: first.plan.ranges, adjustments });
            assert.deepEqual([second.plan.ranges, second.edgetx.yaml, second.adjust.writes], [first.plan.ranges, first.edgetx.yaml, first.adjust.writes], model);
        });
        // the tuning of an earlier preset is set free by the Custom model: its channels are not kept free either
        const tuned = compute({ overrides: { SB: { 0: BEEPER } }, adjustments: adjustmentList(...tuningRanges(8, 9, 0)) });
        assert.deepEqual([channelOf(tuned, 'SB'), tuned.adjust.cleared], [8, [0, 1, 2, 3, 4]]);
        // a disabled range, an empty mode range and one that is always on use nothing
        const unused = compute({ overrides: { SB: { 0: BEEPER } }, ranges: [range(999, 8, 900, 900), range(998, 8, 900, 2100)], adjustments: adjustmentList({ ...adjustment(8, 8), adjustmentFunction: 0 }) });
        assert.equal(channelOf(unused, 'SB'), 8);
    });

    test('without a name the suggestion goes into the radio file: craft name, after the prefix of the preset', () => {
        const name = (options) => /name: "(.*)"/.exec(compute({ connected: true, ...options }).edgetx.yaml)[1];
        assert.deepEqual([name({ model: 'maidenTuning' }), name({ model: 'flightNav' }), name({})], ['MT Test', 'FN Test', 'Test']);
        assert.equal(name({ model: 'flightNav', presetName: 'Mine' }), 'Mine');
    });

    test('the name of the model goes into the radio file; without one the craft name', () => {
        const named = compute({ name: '  Glider 2 ' });
        assert.deepEqual([named.edgetx.modelName, named.edgetx.yaml.includes('\r\n   name: "Glider 2"\r\n')], ['Glider 2', true]);
        assert.equal(compute({}).edgetx.modelName, 'Test');
        assert.equal(compute({ model: 'flightNav', name: 'Glider' }).edgetx.modelName, 'Test');
        // A preset with a name of its own (a saved preset model) takes that one
        const preset = compute({ model: 'flightNav', name: 'Glider', presetName: ' Wing  2 ' });
        assert.deepEqual([preset.edgetx.modelName, preset.edgetx.yaml.includes('\r\n   name: "Wing 2"\r\n')], ['Wing 2', true]);
        // Longer than the X10 takes (15) or with characters EdgeTX does not keep: cut and changed, with the warning
        const long = compute({ name: 'Glider/Two:Long-Wing' });
        assert.equal(long.edgetx.modelName, 'Glider_Two_Long');
        assert.equal(codes(long.radioFindings).includes('NAME_ADJUSTED'), true);
        assert.equal(long.edgetx.ok, true);
    });

    test('a preset as well; its own findings once', () => {
        const preset = compute({ model: 'flightNav', knobs: { S2: { channel: 9 } } });   // S1 carries the preset's OSD layouts
        assert.deepEqual([preset.radioFindings.filter((f) => f.code === 'NOT_READ').length, preset.edgetx.ok], [1, true]);
        // It never puts a switch on a servo channel: the ones from CH8 on give way, its core does not and locks
        const core = compute({ model: 'flightNav', servo: [6] });
        assert.deepEqual([core.errors.length, core.plan.ok, core.edgetx.ok], [1, false, false]);
    });

    test('the OSD layouts ALT 1-3: a preset gets them planned, the Custom model never, also with OSD ALT modes on its switches', () => {
        const empty = { layoutCount: 4, itemCount: 172, layouts: [0, 1, 2, 3].map(() => new Array(172).fill(0)) };
        const video = { choices: [{ type: 1, name: 'PAL', enabled: true }], fcType: 1, osdFeature: true, chosen: null };
        const own = compute({ overrides: { SB: { 0: BOX.OSD_ALT_1, 2: BOX.OSD_ALT_2 } }, osd: empty, video });
        assert.deepEqual([own.plan.wanted.some((r) => r.id === BOX.OSD_ALT_1), own.osd, codes(own.fcFindings).some((c) => c.startsWith('OSD'))], [true, null, false]);
        const preset = compute({ model: 'flightNav', osd: empty, video });
        assert.deepEqual([preset.osd.action, preset.osd.grid.name, preset.osd.writes.length], ['write', 'PAL', 39]);
        // not read yet: said, nothing locked
        const unread = compute({ model: 'flightNav' });
        assert.deepEqual([unread.osd.action, unread.fcFindings.filter((f) => f.code === 'UNREAD').map((f) => f.level), unread.errors], ['none', ['info'], []]);
    });

    test('what only concerns the FC stays out, and no warning locks', () => {
        const without = compute({ known: MODES.map((m) => m.id).filter((id) => id !== NAV_RTH) });
        assert.deepEqual([codes(without.fcFindings).includes('MODE_NOT_ON_FC'), codes(without.radioFindings).includes('MODE_NOT_ON_FC')], [true, false]);
        assert.equal(without.edgetx.ok, true);
        const few = compute({ aux: 1 });
        assert.deepEqual([few.plan.ok, few.edgetx.ok, codes(few.radioFindings).includes('CHANNEL_NOT_AVAILABLE')], [false, true, false]);
    });

    test('mode_range_logic_operator AND: a mode with several ranges locks the FC, the radio and the file', () => {
        const twice = { SC: { 0: BEEPER }, SB: { 0: BEEPER } };
        const locks = (options) => { const c = compute(options); return [c.plan.ok, c.edgetx.ok, c.errors]; };
        const and = text('auxiliaryRadioWizardLevel_error') + ': ' + text('auxiliaryRadioWizardRangeLogicAnd', ['BEEPER']);
        const unread = text('auxiliaryRadioWizardLevel_error') + ': ' + text('auxiliaryRadioWizardRangeLogicUnread', ['BEEPER']);
        assert.deepEqual(locks({ overrides: twice }), [true, true, []]);
        assert.deepEqual(locks({ overrides: twice, logic: 'AND' }), [false, false, [and]]);
        assert.deepEqual(compute({ overrides: twice, logic: 'AND' }).plan.ranges, []);
        // Not read: the same only where it matters
        assert.deepEqual(locks({ overrides: twice, logic: null }), [false, false, [unread]]);
        for (const logic of ['AND', null]) {
            assert.deepEqual(locks({ overrides: { SC: { 0: BEEPER }, SB: { 0: FLAPERON } }, logic }), [true, true, []]);
            assert.deepEqual(locks({ model: 'flightNav', logic }), [true, true, []]);
            assert.deepEqual(locks({ model: 'maidenTuning', logic }), [true, true, []]);
        }
        // The FC gets no range of a mode it does not offer
        assert.deepEqual(locks({ overrides: twice, logic: 'AND', known: MODES.map((m) => m.id).filter((id) => id !== BEEPER) }), [true, true, []]);
    });
});

describe('where the keyboard starts in a dialog', () => {
    // Elements with just what the dialog uses
    const opened = (options) => {
        let focused = null;
        const element = (tag, list = []) => {
            const el = {
                tag, children: () => collection(list), label: '', 0: {}, hidden: false,
                appendTo(parent) { parent.add(el); return el; }, add: (child) => list.push(child), text(t) { el.label = t; return el; },
                toggleClass: () => el, attr: () => el, hasClass: () => false, on: () => el,
                find: (what) => collection(list.flatMap((c) => [c, ...(c.all ? c.all() : [])]).filter((c) => c.tag.startsWith('<select') && !(what.includes(':visible') && c.hidden))),
                all: () => list, trigger: () => { focused = el.label; },
            };
            return el;
        };
        const collection = (items) => ({
            length: items.length, first: () => collection(items.slice(0, 1)), last: () => collection(items.slice(-1)),
            eq: (i) => collection([items.at(i)].filter(Boolean)), trigger: (what) => items.forEach((item) => item.trigger(what)), children: () => collection([]),
        });
        const $ = (what) => (what === undefined ? collection([]) : element(what));
        const dialog = read('js/radioWizardDialog.js').replace(/^import .*$/m, '').replaceAll('export function', 'function');
        const body = options.select ? element('<div>') : null;
        if (body) Object.assign(element('<select>').text('select').appendTo(body), { hidden: options.select === 'hidden' });
        new Function('$', 'jBox', 'ResizeObserver', `${dialog}; return radioWizardDialog;`)($, class { open() {} }, class { observe() {} })({ title: 't', body, ...options });
        return focused;
    };
    const ask = [{ label: 'Cancel', value: null }, { label: 'Write', value: true, main: true }];
    test('a question on Cancel, whatever its confirmation is called', () => {
        assert.equal(opened({ buttons: ask }), 'Cancel');
        assert.equal(opened({ buttons: ask.slice().reverse() }), 'Cancel');
    });
    test('a notice on its only button; with Eject beside it on OK', () => {
        assert.equal(opened({ buttons: [{ label: 'OK', value: null, main: true }] }), 'OK');
        assert.equal(opened({ buttons: [{ label: 'OK', value: true, main: true }] }), 'OK');
        assert.equal(opened({ buttons: [{ label: 'OK', value: null }, { label: 'Eject', value: 'eject', main: true }] }), 'OK');
    });
    test('a choice first, but not a hidden one', () => {
        assert.equal(opened({ buttons: ask, select: 'shown' }), 'select');
        assert.equal(opened({ buttons: ask, select: 'hidden' }), 'Cancel');
    });
});

test('Load from Radio: every preset as this FC has it first, then for the other settings; the preview always as this FC has it', () => {
    const offered = MODES.map((m) => m.id).filter((id) => id !== BOX.NAV_LAUNCH);
    const has = (ids) => [BOX.NAV_LAUNCH, BOX.SERVO_AUTOTRIM].map((id) => ids.includes(id)).join();
    const candidates = evaluate([source('radioWizardLoadInput')], {
        radioWizardStoredRanges: [], rcMapToString, FC: { RC_MAP: [0, 1, 3, 2] }, radioWizardRangeLogic: 'OR', glider: { loading: false, conditions: [] },
        radioWizardLink: { id: 12 }, radioWizardKnobServoChannels: [], radioWizardReservedChannels: () => [], isCustomRadio: () => false, radioWizardState: { transmitter: 'horus' }, radioWizardProfile: null,
        radioWizardOfferedIds: () => offered, offeredVariants, PRESETS, presetChangesOf: () => ({}), radioWizardAssignment: () => ({}), radioWizardCustoms: {},
        radioWizardModelInput: () => ({}), radioWizardKnobs: {}, TEMPLATES, armKnobs,
        radioWizardPresetModel: (preset, input) => ({ edgetx: { yaml: `${preset} ${has(input.knownIds)}`, channels: has(input.knownIds) } }),
    }, 'radioWizardLoadInput')('', '').presets('horus').map((c) => c.wizard('horus'));
    assert.deepEqual(candidates.map((c) => c.yaml), PRESETS.flatMap((p) => ['false,true', 'true,true', 'true,false', 'false,false'].map((s) => `${p} ${s}`)));
    assert.ok(candidates.every((c) => c.channels === 'false,true'));
});

// takeRadioWizardPresetEdit(): a switch change on a preset is taken, refused or, on the pilot's yes only, a Custom model
describe('a switch change on a preset in the tab', () => {
    const SB_UP = { SB: { 0: BOX.NAV_WP } };
    const run = async ({ after = [], before = [], answer = null, moved = false }) => {
        const h = { set: null, notices: [], asks: [], focused: null };
        const start = { transmitter: 'horus', model: 'flightNav', setup: normalizeWizardSetup({ presetChanges: { horus: { flightNav: { SD: { 1: BOX.BEEPER } } } } }), knobs: { horus: {} }, customs: { horus: [] } };
        const next = withPresetChanges(start, 'horus', 'flightNav', { ...presetChangesOf(start, 'horus', 'flightNav'), ...SB_UP });
        let current = start;
        const scope = {
            radioWizardAssignment: () => current, radioWizardTemplateId: () => 'horus', wizardModelPreset, radioWizardModel: 'flightNav',
            radioWizardModelInput: () => ({}), radioWizardKnobs: { horus: {} }, presetChangesOf, presetEditVerdict, presetToCustom, withPresetChanges, editKey,
            radioWizardPresetModel: (preset, input) => ({ edgetx: { findings: input.changes.SB ? after : before } }),
            radioWizardOfferedIds: () => null, setRadioWizardAssignment: (s) => { h.set = s; }, focusRadioWizardControl: (sw) => { h.focused = sw; },
            radioWizardFindingTexts: (list) => list.map((f) => f.text), radioWizardPlainMessage: text,
            radioWizardNotice: async (sw, what) => { h.notices.push([sw, what]); },
            radioWizardAsk: async (what) => { h.asks.push(what); if (moved) current = { ...current, model: 'maidenTuning' }; return answer; },
            radioWizardShown: true, $: () => ({ text: () => 'body' }), armOnSlowElement, radioWizardArmNotice: async (before) => { h.armNotice = before; },
        };
        await evaluate([source('takeRadioWizardPresetEdit'), source('radioWizardCancelOr')], scope, 'takeRadioWizardPresetEdit')('SB', next);
        return { h, next };
    };
    const error = (code, txt = code) => ({ level: 'error', code, text: txt });

    test('fits: taken as it is', async () => {
        const { h, next } = await run({});
        assert.deepEqual([h.set, h.focused, h.notices, h.asks], [next, 'SB', [], []]);
    });

    test('a guard: nothing taken, the reason told', async () => {
        const { h } = await run({ after: [error('CORE_RTH', 'NAV RTH must sit on CH6')] });
        assert.deepEqual([h.set, h.asks], [null, []]);
        assert.deepEqual(h.notices, [['SB', { error: text('auxiliaryRadioWizardPresetEditRefused'), notes: ['NAV RTH must sit on CH6'] }]]);
    });

    test('does not fit: asked; Cancel takes nothing, the yes makes the Custom model and keeps the preset\'s changes from before', async () => {
        const misfit = [error('TOO_MANY_LEVELS', 'FUNC has 8 levels')];
        const no = await run({ after: misfit, answer: null });
        assert.deepEqual([no.h.set, no.h.notices], [null, []]);
        assert.deepEqual(no.h.asks[0].buttons.map((b) => [b.label, b.value]),
            [[text('auxiliaryRadioWizardDialogCancel'), null], [text('auxiliaryRadioWizardPresetEditCustom'), true]]);
        assert.deepEqual(no.h.asks[0].notes, ['FUNC has 8 levels']);
        const yes = await run({ after: misfit, answer: true });
        assert.equal(yes.h.set.model, 'assignment');
        assert.deepEqual(yes.h.set.setup.overrides.horus.SB, { 0: BOX.NAV_WP, 2: BOX.NAV_WP });   // Down WP is the stage's
        assert.deepEqual(yes.h.set.setup.overrides.horus.SD[1], BOX.BEEPER);
        assert.deepEqual(presetChangesOf(yes.h.set, 'horus', 'flightNav'), { SD: { 1: BOX.BEEPER } });
        // something else changed while the question was open: nothing taken
        assert.equal((await run({ after: misfit, answer: true, moved: true })).h.set, null);
        // an error that was there before is not this change's
        assert.equal((await run({ before: misfit, after: misfit })).h.set !== null, true);
    });

    test('the texts', () => {
        assert.match(text('auxiliaryRadioWizardPresetEditMisfit'), /Custom/);
        assert.match(text('auxiliaryRadioWizardPresetEditMisfit'), /replaces the Custom model/);
        assert.match(text('auxiliaryRadioWizardPresetEdit_MODE_CHANNEL', ['SE Down', 'BEEPER', '6']), /^SE Down: BEEPER .*CH6/);
        assert.doesNotMatch(text('auxiliaryRadioWizardPresetEdit_BASE', ['SC Mid', 'TUNE']), /\$\d|no text/);
        assert.equal(messages.auxiliaryRadioWizardControlConverts, undefined);
    });
});

// The real functions of the tab around a store: connect() = the tab opened with that FC
describe('model names from one aircraft to the next', () => {
    const tabWith = (setup = {}) => {
        const data = { radioWizardSetup: setup };
        const store = { get: (k, d) => structuredClone(data[k] ?? d), set: (k, v) => { data[k] = structuredClone(v); } };
        const sport = { name: 'Sport', preset: 'flightNav', knobs: {}, changes: {} };
        const customs = { gx12: [sport], tx16smk3: [sport] };
        const api = evaluate(['saveRadioWizardSetup', 'radioWizardOwnNames', 'radioWizardAssignment'].map(source), {
            store, readPerFc, writePerFc, RADIO_WIZARD_NAMES_STORE_KEY, aircraftNames, withAircraftNames, RADIO_WIZARD_SETUP_STORE_KEY: 'radioWizardSetup',
            CONFIGURATOR: {}, FC: {}, radioWizardNames: { fc: null, setup: null, own: null }, radioWizardSetup: null, radioWizardState: { transmitter: 'gx12' }, radioWizardModel: 'maidenTuning',
            radioWizardKnobs: { gx12: {} }, radioWizardCustoms: customs, normalizeWizardSetup, linkCustoms, setCustomName,
        }, `({
            connect: (config) => {
                CONFIGURATOR.connectionValid = config !== null; FC.CONFIG = config || {};
                radioWizardSetup = radioWizardOwnNames(linkCustoms(normalizeWizardSetup(store.get('radioWizardSetup', null)), radioWizardCustoms));
            },
            type: (name) => { radioWizardSetup = setCustomName(radioWizardAssignment(), name).setup; saveRadioWizardSetup(); },
            radio: (id) => { radioWizardState.transmitter = id; },
            saved: (name) => { radioWizardSetup = { ...radioWizardSetup, presetNames: { ...radioWizardSetup.presetNames, [radioWizardState.transmitter]: name || '' },
                presetSaved: { ...radioWizardSetup.presetSaved, [radioWizardState.transmitter]: name } }; saveRadioWizardSetup(); },
            now: radioWizardAssignment,
        })`);
        return { ...api, shown: () => customNameText(api.now()) };
    };
    const A = { name: '3D BLACKBOX DNA', uid: [1, 2, 3], boardIdentifier: 'X' };
    const B = { name: 'Chupito', uid: [4, 5, 6], boardIdentifier: 'X' };

    test('a name typed stays with its aircraft, the other one gets its own suggestion', () => {
        const t = tabWith();
        t.connect({ ...A });
        assert.equal(t.shown(), 'MT 3D BLAC');
        t.type('Blacky');
        t.connect({ ...B });
        assert.equal(t.shown(), 'MT Chupito');
        t.type('Chupi 2');
        t.connect({ ...A });
        assert.equal(t.shown(), 'Blacky');
        t.type('');
        t.connect({ ...A });
        assert.equal(t.shown(), 'MT 3D BLAC');
        t.connect({ ...B });
        assert.equal(t.shown(), 'Chupi 2');
    });

    test('a saved model another aircraft uses on that radio does not cost the name typed here', () => {
        const t = tabWith();
        t.radio('tx16smk3');
        t.connect({ ...A });
        t.type('Blacky Big');
        t.connect({ ...B });
        t.saved('Sport');
        t.connect({ ...A });
        assert.equal(t.shown(), 'Sport');
        t.radio('gx12');
        t.type('Small');
        t.connect({ ...B });
        t.radio('tx16smk3');
        t.saved(null);
        t.connect({ ...A });
        assert.equal(t.shown(), 'Blacky Big');
        // given up by the pilot here, it does not come back
        t.type('');
        t.radio('gx12');
        t.type('Small 2');
        t.connect({ ...A });
        t.radio('tx16smk3');
        assert.equal(t.shown(), 'MT 3D BLACKBOX');
    });

    test('a name from before the names were kept per aircraft is no aircraft\'s; without FC as before', () => {
        const t = tabWith({ presetNames: { gx12: '1' } });
        t.connect({ ...A });
        assert.equal(t.shown(), 'MT 3D BLAC');
        t.connect(null);
        assert.equal(t.shown(), '1');
    });

    test('without a unique ID the name stays for the connection only', () => {
        const t = tabWith();
        const fc = { name: 'SITL', uid: [0, 0, 0] };
        t.connect(fc);
        t.type('Mine');
        t.connect(fc);
        assert.equal(t.shown(), 'Mine');
        t.connect({ ...fc });
        assert.equal(t.shown(), 'MT SITL');
    });

    test('a saved model keeps its name on every aircraft', () => {
        const t = tabWith({ presetNames: { gx12: 'Sport' }, presetSaved: { gx12: 'Sport' } });
        [A, B].forEach((fc) => { t.connect({ ...fc }); assert.equal(t.shown(), 'Sport'); });
    });

    test('a loaded model named like the suggestion follows it', () => {
        let set = null;
        const next = { transmitter: 'gx12', model: 'maidenTuning', setup: normalizeWizardSetup({ presetNames: { gx12: 'MT 3D BLAC' } }), knobs: {}, customs: {}, craftName: A.name };
        evaluate([source('setRadioWizardAssignment')], {
            withoutSuggestedName, radioWizardState: {}, radioWizardModel: null, radioWizardSetup: null, radioWizardKnobs: null, radioWizardCustoms: next.customs, saveRadioWizardState: () => {},
            store: { set: () => {} }, RADIO_WIZARD_MODEL_STORE_KEY: '', saveRadioWizardSetup: () => {}, saveRadioWizardKnobs: () => {}, $: () => ({ val: () => {} }),
            renderRadioWizard: () => {}, done: (setup) => { set = setup; },
        }, '(next) => { setRadioWizardAssignment(next); done(radioWizardSetup); }')(next);
        assert.equal(set.presetNames.gx12, '');
    });
});

describe('name fields: stored when the field is left, not with every key', () => {
    test('model name of the tab: the input only sets the state and the dropdown, change stores', () => {
        const handler = block(/^ {4}\$\('#radio-wizard-custom-name'\)\.on\('input'[\s\S]*?^ {4}}\)\.on\('change', saveRadioWizardSetup\)\.on\('blur', renderRadioWizardCustom\);/m);
        const input = /\.on\('input', function \(\) \{([\s\S]*?)\n {4}}\)/.exec(handler)[1];
        assert.doesNotMatch(input, /saveRadioWizardSetup|store\.set|renderRadioWizard\(\)/);
        assert.match(input, /renderRadioWizardCustom\(\)/);
    });
    test('radio name of the editor: the input only updates the buttons and the dropdown, change stores', () => {
        const editor = read('js/radioWizardRadioEditor.js');
        const handler = /^ {4}\$name\.on\('input', function \(\) \{([\s\S]*?)^ {4}}\)\.on\('change', function \(\) \{([\s\S]*?)^ {4}}\);/m.exec(editor);
        assert.ok(handler);
        assert.doesNotMatch(handler[1], /persist|render\(\)|update\(/);
        assert.match(handler[1], /renderButtons\(\);\s*env\.changed\(\);/);
        assert.match(handler[2], /env\.persist\(edit\)/);
    });
});

test('the switch table is filled alone: a second target would get the selects without their values', () => {
    const filled = /const \$body = \$\('([^']+)'\)\.empty\(\)/.exec(source('renderRadioWizardTable'))[1];
    assert.equal(filled, '.tab-auxiliary .radio-wizard-expandable .radio-wizard-assignment tbody');
    const inside = read('tabs/auxiliary.html').split('class="radio-wizard-expandable"').slice(1).map((part) => part.split('class="radio-wizard-transcribe"')[0]);
    assert.equal(inside.join('').split('class="radio-wizard-assignment mixer-table"').length - 1, 1);
});
