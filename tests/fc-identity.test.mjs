#!/usr/bin/env node
/**
 * Per physical flight controller (js/fcIdentity.js): board identifier plus the MCU unique ID
 * (MSP_UID, three 32-bit words). Two airplanes with the same FC type keep separate entries;
 * without a unique ID nothing per FC is read or written.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fcUid, fcKey, readPerFc, writePerFc } from '../js/fcIdentity.js';

const fc = (board, uid) => ({ CONFIG: { boardIdentifier: board, uid } });

function memoryStore() {
    const data = {};
    return {
        data,
        get: (name, def) => (name in data ? JSON.parse(JSON.stringify(data[name])) : def),
        set: (name, value) => { data[name] = JSON.parse(JSON.stringify(value)); },
    };
}

test('key: board and the three words of the unique ID, as stored before', () => {
    assert.equal(fcKey(fc('MATEKF405', [4128812, 892350519, 3362116])), 'MATEKF405-4128812-892350519-3362116');
    assert.equal(fcKey(fc('SITL', [0, 1, 2])), 'SITL-0-1-2', 'the SITL reports 0, 1, 2');
    assert.deepEqual(fcUid(fc('SITL', [0, 1, 2])), [0, 1, 2]);
});

test('no unique ID, no key: not read yet, all zero, malformed', () => {
    assert.equal(fcKey(fc('MATEKF405', [0, 0, 0])), null, 'FC.CONFIG before MSP_UID');
    assert.equal(fcKey(fc('MATEKF405', undefined)), null);
    assert.equal(fcKey(fc('MATEKF405', [1, 2])), null);
    assert.equal(fcKey(fc('MATEKF405', [1, -2, 3])), null);
    assert.equal(fcKey({}), null);
    assert.equal(fcKey(null), null);
});

test('two airplanes with the same FC type: separate entries', () => {
    const store = memoryStore();
    const a = fc('MATEKF405', [11, 22, 33]);
    const b = fc('MATEKF405', [11, 22, 34]);
    assert.equal(writePerFc(store, 'servoWizardBuilds', a, { build: 'glider' }), true);
    assert.equal(writePerFc(store, 'servoWizardBuilds', b, { build: 'wing' }), true);
    assert.deepEqual(readPerFc(store, 'servoWizardBuilds', a), { build: 'glider' });
    assert.deepEqual(readPerFc(store, 'servoWizardBuilds', b), { build: 'wing' });
    writePerFc(store, 'servoWizardBuilds', a, null);
    assert.equal(readPerFc(store, 'servoWizardBuilds', a), null, 'removed');
    assert.deepEqual(readPerFc(store, 'servoWizardBuilds', b), { build: 'wing' }, 'the other one stays');
});

test('without a unique ID nothing is read or written', () => {
    const store = memoryStore();
    store.set('servoWizardBuilds', { 'MATEKF405-unknown': { build: 'old' } });
    const none = fc('MATEKF405', [0, 0, 0]);
    assert.equal(readPerFc(store, 'servoWizardBuilds', none), null, 'an entry of the former fallback key is never used');
    assert.equal(writePerFc(store, 'servoWizardBuilds', none, { build: 'x' }), false);
    assert.deepEqual(store.data.servoWizardBuilds, { 'MATEKF405-unknown': { build: 'old' } });
});

test('one place for the key: the servo wizard and the logic condition owners use js/fcIdentity.js', () => {
    for (const f of ['../tabs/servoWizard.js', '../js/servoWizardLcOwners.js']) {
        const src = readFileSync(new URL(f, import.meta.url), 'utf8');
        assert.match(src, /from '\.\/(\.\.\/js\/)?fcIdentity\.js'/, `${f} imports fcIdentity`);
        assert.doesNotMatch(src, /uid\.join\(|'unknown'/, `${f} builds no key of its own`);
    }
    const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
    assert.doesNotMatch(tab, /store\.get\(STORE_RUN, null\)/, 'the run is read per FC (readRun)');
    assert.match(tab, /if \(!fcKey\(\)\) \{\s*GUI\.log\(t\('servoWizardNoFcId'\)\);\s*return;/, 'no start without the unique ID');
});
