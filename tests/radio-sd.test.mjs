#!/usr/bin/env node
/**
 * Radio SD card, renderer logic (js/radioSetup/radioSd.js): RADIO/radio.yml, comparison with the
 * template (failure case 3 of the field rule), write gate, where the model shows up on the radio.
 *
 * The radio.yml texts are written by hand in EdgeTX's writer layout (3 spaces per level, CRLF,
 * storage/yaml/yaml_tree_walker.cpp) with the keys of struct_RadioData / struct_switchDef
 * (storage/yaml/yaml_datastructs_x10.cpp:328-346, :417). X10 factory switch types SA-SE, SG 3POS,
 * SF 2POS, SH TOGGLE (radio/util/hw_defs/switch_config.py:708-719, as in js/radioSetup/templates.js).
 * Horus profile channels SF, SA, SD, SB, SC, SE, SG, SH = all eight switches used
 * (tests/radio-wizard-panel.test.mjs header).
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    parseRadioYaml, compareRadioWithTemplate, sdWritePlan, modelPlacement, TEMPLATE_RADIO_BOARDS,
} from '../js/radioSetup/radioSd.js';
import { TEMPLATES } from '../js/radioSetup/index.js';

const CRLF = '\r\n';
function radioYml({ board = 'x10', semver = '2.12.6', types = {} } = {}) {
    const sw = { SA: '3POS', SB: '3POS', SC: '3POS', SD: '3POS', SE: '3POS', SF: '2POS', SG: '3POS', SH: 'TOGGLE', ...types };
    const lines = [`semver: ${semver}`];
    if (board !== null) lines.push(`board: ${board}`);
    lines.push('calib:', '   Rud:', '      mid: 12', '      spanNeg: 1500', 'switchConfig: ');
    Object.entries(sw).forEach(([name, type]) => {
        if (type !== undefined) lines.push(`   ${name}: `, `      type: ${type}`, '      name: ""');
    });
    lines.push('flexSwitches: ', '   FL1: ', '      channel: NONE', 'potsConfig: ', '   P1: ', '      type: with_detent');
    return lines.join(CRLF) + CRLF;
}
const HORUS_USED = ['SF', 'SA', 'SD', 'SB', 'SC', 'SE', 'SG', 'SH'];
const codes = (findings) => findings.map((f) => f.code);

describe('parseRadioYaml', () => {
    test('board, semver and the switch types of an X10', () => {
        const r = parseRadioYaml(radioYml());
        assert.equal(r.ok, true);
        assert.equal(r.board, 'x10');
        assert.equal(r.semver, '2.12.6');
        assert.equal(r.hasSwitchConfig, true);
        assert.deepEqual(Object.keys(r.switches), ['SA', 'SB', 'SC', 'SD', 'SE', 'SF', 'SG', 'SH']);
        assert.deepEqual(r.switches.SH, { type: 'TOGGLE', name: '' });
        assert.equal(r.switches.SF.type, '2POS');
    });

    test('lower-case legacy enums, quoted values, names; deeper levels ignored (GX12 colours)', () => {
        const text = [
            'board: "gx12"',
            'switchConfig:',
            '   SA:',
            '      type: toggle',
            '      name: "ARM"',
            '   SW1:',
            '      type: 2POS',
            '      name: ""',
            '      start: START_ON',
            '      onColor:',
            '         r: 255',
            '         type: 3POS',
            '   SB:',
            '      type: 3pos',
        ].join('\n');
        const r = parseRadioYaml(text);
        assert.equal(r.board, 'gx12');
        assert.deepEqual(r.switches.SA, { type: 'TOGGLE', name: 'ARM' });
        assert.equal(r.switches.SW1.type, '2POS');
        assert.equal(r.switches.SB.type, '3POS');
    });

    test('empty, binary or missing text', () => {
        assert.equal(parseRadioYaml('').ok, false);
        assert.equal(parseRadioYaml(undefined).ok, false);
        assert.equal(parseRadioYaml('\u0000\u0001\u0002').ok, false);
        const noSwitches = parseRadioYaml('semver: 2.12.6\nboard: x10\n');
        assert.equal(noSwitches.ok, true);
        assert.equal(noSwitches.hasSwitchConfig, false);
    });
});

describe('compareRadioWithTemplate', () => {
    const horus = TEMPLATES.horus;

    test('factory X10 against the Horus template: nothing to confirm', () => {
        const c = compareRadioWithTemplate(horus, parseRadioYaml(radioYml()), { usedSwitches: HORUS_USED });
        assert.equal(c.blocked, false);
        assert.equal(c.needsConfirm, false);
        assert.deepEqual(codes(c.findings), ['BOARD_OK']);
        assert.deepEqual(c.findings[0].i18n.params, ['x10', '2.12.6']);
    });

    test('X10 Express and TX16S boards are accepted for the Horus template', () => {
        assert.deepEqual(TEMPLATE_RADIO_BOARDS.horus, ['x10', 'x10express', 'tx16s']);
        ['x10express', 'tx16s', 'X10'].forEach((board) => {
            assert.equal(compareRadioWithTemplate(horus, parseRadioYaml(radioYml({ board })), { usedSwitches: HORUS_USED }).blocked, false, board);
        });
    });

    test('failure case 3: SH switched to 3POS on the radio -> blocked: its middle sends 0 = 1500 us, the edge of "Pressed"', () => {
        const c = compareRadioWithTemplate(horus, parseRadioYaml(radioYml({ types: { SH: '3POS' } })), { usedSwitches: HORUS_USED });
        assert.equal(c.blocked, true);
        assert.deepEqual(c.mismatches, [{ sw: 'SH', expected: 'TOGGLE', actual: '3POS', used: true }]);
        const f = c.findings.find((x) => x.code === 'SWITCH_VALUES_DIFFER');
        assert.equal(f.level, 'error');
        assert.deepEqual(f.i18n, { key: 'auxiliaryRadioWizardSdSwitchValuesDiffer', params: ['SH', '3POS', 'TOGGLE'] });
        // A 3-position switch set up as 2POS only loses its middle: confirmation, no block
        const two = compareRadioWithTemplate(horus, parseRadioYaml(radioYml({ types: { SB: '2POS' } })), { usedSwitches: HORUS_USED });
        assert.deepEqual([two.blocked, two.needsConfirm, codes(two.findings)], [false, true, ['BOARD_OK', 'SWITCH_TYPE_DIFFERS']]);
        assert.deepEqual(two.findings[1].i18n, { key: 'auxiliaryRadioWizardSdSwitchDiffersUsed', params: ['SB', '2POS', '3POS'] });
        // Not used by the model: only said
        const unused = compareRadioWithTemplate(horus, parseRadioYaml(radioYml({ types: { SH: '3POS' } })), { usedSwitches: ['SF', 'SA', 'SD'] });
        assert.deepEqual([unused.blocked, unused.needsConfirm, unused.findings[1].level], [false, false, 'info']);
    });

    test('difference on an unused switch is only reported', () => {
        const c = compareRadioWithTemplate(horus, parseRadioYaml(radioYml({ types: { SG: '2POS' } })), { usedSwitches: ['SF', 'SA', 'SD'] });
        assert.equal(c.needsConfirm, false);
        assert.equal(c.findings.find((x) => x.code === 'SWITCH_TYPE_DIFFERS').level, 'info');
    });

    test('switch disabled (NONE) or missing on the radio', () => {
        // NONE sends 0 whatever the switch does (mixer.cpp:449-451): the used switch is dead, blocked
        const none = compareRadioWithTemplate(horus, parseRadioYaml(radioYml({ types: { SF: 'NONE' } })), { usedSwitches: HORUS_USED });
        assert.deepEqual(none.mismatches, [{ sw: 'SF', expected: '2POS', actual: 'NONE', used: true }]);
        assert.deepEqual([none.blocked, codes(none.findings)], [true, ['BOARD_OK', 'SWITCH_VALUES_DIFFER']]);
        const missing = compareRadioWithTemplate(horus, parseRadioYaml(radioYml({ types: { SE: undefined } })), { usedSwitches: HORUS_USED });
        assert.deepEqual(missing.mismatches, [{ sw: 'SE', expected: '3POS', actual: null, used: true }]);
        assert.equal(missing.findings.find((x) => x.code === 'SWITCH_MISSING').level, 'warn');
    });

    test('board wrong = blocked', () => {
        const c = compareRadioWithTemplate(horus, parseRadioYaml(radioYml({ board: 'gx12' })), { usedSwitches: HORUS_USED });
        assert.equal(c.blocked, true);
        assert.deepEqual(codes(c.findings), ['BOARD_MISMATCH']);
        assert.deepEqual(c.findings[0].i18n.params, ['gx12', 'Horus-Style (X10S / TX16S)', 'x10, x10express, tx16s']);
        // t16 shares the x10 file schema but is not what the template describes
        assert.equal(compareRadioWithTemplate(horus, parseRadioYaml(radioYml({ board: 't16' }))).blocked, true);
        assert.equal(compareRadioWithTemplate(TEMPLATES.pocket, parseRadioYaml(radioYml({ board: 'x7' }))).blocked, true);
    });

    test('no board in radio.yml or unreadable file = blocked', () => {
        assert.deepEqual(codes(compareRadioWithTemplate(horus, parseRadioYaml(radioYml({ board: null }))).findings), ['BOARD_MISSING']);
        const c = compareRadioWithTemplate(horus, parseRadioYaml(''));
        assert.equal(c.blocked, true);
        assert.deepEqual(codes(c.findings), ['RADIO_YML_UNREADABLE']);
    });

    test('radio.yml without switchConfig: confirmation needed', () => {
        const c = compareRadioWithTemplate(horus, parseRadioYaml('board: x10\nsemver: 2.12.6\n'));
        assert.equal(c.blocked, false);
        assert.equal(c.needsConfirm, true);
        assert.deepEqual(codes(c.findings), ['BOARD_OK', 'SWITCHES_UNKNOWN']);
    });

    test('GX12: buttons SA/SD/SG/SH are TOGGLE, the six-position group is not compared', () => {
        const text = ['board: gx12', 'switchConfig:',
            ...[['SA', 'TOGGLE'], ['SB', '3POS'], ['SC', '3POS'], ['SD', 'TOGGLE'], ['SE', '3POS'], ['SF', '3POS'], ['SG', 'TOGGLE'], ['SH', 'TOGGLE'], ['SW1', '2POS']]
                .flatMap(([s, t]) => [`   ${s}:`, `      type: ${t}`])].join('\r\n');
        const c = compareRadioWithTemplate(TEMPLATES.gx12, parseRadioYaml(text), { usedSwitches: ['SA', 'SB', 'GR1'] });
        assert.equal(c.blocked, false);
        assert.equal(c.needsConfirm, false);
        assert.deepEqual(c.mismatches, []);
    });
});

describe('sdWritePlan', () => {
    const sd = { ok: true, modelFiles: ['model1.yml', 'model2.yml', 'labels.yml'] };
    const edgetx = { ok: true, path: 'MODELS/model3.yml' };
    const fine = { blocked: false, needsConfirm: false };

    test('everything in place', () => {
        assert.deepEqual(sdWritePlan({ sd, compare: fine, edgetx }), { canWrite: true, reasons: [], needsConfirm: false, target: 'MODELS/model3.yml' });
        assert.equal(sdWritePlan({ sd, compare: { blocked: false, needsConfirm: true }, edgetx }).needsConfirm, true);
    });

    test('failure case 2: not the root of the card / another folder -> no write', () => {
        assert.deepEqual(sdWritePlan({ sd: { ok: false, code: 'NOT_SD_ROOT' }, compare: null, edgetx }).reasons, ['NOT_SD_ROOT']);
        assert.deepEqual(sdWritePlan({ sd: { ok: false, code: 'NOT_EDGETX' }, compare: null, edgetx }).reasons, ['NOT_EDGETX']);
        assert.deepEqual(sdWritePlan({ sd: { ok: false, code: 'NOT_FOUND' }, compare: null, edgetx }).reasons, ['SD_UNAVAILABLE']);
        assert.deepEqual(sdWritePlan({ sd: null, compare: null, edgetx }).reasons, ['NO_SD']);
    });

    test('board blocked, model not ready, target taken', () => {
        assert.deepEqual(sdWritePlan({ sd, compare: { blocked: true }, edgetx }).reasons, ['RADIO_MISMATCH']);
        assert.deepEqual(sdWritePlan({ sd, compare: fine, edgetx: { ok: false, path: null } }).reasons, ['MODEL_NOT_READY']);
        assert.deepEqual(sdWritePlan({ sd, compare: fine, edgetx: { ok: true, path: 'MODELS/MODEL2.yml' } }).reasons, ['TARGET_EXISTS']);
    });
});

describe('modelPlacement', () => {
    test('colour radio: file only; B&W: slot shown as number + 1', () => {
        assert.deepEqual(modelPlacement('list', 'MODELS/model3.yml'), { storage: 'list', file: 'model3.yml', position: null });
        assert.deepEqual(modelPlacement('slots', 'MODELS/model00.yml'), { storage: 'slots', file: 'model00.yml', position: 1 });
        assert.deepEqual(modelPlacement('slots', 'MODELS/model59.yml'), { storage: 'slots', file: 'model59.yml', position: 60 });
    });
});
