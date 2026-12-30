#!/usr/bin/env node
/**
 * Modes & Radio Wizard: an action or a read that goes wrong is told, and leaves no dialog, busy state or "being read"
 * behind. The functions of tabs/auxiliary.js themselves run on small stand-ins for the dialog and the FC.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { armingOf } from '../js/radioSetup/index.js';
import { tabSource as source, evaluate } from './helpers/tabSource.mjs';

const settle = () => new Promise((resolve) => { setImmediate(resolve); });
const FAILED = 'the FAILED text';

// tab(names, result, more): the named functions with a log, a console and dialogs that stay open until they are closed
function tab(names, result, more = {}) {
    const seen = { log: [], console: [], open: [] };
    const radioWizardDialog = (options) => {
        let resolve;
        const closed = new Promise((done) => { resolve = done; });
        const dialog = { closed, title: options.title, close: (value = null) => {
            const at = seen.open.indexOf(dialog);
            if (at < 0) return;
            seen.open.splice(at, 1);
            if (options.onClose) options.onClose();
            resolve(value);
        } };
        seen.open.push(dialog);
        return dialog;
    };
    const scope = {
        radioWizardDialog, console: { error: (err) => seen.console.push(err.message) }, GUI: { log: (text) => seen.log.push(text) }, $: () => ({ text: (text) => text }),
        radioWizardPlainMessage: (key) => key, radioWizardSdText: (code) => (code === 'FAILED' ? FAILED : code), ...more,
    };
    const body = 'let radioWizardBusy = false; let radioWizardTabDialog = null; let radioWizardProgressDialog = null;';
    const api = evaluate([body, ...['radioWizardFailed', 'radioWizardNotice', ...names].map(source)], scope, result);
    return { seen, api, titles: () => seen.open.map((d) => d.title) };
}
const button = { hasClass: () => false, text: () => 'Save' };

describe('an action of the pilot', () => {
    const NAMES = ['runRadioWizardAction', 'radioWizardProgress', 'radioWizardAsk'];
    const API = '{ run: runRadioWizardAction, progress: radioWizardProgress, ask: radioWizardAsk, state: () => [radioWizardBusy, radioWizardTabDialog, radioWizardProgressDialog] }';

    test('fails with its progress dialog open: the dialog goes, the notice comes, the next action runs', async () => {
        const { seen, api, titles } = tab(NAMES, API);
        await api.run(button, async () => { api.progress('Writing', 'busy'); throw new Error('card gone'); });
        assert.deepEqual([titles(), seen.log, seen.console, api.state()], [['Save'], [FAILED], ['card gone'], [false, null, null]]);
        let ran = 0;
        await api.run(button, async () => { ran++; });
        assert.equal(ran, 1);
    });
    test('the radio written after the FC fails the same way, and tells it itself', async () => {
        const { seen, api, titles } = tab([...NAMES, 'askRadioWizardRadioToo'], `{ ...${API}, too: askRadioWizardRadioToo }`, {
            radioWizardCancelOr: () => [], applyRadioWizardToRadio: async (title) => { api.progress(title, 'busy'); throw new Error('card gone'); },
        });
        const done = api.run(button, () => api.too('Save'));
        await settle();
        assert.deepEqual(titles(), ['auxiliaryRadioWizardRadioTooTitle']);
        seen.open[0].close(true);
        await done;
        assert.deepEqual([titles(), seen.log, api.state()], [['Save'], [FAILED], [false, null, null]]);
    });
    test('a progress dialog that was closed is not closed again', async () => {
        const { api, titles } = tab(NAMES, API);
        await api.run(button, async () => { api.progress('Writing', 'busy').close(); throw new Error('later'); });
        assert.deepEqual([titles(), api.state()], [['Save'], [false, null, null]]);
    });
    test('a question that cannot be drawn is closed and blocks nothing; one that can gives its answer', async () => {
        const { api, titles } = tab(NAMES, API);
        await assert.rejects(api.ask({ title: 'Which card?' }, () => { throw new Error('draw'); }), /draw/);
        assert.deepEqual([titles(), api.state()], [[], [false, null, null]]);
        const answer = api.ask({ title: 'Which card?' }, (handle) => handle.close('next'));
        assert.deepEqual([await answer, api.state()[1]], ['next', null]);
    });
});

describe('what the tab reads on its own', () => {
    const LINE = `auxiliaryRadioWizard: ${FAILED}`;
    const FC = { CONFIG: {} };

    test('glider triggers: no answer to wait for any more, the conditions stay unread', async () => {
        const glider = { seq: 0, shown: true, loading: false, conditions: ['old'], roles: null };
        const drawn = [];
        const { seen, api } = tab(['loadGliderTriggers'], 'loadGliderTriggers', {
            glider, readGliderConditions: () => Promise.reject(new Error('lost')), renderGliderTriggers: () => drawn.push(['flaps', glider.loading]), renderRadioWizard: () => drawn.push(['wizard', glider.loading]),
        });
        await api();
        assert.deepEqual([glider.loading, glider.conditions, seen.log, seen.console], [false, null, [LINE], ['lost']]);
        assert.deepEqual(drawn, [['flaps', true], ['flaps', false], ['wizard', false]]);
        // overtaken by another read: that one ends it
        const first = api();
        glider.seq++;
        await first;
        assert.equal(glider.loading, true);
    });
    test('servo rules, adjustment ranges and OSD layouts: said in the log, no dialog', async () => {
        const boom = () => { throw new Error('render'); };
        const reads = {
            readServoMixRules: { mspHelper: { loadServoMixRules: (done) => done(true) }, mspAccepted: Boolean, servoRulesRead: null },
            loadRadioWizardAdjustments: { FC, radioWizardAdjustments: null, readRadioWizardAdjustments: async () => [], renderRadioWizard: boom },
            loadRadioWizardOsd: { FC, radioWizardOsd: null, readRadioWizardOsdLayouts: async () => null, renderRadioWizard: boom },
        };
        for (const [name, scope] of Object.entries(reads)) {
            const { seen, api } = tab(['keepRadioWizardRead', name], name, scope);
            api(boom);
            await settle();
            assert.deepEqual([seen.log, seen.console, seen.open.length], [[LINE], ['render'], 0], name);
        }
    });
});

describe('settings and OSD layouts the tab reads on its own', () => {
    const LINE = `auxiliaryRadioWizard: ${FAILED}`;
    const read = async (name, state, getSetting, more = {}) => {
        const { seen, api } = tab(['keepRadioWizardRead', name], `{ run: ${name}, now: () => ${state} }`, { FC: { CONFIG: {} }, [state]: null, mspHelper: { getSetting }, armingOf, renderRadioWizard: () => {}, ...more });
        api.run();
        await settle();
        return [api.now(), seen.log, seen.open.length];
    };
    test('a failed read is said, a setting the firmware does not have (null) is not', async () => {
        const lost = async () => { throw new Error('no answer'); };
        for (const [name, state] of [['loadRadioWizardRangeLogic', 'radioWizardRangeLogic'], ['loadRadioWizardArming', 'radioWizardArming']]) {
            assert.deepEqual(await read(name, state, lost), [null, [LINE], 0], name);
            assert.deepEqual(await read(name, state, async () => null), [null, [], 0], name);
        }
    });
    test('OSD layouts: said, and not read for the plan', async () => {
        assert.deepEqual(await read('loadRadioWizardOsd', 'radioWizardOsd', null, { radioWizardOsd: 'old', readRadioWizardOsdLayouts: () => Promise.reject(new Error('short')) }), [null, [LINE], 0]);
    });
});

test('mspHelper.getSetting(): null when the FC answers with an error (no such setting), a rejection without an answer', async () => {
    const helper = readFileSync(new URL('../js/msp/MSPHelper.js', import.meta.url), 'utf8');
    const part = (name) => { const at = helper.indexOf(`    self.${name} = `); return helper.slice(at, helper.indexOf('\n    }', helper.indexOf('{', at)) + 6); };
    const run = (answer) => evaluate(['const self = {}; const settingsCache = new Map();', part('_getSetting'), ';', part('_encodeSettingReference'), ';', part('getSetting')],
        { MSP: { promise: async () => answer }, MSPCodes: {}, console: { log() {} } }, 'self').getSetting('gimbal_pan_channel');
    const empty = { readString: () => '', readU8: () => null, readU16: () => null, read32: () => null, readU32: () => null };
    assert.equal(await run({ data: empty, unsupported: true }), null);
    await assert.rejects(run(false));
});

test('nothing the pilot starts in the tab is left without an end for an error', () => {
    const text = readFileSync(new URL('../tabs/auxiliary.js', import.meta.url), 'utf8');
    ['chooseRadioWizardTransmitter($(this).val())', 'chooseRadioWizardModel($(this).val())', 'openRadioWizardControl(sw)'].forEach((call) => {
        assert.equal(text.split(`        ${call}`).length - 1, text.split(`        ${call}.catch(`).length - 1, call);
        assert.ok(text.includes(`${call}.catch(`), call);
    });
    // the folder button of the card dialog as well
    assert.match(source('askRadioWizardCard'), /\}\)\.catch\(function \(err\) \{ radioWizardFailed\(err, radioWizardPlainMessage\('auxiliaryRadioWizardSdSelect'\)\); \}\);/);
    assert.match(source('runGliderSave'), /finishGliderSave\(result, modesSave, accepted\);\s*\}\)\.catch\(radioWizardFailed\);/);
});

test('the switch that turns the wizard on has a label, the first checkbox stays as it is', () => {
    const html = readFileSync(new URL('../tabs/auxiliary.html', import.meta.url), 'utf8');
    assert.match(html, /<label for="radio-wizard-enabled" i18n="auxiliaryRadioWizard"><\/label>/);
    assert.match(html, /<input type="checkbox" id="switch-toggle-unused" name="switch-toggle-unused" class="toggle" \/>\s*<span i18n="auxiliaryToggleUnused"><\/span>/);
});
