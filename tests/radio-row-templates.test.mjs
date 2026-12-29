/**
 * Every transmitter of the dropdown with avatar and Custom models (js/radioSetup/rowTemplates.js), and places moved on
 * the avatar in the mode "Edit Physical Switch Positions" (js/radioAvatarPositions.js, js/radioAvatar.js buildAvatarModel(), the editor of a
 * radio of the pilot's own in js/radioWizardRadio.js). No DOM.
 *
 * Expected values by hand:
 *   inventories from js/radioSetup/radios.js (rows t12, x7, pl18ev, n14), pot names as the drawings print them
 *   (n14: EdgeTX v3.0.0-rc2 boards/hw_defs/n14.json, SL1 label S1, SL2 label S2; SF momentary per the maker's manual)
 *   (drawings/x7.js P1 label S1, P2 label S2; t12 AUX4 / AUX5; pl18ev VRA..VRE), function buttons no elements but drawn
 *   (drawings/tpro.js SW1..SW6 on the front at x 34.6 .. 65.4, y 6.2, SW1 verified false).
 *   Core proposal (customRadios.js effectiveCore()): ARM the first latching 2-position switch by name, else a 3-position
 *   one; stabilisation the first 3-position switch by name; RTH the next 3-position one.
 *   Channels: CH5 ARM, CH6 stabilisation, CH7 RTH, then the switches with a mode in inventory order (radioSetup.js
 *   channelMap()); mode range edges 3-position 900 / 1250 / 1750 / 2100, 2-position 900 / 1500 / 2100. Box ids
 *   (modes.js): ARM 0, ANGLE 1, NAV RTH 10, NAV POSHOLD 11, MANUAL 12, BEEPER 13. EdgeTX destCh = channel - 1.
 *   Family proposal of an unchecked board (customRadios.js boardSchema()): radios.js family 128x64 -> pocket (slot
 *   file MODELS/model00.yml, model name 10), colour screen -> x10 (MODELS/model1.yml, 15).
 *   Avatar canvas (js/radioAvatarSvg.js): x = 300 + 7 * drawing x on both faces.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    TEMPLATES, PROFILES, RADIOS, BOX, radioTemplateId, radioModelBoard, radioById, normalizeKnobs, generatePresetModel, boardSchema, radioForBoard, templateForCard,
    registerRowTemplates, unregisterRowTemplates, rowTemplateProblems, templateWithoutPresets, rowPlace, registerCustomRadios,
    normalizeCustomRadios, moveRadioElement,
} from '../js/radioSetup/index.js';
import { TEMPLATE_RADIO_BOARDS, compareRadioWithTemplate, parseRadioYaml } from '../js/radioSetup/radioSd.js';
import { assignmentModel } from '../js/radioWizardKnobs.js';
import { normalizeWizardSetup } from '../js/radioWizardPanel.js';
import { normalizeCustomModels, modelChoices } from '../js/radioWizardCustom.js';
import { normalizeWizardState, wizardModelPreset, RADIO_WIZARD_MODEL_ASSIGNMENT } from '../js/radioWizard.js';
import { loadRadioModel } from '../js/radioWizardLoad.js';
import { applyLoaded, latchingSwitches } from '../js/radioWizardEdit.js';
import { buildAvatarModel, avatarElement } from '../js/radioAvatar.js';
import { avatarGeometry, renderAvatarSvg } from '../js/radioAvatarSvg.js';
import {
    normalizeAvatarPositions, positionsOf, setElementPlace, withTemplatePositions, dragPlace, draggable,
    positionEditActive, togglePositionEdit, positionEditKind, movablePositions, withMovablePositions,
} from '../js/radioAvatarPositions.js';
import {
    newDraft, addElement, moveElement, setRadioName, planRadioSave, saveRadio, draftOf, draftUnsaved,
} from '../js/radioWizardRadio.js';
import { radioDrawing } from '../js/radioSetup/drawings/index.js';
import { modelFileData, serializeModelFile, parseModelFile } from '../js/radioWizardFile.js';
import { tab as tabSource, tabSource as tabFunction, evaluate as evaluateParts } from './helpers/tabSource.mjs';

const CRLF = '\r\n';
const FC_INPUT = { servoChannels: [], conditionChannels: [], triggerChannels: [], reservedChannels: [], linkChannels: 12 };
const TRIMS = ['T1:trim', 'T2:trim', 'T3:trim', 'T4:trim'];
const inventory = (id) => TEMPLATES[id].inventory.map((e) => `${e.name}:${e.type}${e.edgetxSource ? `<${e.edgetxSource}` : ''}`);
const close = (a, b) => Math.abs(a - b) < 1e-9;

function radioYml(board, switches) {
    const lines = ['semver: 2.12.6', `board: ${board}`, 'switchConfig: '];
    Object.entries(switches).forEach(([name, type]) => lines.push(`   ${name}: `, `      type: ${type}`, '      name: ""'));
    return lines.join(CRLF) + CRLF;
}

// The view of a template with nothing assigned, as the tab hands it to the avatar
const bareView = (id) => assignmentModel({ transmitter: id, overrides: {}, ...FC_INPUT, modelName: 'X', board: radioModelBoard(id) }).view;

// A radio of the pilot's own, saved (not registered): SA 2-pos at front 0.1 / 0.2, SB, SC 3-pos at 0.2, 0.3 / 0.2
function mine() {
    let d = newDraft();
    [['2pos', 0.1], ['3pos', 0.2], ['3pos', 0.3]].forEach(([type, x]) => { d = addElement(d, { type, face: 'front', x, y: 0.2 }).draft; });
    const plan = planRadioSave([], setRadioName(d, 'Mine'), 100);
    return { radios: saveRadio([], setRadioName(d, 'Mine'), plan).radios, id: plan.id };
}

before(() => { registerRowTemplates(); });
after(() => { unregisterRowTemplates(); });

describe('templates made for the rows without one', () => {
    test('every row without a template of its own gets one, the T-Pro too (no RTH switch: a warning)', () => {
        const own = RADIOS.filter((r) => r.template).map((r) => r.id);
        assert.deepEqual(own, ['horus', 't15', 't15pro', 't15h7', 'boxer', 'gx12', 'pocket', 'tx15', 'tx16s', 'tx16smk3']);
        RADIOS.filter((r) => !r.template).forEach((r) => {
            assert.equal(radioTemplateId(r.id), r.id, r.id);
            assert.equal(TEMPLATES[r.id].generated, true, r.id);
            assert.deepEqual(rowTemplateProblems(r.id), [], r.id);
        });
        assert.equal(rowTemplateProblems('horus'), null);   // a template of its own
        assert.equal(radioTemplateId('horus'), 'horus');
        assert.equal(radioTemplateId('tx16s'), 'horus');
    });

    test('Jumper T12: inventory of radios.js, pots as printed, board t12 written as 128x64 with the warning', () => {
        assert.deepEqual(inventory('t12'), ['SA:3pos', 'SB:3pos', 'SG:2pos', 'SC:3pos', 'SD:3pos', 'SH:2pos', 'AUX4:pot<P1', 'AUX5:pot<P2', ...TRIMS]);
        const t = TEMPLATES.t12;
        assert.equal(t.name, 'Jumper T12');
        assert.equal(t.edgetxBoard, 'pocket');
        assert.equal(t.edgetxRadioBoard, 't12');
        assert.equal(t.schemaUnchecked, true);
        assert.equal(t.noModelFile, false);
        assert.deepEqual(t.rowPlaced, []);   // the drawing has every control
        assert.deepEqual(TEMPLATE_RADIO_BOARDS.t12, ['t12']);
        assert.equal(radioModelBoard('t12'), 't12');
        // the board stays unchecked for a radio of the pilot's own of that board as well
        assert.deepEqual(boardSchema('t12'), { modelBoard: null, checked: false, family: 'pocket' });
        assert.deepEqual(PROFILES.t12.core, { ARM: { sw: 'SG', pos: 1 }, RTH: { sw: 'SB', pos: 2 }, STAB: { sw: 'SA', modes: [BOX.ANGLE, 'ACRO', BOX.MANUAL] } });
    });

    test('FrSky X7 / X7 Access: both boards on the card, the model for the first; S1, S2 for P1, P2', () => {
        assert.deepEqual(inventory('x7'), ['SA:3pos', 'SB:3pos', 'SF:2pos', 'SC:3pos', 'SD:3pos', 'SH:momentary', 'S1:pot<P1', 'S2:pot<P2', ...TRIMS]);
        assert.deepEqual(TEMPLATE_RADIO_BOARDS.x7, ['x7access', 'x7']);
        assert.equal(radioModelBoard('x7'), 'x7access');
        assert.equal(TEMPLATES.x7.edgetxBoard, 'pocket');
        assert.deepEqual(PROFILES.x7.core.ARM, { sw: 'SF', pos: 1 });
        const yml = radioYml('x7', { SA: '3POS', SB: '3POS', SF: '2POS', SC: '3POS', SD: '3POS', SH: 'TOGGLE' });
        assert.equal(compareRadioWithTemplate(TEMPLATES.x7, parseRadioYaml(yml), { usedSwitches: ['SA', 'SB', 'SF'] }).blocked, false);
        assert.equal(compareRadioWithTemplate(TEMPLATES.x7, parseRadioYaml(yml.replace('board: x7', 'board: t12')), { usedSwitches: ['SA'] }).blocked, true);
    });

    test('BETAFPV NexRadio 14 (EdgeTX 3.0): SF momentary, never ARM; S1, S2 are the wheels SL1, SL2; board n14 as 128x64', () => {
        // maker's manual: SE 2-position, SF momentary; n14.json: SL1 label S1, SL2 label S2
        assert.deepEqual(inventory('n14'), ['SA:3pos', 'SB:3pos', 'SC:3pos', 'SD:3pos', 'SE:2pos', 'SF:momentary', 'P1:pot<P1', 'P2:pot<P2', 'S1:slider<SL1', 'S2:slider<SL2', ...TRIMS]);
        const t = TEMPLATES.n14;
        assert.equal(t.name, 'BETAFPV NexRadio 14');
        assert.deepEqual([t.edgetxBoard, t.edgetxRadioBoard, t.schemaUnchecked], ['pocket', 'n14', true]);
        assert.deepEqual(t.rowPlaced, []);   // the drawing has every control
        assert.deepEqual(TEMPLATE_RADIO_BOARDS.n14, ['n14']);
        assert.deepEqual(PROFILES.n14.core, { ARM: { sw: 'SE', pos: 1 }, RTH: { sw: 'SB', pos: 2 }, STAB: { sw: 'SA', modes: [BOX.ANGLE, 'ACRO', BOX.MANUAL] } });
        // a radio that still has SF as 2POS (n14.json default): same values as TOGGLE, so confirmed, not blocked
        const yml = radioYml('n14', { SA: '3POS', SB: '3POS', SC: '3POS', SD: '3POS', SE: '2POS', SF: '2POS' });
        const r = compareRadioWithTemplate(t, parseRadioYaml(yml), { usedSwitches: ['SE', 'SF'] });
        assert.deepEqual([r.mismatches[0].sw, r.blocked, r.needsConfirm], ['SF', false, true]);
    });

    test('FlySky PL18EV: 6-position elements, colour screen x10; what the drawing does not place stands in the rows', () => {
        assert.deepEqual(inventory('pl18ev'), [
            'SA:2pos', 'SB:3pos', 'SC:2pos', 'SD:3pos', 'SE:3pos', 'SF:2pos', 'SG:3pos', 'SH:3pos', 'SI:3pos', 'SJ:3pos',
            'VRA:pot<P1', 'VRB:pot<P2', 'VRC:pot<P3', 'VRD:slider<SL1', 'VRE:slider<SL2', 'EXT1:pot<EXT1', 'EXT2:pot<EXT2',
            'EXT3:6pos<EXT3', 'EXT4:6pos<EXT4', ...TRIMS,
        ]);
        assert.equal(TEMPLATES.pl18ev.edgetxBoard, 'x10');
        assert.deepEqual(TEMPLATES.pl18ev.rowPlaced, ['SI', 'SJ', 'EXT1', 'EXT2', 'EXT3', 'EXT4']);
        // rows of six from x 0.14 in steps of 0.144, y 0.08, 0.22, 0.36: SI is the ninth element, EXT1 the sixteenth
        assert.deepEqual(rowPlace(8), { face: 'front', x: 0.14 + 2 * 0.144, y: 0.08 + 0.14 });
        const m = buildAvatarModel(bareView('pl18ev'));
        const si = avatarElement(m, 'SI');
        assert.equal(si.place.face, 'front');
        assert.ok(close(si.place.x, 42.8) && close(si.place.y, 0.22 * 105.2), JSON.stringify(si.place));
        const ext1 = avatarElement(m, 'EXT1');
        assert.ok(close(ext1.place.x, 57.2) && close(ext1.place.y, 0.36 * 105.2), JSON.stringify(ext1.place));
        // placed by the drawing: there and fixed (a real radio); only the elements in the rows move
        const sa = avatarElement(m, 'SA');
        assert.deepEqual([sa.place.x, sa.place.y, sa.movable, si.movable, ext1.movable], [15.5, 36.2, false, true, true]);
        assert.deepEqual(m.unplaced, []);
    });

    test('a row without a drawing: the bare avatar, everything in the rows, all movable', () => {
        const m = buildAvatarModel(bareView('t12'), { drawing: null });
        const names = m.elements.filter((e) => e.kind !== 'trim').map((e) => [e.name, e.place.x, e.place.y, e.movable]);
        // layout 0..1 times 100 (x) and the bare body's height 67 (aspect 0.67, y)
        assert.deepEqual(names.map((n) => n[0]), ['SA', 'SB', 'SG', 'SC', 'SD', 'SH', 'AUX4', 'AUX5']);
        assert.ok(close(names[0][1], 14) && close(names[0][2], 0.08 * 67));
        assert.ok(close(names[6][1], 14) && close(names[6][2], 0.22 * 67));
        assert.ok(names.every((n) => n[3] === true));
    });

    test('registered again: the same; removed: back to the rows without a template', () => {
        const ids = registerRowTemplates();
        // 37 EdgeTX rows without a template of their own, then the 10 Ethos rows
        assert.equal(ids.length, 37 + 10);
        assert.equal(RADIOS.filter((r) => !r.template).length, 37);
        unregisterRowTemplates();
        assert.equal(TEMPLATES.t12, undefined);
        assert.equal(PROFILES.t12, undefined);
        assert.equal(TEMPLATE_RADIO_BOARDS.t12, undefined);
        assert.equal(radioTemplateId('t12'), null);
        assert.equal(radioModelBoard('t12'), null);
        assert.deepEqual(Object.keys(TEMPLATES), ['horus', 'gx12', 'pocket', 'tx16smk3', 'tx15', 't15', 'boxer']);
        registerRowTemplates();
        assert.equal(radioTemplateId('t12'), 't12');
    });
});

describe('TX15 with 3-position switches for SE and SF (a row of its own)', () => {
    const TX15 = { SA: '3POS', SB: '3POS', SC: '3POS', SD: '3POS', SE: '2POS', SF: 'TOGGLE' };
    const card = (change = {}) => radioYml('tx15', { ...TX15, ...change });
    const BOTH = { SE: '3POS', SF: '3POS' };

    test('the template of the TX15 with SE and SF 3-position: buttons, knobs, board and core as there, no presets', () => {
        assert.deepEqual(inventory('tx15-3pos'), ['SA:3pos', 'SB:3pos', 'SC:3pos', 'SD:3pos', 'SE:3pos', 'SF:3pos', 'S1:pot<P1', 'S2:pot<P2', 'GR1:6pos', ...TRIMS]);
        assert.deepEqual([TEMPLATES['tx15-3pos'].edgetxBoard, TEMPLATES['tx15-3pos'].schemaUnchecked, radioModelBoard('tx15-3pos')], ['tx15', undefined, 'tx15']);
        assert.deepEqual(PROFILES['tx15-3pos'].core, PROFILES.tx15.core);
        assert.equal(templateWithoutPresets('tx15-3pos'), true);
        assert.deepEqual(boardSchema('tx15'), { modelBoard: 'tx15', checked: true, family: null });
        // SE is a lever on the avatar, a push button on the radio as delivered; nothing to place by hand
        assert.deepEqual(['tx15', 'tx15-3pos'].map((id) => avatarElement(buildAvatarModel(bareView(id)), 'SE').place.form), ['button', undefined]);
        assert.equal(positionEditKind(TEMPLATES['tx15-3pos']), null);
    });

    test('modes on all three positions of SE and SF: ranges by hand, the card takes the model', () => {
        const { view, edgetx } = assignmentModel({
            transmitter: 'tx15-3pos', overrides: { SE: { 1: BOX.NAV_POSHOLD, 2: BOX.BEEPER }, SF: { 0: BOX.BLACKBOX } }, ...FC_INPUT, modelName: 'X', board: 'tx15',
        });
        assert.deepEqual(view.fcRanges.filter((r) => [BOX.NAV_POSHOLD, BOX.BEEPER, BOX.BLACKBOX].includes(r.id)), [
            { id: BOX.NAV_POSHOLD, auxChannelIndex: 3, range: { start: 1250, end: 1750 } },
            { id: BOX.BEEPER, auxChannelIndex: 3, range: { start: 1750, end: 2100 } },
            { id: BOX.BLACKBOX, auxChannelIndex: 4, range: { start: 900, end: 1250 } },
        ]);
        assert.deepEqual([edgetx.ok, edgetx.findings.some((f) => f.code === 'SCHEMA_UNCHECKED')], [true, false]);
        const compare = (id, change) => { const r = compareRadioWithTemplate(TEMPLATES[id], parseRadioYaml(card(change)), { usedSwitches: ['SE', 'SF'] }); return [r.blocked, r.needsConfirm]; };
        assert.deepEqual([compare('tx15-3pos', BOTH), compare('tx15', BOTH)], [[false, false], [true, false]]);
        // SF still the push button: ARM on it would go off with the finger
        const latch = compareRadioWithTemplate(TEMPLATES['tx15-3pos'], parseRadioYaml(card({ SE: '3POS' })), { usedSwitches: ['SF'], latchSwitches: ['SF'] });
        assert.deepEqual([latch.blocked, latch.findings.map((f) => f.code)], [true, ['BOARD_OK', 'SWITCH_NOT_LATCHING']]);
        const armed = assignmentModel({ transmitter: 'tx15-3pos', overrides: { SB: { 0: null, 2: null }, SF: { 2: BOX.ARM }, SE: { 1: BOX.BEEPER } }, ...FC_INPUT, modelName: 'X', board: 'tx15' }).view;
        assert.deepEqual([latchingSwitches(armed).includes('SF'), latchingSwitches(armed).includes('SE')], [true, false]);
        // only one of them fitted: the other one sends a part of the values, asked and not refused
        assert.deepEqual([compare('tx15-3pos', { SE: '3POS' }), compare('tx15-3pos', { SF: '3POS' })], [[false, true], [false, true]]);
    });

    test('the card says which row it is', () => {
        const row = (change) => templateForCard(parseRadioYaml(card(change)));
        assert.deepEqual([row({}), row(BOTH), row({ SE: '3POS' }), row({ SF: '3POS' })], ['tx15', 'tx15-3pos', 'tx15-3pos', 'tx15-3pos']);
        assert.equal(row({ SA: 'NONE', SE: '3POS' }), 'tx15-3pos', 'a switch that fits neither row does not decide');
        assert.equal(templateForCard(parseRadioYaml(radioYml('t12', {}))), 't12');
        assert.equal(templateForCard(parseRadioYaml(radioYml('nope', {}))), null);
        assert.equal(templateForCard(parseRadioYaml('')), null);
        assert.deepEqual([radioForBoard('tx15', 'tx15-3pos').id, radioForBoard('tx15', 'tx15').id, radioForBoard('t15pro', 'tx15-3pos').id], ['tx15-3pos', 'tx15', 't15pro']);
    });

    test('Load: a model of such a radio comes back on that row, SE and SF with their middle', () => {
        const overrides = { SE: { 1: BOX.NAV_POSHOLD, 2: BOX.BEEPER } };
        const { view, edgetx } = assignmentModel({ transmitter: 'tx15-3pos', overrides, pins: { SF: 10 }, ...FC_INPUT, modelName: 'KIT', board: 'tx15' });
        const load = (radioText, modelText = edgetx.yaml) => loadRadioModel({
            modelText, radioText, linkChannels: 12, servoChannels: [], fc: { ranges: view.fcRanges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] },
        });
        const result = load(card(BOTH));
        assert.deepEqual([result.state, result.templateId, result.model, result.overrides, result.channels, result.skipped], ['done', 'tx15-3pos', 'assignment', overrides, { SF: 10 }, []]);
        const state = { transmitter: 'horus', model: 'flightNav', setup: normalizeWizardSetup(null), knobs: normalizeKnobs(null), customs: normalizeCustomModels(null) };
        const next = applyLoaded(state, result, 'tx15');
        assert.deepEqual([next.transmitter, next.model, next.setup.channels['tx15-3pos']], ['tx15-3pos', 'assignment', { SF: 10 }]);
        // a function button by itself on a channel: named, as the wizard cannot give it one
        const button = load(card(BOTH), edgetx.yaml.replace('srcRaw: "SF"', 'srcRaw: "SW6"').replace(/type: 2POS|group: 1/g, (t) => (t === 'group: 1' ? 'group: 0' : 'type: GLOBAL')));
        assert.deepEqual([button.channels, button.skipped.map((e) => [e.code, e.sw, e.channel])], [{}, [['IDLE_CHANNEL', 'SW6', 10]]]);
        // as delivered: the TX15 row as before
        assert.equal(load(card()).templateId, 'tx15');
    });

    test('a card refused for its switch types names the row that fits', () => {
        const run = (template, change, transmitter = template) => {
            const radio = parseRadioYaml(card(change));
            const compare = compareRadioWithTemplate(TEMPLATES[template], radio, { usedSwitches: ['SE'] });
            return evaluateParts([tabFunction('radioWizardCardLockText')], {
                plan: { radio, compare, computed: { radioFindings: [], usedSwitches: ['SE'] }, reasons: [] },
                radioWizardFindingTexts: (findings) => findings.filter((f) => f.level === 'error').map((f) => f.code),
                radioWizardPlainMessage: (key, params) => `${key} ${params}`, radioWizardSdText: (r) => r,
                templateForCard, radioForBoard, compareRadioWithTemplate, TEMPLATES, radioWizardTemplateId: () => template, radioWizardState: { transmitter },
            }, 'radioWizardCardLockText(plan, { ok: true })');
        };
        assert.equal(run('tx15', { SE: '3POS' }), 'SWITCH_VALUES_DIFFER auxiliaryRadioWizardSdOtherRow RadioMaster TX15 (SE/SF 3-position)');
        assert.equal(run('horus', { SE: '3POS' }), 'BOARD_MISMATCH');
        // neither row fits: none is named
        assert.equal(run('tx15', { SE: 'NONE' }).includes('SdOtherRow'), false);
    });
});

describe('the Model dropdown and the model on a generated template', () => {
    const state = (id) => ({ transmitter: id, model: 'assignment', setup: normalizeWizardSetup(null), knobs: normalizeKnobs(null), customs: normalizeCustomModels(null) });

    test('no presets: Custom and the saved Custom models only, a preset model cannot be made', () => {
        assert.equal(templateWithoutPresets('t12'), true);
        assert.equal(templateWithoutPresets('horus'), false);
        assert.equal(templateWithoutPresets(null), false);
        assert.deepEqual(modelChoices(state('t12')).choices.filter((c) => c.group === 'custom').map((c) => c.value), ['assignment']);
        const preset = generatePresetModel({ template: TEMPLATES.t12, preset: 'maidenTuning' });
        assert.equal(preset.yaml, null);
        assert.deepEqual(preset.findings.map((f) => f.code), ['NO_PRESET_SUPPORT']);
        // the tab filters the dropdown and resets a preset choice with templateWithoutPresets()
        // (radioWizardWithoutPresets(), the Model dropdown and radioWizardNoPresetOnCustom()), here with a fixed-wing FC
        const tab = readFileSync(new URL('../tabs/auxiliary.js', import.meta.url), 'utf8');
        const fn = (name) => new RegExp(`^function ${name}\\(\\)[\\s\\S]*?^}`, 'm').exec(tab)[0];
        assert.match(fn('renderRadioWizardCustom'), /const custom = radioWizardWithoutPresets\(\);/);
        const run = (templateId, store) => new Function('templateWithoutPresets', 'radioWizardTemplateId', 'presetsOffered', 'radioWizardPlatform', 'wizardModelPreset',
            'RADIO_WIZARD_MODEL_ASSIGNMENT', 'store', 'RADIO_WIZARD_MODEL_STORE_KEY',
            `let radioWizardModel = 'flightNav';\n${fn('radioWizardWithoutPresets')}\n${fn('radioWizardNoPresetOnCustom')}\nradioWizardNoPresetOnCustom();\nreturn radioWizardModel;`)(
            templateWithoutPresets, () => templateId, () => true, () => null, wizardModelPreset, RADIO_WIZARD_MODEL_ASSIGNMENT, store, 'radioWizardModel');
        const stored = [];
        assert.equal(run('t12', { set: (k, v) => stored.push([k, v]) }), 'assignment');
        assert.deepEqual(stored, [['radioWizardModel', 'assignment']]);
        assert.equal(run('horus', { set: () => {} }), 'flightNav');
    });

    test('Jumper T12 Custom model: channels, FC ranges and model file by hand', () => {
        const { view, edgetx } = assignmentModel({
            transmitter: 't12', overrides: { SD: { 0: BOX.NAV_POSHOLD }, SH: { 1: BOX.BEEPER } }, knobs: { AUX4: { channel: 10 } },
            ...FC_INPUT, servoChannels: [10], modelName: 'ABCDEFGHIJKL', board: radioModelBoard('t12'),
        });
        assert.deepEqual(view.rows.map((r) => [r.sw, r.channel]), [['SG', 5], ['SA', 6], ['SB', 7], ['SD', 8], ['SH', 9], ['SC', null]]);
        assert.deepEqual(view.knobs.map((k) => [k.sw, k.channel]), [['AUX4', 10], ['AUX5', null]]);
        assert.deepEqual(view.fcRanges, [
            { id: BOX.ARM, auxChannelIndex: 0, range: { start: 1500, end: 2100 } },          // SG Down, CH5
            { id: BOX.ANGLE, auxChannelIndex: 1, range: { start: 900, end: 1250 } },         // SA Up, CH6
            { id: BOX.MANUAL, auxChannelIndex: 1, range: { start: 1750, end: 2100 } },       // SA Down
            { id: BOX.NAV_RTH, auxChannelIndex: 2, range: { start: 1750, end: 2100 } },      // SB Down, CH7
            { id: BOX.NAV_POSHOLD, auxChannelIndex: 3, range: { start: 900, end: 1250 } },   // SD Up, CH8
            { id: BOX.BEEPER, auxChannelIndex: 4, range: { start: 1500, end: 2100 } },       // SH Down, CH9
        ]);
        assert.equal(edgetx.ok, true, JSON.stringify(edgetx.findings.filter((f) => f.level === 'error')));
        assert.equal(edgetx.path, 'MODELS/model00.yml');
        assert.equal(edgetx.modelName, 'ABCDEFGHIJ');
        assert.deepEqual(edgetx.findings.find((f) => f.code === 'SCHEMA_UNCHECKED').i18n.params, ['t12', 'pocket']);
        [[5, 'SA'], [6, 'SB'], [7, 'SD'], [8, 'SH'], [9, 'P1']].forEach(([destCh, src]) => {
            assert.match(edgetx.yaml, new RegExp(`destCh: ${destCh}\\r\\n {3}srcRaw: "${src}"`), src);
        });
        assert.match(edgetx.yaml, /destCh: 4\r\n {3}srcRaw: "SG"/);
        assert.doesNotMatch(edgetx.yaml, /srcRaw: "SC"/);
    });

    test('loading the T12 model from its card: the T12 template, never a preset; Load takes the Custom model', () => {
        const overrides = { SD: { 0: BOX.NAV_POSHOLD } };
        const { view, edgetx } = assignmentModel({ transmitter: 't12', overrides, ...FC_INPUT, modelName: 'Loaded', board: radioModelBoard('t12') });
        let presetAsked = false;
        const result = loadRadioModel({
            modelText: edgetx.yaml, radioText: radioYml('t12', { SA: '3POS', SB: '3POS', SG: '2POS', SC: '3POS', SD: '3POS', SH: '2POS' }),
            fc: { ranges: view.fcRanges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] }, linkChannels: 12, servoChannels: [],
            presets: [{ preset: 'maidenTuning', wizard: () => { presetAsked = true; return null; } }],
        });
        assert.equal(result.state, 'done', JSON.stringify(result));
        assert.equal(result.templateId, 't12');
        assert.equal(result.model, 'assignment');
        assert.equal(presetAsked, false);
        assert.deepEqual(result.overrides, overrides);
        const next = applyLoaded({ ...state('horus') }, result, 't12');
        assert.equal(next.transmitter, 't12');
        assert.deepEqual(next.setup.overrides.t12, overrides);
        assert.equal(next.setup.names.t12, 'Loaded');
    });

    test('old stores: a stored T12 stays chosen', () => {
        assert.equal(normalizeWizardState({ enabled: true, transmitter: 't12' }).transmitter, 't12');
        assert.equal(radioById('t12').template, null);   // the column of radios.js is untouched
    });
});

describe('places moved on the avatar', () => {
    test('the store: nothing, garbage and broken entries left out; a place clamped; templates not registered kept; other keys read over', () => {
        assert.deepEqual(normalizeAvatarPositions(null), {});
        assert.deepEqual(normalizeAvatarPositions([]), {});
        assert.deepEqual(normalizeAvatarPositions('x'), {});
        assert.deepEqual(normalizeAvatarPositions({
            horus: { SA: { face: 'top', x: 1.5, y: -2 }, SB: { face: 'side', x: 0.1, y: 0.1 }, SC: { extra: 'no' }, SD: { extra: false }, SE: 7 },
            t12: [], gone: { SA: { face: 'front', x: 0.2, y: 0.3, extra: true } },
        }), {
            // another key beside the place: the place stays, the key goes; an entry of nothing but other keys goes
            horus: { SA: { face: 'top', x: 1, y: 0 } },
            gone: { SA: { face: 'front', x: 0.2, y: 0.3 } },
        });
        assert.deepEqual(normalizeAvatarPositions({ t12: { SD: { extra: false } } }), {});
        assert.deepEqual(positionsOf(null, 'horus'), {});
        assert.deepEqual(positionsOf({ horus: { SD: { face: 'front', x: 0, y: 1 } } }, 'horus'), { SD: { face: 'front', x: 0, y: 1 } });
    });

    test('place: the other templates stay; a whole set of places for one template', () => {
        let s = setElementPlace({}, 'horus', 'SA', { face: 'front', x: 0.3, y: 0.4 });
        assert.deepEqual(s, { horus: { SA: { face: 'front', x: 0.3, y: 0.4 } } });
        s = setElementPlace(s, 'horus', 'SB', { face: 'top', x: 0.5, y: 0.6, extra: true });   // unknown keys are not kept
        s = setElementPlace(s, 't12', 'SA', { face: 'front', x: 0.1, y: 0.1 });
        assert.deepEqual(s.horus.SB, { face: 'top', x: 0.5, y: 0.6 });
        assert.equal(setElementPlace(s, 'horus', 'SA', { face: 'side', x: 0, y: 0 }), s);   // no face: unchanged
        assert.deepEqual(withTemplatePositions(s, 'horus', {}), { t12: { SA: { face: 'front', x: 0.1, y: 0.1 } } });   // an empty template goes
        // a whole set of places for one template (a model file), broken entries left out
        assert.deepEqual(withTemplatePositions(s, 'horus', { SC: { face: 'front', x: 2, y: 0.5 }, SD: { face: 'side', x: 0, y: 0 } }),
            { horus: { SC: { face: 'front', x: 1, y: 0.5 } }, t12: { SA: { face: 'front', x: 0.1, y: 0.1 } } });
    });

    test('the mode Edit Physical Switch Positions: on for the template shown, off with a second click or another transmitter', () => {
        let editing = togglePositionEdit(null, 'horus', true);
        assert.equal(editing, 'horus');
        assert.equal(positionEditActive(editing, 'horus'), true);
        assert.equal(positionEditActive(editing, 't12'), false);       // another transmitter: off
        assert.equal(togglePositionEdit(editing, 't12', true), 't12');   // the button there switches it on for that one
        editing = togglePositionEdit(editing, 'horus', true);
        assert.equal(editing, null);
        assert.equal(positionEditActive(null, null), false);
        assert.equal(togglePositionEdit(null, null, true), null);       // no template
        assert.equal(togglePositionEdit(null, 'horus', false), null);   // nothing to move on it (positionEditKind() null)
    });

    test('what the button moves: a radio of the pilot\'s own all, a generated template its elements in the rows, else nothing', () => {
        assert.equal(positionEditKind(TEMPLATES.horus), null);    // built-in: the drawing is the radio
        assert.equal(positionEditKind(TEMPLATES.gx12), null);
        assert.equal(positionEditKind(TEMPLATES.t12), null);      // generated, the drawing places every element
        assert.equal(positionEditKind(TEMPLATES.pl18ev), 'rows');  // SI, SJ, EXT1-EXT4 in the rows
        assert.equal(positionEditKind(undefined), null);
        const { radios, id } = mine();
        registerCustomRadios(radios);
        try {
            assert.equal(positionEditKind(TEMPLATES[id]), 'own');
        } finally {
            registerCustomRadios([]);
        }
    });

    test('dragged only in the mode and only what may move: never on a built-in template, a trim, a drawn element', () => {
        const horus = buildAvatarModel(bareView('horus'), { editPositions: true });
        assert.equal(horus.positionEdit, false);   // nothing movable: the mode does not take
        const knobs = horus.elements.filter((e) => e.kind !== 'trim').map((e) => e.name);
        assert.ok(knobs.includes('S1') && knobs.includes('LS') && knobs.includes('6POS'), knobs.join());
        knobs.forEach((name) => {
            assert.equal(avatarElement(horus, name).movable, false, name);
            assert.equal(draggable(horus, name), false, name);
        });
        // a generated template: its elements in the rows, not those of the drawing, not the trims
        const pl = buildAvatarModel(bareView('pl18ev'), { editPositions: true });
        assert.equal(pl.positionEdit, true);
        ['SI', 'SJ', 'EXT1', 'EXT2', 'EXT3', 'EXT4'].forEach((name) => assert.equal(draggable(pl, name), true, name));
        ['SA', 'SH', 'VRA', 'VRD', 'T1', 'nope'].forEach((name) => assert.equal(draggable(pl, name), false, name));
        assert.equal(draggable(buildAvatarModel(bareView('pl18ev')), 'SI'), false);   // outside the mode
        // a stored place makes nothing draggable outside the mode
        assert.equal(draggable(buildAvatarModel(bareView('pl18ev'), { positions: { SI: { face: 'front', x: 0.5, y: 0.5 } } }), 'SI'), false);

        // a radio of the pilot's own: every element, in the mode; the positions store is not read for it
        const { radios, id } = mine();
        registerCustomRadios(radios);
        try {
            const own = buildAvatarModel(bareView(id), { positions: { SA: { face: 'top', x: 0.5, y: 0.5 } }, editPositions: true });
            const ownSa = avatarElement(own, 'SA');
            assert.deepEqual([ownSa.movable, ownSa.posMoved, ownSa.place.face, own.positionEdit], [true, false, 'front', true]);
            ['SA', 'SB', 'SC'].forEach((name) => assert.equal(draggable(own, name), true, name));
            assert.equal(draggable(own, 'T1'), false);
            assert.equal(draggable(buildAvatarModel(bareView(id)), 'SA'), false);   // outside the mode
        } finally {
            registerCustomRadios([]);
        }
    });

    test('a moved place of an element in the rows: on that face at x * 100 and y * its height or depth; Reset puts it back', () => {
        // PL18EV: front height 105.2, shoulder depth 33 (drawings/pl18ev.js); SI in the rows at 42.8 / 0.22 * 105.2
        const positions = { SI: { face: 'top', x: 0.5, y: 0.5 } };
        const m = buildAvatarModel(bareView('pl18ev'), { positions });
        const si = avatarElement(m, 'SI');
        assert.deepEqual([si.place.face, si.place.x, si.place.y, si.place.side, si.posMoved], ['top', 50, 16.5, 'right', true]);
        const back = avatarElement(buildAvatarModel(bareView('pl18ev'), { positions: {} }), 'SI');
        assert.ok(back.place.face === 'front' && close(back.place.x, 42.8) && close(back.place.y, 0.22 * 105.2) && !back.posMoved, JSON.stringify(back.place));
        // the shoulder of a radio drawn without one cannot take it: the place in the rows stays
        assert.equal(avatarElement(buildAvatarModel(bareView('pl18ev'), { positions, drawing: { ...radioDrawing('pl18ev'), top: null } }), 'SI').place.face, 'front');
    });

    test('stored places of a drawn element are read over (built-in and generated), the store keeps them', () => {
        // T12 side wheel AUX4 (drawings/t12.js P1: x 0.4, y 25.4, on the side, a wheel 2.4 x 8): stays there
        const store = { t12: { AUX4: { face: 'front', x: 0.3, y: 0.5 } }, gx12: { GR1: { face: 'front', x: 0.5, y: 0.7 } } };
        const wheel = avatarElement(buildAvatarModel(bareView('t12'), { positions: positionsOf(store, 't12') }), 'AUX4');
        assert.deepEqual([wheel.place.on, wheel.place.form, wheel.place.size, wheel.place.x, wheel.place.y, wheel.posMoved], ['side', 'wheel', [2.4, 8], 0.4, 25.4, false]);
        // GX12 GR1, six buttons: where the drawing has them
        const drawn = avatarElement(buildAvatarModel(bareView('gx12')), 'GR1').place;
        const stored = avatarElement(buildAvatarModel(bareView('gx12'), { positions: positionsOf(store, 'gx12') }), 'GR1');
        assert.deepEqual([stored.place, stored.posMoved], [drawn, false]);
        assert.ok(close(drawn.y, 58.2));   // anchor y 58.2 (tests/radio-avatar.test.mjs)
        // nothing applies, nothing is removed
        assert.deepEqual([movablePositions(store, TEMPLATES.t12), movablePositions(store, TEMPLATES.gx12)], [{}, {}]);
        assert.equal(withMovablePositions(store, TEMPLATES.gx12, {}), store);
        assert.equal(withMovablePositions(store, TEMPLATES.t12, { AUX4: { face: 'top', x: 0, y: 0 } }), store);
    });

    test('places of a generated template: only those in the rows apply; Reset and a file replace only those', () => {
        const SA = { face: 'front', x: 0.3, y: 0.3 };    // a drawn element
        const SI = { face: 'top', x: 0.5, y: 0.5 };
        const store = { pl18ev: { SA, SI }, horus: { SB: SA } };
        assert.deepEqual(movablePositions(store, TEMPLATES.pl18ev), { SI });
        assert.deepEqual(movablePositions(store, TEMPLATES.horus), {});
        assert.deepEqual(movablePositions({}, TEMPLATES.pl18ev), {});
        // Reset Positions: SI back in the rows, SA read over but kept, horus kept
        assert.deepEqual(withMovablePositions(store, TEMPLATES.pl18ev, {}), { pl18ev: { SA }, horus: { SB: SA } });
        // a file's places: those in the rows taken, others of the file not
        const EXT1 = { face: 'front', x: 0.9, y: 0.9 };
        assert.deepEqual(withMovablePositions(store, TEMPLATES.pl18ev, { EXT1, SB: SA }), { pl18ev: { SA, EXT1 }, horus: { SB: SA } });
        // nothing left: the template's entry goes
        assert.deepEqual(withMovablePositions({ pl18ev: { SI } }, TEMPLATES.pl18ev, {}), {});
    });

    test('dragging: the place moves by the pointer\'s way on its face; let go on the other face it goes to the pointer', () => {
        const m = buildAvatarModel(bareView('t12'), { editPositions: true });
        const front = avatarGeometry(m, 'front').map;
        const from = { face: 'front', x: front.x(14), y: front.y(20.6) };
        // 70 canvas units to the right = 10 drawing units: SA from x 14 to 24, y unchanged (20.6 of 105.4)
        const place = dragPlace(m, 'SA', from, { face: 'front', x: from.x + 70, y: from.y });
        assert.ok(close(place.x, 0.24) && close(place.y, 20.6 / 105.4), JSON.stringify(place));
        // grabbed beside its place (a symbol pushed aside): the same way, the same result
        const aside = dragPlace(m, 'SA', { face: 'front', x: from.x + 30, y: from.y + 14 }, { face: 'front', x: from.x + 100, y: from.y + 14 });
        assert.ok(close(aside.x, 0.24) && close(aside.y, 20.6 / 105.4), JSON.stringify(aside));
        const top = avatarGeometry(m, 'top').map;
        const onTop = dragPlace(m, 'SA', from, { face: 'top', x: top.x(40), y: top.y(11) });
        assert.ok(onTop.face === 'top' && close(onTop.x, 0.4) && close(onTop.y, 11 / 33), JSON.stringify(onTop));
        // off the housing: kept on its edge; unknown element or face: nothing
        assert.deepEqual(dragPlace(m, 'SA', from, { face: 'front', x: from.x - 5000, y: from.y }).x, 0);
        assert.equal(dragPlace(m, 'nope', from, from), null);
        assert.equal(dragPlace(m, 'SA', from, { face: 'side', x: 0, y: 0 }), null);
    });
});

describe('moving in the editor of a radio of the pilot\'s own', () => {
    test('every element moves; a saved radio moved is unsaved', () => {
        let d = addElement(newDraft(), { type: '2pos', face: 'front', x: 0.1, y: 0.2 }).draft;
        d = moveElement(d, 'SA', 'front', 0.4, 0.5);
        assert.deepEqual([d.elements[0].x, d.elements[0].y], [0.4, 0.5]);
        const [radio] = normalizeCustomRadios([{ formatVersion: 1, id: 'own-a', name: 'Mine', core: {}, edgetx: null, elements: [
            { name: 'SA', type: '2pos', face: 'front', x: 0.1, y: 0.2, source: null, edgetxType: null },
            { name: 'SB', type: '3pos', face: 'front', x: 0.2, y: 0.2, source: null, edgetxType: null },
            { name: 'SC', type: '3pos', face: 'front', x: 0.3, y: 0.2, source: null, edgetxType: null },
        ] }]);
        const edit = { draft: draftOf(radio), savedId: radio.id };
        assert.equal(draftUnsaved(edit, [radio]), false);
        const moved = moveElement(edit.draft, 'SA', 'front', 0.9, 0.9);
        assert.deepEqual([moved.elements[0].x, moved.elements[0].y], [0.9, 0.9]);
        assert.equal(draftUnsaved({ ...edit, draft: moved }, [radio]), true);
    });
});

describe('Jumper T-Pro and the function buttons of a generated template', () => {
    const { ARM, ANGLE, MANUAL } = BOX;
    test('T-Pro: SA, SB 3POS, SC, SD push buttons -> ARM SA Down, stabilisation SB, no RTH proposed, NO_RTH warns', () => {
        assert.deepEqual(rowTemplateProblems('tpro'), []);
        assert.equal(radioTemplateId('tpro'), 'tpro');
        assert.deepEqual(inventory('tpro'), ['SA:3pos', 'SC:momentary', 'SB:3pos', 'SD:momentary', 'S1:pot<P1', 'S2:pot<P2', ...TRIMS]);
        assert.deepEqual(PROFILES.tpro.core, { ARM: { sw: 'SA', pos: 2 }, RTH: null, STAB: { sw: 'SB', modes: [ANGLE, 'ACRO', MANUAL] } });
        const { view, edgetx } = assignmentModel({ transmitter: 'tpro', overrides: {}, ...FC_INPUT, modelName: 'X', board: radioModelBoard('tpro') });
        const findings = view.findings.concat(edgetx.findings);
        assert.deepEqual(findings.filter((f) => f.level === 'error'), []);
        assert.equal(findings.some((f) => f.level === 'warn' && f.code === 'NO_RTH'), true);
        // CH5 SA (ARM Down), CH6 SB (Up ANGLE, Mid ACRO, Down MANUAL), nothing else
        assert.deepEqual(view.rows.filter((r) => r.channel).map((r) => [r.sw, r.channel, r.cells.map((c) => c.value)]),
            [['SA', 5, ['', '', String(ARM)]], ['SB', 6, [String(ANGLE), 'ACRO', String(MANUAL)]]]);
        // RTH put on SC by the pilot: no warning any more
        const withRth = assignmentModel({ transmitter: 'tpro', overrides: { SC: { 1: BOX.NAV_RTH } }, ...FC_INPUT, modelName: 'X', board: radioModelBoard('tpro') });
        assert.equal(withRth.view.findings.concat(withRth.edgetx.findings).some((f) => f.code === 'NO_RTH'), false);
    });
    test('SW1-SW6: drawn as one block where the drawing has them, shown only: no channel, no dialog, not movable', () => {
        assert.deepEqual(TEMPLATES.tpro.shownButtons, ['SW1', 'SW2', 'SW3', 'SW4', 'SW5', 'SW6']);
        assert.equal(TEMPLATES.tpro.inventory.some((e) => /^SW\d/.test(e.name)), false);
        assert.deepEqual(TEMPLATES.t12.shownButtons, []);
        for (const editPositions of [false, true]) {
            const model = buildAvatarModel(bareView('tpro'), { editPositions });
            const block = avatarElement(model, 'SW1-SW6');
            assert.deepEqual([block.type, block.shownOnly, block.editable, block.movable, block.channel, block.used, block.unverified],
                ['buttons', true, false, false, null, false, true]);
            assert.deepEqual([block.place.face, block.place.points.map((p) => p[0]), block.positions.map((p) => p.label)],
                ['front', [34.6, 40.8, 46.9, 53.1, 59.2, 65.4], ['1', '2', '3', '4', '5', '6']]);
            assert.equal(draggable(model, 'SW1-SW6'), false);
        }
        // the avatar says it instead of "no channel", the reason as title; no role="button" (no dialog)
        const texts = { title: 'T', free: 'free', locked: 'l', notMixed: 'NO CHANNEL', unverified: 'u', modeName: String, proportional: () => '', unplaced: () => '',
            shownOnly: 'SHOWN ONLY', shownOnlyNote: 'NOT ASSIGNABLE HERE' };
        const svg = renderAvatarSvg(buildAvatarModel(bareView('tpro')), 'front', texts);
        const callout = svg.slice(svg.indexOf('<g class="radio-avatar-callout free unverified" data-sw="SW1-SW6"'));
        assert.match(callout.slice(0, 1500), /SHOWN ONLY/);
        assert.match(callout.slice(0, 1500), /<title>NOT ASSIGNABLE HERE<\/title>/);
        assert.doesNotMatch(callout.slice(0, callout.indexOf('>') + 1), /role="button"/);
        // a built-in template with function buttons assigns them as before (gx12 GR1, no shownOnly)
        assert.equal(buildAvatarModel(bareView('gx12')).elements.some((e) => e.shownOnly), false);
    });
    test('the texts are there', () => {
        const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
        assert.ok(messages.auxiliaryRadioWizardAvatarShownOnly.message);
        assert.ok(messages.auxiliaryRadioWizardAvatarShownOnlyNote.message);
        const tab = readFileSync(new URL('../tabs/auxiliary.js', import.meta.url), 'utf8');
        assert.match(tab, /shownOnly: i18n\.getMessage\('auxiliaryRadioWizardAvatarShownOnly'\)/);
        assert.match(tab, /shownOnlyNote: i18n\.getMessage\('auxiliaryRadioWizardAvatarShownOnlyNote'\)/);
    });
});

// ---- the button between the drawings ----------------------------------------------------------------
// tabs/auxiliary.js functions as they are, with stand-ins for jQuery and the rest of the tab.

const tabHtml = readFileSync(new URL('../tabs/auxiliary.html', import.meta.url), 'utf8');
const evaluate = (names, scope, result) => evaluateParts(names.map(tabFunction), scope, result);

// A stand-in for the bit of jQuery drawRadioWizardAvatar() uses: nodes { tag, classes, kids, label, attrs }
function fakeJquery() {
    const node = (tag) => {
        const n = {
            tag, classes: [], kids: [], label: '', attrs: {},
            addClass(c) { n.classes.push(...c.split(' ')); return n; },
            toggleClass(c, on) { n.classes = n.classes.filter((k) => k !== c).concat(on ? [c] : []); return n; },
            attr(k, v) { n.attrs[k] = v; return n; },
            text(t) { n.label = t; return n; },
            append(child) { n.kids.push(typeof child === 'string' ? { tag: 'svg', label: child, classes: [], kids: [] } : child); return n; },
            appendTo(parent) { parent.kids.push(n); return n; },
            empty() { n.kids = []; return n; },
            children(tagName) { return n.kids.find((c) => c.tag === tagName); },
        };
        return n;
    };
    const avatar = node('div');
    const $ = (what) => (what === '.tab-auxiliary .radio-wizard-avatar' ? avatar : node(what.replace(/[<>]/g, '')));
    return { $, avatar };
}

describe('Edit Physical Switch Positions: only for a radio of the pilot\'s own and a generated template with elements in the rows', () => {
    // What renderRadioWizardAvatar() hands drawRadioWizardAvatar() as buttons, for a template and the mode
    const buttonsOf = (id, { editing = null, positions = {} } = {}) => {
        let drawn = null;
        const scope = {
            $: () => ({ closest: () => ({ attr: () => undefined }), is: () => false }), document: { activeElement: null },
            buildAvatarModel, positionsOf, positionEditActive, positionEditKind, movablePositions, TEMPLATES,
            radioWizardState: { transmitter: id }, radioWizardPositions: positions, radioWizardPositionEdit: editing,
            drawRadioWizardAvatar: (model, buttons) => { drawn = { model, buttons }; },
            radioWizardAvatarLive: { attach: () => {} }, updateRadioWizardAvatar: () => {}, focusRadioWizardControl: () => {},
        };
        evaluate(['radioWizardPositionKind', 'radioWizardMovablePositions', 'renderRadioWizardAvatar'], scope, 'renderRadioWizardAvatar')(bareView(id), false);
        return drawn;
    };

    test('no button on a built-in template or a generated one its drawing places completely', () => {
        ['horus', 'gx12', 'boxer', 't12', 'x7'].forEach((id) => {
            assert.equal(buttonsOf(id).buttons, null, id);
            assert.equal(buttonsOf(id, { editing: id }).model.positionEdit, false, id);   // a mode left on does not take
        });
    });

    test('a generated template with elements in the rows (PL18EV SI, SJ, EXT1-EXT4): the button; Reset beside Done', () => {
        assert.deepEqual(buttonsOf('pl18ev').buttons, { editing: false, reset: false, resetLocked: true });
        const on = buttonsOf('pl18ev', { editing: 'pl18ev' });
        assert.deepEqual(on.buttons, { editing: true, reset: true, resetLocked: true });
        assert.equal(on.model.positionEdit, true);
        // Reset free with a place of an element in the rows, not with one of a drawn element
        assert.equal(buttonsOf('pl18ev', { editing: 'pl18ev', positions: { pl18ev: { SI: { face: 'top', x: 0.5, y: 0.5 } } } }).buttons.resetLocked, false);
        assert.equal(buttonsOf('pl18ev', { editing: 'pl18ev', positions: { pl18ev: { SA: { face: 'top', x: 0.5, y: 0.5 } } } }).buttons.resetLocked, true);
    });

    test('a radio of the pilot\'s own: the button, Done, never Reset (no template to go back to)', () => {
        const { radios, id } = mine();
        registerCustomRadios(radios);
        try {
            assert.deepEqual(buttonsOf(id).buttons, { editing: false, reset: false, resetLocked: true });
            assert.deepEqual(buttonsOf(id, { editing: id }).buttons, { editing: true, reset: false, resetLocked: true });
            assert.equal(buttonsOf(id, { editing: id }).model.positionEdit, true);
        } finally {
            registerCustomRadios([]);
        }
    });

    test('drawn between the front and the shoulder drawing in the buttons of the wizard; gone from the transmitter row', () => {
        const draw = (model, buttons) => {
            const { $, avatar } = fakeJquery();
            const scope = {
                $, i18n: { getMessage: (key) => key }, renderAvatarSvg: (m, face) => `svg ${face}`,
                radioWizardPlainMessage: (key) => key, radioWizardChainLine: String, radioWizardModeName: String, radioWizardChannelText: String,
            };
            evaluate(['radioWizardPositionButtons', 'radioWizardAvatarTexts', 'drawRadioWizardAvatar'], scope, 'drawRadioWizardAvatar')(model, buttons);
            return avatar.kids;
        };
        const model = buildAvatarModel(bareView('pl18ev'));
        const shown = draw(model, { editing: false, reset: false, resetLocked: true });
        // front, the buttons, shoulder
        assert.deepEqual(shown.map((c) => c.classes.join(' ')), ['radio-avatar-view', 'radio-wizard-actions radio-wizard-positions-bar', 'radio-avatar-view']);
        assert.deepEqual([shown[0].kids[0].label, shown[0].kids[1].label, shown[2].kids[0].label, shown[2].kids[1].label],
            ['auxiliaryRadioWizardAvatarFront', 'svg front', 'auxiliaryRadioWizardAvatarTop', 'svg top']);
        const bar = shown[1];
        assert.deepEqual(bar.kids.map((b) => b.classes.join(' ')), ['btn default_btn narrow']);
        assert.deepEqual([bar.kids[0].kids[0].classes, bar.kids[0].kids[0].label, bar.kids[0].kids[0].attrs.href], [['radio-wizard-positions-edit'], 'auxiliaryRadioWizardPositionsEdit', '#']);
        // in the mode: Done and Reset Positions, Reset locked while nothing is moved
        const on = draw(model, { editing: true, reset: true, resetLocked: true })[1];
        assert.deepEqual(on.kids.map((b) => [b.kids[0].classes.join(' '), b.kids[0].label]), [
            ['radio-wizard-positions-edit', 'auxiliaryRadioWizardPositionsDone'], ['radio-wizard-positions-reset disabled', 'auxiliaryRadioWizardPositionsReset']]);
        // no buttons: the two faces only
        assert.deepEqual(draw(model, null).map((c) => c.classes.join(' ')), ['radio-avatar-view', 'radio-avatar-view']);
        // a drawing without a shoulder: after the front
        const flat = buildAvatarModel(bareView('pl18ev'), { drawing: { ...radioDrawing('pl18ev'), top: null } });
        assert.deepEqual(draw(flat, { editing: false, reset: false, resetLocked: true }).map((c) => c.classes[0]), ['radio-avatar-view', 'radio-wizard-actions']);
        // the transmitter row keeps no such button
        const row = tabHtml.slice(tabHtml.indexOf('<div class="radio-wizard-options">'), tabHtml.indexOf('</div>', tabHtml.indexOf('radio-wizard-load-file')));
        assert.equal(/radio-wizard-positions-(edit|reset)/.test(row), false);
        assert.equal(/radio-wizard-positions-(edit|reset)/.test(tabHtml), false);
        // the clicks are bound on the avatar, where the buttons are drawn
        assert.match(tabSource, /\$\('\.tab-auxiliary \.radio-wizard-avatar'\)\.on\('click', '\.radio-wizard-positions-edit'/);
        assert.match(tabSource, /\$\('\.tab-auxiliary \.radio-wizard-avatar'\)\.on\('click', '\.radio-wizard-positions-reset'/);
    });
});

describe('moving an element of a radio of the pilot\'s own in the main view', () => {
    test('moveRadioElement(): face / x / y of that element, kept on the face; anything else leaves the list as it is', () => {
        const { radios, id } = mine();
        const moved = moveRadioElement(radios, id, 'SB', { face: 'top', x: 0.5, y: 0.25 });
        assert.deepEqual(moved[0].elements.map((e) => [e.name, e.face, e.x, e.y]), [['SA', 'front', 0.1, 0.2], ['SB', 'top', 0.5, 0.25], ['SC', 'front', 0.3, 0.2]]);
        assert.deepEqual([radios[0].elements[1].face, radios[0].elements[1].x], ['front', 0.2]);   // the list given untouched
        assert.deepEqual(moveRadioElement(radios, id, 'SA', { face: 'front', x: 1.5, y: -1 })[0].elements[0], { ...radios[0].elements[0], x: 1, y: 0 });
        [
            [id, 'nope', { face: 'top', x: 0.5, y: 0.5 }], ['own-zz', 'SA', { face: 'top', x: 0.5, y: 0.5 }], [id, 'SA', { face: 'side', x: 0.5, y: 0.5 }],
            [id, 'SA', { face: 'top', x: NaN, y: 0.5 }], [id, 'SA', null],
        ].forEach(([rid, name, place]) => assert.equal(moveRadioElement(radios, rid, name, place), radios, `${rid} ${name}`));
    });

    // moveRadioWizardElement() of the tab: what it hands on
    const moveIn = (id, { radios = [], editing = id, busy = false, editorOpen = false, positions = {} } = {}) => {
        const h = { radios: null, positions: null, rendered: 0 };
        const scope = {
            TEMPLATES, positionEditKind, positionEditActive, moveRadioElement, setElementPlace,
            radioWizardTemplateId: () => id, radioWizardPositionEdit: editing, radioWizardBusy: busy, radioWizardTabDialog: null,
            radioWizardRadioEditor: { isOpen: () => editorOpen }, radioWizardRadios: radios, radioWizardPositions: positions,
            setRadioWizardRadios: (list) => { h.radios = list; }, saveRadioWizardPositions: (next) => { h.positions = next; },
            renderRadioWizard: () => { h.rendered++; },
        };
        return { h, move: evaluate(['radioWizardPositionKind', 'moveRadioWizardElement'], scope, 'moveRadioWizardElement') };
    };

    test('in the mode the place goes into the radio\'s definition, not into the positions store; the editor and the model file carry it', () => {
        const { radios, id } = mine();
        registerCustomRadios(radios);
        try {
            // dragged in the main view: SA from front 0.1 / 0.2 by 70 canvas units = 10 drawing units to the right
            const model = buildAvatarModel(bareView(id), { editPositions: true });
            const front = avatarGeometry(model, 'front').map;
            const sa = avatarElement(model, 'SA').place;
            const from = { face: 'front', x: front.x(sa.x), y: front.y(sa.y) };
            const place = dragPlace(model, 'SA', from, { face: 'front', x: from.x + 70, y: from.y });
            assert.ok(close(place.x, 0.2) && close(place.y, 0.2), JSON.stringify(place));
            const { h, move } = moveIn(id, { radios });
            move('SA', place);
            assert.equal(h.positions, null);
            assert.equal(h.rendered, 1);
            const saved = h.radios[0].elements[0];
            assert.ok(saved.face === 'front' && close(saved.x, 0.2) && close(saved.y, 0.2), JSON.stringify(saved));
            // drawn there from then on, in the editor's draft the same
            registerCustomRadios(h.radios);
            const after = avatarElement(buildAvatarModel(bareView(id)), 'SA').place;
            assert.ok(close(after.x, 20) && close(after.y, 0.2 * 67), JSON.stringify(after));   // bare body front height 67
            assert.ok(close(draftOf(h.radios[0]).elements[0].x, 0.2));
            // the model file: transmitter.radio is the definition with the new place
            const s = { transmitter: id, model: 'assignment', setup: normalizeWizardSetup({ names: { [id]: 'Glider' } }), knobs: {}, customs: {} };
            const file = modelFileData(s, { radios: h.radios, positions: { SA: { face: 'top', x: 0.9, y: 0.9 } } });
            const inFile = file.transmitter.radio.elements.find((e) => e.name === 'SA');
            assert.ok(inFile.face === 'front' && close(inFile.x, 0.2) && close(inFile.y, 0.2), JSON.stringify(inFile));
            assert.equal(file.positions, null);   // the store is no source for it
            // the file read back: the radio with the place
            const back = parseModelFile(serializeModelFile(file));
            assert.ok(close(back.file.transmitter.radio.elements[0].x, 0.2));
        } finally {
            registerCustomRadios([]);
        }
    });

    test('out of the mode, while busy or with the editor open, on a built-in template: nothing; a generated one: the store', () => {
        const { radios, id } = mine();
        registerCustomRadios(radios);
        try {
            const place = { face: 'top', x: 0.5, y: 0.5 };
            for (const more of [{ editing: null }, { busy: true }, { editorOpen: true }]) {
                const { h, move } = moveIn(id, { radios, ...more });
                move('SA', place);
                assert.deepEqual([h.radios, h.positions, h.rendered], [null, null, 0], JSON.stringify(more));
            }
            const builtin = moveIn('horus');
            builtin.move('SA', place);
            assert.deepEqual([builtin.h.radios, builtin.h.positions, builtin.h.rendered], [null, null, 0]);
            const rows = moveIn('pl18ev', { positions: { horus: { SB: place } } });
            rows.move('SI', place);
            assert.deepEqual([rows.h.radios, rows.h.positions, rows.h.rendered], [null, { horus: { SB: place }, pl18ev: { SI: place } }, 1]);
        } finally {
            registerCustomRadios([]);
        }
    });
});
