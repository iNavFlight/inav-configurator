#!/usr/bin/env node
/**
 * Modes tab "Modes & Radio Wizard": stored state is normalized to safe defaults, and MSP DisplayPort is
 * detected from the serial port functions.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWizardState } from '../js/radioWizard.js';
import { hasMspDisplayPort, hasLegacyDjiPort } from '../js/osdVideoSystems.js';

test('nothing stored: wizard off, Horus style transmitter, English voice', () => {
    assert.deepEqual(normalizeWizardState(undefined), { enabled: false, transmitter: 'horus', voice: 'en' });
    assert.deepEqual(normalizeWizardState(null), { enabled: false, transmitter: 'horus', voice: 'en' });
    assert.deepEqual(normalizeWizardState('garbage'), { enabled: false, transmitter: 'horus', voice: 'en' });
});

test('stored state is kept, unknown transmitter and bad types fall back, the video system of earlier versions is dropped', () => {
    assert.deepEqual(
        normalizeWizardState({ enabled: true, transmitter: 'gx12', videoSystem: 'HDZERO', voice: false }),
        { enabled: true, transmitter: 'gx12', voice: false });
    assert.deepEqual(
        normalizeWizardState({ enabled: 'yes', transmitter: 'taranis', videoSystem: 3, voice: 0 }),
        { enabled: false, transmitter: 'horus', voice: 'en' });
});

test('MSP DisplayPort is detected from any serial port function list', () => {
    assert.equal(hasMspDisplayPort([{ functions: ['MSP'] }, { functions: ['GPS', 'MSP_DISPLAYPORT'] }]), true);
    assert.equal(hasMspDisplayPort([{ functions: ['MSP'] }, { functions: ['DJI_FPV'] }]), false);
    assert.equal(hasLegacyDjiPort([{ functions: ['MSP'] }, { functions: ['DJI_FPV'] }]), true);
    assert.equal(hasLegacyDjiPort([{ functions: ['MSP_DISPLAYPORT'] }]), false);
    assert.equal(hasLegacyDjiPort(undefined), false);
    assert.equal(hasMspDisplayPort([]), false);
    assert.equal(hasMspDisplayPort(undefined), false);
});
