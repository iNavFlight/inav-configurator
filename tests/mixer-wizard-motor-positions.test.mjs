#!/usr/bin/env node
/**
 * The Mixer Wizard writes motorMixer[i] for the arm the user clicked
 * (tabs/mixer.js, onPositionClicked). So the click target at index i of
 * WIZARD_MOTOR_POSITIONS must lie on the arm of motorMixer[i], in the
 * direction of that rule's roll/pitch weights.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeHarness } from './helpers/harness.mjs';

const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'mixer-wizard-motor-positions.test.mjs', 'wizard-positions-');

const helpersUrl = pathToFileURL(join(repoRoot, 'js/helpers.js')).href;
const servoRuleUrl = pathToFileURL(join(repoRoot, 'js/servoMixRule.js')).href;
const motorRuleUrl = rewriteAndWrite('js/motorMixRule.js',
    [[/'\.\/helpers'/, `'${helpersUrl}'`, './helpers']], 'motorMixRule');
const modelUrl = rewriteAndWrite('js/model.js', [
    [/'\.\/motorMixRule'/, `'${motorRuleUrl}'`, './motorMixRule'],
    [/'\.\/servoMixRule'/, `'${servoRuleUrl}'`, './servoMixRule'],
], 'model');
const { mixer } = await import(modelUrl);

// The table lives inside the tab's initialize(), so take its literal from the source.
const mixerSource = readFileSync(join(repoRoot, 'tabs/mixer.js'), 'utf8');
const literal = mixerSource.match(/const WIZARD_MOTOR_POSITIONS = (\{[\s\S]*?\});/);
assert.ok(literal, 'WIZARD_MOTOR_POSITIONS not found in tabs/mixer.js');
const WIZARD_MOTOR_POSITIONS = new Function(`return ${literal[1]};`)();

for (const [image, positions] of Object.entries(WIZARD_MOTOR_POSITIONS)) {
    test(`${image}: every click target sits on the arm of its rule`, () => {
        const rules = mixer.getList().find(m => m.image === image).motorMixer;
        assert.equal(positions.length, rules.length);
        rules.forEach((rule, i) => {
            // Image y grows to the rear, x to the right; negative roll means a right arm.
            const want = Math.atan2(rule.getPitch(), -rule.getRoll());
            const got = Math.atan2(positions[i].y - 100, positions[i].x - 100);
            const off = Math.abs(((want - got) * 180 / Math.PI + 540) % 360 - 180);
            // A-tail arms sit 34 degrees off their rule direction, the steepest of all frames
            assert.ok(off < 40, `motor ${i + 1} is ${off.toFixed(0)} degrees off its arm`);
        });
    });
}
