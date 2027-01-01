/**
 * Radios of the pilot's own in the Modes & Radio Wizard (js/radioSetup/customRadios.js, js/radioWizardRadio.js): making,
 * editing, saving and removing one; the core proposal and the core rules; radio.yml with a known and an unknown board;
 * the Custom model on such a radio against a channel table worked out by hand; the model file with the board's schema;
 * the table for a radio without radio.yml; old store entries; no presets. No DOM.
 *
 * Expected values by hand: channels CH5 ARM, CH6 stabilisation, CH7 RTH, then the switches with a mode in inventory
 * order, leaving out reserved channels (js/radioSetup/radioSetup.js channelMap()); range edges 3-position 900 / 1250 /
 * 1750 / 2100, 2-position and buttons 900 / 1500 / 2100 (as tests/radio-wizard-panel.test.mjs). Box ids from
 * js/radioSetup/modes.js: ARM 0, ANGLE 1, NAV RTH 10, NAV POSHOLD 11, MANUAL 12, BEEPER 13. Model name lengths: x10 15,
 * 128x64 (Pocket) 10 (EDGETX_BOARDS); colour radios write MODELS/model1.yml, the 128x64 ones slot MODELS/model00.yml.
 * radio.yml in EdgeTX's writer layout as tests/radio-sd.test.mjs.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    TEMPLATES, PROFILES, BOX, ACRO, radioById, radioTemplateId, radioModelBoard, normalizeKnobs, validateStage, generatePresetModel,
    registerCustomRadios, normalizeCustomRadios, platformProfile, customRadioStoreValue, effectiveCore, coreProblems, coreCandidate, boardSchema,
    importRadioYaml, transcribeRows, customRadioTemplate, elementNameProblem, isCustomRadio, nameProblem, radioNameProblem, NAME_PROBLEMS,
} from '../js/radioSetup/index.js';
import { readFileSync } from 'node:fs';
import {
    newDraft, addElement, moveElement, updateElement, removeElement, setCoreRole, setRadioName, setFamily, applyRadioYaml,
    draftProblems, planRadioSave, saveRadio, removeRadio, draftUnsaved, draftOf, normalizeEdit, draftAvatarModel,
    facePlace, newElementName,
} from '../js/radioWizardRadio.js';
import { TEMPLATE_RADIO_BOARDS, compareRadioWithTemplate, parseRadioYaml } from '../js/radioSetup/radioSd.js';
import { assignmentModel } from '../js/radioWizardKnobs.js';
import { normalizeWizardSetup, planApply, CUSTOM_STAGE } from '../js/radioWizardPanel.js';
import { applyLoaded } from '../js/radioWizardEdit.js';
import { normalizeCustomModels, customStoreValue, modelChoices } from '../js/radioWizardCustom.js';
import { normalizeWizardState } from '../js/radioWizard.js';
import { loadRadioModel } from '../js/radioWizardLoad.js';
import { cardFits, ANY_BOARD } from '../js/radioWizardCard.js';
import { avatarGeometry, renderAvatarSvg } from '../js/radioAvatarSvg.js';

const CRLF = '\r\n';
function radioYml(board, switches, pots = {}) {
    const lines = ['semver: 2.12.6', `board: ${board}`, 'switchConfig: '];
    Object.entries(switches).forEach(([name, type]) => lines.push(`   ${name}: `, `      type: ${type}`, '      name: ""'));
    lines.push('potsConfig: ');
    Object.entries(pots).forEach(([name, type]) => lines.push(`   ${name}: `, `      type: ${type}`, '      name: ""'));
    return lines.join(CRLF) + CRLF;
}

// A radio by hand: SA 2-pos, SB / SC / SD 3-pos, SE momentary, S1 pot
function sampleDraft(name = 'Trainer') {
    let d = newDraft();
    [['2pos', 0.1, 0.2], ['3pos', 0.2, 0.2], ['3pos', 0.8, 0.2], ['3pos', 0.9, 0.2], ['momentary', 0.85, 0.3], ['pot', 0.4, 0.1]].forEach(([type, x, y]) => {
        d = addElement(d, { type, face: 'front', x, y }).draft;
    });
    return setRadioName(d, name);
}

function savedRadio(draft, radios = [], now = 1000) {
    const plan = planRadioSave(radios, draft, now);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    return { radios: saveRadio(radios, draft, plan) };
}

const FC_INPUT = { servoChannels: [], conditionChannels: [], reservedChannels: [], linkChannels: 12 };

describe('making, editing, saving and removing a radio', () => {
    test('elements from the bar get EdgeTX-like names; moved, renamed (the core follows), removed', () => {
        let d = sampleDraft();
        assert.deepEqual(d.elements.map((e) => [e.name, e.type]), [['SA', '2pos'], ['SB', '3pos'], ['SC', '3pos'], ['SD', '3pos'], ['SE', 'momentary'], ['S1', 'pot']]);
        assert.equal(newElementName(d, 'slider'), 'SL1');
        assert.equal(newElementName(d, '6pos'), '6POS');
        d = moveElement(d, 'SB', 'top', 0.3, 1.4);
        // placed from the bar: lock released, so it moves
        assert.deepEqual(d.elements[1], { name: 'SB', type: '3pos', face: 'top', x: 0.3, y: 1, source: null, edgetxType: null });
        d = setCoreRole(d, 'STAB', 'SB');
        const renamed = updateElement(d, 'SB', { name: 'Mode', type: '3pos' });
        assert.equal(renamed.ok, true);
        assert.equal(renamed.draft.core.STAB, 'Mode');
        assert.deepEqual(updateElement(d, 'SB', { name: 'SC' }), { ok: false, code: 'TAKEN', params: ['SC'] });
        assert.deepEqual(updateElement(d, 'SB', { name: 'T1' }), { ok: false, code: 'TAKEN', params: ['T1'] });   // a trim of the avatar
        assert.deepEqual(updateElement(d, 'SB', { name: 'SEVENCH' }), { ok: false, code: 'TOO_LONG', params: ['6'] });
        assert.deepEqual(updateElement(d, 'SB', { name: 'S/B' }), { ok: false, code: 'CHARS', params: ['/'] });
        assert.deepEqual(updateElement(d, 'SB', { name: ' ' }), { ok: false, code: 'EMPTY', params: [] });
        const removed = removeElement(renamed.draft, 'Mode');
        assert.equal(removed.core.STAB, null);
        assert.equal(removed.elements.some((e) => e.name === 'Mode'), false);
        assert.deepEqual(removed.bar, []);   // placed from the bar without radio.yml: gone
    });

    test('save: name rules, a new id, no unsaved changes afterwards; edit and save again under the same name keeps the id', () => {
        assert.deepEqual(planRadioSave([], setRadioName(sampleDraft(), '  ')), { ok: false, code: 'EMPTY', params: [], kind: 'name' });
        assert.deepEqual(planRadioSave([], setRadioName(sampleDraft(), 'x'.repeat(33))), { ok: false, code: 'TOO_LONG', params: ['32'], kind: 'name' });
        const { radios, edit } = savedRadio(sampleDraft('  My   Trainer '), [], 36 * 36);
        assert.equal(radios.length, 1);
        assert.equal(radios[0].id, 'own-100');                 // 1296 in base 36
        assert.equal(radios[0].name, 'My Trainer');
        assert.deepEqual(radios[0].core, { ARM: 'SA', STAB: 'SB', RTH: 'SC' });
        assert.equal(draftUnsaved(edit, radios), false);
        assert.equal(draftUnsaved({ draft: draftOf(radios[0]), savedId: radios[0].id }, radios), false);

        const changed = { draft: moveElement(draftOf(radios[0]), 'SA', 'front', 0.15, 0.2), savedId: radios[0].id };
        assert.equal(draftUnsaved(changed, radios), true);
        const again = planRadioSave(radios, setRadioName(changed.draft, 'my trainer'));
        assert.equal(again.ok, true);
        assert.equal(again.id, radios[0].id);
        assert.equal(again.overwrites, radios[0]);              // the tab asks before it overwrites
        const after = saveRadio(radios, changed.draft, again);
        assert.equal(after.length, 1);
        assert.equal(after[0].elements[0].x, 0.15);
    });

    test('saved under a new name it is a new radio and the old one stays; remove takes one', () => {
        const first = savedRadio(sampleDraft('A'), [], 1);
        const second = savedRadio(setRadioName(draftOf(first.radios[0]), 'B'), first.radios, 1);
        assert.deepEqual(second.radios.map((r) => [r.id, r.name]), [['own-1', 'A'], ['own-2', 'B']]);   // own-1 taken: counted up
        assert.deepEqual(removeRadio(second.radios, 'own-1').map((r) => r.name), ['B']);
        assert.equal(draftUnsaved({ draft: newDraft(), savedId: null }, []), false);
        assert.equal(draftUnsaved({ draft: setRadioName(newDraft(), 'x'), savedId: null }, []), true);
    });

    test('the editor survives leaving the tab; a radio removed meanwhile makes it a new one', () => {
        const { radios } = savedRadio(sampleDraft('A'), [], 5);
        const edit = { draft: draftOf(radios[0]), savedId: radios[0].id };
        const stored = JSON.parse(JSON.stringify({ ...edit, draft: { ...edit.draft, elements: edit.draft.elements.concat({ name: 'SA', type: 'pot', face: 'front', x: 0, y: 0 }) } }));
        const back = normalizeEdit(stored, radios);
        assert.equal(back.savedId, 'own-5');
        assert.equal(back.draft.elements.length, 6);            // the second SA left out
        assert.equal(normalizeEdit(stored, []).savedId, null);
        assert.equal(normalizeEdit('nonsense', radios), null);
    });

    test('the avatar of a draft: the bare body with sticks, the elements at their places, the core on its cells', () => {
        const model = draftAvatarModel(sampleDraft());
        assert.deepEqual(model.faces, ['front', 'top']);
        assert.equal(model.sticks.length, 2);
        const sa = model.elements.find((e) => e.name === 'SA');
        assert.deepEqual([sa.place.face, sa.place.x, sa.place.y], ['front', 10, 0.2 * 67]);
        assert.deepEqual(sa.positions.map((p) => p.modes), [[], [BOX.ARM]]);
        assert.deepEqual(model.elements.find((e) => e.name === 'SB').positions.map((p) => p.modes), [[BOX.ANGLE], [ACRO], [BOX.MANUAL]]);
        const svg = renderAvatarSvg(model, 'front', { title: 't', free: 'free', locked: 'l', notMixed: '', unverified: 'u', unplaced: (l) => l, proportional: () => '' });
        assert.match(svg, /data-sw="SA"/);
        // A point of the drawing back to the place it shows: the inverse of the drawing's geometry
        const { map } = avatarGeometry(model, 'front');
        assert.deepEqual(facePlace(model, 'front', map.x(25), map.y(0.5 * 67)), { face: 'front', x: 0.25, y: 0.5 });
        const top = avatarGeometry(model, 'top').map;
        const p = facePlace(model, 'top', top.x(80), top.y(0.4 * 35));
        assert.equal(p.face, 'top');
        assert.ok(Math.abs(p.x - 0.8) < 1e-9 && Math.abs(p.y - 0.4) < 1e-9);
        assert.equal(facePlace(model, 'front', map.x(-5), map.y(10)), null);
    });
});

describe('core', () => {
    const els = (spec) => spec.map(([name, type]) => ({ name, type, face: 'front', x: 0.5, y: 0.5, source: null, edgetxType: null }));

    test('proposal: ARM the first latching 2-position switch, else a 3-position one; stabilisation and RTH a 3-position switch', () => {
        assert.deepEqual(effectiveCore(els([['SC', '3pos'], ['SB', '3pos'], ['SA', '2pos'], ['SD', '3pos']])), { ARM: 'SA', STAB: 'SB', RTH: 'SC' });
        assert.deepEqual(effectiveCore(els([['SA', '3pos'], ['SB', '3pos'], ['SC', '3pos']])), { ARM: 'SA', STAB: 'SB', RTH: 'SC' });
        // A latching push button only after the switches (else a 3-position one); it may carry ARM or RTH
        assert.deepEqual(effectiveCore(els([['LB', 'latching'], ['SA', '3pos'], ['SB', '3pos']])), { ARM: 'SA', STAB: 'SB', RTH: 'LB' });
        assert.deepEqual(effectiveCore(els([['LB', 'latching'], ['SA', '3pos']])), { ARM: 'SA', STAB: null, RTH: 'LB' });
        assert.deepEqual(effectiveCore(els([['LB', 'latching'], ['SE', 'momentary']])), { ARM: 'LB', STAB: null, RTH: null });
        // RTH without a third 3-position switch: another latching switch
        assert.deepEqual(effectiveCore(els([['SA', '2pos'], ['SB', '3pos'], ['SD', '2pos']])), { ARM: 'SA', STAB: 'SB', RTH: 'SD' });
        // The pilot's choice stays where it fits, the rest is proposed around it
        assert.deepEqual(effectiveCore(els([['SA', '2pos'], ['SB', '3pos'], ['SC', '3pos']]), { STAB: 'SC', ARM: 'S1' }), { ARM: 'SA', STAB: 'SC', RTH: 'SB' });
    });

    test('no latching switch for ARM: error, the radio is not saved', () => {
        const only = els([['SE', 'momentary'], ['S1', 'pot'], ['LS', 'slider'], ['6P', '6pos'], ['SB', '3pos']]);
        assert.deepEqual(effectiveCore(only), { ARM: 'SB', STAB: null, RTH: null });
        const none = els([['SE', 'momentary'], ['S1', 'pot'], ['LS', 'slider'], ['6P', '6pos']]);
        assert.deepEqual(coreProblems(none).map((p) => p.code), ['NO_ARM']);
        const draft = { ...newDraft(), name: 'X', elements: none };
        assert.deepEqual(planRadioSave([], draft), { ok: false, code: 'NO_ARM', params: [], kind: 'radio' });
    });

    test('rules: ARM never on a button, pot, slider or 6-position element; ARM, RTH, MANUAL never on pot or slider; stabilisation 3-position', () => {
        const kinds = {
            '2pos': { type: '2pos', positions: ['Up', 'Down'] }, '3pos': { type: '3pos', positions: ['Up', 'Mid', 'Down'] },
            momentary: { type: 'momentary', positions: ['Released', 'Pressed'] }, '6pos': { type: '6pos', positions: ['1', '2', '3', '4', '5', '6'], holds: true },
            pot: { type: 'pot' }, slider: { type: 'slider' },
        };
        const allowed = (role) => Object.keys(kinds).filter((k) => coreCandidate(role, kinds[k]));
        assert.deepEqual(allowed('ARM'), ['2pos', '3pos']);
        assert.deepEqual(allowed('STAB'), ['3pos']);
        assert.deepEqual(allowed('RTH'), ['2pos', '3pos']);
    });

    test('every proposed core passes the wizard\'s own checks (validate.js)', () => {
        const { radios } = savedRadio(sampleDraft(), [], 7);
        registerCustomRadios(radios);
        const codes = validateStage(TEMPLATES['own-7'], PROFILES['own-7'], 'none').map((f) => f.code);
        ['ARM_NOT_LATCHING', 'STAB_NOT_3POS', 'NEEDS_LATCHING', 'ARM_COUNT', 'ARM_NOT_FIRST_AUX'].forEach((code) => assert.equal(codes.includes(code), false, code));
        registerCustomRadios([]);
    });

    test('no 3-position switch: saved without a stabilisation switch, a warning until the pilot puts a mode elsewhere', () => {
        const yml = radioYml('gx12', { SA: '2POS', SB: '2POS', SC: '2POS' }, { P1: 'with_detent' });
        const draft = applyRadioYaml(setRadioName(newDraft(), 'Small'), importRadioYaml(yml));
        const placed = ['SA', 'SB', 'SC', 'P1'].reduce((d, from) => addElement(d, { from, face: 'front', x: 0.5, y: 0.5 }).draft, draft);
        const { radios } = savedRadio(placed, [], 7);
        assert.deepEqual(radios[0].core, { ARM: 'SA', STAB: null, RTH: 'SB' });
        assert.deepEqual(normalizeCustomRadios(JSON.parse(JSON.stringify(radios))), radios);
        registerCustomRadios(radios);
        // the multirotor and boat proposals leave it out as well
        ['multirotor', 'other'].forEach((platform) => assert.equal(platformProfile(PROFILES['own-7'], platform, [BOX.ARM]).core.STAB, null));
        const model = (overrides, knobs = {}) => assignmentModel({ transmitter: 'own-7', overrides, knobs, ...FC_INPUT, board: 'gx12' });
        const ranges = (m) => m.view.ranges.map((r) => [r.id, r.channel, r.sw, r.start, r.end]);
        const warned = (m) => m.view.findings.some((f) => f.level === 'warn' && f.code === 'NO_STAB');
        const loaded = (m) => loadRadioModel({
            modelText: m.edgetx.yaml, radioText: yml, templateId: 'own-7', linkChannels: 12,
            fc: { ranges: m.view.fcRanges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] }, servoChannels: [], presets: [],
        });

        const plain = model({});
        assert.deepEqual([ranges(plain), warned(plain)], [[[BOX.ARM, 5, 'SA', 1500, 2100], [BOX.NAV_RTH, 6, 'SB', 1500, 2100]], true]);
        // ANGLE on SC Up: SC is then the stabilisation switch, CH6, and RTH moves to CH7 on the radio and the FC alike
        const angle = model({ SC: { 0: BOX.ANGLE } });
        assert.deepEqual([ranges(angle), warned(angle)], [[[BOX.ARM, 5, 'SA', 1500, 2100], [BOX.ANGLE, 6, 'SC', 900, 1500], [BOX.NAV_RTH, 7, 'SB', 1500, 2100]], false]);
        [plain, angle].forEach((m) => {
            assert.equal(m.edgetx.findings.concat(m.view.findings).some((f) => f.level === 'error'), false);
            const { state, templateId, skipped } = loaded(m);
            assert.deepEqual([state, templateId, skipped], ['done', 'own-7', []]);
        });
        assert.deepEqual([loaded(plain).overrides, loaded(angle).overrides], [{}, { SC: { 0: BOX.ANGLE } }]);
        // on a step of a knob it is as good
        assert.deepEqual([warned(model({}, { P1: { steps: [BOX.ANGLE, null, null] } })), warned(model({}, { P1: { steps: [BOX.BEEPER, null, null] } }))], [false, true]);
        registerCustomRadios([]);
    });
});

describe('radio.yml', () => {
    const SWITCHES = { SA: '2POS', SB: '3POS', SC: '3POS', SD: 'TOGGLE', SE: 'NONE', SF: 'GLOBAL' };
    const POTS = { P1: 'with_detent', P2: 'multipos_switch', P3: 'none', SL1: 'slider' };

    test('switches and pots by their EdgeTX names; NONE and other types left out', () => {
        const r = importRadioYaml(radioYml('tx16s', SWITCHES, POTS));
        assert.equal(r.ok, true);
        assert.equal(r.board, 'tx16s');
        assert.deepEqual(r.elements.map((e) => [e.name, e.type, e.source, e.edgetxType]), [
            ['SA', '2pos', 'SA', '2POS'], ['SB', '3pos', 'SB', '3POS'], ['SC', '3pos', 'SC', '3POS'], ['SD', 'momentary', 'SD', 'TOGGLE'],
            ['P1', 'pot', 'P1', 'with_detent'], ['P2', '6pos', 'P2', 'multipos_switch'], ['SL1', 'slider', 'SL1', 'slider'],
        ]);
        assert.deepEqual(importRadioYaml(''), { ok: false, code: 'UNREADABLE' });
        assert.deepEqual(importRadioYaml('semver: 2.12.6\r\n'), { ok: false, code: 'NO_BOARD' });
    });

    test('known board: schema checked (own entry, or the board of a built-in template)', () => {
        assert.deepEqual(boardSchema('gx12'), { modelBoard: 'gx12', checked: true, family: null });
        assert.deepEqual(boardSchema('TX16S'), { modelBoard: 'x10', checked: true, family: null });
        assert.deepEqual(boardSchema('t15pro'), { modelBoard: 't15pro', checked: true, family: null });
    });

    test('unknown board: a family proposed from the dropdown row, else none; saving needs one', () => {
        assert.deepEqual(boardSchema('zorro'), { modelBoard: null, checked: false, family: 'pocket' });   // radios.js family 128x64
        assert.deepEqual(boardSchema('x12s'), { modelBoard: null, checked: false, family: 'x10' });       // family x10
        assert.deepEqual(boardSchema('gx15'), { modelBoard: null, checked: false, family: 'x10' });       // own family, colour screen
        assert.deepEqual(boardSchema('acme9'), { modelBoard: null, checked: false, family: null });
        const draft = applyRadioYaml(sampleDraft(), importRadioYaml(radioYml('acme9', { SA: '2POS' })));
        assert.deepEqual(draftProblems(draft), [{ code: 'FAMILY', params: ['acme9'] }]);
        assert.deepEqual(draftProblems(setFamily(draft, 'pocket')), []);
    });

    test('read into a draft: placed elements of the same name take the file\'s source, the rest goes to the bar', () => {
        let d = sampleDraft();   // SA 2pos, SB-SD 3pos, SE momentary, S1 pot
        d = applyRadioYaml(d, importRadioYaml(radioYml('zorro', { SA: '2POS', SB: '3POS', SC: '3POS', SG: 'TOGGLE' }, { P1: 'with_detent' })));
        assert.deepEqual(d.edgetx, { board: 'zorro', semver: '2.12.6', family: 'pocket' });
        assert.deepEqual(d.elements.map((e) => [e.name, e.source]), [['SA', 'SA'], ['SB', 'SB'], ['SC', 'SC'], ['SD', null], ['SE', null], ['S1', null]]);
        assert.deepEqual(d.bar.map((b) => b.name), ['SG', 'P1']);
        // A switch the file does not have: not verified (no source the model file may name)
        const template = customRadioTemplate({ id: 'own-x', name: 'x', elements: d.elements, edgetx: d.edgetx });
        assert.equal(template.inventory.find((e) => e.name === 'SD').verified, false);
        assert.equal(template.inventory.find((e) => e.name === 'SA').verified, undefined);
        // From the bar onto the avatar; back to the bar when removed; the EdgeTX name of a switch stays
        d = addElement(d, { from: 'SG', face: 'top', x: 0.2, y: 0.5 }).draft;
        assert.deepEqual(d.bar.map((b) => b.name), ['P1']);
        assert.deepEqual(updateElement(d, 'SG', { name: 'Gear' }), { ok: false, code: 'FIXED', params: ['SG'] });
        assert.deepEqual(updateElement(d, 'SG', { type: '2pos' }), { ok: false, code: 'TYPE', params: ['2pos'] });
        assert.deepEqual(removeElement(d, 'SG').bar.map((b) => b.name), ['P1', 'SG']);
    });
});

// SA 2pos ARM, SB 3pos STAB, SC 3pos RTH, SD 3pos, SE momentary, S1 pot (no source: drawn, not assignable)
describe('the Custom model on a radio of the pilot\'s own', () => {
    test('channels and ranges as worked out by hand', () => {
        const { radios } = savedRadio(sampleDraft(), [], 11);
        registerCustomRadios(radios);
        const id = 'own-b';
        assert.equal(radioTemplateId(id), id);
        const overrides = { SD: { 0: BOX.NAV_POSHOLD }, SE: { 1: BOX.BEEPER } };
        const { view } = assignmentModel({ transmitter: id, overrides, ...FC_INPUT });
        assert.equal(view.hasErrors, false, JSON.stringify(view.findings));
        assert.deepEqual(view.rows.filter((r) => r.channel).map((r) => [r.sw, r.channel]), [['SA', 5], ['SB', 6], ['SC', 7], ['SD', 8], ['SE', 9]]);
        assert.deepEqual(view.fcRanges, [
            { id: BOX.ARM, auxChannelIndex: 0, range: { start: 1500, end: 2100 } },
            { id: BOX.ANGLE, auxChannelIndex: 1, range: { start: 900, end: 1250 } },
            { id: BOX.MANUAL, auxChannelIndex: 1, range: { start: 1750, end: 2100 } },
            { id: BOX.NAV_RTH, auxChannelIndex: 2, range: { start: 1750, end: 2100 } },
            { id: BOX.NAV_POSHOLD, auxChannelIndex: 3, range: { start: 900, end: 1250 } },
            { id: BOX.BEEPER, auxChannelIndex: 4, range: { start: 1500, end: 2100 } },
        ]);
        // The Servo Wizard's CH8: SD gives way, SE follows
        const reserved = assignmentModel({ transmitter: id, overrides, ...FC_INPUT, servoChannels: [8], reservedChannels: [8] }).view;
        assert.deepEqual(reserved.rows.filter((r) => r.channel).map((r) => [r.sw, r.channel]), [['SA', 5], ['SB', 6], ['SC', 7], ['SD', 9], ['SE', 10]]);
        registerCustomRadios([]);
    });

    test('without radio.yml: no model file, the table to set the radio up by hand', () => {
        const { radios } = savedRadio(sampleDraft(), [], 12);
        registerCustomRadios(radios);
        const { view, edgetx } = assignmentModel({ transmitter: 'own-c', overrides: { SD: { 0: BOX.NAV_POSHOLD } }, ...FC_INPUT });
        assert.equal(edgetx.noFile, true);
        assert.equal(edgetx.ok, false);
        assert.deepEqual(transcribeRows(TEMPLATES['own-c'], view), [
            { sw: 'SA', channel: 5, type: '2pos', positions: [{ label: 'Up', text: '', start: 900, end: 1500 }, { label: 'Down', text: 'ARM', start: 1500, end: 2100 }] },
            { sw: 'SB', channel: 6, type: '3pos', positions: [{ label: 'Up', text: 'ANGLE', start: 900, end: 1250 }, { label: 'Mid', text: 'ACRO', start: 1250, end: 1750 }, { label: 'Down', text: 'MANUAL', start: 1750, end: 2100 }] },
            { sw: 'SC', channel: 7, type: '3pos', positions: [{ label: 'Up', text: '', start: 900, end: 1250 }, { label: 'Mid', text: '', start: 1250, end: 1750 }, { label: 'Down', text: 'NAV RTH', start: 1750, end: 2100 }] },
            { sw: 'SD', channel: 8, type: '3pos', positions: [{ label: 'Up', text: 'NAV POSHOLD', start: 900, end: 1250 }, { label: 'Mid', text: '', start: 1250, end: 1750 }, { label: 'Down', text: '', start: 1750, end: 2100 }] },
        ]);
        assert.equal(TEMPLATE_RADIO_BOARDS['own-c'], undefined);   // no card fits it
        assert.equal(radioModelBoard('own-c'), null);
        registerCustomRadios([]);
    });
});

describe('ARM on a radio of the pilot\'s own without a model file', () => {
    test('a position of a 6-position element is refused, for the flight controller as well; a switch still works', () => {
        const draft = addElement(sampleDraft(), { type: '6pos', face: 'front', x: 0.5, y: 0.5 }).draft;
        const model = (overrides) => {
            const { view, edgetx } = assignmentModel({ transmitter: 'own-c', overrides, ...FC_INPUT });
            const plan = planApply({ view, knownIds: Object.values(BOX), auxChannelCount: 12, slotCount: 40 });
            return { noFile: edgetx.noFile, apply: plan.ok, errors: view.findings.filter((f) => f.level === 'error').map((f) => [f.code, f.text]) };
        };
        const refused = [['ARM_NO_MODEL_FILE', 'ARM on 6POS needs the arm lock of the model file, and this radio has no model file. Put ARM on a 2- or 3-position switch that stays in place']];
        registerCustomRadios(savedRadio(draft, [], 12).radios);
        for (let pos = 0; pos < 6; pos++) {
            assert.deepEqual(model({ SA: { 1: null }, '6POS': { [pos]: BOX.ARM } }), { noFile: true, apply: false, errors: refused }, String(pos));
        }
        assert.deepEqual(model({}), { noFile: true, apply: true, errors: [] });
        assert.deepEqual(model({ SA: { 1: null }, SD: { 2: BOX.ARM } }), { noFile: true, apply: true, errors: [] });
        assert.deepEqual(model({ '6POS': { 2: BOX.BEEPER } }), { noFile: true, apply: true, errors: [] });
        registerCustomRadios([]);
    });
    test('an Ethos row has no EdgeTX file either, but its own model with the arm lock: not refused', () => {
        const ethos = { ...TEMPLATES.horus, noModelFile: true, ethos: true };
        const codes = (template) => validateStage(template, PROFILES.horus, CUSTOM_STAGE, { SF: { 1: null }, '6POS': { 2: BOX.ARM } }).filter((f) => f.level === 'error').map((f) => f.code);
        assert.deepEqual([codes(ethos), codes({ ...ethos, ethos: false })], [[], ['ARM_NO_MODEL_FILE']]);
    });
});

describe('model file with the schema of the board', () => {
    const withFile = (board, family = null) => {
        let d = sampleDraft();
        d = applyRadioYaml(d, importRadioYaml(radioYml(board, { SA: '2POS', SB: '3POS', SC: '3POS', SD: '3POS', SE: 'TOGGLE' }, { P1: 'with_detent' })));
        d = addElement(d, { from: 'P1', face: 'front', x: 0.6, y: 0.1 }).draft;
        return family ? setFamily(d, family) : d;
    };

    test('known board tx16s: x10 schema, free file name, 15 characters, the switches by their EdgeTX names', () => {
        const { radios } = savedRadio(withFile('tx16s'), [], 20);
        registerCustomRadios(radios);
        const id = 'own-k';
        assert.deepEqual(TEMPLATE_RADIO_BOARDS[id], ['tx16s']);
        assert.equal(radioModelBoard(id), 'tx16s');
        assert.equal(TEMPLATES[id].edgetxBoard, 'x10');
        const { edgetx } = assignmentModel({ transmitter: id, overrides: { SD: { 0: BOX.NAV_POSHOLD } }, ...FC_INPUT, modelName: 'ABCDEFGHIJKLMNOPQ', board: radioModelBoard(id) });
        assert.equal(edgetx.path, 'MODELS/model1.yml');
        assert.equal(edgetx.modelName, 'ABCDEFGHIJKLMNO');
        assert.equal(edgetx.findings.some((f) => f.code === 'SCHEMA_UNCHECKED'), false);
        assert.match(edgetx.yaml, /destCh: 4\r\n {3}srcRaw: "SA"/);
        assert.match(edgetx.yaml, /destCh: 7\r\n {3}srcRaw: "SD"/);
        assert.doesNotMatch(edgetx.yaml, /srcRaw: "SE"/);   // no mode on SE: no channel
        // The SD card check: the radio of the board passes, another board is refused
        const used = ['SA', 'SB', 'SC', 'SD'];
        const yml = radioYml('tx16s', { SA: '2POS', SB: '3POS', SC: '3POS', SD: '3POS', SE: 'TOGGLE' });
        assert.equal(compareRadioWithTemplate(TEMPLATES[id], parseRadioYaml(yml), { usedSwitches: used }).blocked, false);
        assert.equal(compareRadioWithTemplate(TEMPLATES[id], parseRadioYaml(yml.replace('board: tx16s', 'board: x10')), { usedSwitches: used }).blocked, true);
        assert.equal(cardFits('tx16s', id), true);
        assert.equal(cardFits('x10', id), false);
        assert.equal(cardFits('acme9', ANY_BOARD), true);
        registerCustomRadios([]);
    });

    test('unknown board zorro, family 128x64: slot file, 10 characters, warning "schema not checked"; the pot by its source', () => {
        const { radios } = savedRadio(withFile('zorro', 'pocket'), [], 21);
        registerCustomRadios(radios);
        const id = 'own-l';
        assert.equal(TEMPLATES[id].edgetxBoard, 'pocket');
        const { view, edgetx } = assignmentModel({
            transmitter: id, overrides: {}, knobs: { P1: { channel: 9 } }, ...FC_INPUT, servoChannels: [9], modelName: 'ABCDEFGHIJKL', board: radioModelBoard(id),
        });
        assert.equal(edgetx.path, 'MODELS/model00.yml');
        assert.equal(edgetx.modelName, 'ABCDEFGHIJ');
        assert.deepEqual(edgetx.findings.find((f) => f.code === 'SCHEMA_UNCHECKED').i18n.params, ['zorro', 'pocket']);
        assert.equal(edgetx.ok, true, JSON.stringify(edgetx.findings.filter((f) => f.level === 'error')));
        assert.match(edgetx.yaml, /destCh: 8\r\n {3}srcRaw: "P1"/);
        assert.deepEqual(view.knobs.map((k) => [k.sw, k.channel]), [['P1', 9]]);
        registerCustomRadios([]);
    });
});

describe('stores', () => {
    test('nothing or garbage in the store: no radios; broken entries left out, those of a newer format kept untouched', () => {
        assert.deepEqual(normalizeCustomRadios(null), []);
        assert.deepEqual(normalizeCustomRadios({ radios: [] }), []);
        const { radios } = savedRadio(sampleDraft('A'), [], 30);
        const newer = { formatVersion: 2, id: 'own-zz', name: 'From a newer configurator' };
        const stored = [...JSON.parse(JSON.stringify(radios)), { id: 'horus', name: 'B', elements: [] }, { ...radios[0], id: 'own-x1' }, newer];
        assert.deepEqual(normalizeCustomRadios(stored).map((r) => r.id), ['own-u']);   // the copy of the name A left out
        assert.deepEqual(customRadioStoreValue(normalizeCustomRadios(stored), stored).map((r) => r.id), ['own-u', 'own-zz']);
        // An entry whose core is not possible is left out (it would be no template)
        const broken = { ...radios[0], elements: radios[0].elements.filter((e) => e.type !== '2pos' && e.type !== '3pos') };
        assert.deepEqual(normalizeCustomRadios([broken]), []);
    });

    test('stored entries load, those of a radio of the pilot\'s own with it', () => {
        const oldModels = { horus: [{ name: 'Old', overrides: { SC: { 0: BOX.NAV_POSHOLD } }, knobs: {} }] };
        const oldKnobs = { horus: { S1: { steps: [BOX.BEEPER, null] } } };
        const oldSetup = { overrides: { horus: { SC: { 0: BOX.NAV_POSHOLD } } }, names: { horus: 'Old' }, saved: { horus: 'Old' } };
        const before = [normalizeCustomModels(oldModels), normalizeKnobs(oldKnobs), normalizeWizardSetup(oldSetup)];
        const { radios } = savedRadio(sampleDraft(), [], 40);
        registerCustomRadios(radios);
        const id = 'own-14';
        const models = normalizeCustomModels({ ...oldModels, [id]: [{ name: 'Mine', overrides: { SD: { 0: BOX.NAV_POSHOLD } }, knobs: {} }] });
        assert.deepEqual(models.horus, before[0].horus);
        assert.deepEqual(models[id], [{ name: 'Mine', overrides: { SD: { 0: BOX.NAV_POSHOLD } }, knobs: {} }]);
        assert.deepEqual(normalizeKnobs(oldKnobs).horus, before[1].horus);
        assert.deepEqual(normalizeWizardSetup(oldSetup).overrides.horus, before[2].overrides.horus);
        assert.deepEqual(normalizeWizardState({ enabled: true, transmitter: id }).transmitter, id);
        assert.equal(normalizeWizardState({ transmitter: 'own-gone' }).transmitter, 'horus');
        assert.equal(radioById(id).label, 'Trainer');
        // Unregistered again (removed): its models stay in the store untouched, the state falls back
        registerCustomRadios([]);
        assert.equal(isCustomRadio(id), false);
        assert.equal(TEMPLATES[id], undefined);
        assert.deepEqual(customStoreValue(normalizeCustomModels(models), models)[id], models[id]);
        assert.equal(normalizeWizardState({ transmitter: id }).transmitter, 'horus');
        assert.deepEqual(Object.keys(TEMPLATES), ['horus', 'gx12', 'pocket', 'tx16smk3', 'tx15', 't15', 'boxer']);
    });

    test('the element names a store may hold', () => {
        assert.equal(elementNameProblem('SA', []), null);
        assert.deepEqual(elementNameProblem('SA', ['SA']), { code: 'TAKEN', params: ['SA'] });
    });

    test('one check for the names of models, radios and elements, one set of texts', () => {
        assert.deepEqual(nameProblem('', 6), { code: 'EMPTY', params: [] });
        assert.deepEqual(nameProblem('ABCDEFG', 6), { code: 'TOO_LONG', params: ['6'] });
        assert.equal(nameProblem('ABCDEF', 6), null);
        assert.deepEqual(nameProblem('A/B:', 6), { code: 'CHARS', params: ['/ :'] });
        assert.equal(nameProblem('A/B:', 6, false), null);
        // an element: trimmed, at most 6 characters, EdgeTX characters only
        assert.deepEqual(elementNameProblem('   '), { code: 'EMPTY', params: [] });
        assert.deepEqual(elementNameProblem(' SWITCH7 '), { code: 'TOO_LONG', params: ['6'] });
        assert.deepEqual(elementNameProblem('S/1'), { code: 'CHARS', params: ['/'] });
        // a radio: white space cleaned, at most 32 characters, any characters (it stays in the Configurator)
        assert.deepEqual(radioNameProblem('  '), { code: 'EMPTY', params: [] });
        assert.deepEqual(radioNameProblem('x'.repeat(33)), { code: 'TOO_LONG', params: ['32'] });
        assert.equal(radioNameProblem('My  Radio / 2'), null);
        const messages = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
        NAME_PROBLEMS.forEach((code) => assert.ok(messages[`auxiliaryRadioWizardName_${code}`], code));
        ['TAKEN', 'FIXED', 'TYPE', 'GONE'].forEach((code) => assert.ok(messages[`auxiliaryRadioWizardRadioElement_${code}`], code));
    });
});

describe('no presets on a radio of the pilot\'s own', () => {
    test('the Model dropdown offers Custom and its saved Custom models; there is no preset model for it', () => {
        const { radios } = savedRadio(sampleDraft(), [], 50);
        registerCustomRadios(radios);
        const id = 'own-1e';
        const state = { transmitter: id, model: 'assignment', setup: normalizeWizardSetup(null), knobs: normalizeKnobs(null), customs: normalizeCustomModels(null) };
        // js/radioWizardCustom.js offers the presets for every template; the tab keeps group "custom" only for these radios
        assert.deepEqual(modelChoices(state).choices.filter((c) => c.group === 'custom').map((c) => c.value), ['assignment']);
        const preset = generatePresetModel({ template: TEMPLATES[id], preset: 'maidenTuning' });
        assert.equal(preset.yaml, null);
        assert.deepEqual(preset.findings.map((f) => f.code), ['NO_PRESET_SUPPORT']);
        registerCustomRadios([]);
    });

    test('loading the radio\'s own model from its card: the radio of the pilot\'s own, never a preset; the Custom model as it was', () => {
        let d = sampleDraft();
        d = applyRadioYaml(d, importRadioYaml(radioYml('tx16s', { SA: '2POS', SB: '3POS', SC: '3POS', SD: '3POS', SE: 'TOGGLE' })));
        const { radios } = savedRadio(d, [], 60);
        registerCustomRadios(radios);
        const id = 'own-1o';
        const overrides = { SD: { 0: BOX.NAV_POSHOLD } };
        const { view, edgetx } = assignmentModel({ transmitter: id, overrides, ...FC_INPUT, modelName: 'Loaded', board: radioModelBoard(id) });
        assert.equal(edgetx.ok, true, JSON.stringify(edgetx.findings.filter((f) => f.level === 'error')));
        let presetAsked = false;
        const result = loadRadioModel({
            modelText: edgetx.yaml, radioText: radioYml('tx16s', { SA: '2POS', SB: '3POS', SC: '3POS', SD: '3POS', SE: 'TOGGLE' }),
            fc: { ranges: view.fcRanges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] }, linkChannels: 12, servoChannels: [],
            presets: [{ preset: 'maidenTuning', wizard: () => { presetAsked = true; return null; } }],
            templateId: id,
        });
        assert.equal(result.state, 'done', JSON.stringify(result));
        assert.equal(result.templateId, id);   // tx16s is also a board of the built-in Horus template
        assert.equal(result.model, 'assignment');
        assert.equal(presetAsked, false);
        assert.deepEqual(result.overrides, overrides);
        const state = { transmitter: id, model: 'assignment', setup: normalizeWizardSetup(null), knobs: normalizeKnobs(null), customs: normalizeCustomModels(null) };
        const next = applyLoaded(state, result, 'tx16s');
        assert.deepEqual(next.setup.overrides[id], overrides);
        assert.equal(next.setup.names[id], 'Loaded');
        assert.equal(next.transmitter, id);
        assert.equal(applyLoaded({ ...state, transmitter: 'horus' }, result, 'tx16s'), null);
        // Without the preference the first template of the board is taken
        const plain = loadRadioModel({
            modelText: edgetx.yaml, radioText: radioYml('tx16s', { SA: '2POS', SB: '3POS', SC: '3POS', SD: '3POS', SE: 'TOGGLE' }),
            fc: { ranges: view.fcRanges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] }, linkChannels: 12, servoChannels: [], presets: [],
        });
        assert.notEqual(plain.templateId, id);
        registerCustomRadios([]);
    });
});
