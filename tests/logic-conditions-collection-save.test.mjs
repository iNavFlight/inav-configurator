#!/usr/bin/env node
/**
 * #2294: Save in the Mixer tab's Logic Conditions overlay threw "MSPChainerClass is not defined".
 * Only the two MSP imports are pointed at stubs; plain Node cannot resolve the extensionless specifiers.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = mkdtempSync(join(tmpdir(), 'logic-conditions-collection-save-'));
process.on('exit', () => rmSync(tmpDir, { recursive: true, force: true }));

function dataModule(code) {
    const encoded = encodeURIComponent(code).replace(/['()!*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    return 'data:text/javascript,' + encoded;
}

const helperStubUrl = dataModule(`
    export default { sendLogicConditions() {}, saveToEeprom() {} };
`);
const chainerStubUrl = dataModule(`
    export default function MSPChainerClass() {
        return {
            setChain(chain) { globalThis.__lcSave.chain = chain; },
            execute() { globalThis.__lcSave.executed++; },
        };
    }
`);

const source = readFileSync(join(repoRoot, 'js/logicConditionsCollection.js'), 'utf8')
    .replace(/'\.\/msp\/MSPHelper'/, `'${helperStubUrl}'`)
    .replace(/'\.\/msp\/MSPchainer'/, `'${chainerStubUrl}'`);
const modulePath = join(tmpDir, 'logicConditionsCollection.mjs');
writeFileSync(modulePath, source, 'utf8');

const { default: LogicConditionsCollection } = await import(pathToFileURL(modulePath).href);
const { default: mspHelperStub } = await import(helperStubUrl);

test('onSave() sends the logic conditions, then writes the EEPROM', () => {
    globalThis.__lcSave = { chain: null, executed: 0 };

    assert.doesNotThrow(() => new LogicConditionsCollection().onSave());

    assert.deepEqual(globalThis.__lcSave.chain, [mspHelperStub.sendLogicConditions, mspHelperStub.saveToEeprom]);
    assert.equal(globalThis.__lcSave.executed, 1);
});

test('a slot of the servo wizard is shown locked with its owner, the others are not', async () => {
    const source = readFileSync(join(repoRoot, 'js/logicCondition.js'), 'utf8')
        .replace(/^import (FC|GUI) from .*$/gm, 'const $1 = globalThis.__lcRow.$1;')
        .replace(/'\.\/(logicCondition\w+)'/g, (_, name) => `'${pathToFileURL(join(repoRoot, `js/${name}.js`))}'`);
    writeFileSync(join(tmpDir, 'logicCondition.mjs'), source, 'utf8');
    const log = [];
    const element = (name) => new Proxy({}, { get: (_, method) => (method === 'find' ? element : (...args) => {
        log.push([name, method, ...args.filter((a) => typeof a !== 'object')].join(' '));
        return element(name);
    }) });
    globalThis.__lcRow = { FC: {}, GUI: { renderOperandValue() {}, renderLogicConditionSelect: () => log.push('activator select') } };
    globalThis.$ = element;
    const { default: LogicCondition } = await import(pathToFileURL(join(tmpDir, 'logicCondition.mjs')).href);

    const collection = new LogicConditionsCollection();
    collection.init(element('container'));
    for (let i = 0; i < 2; i++) collection.put(new LogicCondition(1, -1, 1, 0, 0, 0, 0, 0));
    collection.setOwners(new Map([[1, 'motor lock']]), () => '');
    collection.render();
    assert.deepEqual(log.filter((l) => /cell__index html|activator select|disabled|text motor/.test(l)), ['.logic_cell__index html 0', 'activator select',
        '.logic_cell__index html 1', 'activator select', 'input, select prop disabled true', '<div class="logic_cell__owner"></div> text motor lock']);
});
