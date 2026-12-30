#!/usr/bin/env node
/**
 * Modes tab, Modes & Radio Wizard panel (js/radioWizardPanel.js): view model of the assignment
 * table, findings, the plan for the flight controller and the EdgeTX export, including the
 * five failure cases of the field rule (brief etappe-2a).
 *
 * Expected values written by hand from the profiles (js/radioSetup/profiles.js) and the range
 * facts in js/radioSetup/ranges.js, never computed with the code under test:
 *   3-pos edges 900 / 1250 / 1750 / 2100, 2-pos and momentary edges 900 / 1500 / 2100.
 *   Horus channels: SF (ARM) CH5, SA (stab) CH6, SD (RTH) CH7, then the switches used in any
 *   stage in inventory order: SB CH8, SC CH9, SE CH10, SG CH11, SH CH12.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    normalizeWizardSetup, setCellOverride, sanitizeOverrides, buildWizardView, planApply,
    rcMapToString, edgetxExport, encodeCell, decodeCell, wizardFindings, CUSTOM_STAGE,
} from '../js/radioWizardPanel.js';
import { BOX, MODES, TEMPLATES, PROFILES } from '../js/radioSetup/index.js';

const r = (id, aux, start, end) => ({ id, auxChannelIndex: aux, range: { start, end } });
const key = (x) => `${x.auxChannelIndex}:${x.range.start}:${x.id}`;
const sorted = (list) => [...list].sort((a, b) => (key(a) < key(b) ? -1 : 1));
const codes = (findings) => findings.map((f) => f.code).sort();
const horus = TEMPLATES.horus;
const horusProfile = PROFILES.horus;

// Every box id of the core's mode list: an FC that offers all of them.
const ALL_IDS = MODES.map((m) => m.id);

// Horus, stage mission, no overrides (CHn = aux index n - 5).
const HORUS_MISSION = [
    r(BOX.ARM, 0, 1500, 2100),
    r(BOX.ANGLE, 1, 900, 1250), r(BOX.MANUAL, 1, 1750, 2100),
    r(BOX.NAV_POSHOLD, 2, 900, 1250), r(BOX.NAV_RTH, 2, 1750, 2100),
    r(BOX.NAV_CRUISE, 3, 900, 1250), r(BOX.NAV_WP, 3, 1750, 2100),
    r(BOX.OSD_ALT_1, 4, 900, 1250), r(BOX.OSD_ALT_2, 4, 1750, 2100),
    r(BOX.NAV_LAUNCH, 5, 900, 1250),
    r(BOX.MULTI_FUNCTION, 7, 1500, 2100),
];
const HORUS_NONE = [r(BOX.ARM, 0, 1500, 2100), r(BOX.ANGLE, 1, 900, 1250), r(BOX.MANUAL, 1, 1750, 2100), r(BOX.NAV_RTH, 2, 1750, 2100)];
const HORUS_PROVING = [
    ...HORUS_NONE,
    r(BOX.NAV_POSHOLD, 2, 900, 1250),
    r(BOX.AUTO_LEVEL_TRIM, 4, 900, 1250), r(BOX.AUTO_TUNE, 4, 1750, 2100),
    r(BOX.NAV_LAUNCH, 5, 900, 1250),
    r(BOX.SERVO_AUTOTRIM, 6, 900, 1250),
];

const fcContext = { knownIds: ALL_IDS, currentModeRanges: [], auxChannelCount: 12, slotCount: 40 };

describe('stored setup', () => {
    test('nothing or garbage stored: no overrides, no name, no saved model for any transmitter', () => {
        const ids = ['horus', 'gx12', 'pocket', 'tx16smk3', 'tx15', 't15', 'boxer'];
        const each = (value) => Object.fromEntries(ids.map((id) => [id, value]));
        const empty = { overrides: each({}), names: each(''), saved: each(null), presetNames: each(''), presetSaved: each(null), presetChanges: each({}), channels: each({}) };
        assert.equal(CUSTOM_STAGE, 'none');
        assert.deepEqual(normalizeWizardSetup(undefined), empty);
        assert.deepEqual(normalizeWizardSetup('x'), empty);
        assert.deepEqual(normalizeWizardSetup({ stage: 'acro-only', overrides: [] }), empty);
        assert.deepEqual(normalizeWizardSetup({ names: [], saved: 'x' }), empty);
        assert.deepEqual(normalizeWizardSetup({ names: { horus: 7, gx12: null }, saved: { horus: 7, gx12: '  ', pocket: {} } }), empty);
        assert.deepEqual(normalizeWizardSetup({ presetNames: [], presetSaved: 'x' }), empty);
        assert.deepEqual(normalizeWizardSetup({ presetNames: { horus: 7 }, presetSaved: { horus: 7, gx12: ' ' } }), empty);
        // A preset's name and link are kept like the Custom model's
        const kept = normalizeWizardSetup({ presetNames: { horus: 'My Wing ' }, presetSaved: { horus: 'My Wing' } });
        assert.deepEqual([kept.presetNames.horus, kept.presetSaved.horus, kept.presetNames.gx12, kept.presetSaved.gx12], ['My Wing ', 'My Wing', '', null]);
        // The switch changes of a preset: per template and preset; the preset's own value (SE Up NAV LAUNCH in
        // Maiden & Tuning), an unknown preset or switch are dropped. Core cells and ARM are kept since the core is no lock
        //: SA Up MANUAL, SD Down free, SF Up ARM are changes (the checks of presets.js judge them)
        assert.deepEqual(normalizeWizardSetup({ presetChanges: [] }), empty);
        const changes = normalizeWizardSetup({ presetChanges: { horus: {
            maidenTuning: { SE: { 0: BOX.NAV_LAUNCH, 2: BOX.BEEPER }, SA: { 0: BOX.MANUAL }, SD: { 2: null }, SF: { 0: BOX.ARM }, ZZ: { 0: 13 } },
            flightNav: { SE: { 0: BOX.NAV_LAUNCH } },
            acro: { SE: { 1: BOX.BEEPER } },
        } } }).presetChanges;
        assert.deepEqual(changes.horus, { maidenTuning: { SE: { 2: BOX.BEEPER }, SA: { 0: BOX.MANUAL }, SD: { 2: null }, SF: { 0: BOX.ARM } } });
        assert.deepEqual(changes.gx12, {});
        // set free where the preset has a mode: a change; free where it is free: none
        assert.deepEqual(normalizeWizardSetup({ presetChanges: { horus: { maidenTuning: { SE: { 0: null, 1: null } } } } }).presetChanges.horus,
            { maidenTuning: { SE: { 0: null } } });
    });

    test('valid cells kept (core cells, ARM and ACRO too), unknown switches/positions and bad values dropped', () => {
        const stored = {
            overrides: {
                horus: {
                    SB: { 1: BOX.NAV_ALTHOLD, 2: null },
                    SC: { 0: [BOX.BEEPER, BOX.BLACKBOX] },
                    SF: { 1: BOX.BEEPER },          // core ARM cell
                    SA: { 1: BOX.HORIZON },         // core stabilisation cell (ACRO)
                    SD: { 2: null },                // core RTH cell
                    SE: { 0: BOX.ARM, 1: 'ACRO', 2: 999 },
                    SX: { 0: BOX.BEEPER },
                    SG: { 3: BOX.BEEPER, '-1': BOX.BEEPER },
                    S1: { 0: BOX.BEEPER },          // pot, no switch
                },
                taranis: { SA: { 0: BOX.BEEPER } },
            },
        };
        assert.deepEqual(normalizeWizardSetup(stored).overrides, {
            horus: {
                SB: { 1: BOX.NAV_ALTHOLD, 2: null }, SC: { 0: [BOX.BEEPER, BOX.BLACKBOX] }, SF: { 1: BOX.BEEPER }, SA: { 1: BOX.HORIZON }, SD: { 2: null },
                SE: { 0: BOX.ARM, 1: 'ACRO' },
            },
            gx12: {},
            pocket: {},
            tx16smk3: {},
            tx15: {},
            t15: {},
            boxer: {},
        });
    });
});

describe('cell editing', () => {
    test('cell values encode to option values and back', () => {
        assert.equal(encodeCell(null), '');
        assert.equal(encodeCell('ACRO'), 'ACRO');
        assert.equal(encodeCell(BOX.NAV_WP), '28');
        assert.equal(encodeCell([BOX.BEEPER, BOX.BLACKBOX]), '13+26');
        assert.equal(decodeCell(''), null);
        assert.equal(decodeCell('28'), 28);
        assert.deepEqual(decodeCell('13+26'), [13, 26]);
        assert.equal(decodeCell('abc'), undefined);
    });

    test('a free cell takes a mode; "-" stores an explicit free cell; the input is not changed', () => {
        const before = { SC: { 0: BOX.BEEPER } };
        const next = setCellOverride(horus, horusProfile, before, 'SB', 1, String(BOX.NAV_ALTHOLD));
        assert.deepEqual(next, { SC: { 0: BOX.BEEPER }, SB: { 1: BOX.NAV_ALTHOLD } });
        assert.deepEqual(before, { SC: { 0: BOX.BEEPER } });
        assert.deepEqual(setCellOverride(horus, horusProfile, next, 'SC', 0, ''), { SC: { 0: null }, SB: { 1: BOX.NAV_ALTHOLD } });
    });

    test('core cells and ARM are taken (the checks judge them); unknown values are refused', () => {
        const base = { SB: { 0: BOX.BEEPER } };
        assert.deepEqual(setCellOverride(horus, horusProfile, base, 'SF', 1, ''), { ...base, SF: { 1: null } });           // ARM cell
        assert.deepEqual(setCellOverride(horus, horusProfile, base, 'SA', 1, '2'), { ...base, SA: { 1: BOX.HORIZON } });   // stab cell
        assert.deepEqual(setCellOverride(horus, horusProfile, base, 'SD', 2, '13'), { ...base, SD: { 2: BOX.BEEPER } });   // RTH cell
        assert.deepEqual(setCellOverride(horus, horusProfile, base, 'SB', 1, '0'), { SB: { 0: BOX.BEEPER, 1: BOX.ARM } }); // ARM elsewhere
        assert.deepEqual(setCellOverride(horus, horusProfile, base, 'SB', 1, 'ACRO'), { SB: { 0: BOX.BEEPER, 1: 'ACRO' } });
        assert.deepEqual(setCellOverride(horus, horusProfile, base, 'SB', 1, '999'), base);
        assert.deepEqual(setCellOverride(horus, horusProfile, base, 'SB', 1, 'x'), base);
    });

    test('an override applies in every stage and keeps its channel', () => {
        const overrides = sanitizeOverrides(horus, horusProfile, { SG: { 1: BOX.BEEPER } });
        const none = buildWizardView({ transmitter: 'horus', stage: 'none', overrides });
        assert.deepEqual(sorted(none.fcRanges), sorted([...HORUS_NONE, r(BOX.BEEPER, 6, 1250, 1750)]));
        const mission = buildWizardView({ transmitter: 'horus', stage: 'mission', overrides });
        assert.deepEqual(sorted(mission.fcRanges), sorted([...HORUS_MISSION, r(BOX.BEEPER, 6, 1250, 1750)]));
    });
});

describe('view model', () => {
    test('Horus mission: rows by channel, every cell editable (no lock), src core for the proposal', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'mission' });
        assert.deepEqual(view.rows.map((row) => `${row.sw}:${row.channel}`),
            ['SF:5', 'SA:6', 'SD:7', 'SB:8', 'SC:9', 'SE:10', 'SG:11', 'SH:12', '6POS:null']);
        const sf = view.rows[0];
        assert.equal(sf.type, '2pos');
        assert.deepEqual(sf.cells.map((c) => [c.label, c.value, c.locked]), [['Up', '', false], ['Down', '0', false]]);
        const sa = view.rows[1];
        assert.deepEqual(sa.cells.map((c) => [c.text, c.src, c.locked]), [['ANGLE', 'core', false], ['ACRO', 'core', false], ['MANUAL', 'core', false]]);
        const sd = view.rows[2];
        assert.deepEqual(sd.cells.map((c) => [c.text, c.src, c.locked]),
            [['NAV POSHOLD', 'stage', false], ['', null, false], ['NAV RTH', 'core', false]]);
        assert.equal(view.rows[8].cells.length, 6);
    });

    test('Horus mission: preview and FC ranges, no findings that block', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'mission' });
        assert.deepEqual(sorted(view.fcRanges), sorted(HORUS_MISSION));
        assert.equal(view.hasErrors, false);
        const arm = view.ranges.find((x) => x.id === BOX.ARM);
        assert.deepEqual(arm, { id: BOX.ARM, name: 'ARM', channel: 5, sw: 'SF', start: 1500, end: 2100 });
    });

    test('GX12: six-button group GR1 has six position cells 1..6', () => {
        const view = buildWizardView({ transmitter: 'gx12', stage: 'mission' });
        const gr1 = view.rows.find((row) => row.sw === 'GR1');
        assert.deepEqual(gr1.cells.map((c) => c.label), ['1', '2', '3', '4', '5', '6']);
        assert.deepEqual(gr1.cells.slice(0, 3).map((c) => c.text), ['OSD ALT 1', 'OSD ALT 2', 'OSD ALT 3']);
    });

    test('unknown transmitter throws', () => {
        assert.throws(() => buildWizardView({ transmitter: 'taranis', stage: 'none' }));
    });
});

describe('failure case 1: the FC does not offer a mode of the assignment', () => {
    test('warning with the mode name, range left out, the rest is applied', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'mission' });
        const knownIds = ALL_IDS.filter((id) => id !== BOX.NAV_WP && id !== BOX.NAV_CRUISE);
        const plan = planApply({ ...fcContext, view, knownIds });
        assert.equal(plan.ok, true);
        const missing = plan.findings.filter((f) => f.code === 'MODE_NOT_ON_FC');
        assert.equal(missing.length, 2);
        assert.ok(missing.every((f) => f.level === 'warn'));
        assert.deepEqual(missing.map((f) => f.i18n.params).sort(), [['NAV CRUISE', 8, 900, 1250], ['NAV WP', 8, 1750, 2100]]);
        assert.match(missing.map((f) => f.text).join(' '), /NAV WP/);
        assert.deepEqual(sorted(plan.ranges),
            sorted(HORUS_MISSION.filter((x) => x.id !== BOX.NAV_WP && x.id !== BOX.NAV_CRUISE)));
    });
});

describe('failure case 2: more ranges than the FC holds', () => {
    test('wizard ranges plus kept ranges of unknown modes over 40: error, nothing applied', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'mission' });   // 11 ranges
        const unknown = Array.from({ length: 30 }, (_, i) => r(250, i % 8, 900, 1000));
        const plan = planApply({ ...fcContext, view, currentModeRanges: unknown });
        assert.equal(plan.ok, false);
        assert.deepEqual(plan.ranges, []);
        const tooMany = plan.findings.find((f) => f.code === 'TOO_MANY_RANGES');
        assert.equal(tooMany.level, 'error');
        assert.deepEqual(tooMany.i18n.params, [41, 30, 40]);
    });

    test('exactly 40 still fits', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'mission' });
        const unknown = Array.from({ length: 29 }, () => r(250, 0, 900, 1000));
        const plan = planApply({ ...fcContext, view, currentModeRanges: unknown });
        assert.equal(plan.ok, true);
        assert.equal(plan.ranges.length, 11);
        assert.equal(plan.preserved, 29);
    });

    test('unknown slot count (0) falls back to 40', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'mission' });
        const unknown = Array.from({ length: 30 }, () => r(250, 0, 900, 1000));
        assert.equal(planApply({ ...fcContext, view, currentModeRanges: unknown, slotCount: 0 }).ok, false);
    });

    test('a setup with more than 40 ranges is an error of the wizard itself', () => {
        const cells = { 0: [BOX.BEEPER, BOX.OSD_OFF, BOX.BLACKBOX], 1: [BOX.HOME_RESET, BOX.TURN_ASSIST, BOX.CAMERA_CONTROL_1], 2: [BOX.LOITER_CHANGE, BOX.PREARM, BOX.BEEPER_MUTE] };
        const overrides = { SB: cells, SC: cells, SE: cells, SG: cells, SD: { 0: cells[0], 1: cells[1] } };
        const view = buildWizardView({ transmitter: 'horus', stage: 'none', overrides });
        assert.equal(view.fcRanges.length, 4 + 4 * 9 + 6);
        assert.ok(view.findings.some((f) => f.level === 'error' && f.code === 'TOO_MANY_RANGES'));
        const plan = planApply({ ...fcContext, view });
        assert.equal(plan.ok, false);
        assert.deepEqual(plan.ranges, []);
    });
});

describe('failure case 3: error finding in the core locks Apply', () => {
    test('a switch of a template that is not verified: error with the reason', () => {
        const template = { ...horus, inventory: horus.inventory.map((e) => (e.name === 'SB' ? { ...e, verified: false, verifyNote: 'not seen' } : e)) };
        const unverified = wizardFindings(template, horusProfile, 'none', { SB: { 0: BOX.BEEPER } }).find((f) => f.code === 'UNVERIFIED');
        assert.equal(unverified.level, 'error');
        assert.match(unverified.text, /SB.*not seen/);
        assert.equal(unverified.i18n.key, 'auxiliaryRadioWizardUnverified');
    });

    test('an error in the findings locks Apply and EdgeTX', () => {
        const view = { ...buildWizardView({ transmitter: 'horus', stage: 'none' }), hasErrors: true };
        const plan = planApply({ ...fcContext, view });
        assert.equal(plan.ok, false);
        assert.deepEqual(plan.ranges, []);
        assert.equal(edgetxExport({ view, overrides: {} }).ok, false);
    });

    test('profile-wide error: a core mode only in one stage (CORE_DIFFERS) is listed for every stage', () => {
        const profile = { ...horusProfile, stages: { ...horusProfile.stages, mission: { SB: [BOX.MANUAL, null, null] } } };
        const findings = wizardFindings(horus, profile, 'none');
        const differs = findings.find((f) => f.code === 'CORE_DIFFERS');
        assert.equal(differs.level, 'error');
        assert.equal(findings.filter((f) => f.stage !== undefined && f.code !== 'CORE_DIFFERS').length, 0);
    });

    test('a second ARM on a momentary button (overrides passed around the panel): locked', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'none', overrides: { SH: { 1: BOX.ARM } } });
        assert.ok(codes(view.findings).includes('ARM_COUNT'));
        assert.ok(codes(view.findings).includes('ARM_NOT_LATCHING'));
        assert.equal(planApply({ ...fcContext, view }).ok, false);
    });

    test('receiver without the needed channel: error per range, locked', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'mission' });
        const plan = planApply({ ...fcContext, view, auxChannelCount: 4 });   // CH5..CH8
        assert.equal(plan.ok, false);
        const missing = plan.findings.filter((f) => f.code === 'CHANNEL_NOT_AVAILABLE');
        assert.ok(missing.every((f) => f.level === 'error'));
        assert.deepEqual(missing.map((f) => f.i18n.params[0]).sort(), ['MULTI FUNCTION', 'NAV LAUNCH', 'OSD ALT 1', 'OSD ALT 2']);
        assert.deepEqual(missing.find((f) => f.i18n.params[0] === 'MULTI FUNCTION').i18n.params, ['MULTI FUNCTION', 12, 8]);
    });
});

describe('failure case 4: transmitter or stage changed after Apply, before Save', () => {
    test('view recomputes, an applied plan stays as it was', () => {
        const mission = buildWizardView({ transmitter: 'horus', stage: 'mission' });
        const applied = planApply({ ...fcContext, view: mission });
        const snapshot = JSON.parse(JSON.stringify(applied.ranges));

        const proving = buildWizardView({ transmitter: 'horus', stage: 'proving' });
        assert.deepEqual(sorted(proving.fcRanges), sorted(HORUS_PROVING));
        const gx12 = buildWizardView({ transmitter: 'gx12', stage: 'none' });
        // GX12 ARM on the pair SA + SG: CH5 the arm lock's two levels, ARM the upper half
        assert.deepEqual(sorted(gx12.fcRanges), sorted([
            r(BOX.ARM, 0, 1500, 2100), r(BOX.ANGLE, 1, 900, 1250), r(BOX.MANUAL, 1, 1750, 2100), r(BOX.NAV_RTH, 2, 1750, 2100),
        ]));
        assert.deepEqual(applied.ranges, snapshot);
    });

    test('the panel logic cannot reach the FC: no FC, MSP or serial import', () => {
        const source = readFileSync(new URL('../js/radioWizardPanel.js', import.meta.url), 'utf8');
        const modules = [...source.matchAll(/^import[\s\S]*?from\s+'([^']+)'/gm)].map((m) => m[1]);
        assert.deepEqual(modules, ['./radioSetup/index.js', './radioSetup/util.js']);
    });
});

describe('failure case 5: other ranges ran on the same channels before', () => {
    test('after Apply and Save: one ARM, no old ranges, unknown mode ids kept', () => {
        const old = [
            r(BOX.ARM, 0, 1500, 2100), r(BOX.ARM, 3, 1800, 2100),     // second ARM on CH8
            r(BOX.ANGLE, 0, 900, 1300),                                // ANGLE on the ARM channel
            r(250, 2, 1300, 1700),                                     // mode without a row
            r(0, 0, 900, 900), r(0, 0, 900, 900),                      // empty slots
        ];
        const view = buildWizardView({ transmitter: 'horus', stage: 'none' });
        const plan = planApply({ ...fcContext, view, currentModeRanges: old, slotCount: old.length + 34 });
        assert.equal(plan.ok, true);
        assert.deepEqual(sorted(plan.ranges), sorted(HORUS_NONE));
        assert.equal(plan.preserved, 1);

        // Mirror of the a.save handler in tabs/auxiliary.js (unchanged by this step): slider
        // ranges, then the kept ranges of ids without a row, then empty slots up to the old count.
        const recognized = new Set(ALL_IDS);
        const saved = plan.ranges.slice();
        old.filter((x) => !recognized.has(x.id)).forEach((x) => { if (saved.length < old.length + 34) saved.push(x); });
        while (saved.length < old.length + 34) saved.push(r(0, 0, 900, 900));

        const active = saved.filter((x) => x.range.start < x.range.end);
        assert.equal(active.filter((x) => x.id === BOX.ARM).length, 1);
        assert.deepEqual(active.find((x) => x.id === BOX.ARM), r(BOX.ARM, 0, 1500, 2100));
        assert.equal(active.filter((x) => x.id === BOX.ANGLE).length, 1);
        assert.deepEqual(active.find((x) => x.id === BOX.ANGLE), r(BOX.ANGLE, 1, 900, 1250));
        assert.deepEqual(active.filter((x) => x.id === 250), [r(250, 2, 1300, 1700)]);
        assert.equal(active.length, 5);
    });
});

describe('EdgeTX export', () => {
    test('stick order from FC.RC_MAP, as the Receiver tab shows it', () => {
        assert.equal(rcMapToString([0, 1, 3, 2]), 'AETR');
        assert.equal(rcMapToString([3, 2, 0, 1]), 'RTEA');
        assert.equal(rcMapToString([0, 0, 1, 2]), null);
        assert.equal(rcMapToString([0, 1, 2]), null);
        assert.equal(rcMapToString([0, 1, 2, 4]), null);
        assert.equal(rcMapToString(null), null);
    });

    test('Horus: model1.yml, MODULE_NOT_SET shown, default stick order reported', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'none' });
        const out = edgetxExport({ view });
        assert.equal(out.ok, true);
        assert.equal(out.path, 'MODELS/model1.yml');
        assert.equal(out.fileName, 'model1.yml');
        assert.equal(out.rcmap, 'AETR');
        assert.equal(out.findings.find((f) => f.code === 'MODULE_NOT_SET').level, 'warn');
        assert.equal(out.findings.find((f) => f.code === 'RCMAP_DEFAULT').level, 'info');
    });

    test('the FC stick order reaches the file: RTEA puts Rud on CH1', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'none' });
        const out = edgetxExport({ view, rcMap: [3, 2, 0, 1] });
        assert.equal(out.rcmap, 'RTEA');
        assert.equal(out.findings.some((f) => f.code === 'RCMAP_DEFAULT'), false);
        assert.ok(out.yaml.includes(' -\r\n   destCh: 0\r\n   srcRaw: "Rud"\r\n'));
    });

    test('GX12: first slot model00.yml', () => {
        const view = buildWizardView({ transmitter: 'gx12', stage: 'mission' });
        const out = edgetxExport({ view, rcMap: [0, 1, 3, 2] });
        assert.equal(out.ok, true);
        assert.equal(out.path, 'MODELS/model00.yml');
        assert.equal(out.fileName, 'model00.yml');
    });
});

// Model name on the radio = craft name of the FC (MSP_NAME, set in the Servo Wizard's start dialog).
describe('model name from the craft name', () => {
    test('craft name goes into the header', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'none' });
        const out = edgetxExport({ view, rcMap: null, modelName: 'RANGER 2400' });
        assert.equal(out.modelName, 'RANGER 2400');
        assert.match(out.yaml, /^ +name: "RANGER 2400"\r?$/m);
    });
    test('empty or missing craft name falls back to INAV', () => {
        const view = buildWizardView({ transmitter: 'horus', stage: 'none' });
        assert.equal(edgetxExport({ view, rcMap: null, modelName: '  ' }).modelName, 'INAV');
        assert.equal(edgetxExport({ view, rcMap: null }).modelName, 'INAV');
    });
    test('GX12 keeps 10 characters and says so', () => {
        const view = buildWizardView({ transmitter: 'gx12', stage: 'none' });
        const out = edgetxExport({ view, rcMap: null, modelName: 'RANGER 2400' });
        assert.equal(out.modelName, 'RANGER 240');
        assert.ok(out.findings.some((f) => f.code === 'NAME_ADJUSTED'));
    });
});
