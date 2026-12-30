#!/usr/bin/env node
/**
 * Servo wizard: regression tests for the code review findings B1-B16.
 * Expected values are worked out by hand from the firmware behaviour:
 *   rate 0 -> output = clamp(middle, min, max)            (servos.c:851-874)
 *   servo outputs = lowest..highest servo of all mixer profiles (servos.c:161-183)
 *   disarmed: throttle inputs forced to -500                (servos.c:801-804)
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../js/servoWizardSession.js';
import * as G from '../js/servoWizardGenerator.js';

const en = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url)));
const de = JSON.parse(readFileSync(new URL('../locale/de/messages.json', import.meta.url)));

function fakeFc(n = 18) {
    const cfg = Array.from({ length: n }, () => ({ min: 1000, max: 2000, middle: 1500, rate: 100 }));
    const fc = {
        cfg, armed: false, written: [],
        output: (i) => Math.max(cfg[i].min, Math.min(cfg[i].max, cfg[i].middle)), // rate 0
        io: {
            readServoConfig: async () => cfg.map((c) => ({ ...c })),
            writeServoConfig: async (i, c) => { fc.written.push(i); cfg[i] = { ...c }; },
            isArmed: async () => fc.armed,
        },
    };
    return fc;
}

const rule = (target, input = 0, rate = 100) => ({ target, input, rate });

describe('B1: provisional mixer is saved, the texts say so', () => {
    test('safety page: RAM note only without provisional mixer, saved-mixer note with it', () => {
        assert.equal(S.safetyNote(false), 'servoWizardSafetyRam');
        assert.equal(S.safetyNote(true), 'servoWizardSafetyProvisional');
    });

    test('the provisional note does not promise that a power cycle undoes everything', () => {
        for (const msgs of [en, de]) {
            const text = msgs.servoWizardSafetyProvisional.message;
            assert.doesNotMatch(text, /nothing has changed|nichts verändert/i);
            assert.match(text, /saved|gespeichert/i);
            assert.match(msgs.servoWizardRebootIntro.message, /power cycle|stromlos/i);
        }
    });
});

describe('B2: drive direction for every position of middle', () => {
    // the largest choice (250 us), as when these cases were written
    const t = (min, middle, max) => S.driveTarget({ min, middle, max, rate: 100 }, 250);

    test('room above: 250 us up, measured direction as clicked', () => {
        assert.deepEqual(t(1000, 1500, 2000), { us: 1750, sign: 1 });
        assert.deepEqual(t(1000, 1750, 2000), { us: 2000, sign: 1 });
        assert.deepEqual(t(1100, 1400, 1650), { us: 1650, sign: 1 });
    });

    test('middle 1800 / 1750 / 1700 with max 2000 (review cases)', () => {
        // 1800: only 200 above, 800 below -> down to 1550, direction inverted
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
        const r = await s.drive(0);
        assert.equal(r.us, 1550);
        assert.equal(fc.output(1), 1550);
        // user sees "trailing edge up" (+1) while the output went below middle
        assert.equal(s.measured(1), -1);
        await s.drive(1);
        assert.equal(s.measured(1), 1);
    });
});

describe('B3: aileron endpoints never beyond the user limits', () => {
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

describe('B4: only the servos of the build get rate 0, throttle on a servo is refused', () => {
    test('begin() touches servo 1..count only', async () => {
        const fc = fakeFc();
        const s = new S.ServoWizardSession(fc.io, { count: 4 });
        await s.begin();
        assert.deepEqual(fc.written, [1, 2, 3, 4]);
        assert.equal(fc.cfg[0].rate, 100);
        assert.equal(fc.cfg[5].rate, 100);
        assert.equal(fc.cfg[17].rate, 100);
    });

    test('a throttle rule on a servo (either mixer profile) is an error before anything is written', () => {
        const base = { platformType: 1, servoConfig: fakeFc().cfg, motorSlots: [] };
        for (const input of [3, 7]) {
            const p = S.preflight({ ...base, rules: [rule(1), rule(2, input)], otherRules: [] });
            assert.deepEqual(p.map((x) => [x.code, x.servos]), [['THROTTLE_ON_SERVO', [2]]]);
            const p2 = S.preflight({ ...base, rules: [rule(1)], otherRules: [rule(6, input)] });
            assert.deepEqual(p2.map((x) => [x.code, x.servos]), [['THROTTLE_ON_SERVO', [6]]]);
        }
        assert.deepEqual(S.preflight({ ...base, rules: [rule(1), rule(2, 8)], otherRules: [] }), []);
    });

    test('PWM output off: error on a flight controller (servo pins held low), not on the SITL', () => {
        const base = { platformType: 1, servoConfig: fakeFc().cfg, rules: [rule(1)], otherRules: [], motorSlots: [] };
        assert.deepEqual(S.preflight({ ...base, pwmOutput: false }).map((x) => x.code), ['PWM_OUTPUT_DISABLED']);
        assert.deepEqual(S.preflight({ ...base, pwmOutput: false, sitl: true }), []);
        assert.deepEqual(S.preflight({ ...base, pwmOutput: true }), []);
        assert.deepEqual(S.preflight({ ...base }), [], 'not known: no error');
    });
});

describe('B5: motor lock slots are kept in the run record and restored', () => {
    const backupCfg = fakeFc().cfg;

    test('resume restores the touched logic condition slots, also after a power cycle', () => {
        const run = { fc: 'A', phase: 'control', backup: { servoConfig: backupCfg }, lcTouched: [3, 4, 5, 6] };
        const p = S.resumePlan({ run, fcKey: 'A', rules: [rule(1)], servoConfig: backupCfg });
        assert.deepEqual(p.restoreLogicConditions, [3, 4, 5, 6]);
        assert.equal(p.page, 'interrupted');
    });

    test('older run records without slots restore none', () => {
        const run = { fc: 'A', phase: 'identify', backup: { servoConfig: backupCfg } };
        assert.deepEqual(S.resumePlan({ run, fcKey: 'A', rules: [], servoConfig: backupCfg }).restoreLogicConditions, []);
    });
});

describe('B6: restore is checked by reading back, refused MSP requests are errors', () => {
    const lc = (op) => ({ enabled: op ? 1 : 0, activatorId: -1, operation: op, operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 });
    const backup = {
        mixer: { platformType: 1, appliedMixerPreset: 14, hasFlaps: 0 },
        servoRules: [{ target: 1, input: 0, rate: 100, speed: 0, condition: -1 }],
        servoConfig: fakeFc().cfg,
        logicConditions: [lc(0), lc(2), lc(0)],
    };
    const same = () => JSON.parse(JSON.stringify({ ...backup }));

    test('identical read-back: no mismatch', () => {
        assert.deepEqual(S.restoreMismatches(backup, same(), [1]), []);
    });

    test('every part that differs is named', () => {
        const r = same();
        r.servoRules[0].rate = 50;
        r.servoConfig[3].rate = 0;
        r.logicConditions[1] = lc(0);
        r.mixer.hasFlaps = 1;
        assert.deepEqual(S.restoreMismatches(backup, r, [1]), ['mixer', 'servoRules', 'servoConfig', 'logicConditions']);
        // slots the wizard did not touch are not compared
        assert.deepEqual(S.restoreMismatches(backup, { ...same(), logicConditions: [lc(5), lc(2), lc(5)] }, [1]), []);
    });

    test('an MSP request given up after the retries (result false) is an error', () => {
        assert.throws(() => S.mspResult(false, 'MSP2_INAV_SERVO_CONFIG'), /MSP2_INAV_SERVO_CONFIG/);
        const ok = { command: 1, data: null, error: false };
        assert.equal(S.mspResult(ok, 'X'), ok);
    });

    test('an answer the FC flagged as error (refused, e.g. EEPROM write while armed) is an error, not a success', () => {
        assert.throws(() => S.mspResult({ command: 250, data: null, error: true }, 'MSP_EEPROM_WRITE'), /MSP_EEPROM_WRITE refused/);
    });

    test('watchdog without an answer to the arming status: stop and restore', async () => {
        const fc = fakeFc();
        const before = fc.cfg.map((c) => ({ ...c }));
        const s = new S.ServoWizardSession(fc.io, { count: 3 });
        await s.begin();
        await s.drive(0);
        fc.io.isArmed = async () => { throw new Error('no answer'); };
        assert.equal(await s.watchdog(), 'lost');
        assert.deepEqual(fc.cfg, before);
    });
});

describe('B7: closing restores whatever was written to RAM, independent of the page', () => {
    test('final mixer partly written (error on review): restore', () => {
        assert.deepEqual(S.closePlan({ applied: false, sessionActive: false, ramDirty: true }),
            { restoreSession: false, restoreBackup: true });
    });

    test('driving state only: session restore; nothing written: nothing; applied: nothing', () => {
        assert.deepEqual(S.closePlan({ applied: false, sessionActive: true, ramDirty: false }),
            { restoreSession: true, restoreBackup: false });
        assert.deepEqual(S.closePlan({ applied: false, sessionActive: false, ramDirty: false }),
            { restoreSession: false, restoreBackup: false });
        assert.deepEqual(S.closePlan({ applied: true, sessionActive: false, ramDirty: true }),
            { restoreSession: false, restoreBackup: false });
    });
});

describe('B8: the wizard never changes the platform', () => {
    test('FC not saved as airplane: error', () => {
        const p = S.preflight({ platformType: 0, rules: [], otherRules: [], servoConfig: fakeFc().cfg, motorSlots: [] });
        assert.deepEqual(p.map((x) => x.code), ['NOT_AIRPLANE']);
    });
});

describe('B10: a restore stops a drive that is still running', () => {
    test('drive() after restore() refuses, the restored config stays', async () => {
        const fc = fakeFc();
        const before = fc.cfg.map((c) => ({ ...c }));
        const s = new S.ServoWizardSession(fc.io, { count: 3 });
        await s.begin();
        let release;
        const gate = new Promise((r) => { release = r; });
        const write = fc.io.writeServoConfig;
        // the answer to the first write of drive(1) arrives only after the restore was started
        let hold = false;
        fc.io.writeServoConfig = async (i, c) => {
            await write(i, c);
            if (hold && c.rate === 0) { hold = false; await gate; }
        };
        await s.drive(0);
        hold = true;
        const driving = s.drive(1);
        const restoring = s.restore();
        release();
        await assert.rejects(driving, /NOT_ACTIVE/);
        await restoring;
        assert.deepEqual(fc.cfg, before);
    });
});

describe('B11: leftover driving state is recognised before the backup', () => {
    test('servo 1 and 2 at rate 0 is the leftover state, whatever the servo count was', () => {
        const cfg = fakeFc().cfg;
        assert.equal(S.isLeftover(cfg), false);
        assert.equal(S.isLeftover(cfg.map((c, i) => ({ ...c, rate: i >= 1 && i <= 2 ? 0 : c.rate }))), true);
        assert.equal(S.isLeftover(cfg.map((c, i) => ({ ...c, rate: i === 4 ? 0 : c.rate }))), false);
    });

    test('preflight refuses it, so it never becomes the backup', () => {
        const cfg = fakeFc().cfg.map((c, i) => ({ ...c, rate: i >= 1 && i <= 5 ? 0 : c.rate }));
        const p = S.preflight({ platformType: 1, rules: [rule(1)], otherRules: [], servoConfig: cfg, motorSlots: [] });
        assert.deepEqual(p.map((x) => x.code), ['LEFTOVER']);
    });
});

describe('B14: servo outputs span every mixer profile', () => {
    test('rules of the other profile outside 1..n: no reboot can make the outputs 1..n, the range just has to stay', () => {
        // profile 2 uses servo 7: outputs are 1..7 now and after the provisional mixer
        assert.equal(S.needsProvisionalMixer([rule(1), rule(4)], 4, [rule(7)]), false);
        // profile 2 widens the range below: 0..4 now, 0..5 after -> reboot
        assert.equal(S.needsProvisionalMixer([rule(1), rule(4)], 5, [rule(0)]), true);
        // this profile only 1..3, but profile 2 already reaches servo 5: outputs are 1..5 already
        assert.equal(S.needsProvisionalMixer([rule(1), rule(3)], 5, [rule(5)]), false);
        assert.deepEqual(S.servoRange([[rule(2), rule(3, 0, 0), rule(9)], [rule(5)]]), { lo: 2, hi: 5 });
    });
});

describe('B15: stabilized gimbal needs the CAMSTAB mode', () => {
    test('warning only for the attitude source', () => {
        const has = (source) => G.generate({ ailerons: 1, gimbal: { axes: 2, source } }).problems
            .some((p) => p.code === 'GIMBAL_NEEDS_CAMSTAB' && p.severity === 'warning');
        assert.equal(has(G.GIMBAL_SOURCE.STABILIZE), true);
        assert.equal(has(G.GIMBAL_SOURCE.HEADTRACKER), false);
        assert.equal(has(G.GIMBAL_SOURCE.RC), false);
        assert.ok(en.servoWizardProblem_GIMBAL_NEEDS_CAMSTAB && de.servoWizardProblem_GIMBAL_NEEDS_CAMSTAB);
    });
});

describe('B16: no dead result paths', () => {
    test('"nothing moved" always leaves a surface missing, no unused-output warning', () => {
        const g = G.generate({ ailerons: 1 });
        const a = [{ surface: 'aileron1L', measured: 1 }, null, { surface: 'aileron1R', measured: 1 },
            { surface: 'elevator', measured: 1 }];
        const codes = G.checkAssignment(g.surfaces, a).map((p) => p.code);
        assert.deepEqual(codes, ['SURFACE_MISSING']);
    });
});

describe('texts', () => {
    test('every wizard key exists in en and de', () => {
        const keys = (m) => Object.keys(m).filter((k) => k.startsWith('servoWizard')).sort();
        assert.deepEqual(keys(de), keys(en));
    });

    test('no wizard text promises a fixed 1750 us any more', () => {
        for (const [k, v] of Object.entries(en)) {
            if (k.startsWith('servoWizard')) assert.doesNotMatch(v.message, /1750/, k);
        }
    });
});
