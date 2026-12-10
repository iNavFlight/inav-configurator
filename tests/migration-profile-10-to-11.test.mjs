#!/usr/bin/env node
/**
 * Tests for the INAV 10 → 11 migration profile, run through the real
 * MigrationHandler and the real js/migration/10_to_11.json.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/json-import-hook.mjs', import.meta.url);

const { default: MigrationHandler } = await import('../js/migration/migration_handler.js');

function migrate(lines, version = '10.0.0') {
    const backup = [`# Version: ${version}`, ...lines].join('\n');
    return MigrationHandler.migrateBackupData(backup, '11.0.0');
}

function bodyLines(result) {
    return result.migratedContent.split('\n').slice(1);
}

describe('10 → 11 migration', () => {

    test('a 10.x backup needs exactly the 10 → 11 profile', () => {
        const chain = MigrationHandler.buildMigrationChain('10.0.0', '11.0.0');
        assert.deepEqual(chain.map(p => `${p.fromVersion}->${p.toVersion}`), ['10->11']);
        assert.equal(MigrationHandler.hasMissingProfiles('# Version: 10.1.0\nsave', '11.0.0'), false);
    });

    test('the ICM426xx entry of acc_hardware gets its 11.0 name', () => {
        const result = migrate(['set acc_hardware = ICM42605']);
        assert.deepEqual(bodyLines(result), ['set acc_hardware = IXM426XX']);
        assert.equal(result.summary.totalChanges, 1);
    });

    test('other acc_hardware values and other settings are untouched', () => {
        const lines = ['set acc_hardware = BMI270', 'set acc_hardware = AUTO', 'set mag_hardware = QMC5883', 'save'];
        const result = migrate(lines);
        assert.deepEqual(bodyLines(result), lines);
        assert.equal(result.summary.totalChanges, 0);
    });

    test('i2c_speed, now one setting per bus, is dropped with a warning', () => {
        const result = migrate(['set i2c_speed = 800KHZ', 'set acc_hardware = ICM42605', 'save']);
        assert.deepEqual(bodyLines(result), ['set acc_hardware = IXM426XX', 'save']);
        assert.equal(result.summary.totalChanges, 2);
        assert.ok(result.summary.warnings.some(w => w.includes('i2c1_speed')));
    });
});
