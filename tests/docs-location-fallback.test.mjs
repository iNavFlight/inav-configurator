#!/usr/bin/env node
/**
 * update.firmwareVersion (js/globalUpdates.js) falls back to the master docs
 * when the connected firmware's version has none. The response can arrive after
 * the tab was opened, so the fallback also has to correct the Documentation
 * button that is already on the page. Loads the real js/globalUpdates.js.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHarness } from './helpers/harness.mjs';
import { dataModule } from './helpers/dataModule.mjs';

const VERSION_DOCS = 'https://github.com/iNavFlight/inav/blob/10.0.0/docs/';
const MASTER_DOCS = 'https://github.com/iNavFlight/inav/blob/master/docs/';
const WIKI = 'https://github.com/iNavFlight/inav/wiki';

const { rewriteAndWrite } = makeHarness(import.meta.url, 'docs-location-fallback.test.mjs', 'inav-docs-fallback-');

const settingsUrl = dataModule('export const globalSettings = {};');
const updatesUrl = rewriteAndWrite('js/globalUpdates.js', [
    [/from '\.\/data_storage'/, `from '${dataModule('export default { connectionValid: true };')}'`, 'data_storage import'],
    [/from '\.\/fc'/, `from '${dataModule("export default { CONFIG: { flightControllerVersion: '10.0.0', target: 'TEST' } };")}'`, 'fc import'],
    [/from '\.\/globalSettings'/, `from '${settingsUrl}'`, 'globalSettings import'],
    [/from '\.\/localization'/, `from '${dataModule('export default { getMessage: (key) => key };')}'`, 'localization import'],
], 'globalUpdates');

let buttonHref;
let request;

globalThis.$ = (selector) => ({
    text() {},
    attr(name, update) {
        // like jQuery, does nothing when no element matches
        if (selector === '#button-documentation' && name === 'href' && buttonHref !== undefined) {
            buttonHref = update(0, buttonHref);
        }
    },
});
globalThis.$.ajax = (options) => { request = options; };

const { globalSettings } = await import(settingsUrl);
const { default: update } = await import(updatesUrl);

function fallBackWithButton(href) {
    buttonHref = href;
    update.firmwareVersion();
    assert.equal(globalSettings.docsTreeLocation, VERSION_DOCS);
    request.statusCode[404]();
    assert.equal(globalSettings.docsTreeLocation, MASTER_DOCS);
    return buttonHref;
}

test('the fallback corrects a button that links to the version docs', () => {
    assert.equal(fallBackWithButton(`${VERSION_DOCS}Failsafe.md`), `${MASTER_DOCS}Failsafe.md`);
});

test('the fallback keeps a wiki button', () => {
    assert.equal(fallBackWithButton(WIKI), WIKI);
});

test('the fallback works without a button', () => {
    assert.equal(fallBackWithButton(undefined), undefined);
});
