#!/usr/bin/env node
/**
 * The Mixer Wizard's stop value must actually stop the motors. With reversible motors,
 * mincommand is full reverse, so stop has to lie inside the 3D deadband.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeRewriteAndWrite } from './helpers/rewriteAndWrite.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REVERSIBLE_MOTORS = 1 << 12;

let getWizardMotorOutputs;
let workDir;

before(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'mixer-wizard-motor-output-'));
    const bitHelperUrl = pathToFileURL(join(REPO_ROOT, 'js/bitHelper.js')).href;
    const url = makeRewriteAndWrite(REPO_ROOT, workDir, 'mixer-wizard-motor-output.test.mjs')('js/motorWizardOutput.js', [
        [/^import BitHelper from '\.\/bitHelper';$/m, `import BitHelper from '${bitHelperUrl}';`, 'import BitHelper'],
    ], 'motorWizardOutput');
    ({ getWizardMotorOutputs } = await import(url));
});

after(() => rmSync(workDir, { recursive: true, force: true }));

function fc({ features = 0, low = 1406, high = 1514, neutral = 1460, throttle = 50 } = {}) {
    return {
        FEATURES: features,
        MISC: { mincommand: 1000, maxthrottle: 1850 },
        REVERSIBLE_MOTORS: { deadband_low: low, deadband_high: high, neutral, deadband_throttle: throttle },
    };
}

describe('Mixer Wizard motor outputs', () => {
    test('normal motors stop at mincommand and ignore the 3D settings', () => {
        assert.deepEqual(getWizardMotorOutputs(fc()), { stop: 1000, spin: 1128 });
    });

    test('reversible motors stop at neutral and spin slowly forward', () => {
        assert.deepEqual(getWizardMotorOutputs(fc({ features: REVERSIBLE_MOTORS })), { stop: 1460, spin: 1595 });
    });

    test('spin clears both the 3D deadband and the throttle deadband', () => {
        const wideThrottle = getWizardMotorOutputs(fc({ features: REVERSIBLE_MOTORS, throttle: 150 }));
        assert.ok(wideThrottle.spin > 1650);
        const wide3d = getWizardMotorOutputs(fc({ features: REVERSIBLE_MOTORS, high: 1650 }));
        assert.ok(wide3d.spin > 1650);
    });

    for (const [low, high] of [[1499, 1500], [1500, 1500], [1514, 1406]]) {
        test(`deadband ${low}-${high} leaves no stop value`, () => {
            const { stop } = getWizardMotorOutputs(fc({ features: REVERSIBLE_MOTORS, low, high }));
            assert.equal(stop, null);
        });
    }

    test('the narrowest usable deadband stops strictly inside it', () => {
        const { stop } = getWizardMotorOutputs(fc({ features: REVERSIBLE_MOTORS, low: 1499, high: 1501 }));
        assert.equal(stop, 1500);
    });

    // The firmware treats the deadband limits themselves as spinning.
    for (const neutral of [1000, 1406, 1514, 1600]) {
        test(`neutral ${neutral} is not inside the deadband, so stop uses its middle`, () => {
            const { stop } = getWizardMotorOutputs(fc({ features: REVERSIBLE_MOTORS, neutral }));
            assert.equal(stop, 1460);
        });
    }
});
