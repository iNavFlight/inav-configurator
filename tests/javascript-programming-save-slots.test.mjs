#!/usr/bin/env node
/**
 * mspHelper.sendLogicConditions() writes the conditions by their position in FC.LOGIC_CONDITIONS.
 * saveToFC() handed over only the slots of the script and those to be cleared, without the gaps
 * between them, so a condition behind a gap was not cleared and stayed active on the FC.
 *
 * The real tabs/javascript_programming.js is loaded with its static imports replaced by stubs, as in
 * tests/javascript-programming-confirm-dialog.test.mjs.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHarness } from './helpers/harness.mjs';
import * as owners from '../js/servoWizardLcOwners.js';

const { rewriteAndWrite } = makeHarness(import.meta.url, 'javascript-programming-save-slots.test.mjs', 'js-programming-slots-');
const STATIC_IMPORT = /^import\s+(?:\*\s+as\s+(\w+)|(\{[^}]*\})|(\w+))\s+from\s+'([^']+)';?[ \t]*$/gm;

let stored = [];
const FC = { LOGIC_CONDITIONS: { get: () => stored, flush: () => { stored = []; }, put: (c) => { stored.push(c); } }, MODE_RANGES: [], CONFIG: {} };
class Chainer {
    setChain() {}
    setExitPoint() {}
    execute() {}
}
let complete = true;
const mspHelper = { logicConditionsComplete: () => complete };
globalThis.__jsProgrammingSlotStubs = {
    './../js/dialog.js': { confirm: async () => true },
    './../js/localization.js': { getMessage: (key) => key },
    './../js/gui.js': { log() {} },
    './../js/fc.js': FC,
    './../js/settingsCache.js': { get: () => null, set() {} },
    './../js/store.js': { get: (_key, fallback) => fallback, set() {} },
    './../js/msp/MSPchainer.js': Chainer,
    './../js/msp/MSPHelper.js': mspHelper,
    './../js/servoWizardLcOwners.js': owners,
};
globalThis.self = globalThis;

const { default: tab } = await import(rewriteAndWrite('tabs/javascript_programming.js', [
    [STATIC_IMPORT, (_m, ns, named, def, spec) =>
        `const ${ns || named || def} = globalThis.__jsProgrammingSlotStubs[${JSON.stringify(spec)}] ?? {};`,
    'static imports'],
], 'javascript_programming'));

const condition = (enabled, operandAValue) => ({
    getEnabled: () => enabled, getActivatorId: () => -1, getOperation: () => (enabled ? 1 : 0), getOperandAType: () => 0,
    getOperandAValue: () => operandAValue, getOperandBType: () => 0, getOperandBValue: () => 0, getFlags: () => 0,
});

// slots 0 and 5 used on the FC, the new script needs 0 and 1
const errors = [];
function prepare() {
    stored = Array.from({ length: 64 }, (_, i) => condition(i === 0 || i === 5 ? 1 : 0, i));
    tab.previouslyOccupiedSlots = new Set([0, 5]);
    tab.editor = { getValue: () => 'script' };
    tab.updateSaveButtonState = () => {};
    tab.markErrors = () => {};
    tab.showError = (message) => errors.push(message);
    tab.transpiler = { transpile: () => ({ success: true, logicConditionCount: 2, commands: ['logic 0 1 -1 1 0 100 0 0 0', 'logic 1 1 -1 1 0 101 0 0 0'] }) };
}

test('a condition behind a gap is cleared at its own slot', async () => {
    prepare();
    await tab.saveToFC();
    assert.deepEqual(stored.map((c) => [c.getEnabled(), c.getOperandAValue()]), [[1, 100], [1, 101], [0, 2], [0, 3], [0, 4], [0, 0]]);
});

test('a second, shorter script without a new load clears what the first one wrote', async () => {
    prepare();
    await tab.saveToFC();
    tab.transpiler = { transpile: () => ({ success: true, logicConditionCount: 1, commands: ['logic 0 1 -1 1 0 100 0 0 0'] }) };
    await tab.saveToFC();
    assert.deepEqual(stored.map((c) => c.getEnabled()), [1, 0, 0, 0, 0, 0]);
});

test('nothing is touched when the conditions were not read completely', async () => {
    prepare();
    const before = stored;
    complete = false;
    await tab.saveToFC();
    assert.equal(stored, before);
    assert.deepEqual(errors, ['logicConditionsIncomplete']);
});
