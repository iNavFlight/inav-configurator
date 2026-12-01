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
        const s = new ServoWizardSession(fc.io, { count: 14 });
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
        const s = new ServoWizardSession(fc.io);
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
        const s = new ServoWizardSession(fc.io);
        await s.begin();
        const r = await s.drive(3);
        assert.equal(r.us, 1650);
        assert.equal(fc.output(4), 1650);
    });

    test('S2: restore is bit-identical, also in the middle of a run', async () => {
        const fc = fakeFc();
        const before = fc.cfg.map((c) => ({ ...c }));
        const s = new ServoWizardSession(fc.io);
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
        const s = new ServoWizardSession(fc.io);
        await s.begin();
        await s.drive(0);
        assert.equal(await s.watchdog(), 'ok');
        fc.armed = true;
        assert.equal(await s.watchdog(), 'aborted');
        assert.deepEqual(fc.cfg, before);
        await assert.rejects(s.drive(1), /NOT_ACTIVE/);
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
        assert.equal(b.version, 1);
    });
});
