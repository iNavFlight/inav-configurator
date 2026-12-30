#!/usr/bin/env node
/**
 * Servo wizard: every motor mixer that can be on the FC against every drive of the build, with an empty
 * and with a multirotor's other mixer profile. One test per rule, all fields in it. The page's own
 * functions are cut out of tabs/servoWizard.js; slots are the firmware's, twelve in each profile.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { read } from './helpers/cut.mjs';
import { loadMixerModel } from './helpers/mixerModel.mjs';
import * as G from '../js/servoWizardGenerator.js';
import * as S from '../js/servoWizardSession.js';
import { answeredMotorRule } from './helpers/firmwareMotor.mjs';

const { allPresets } = await loadMixerModel(import.meta.url, 'servo-wizard-motor-matrix.test.mjs', 'servo-wizard-motor-matrix-');
const m = (throttle, roll = 0, pitch = 0, yaw = 0) => ({ throttle, roll, pitch, yaw });
const slots = (rules) => Array.from({ length: 12 }, (_, i) => rules[i] || m(0));
const runs = (list) => list.flatMap((r, i) => (r.throttle > 0 ? [i] : []));
// mixer.c computeMotorCount
const outputs = (own, other) => { let n = 0; while (n < 12 && (own[n].throttle || other[n].throttle)) n++; return n; };

const [L, R, HOLD] = [m(1, 0, 0, 0.3), m(1, 0, 0, -0.3), m(-1)];
const QUAD = [m(1, -1, 1, -1), m(1, -1, -1, 1), m(1, 1, 1, 1), m(1, 1, -1, -1)];
const MIXERS = {
    ...Object.fromEntries(allPresets.map((p) => [`preset ${p.id}`, (p.motorMixer || []).map((r) => m(r.getThrottle(), r.getRoll(), r.getPitch(), r.getYaw()))])),
    empty: [], 'one tuned': [m(0.9)], 'one, roll': [m(1, 0.5)], 'one, yaw': [L], 'two R L': [R, L], 'two, no yaw': [m(1), m(1)], 'two, same yaw': [L, L], 'two, one yaw': [L, m(1)],
    'two tuned': [m(1, 0, 0, 0.2), m(0.95, 0, 0, -0.25)], 'two R L, roll': [m(1, -1, 0, -0.3), m(1, 1, 0, 0.3)], 'two, pitch, no yaw': [m(1, 0, 1), m(1, 0, 1)], 'three, no yaw': [m(1), m(1), m(1)],
    'four on the wing': [L, m(1, 0, 0, 0.15), m(1, 0, 0, -0.15), R], 'pusher on 5': [HOLD, HOLD, HOLD, HOLD, m(1)], 'pusher on 5, yaw': [HOLD, HOLD, HOLD, HOLD, L], 'second output': [HOLD, m(1)],
    'one, placeholder': [m(1), HOLD], 'one, placeholder, one': [m(1), HOLD, m(1)], 'twins on 3 and 4': [HOLD, HOLD, R, L], 'twins behind a held quad': [...QUAD.map((r) => ({ ...r, throttle: -1 })), R, L],
    'twins behind weights': [m(-1, 1, 1), m(-1, -1, 1), R, L], 'two, roll, one yaw': [m(1, 0.5), L], 'quad behind a placeholder': [HOLD, ...QUAD], 'gap 5': [m(0), m(0), m(0), m(0), m(1)], 'gap 1 3': [m(1), m(0), m(1)],
};
const BUILDS = ['none', 'nose', 'mast', 'twin', 'twinTractor'].flatMap((drive) => (drive.startsWith('twin') ? [null, 0, 50] : [null])
    .flatMap((diffThrust) => [1, -1].map((sign) => ({ drive, diffThrust, sign }))));

const tab = read('tabs/servoWizard.js');
const part = (start, end) => { const i = tab.indexOf(start); assert.ok(i >= 0, start); return tab.slice(i, tab.indexOf(end, i) + end.length); };
const W = { otherRules: [], pwmOutput: true };
const FC = { MIXER_CONFIG: { platformType: 1 }, SERVO_CONFIG: [], MOTOR_RULES: { getMotorCount: () => 12 }, motorsUseTimers: () => false };
const env = { ...G, ...S, W, FC, onAirplane: () => true, isVtol: () => false, outputWanted: () => false, isSitl: () => false, readServoRulesPlain: () => [], readMotorRulesPlain: () => W.ownMotorRules.filter((r) => r.throttle) };
const page = new Function(...Object.keys(env), `${['function preflightProblems(', 'function motorProblems(', 'function motorSign(', 'function motorPlanFor(', 'function motorPlanWrites(', 'function backupMotorCount(', 'function motorPads(',
    'function motorsFreed(', 'function provisionalFrees(', 'function abortFrees('].map((s) => part(s, '\n}')).join('\n')}
${['const motorCount = ', 'const motorSlotsKnown = ', 'const otherMotors = ', 'const motorBuild = ', 'const motorRulesBefore = ', 'const fewerMotorRules = '].map((s) => part(s, ';\n')).join('')}
return { preflightProblems, motorPlanFor, motorPlanWrites, provisionalFrees, abortFrees };`)(...Object.values(env));

// as the FC answers it after the writes
const write = (list, writes) => { const out = [...list]; writes.forEach(({ index, ...r }) => { out[index] = answeredMotorRule(r); }); return out; };

// One run: the FC's slots before and after, what the page asks, the slots after "Abort and restore" and after a resumed run
function run(own, other, build) {
    FC.MIXER_CONFIG.yawMotorDirection = build.sign < 0 ? 1 : 0;
    Object.assign(W, { build: G.normalizeBuild({ drive: build.drive, diffThrust: build.diffThrust }), backup: null, provisionalSaved: false, motorSlots: 0, ownMotorRules: own, otherMotorRules: other });
    if (page.preflightProblems().length) return null;
    W.backup = { version: 2, motorRules: env.readMotorRulesPlain() };
    const plan = page.motorPlanFor(W.build);
    const asked = !!page.provisionalFrees();
    const after = write(own, page.motorPlanWrites(plan));
    Object.assign(W, { ownMotorRules: after, provisionalSaved: true, motorSlots: plan.slots });
    const abortAsked = !!page.abortFrees();
    const resumed = write(after, page.motorPlanWrites(page.motorPlanFor(W.build)));
    return { before: own, after, asked, abortAsked, resumed, restored: plan.slots ? write(after, S.motorRestoreWrites(W.backup.motorRules, plan.slots)) : after };
}

const FIELDS = Object.entries(MIXERS).flatMap(([name, rules]) => [['', []], [', other: Quad X', QUAD]].flatMap(([label, other]) => BUILDS.map((build) => (
    { name: `${name}${label} | ${build.drive} ${build.diffThrust ?? ''} ${build.sign}`, build, other: slots(other), ...(run(slots(rules).map(answeredMotorRule), slots(other).map(answeredMotorRule), build) || { refused: true }) }))));
const accepted = FIELDS.filter((f) => !f.refused);

function rule(name, broken, of = accepted) {
    test(name, () => {
        assert.ok(of.length > 50, 'fields to look at');
        const bad = of.filter(broken).map((f) => f.name);
        assert.equal(bad.length, 0, `${bad.length} of ${of.length} fields: ${bad.slice(0, 5).join('; ')}`);
    });
}

rule('no running motor keeps a roll or pitch weight, an only motor no yaw weight', ({ after }) => {
    const motors = after.filter((r) => r.throttle > 0);
    return motors.some((r) => r.roll || r.pitch) || (motors.length === 1 && motors[0].yaw !== 0);
});

rule('no drive: a mixer with roll or pitch loses its yaw weights too, one with yaw alone keeps them', ({ before, after }) => {
    const tilted = before.some((r) => r.throttle > 0 && (r.roll || r.pitch));
    const motors = runs(before);
    return motors.some((i) => after[i].yaw !== (tilted || motors.length === 1 ? 0 : before[i].yaw) || after[i].throttle !== before[i].throttle);
}, accepted.filter((f) => f.build.drive === 'none'));

rule('placeholders stay as they are, weights and all', ({ before, after }) => before.some((r, i) => r.throttle < 0 && JSON.stringify(r) !== JSON.stringify(after[i])));

rule('no running motor moves to another slot, and the throttle never comes to a motor of the other profile', ({ before, after, other }) => {
    const [was, is] = [runs(before), runs(after)];
    const moved = !is.every((i) => was.includes(i)) && !was.every((i) => is.includes(i)); // one motor may become two
    return moved || is.some((i) => other[i].throttle > 0 && !was.includes(i));
});

// Two motors keep their yaw signs, known or not. New rules have the preset's: motor 1 on the left
rule('two wing motors: their sides are not guessed anew', ({ before, after, build }) => {
    const signs = (list) => runs(list).map((i) => Math.sign(list[i].yaw));
    const [was, is] = [signs(before), signs(after)];
    if (was.length < 2) return build.diffThrust !== 0 && String(is) !== String([build.sign, -build.sign]);
    return was.length === 2 && !is.every((s, i) => s === was[i] || (s === 0 && build.diffThrust === 0));
}, accepted.filter((f) => f.build.drive.startsWith('twin')));

rule('fewer motor outputs after a reboot: the page asks before it, also before the one of "Abort and restore"', ({ before, after, other, asked, abortAsked }) => {
    const [was, is] = [outputs(before, other), outputs(after, other)];
    return (is < was && !asked) || (was < is && !abortAsked);
});

rule('"Abort and restore" brings every slot back, a resumed run ends with the same rules', ({ before, after, restored, resumed }) => (
    JSON.stringify(restored) !== JSON.stringify(before) || JSON.stringify(resumed) !== JSON.stringify(after)));

test('refused, not guessed: gaps, unclear placeholders, motors in both profiles; a plain mixer never', () => {
    const refused = (name, drive) => FIELDS.filter((f) => f.name.startsWith(`${name} | ${drive} `)).every((f) => f.refused);
    for (const [name, drive] of [['gap 5', 'nose'], ['gap 1 3', 'none'], ['one, placeholder, one', 'nose'], ['quad behind a placeholder', 'twin'], ['pusher on 5', 'twin'], ['empty, other: Quad X', 'nose'], ['preset 3, other: Quad X', 'nose'], ['preset 3, other: Quad X', 'twin']]) {
        assert.ok(refused(name, drive), `${name} ${drive}`);
    }
    // the VTOL of docs/VTOL.md: its pusher fits
    for (const name of ['pusher on 5', 'pusher on 5, other: Quad X']) {
        const fields = FIELDS.filter((f) => f.name.startsWith(`${name} | nose `));
        assert.ok(fields.length && fields.every((f) => !f.refused), name);
    }
    const plain = FIELDS.filter((f) => f.refused && !f.name.includes('other: Quad X') && !/^gap|placeholder|pusher on 5|second output|twins (on|behind)/.test(f.name));
    assert.deepEqual(plain.map((f) => f.name), []);
    for (const f of accepted.filter((x) => runs(x.other).length)) assert.deepEqual(f.after, f.before, `${f.name}: nothing is written`);
});
