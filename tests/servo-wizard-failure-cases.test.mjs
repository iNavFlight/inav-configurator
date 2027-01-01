#!/usr/bin/env node
/**
 * Servo wizard: an interrupted run, a servo number outside the build, a motor behind a
 * retractable mast, and option channels that also switch a mode.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { emptyLcs } from './helpers/cut.mjs';
import { ServoWizardSession, resumePlan } from '../js/servoWizardSession.js';
import { generate, provisionalMixer, wizardLogicConditions, DRIVE } from '../js/servoWizardGenerator.js';

// Servo configs of an FC and the session's access to it
function fakeFc(rate = 100) {
    const cfg = Array.from({ length: 18 }, () => ({ min: 1000, max: 2000, middle: 1500, rate }));
    const fc = { writes: 0, io: {
        readServoConfig: async () => cfg.map((c) => ({ ...c })),
        writeServoConfig: async (i, c) => { fc.writes++; cfg[i] = { ...c }; },
        isArmed: async () => false,
    } };
    return fc;
}

test('a position outside the build is refused, nothing is written', async () => {
    const fc = fakeFc();
    const s = new ServoWizardSession(fc.io, { count: 5 });
    await s.begin();
    const { writes } = fc;
    await assert.rejects(s.drive(5), /RANGE/);
    await assert.rejects(s.drive(-1), /RANGE/);
    assert.equal(fc.writes, writes);
});

describe('connection lost in the middle of a run', () => {
    const backupCfg = Array.from({ length: 18 }, (_, i) => ({ min: 1000, max: 2000, middle: 1500, rate: i % 2 ? -100 : 100 }));
    const wizardRam = backupCfg.map((c, i) => ({ ...c, rate: 0, middle: i === 3 ? 1750 : c.middle }));
    const resume = (phase, servoConfig, fcKey = 'FC-1') => resumePlan({
        run: { fc: 'FC-1', phase, backup: { servoConfig: backupCfg }, lcTouched: [], motorSlots: 0 }, fcKey, rules: provisionalMixer(6), servoConfig });

    test('FC still powered (RAM has the driving state): servo config is restored before anything else', () => {
        const p = resume('identify', wizardRam);
        assert.deepEqual([p.restoreServoConfig, p.page], [true, 'interrupted']);
    });

    test('FC power cycled (RAM equals the backup): nothing to restore, run offered again', () => {
        assert.deepEqual(resume('identify', backupCfg), { page: 'interrupted', restoreServoConfig: false, restoreLogicConditions: [], motorSlots: 0, warnProvisional: false });
    });

    test('after the provisional reboot the run continues on the safety page, not with the driving state in RAM', () => {
        assert.equal(resume('safety', backupCfg).page, 'safety');
        assert.equal(resume('safety', wizardRam).page, 'interrupted');
    });

    test('run of another FC is ignored; a provisional mixer without a run only warns', () => {
        assert.deepEqual(resume('identify', wizardRam, 'OTHER'), { page: null, restoreServoConfig: false, restoreLogicConditions: [], motorSlots: 0, warnProvisional: true });
        assert.equal(resumePlan({ run: null, fcKey: 'X', rules: [], servoConfig: [] }).warnProvisional, false);
    });

    test('a new run refuses to start on the leftover driving state (it would become the "restore" target)', async () => {
        const fc = fakeFc(0);
        await assert.rejects(new ServoWizardSession(fc.io, { count: 6 }).begin(), /LEFTOVER/);
        assert.equal(fc.writes, 0);
    });
});

describe('retractable prop or EDF', () => {
    test('lock on by default for mast and EDF, not for a nose motor', () => {
        const count = (drive) => wizardLogicConditions({ ailerons: 1, drive }, emptyLcs()).conditions.length;
        assert.deepEqual([DRIVE.MAST, DRIVE.EDF, DRIVE.NOSE].map(count), [4, 4, 0]);
    });

    test('the lock is on unless the mast channel is clearly high: 1500 is also the value of an unused channel', () => {
        const [above] = wizardLogicConditions({ ailerons: 1, drive: DRIVE.MAST }, emptyLcs()).conditions;
        assert.ok(above.operandBValue > 1500);
    });

    test('throttle_idle above 0 with the lock: warning, because failsafe and autonomous modes do not stop the motor', () => {
        const idle = (build, opts) => generate({ ailerons: 1, ...build }, opts).problems.find((x) => x.code === 'MOTOR_LOCK_IDLE');
        const p = idle({ drive: DRIVE.MAST }, { throttleIdle: 8 });
        assert.deepEqual([p.severity, p.count], ['warning', 8]);
        for (const [build, opts] of [[{ drive: DRIVE.MAST }, { throttleIdle: 0 }], [{ drive: DRIVE.MAST }, {}], [{ drive: DRIVE.NOSE }, { throttleIdle: 8 }],
            [{ drive: DRIVE.EDF, motorLock: false }, { throttleIdle: 8 }]]) assert.equal(idle(build, opts), undefined);
    });
});

describe('option channels that also switch a mode', () => {
    test('an option on the ARM channel is an error: the gear switch would arm the motor', () => {
        const g = generate({ ailerons: 1, gear: true, channels: { gear: 6 } }, { modeRanges: [{ channel: 6, permanentId: 0, name: 'ARM' }] });
        const p = g.problems.find((x) => x.code === 'CHANNEL_ARMS');
        assert.deepEqual([p?.severity, p?.channel, p?.functions, g.ok], ['error', 6, ['gear'], false]);
    });

    test('an option on a flight mode channel is a warning, reported once per mode', () => {
        const build = { ailerons: 1, flaps: 1, camberFlaps: true, channels: { camber: 9 } };
        const ranges = [
            { channel: 9, permanentId: 1, name: 'ANGLE' },
            { channel: 9, permanentId: 1, name: 'ANGLE' },
            { channel: 10, permanentId: 2, name: 'HORIZON' },
        ];
        const g = generate(build, { modeRanges: ranges });
        const hits = g.problems.filter((x) => x.code === 'CHANNEL_USED_BY_MODE');
        assert.deepEqual([hits.map((p) => [p.severity, p.mode]), g.ok], [[['warning', 'ANGLE']], true]);
    });

    test('without mode ranges (not loaded) no channel conflict is invented', () => {
        const g = generate({ ailerons: 1, gear: true });
        assert.ok(!g.problems.some((p) => p.code === 'CHANNEL_ARMS' || p.code === 'CHANNEL_USED_BY_MODE'));
    });
});
