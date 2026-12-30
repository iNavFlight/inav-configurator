#!/usr/bin/env node
/**
 * Beta transmitters of the Modes & Radio Wizard: RadioMaster TX16S Mark III, TX15, Boxer, Jumper T15 / T15 Pro /
 * T15-H7. Board files, SD card check, the failure cases and the way back from the card.
 *
 * Expected values by hand from EdgeTX v2.12.6:
 *   - Function buttons SW1-SW6 of a new model: 2POS, group 1 always on, SW1 START_ON, the others START_OFF
 *     (model_init.cpp:105-131); colours only where the schema has them: tx16smk3 :913-925, tx15 :912, t15pro, t15h7;
 *     the plain t15 has none (yaml_datastructs_t15.cpp:896-903). cfsGroupOn group 1 = 1.
 *   - Switch values: 2POS and TOGGLE -1024/+1024, 3POS -1024/0/+1024, NONE 0 (mixer.cpp:335-345, 449-451). A
 *     3-position type on a switch the model reads as two positions sends 0 = 1500 us in the middle: blocked.
 *   - TX16S Mark III SH: a button, set up as 2POS from the factory; TOGGLE and 2POS send the same values.
 *   - Boxer 6P = P3, multipos_switch, six positions, calibration mid low byte = steps - 1 (adc_driver.cpp). The
 *     card check does not look at it (the 6POS is assigned like every other control, its setup on the radio is
 *     the pilot's); radio.yml carries it here only so the loader can read the six steps.
 *   - Header name: 15 characters on the colour boards, 10 on the Boxer; Boxer files model00..59.yml.
 * Core (profiles.js): Mark III ARM SF Down, RTH SD Down, STAB SA; TX15
 * ARM SB Down, RTH SD Down, STAB SA; T15 ARM SC Down, RTH SB Down, STAB SA; Boxer ARM SA Down, RTH SC Down, STAB SB.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES, PROFILES, BOX, generatePresetModel, generateEdgetxModel, validateProfile } from '../js/radioSetup/index.js';
import { parseRadioYaml, compareRadioWithTemplate, TEMPLATE_RADIO_BOARDS } from '../js/radioSetup/radioSd.js';
import { modelBoard, modelRadioBoards, EDGETX_BOARDS } from '../js/radioSetup/edgetxModel.js';
import { radioModelBoard, radioTemplateId } from '../js/radioSetup/radios.js';
import { assignmentModel, presetModel } from '../js/radioWizardKnobs.js';
import { presetUsedSwitches } from '../js/radioWizardPreset.js';
import { loadRadioModel } from '../js/radioWizardLoad.js';
import { PRESETS } from '../js/radioSetup/index.js';

const { ARM, ANGLE, MANUAL, NAV_RTH, BEEPER, OSD_ALT_1 } = BOX;
const BETA = ['tx16smk3', 'tx15', 't15', 'boxer'];
const codes = (findings) => findings.map((f) => f.code);

// ---- radio.yml as EdgeTX writes it, factory switch types by hand from switch_config.py
const FACTORY = {
    tx16smk3: { SA: '3POS', SB: '3POS', SC: '3POS', SD: '3POS', SE: '3POS', SF: '2POS', SG: '3POS', SH: '2POS' },
    tx15: { SA: '3POS', SB: '3POS', SC: '3POS', SD: '3POS', SE: '2POS', SF: 'TOGGLE' },
    t15: { SA: '3POS', SB: '3POS', SC: '3POS', SD: '3POS', SE: '2POS', SF: 'TOGGLE' },
    boxer: { SA: '2POS', SB: '3POS', SC: '3POS', SD: '2POS', SE: '2POS', SF: 'TOGGLE' },
};
function radioYml(tpl, { board = tpl, types = {}, pots = 'multipos_switch', mid = 773 } = {}) {
    const lines = ['semver: 2.12.6', `board: ${board}`];
    if (tpl === 'boxer' && mid !== null) lines.push('calib:', '   P3:', `      mid: ${mid}`, '      spanNeg: 5388');
    lines.push('switchConfig: ');
    Object.entries({ ...FACTORY[tpl], ...types }).forEach(([name, type]) => lines.push(`   ${name}: `, `      type: ${type}`, '      name: ""'));
    if (tpl === 'boxer' && pots !== null) lines.push('potsConfig: ', '   P1: ', '      type: with_detent', '   P3: ', `      type: ${pots}`);
    return lines.join('\r\n') + '\r\n';
}
const compare = (tpl, options, used, modelBoards = null) => compareRadioWithTemplate(TEMPLATES[tpl], parseRadioYaml(radioYml(tpl, options)), { usedSwitches: used, modelBoards });

// The switches a preset reads, by hand from the preset patterns
const USED = {
    'tx16smk3/maidenTuning': ['SA', 'SC', 'SD', 'SE', 'SF', 'SG'],
    'tx16smk3/flightNav': ['SA', 'SB', 'SD', 'SE', 'SF', 'SH'],     // SC without a mode since IFWG stage 2 (OSD on S1)
    'tx15/maidenTuning': ['SA', 'SB', 'SC', 'SD', 'SE'],
    'tx15/flightNav': ['SA', 'SB', 'SC', 'SD', 'SE', 'SF'],          // the function buttons GR1 free (OSD on S1)
    't15/maidenTuning': ['SA', 'SB', 'SC', 'SD', 'SE'],
    't15/flightNav': ['SA', 'SB', 'SC', 'SD', 'SE', 'SF'],
    'boxer/maidenTuning': ['SA', 'SB', 'SC', 'SD', 'SF'],
    'boxer/flightNav': ['SA', 'SB', 'SC', 'SD', 'SF'],
};

// ---- customSwitches as EdgeTX writes a new model
const cfs = (colours) => (sw, start) => [`   ${sw}:`, '      type: 2POS', '      group: 1', `      start: ${start}`,
    ...(colours ? ['      onColor:', '         r: 255', '         g: 255', '         b: 255'] : [])];
const FUNCTION_SWITCHES = (colours) => ['customSwitches:', ...cfs(colours)('SW1', 'START_ON'),
    ...['SW2', 'SW3', 'SW4', 'SW5', 'SW6'].flatMap((sw) => cfs(colours)(sw, 'START_OFF')), 'cfsGroupOn:', '   1:', '      v: 1'].join('\r\n') + '\r\n';

describe('the radios and their files', () => {
    test('dropdown rows, template and the board the file is made for', () => {
        assert.deepEqual(['tx16smk3', 'tx15', 't15', 't15pro', 't15h7', 'boxer'].map((id) => [radioTemplateId(id), radioModelBoard(id)]),
            [['tx16smk3', 'tx16smk3'], ['tx15', 'tx15'], ['t15', 't15'], ['t15', 't15pro'], ['t15', 't15h7'], ['boxer', 'boxer']]);
        assert.equal(radioModelBoard('tx16s'), 'tx16s');      // Horus row: the x10 file, see modelBoard
        assert.equal(radioModelBoard('x9d'), null);           // no template
        assert.equal(radioModelBoard('nope'), null);
        assert.deepEqual(TEMPLATE_RADIO_BOARDS.t15, ['t15', 't15pro', 't15h7']);
    });

    test('modelBoard: the row board where it has a file of its own, else the template board; a foreign board throws', () => {
        assert.equal(modelBoard(TEMPLATES.t15), 't15');
        assert.equal(modelBoard(TEMPLATES.t15, 'T15PRO '), 't15pro');
        assert.equal(modelBoard(TEMPLATES.t15, 't15h7'), 't15h7');
        assert.equal(modelBoard(TEMPLATES.horus, 'tx16s'), 'x10');
        assert.equal(modelBoard(TEMPLATES.horus, 'x10express'), 'x10');
        assert.throws(() => modelBoard(TEMPLATES.t15, 'tx15'), /no radio of the template t15/);
        assert.throws(() => modelBoard(TEMPLATES.horus, 'tx16smk3'));
    });

    test('modelRadioBoards: a file with colours goes to the T15 Pro and T15-H7, one without only to the T15', () => {
        assert.deepEqual(modelRadioBoards(TEMPLATES.t15, 't15'), ['t15']);
        assert.deepEqual(modelRadioBoards(TEMPLATES.t15, 't15pro'), ['t15pro', 't15h7']);
        assert.deepEqual(modelRadioBoards(TEMPLATES.t15, 't15h7'), ['t15pro', 't15h7']);
        assert.deepEqual(modelRadioBoards(TEMPLATES.horus, 'x10'), TEMPLATE_RADIO_BOARDS.horus);
        assert.deepEqual(modelRadioBoards(TEMPLATES.tx15, 'tx15'), ['tx15']);
        assert.deepEqual(modelRadioBoards(TEMPLATES.boxer, 'boxer'), ['boxer']);
    });

    test('board data by hand: name length, model list or slots, colours', () => {
        const pick = (b) => [EDGETX_BOARDS[b].modelNameMax, EDGETX_BOARDS[b].storage];
        assert.deepEqual(['tx16smk3', 'tx15', 't15', 't15pro', 't15h7', 'boxer'].map(pick),
            [[15, 'list'], [15, 'list'], [15, 'list'], [15, 'list'], [15, 'list'], [10, 'slots']]);
    });

    test('profiles: core as assumed, no error in any stage', () => {
        const core = (id) => Object.entries(PROFILES[id].core).map(([k, v]) => `${k} ${v.sw}${v.pos === undefined ? '' : v.pos}`).sort();
        assert.deepEqual(core('tx16smk3'), ['ARM SF1', 'RTH SD2', 'STAB SA']);
        assert.deepEqual(core('tx15'), ['ARM SB2', 'RTH SD2', 'STAB SA']);
        assert.deepEqual(core('t15'), ['ARM SC2', 'RTH SB2', 'STAB SA']);
        assert.deepEqual(core('boxer'), ['ARM SA1', 'RTH SC2', 'STAB SB']);
        BETA.forEach((id) => assert.deepEqual(validateProfile(TEMPLATES[id], PROFILES[id]).filter((f) => f.level === 'error'), [], id));
    });

    for (const preset of ['maidenTuning', 'flightNav']) {
        test(`${preset}: function buttons in the file, with colours where the board has them`, () => {
            const yaml = (tpl, board) => generatePresetModel({ template: TEMPLATES[tpl], preset, board }).yaml;
            assert.ok(yaml('tx16smk3').endsWith(FUNCTION_SWITCHES(true)));
            assert.ok(yaml('tx15').endsWith(FUNCTION_SWITCHES(true)));
            assert.ok(yaml('t15').endsWith(FUNCTION_SWITCHES(false)));
            assert.ok(yaml('t15', 't15').endsWith(FUNCTION_SWITCHES(false)));
            assert.ok(yaml('t15', 't15pro').endsWith(FUNCTION_SWITCHES(true)));
            assert.ok(yaml('t15', 't15h7').endsWith(FUNCTION_SWITCHES(true)));
            assert.doesNotMatch(yaml('boxer'), /customSwitches|cfsGroupOn|onColor/);
            // the switches and modes are the same for the three T15 boards
            const mixes = (board) => yaml('t15', board).slice(0, yaml('t15', board).indexOf('customSwitches:'));
            assert.equal(mixes('t15pro'), mixes('t15'));
        });
        test(`${preset}: the switches the preset reads`, () => {
            BETA.forEach((tpl) => {
                const { channels } = generatePresetModel({ template: TEMPLATES[tpl], preset });
                assert.deepEqual(presetUsedSwitches(tpl, channels), USED[`${tpl}/${preset}`], tpl);
            });
        });
    }

    test('a board of another radio is refused by the generator, no file', () => {
        const result = generatePresetModel({ template: TEMPLATES.t15, preset: 'flightNav', board: 'tx15' });
        assert.equal(result.yaml, null);
        assert.ok(codes(result.findings).includes('UNKNOWN_BOARD'));
        const own = generateEdgetxModel({ template: TEMPLATES.t15, stage: 'none', board: 't15pro' });
        assert.ok(own.yaml.endsWith(FUNCTION_SWITCHES(true)));
    });

    test('names: 15 characters on the colour boards, 10 on the Boxer', () => {
        const name = (tpl) => /name: "([^"]*)"/.exec(generatePresetModel({ template: TEMPLATES[tpl], preset: 'flightNav', modelName: 'ABCDEFGHIJKLMNOPQRST' }).yaml)[1];
        assert.deepEqual(BETA.map(name), ['ABCDEFGHIJKLMNO', 'ABCDEFGHIJKLMNO', 'ABCDEFGHIJKLMNO', 'ABCDEFGHIJ']);
    });
});

describe('SD card check of the beta transmitters', () => {
    test('factory card, every preset: board fits, nothing to confirm', () => {
        Object.entries(USED).forEach(([key, used]) => {
            const [tpl] = key.split('/');
            const c = compare(tpl, {}, used);
            assert.deepEqual([c.blocked, c.needsConfirm, codes(c.findings), c.mismatches], [false, false, ['BOARD_OK'], []], key);
        });
    });

    test('failure 1: T15 card without colours, model made for the T15 Pro (and the other way round): blocked', () => {
        const pro = modelRadioBoards(TEMPLATES.t15, modelBoard(TEMPLATES.t15, 't15pro'));
        const plain = modelRadioBoards(TEMPLATES.t15, modelBoard(TEMPLATES.t15, 't15'));
        const a = compare('t15', { board: 't15' }, USED['t15/flightNav'], pro);
        assert.deepEqual([a.blocked, codes(a.findings)], [true, ['MODEL_BOARD_MISMATCH']]);
        assert.deepEqual(a.findings[0].i18n, { key: 'auxiliaryRadioWizardSdModelBoardMismatch', params: ['t15', 't15pro, t15h7'] });
        const b = compare('t15', { board: 't15pro' }, USED['t15/flightNav'], plain);
        assert.deepEqual([b.blocked, codes(b.findings)], [true, ['MODEL_BOARD_MISMATCH']]);
        // Pro file on the H7: the same file, accepted
        const c = compare('t15', { board: 't15h7' }, USED['t15/flightNav'], pro);
        assert.deepEqual([c.blocked, codes(c.findings)], [false, ['BOARD_OK']]);
    });

    test('failure 2: TX15 with a 3-position module on SE or SF', () => {
        // Flight & Navigation reads SE (MISSION CHANGE): its middle would send 1500 us
        const nav = compare('tx15', { types: { SE: '3POS' } }, USED['tx15/flightNav']);
        assert.deepEqual([nav.blocked, codes(nav.findings)], [true, ['BOARD_OK', 'SWITCH_VALUES_DIFFER']]);
        assert.deepEqual(nav.findings[1].i18n, { key: 'auxiliaryRadioWizardSdSwitchValuesDiffer', params: ['SE', '3POS', '2POS'] });
        // Maiden & Tuning reads SE as well (AUTO LEVEL TRIM); a model that does not: said, not blocked
        assert.equal(compare('tx15', { types: { SE: '3POS' } }, USED['tx15/maidenTuning']).blocked, true);
        const without = compare('tx15', { types: { SE: '3POS' } }, ['SA', 'SB', 'SC', 'SD']);
        assert.deepEqual([without.blocked, without.needsConfirm, without.findings[1].level], [false, false, 'info']);
        const sf = compare('tx15', { types: { SF: '3POS' } }, USED['tx15/flightNav']);
        assert.deepEqual([sf.blocked, sf.mismatches], [true, [{ sw: 'SF', expected: 'TOGGLE', actual: '3POS', used: true }]]);
        // the button set up as 2POS sends the same two values: confirmation only
        const two = compare('tx15', { types: { SF: '2POS' } }, USED['tx15/flightNav']);
        assert.deepEqual([two.blocked, two.needsConfirm, codes(two.findings)], [false, true, ['BOARD_OK', 'SWITCH_TYPE_DIFFERS']]);
    });

    test('failure 3: Mark III SH as TOGGLE or 2POS fits; as 3POS or NONE blocked; a swapped panel on SF blocks', () => {
        for (const type of ['TOGGLE', '2POS', 'toggle']) {
            const c = compare('tx16smk3', { types: { SH: type } }, USED['tx16smk3/flightNav']);
            assert.deepEqual([c.blocked, c.needsConfirm, c.mismatches], [false, false, []], type);
        }
        for (const type of ['3POS', 'NONE']) {
            const c = compare('tx16smk3', { types: { SH: type } }, USED['tx16smk3/flightNav']);
            assert.deepEqual([c.blocked, c.mismatches], [true, [{ sw: 'SH', expected: 'TOGGLE/2POS', actual: type, used: true }]], type);
        }
        // SF is ARM: a 3-position panel would arm in its middle (0 = 1500 us, ARM from 1500 us)
        const panel = compare('tx16smk3', { types: { SF: '3POS', SE: '2POS' } }, USED['tx16smk3/maidenTuning']);
        assert.equal(panel.blocked, true);
        assert.deepEqual(panel.mismatches.map((m) => [m.sw, m.actual, m.used]), [['SE', '2POS', true], ['SF', '3POS', true]]);
        assert.deepEqual(codes(panel.findings), ['BOARD_OK', 'SWITCH_TYPE_DIFFERS', 'SWITCH_VALUES_DIFFER']);
    });

    test('failure 5: the card of another radio than the one chosen in the wizard', () => {
        const cases = [['tx15', 't15'], ['t15', 'tx15'], ['tx16smk3', 'tx16s'], ['boxer', 'pocket'], ['t15', 'boxer']];
        cases.forEach(([tpl, board]) => {
            const c = compareRadioWithTemplate(TEMPLATES[tpl], parseRadioYaml(radioYml(tpl, { board })), { usedSwitches: USED[`${tpl}/flightNav`] });
            assert.deepEqual([c.blocked, codes(c.findings)], [true, ['BOARD_MISMATCH']], `${tpl} ${board}`);
        });
        // and the other way: a Mark III card while Horus, GX12 or Pocket is chosen
        ['horus', 'gx12', 'pocket'].forEach((tpl) => {
            const c = compareRadioWithTemplate(TEMPLATES[tpl], parseRadioYaml(radioYml('tx16smk3')), { usedSwitches: [] });
            assert.deepEqual(codes(c.findings), ['BOARD_MISMATCH'], tpl);
        });
    });
});

describe('loaded from the card', () => {
    const COMMON = { servoChannels: [], conditionChannels: [], rcMap: [0, 1, 3, 2], linkChannels: 12 };
    const presets = (board) => PRESETS.map((preset) => ({ preset, wizard: (transmitter) => {
        const { edgetx } = presetModel({ ...COMMON, transmitter, preset, board });
        return { transmitter, yaml: edgetx.yaml, ranges: edgetx.fcRanges, hasErrors: edgetx.hasErrors };
    } }));
    const load = (modelText, radioText, ranges, board = null) => loadRadioModel({
        modelText, radioText, linkChannels: 12, servoChannels: [], presets: presets(board), fc: { ranges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] },
    });

    test('a preset written for the T15 Pro comes back as the preset from a T15 Pro and a T15-H7 card', () => {
        for (const preset of PRESETS) {
            const { edgetx } = presetModel({ ...COMMON, transmitter: 't15', preset, board: 't15pro' });
            assert.match(edgetx.yaml, /onColor/);
            for (const board of ['t15pro', 't15h7']) {
                const result = load(edgetx.yaml, radioYml('t15', { board }), edgetx.fcRanges, board);
                assert.deepEqual([result.state, result.templateId, result.model, result.skipped], ['done', 't15', preset, []], `${preset} ${board}`);
            }
        }
    });

    test('Mark III: SH set up as 2POS on the radio, a Custom model with SH comes back; SW1-SW6 come before SG/SH', () => {
        const overrides = { SH: { 1: BEEPER }, GR1: { 0: OSD_ALT_1 } };
        // the function buttons stay within CH12 (ExpressLRS 12ch), SG and SH move behind them:
        // core SF 5, SA 6, SD 7; only switches with a mode in the Custom model take a channel,
        // in inventory order: GR1 8, SH 9
        const { view, edgetx } = assignmentModel({ ...COMMON, linkChannels: 16, transmitter: 'tx16smk3', stage: 'none', overrides });
        assert.equal(view.rows.find((r) => r.sw === 'GR1').channel, 8);
        assert.equal(view.rows.find((r) => r.sw === 'SH').channel, 9);
        for (const type of ['2POS', 'TOGGLE']) {
            const result = loadRadioModel({ modelText: edgetx.yaml, radioText: radioYml('tx16smk3', { types: { SH: type } }), linkChannels: 16, servoChannels: [],
                presets: presets(null), fc: { ranges: view.fcRanges, rcmap: 'AETR', rangeLogic: 'OR', conditions: [] } });
            assert.deepEqual([result.state, result.model, result.overrides, result.skipped], ['done', 'assignment', overrides, []], type);
        }
    });

    test('Boxer: the six buttons come back', () => {
        const overrides = { '6POS': { 0: BEEPER, 5: OSD_ALT_1 } };
        const { view, edgetx } = assignmentModel({ ...COMMON, transmitter: 'boxer', stage: 'none', overrides });
        assert.match(edgetx.yaml, /srcRaw: "?P3"?/);
        const result = load(edgetx.yaml, radioYml('boxer'), view.fcRanges);
        assert.deepEqual([result.state, result.overrides, result.skipped], ['done', overrides, []]);
    });

    test('core cells of the loaded preset are those of the profile', () => {
        const { edgetx } = presetModel({ ...COMMON, transmitter: 'boxer', preset: 'flightNav' });
        const result = load(edgetx.yaml, radioYml('boxer'), edgetx.fcRanges);
        const core = result.taken.filter((t) => [ARM, NAV_RTH, ANGLE, MANUAL].some((id) => t.ids.includes(id))).map((t) => `${t.sw} ${t.label}`);
        assert.deepEqual(core.slice().sort(), ['SA Down', 'SB Down', 'SB Up', 'SC Down'].sort());
    });
});
