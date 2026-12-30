#!/usr/bin/env node
/**
 * VTOL wizard: "Continue" after an interruption (ACTIONS.resume in tabs/servoWizard.js). A VTOL run
 * switches the mixer profiles itself (js/vtolWrite.js): its servo configs go back in either profile,
 * once, and nothing is written while armed or while the motor rules are not known. Held tilt servos
 * are let go first in any case (freeServosDisarmed).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { read } from './helpers/cut.mjs';
import { sameConfig } from '../js/servoWizardSession.js';

const tab = read('tabs/servoWizard.js');
const vtol = read('tabs/servoWizardVtol.js');
const part = (start, end, src = tab) => {
    const from = src.indexOf(start);
    assert.ok(from >= 0, start);
    return src.slice(from, src.indexOf(end, from) + end.length);
};
const SERVO = { min: 1000, max: 2000, middle: 1500, rate: 100 };

function interrupted({ armed = false, active = 1, known = true } = {}) {
    const before = [{ ...SERVO }, { ...SERVO }];
    const fc = { servo: [{ ...SERVO }, { ...SERVO, middle: 1700, rate: 0 }] };
    const log = [];
    const W = { page: 'interrupted', safety: { prop: true }, build: { vtol: {} }, mixerProfile: null, provisionalSaved: true, ramDirty: true,
        backup: { servoConfig: before, profiles: [{}, {}] }, pose: null, session: null, ownMotorRules: known ? [] : null, otherMotorRules: known ? [] : null,
        vtol: { holder: { release: async () => { log.push('holder'); } } } };
    const env = { W, sameConfig, isVtol: () => true, t: (k) => k, plain: (k) => k, problemText: (p) => p.code, continueTarget: async () => 'reboot', toReboot: () => { W.page = 'reboot'; },
        skipServoPages: () => {}, writeServoConfigs: async (c) => { log.push('servo configs'); fc.servo = structuredClone(c); },
        fcIo: { isArmed: async () => armed, readServoConfig: async () => fc.servo, mixerProfile: async () => active } };
    const source = [part('const motorSlotsKnown = ', ';\n'), part('function motorProblems(', '\n}'), part('async function requireRunProfile(', '\n}'),
        part('function requireMotorRules(', '\n}'), part('async function restoreRunRam(', '\n}'), part('async function releasePose(', '\n}'),
        part('async function freeServosDisarmed(', '\n}'), part('async function restoreServos(', '\n}', vtol), `const ACTIONS = { ${part('    resume: async () => {', '\n    },')} };`];
    const resume = new Function(...Object.keys(env), `${source.join('\n')}; return ACTIONS.resume;`)(...Object.values(env));
    return { W, fc, log, before, resume };
}

test('in either mixer profile: the servo configs go back once, then the reboot page', async () => {
    for (const active of [0, 1]) {
        const s = interrupted({ active });
        await s.resume();
        assert.deepEqual([s.log, s.fc.servo, s.W.page, s.W.ramDirty], [['holder', 'holder', 'servo configs'], s.before, 'reboot', false], `profile ${active}`);
    }
});

test('armed: the tilt servos let go, nothing written, the page stays', async () => {
    const s = interrupted({ armed: true });
    await assert.rejects(s.resume(), { message: 'servoWizardArmed' });
    assert.deepEqual([s.log, s.W.page], [['holder'], 'interrupted']);
});

test('motor rules not known: refused, only the tilt servos let go', async () => {
    const s = interrupted({ known: false });
    await assert.rejects(s.resume(), { message: 'MOTOR_RULES_UNKNOWN' });
    assert.deepEqual(s.log, ['holder']);
});
