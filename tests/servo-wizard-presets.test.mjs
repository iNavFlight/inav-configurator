#!/usr/bin/env node
/**
 * Servo wizard for every enabled fixed-wing preset of js/model.js (W5, W6):
 *   one motor: 8 Flying Wing, 35 Flying Wing with rudder, 14 Airplane with tail, 28 Airplane with V-tail,
 *   29 the same with a single aileron servo, 30 Airplane without rudder;
 *   two motors: 27, 36, 26, 34 and 37 in the same order (29 has none).
 * Expected values are written by hand:
 *   - servo functions (which inputs each servo follows) and motor rules copied from
 *     js/model.js (presets 8, 27, 35, 36, 14, 26, 28, 34, 29, 30, 37);
 *   - signs from the generator's convention (js/servoWizardGenerator.js header):
 *     ROLL > 0 = roll right, PITCH > 0 = pitch down, YAW < 0 = yaw right;
 *     flap +1 = trailing edge up; one servo for both ailerons: +1 = right up, left down;
 *   - motor outputs at boot: motor slots used in any mixer profile from slot 0 up to the
 *     first unused one (inav mixer.c:125-146), servos after them (pwm_mapping.c).
 * Model frame of the 3D model: +X right, +Y up, +Z aft.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
    normalizeBuild, buildSurfaces, generate, buildMixer, controlChecks, presetFor, planMotorRules,
    motorOutputCount, motorRulesFor, TAIL, DRIVE, DIFFERENTIAL,
} from '../js/servoWizardGenerator.js';
import {
    makeBackup, restoreMismatches, motorRestoreWrites, provisionalNeeded, resumePlan, motorRulePayload,
} from '../js/servoWizardSession.js';
import { mmixLines, directionsFor, wizardPreview, DIRECTIONS } from '../js/servoWizardUi.js';
import { describeBuild, jointAngle } from '../js/vehicle3dModel.js';
import { createVehicleModel } from '../js/vehicle3dScene.js';
import { renderAvatar } from '../js/servoWizardAvatar.js';
import { turn } from './helpers/vehicle3d.mjs';

const en = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url)));
const de = JSON.parse(readFileSync(new URL('../locale/de/messages.json', import.meta.url)));

const ROLL = 0, PITCH = 1, YAW = 2;
const m = (throttle, roll, pitch, yaw) => ({ throttle, roll, pitch, yaw });
const ONE_MOTOR = [m(1, 0, 0, 0)];

// One build per preset, and what js/model.js has for that preset
const CASES = [
    { preset: 8, build: { tail: 'none', ailerons: 1, drive: 'pusher' },
        functions: [[ROLL, PITCH], [ROLL, PITCH]], motors: [m(1, 0, 0, 0)],
        rules: { elevon1L: [[ROLL, -50], [PITCH, -50]], elevon1R: [[ROLL, 50], [PITCH, -50]] } },
    { preset: 27, build: { tail: 'none', ailerons: 1, drive: 'twin' },
        functions: [[ROLL, PITCH], [ROLL, PITCH]], motors: [m(1, 0, 0, 0.1), m(1, 0, 0, -0.1)],
        rules: { elevon1L: [[ROLL, -50], [PITCH, -50]], elevon1R: [[ROLL, 50], [PITCH, -50]] } },
    { preset: 35, build: { tail: 'wingRudder', ailerons: 1, drive: 'pusher' },
        functions: [[ROLL, PITCH], [ROLL, PITCH], [YAW]], motors: [m(1, 0, 0, 0)],
        rules: { elevon1L: [[ROLL, -50], [PITCH, -50]], elevon1R: [[ROLL, 50], [PITCH, -50]], rudder: [[YAW, -100]] } },
    { preset: 36, build: { tail: 'wingRudder', ailerons: 1, drive: 'twin' },
        functions: [[ROLL, PITCH], [ROLL, PITCH], [YAW]], motors: [m(1, 0, 0, 0.1), m(1, 0, 0, -0.1)],
        rules: { elevon1L: [[ROLL, -50], [PITCH, -50]], elevon1R: [[ROLL, 50], [PITCH, -50]], rudder: [[YAW, -100]] } },
    { preset: 14, build: { tail: 'conventional', ailerons: 1, differential: 'none', drive: 'nose' },
        functions: [[PITCH], [ROLL], [ROLL], [YAW]], motors: [m(1, 0, 0, 0)],
        rules: { aileron1L: [[ROLL, -100]], aileron1R: [[ROLL, 100]], elevator: [[PITCH, -100]], rudder: [[YAW, -100]] } },
    { preset: 26, build: { tail: 'conventional', ailerons: 1, differential: 'none', drive: 'twin' },
        functions: [[PITCH], [ROLL], [ROLL], [YAW]], motors: [m(1, 0, 0, 0.3), m(1, 0, 0, -0.3)],
        rules: { aileron1L: [[ROLL, -100]], aileron1R: [[ROLL, 100]], elevator: [[PITCH, -100]], rudder: [[YAW, -100]] } },
    { preset: 28, build: { tail: 'vtail', ailerons: 1, differential: 'none', drive: 'nose' },
        functions: [[ROLL], [ROLL], [PITCH, YAW], [PITCH, YAW]], motors: [m(1, 0, 0, 0)],
        rules: { aileron1L: [[ROLL, -100]], aileron1R: [[ROLL, 100]], vtailL: [[PITCH, -50], [YAW, -50]], vtailR: [[PITCH, -50], [YAW, 50]] } },
    { preset: 34, build: { tail: 'vtail', ailerons: 1, differential: 'none', drive: 'twin' },
        functions: [[ROLL], [ROLL], [PITCH, YAW], [PITCH, YAW]], motors: [m(1, 0, 0, 0.3), m(1, 0, 0, -0.3)],
        rules: { aileron1L: [[ROLL, -100]], aileron1R: [[ROLL, 100]], vtailL: [[PITCH, -50], [YAW, -50]], vtailR: [[PITCH, -50], [YAW, 50]] } },
    { preset: 29, build: { tail: 'vtail', singleAileron: true, drive: 'nose' },
        functions: [[ROLL], [PITCH, YAW], [PITCH, YAW]], motors: [m(1, 0, 0, 0)],
        rules: { aileron: [[ROLL, 100]], vtailL: [[PITCH, -50], [YAW, -50]], vtailR: [[PITCH, -50], [YAW, 50]] } },
    { preset: 30, build: { tail: 'noRudder', ailerons: 1, differential: 'none', drive: 'nose' },
        functions: [[PITCH], [ROLL], [ROLL]], motors: [m(1, 0, 0, 0)],
        rules: { aileron1L: [[ROLL, -100]], aileron1R: [[ROLL, 100]], elevator: [[PITCH, -100]] } },
    { preset: 37, build: { tail: 'noRudder', ailerons: 1, differential: 'none', drive: 'twin' },
        functions: [[PITCH], [ROLL], [ROLL]], motors: [m(1, 0, 0, 0.3), m(1, 0, 0, -0.3)],
        rules: { aileron1L: [[ROLL, -100]], aileron1R: [[ROLL, 100]], elevator: [[PITCH, -100]] } },
];

const functionSet = (lists) => lists.map((l) => [...l].sort().join(',')).sort();

describe('every enabled fixed-wing preset has a build', () => {
    for (const c of CASES) {
        test(`preset ${c.preset}: appliedMixerPreset, servo functions, signs, motor rules`, () => {
            assert.equal(presetFor(c.build), c.preset);
            const { surfaces } = buildSurfaces(c.build);
            assert.deepEqual(functionSet(surfaces.map((s) => s.rules.map((r) => r.input))), functionSet(c.functions));
            const got = Object.fromEntries(surfaces.map((s) => [s.id, s.rules.map((r) => [r.input, r.weight])]));
            assert.deepEqual(got, c.rules);
            // the FC had one motor before (as after any single-motor preset)
            const plan = planMotorRules(c.build, ONE_MOTOR);
            assert.deepEqual(plan.rules, c.motors);
            assert.equal(plan.write, c.motors.length !== 1, 'one motor is kept, two are written');
        });
    }

    test('builds of the earlier wizard keep their preset: 14 or 28 for every drive', () => {
        for (const drive of ['none', 'nose', 'mast', 'edf']) {
            assert.equal(presetFor({ tail: 'conventional', drive }), 14, drive);
            assert.equal(presetFor({ tail: 'vtail', drive }), 28, drive);
            // older stored builds have no singleAileron field
            assert.equal(presetFor({ tail: 'vtail', drive, ailerons: 2, flaps: 1 }), 28, drive);
        }
    });

    test('no exact preset: single aileron with a conventional tail -> 14 (no rudder with twin has its own, 37)', () => {
        assert.equal(presetFor({ tail: 'conventional', singleAileron: true }), 14);
        assert.equal(presetFor({ tail: 'noRudder', drive: 'twin' }), 37);
        assert.equal(presetFor({ tail: 'vtail', singleAileron: true, drive: 'twin' }), 34);
    });

    test('default build unchanged: differential by rules, elevator and rudder (rules by hand)', () => {
        const got = Object.fromEntries(buildSurfaces({}).surfaces.map((s) => [s.id, s.rules.map((r) => [r.input, r.weight])]));
        assert.deepEqual(got, {
            aileron1L: [[24, -100], [23, -60]], aileron1R: [[23, 100], [24, 60]],
            elevator: [[PITCH, -100]], rudder: [[YAW, -100]],
        });
    });
});

describe('flying wing', () => {
    test('elevons with segments: factor on roll and pitch, roll opposite, pitch the same', () => {
        const { surfaces } = buildSurfaces({ tail: 'none', ailerons: 2, aileronFactors: [60, 100] });
        const got = Object.fromEntries(surfaces.map((s) => [s.id, s.rules.map((r) => [r.input, r.weight])]));
        assert.deepEqual(got, {
            elevon1L: [[ROLL, -30], [PITCH, -30]], elevon2L: [[ROLL, -50], [PITCH, -50]],
            elevon1R: [[ROLL, 30], [PITCH, -30]], elevon2R: [[ROLL, 50], [PITCH, -50]],
        });
        assert.ok(surfaces.every((s) => s.role === 'elevon' && s.kind === 'flap'));
    });

    test('flaps, butterfly, camber and differential are refused; spoilers, gear, gimbal, free channels and drive stay', () => {
        const b = normalizeBuild({ tail: 'none', ailerons: 0, flaps: 2, butterfly: true, camberFlaps: true, fullSpanAilerons: true, snapFlaps: true,
            differential: 'rules', singleAileron: true, spoilers: 'wing', gear: true, gimbal: { axes: 2, source: 'rc' },
            free: ['Licht'], drive: 'pusher' });
        assert.equal(b.ailerons, 1, 'at least one elevon per side');
        assert.equal(b.flaps, 0);
        assert.equal(b.butterfly, false);
        assert.equal(b.camberFlaps, false);
        assert.equal(b.fullSpanAilerons, false);
        assert.equal(b.snapFlaps, false);
        assert.equal(b.singleAileron, false);
        assert.equal(b.differential, DIFFERENTIAL.NONE);
        assert.equal(b.drive, DRIVE.PUSHER);
        assert.equal(b.channels.camber, undefined, 'no camber channel handed out');
        const g = generate(b);
        assert.ok(g.ok, JSON.stringify(g.problems));
        const roles = g.surfaces.map((s) => s.role);
        assert.deepEqual([...new Set(roles)].sort(), ['elevon', 'free', 'gear', 'gimbal', 'spoiler']);
        assert.ok(!g.surfaces.some((s) => s.rules.some((r) => r.input === 14)), 'no FEATURE_FLAPS rule');
        assert.equal(g.build.butterfly, false, 'hasFlaps stays off');
    });

    test('control checks: roll opposite, pitch down both trailing edges down, no yaw check', () => {
        const checks = controlChecks(generate({ tail: 'none', ailerons: 1, drive: 'twin' }));
        const by = Object.fromEntries(checks.map((c) => [c.id, c.expected]));
        assert.deepEqual(Object.keys(by).sort(), ['pitchDown', 'rollLeft', 'rollRight']);
        assert.deepEqual(by.rollRight, { elevon1L: -1, elevon1R: 1 });
        assert.deepEqual(by.rollLeft, { elevon1L: 1, elevon1R: -1 });
        assert.deepEqual(by.pitchDown, { elevon1L: -1, elevon1R: -1 });
    });

    test('elevons keep their own endpoints (no aileron differential)', () => {
        const g = generate({ tail: 'none', ailerons: 1 });
        const cfg = { 1: { min: 1100, max: 1950, middle: 1500 }, 2: { min: 1000, max: 2000, middle: 1520 } };
        const r = buildMixer(g, [{ surface: 'elevon1R', measured: -1 }, { surface: 'elevon1L', measured: 1 }], { servoConfig: cfg });
        assert.deepEqual(r.servos.map((s) => [s.index, s.min, s.max, s.middle, s.rate]), [[1, 1100, 1950, 1500, -100], [2, 1000, 2000, 1520, 100]]);
    });
});

describe('single aileron servo and fin without rudder', () => {
    test('one surface for both ailerons, no differential, no camber, no aileron butterfly', () => {
        const b = normalizeBuild({ tail: 'vtail', singleAileron: true, ailerons: 3, differential: 'endpoints', camberAilerons: true, flaps: 1 });
        assert.equal(b.ailerons, 1);
        assert.equal(b.differential, DIFFERENTIAL.NONE);
        assert.equal(b.camberAilerons, undefined, 'camber on the ailerons is gone');
        const ail = buildSurfaces(b).surfaces.find((s) => s.role === 'aileron');
        assert.deepEqual([ail.id, ail.side, ail.both], ['aileron', null, true]);
        assert.deepEqual(ail.rules, [{ input: ROLL, weight: 100 }], 'flaps butterfly does not touch the single aileron');
    });

    test('identification: the answers name both sides; "right down" above middle reverses the servo', () => {
        const g = generate({ tail: 'vtail', singleAileron: true });
        const ail = g.surfaces.find((s) => s.id === 'aileron');
        assert.deepEqual(directionsFor(ail), [[1, 'servoWizardDirRightUp'], [-1, 'servoWizardDirRightDown']]);
        assert.deepEqual(directionsFor(g.surfaces.find((s) => s.id === 'vtailL')), DIRECTIONS.flap);
        const r = buildMixer(g, [{ surface: 'aileron', measured: -1 }, { surface: 'vtailL', measured: 1 }, { surface: 'vtailR', measured: 1 }]);
        assert.deepEqual(r.servos.map((s) => s.rate), [-100, 100, 100]);
        assert.deepEqual(r.rules.filter((x) => x.target === 1), [{ target: 1, input: ROLL, rate: 100, speed: 0, condition: -1 }]);
    });

    test('control check roll right: the aileron +1 (right up, left down)', () => {
        const by = Object.fromEntries(controlChecks(generate({ tail: 'vtail', singleAileron: true })).map((c) => [c.id, c.expected]));
        assert.deepEqual(by.rollRight, { aileron: 1 });
        assert.deepEqual(by.yawRight, { vtailL: 1, vtailR: -1 });
    });

    test('no rudder: elevator only, no yaw check', () => {
        const g = generate({ tail: 'noRudder' });
        assert.ok(!g.surfaces.some((s) => s.role === 'rudder'));
        assert.ok(!controlChecks(g).some((c) => c.id === 'yawRight'));
    });

    test('all direction and role texts exist in English and German', () => {
        const keys = [...new Set(Object.values(DIRECTIONS).flat().map((d) => d[1]))];
        keys.push('servoWizardRole_elevon', 'servoWizardRole_aileronBoth', 'servoWizardPart_motorRules', 'servoWizardControlTwin', 'servoWizardDiffThrustOtherProfile', 'servoWizardProblem_MOTOR_RULES_UNKNOWN', 'servoWizardContinueRefused', 'servoWizardOtherMixerProfile', 'servoWizardNoAirplaneProfile', 'servoWizardMotorShared', 'servoWizardControlTwinOneWay', 'servoWizardMotorSidesKept', 'servoWizardMotorRulesLeftYaw',
            'servoWizardDriveTwin', 'servoWizardDriveTwinTractor', 'servoWizardDrivePusher', 'servoWizardDriveNose',
            'servoWizardProblem_NO_AIRFRAME_PRESET');
        for (const k of keys) {
            assert.ok(en[k] && en[k].message, `en ${k}`);
            assert.ok(de[k] && de[k].message, `de ${k}`);
        }
    });
});

describe('motor rules', () => {
    test('two wing motors on a wing: preset 27 rules, both slots written', () => {
        assert.deepEqual(planMotorRules({ tail: 'none', drive: 'twin' }, []), { rules: [m(1, 0, 0, 0.1), m(1, 0, 0, -0.1)], write: true, slots: 2 });
    });

    test('tuned twin rules that steer both ways are kept in any order; one-way ones stay too', () => {
        const tuned = [m(1, 0, 0, 0.2), m(1, 0, 0, -0.2)];
        assert.deepEqual(planMotorRules({ drive: 'twin' }, tuned), { rules: tuned, write: false, slots: 0 });
        const reversed = [m(1, 0, 0, -0.3), m(1, 0, 0, 0.3)];
        assert.deepEqual(planMotorRules({ drive: 'twin' }, reversed), { rules: reversed, write: false, slots: 0 });
        const oneWay = [m(1, 0, 0, 0.3), m(1, 0, 0, 0.3)];
        assert.deepEqual(planMotorRules({ drive: 'twin' }, oneWay), { rules: oneWay, write: false, slots: 0 });
    });

    test('back to one motor: slot 2 is written unused; no drive leaves the motor rules alone', () => {
        const two = [m(1, 0, 0, 0.3), m(1, 0, 0, -0.3)];
        assert.deepEqual(planMotorRules({ drive: 'nose' }, two), { rules: [m(1, 0, 0, 0)], write: true, slots: 2 });
        assert.deepEqual(planMotorRules({ drive: 'none' }, two), { rules: two, write: false, slots: 0 });
        assert.equal(motorRulesFor({ drive: 'none' }), null);
    });

    test('motor outputs: the larger profile, counted up to the first unused slot', () => {
        assert.equal(motorOutputCount([m(1, 0, 0, 0)], [m(1, 0, 0, 0.3), m(1, 0, 0, -0.3)]), 2);
        assert.equal(motorOutputCount([m(1, 0, 0, 0.3), m(1, 0, 0, -0.3)], []), 2);
        assert.equal(motorOutputCount([m(1, 0, 0, 0), m(0, 0, 0, 0), m(1, 0, 0, 0)], []), 1);
    });

    test('a changed motor count takes the provisional mixer and a reboot, also with unchanged servos', () => {
        const rules = [{ target: 1, input: 0, rate: 100 }, { target: 4, input: 2, rate: 100 }];
        const base = { rules, count: 4, otherRules: [], flapsNow: false, flapsAfter: false };
        assert.equal(provisionalNeeded({ ...base, motorsNow: 1, motorsAfter: 1 }), false);
        assert.equal(provisionalNeeded({ ...base, motorsNow: 1, motorsAfter: 2 }), true);
        assert.equal(provisionalNeeded({ ...base, motorsNow: 2, motorsAfter: 1 }), true);
        assert.equal(provisionalNeeded({ ...base, flapsAfter: true, motorsNow: 1, motorsAfter: 1 }), true);
    });

    test('MSP payload: index, then (value + 2) * 1000 as U16 little endian (fc_msp.c:2830-2839)', () => {
        // 3000 = 0x0BB8, 2000 = 0x07D0, 1700 = 0x06A4; unused slot: throttle 0 = 2000
        assert.deepEqual(motorRulePayload({ index: 1, ...m(1, 0, 0, -0.3) }), [1, 0xB8, 0x0B, 0xD0, 0x07, 0xD0, 0x07, 0xA4, 0x06]);
        assert.deepEqual(motorRulePayload({ index: 2, ...m(0, 0, 0, 0) }), [2, 0xD0, 0x07, 0xD0, 0x07, 0xD0, 0x07, 0xD0, 0x07]);
    });

    test('CLI lines in the firmware format (cli.c printMotorMix, 3 decimals)', () => {
        assert.deepEqual(mmixLines([{ index: 0, ...m(1, 0, 0, 0.3) }, { index: 1, ...m(1, 0, 0, -0.3) }, { index: 2, ...m(0, 0, 0, 0) }]),
            ['mmix 0 1.000 0.000 0.000 0.300', 'mmix 1 1.000 0.000 0.000 -0.300', 'mmix 2 0.000 0.000 0.000 0.000']);
    });
});

describe('restore of the motor rules', () => {
    const backup = makeBackup({
        mixer: { platformType: 1, appliedMixerPreset: 14, hasFlaps: 0 },
        servoRules: [{ target: 1, input: 0, rate: 100, speed: 0, condition: -1 }],
        servoConfig: [{ min: 1000, max: 2000, middle: 1500, rate: 100 }],
        logicConditions: [],
        motorRules: [m(1, 0, 0, 0)],
    });
    const readBack = (motorRules) => ({ mixer: { platformType: 1, appliedMixerPreset: 14, hasFlaps: 0 },
        servoRules: [{ target: 1, input: 0, rate: 100, speed: 0, condition: -1 }],
        servoConfig: [{ min: 1000, max: 2000, middle: 1500, rate: 100 }], logicConditions: [], motorRules });

    test('the backup holds the motor rules', () => {
        assert.deepEqual(backup.motorRules, [m(1, 0, 0, 0)]);
    });

    test('writes: the backup rules, the further slots the wizard wrote unused', () => {
        assert.deepEqual(motorRestoreWrites(backup.motorRules, 2), [{ index: 0, ...m(1, 0, 0, 0) }, { index: 1, ...m(0, 0, 0, 0) }]);
        assert.deepEqual(motorRestoreWrites([m(1, 0, 0, 0.3), m(1, 0, 0, -0.3)], 1).length, 2);
    });

    test('read back and compared when the run wrote motor rules', () => {
        assert.deepEqual(restoreMismatches(backup, readBack([m(1, 0, 0, 0)]), [], true), []);
        assert.deepEqual(restoreMismatches(backup, readBack([m(1, 0, 0, 0.3), m(1, 0, 0, -0.3)]), [], true), ['motorRules']);
        // the firmware may answer one thousandth less (tests/helpers/firmwareMotor.mjs)
        assert.deepEqual(restoreMismatches(backup, readBack([m(1, 0, 0, -0.001)]), [], true), []);
        assert.deepEqual(restoreMismatches(backup, readBack([m(1, 0, 0, 0.002)]), [], true), ['motorRules']);
        // not touched by the run: not compared (as before)
        assert.deepEqual(restoreMismatches(backup, readBack([]), [], false), []);
        // a backup without motor rules cannot prove a restore of written ones
        const old = { ...backup };
        delete old.motorRules;
        assert.deepEqual(restoreMismatches(old, readBack([m(1, 0, 0, 0)]), [], true), ['motorRules']);
    });

    test('resume: the written motor slots come back from the run record; older runs have none', () => {
        const run = { fc: 'A', phase: 'safety', backup, motorSlots: 2, lcTouched: [] };
        assert.equal(resumePlan({ run, fcKey: 'A', rules: [], servoConfig: backup.servoConfig }).motorSlots, 2);
        const older = { fc: 'A', phase: 'safety', backup, lcTouched: [] };
        assert.equal(resumePlan({ run: older, fcKey: 'A', rules: [], servoConfig: backup.servoConfig }).motorSlots, 0);
    });
});

describe('page wiring of the motor rules (tabs/servoWizard.js)', () => {
    const tab = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
    const fn = (name) => tab.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0];
    const action = (name) => tab.match(new RegExp(`'${name}': async \\(\\) => \\{[\\s\\S]*?\\n    \\},`))[0];

    test('the wizard never drives a motor: no motor output command, motor mixer only through writeMotorRule', () => {
        assert.doesNotMatch(tab, /MSP_SET_MOTOR\b|MSP2_INAV_SET_MOTOR|SET_RAW_RC/);
        assert.equal(tab.match(/MSPCodes\.MSP2_COMMON_SET_MOTOR_MIXER/g).length, 1);
        assert.match(fn('writeMotorRule'), /MSP2_COMMON_SET_MOTOR_MIXER, motorRulePayload\(r\)/);
    });

    test('provisional mixer: motor slots recorded in the run before writing, written before the EEPROM save', () => {
        const a = action('write-provisional');
        assert.ok(a.indexOf('W.motorSlots = ') < a.indexOf("saveRun('safety')"), 'slots before the run record');
        assert.ok(a.indexOf('writeMotorRules(') > a.indexOf("saveRun('safety')"), 'written after the run record');
        assert.ok(a.indexOf('writeMotorRules(') < a.indexOf('saveToEeprom()'), 'saved with the provisional mixer');
    });

    test('build page: the reboot decision includes the motor outputs', () => {
        assert.match(action('build-next'), /provisionalNeeded\(\{[\s\S]*motorsNow:[\s\S]*motorsAfter: W\.motorPlan\.outputs/);
    });

    test('restore: backup motor rules written, read back and compared', () => {
        const r = fn('restoreBackupToFc');
        assert.match(r, /const motorWrites = W\.motorSlots > 0 && Array\.isArray\(b\.motorRules\) \? motorRestoreWrites\(b\.motorRules, W\.motorSlots\) : \[\];\s*await writeMotorRules\(motorWrites\);/);
        assert.match(r, /await requirePlanned\(\{ mixer: mixerSettings, servoRules: [^\n]*, motorWrites \}\);\s*const readBack = /);
        assert.match(r, /restoreMismatches\(b, readBack, W\.lcTouched, W\.motorSlots > 0\)/);
        assert.match(fn('saveRun'), /motorSlots: W\.motorSlots/);
        assert.match(fn('currentFcPlain'), /motorRules: readMotorRulesPlain\(\)/);
    });
});

describe('mixer tab preview after apply', () => {
    test('a flying wing build is shown while the FC has preset 8 and exactly its rules', () => {
        const build = { tail: 'none', ailerons: 1, drive: 'pusher' };
        const rules = [[1, ROLL, -50], [1, PITCH, -50], [2, ROLL, 50], [2, PITCH, -50]];
        const entry = { build, result: { rules, servos: { elevon1L: 1, elevon1R: 2 } } };
        const fcRules = rules.map(([target, input, rate]) => ({ target, input, rate }));
        const p = wizardPreview({ entry, appliedPreset: 8, rules: fcRules, presetFor });
        assert.deepEqual(p.labels, { elevon1L: 'S1', elevon1R: 'S2' });
        assert.equal(wizardPreview({ entry, appliedPreset: 14, rules: fcRules, presetFor }), null);
    });
});

// ---------------------------------------------------------------- 3D

const stubTexture = () => new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
const movableIds = (d) => d.parts.filter((p) => p.movable).map((p) => p.id).sort();
const v = (a) => new THREE.Vector3(...a);

function centroid(model, id, meshIndex) {
    model.object.updateMatrixWorld(true);
    const sum = new THREE.Vector3();
    let n = 0;
    const meshes = model.parts.get(id).meshes;
    (meshIndex === undefined ? meshes : [meshes[meshIndex]]).forEach((mesh) => {
        const a = mesh.geometry.attributes.position;
        for (let i = 0; i < a.count; i++) { sum.add(mesh.localToWorld(new THREE.Vector3().fromBufferAttribute(a, i))); n++; }
    });
    return sum.multiplyScalar(1 / n);
}

describe('3D model of the new builds', () => {
    test('flying wing: wing style, elevons only, pusher at the back pushing aft', () => {
        const d = describeBuild({ tail: 'none', ailerons: 2, drive: 'pusher' });
        assert.equal(d.type, 'flyingWing');
        assert.equal(d.style, 'wing');
        assert.deepEqual(movableIds(d), ['elevon1L', 'elevon1R', 'elevon2L', 'elevon2R']);
        assert.ok(!d.parts.some((p) => ['elevator', 'rudder', 'vtail'].includes(p.role)));
        const motor = d.parts.find((p) => p.id === 'motor1');
        assert.deepEqual(motor.rotor.axis, [0, 0, 1]);
        assert.ok(motor.rotor.origin[2] > 0.15, 'behind the wing');
    });

    test('twin: motor 1 on the left wing, motor 2 on the right, as the presets place them', () => {
        for (const tail of ['none', 'conventional']) {
            const d = describeBuild({ tail, drive: 'twin' });
            const m1 = d.parts.find((p) => p.id === 'motor1');
            const m2 = d.parts.find((p) => p.id === 'motor2');
            assert.ok(m1.rotor.origin[0] < -0.1 && m2.rotor.origin[0] > 0.1, tail);
            assert.equal(d.parts.filter((p) => p.role === 'motor').length, 2, tail);
        }
    });

    test('pusher on a plane with tail: on a pylon above the fuselage, not at the tail end', () => {
        const d = describeBuild({ tail: 'conventional', drive: 'pusher' });
        const motor = d.parts.find((p) => p.id === 'motor1');
        assert.deepEqual(motor.rotor.axis, [0, 0, 1]);
        assert.ok(motor.rotor.origin[1] > 0.15 && motor.rotor.origin[2] < 0.4, JSON.stringify(motor.rotor.origin));
    });

    test('no rudder: fin in the airframe, elevator movable, no rudder part', () => {
        const d = describeBuild({ tail: 'noRudder' });
        assert.ok(d.parts.some((p) => p.id === 'elevator' && p.movable));
        assert.ok(!d.parts.some((p) => p.id === 'rudder'));
        assert.ok(d.airframe.some((s) => s.type === 'panel' && s.up[0] === 1 && s.up[1] === 0), 'fin panel (up = +x)');
    });

    test('single aileron servo: one part, a joint on each wing, +1 lifts the right and lowers the left trailing edge', () => {
        const d = describeBuild({ tail: 'vtail', singleAileron: true });
        const part = d.parts.find((p) => p.id === 'aileron');
        assert.equal(part.joints.length, 2);
        const [right, left] = part.joints;
        assert.ok(right.origin[0] > 0 && left.origin[0] < 0);
        const te = (j) => j.meshes[0].tip.te;
        assert.ok(turn(te(right), right, jointAngle(right, 1)).y > te(right)[1] + 0.003, 'right up');
        assert.ok(turn(te(left), left, jointAngle(left, 1)).y < te(left)[1] - 0.003, 'left down');
        assert.equal(part.servo, 1);
    });

    test('elevons +1: trailing edge up on both sides', () => {
        const d = describeBuild({ tail: 'none' });
        for (const id of ['elevon1L', 'elevon1R']) {
            const j = d.parts.find((p) => p.id === id).joints[0];
            assert.ok(turn(j.meshes[0].tip.te, j, jointAngle(j, 1)).y > j.meshes[0].tip.te[1] + 0.01, id);
        }
    });

    test('every surface is clickable from above', () => {
        const builds = [
            [{ tail: 'none', ailerons: 2, drive: 'twin', spoilers: 'wing' }, ['elevon1L', 'elevon2R', 'spoilerL']],
            [{ tail: 'vtail', singleAileron: true, drive: 'nose' }, ['aileron', 'vtailL', 'vtailR']],
            [{ tail: 'noRudder', ailerons: 1, drive: 'pusher' }, ['aileron1L', 'aileron1R']],
        ];
        for (const [build, ids] of builds) {
            const model = createVehicleModel(describeBuild(build), { labelTexture: stubTexture, labels: false });
            const camera = new THREE.PerspectiveCamera(40, 1.5, 0.01, 100);
            model.frame(camera, [0, 1, 0.0001]);
            camera.updateMatrixWorld(true);
            for (const id of ids) {
                // the single aileron has a mesh on each wing; aim at the right one (mesh 0), and at the left one
                const tries = id === 'aileron' ? [0, 1] : [undefined];
                for (const k of tries) {
                    const ndc = centroid(model, id, k).project(camera);
                    assert.equal(model.pick({ x: ndc.x, y: ndc.y }, camera), id, `${JSON.stringify(build)} ${id} ${k ?? ''}`);
                }
            }
        }
    });

    test('motion arrows: single aileron +1 up (right wing), elevon roll right on the left wing down', () => {
        const arrowDir = (model, id) => v([0, 1, 0]).applyQuaternion(model.object.getObjectByName(`motion:${id}`).quaternion);
        const single = createVehicleModel(describeBuild({ tail: 'vtail', singleAileron: true }), { labelTexture: stubTexture });
        single.setMotionArrows({ aileron: 1 });
        assert.ok(arrowDir(single, 'aileron').y > 0.9);
        const wing = createVehicleModel(describeBuild({ tail: 'none' }), { labelTexture: stubTexture });
        const rollRight = controlChecks(generate({ tail: 'none' })).find((c) => c.id === 'rollRight').expected;
        wing.setMotionArrows(rollRight);
        assert.ok(arrowDir(wing, 'elevon1L').y < -0.9, 'left down');
        assert.ok(arrowDir(wing, 'elevon1R').y > 0.9, 'right up');
    });

    test('2D avatar: single aileron on both wings, arrows opposite; flying wing without tail plane', () => {
        const g = generate({ tail: 'vtail', singleAileron: true });
        const svg = renderAvatar(g.surfaces, { state: { aileron: { deflection: 1 } } });
        const group = svg.slice(svg.indexOf('data-surface="aileron"'), svg.indexOf('</g>', svg.indexOf('data-surface="aileron"')));
        assert.equal((group.match(/<rect /g) || []).length, 2);
        assert.ok(group.includes('▲') && group.includes('▼'));
        const plane = renderAvatar(generate({}).surfaces);
        const wing = renderAvatar(generate({ tail: 'none' }).surfaces);
        const airframePaths = (s) => (s.slice(s.indexOf('servo-wizard-airframe'), s.indexOf('</g>')).match(/<path /g) || []).length;
        assert.equal(airframePaths(wing), airframePaths(plane) - 1);
    });

    test('earlier builds: same style and parts as before (glider, motor glider with nose motor)', () => {
        assert.equal(describeBuild({ drive: 'none' }).style, 'glider');
        assert.equal(describeBuild({ drive: 'nose' }).style, 'motorglider');
        assert.equal(describeBuild({ drive: 'mast' }).style, 'glider');
        assert.equal(describeBuild({ drive: 'nose', tail: 'vtail' }).type, 'airplane');
    });
});

describe('enums', () => {
    test('new values exist', () => {
        assert.equal(TAIL.NONE, 'none');
        assert.equal(TAIL.NO_RUDDER, 'noRudder');
        assert.equal(DRIVE.TWIN, 'twin');
        assert.equal(DRIVE.PUSHER, 'pusher');
    });
});

describe('texts after the W5 SITL run', () => {
    const en = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url), 'utf8'));
    test('the general Apply note says nothing about butterfly', () => {
        assert.doesNotMatch(en.servoWizardApplyNote.message, /[Bb]utterfly/);
    });
    test('provisional mixer warning does not assume a single motor', () => {
        assert.doesNotMatch(en.servoWizardSafetyProvisional.message, /the motor does/);
    });
});
