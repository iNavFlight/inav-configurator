#!/usr/bin/env node
/**
 * Tests for the servo wizard session (js/servoWizardSession.js) against a
 * fake flight controller that models the firmware's servo output:
 *   output = clamp(middle + rate/100 * mix * scale, min, max)   (servos.c:851-874)
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { copy } from './helpers/cut.mjs';
import { ServoWizardSession, needsProvisionalMixer, isProvisionalMixer, makeBackup, holdRecoveryPlan } from '../js/servoWizardSession.js';

function fakeFc() {
    const cfg = Array.from({ length: 18 }, (_, i) => ({ min: 1000, max: 2000, middle: 1500, rate: i % 2 ? -100 : 100 }));
    const fc = {
        cfg, armed: false, writes: 0, stick: 0, // stick: mix value -500..500 on every servo
        output(i) {
            const c = cfg[i];
            let v = (c.rate / 100) * fc.stick;
            v = v > 0 ? v * (c.max - c.middle) / 500 : v * (c.middle - c.min) / 500;
            return Math.max(c.min, Math.min(c.max, Math.round(c.middle + v)));
        },
        io: {
            readServoConfig: async () => copy(cfg),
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

    test('narrow max is respected', async () => {
        const fc = fakeFc();
        fc.cfg[4] = { min: 1100, max: 1650, middle: 1400, rate: 100 };
        const s = new ServoWizardSession(fc.io, { offset: 250 });
        await s.begin();
        const r = await s.drive(3);
        assert.equal(r.us, 1650);
        assert.equal(fc.output(4), 1650);
    });

    test('restore is bit-identical, also in the middle of a run', async () => {
        const fc = fakeFc();
        const before = copy(fc.cfg);
        const s = new ServoWizardSession(fc.io, { offset: 250 });
        await s.begin();
        await s.drive(5);
        assert.equal(await s.restore(), true);
        assert.deepEqual(fc.cfg, before);
    });

    test('a servo that did not take its config back: the restore says so', async () => {
        const fc = fakeFc();
        const s = new ServoWizardSession(fc.io, { count: 3 });
        await s.begin();
        fc.io.writeServoConfig = async (i, c) => { if (i !== 2) fc.cfg[i] = { ...c }; };
        assert.equal(await s.restore(), false);
        assert.equal(s.pending, true);
    });

    test('does not start when armed, aborts and restores when armed during the run', async () => {
        const fc = fakeFc();
        fc.armed = true;
        await assert.rejects(new ServoWizardSession(fc.io).begin(), /ARMED/);
        assert.equal(fc.writes, 0);

        fc.armed = false;
        const before = copy(fc.cfg);
        const s = new ServoWizardSession(fc.io, { offset: 250 });
        await s.begin();
        await s.drive(0);
        assert.equal(await s.watchdog(), 'ok');
        fc.armed = true;
        assert.equal(await s.watchdog(), 'aborted');
        assert.equal(await s.watchdog(), 'idle');
        assert.deepEqual(fc.cfg, before);
        await assert.rejects(s.drive(1), /NOT_ACTIVE/);
    });

    test('a restore that did not get through stays pending until one did', async () => {
        const fc = fakeFc();
        const before = copy(fc.cfg);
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
        assert.deepEqual([b.servoRules[0].rate, b.servoConfig[0].rate], [100, 100]);
    });
});

// What a lost connection left on the FC, undone on the next connection
describe('hold recovery plan', () => {
    const onSlot3 = (range) => [undefined, undefined, undefined, range];

    test('slot still the wizards\' MANUAL range (id 12, CH5, 900..2100): back as it was; unused before -> ARM with an empty range', () => {
        const modeRanges = onSlot3({ id: 12, auxChannelIndex: 0, range: { start: 900, end: 2100 } });
        const slotWrite = (slotBefore) => holdRecoveryPlan({ record: { slot: 3, slotBefore, servos: {} }, modeRanges }).slotWrite;
        assert.deepEqual(slotWrite([27, 1, 0, 0]), [3, 0, 1, 0, 0]);
        // a used slot before (ANGLE 1 on CH7 1300..1700 us = steps 16..32): its values again
        assert.deepEqual(slotWrite([1, 2, 16, 32]), [3, 1, 2, 16, 32]);
    });

    test('slot no longer ours (power cycled, or changed in the Modes tab): left alone', () => {
        const record = { slot: 3, slotBefore: [0, 0, 0, 0], servos: {} };
        for (const m of [{ id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } }, { id: 12, auxChannelIndex: 0, range: { start: 1300, end: 1700 } },
            { id: 12, auxChannelIndex: 0, range: { start: 900, end: 1700 } }, { id: 12, auxChannelIndex: 1, range: { start: 900, end: 2100 } },
            { id: 1, auxChannelIndex: 0, range: { start: 900, end: 2100 } }, undefined]) {
            assert.equal(holdRecoveryPlan({ record, modeRanges: onSlot3(m) }).slotWrite, null, JSON.stringify(m));
        }
    });

    test('servos: only those that still carry the hold pattern get their original config', () => {
        const orig = { min: 1100, max: 1900, middle: 1500, rate: -100 };
        const servoConfig = [undefined,
            { min: 1100, max: 1900, middle: 1700, rate: 0 },   // held at 1700
            { min: 1100, max: 1950, middle: 1950, rate: 0 },   // held beyond max: max widened
            { ...orig },                                       // power cycled
            { min: 1200, max: 1900, middle: 1500, rate: 0 }];  // rate 0 but narrower: not ours
        const plan = holdRecoveryPlan({ record: { slot: null, slotBefore: null, servos: { 1: orig, 2: orig, 3: orig, 4: orig } }, servoConfig });
        assert.deepEqual(plan, { slotWrite: null, servoWrites: [{ index: 1, cfg: orig }, { index: 2, cfg: orig }] });
    });

    test('servos left unsaved by the Throws Wizard: original config back while still exactly the unsaved one', () => {
        const orig = { min: 1100, max: 1900, middle: 1500, rate: 100 };
        const unsaved = { min: 1100, max: 1850, middle: 1462, rate: 100 };
        const servoConfig = [undefined,
            { ...unsaved },                 // connection lost after a lock
            { ...orig },                    // power cycled: EEPROM values
            { ...unsaved, middle: 1470 }];  // changed elsewhere since: not ours
        const record = { slot: null, slotBefore: null, servos: { 1: { ...orig, unsaved }, 2: { ...orig, unsaved }, 3: { ...orig, unsaved } } };
        assert.deepEqual(holdRecoveryPlan({ record, servoConfig }).servoWrites, [{ index: 1, cfg: orig }]);
    });

    test('no record: nothing to do', () => {
        assert.deepEqual(holdRecoveryPlan({ record: null }), { slotWrite: null, servoWrites: [] });
    });
});
