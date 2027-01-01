#!/usr/bin/env node
/**
 * MSP2_INAV_MIXER may end with the number of servo rules per mixer profile.
 * MSP2_INAV_SERVO_MIXER sends the rules of both profiles in one reply, so this
 * number decides which rules belong to profile 1 (active) and which to profile 2.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dataModule } from './helpers/dataModule.mjs';
import { makeHarness } from './helpers/harness.mjs';
import { makeMspLoader } from './helpers/mspHelperLoader.mjs';

const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'servo-mixer-rule-count.test.mjs', 'servo-rule-count-');
const { urls, realModuleUrl, loadMspHelper } = makeMspLoader(repoRoot, rewriteAndWrite);

const servoMixRuleUrl = realModuleUrl('js/servoMixRule.js');
const collectionUrl = rewriteAndWrite('js/servoMixerRuleCollection.js', [
    [/'\.\/servoMixRule'/, `'${servoMixRuleUrl}'`, './servoMixRule'],
], 'servoMixerRuleCollection');
const fcUrl = dataModule('export default { MIXER_CONFIG: {}, MOTOR_RULES: { setMotorCount() {} } };');

const { default: FC } = await import(fcUrl);
const { default: ServoMixerRuleCollection } = await import(collectionUrl);
const { default: MSPCodes } = await import(urls.mspCodes);
const { default: mspHelper } = await import(loadMspHelper({ FC: fcUrl, ServoMixRule: servoMixRuleUrl }));

FC.SERVO_RULES = new ServoMixerRuleCollection();
const SERVOS = 18;

function reply(code, bytes) {
    mspHelper.processData({ code, message_buffer: Uint8Array.from(bytes).buffer, callbacks: [] });
}

function replyMixer(reportedRuleCount) {
    reply(MSPCodes.MSP2_INAV_MIXER, [0, 0, 0, 1, 0, 0, 0, 1, SERVOS, ...reportedRuleCount]);
}

// The input of each rule is its profile, so a misfiled rule shows.
function replyRules(perProfile) {
    const rule = (profile) => [0, profile, 100, 0, 0, 0xff];
    reply(MSPCodes.MSP2_INAV_SERVO_MIXER, [1, 2].flatMap((profile) => Array(perProfile).fill(profile)).flatMap(rule));
}

for (const [name, reported, perProfile] of [
    ['42 rules per profile', [42], 42],
    ['firmware without the count', [], 2 * SERVOS],
]) {
    test(`${name}: exactly the rules of profile 1 are active`, () => {
        replyMixer(reported);
        replyRules(perProfile);
        assert.deepEqual(FC.SERVO_RULES.get().map((rule) => rule.getInput()), Array(perProfile).fill(1));
    });
}
