#!/usr/bin/env node
/**
 * The Documentation button that GUI_control.prototype.content_ready (js/gui.js)
 * adds to a tab opens the page named by the tab title's data-docs attribute,
 * from the docs folder of the connected firmware's version. A tab without the
 * attribute gets the wiki. Loads the real js/gui.js with a minimal jQuery stub.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHarness } from './helpers/harness.mjs';
import { dataModule } from './helpers/dataModule.mjs';

const DOCS = 'https://github.com/iNavFlight/inav/blob/10.0.0/docs/';

const { rewriteAndWrite } = makeHarness(import.meta.url, 'tab-documentation-link.test.mjs', 'inav-tab-docs-');

const stub = dataModule('export default { getMessage: (key) => key }; export const scaleRangeInt = () => 0;');
const settings = dataModule(`export const globalSettings = { docsTreeLocation: '${DOCS}' };`);
const guiUrl = rewriteAndWrite('js/gui.js', [
    [/from '\.\/globalSettings'/, `from '${settings}'`, 'globalSettings import'],
    [/from (['"])\.\/(?:msp|fc|intervals|helpers|localization|serial_queue|msp\/mspDeduplicationQueue)\1/g, `from '${stub}'`, 'other imports'],
], 'gui');

let docsPage;
let href;

// every method chains, except the two this test is about
const element = (selector) => new Proxy({}, {
    get: (_, method) => (...args) => {
        if (method === 'data') {
            return selector.includes('.tab_title') && args[0] === 'docs' ? docsPage : undefined;
        }
        if (method === 'attr' && selector === '<a>' && args[0] === 'href') {
            href = args[1];
        }
        return element(selector);
    },
});

Object.defineProperty(globalThis, 'navigator', { value: { appVersion: '' }, configurable: true });
globalThis.document = {};
globalThis.$ = globalThis.jQuery = (selector) => element(String(selector));

const { default: GUI } = await import(guiUrl);

function documentationLink(page) {
    docsPage = page;
    href = undefined;
    GUI.content_ready();
    return href;
}

test('a tab with a data-docs page links to it in the docs of the connected version', () => {
    assert.equal(documentationLink('Failsafe.md'), `${DOCS}Failsafe.md`);
});

test('a tab without a data-docs page links to the wiki', () => {
    assert.equal(documentationLink(undefined), 'https://github.com/iNavFlight/inav/wiki');
});
