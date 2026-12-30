#!/usr/bin/env node
/**
 * Tests for the servo wizard session (js/servoWizardSession.js) against a
 * fake flight controller that models the firmware's servo output:
 *   output = clamp(middle + rate/100 * mix * scale, min, max)   (servos.c:851-874)
 * Covers S2 (abort restores bit-identical), S3 (narrow max) and S5 (armed).
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ServoWizardSession, needsProvisionalMixer, isProvisionalMixer, makeBackup } from '../js/servoWizardSession.js';

function fakeFc(n = 18) {
    const cfg = Array.from({ length: n }, (_, i) => ({ min: 1000, max: 2000, middle: 1500, rate: i % 2 ? -100 : 100 }));
    const fc = {
        cfg, armed: false, writes: 0, stick: 0, // stick: mix value -500..500 on every servo
        output(i) {
            const c = cfg[i];
            let v = (c.rate / 100) * fc.stick;
            v = v > 0 ? v * (c.max - c.middle) / 500 : v * (c.middle - c.min) / 500;
            return Math.max(c.min, Math.min(c.max, Math.round(c.middle + v)));
        },
        io: {
            readServoConfig: async () => cfg.map((c) => ({ ...c })),
            writeServoConfig: async (i, c) => { fc.writes++; cfg[i] = { ...c }; },
            isArmed: async () => fc.armed,
        },
    };
    return fc;
}

describe('servo wizard session', () => {
    test('one servo 250 us off middle, the other servos of the run at middle, sticks without effect', async () => {
        const fc = fakeFc();
        const s = new ServoWizardSession(fc.io, { count: 14, offset: 250 });
        await s.begin();
        fc.stick = 500;
        for (let pos = 0; pos < 14; pos++) {
            const r = await s.drive(pos);
            assert.equal(r.index, pos + 1);
            for (let i = 1; i <= 14; i++) assert.equal(fc.output(i), i === pos + 1 ? 1750 : 1500, `pos ${pos} servo ${i}`);
        }
        // servos outside the run keep their mix (servo 0: rate 100, stick full)
        assert.equal(fc.output(0), 2000);
    });

    test('center and drive again', async () => {
        const fc = fakeFc();
        const s = new ServoWizardSession(fc.io, { offset: 250 });
        await s.begin();
        await s.drive(2);
        await s.center();
        assert.equal(fc.output(3), 1500);
        await s.drive(2);
        assert.equal(fc.output(3), 1750);
    });

    test('S3: narrow max is respected', async () => {
        const fc = fakeFc();
        fc.cfg[4] = { min: 1100, max: 1650, middle: 1400, rate: 100 };
        const s = new ServoWizardSession(fc.io, { offset: 250 });
        await s.begin();
        const r = await s.drive(3);
        assert.equal(r.us, 1650);
        assert.equal(fc.output(4), 1650);
    });

    test('S2: restore is bit-identical, also in the middle of a run', async () => {
        const fc = fakeFc();
        const before = fc.cfg.map((c) => ({ ...c }));
        const s = new ServoWizardSession(fc.io, { offset: 250 });
        await s.begin();
        await s.drive(5);
        assert.equal(await s.restore(), true);
        assert.deepEqual(fc.cfg, before);
        fc.stick = 500;
        assert.equal(fc.output(0), 2000); // sticks work again
    });

    test('S5: does not start when armed, aborts and restores when armed during the run', async () => {
        const fc = fakeFc();
        fc.armed = true;
        await assert.rejects(new ServoWizardSession(fc.io).begin(), /ARMED/);
        assert.equal(fc.writes, 0);

        fc.armed = false;
        const before = fc.cfg.map((c) => ({ ...c }));
        const s = new ServoWizardSession(fc.io, { offset: 250 });
        await s.begin();
        await s.drive(0);
        assert.equal(await s.watchdog(), 'ok');
        fc.armed = true;
        assert.equal(await s.watchdog(), 'aborted');
        assert.deepEqual(fc.cfg, before);
        await assert.rejects(s.drive(1), /NOT_ACTIVE/);
    });

    test('a restore that did not get through stays pending until one did', async () => {
        const fc = fakeFc();
        const before = fc.cfg.map((c) => ({ ...c }));
        const s = new ServoWizardSession(fc.io, { offset: 250 });
        assert.equal(s.pending, false);
        await s.begin();
        await s.drive(5);
        const { isArmed, writeServoConfig } = fc.io;
        fc.io.isArmed = fc.io.writeServoConfig = async () => { throw new Error('TIMEOUT'); };
        await assert.rejects(s.watchdog(), /TIMEOUT/);
        assert.deepEqual([s.active, s.pending], [false, true]);
        Object.assign(fc.io, { isArmed, writeServoConfig });
        assert.equal(await s.restore(), true);
        assert.equal(s.pending, false);
        assert.deepEqual(fc.cfg, before);
    });
});

describe('provisional mixer and reboot', () => {
    const rule = (target, input = 0, rate = 100) => ({ target, input, rate });

    test('reboot needed unless the saved servo numbers are exactly 1..n', () => {
        assert.equal(needsProvisionalMixer([rule(1), rule(2), rule(3), rule(4)], 4), false);
        assert.equal(needsProvisionalMixer([rule(1), rule(4), rule(2)], 4), false);
        assert.equal(needsProvisionalMixer([rule(1), rule(2)], 4), true);
        assert.equal(needsProvisionalMixer([rule(0), rule(3)], 4), true);
        assert.equal(needsProvisionalMixer([], 4), true);
    });

    test('a rule with rate 0 ends the list, rules behind it do not count (servos.c:170)', () => {
        assert.equal(needsProvisionalMixer([rule(1), rule(2), rule(3, 0, 0), rule(4)], 4), true);
    });

    test('provisional mixer is recognised after an interrupted run', () => {
        assert.equal(isProvisionalMixer([rule(1, 14, 1), rule(2, 14, 1), rule(3, 14, 1), rule(0, 0, 0)]), true);
        assert.equal(isProvisionalMixer([rule(1, 14, 1), rule(2, 0, 100)]), false);
        assert.equal(isProvisionalMixer([]), false);
    });

    test('backup is a deep copy', () => {
        const fc = { mixer: { platformType: 1 }, servoRules: [rule(1)], servoConfig: [{ min: 1000, max: 2000, middle: 1500, rate: 100 }] };
        const b = makeBackup(fc);
        fc.servoRules[0].rate = 5;
        fc.servoConfig[0].rate = 5;
        assert.equal(b.servoRules[0].rate, 100);
        assert.equal(b.servoConfig[0].rate, 100);
        assert.equal(b.version, 2);
    });
});

// K4: a pose counts as standing until every write of the final config was answered
describe('ControlPose release', () => {
    test('a failed write keeps the pose (posed), the next release writes every servo again', async () => {
        const { ControlPose } = await import('../js/servoWizardSession.js');
        const writes = [];
        let fail = 0;
        const io = {
            isArmed: async () => false,
            writeServoConfig: async (i, c) => {
                if (fail > 0) {
                    fail--;
                    throw new Error('no answer');
                }
                writes.push([i, c.middle, c.rate]);
            },
        };
        const servos = [{ index: 1, min: 1000, max: 2000, middle: 1500, rate: 100 }, { index: 2, min: 1000, max: 2000, middle: 1500, rate: -100 }];
        const pose = new ControlPose(io, servos);
        await pose.show({ rules: [{ target: 1, input: 0, rate: 100 }, { target: 2, input: 0, rate: 100 }], servos }, { 0: 1 });
        writes.length = 0;
        fail = 1;
        await assert.rejects(pose.release());
        assert.equal(pose.posed, true);
        assert.equal(await pose.release(), true);
        assert.equal(pose.posed, false);
        assert.deepEqual(writes, [[1, 1500, 100], [2, 1500, -100]]);
    });
});

// K5: what a lost connection left on the FC, undone on the next connection
describe('hold recovery plan', () => {
    test('slot still the wizards\' MANUAL range (id 12, CH5, 900..2100): back as it was; unused before -> ARM with an empty range', async () => {
        const { holdRecoveryPlan } = await import('../js/servoWizardSession.js');
        const ranges = [];
        ranges[3] = { id: 12, auxChannelIndex: 0, range: { start: 900, end: 2100 } };
        assert.deepEqual(holdRecoveryPlan({ record: { slot: 3, slotBefore: [27, 1, 0, 0], servos: {} }, modeRanges: ranges }).slotWrite, [3, 0, 1, 0, 0]);
        // a used slot before (ANGLE 1 on CH7 1300..1700 us = steps 16..32): its values again
        assert.deepEqual(holdRecoveryPlan({ record: { slot: 3, slotBefore: [1, 2, 16, 32], servos: {} }, modeRanges: ranges }).slotWrite, [3, 1, 2, 16, 32]);
    });

    test('slot no longer ours (power cycled, or changed in the Modes tab): left alone', async () => {
        const { holdRecoveryPlan } = await import('../js/servoWizardSession.js');
        const rec = { slot: 3, slotBefore: [0, 0, 0, 0], servos: {} };
        for (const m of [{ id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } }, { id: 12, auxChannelIndex: 0, range: { start: 1300, end: 1700 } },
            { id: 12, auxChannelIndex: 1, range: { start: 900, end: 2100 } }, { id: 1, auxChannelIndex: 0, range: { start: 900, end: 2100 } }]) {
            const ranges = [];
            ranges[3] = m;
            assert.equal(holdRecoveryPlan({ record: rec, modeRanges: ranges }).slotWrite, null, JSON.stringify(m));
        }
    });

    test('servos: only those that still carry the hold pattern get their original config', async () => {
        const { holdRecoveryPlan } = await import('../js/servoWizardSession.js');
        const orig = { min: 1100, max: 1900, middle: 1500, rate: -100 };
        const servoConfig = [];
        servoConfig[1] = { min: 1100, max: 1900, middle: 1700, rate: 0 };   // held at 1700
        servoConfig[2] = { min: 1100, max: 1950, middle: 1950, rate: 0 };   // held beyond max: max widened
        servoConfig[3] = { ...orig };                                        // power cycled
        servoConfig[4] = { min: 1200, max: 1900, middle: 1500, rate: 0 };   // rate 0 but narrower: not ours
        const plan = holdRecoveryPlan({ record: { slot: null, slotBefore: null, servos: { 1: orig, 2: orig, 3: orig, 4: orig } }, servoConfig });
        assert.deepEqual(plan.servoWrites, [{ index: 1, cfg: orig }, { index: 2, cfg: orig }]);
        assert.equal(plan.slotWrite, null);
    });

    test('servos left unsaved by the Throws Wizard: original config back while still exactly the unsaved one', async () => {
        const { holdRecoveryPlan } = await import('../js/servoWizardSession.js');
        const orig = { min: 1100, max: 1900, middle: 1500, rate: 100 };
        const unsaved = { min: 1100, max: 1850, middle: 1462, rate: 100 };
        const servoConfig = [];
        servoConfig[1] = { ...unsaved };                         // connection lost after a lock
        servoConfig[2] = { ...orig };                            // power cycled: EEPROM values
        servoConfig[3] = { ...unsaved, middle: 1470 };           // changed elsewhere since: not ours
        const rec = { slot: null, slotBefore: null, servos: { 1: { ...orig, unsaved }, 2: { ...orig, unsaved }, 3: { ...orig, unsaved } } };
        assert.deepEqual(holdRecoveryPlan({ record: rec, servoConfig }).servoWrites, [{ index: 1, cfg: orig }]);
    });

    test('no record: nothing to do', async () => {
        const { holdRecoveryPlan } = await import('../js/servoWizardSession.js');
        assert.deepEqual(holdRecoveryPlan({ record: null }), { slotWrite: null, servoWrites: [] });
    });
});
