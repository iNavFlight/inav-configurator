#!/usr/bin/env node
/**
 * Identify on a real airplane: the servo swings to both sides of its middle until
 * the user clicks its surface (oscillate), then stands off centre in one clear direction
 * (drive). The distance is chosen on the safety page (100 / 175 / 250 us, small by default)
 * and never goes beyond the endpoints min / max. Nothing writes after a hold, a centre or a
 * restore, and a write the FC does not answer ends the swing.
 *
 * Fake FC as in servo-wizard-review.test.mjs; fake clock: every sleep step is 60 ms.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ServoWizardSession, oscillateTarget, driveTarget, DRIVE_OFFSETS_US, DRIVE_OFFSET_US } from '../js/servoWizardSession.js';

function fakeFc(n = 18) {
    const cfg = Array.from({ length: n }, () => ({ min: 1000, max: 2000, middle: 1500, rate: 100 }));
    const fc = {
        cfg, writes: [], fail: false,
        io: {
            readServoConfig: async () => cfg.map((c) => ({ ...c })),
            writeServoConfig: async (i, c) => {
                if (fc.fail) throw new Error('timeout');
                fc.writes.push([i, c.middle, c.rate]);
                cfg[i] = { ...c };
            },
            isArmed: async () => false,
        },
    };
    return fc;
}

// fake clock: sleep advances 60 ms and yields to the event loop
function clock() {
    const c = { t: 0 };
    c.now = () => c.t;
    c.sleep = (ms) => new Promise((r) => setImmediate(() => { c.t += ms; r(); }));
    return c;
}
const turns = (n) => new Promise(async (r) => { for (let i = 0; i < n; i++) await new Promise((s) => setImmediate(s)); r(); });

async function session(fc, opts = {}) {
    const c = clock();
    const s = new ServoWizardSession(fc.io, { count: 4, now: c.now, sleep: c.sleep, ...opts });
    await s.begin();
    fc.writes = [];
    return s;
}

describe('distance', () => {
    test('small by default, only the three choices', () => {
        assert.equal(DRIVE_OFFSET_US, 100);
        assert.deepEqual(DRIVE_OFFSETS_US, [100, 175, 250]);
        assert.equal(new ServoWizardSession(fakeFc().io).offset, 100);
        assert.equal(new ServoWizardSession(fakeFc().io, { offset: 175 }).offset, 175);
        assert.equal(new ServoWizardSession(fakeFc().io, { offset: 400 }).offset, 100, 'no other value');
    });

    test('oscillateTarget: sine around the middle, within min / max', () => {
        const cfg = { min: 1000, max: 2000, middle: 1500 };
        assert.equal(oscillateTarget(cfg, 0, 100), 1500);
        assert.equal(oscillateTarget(cfg, 300, 100), 1600);   // quarter period of 1200 ms
        assert.equal(oscillateTarget(cfg, 900, 100), 1400);
        // end stop near the middle: the endpoint holds (spoiler closed at 1450)
        assert.equal(oscillateTarget({ min: 1450, max: 2000, middle: 1500 }, 900, 100), 1450);
        assert.equal(oscillateTarget({ min: 1000, max: 1530, middle: 1500 }, 300, 100), 1530);
    });
});

describe('swing until the click, then stand off centre', () => {
    test('swings both ways by the chosen distance, the others stay at middle', async () => {
        const fc = fakeFc();
        const s = await session(fc, { offset: 175 });
        await s.oscillate(0);
        await turns(40);
        assert.ok(s.oscillating);
        const mids = fc.writes.filter(([i]) => i === 1).map(([, m]) => m);
        assert.ok(mids.length > 10, `${mids.length} writes`);
        assert.ok(Math.max(...mids) > 1500 + 150 && Math.min(...mids) < 1500 - 150, 'both sides');
        assert.ok(mids.every((m) => m >= 1500 - 175 && m <= 1500 + 175), 'never beyond the distance');
        assert.ok(fc.writes.every(([i, , rate]) => i === 1 && rate === 0), 'only servo 1, rate 0');
        assert.throws(() => s.measured(1), /NOT_DRIVEN/, 'no direction while it swings');
        await s.restore();
    });

    test('click (drive): the swing stops, the servo stands at the drive target, nothing writes after', async () => {
        const fc = fakeFc();
        const s = await session(fc, { offset: 100 });
        await s.oscillate(1);
        await turns(10);
        await s.drive(1);
        assert.equal(s.oscillating, false);
        const n = fc.writes.length;
        assert.deepEqual(fc.writes[n - 1], [2, driveTarget({ min: 1000, max: 2000, middle: 1500 }, 100).us, 0]);
        assert.equal(fc.cfg[2].middle, 1600);
        await turns(20);
        assert.equal(fc.writes.length, n, 'no write after the hold');
        assert.equal(s.measured(1), 1);
        await s.restore();
    });

    test('next position: the swinging servo goes back to middle first', async () => {
        const fc = fakeFc();
        const s = await session(fc);
        await s.oscillate(0);
        await turns(5);
        await s.oscillate(1);
        // servo 1 back to middle before servo 2 gets its first write
        const firstOf2 = fc.writes.findIndex(([i]) => i === 2);
        const lastOf1 = fc.writes.map(([i]) => i).lastIndexOf(1);
        assert.ok(lastOf1 < firstOf2);
        assert.deepEqual(fc.writes[lastOf1], [1, 1500, 0]);
        await turns(10);
        assert.equal(fc.cfg[1].middle, 1500, 'servo 1 stays at middle');
        await s.restore();
    });

    test('centre ("again"): the swing stops and the servo is at middle', async () => {
        const fc = fakeFc();
        const s = await session(fc);
        await s.oscillate(2);
        await turns(7);
        await s.center();
        const n = fc.writes.length;
        assert.equal(fc.cfg[3].middle, 1500);
        await turns(20);
        assert.equal(fc.writes.length, n);
        await s.restore();
    });

    test('restore while it swings: snapshot back, no write afterwards', async () => {
        const fc = fakeFc();
        const s = await session(fc);
        await s.oscillate(0);
        await turns(9);
        assert.equal(await s.restore(), true);
        const n = fc.writes.length;
        await turns(20);
        assert.equal(fc.writes.length, n);
        assert.deepEqual(fc.cfg[1], { min: 1000, max: 2000, middle: 1500, rate: 100 });
    });

    test('a write the FC does not answer ends the swing', async () => {
        const fc = fakeFc();
        const s = await session(fc);
        await s.oscillate(0);
        fc.fail = true;
        await turns(10);
        assert.equal(s.oscillating, false);
        fc.fail = false;
        await s.restore();
    });

    test('narrow endpoints: the swing stays inside them', async () => {
        const fc = fakeFc();
        fc.cfg[1] = { min: 1480, max: 1560, middle: 1500, rate: 100 };
        const s = await session(fc, { offset: 250 });
        await s.oscillate(0);
        await turns(40);
        const mids = fc.writes.filter(([i]) => i === 1).map(([, m]) => m);
        assert.ok(mids.every((m) => m >= 1480 && m <= 1560), `${Math.min(...mids)}..${Math.max(...mids)}`);
        await s.restore();
    });
});
