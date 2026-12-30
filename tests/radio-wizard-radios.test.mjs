#!/usr/bin/env node
/**
 * Modes & Radio Wizard:
 *   - transmitter dropdown (js/radioSetup/radios.js): 46 EdgeTX radios (45 of v2.12.5, the NexRadio 14 of 3.0), lookups by board and id,
 *     template rows only where the SD card check accepts every board of the row;
 *   - stored state: any dropdown row kept, fold-out parts and model choice normalized;
 *   - avatar: position dots three times, symbols twice their first size, click targets, read-only view;
 *   - preset models: which switch feeds which channel (js/radioWizardPreset.js).
 *
 * Expected values written by hand, never computed with the code under test:
 *   ids and order: maker, then name; the X10 row has the id 'horus';
 *   boards of the template rows from js/radioSetup/radioSd.js TEMPLATE_RADIO_BOARDS
 *   (horus: x10, x10express, tx16s; gx12; pocket).
 *   Dot sizes: old r 2.4 (toggle) and 3 (6POS ring) times 3 = 7.2 and 9.
 *   Symbols twice their first size: body r 17 -> 34, button 32 -> 64 wide, 6POS body
 *   r 12 -> 24, button of a block 20 -> 40 wide. 6POS ring: 24 + 9 = 33 around the middle.
 *   Horus front: 1 unit = 7, housing at x 300, y 0 at 100.5. SA (13.6 | 11.8) -> (395.2 | 183.1),
 *   SB (20.8 | 10.2) -> (445.6 | 171.9): 51.63 apart, two bodies and 3 gap need 71, so both move
 *   9.68 away from each other: SA (385.75 | 185.2), SB (455.05 | 169.8).
 *   Horus SE (shoulder, 12 | 5.25) keeps its place (384 | 221.15); dots 15 right, step 15.4.
 *   GX12 front: antennas 19.6 up, y 0 at 157.2; buttons (58.2) at y 564.6; x 35.4/39.9/44.4 -> 547.8/
 *   579.3/610.8, 44 apart around the middle one: 535.3/579.3/623.3, the other three mirrored.
 *   Horus maidenTuning preset (js/radioSetup/presets.js PRESET_DEFS): CH5 SF; CH6 SA Mid/Down, SD Down;
 *   CH7 SE Up, SD Down; CH8 SC Up/Down, SG Up. GX12 flightNav: CH5 SF; CH6 SB, SC, SE; CH7 SE;
 *   CH8 front buttons SW1-SW3 (group GR1); CH9 SH, SG.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { RADIOS, DEFAULT_RADIO_ID, radioById, radioForBoard, radioTemplateId, TEMPLATES, PRESETS } from '../js/radioSetup/index.js';
import { TEMPLATE_RADIO_BOARDS } from '../js/radioSetup/radioSd.js';
import {
    normalizeWizardState, normalizeWizardExpanded, modeListShown, RADIO_WIZARD_EXPANDABLE,
    normalizeWizardModel, wizardModelPreset, RADIO_WIZARD_MODELS,
} from '../js/radioWizard.js';
import { buildAvatarModel } from '../js/radioAvatar.js';
import { renderAvatarSvg, avatarGeometry, dotCentres, DOT_R, SIX_DOT_R, SWITCH_R, BUTTON_HALF, SIX_BODY_R, BLOCK_HALF } from '../js/radioAvatarSvg.js';
import { buildWizardView, presetExport } from '../js/radioWizardPanel.js';
import { presetElementName, presetSwitchChannels, presetUsedSwitches, presetAvatarView } from '../js/radioWizardPreset.js';

const TEXTS = { title: 'avatar', free: 'free', locked: 'locked', notMixed: 'no channel', unverified: 'not verified', unplaced: (list) => `Not drawn: ${list}` };
const model = (transmitter, stage = 'mission', options) => buildAvatarModel(buildWizardView({ transmitter, stage }), options);
const count = (text, needle) => text.split(needle).length - 1;

describe('transmitter dropdown (radios.js)', () => {
    const IDS = [
        'n14',
        'f16',
        'el18', 'nv14', 'pa01', 'pl18', 'pl18ev', 'pl18u', 'st16',
        'horus', 'x12s', 'xlites', 'x7', 'x9lite', 'x9lites', 'x9d', 'x9d+2019', 'x9e',
        'v12', 'v14', 'v15', 'v16',
        'c14',
        'bumblebee', 'tpro', 'tpros', 'tprov2', 't12', 't12max', 't14', 't15', 't15pro', 't15h7', 't16', 't18h7', 't20', 't22',
        'boxer', 'gx12', 'gx15', 'pocket', 'tx12', 'tx15', 'tx15-3pos', 'tx16s', 'tx16smk3', 'zorro',
    ];

    test('47 rows in the order of maker and name, ids unique', () => {
        assert.equal(RADIOS.length, 47);
        assert.deepEqual(RADIOS.map((r) => r.id), IDS);
        assert.equal(new Set(IDS).size, 47);
    });

    test('sorted by maker, then name (case-insensitive)', () => {
        for (let i = 1; i < RADIOS.length; i++) {
            const a = RADIOS[i - 1];
            const b = RADIOS[i];
            const key = (r) => [r.maker.toUpperCase(), r.label.toUpperCase()];
            const [am, al] = key(a);
            const [bm, bl] = key(b);
            assert.ok(am < bm || (am === bm && al < bl), `${a.id} before ${b.id}`);
            assert.ok(a.label.startsWith(a.maker), a.id);
        }
    });

    test('every board in one row only, a row with other switches fitted (variantOf) aside; surface and four-switch radios and cockpit controls left out', () => {
        const boards = RADIOS.filter((r) => !r.variantOf).flatMap((r) => r.variants.map((v) => v.board));
        assert.equal(boards.length, 53);
        assert.equal(new Set(boards).size, 53);
        assert.deepEqual(RADIOS.filter((r) => r.variantOf).map((r) => [r.id, r.variantOf, r.variants.map((v) => v.board)]), [['tx15-3pos', 'tx15', ['tx15']]]);
        assert.equal(radioForBoard('tx15').id, 'tx15');
        ['mt12', 'nb4p', 'commando8', 'lr3pro', 't8', 'tlite', 'tlitef4', 'xlite', 'h17'].forEach((b) => {
            assert.equal(boards.includes(b), false, b);
            assert.equal(radioForBoard(b), null, b);
        });
    });

    test('variants of the grouped rows', () => {
        const variants = (id) => radioById(id).variants.map((v) => v.board);
        assert.deepEqual(variants('horus'), ['x10', 'x10express']);
        assert.deepEqual(variants('x7'), ['x7access', 'x7']);
        assert.deepEqual(variants('x9d'), ['x9d+', 'x9d']);
        assert.deepEqual(variants('t16'), ['t16', 't18']);
        assert.deepEqual(variants('t20'), ['t20', 't20v2']);
        assert.deepEqual(variants('tx12'), ['tx12mk2', 'tx12']);
        assert.deepEqual(variants('v14'), ['v14', 'v14lcd']);
    });

    test('labels are English product names (no note text)', () => {
        assert.equal(radioById('x9e').label, 'FrSky Taranis X9E');
        RADIOS.forEach((r) => r.variants.forEach((v) => assert.doesNotMatch(v.label, /auch|Build/, r.id)));
    });

    test('template rows: X10 and TX16S on the Horus template, GX12, Pocket, TX16S Mk III, TX15, the three T15, Boxer; nothing else', () => {
        const withTemplate = RADIOS.filter((r) => r.template).map((r) => [r.id, r.template]).sort();
        assert.deepEqual(withTemplate, [['boxer', 'boxer'], ['gx12', 'gx12'], ['horus', 'horus'], ['pocket', 'pocket'], ['t15', 't15'], ['t15h7', 't15'],
            ['t15pro', 't15'], ['tx15', 'tx15'], ['tx16s', 'horus'], ['tx16smk3', 'tx16smk3']]);
        assert.equal(DEFAULT_RADIO_ID, 'horus');
    });

    test('a template row only where the SD card check accepts every one of its boards', () => {
        RADIOS.filter((r) => r.template).forEach((r) => {
            assert.ok(TEMPLATES[r.template], r.id);
            r.variants.forEach((v) => assert.ok(TEMPLATE_RADIO_BOARDS[r.template].includes(v.board), `${r.id} ${v.board}`));
        });
        // and every board a template accepts has a row with that template
        Object.keys(TEMPLATE_RADIO_BOARDS).forEach((t) => TEMPLATE_RADIO_BOARDS[t].forEach((board) => {
            assert.equal(radioForBoard(board).template, t, board);
        }));
    });

    test('lookup by board as radio.yml names it: case and blanks ignored, unknown -> null', () => {
        assert.equal(radioForBoard('x10express').id, 'horus');
        assert.equal(radioForBoard('X9D+').id, 'x9d');
        assert.equal(radioForBoard(' tx12mk2 ').id, 'tx12');
        assert.equal(radioForBoard('x9d+2019').id, 'x9d+2019');
        assert.equal(radioForBoard(''), null);
        assert.equal(radioForBoard(undefined), null);
        assert.equal(radioForBoard('taranis'), null);
    });

    test('template of a row: id lookup, null without template or for an unknown id', () => {
        assert.equal(radioTemplateId('horus'), 'horus');
        assert.equal(radioTemplateId('tx16s'), 'horus');
        assert.equal(radioTemplateId('gx12'), 'gx12');
        assert.equal(radioTemplateId('boxer'), 'boxer');
        assert.equal(radioTemplateId('t15h7'), 't15');
        assert.equal(radioTemplateId('x9d'), null);
        assert.equal(radioTemplateId('x10'), null);    // board, not a row id
        assert.equal(radioById('nope'), null);
    });

    test('data frozen', () => {
        assert.ok(Object.isFrozen(RADIOS) && Object.isFrozen(RADIOS[0]) && Object.isFrozen(RADIOS[0].variants[0]));
    });
});

describe('stored wizard state', () => {
    test('any dropdown row is kept, also without template; others fall back to the X10 row', () => {
        assert.equal(normalizeWizardState({ transmitter: 'tx16s' }).transmitter, 'tx16s');
        assert.equal(normalizeWizardState({ transmitter: 'boxer' }).transmitter, 'boxer');
        assert.equal(normalizeWizardState({ transmitter: 'xlite' }).transmitter, 'horus');   // four-switch radio
        assert.equal(normalizeWizardState({ transmitter: 'x10' }).transmitter, 'horus');     // board id
        assert.equal(normalizeWizardState({ transmitter: 'h17' }).transmitter, 'horus');     // not in the list
    });

    test('fold-out parts: all folded by default, only an explicit true unfolds, unknown keys dropped', () => {
        assert.deepEqual(RADIO_WIZARD_EXPANDABLE, ['assignment', 'modes']);
        const folded = { assignment: false, modes: false };
        assert.deepEqual(normalizeWizardExpanded(undefined), folded);
        assert.deepEqual(normalizeWizardExpanded('garbage'), folded);
        // Keys of earlier versions in the store fall away
        assert.deepEqual(normalizeWizardExpanded({ assignment: true, edgetx: 'yes', ranges: 1, findings: true, modes: 'yes' }),
            { ...folded, assignment: true });
    });

    test('list of modes with its Save bar: as ever without the wizard, with it only unfolded', () => {
        assert.equal(modeListShown(false, { assignment: false, modes: false }), true);
        assert.equal(modeListShown(false, { modes: true }), true);
        assert.equal(modeListShown(true, { assignment: true, modes: false }), false);
        assert.equal(modeListShown(true, { modes: true }), true);
    });

    test('model choice: own assignment by default, presets as js/radioSetup/presets.js names them', () => {
        assert.deepEqual(RADIO_WIZARD_MODELS, ['assignment', 'maidenTuning', 'flightNav']);
        assert.deepEqual(RADIO_WIZARD_MODELS.slice(1), [...PRESETS]);
        assert.equal(normalizeWizardModel(undefined), 'assignment');
        assert.equal(normalizeWizardModel('mission'), 'assignment');
        assert.equal(normalizeWizardModel('flightNav'), 'flightNav');
        assert.equal(wizardModelPreset('assignment'), null);
        assert.equal(wizardModelPreset('bogus'), null);
        assert.equal(wizardModelPreset('maidenTuning'), 'maidenTuning');
    });
});

describe('avatar: position dots three times the old size', () => {
    test('radii 7.2 (toggle switches, buttons) and 9 (6-position ring)', () => {
        assert.equal(DOT_R, 7.2);
        assert.equal(SIX_DOT_R, 9);
        const m = model('horus');
        const front = renderAvatarSvg(m, 'front', TEXTS);
        const top = renderAvatarSvg(m, 'top', TEXTS);
        assert.equal(count(front, 'r="7.2"'), 12);           // SA-SD, 3 each
        assert.equal(count(front, 'r="9"'), 6);              // 6POS
        assert.equal(count(top, 'r="7.2"'), 3 + 2 + 3 + 2);  // SE SF SG SH
        assert.equal(count(front, 'r="2.4"') + count(front, 'r="3"'), 0);
    });

    test('symbols twice their first size: 34, 64, 24, 40', () => {
        assert.deepEqual([SWITCH_R, 2 * BUTTON_HALF, SIX_BODY_R, 2 * BLOCK_HALF], [34, 64, 24, 40]);
        const front = renderAvatarSvg(model('horus'), 'front', TEXTS);
        const top = renderAvatarSvg(model('horus'), 'top', TEXTS);
        const bodies = (svg) => [...svg.matchAll(/class="radio-avatar-body-sw"[^>]*? (?:r|width)="([\d.]+)"/g)].map((m) => Number(m[1]));
        assert.deepEqual(bodies(front), [34, 34, 34, 34, 24]);      // SA-SD, 6POS
        assert.deepEqual(bodies(top), [34, 34, 34, 64]);            // SE SF SG, button SH
        const gx12 = renderAvatarSvg(model('gx12'), 'front', TEXTS);
        assert.equal(count(gx12, 'width="40" height="40"'), 6);
    });

    test('Horus SA/SB, SE, 6POS ring and GX12 buttons at the hand-computed places', () => {
        const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 0.2, `${label}: ${actual} != ${expected}`);
        const front = avatarGeometry(model('horus'), 'front').symbols;
        near(front.SA.x, 385.75, 'SA x');
        near(front.SA.y, 185.2, 'SA y');
        near(front.SB.x, 455.05, 'SB x');
        near(front.SB.y, 169.8, 'SB y');
        assert.deepEqual([front.SA.linked, front.SB.linked], [false, false]);   // both still cover their switch
        const top = renderAvatarSvg(model('horus'), 'top', TEXTS);
        assert.match(top, /data-sw="SE" data-pos="0" cx="399" cy="205.8" r="7.2"/);
        assert.match(top, /data-sw="SE" data-pos="1" cx="399" cy="221.2" r="7.2"/);
        assert.match(top, /data-sw="SE" data-pos="2" cx="399" cy="236.6" r="7.2"/);
        const six = dotCentres({ type: '6pos', positions: ['1', '2', '3', '4', '5', '6'] }, 650, 200);
        near(six[0].x, 621.42, '6POS position 1, -150 deg');        // 650 - 33 * cos 30
        near(six[0].y, 183.5, '6POS position 1, -150 deg');         // 200 - 33 * sin 30
        near(six[1].x, 650, '6POS position 2, -90 deg');
        near(six[1].y, 167, '6POS position 2, -90 deg');
        const { buttons } = avatarGeometry(model('gx12'), 'front').symbols.GR1;
        [535.3, 579.3, 623.3, 676.7, 720.7, 764.7].forEach((x, i) => {
            near(buttons[i][0], x, `GR1 button ${i + 1} x`);
            near(buttons[i][1], 564.6, `GR1 button ${i + 1} y`);
        });
    });

    test('no dot is locked (the core is only filled in), as the rows', () => {
        const front = renderAvatarSvg(model('horus'), 'front', TEXTS);
        assert.equal(count(front, 'class="radio-avatar-dot locked"'), 0);
        assert.equal(count(front, 'class="radio-avatar-dot"'), 18);
        assert.match(front, /class="radio-avatar-dot" data-sw="SD" data-pos="2"/);
    });
});

describe('avatar of a preset model: channels per switch', () => {
    test('a preset is as clickable as the own assignment; no core lock', () => {
        const m = model('horus', 'mission', { readOnly: true });
        assert.equal(m.readOnly, true);
        const front = renderAvatarSvg(m, 'front', TEXTS);
        assert.equal(front, renderAvatarSvg(model('horus'), 'front', TEXTS));
        assert.equal(count(front, 'class="radio-avatar-row locked"'), 0);
        assert.equal(count(front, 'class="radio-avatar-row"'), 3 * 4 + 6);
    });

    test('preset element names: switch position, custom function buttons as their group', () => {
        assert.equal(presetElementName(TEMPLATES.horus, 'SA1'), 'SA');
        assert.equal(presetElementName(TEMPLATES.horus, 'SD2'), 'SD');
        assert.equal(presetElementName(TEMPLATES.gx12, 'SW12'), 'GR1');
        assert.equal(presetElementName(TEMPLATES.gx12, 'SW32'), 'GR1');
        assert.equal(presetElementName(TEMPLATES.horus, 'SW12'), null);   // Horus has no function buttons
        assert.equal(presetElementName(TEMPLATES.horus, 'ZZ1'), null);
    });

    test('switch -> channels from direct sources and line conditions (hand-built channels)', () => {
        const channels = [
            { channel: 5, source: 'SF', lines: [] },
            { channel: 6, source: null, lines: [{ when: ['SA1'] }, { when: ['SA2'] }, { when: ['SD2'] }] },
            { channel: 7, source: null, lines: [{ when: ['SE0'] }, { when: ['SD2'] }] },
            { channel: 8, source: null, lines: [{ when: ['SC0'] }, { when: ['SC0', 'SG0'] }, { when: ['XX1'] }] },
        ];
        assert.deepEqual(presetSwitchChannels('horus', channels), { SF: [5], SA: [6], SD: [6, 7], SE: [7], SC: [8], SG: [8] });
        assert.deepEqual(presetUsedSwitches('horus', channels), ['SA', 'SC', 'SD', 'SE', 'SF', 'SG']);
        assert.deepEqual(presetSwitchChannels('horus', []), {});
        assert.deepEqual(presetSwitchChannels('horus', undefined), {});
    });

    test('real presets: Horus Maiden & Tuning, GX12 Flight & Navigation', () => {
        const horus = presetExport({ transmitter: 'horus', preset: 'maidenTuning' });
        assert.equal(horus.ok, true);
        // RTH and POSHOLD (SD) and LAUNCH (SE) on the mode channel CH6, TUNE on CH7, which SD Up keeps neutral
        assert.deepEqual(presetSwitchChannels('horus', horus.channels), { SF: [5], SA: [6], SD: [6, 7], SE: [6], SC: [7], SG: [7] });
        const gx12 = presetExport({ transmitter: 'gx12', preset: 'flightNav' });
        assert.equal(gx12.ok, true);
        // SC: POSHOLD, WP and ANGLE on CH6, CRUISE on CH7 (FUNC); CH8 the OSD layouts on the slider S1, no
        // switch. ARM on the button pair SA + SG (CH5), MISSION CHANGE on SD (CH7), SF free
        assert.deepEqual(presetSwitchChannels('gx12', gx12.channels),
            { SA: [5], SG: [5], SB: [6], SC: [6, 7], SE: [6], SH: [7], SD: [7] });
    });

    test('avatar view: rows get the preset channels, by channel, unused switches last without channel', () => {
        const preset = presetExport({ transmitter: 'horus', preset: 'maidenTuning' });
        const view = presetAvatarView(buildWizardView({ transmitter: 'horus', stage: 'proving' }), preset.channels);
        assert.deepEqual(view.rows.map((r) => [r.sw, r.channel, r.channels]), [
            ['SF', 5, [5]], ['SA', 6, [6]], ['SD', 6, [6, 7]], ['SE', 6, [6]], ['SC', 7, [7]], ['SG', 7, [7]],
            ['SB', null, []], ['SH', null, []], ['6POS', null, []],
        ]);
        const top = renderAvatarSvg(buildAvatarModel(view, { readOnly: true }), 'front', TEXTS);
        assert.match(top, />SD → CH6(, | \+ |\/)CH7</);
        assert.match(top, />SA → CH6</);
    });
});
