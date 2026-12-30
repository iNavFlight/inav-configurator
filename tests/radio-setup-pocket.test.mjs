#!/usr/bin/env node
/**
 * RadioMaster Pocket in the Modes & Radio Wizard: template, profile, channels, microseconds,
 * mode ranges per stage, findings and the dropdown entry.
 *
 * Expected values written by hand, never computed with the code under test:
 *   Hardware (EdgeTX v2.12.5, cited in js/radioSetup/templates.js sources): SA 2POS, SB 3POS,
 *   SC 3POS, SD 2POS, SE TOGGLE (switch_config.py:754-762), no SF/SG/SH, 4 trims.
 *   EdgeTX output: us = 1500 + value / 2; 2-pos and TOGGLE -1024/+1024 (mixer.cpp:335-339,
 *   447-454) -> 988 / 2012; 3-pos -1024/0/+1024 (mixer.cpp:341-345) -> 988 / 1500 / 2012.
 *   Edges: 2-pos mid 1500 -> 900/1500/2100; 3-pos mid 1244 -> 1250, 1756 -> 1750 -> 900/1250/1750/2100.
 *   Profile: ARM SA Down, STAB SB (Up ANGLE / Mid ACRO / Down MANUAL),
 *   RTH SC Down. proving: SC Up NAV LAUNCH, SD Down AUTO TUNE, SE pressed MULTI FUNCTION.
 *   mission: SC Up NAV POSHOLD, SD Down NAV LAUNCH, SE pressed MULTI FUNCTION.
 *   Channels: core first (SA CH5, SB CH6, SC CH7), then the switches used in any stage in
 *   inventory order (SD CH8, SE CH9). auxChannelIndex = CH - 5.
 *   Box ids (fc_msp_box.c): ARM 0, ANGLE 1, NAV_RTH 10, NAV_POSHOLD 11, MANUAL 12, AUTO_TUNE 21,
 *   NAV_LAUNCH 36, MULTI_FUNCTION 61.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    TEMPLATES, PROFILES, STAGES, EDGETX_BOARDS, findElement, positionMicros, positionRanges,
    buildModeRanges, channelMap, toFcModeRanges, validateStage, validateProfile, isRangeActive,
} from '../js/radioSetup/index.js';
import { normalizeWizardState } from '../js/radioWizard.js';
import { buildWizardView, edgetxExport } from '../js/radioWizardPanel.js';

const T = TEMPLATES.pocket;
const P = PROFILES.pocket;
const r = (id, aux, start, end) => ({ id, auxChannelIndex: aux, range: { start, end } });
const fc = (stage, overrides) => toFcModeRanges(buildModeRanges(T, P, stage, overrides).ranges);
const sortKey = (x) => `${x.auxChannelIndex}:${x.range.start}:${x.id}`;
const sorted = (list) => [...list].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));

// ARM SA CH5 Down; ANGLE/MANUAL SB CH6 Up/Down; NAV RTH SC CH7 Down.
const CORE = [r(0, 0, 1500, 2100), r(1, 1, 900, 1250), r(12, 1, 1750, 2100), r(10, 2, 1750, 2100)];

describe('Pocket template', () => {
    test('inventory: five switches SA-SE, one pot, four trims', () => {
        assert.deepEqual(T.inventory.map((e) => [e.name, e.type]), [
            ['SA', '2pos'], ['SB', '3pos'], ['SC', '3pos'], ['SD', '2pos'], ['SE', 'momentary'],
            ['S1', 'pot'], ['T1', 'trim'], ['T2', 'trim'], ['T3', 'trim'], ['T4', 'trim'],
        ]);
        assert.deepEqual(findElement(T, 'SA').positions, ['Up', 'Down']);
        assert.deepEqual(findElement(T, 'SB').positions, ['Up', 'Mid', 'Down']);
        assert.deepEqual(findElement(T, 'SE').positions, ['Released', 'Pressed']);
        ['SA', 'SB', 'SC', 'SD', 'SE', 'S1'].forEach((sw) => assert.equal(findElement(T, sw).verified, undefined, sw));
        assert.equal(findElement(T, 'SF'), null);
        assert.equal(T.edgetxBoard, 'pocket');
    });

    test('layout: switches on the shoulder (left SA/SB/SE, right SC/SD), marked as estimate', () => {
        const el = T.layout.elements;
        assert.deepEqual(['SA', 'SB', 'SE'].map((sw) => [el[sw].face, el[sw].side]), [['top', 'left'], ['top', 'left'], ['top', 'left']]);
        assert.deepEqual(['SC', 'SD'].map((sw) => [el[sw].face, el[sw].side]), [['top', 'right'], ['top', 'right']]);
        assert.deepEqual([el.S1.face, el.S1.side], ['top', 'right']);       // quick start guide, rear figure "S1-Pot"
        assert.match(T.sources.layout, /^ESTIMATED/);
        assert.match(T.sources.inventory, /switch_config\.py:754-762/);
    });

    test('output microseconds of every position', () => {
        assert.deepEqual(positionMicros(findElement(T, 'SA')), [988, 2012]);
        assert.deepEqual(positionMicros(findElement(T, 'SB')), [988, 1500, 2012]);
        assert.deepEqual(positionMicros(findElement(T, 'SC')), [988, 1500, 2012]);
        assert.deepEqual(positionMicros(findElement(T, 'SD')), [988, 2012]);
        assert.deepEqual(positionMicros(findElement(T, 'SE')), [988, 2012]);
        const edges = (sw) => positionRanges(findElement(T, sw)).map((x) => [x.start, x.end]);
        ['SA', 'SD', 'SE'].forEach((sw) => assert.deepEqual(edges(sw), [[900, 1500], [1500, 2100]], sw));
        ['SB', 'SC'].forEach((sw) => assert.deepEqual(edges(sw), [[900, 1250], [1250, 1750], [1750, 2100]], sw));
    });
});

describe('Pocket profile', () => {
    test('core and stages as approved', () => {
        assert.deepEqual(P.core.ARM, { sw: 'SA', pos: 1 });
        assert.deepEqual(P.core.RTH, { sw: 'SC', pos: 2 });
        assert.equal(P.core.STAB.sw, 'SB');
        assert.deepEqual(Object.keys(P.stages), STAGES);
        assert.deepEqual(P.stages.none, {});
    });

    test('channels: CH5 SA, CH6 SB, CH7 SC, CH8 SD, CH9 SE', () => {
        assert.deepEqual(channelMap(T, P), { SA: 5, SB: 6, SC: 7, SD: 8, SE: 9 });
    });

    test('ranges per stage', () => {
        assert.deepEqual(sorted(fc('none')), sorted(CORE));
        assert.deepEqual(sorted(fc('proving')), sorted([...CORE,
            r(36, 2, 900, 1250), r(11, 2, 900, 1250), r(21, 3, 1500, 2100), r(61, 4, 1500, 2100)]));
        assert.deepEqual(sorted(fc('mission')), sorted([...CORE,
            r(11, 2, 900, 1250), r(36, 3, 1500, 2100), r(61, 4, 1500, 2100)]));
    });

    test('ARM only with SA Down, RTH only with SC Down, SC Mid free', () => {
        const ranges = fc('mission');
        const arm = ranges.find((x) => x.id === 0);
        assert.ok(isRangeActive(arm.range, 2012) && !isRangeActive(arm.range, 988));
        const onSc = ranges.filter((x) => x.auxChannelIndex === 2);
        assert.deepEqual(onSc.filter((x) => isRangeActive(x.range, 1500)), []);
        assert.deepEqual(onSc.filter((x) => isRangeActive(x.range, 2012)).map((x) => x.id), [10]);
        assert.deepEqual(onSc.filter((x) => isRangeActive(x.range, 988)).map((x) => x.id), [11]);
    });

    test('validateStage and validateProfile: no findings at all', () => {
        for (const stage of STAGES) assert.deepEqual(validateStage(T, P, stage), [], stage);
        assert.deepEqual(validateProfile(T, P), []);
    });

    test('a stage cell on the core is reported (SC Down belongs to RTH)', () => {
        const bad = { ...P, stages: { ...P.stages, none: { SC: [null, null, 36] } } };
        assert.deepEqual(validateStage(T, bad, 'none').map((f) => f.code), ['STAGE_ON_CORE']);
    });
});

describe('Pocket EdgeTX board', () => {
    test('schema 128x64, name lengths, 60 slots, no custom switches', () => {
        assert.deepEqual({ ...EDGETX_BOARDS.pocket }, {
            schema: 'radio/src/storage/yaml/yaml_datastructs_128x64.cpp',
            modelNameMax: 10, channelNameMax: 4, storage: 'slots', slots: 60,
            // EdgeTX v2.12.6 yaml_datastructs_128x64.cpp: flight mode name 6, timer name 3 characters, 6 trims per mode
            flightModeNameMax: 6, timerNameMax: 3, trimsPerFlightMode: 6,
        });
    });
});

describe('Pocket in the wizard', () => {
    test('stored state', () => {
        assert.equal(normalizeWizardState({ transmitter: 'pocket' }).transmitter, 'pocket');
    });

    test('wizard view builds, file on slot model00.yml without errors', () => {
        const view = buildWizardView({ transmitter: 'pocket', stage: 'mission' });
        assert.deepEqual(view.rows.filter((row) => row.channel).map((row) => [row.sw, row.channel]),
            [['SA', 5], ['SB', 6], ['SC', 7], ['SD', 8], ['SE', 9]]);
        assert.deepEqual(sorted(view.fcRanges), sorted([...CORE,
            r(11, 2, 900, 1250), r(36, 3, 1500, 2100), r(61, 4, 1500, 2100)]));
        assert.equal(view.hasErrors, false);
        const out = edgetxExport({ view, rcMap: null });
        assert.equal(out.ok, true);
        assert.equal(out.path, 'MODELS/model00.yml');
    });
});
