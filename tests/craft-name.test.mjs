#!/usr/bin/env node
/**
 * Craft name of the first-start dialog (js/craftName.js): what both the INAV OSD and an
 * EdgeTX color radio can show. Expected values by hand from the rules in the module.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CRAFT_NAME_MAX, cleanCraftName, isValidCraftName, craftNameForDisplay, craftNamePayload } from '../js/craftName.js';

test('upper case, allowed characters only', () => {
    assert.equal(cleanCraftName('Asw 28'), 'ASW 28');
    assert.equal(cleanCraftName('ka-8b_v2.1+#'), 'KA-8B_V2.1+#');
    assert.equal(cleanCraftName('Fox/ä:"x"'), 'FOXX');
    assert.equal(cleanCraftName('   Wing'), 'WING', 'no leading spaces');
});

test('at most 15 characters (EdgeTX color radio), INAV takes 16', () => {
    assert.equal(CRAFT_NAME_MAX, 15);
    assert.equal(cleanCraftName('ABCDEFGHIJKLMNOPQRS'), 'ABCDEFGHIJKLMNO');
});

test('empty and odd input', () => {
    assert.equal(cleanCraftName(undefined), '');
    assert.equal(cleanCraftName(null), '');
    assert.equal(cleanCraftName(42), '42');
});

test('valid: something besides spaces, nothing to clean', () => {
    assert.equal(isValidCraftName('ASW 28'), true);
    assert.equal(isValidCraftName(''), false);
    assert.equal(isValidCraftName('   '), false);
    assert.equal(isValidCraftName('asw'), false, 'lower case is cleaned first');
    assert.equal(isValidCraftName('A'.repeat(16)), false);
    assert.equal(isValidCraftName(null), false);
});

test('display: no trailing spaces', () => {
    assert.equal(craftNameForDisplay('ASW 28  '), 'ASW 28');
    assert.equal(craftNameForDisplay(undefined), '');
});

test('MSP_SET_NAME payload: one byte per character, as mspHelper.setCraftName', () => {
    assert.deepEqual(craftNamePayload('ASW 28'), [65, 83, 87, 32, 50, 56]);
    assert.deepEqual(craftNamePayload(''), []);
    assert.deepEqual(craftNamePayload(undefined), []);
});
