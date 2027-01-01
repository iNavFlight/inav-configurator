#!/usr/bin/env node
/**
 * Servo wizard: the rules behind the pages (js/servoWizardSession.js, js/servoWizardGenerator.js).
 * Expected values are worked out by hand from the firmware behaviour:
 *   rate 0 -> output = clamp(middle, min, max)            (servos.c:851-874)
 *   servo outputs = lowest..highest servo of all mixer profiles (servos.c:161-183)
 *   disarmed: throttle inputs forced to -500                (servos.c:801-804)
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { copy } from './helpers/cut.mjs';
import * as S from '../js/servoWizardSession.js';
import * as G from '../js/servoWizardGenerator.js';

const servoConfigs = () => Array.from({ length: 18 }, () => ({ min: 1000, max: 2000, middle: 1500, rate: 100 }));

function fakeFc() {
    const cfg = servoConfigs();
    const written = [];
    return { cfg, written, io: {
        readServoConfig: async () => copy(cfg),
        writeServoConfig: async (i, c) => { written.push(i); cfg[i] = { ...c }; },
        isArmed: async () => false,
    } };
}

const rule = (target, input = 0, rate = 100) => ({ target, input, rate });

test('safety page: the RAM note only without a provisional mixer, else that a mixer is saved', () => {
    assert.equal(S.safetyNote(false), 'servoWizardSafetyRam');
    assert.equal(S.safetyNote(true), 'servoWizardSafetyProvisional');
});

describe('drive direction for every position of middle', () => {
    const t = (min, middle, max) => S.driveTarget({ min, middle, max, rate: 100 }, 250);

    test('room above: 250 us up, measured direction as clicked', () => {
        assert.deepEqual(t(1000, 1500, 2000), { us: 1750, sign: 1 });
        assert.deepEqual(t(1000, 1750, 2000), { us: 2000, sign: 1 });
        assert.deepEqual(t(1100, 1400, 1650), { us: 1650, sign: 1 });
    });

    test('middle near max: 200 us above and 800 below go down, 300 above still go up', () => {
        assert.deepEqual(t(1000, 1800, 2000), { us: 1550, sign: -1 });
        assert.deepEqual(t(1000, 1700, 2000), { us: 1950, sign: 1 });
    });

    test('no room above: down, also when max equals middle', () => {
        assert.deepEqual(t(1000, 2000, 2000), { us: 1750, sign: -1 });
        assert.deepEqual(t(1000, 1500, 1600), { us: 1250, sign: -1 });
    });

    test('narrow on both sides: the side with more room', () => {
        assert.deepEqual(t(1300, 1400, 1600), { us: 1600, sign: 1 });
        assert.deepEqual(t(1200, 1400, 1500), { us: 1200, sign: -1 });
    });

    test('session drives down and turns the click into the direction above middle', async () => {
        const fc = fakeFc();
        fc.cfg[1] = { min: 1000, max: 2000, middle: 1800, rate: 100 };
        const s = new S.ServoWizardSession(fc.io, { count: 3, offset: 250 });
        await s.begin();
        await s.drive(0);
        assert.deepEqual(fc.cfg[1], { min: 1000, max: 2000, middle: 1550, rate: 0 });
        // user sees "trailing edge up" (+1) while the output went below middle
        assert.equal(s.measured(1), -1);
        await s.drive(1);
        assert.equal(s.measured(1), 1);
    });
});

describe('aileron endpoints never beyond the user limits', () => {
    const g = G.generate({ ailerons: 1, differential: G.DIFFERENTIAL.RULES });
    const ge = G.generate({ ailerons: 1, differential: G.DIFFERENTIAL.ENDPOINTS });
    const a = [{ surface: 'aileron1L', measured: 1 }, { surface: 'aileron1R', measured: -1 },
        { surface: 'elevator', measured: 1 }, { surface: 'rudder', measured: 1 }];
    const cfg = { 1: { min: 1200, max: 2000, middle: 1500 }, 2: { min: 1000, max: 1900, middle: 1500 } };

    test('symmetric with the smaller side (min 1200 stays 1200, max 2000 becomes 1800)', () => {
        const m = G.buildMixer(g, a, { servoConfig: cfg });
        assert.deepEqual([m.servos[0].min, m.servos[0].max], [1200, 1800]);
        assert.deepEqual([m.servos[1].min, m.servos[1].max], [1100, 1900]);
    });

    test('endpoint differential: down side shortened inside the smaller span', () => {
        const m = G.buildMixer(ge, a, { servoConfig: cfg });
        // servo 1 measured +1: up = above middle, span 300, down = 300 * 0.6 = 180
        assert.deepEqual([m.servos[0].min, m.servos[0].max], [1320, 1800]);
        // servo 2 measured -1: up = below middle, span 400, down = 240
        assert.deepEqual([m.servos[1].min, m.servos[1].max], [1100, 1740]);
    });

    test('second run starts from the limits before the first run, it does not shrink again', () => {
        const m1 = G.buildMixer(ge, a, { servoConfig: cfg });
        const previous = G.endpointMemory(m1.servos);
        const after1 = Object.fromEntries(m1.servos.map((s) => [s.index, { min: s.min, max: s.max, middle: s.middle }]));
        const m2 = G.buildMixer(ge, a, { servoConfig: after1, previous });
        assert.deepEqual(m2.servos.map((s) => [s.min, s.max]), m1.servos.map((s) => [s.min, s.max]));
        // run 2 by mixer rules: back to the symmetric throw of run 1's limits, not wider
        const m3 = G.buildMixer(g, a, { servoConfig: after1, previous });
        assert.deepEqual([m3.servos[0].min, m3.servos[0].max], [1200, 1800]);
    });

    test('endpoints the user changed after the run are taken as they are', () => {
        const m1 = G.buildMixer(ge, a, { servoConfig: cfg });
        const previous = G.endpointMemory(m1.servos);
        const changed = { 1: { min: 1400, max: 1800, middle: 1500 }, 2: { min: 1100, max: 1740, middle: 1500 } };
        const m2 = G.buildMixer(g, a, { servoConfig: changed, previous });
        assert.deepEqual([m2.servos[0].min, m2.servos[0].max], [1400, 1600]);
    });
});

test('begin() touches the servos of the build only', async () => {
    const fc = fakeFc();
    await new S.ServoWizardSession(fc.io, { count: 4 }).begin();
    assert.deepEqual(fc.written, [1, 2, 3, 4]);
    assert.deepEqual(fc.cfg.map((c) => c.rate), [100, 0, 0, 0, 0, ...new Array(13).fill(100)]);
});

describe('checks before anything is written (preflight)', () => {
    const problems = (patch) => S.preflight({ platformType: 1, servoConfig: servoConfigs(), rules: [rule(1)], otherRules: [], motorSlots: [], ...patch });
    const codes = (patch) => problems(patch).map((p) => p.code);

    test('a throttle rule on a servo, in either mixer profile', () => {
        for (const input of [3, 7]) {
            assert.deepEqual(problems({ rules: [rule(1), rule(2, input)] }), [{ code: 'THROTTLE_ON_SERVO', severity: 'error', servos: [2] }]);
            assert.deepEqual(problems({ otherRules: [rule(6, input)] }), [{ code: 'THROTTLE_ON_SERVO', severity: 'error', servos: [6] }]);
        }
        assert.deepEqual(problems({ rules: [rule(1), rule(2, 8)] }), []);
    });

    test('PWM output off: on a flight controller (servo pins held low), not on the SITL, not if unknown', () => {
        assert.deepEqual(codes({ pwmOutput: false }), ['PWM_OUTPUT_DISABLED']);
        for (const patch of [{ pwmOutput: false, sitl: true }, { pwmOutput: true }, {}]) assert.deepEqual(codes(patch), []);
    });

    test('FC not saved as airplane', () => {
        assert.deepEqual(codes({ platformType: 0 }), ['NOT_AIRPLANE']);
    });

    test('servo 1 and 2 at rate 0 is the driving state of an interrupted run, a single servo at rate 0 a valid setup', () => {
        const atRate0 = (...servos) => servoConfigs().map((c, i) => (servos.includes(i) ? { ...c, rate: 0 } : c));
        assert.deepEqual(codes({ servoConfig: atRate0(1, 2) }), ['LEFTOVER']);
        assert.deepEqual(codes({ servoConfig: atRate0(1, 2, 3, 4, 5) }), ['LEFTOVER']);
        for (const servos of [[], [1], [2], [4]]) assert.deepEqual(codes({ servoConfig: atRate0(...servos) }), []);
        assert.equal(S.isLeftover([]), false);
    });
});

test('resume: the logic condition slots the run wrote are restored', () => {
    const servoConfig = servoConfigs();
    const resume = (run) => S.resumePlan({ run: { fc: 'A', backup: { servoConfig }, ...run }, fcKey: 'A', rules: [rule(1)], servoConfig });
    const p = resume({ phase: 'control', lcTouched: [3, 4, 5, 6] });
    assert.deepEqual([p.restoreLogicConditions, p.page], [[3, 4, 5, 6], 'interrupted']);
    assert.deepEqual(resume({ phase: 'identify', lcTouched: [] }).restoreLogicConditions, []);
});

describe('restore is checked by reading back, refused MSP requests are errors', () => {
    const lc = (operation) => ({ enabled: operation ? 1 : 0, activatorId: -1, operation, operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 });
    const backup = {
        mixer: { platformType: 1, appliedMixerPreset: 14, hasFlaps: 0 },
        servoRules: [{ target: 1, input: 0, rate: 100, speed: 0, condition: -1 }],
        servoConfig: servoConfigs(),
        logicConditions: [lc(0), lc(2), lc(0)],
    };

    test('every part that differs is named, slots the wizard did not touch are not compared', () => {
        assert.deepEqual(S.restoreMismatches(backup, copy(backup), [1]), []);
        const r = copy(backup);
        r.servoRules[0].rate = 50;
        r.servoConfig[3].rate = 0;
        r.logicConditions[1] = lc(0);
        r.mixer.hasFlaps = 1;
        assert.deepEqual(S.restoreMismatches(backup, r, [1]), ['mixer', 'servoRules', 'servoConfig', 'logicConditions']);
        assert.deepEqual(S.restoreMismatches(backup, { ...backup, logicConditions: [lc(5), lc(2), lc(5)] }, [1]), []);
    });

    test('a request given up after the retries (result false) or refused by the FC (e.g. EEPROM write while armed)', () => {
        assert.throws(() => S.mspResult(false, 'MSP2_INAV_SERVO_CONFIG'), /MSP2_INAV_SERVO_CONFIG/);
        assert.throws(() => S.mspResult({ command: 250, data: null, error: true }, 'MSP_EEPROM_WRITE'), /MSP_EEPROM_WRITE refused/);
        const ok = { command: 1, data: null, error: false };
        assert.equal(S.mspResult(ok, 'X'), ok);
    });

    test('watchdog without an answer to the arming status: stop and restore', async () => {
        const fc = fakeFc();
        const s = new S.ServoWizardSession(fc.io, { count: 3 });
        await s.begin();
        await s.drive(0);
        fc.io.isArmed = async () => { throw new Error('no answer'); };
        assert.equal(await s.watchdog(), 'lost');
        assert.deepEqual(fc.cfg, servoConfigs());
    });
});

test('closing restores whatever was written to RAM: final mixer, driving state, nothing, already applied', () => {
    for (const [applied, sessionActive, ramDirty, restoreSession, restoreBackup] of [
        [false, false, true, false, true], [false, true, false, true, false], [false, false, false, false, false], [true, false, true, false, false],
    ]) assert.deepEqual(S.closePlan({ applied, sessionActive, ramDirty }), { restoreSession, restoreBackup });
});

test('a restore stops a drive that still waits for the FC, the restored config stays', async () => {
    const fc = fakeFc();
    const s = new S.ServoWizardSession(fc.io, { count: 3 });
    await s.begin();
    await s.drive(0);
    let release;
    const gate = new Promise((r) => { release = r; });
    const write = fc.io.writeServoConfig;
    // the answer to the first write of drive(1) arrives only after the restore was started
    let hold = true;
    fc.io.writeServoConfig = async (i, c) => {
        await write(i, c);
        if (hold && c.rate === 0) { hold = false; await gate; }
    };
    const driving = s.drive(1);
    const restoring = s.restore();
    release();
    await assert.rejects(driving, /NOT_ACTIVE/);
    await restoring;
    assert.deepEqual(fc.cfg, servoConfigs());
});

test('servo outputs span every mixer profile: a reboot only if the range changes', () => {
    // profile 2 uses servo 7: outputs are 1..7 now and after the provisional mixer
    assert.equal(S.needsProvisionalMixer([rule(1), rule(4)], 4, [rule(7)]), false);
    // profile 2 widens the range below: 0..4 now, 0..5 after -> reboot
    assert.equal(S.needsProvisionalMixer([rule(1), rule(4)], 5, [rule(0)]), true);
    // this profile only 1..3, but profile 2 already reaches servo 5: outputs are 1..5 already
    assert.equal(S.needsProvisionalMixer([rule(1), rule(3)], 5, [rule(5)]), false);
    assert.deepEqual(S.servoRange([[rule(2), rule(3, 0, 0), rule(9)], [rule(5)]]), { lo: 2, hi: 5 });
});

test('gimbal: the CAMSTAB warning only for the attitude source', () => {
    const has = (source) => G.generate({ ailerons: 1, gimbal: { axes: 2, source } }).problems
        .some((p) => p.code === 'GIMBAL_NEEDS_CAMSTAB' && p.severity === 'warning');
    assert.deepEqual([G.GIMBAL_SOURCE.STABILIZE, G.GIMBAL_SOURCE.HEADTRACKER, G.GIMBAL_SOURCE.RC].map(has), [true, false, false]);
});

test('a surface without a servo ("nothing moved" there) blocks the result and is named', () => {
    const g = G.generate({ ailerons: 1 });
    const a = [{ surface: 'aileron1L', measured: 1 }, null, { surface: 'aileron1R', measured: 1 }, { surface: 'elevator', measured: 1 }];
    assert.deepEqual(G.checkAssignment(g.surfaces, a).map((p) => [p.code, p.surface]), [['SURFACE_MISSING', 'rudder']]);
    assert.deepEqual(G.buildMixer(g, a).rules, []);
});
