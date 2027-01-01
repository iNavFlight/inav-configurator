/**
 * Texts of the Modes & Radio Wizard: every key its files name is in the English locale file, and none is left over.
 * A missing or unused text fails no behaviour test, so this one searches the source.
 * Keys put together from a prefix and a code are checked per code by the tests of the module that has the codes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const scripts = (folder) => readdirSync(new URL(folder, root)).filter((file) => file.endsWith('.js')).map((file) => folder + file);
const FILES = ['tabs/auxiliary.html', 'tabs/auxiliary.js', ...scripts('js/').filter((file) => /^js\/(radio|glider)/.test(file)), ...scripts('js/radioSetup/')];
// put together without _: radioWizardRadioEditor.js (role) and radioSetup/reserved.js (key)
const JOINED = ['RadioCoreARM', 'RadioCoreSTAB', 'RadioCoreRTH', 'ChannelShared', 'ChannelSkipped'].map((key) => `auxiliaryRadioWizard${key}`);
const OURS = /^auxiliary(Radio|Glider)/;

test('every text has its key, every key its text', () => {
    const keys = Object.entries(JSON.parse(read('locale/en/messages.json'))).filter(([key]) => OURS.test(key));
    assert.deepEqual(keys.filter(([, { message }]) => !message.trim()), []);
    const texts = keys.map(([key]) => key);
    for (const language of readdirSync(new URL('locale/', root))) {
        assert.deepEqual(Object.keys(JSON.parse(read(`locale/${language}/messages.json`))).filter((key) => OURS.test(key) && !texts.includes(key)), [], language);
    }
    const named = [...new Set([...FILES.map(read).join('\n').matchAll(/["'`](auxiliary(?:Radio|Glider)\w+)["'`$]/g)].map((m) => m[1]))];
    const prefixes = named.filter((name) => name.endsWith('_'));
    const unknown = named.filter((name) => !name.endsWith('_') && !texts.includes(name));
    assert.deepEqual(unknown.filter((name) => !JOINED.some((key) => key.startsWith(name))), []);
    assert.deepEqual(JOINED.filter((key) => !texts.includes(key)), []);
    assert.deepEqual(prefixes.filter((prefix) => !texts.some((key) => key.startsWith(prefix))), []);
    assert.deepEqual(texts.filter((key) => !named.concat(JOINED).includes(key) && !prefixes.some((prefix) => key.startsWith(prefix))), []);
});
