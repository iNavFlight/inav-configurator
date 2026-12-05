#!/usr/bin/env node
/**
 * Holding servos on the Throws Wizard (js/servoDeflections.js ServoHolder) against a fake FC.
 * A held servo gets rate 0 and middle = position (RAM only, MSP2_INAV_SET_SERVO_CONFIG,
 * fc_msp.c:431-438); its output then is the middle (servos.c:848-864 with servo rate 0).
 * The ramp moves at most 10 us per step (RAMP_STEP_US), so expected positions are written
 * out by hand: from 1900 towards 1950 the first step is 1910.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ServoHolder } from '../js/servoDeflections.js';

const ORIG = { min: 1000, max: 2000, middle: 1500, rate: 100 };

// out: what MSP_SERVO reports; writes: [index, cfg]; gates make a call wait until opened
function fakeFc(out = { 3: 1900 }) {
    const fc = {
        out: Object.assign([], out),
        armed: false,
        writes: [],
        notes: [],
        failWrites: 0,       // the next n writes reject (no answer)
        armedGate: null,     // a promise isArmed waits for
        readGate: null,
        writeGate: null,
        io: {
            isArmed: async () => {
                if (fc.armedGate) await fc.armedGate;
                if (fc.armed === null) throw new Error('no answer');
                return fc.armed;
            },
            readOutputs: async () => {
                if (fc.readGate) await fc.readGate;
                if (fc.out === null) throw new Error('no answer');
                return fc.out.slice();
            },
            writeServoConfig: async (i, cfg) => {
                if (fc.writeGate) await fc.writeGate;
                if (fc.failWrites > 0) {
                    fc.failWrites--;
                    throw new Error('no answer');
                }
                fc.writes.push([i, { ...cfg }]);
            },
            noteHold: (i, orig) => fc.notes.push(['note', i, orig.middle]),
            clearHold: (i) => fc.notes.push(['clear', i]),
        },
    };
    return fc;
}
const gate = () => {
    let open;
    const p = new Promise((r) => { open = r; });
    return { p, open };
};
const quick = { sleep: () => Promise.resolve() };
const middles = (fc, i = 3) => fc.writes.filter(([x]) => x === i).map(([, c]) => (c.rate === 0 ? c.middle : 'orig'));

describe('K2: held from where the servo stands, released back there', () => {
    test('gear at 1900 (middle 1500): hold 1950 ramps 1900 -> 1950, release ramps back to 1900, then the original config', async () => {
        const fc = fakeFc({ 3: 1900 });
        const h = new ServoHolder(fc.io, quick);
        assert.equal(await h.hold([{ index: 3, us: 1950 }], { 3: ORIG }), 'held');
        await h.kick();
        await h.release();
        assert.deepEqual(middles(fc), [1910, 1920, 1930, 1940, 1950, 1940, 1930, 1920, 1910, 1900, 'orig']);
        assert.deepEqual(fc.writes.at(-1), [3, ORIG]);
        // held config: endpoints widened to the position (1950 is inside 1000..2000)
        assert.deepEqual(fc.writes[0][1], { min: 1000, max: 2000, middle: 1910, rate: 0 });
        assert.equal(h.held, false);
        // recorded before the first write, cleared after the original config was answered
        assert.deepEqual(fc.notes, [['note', 3, 1500], ['clear', 3]]);
    });

    test('target where it stands: the held config is still written once (it does not follow the sticks)', async () => {
        const fc = fakeFc({ 3: 1500 });
        const h = new ServoHolder(fc.io, quick);
        await h.hold([{ index: 3, us: 1500 }], { 3: ORIG });
        await h.kick();
        assert.deepEqual(middles(fc), [1500]);
    });

    test('no servo positions from the FC, or a value that is no servo output: nothing held, nothing written', async () => {
        for (const out of [null, { 3: 0 }, { 3: 2600 }]) {
            const fc = fakeFc(out);
            const h = new ServoHolder(fc.io, quick);
            assert.equal(await h.hold([{ index: 3, us: 1600 }], { 3: ORIG }), 'noOutput');
            assert.equal(h.held, false);
            assert.deepEqual(fc.writes, []);
            assert.deepEqual(fc.notes, []);
        }
    });

    test('armed or no status: refused before anything is read or written', async () => {
        const fc = fakeFc();
        fc.armed = true;
        const h = new ServoHolder(fc.io, quick);
        assert.equal(await h.hold([{ index: 3, us: 1600 }], { 3: ORIG }), 'armed');
        fc.armed = null;
        assert.equal(await h.hold([{ index: 3, us: 1600 }], { 3: ORIG }), 'lost');
        assert.deepEqual(fc.writes, []);
    });

    test('another slider: the servos of the first go back to their rest and are released', async () => {
        const fc = fakeFc({ 3: 1500, 4: 1200 });
        const h = new ServoHolder(fc.io, quick);
        await h.hold([{ index: 4, us: 1220 }], { 3: ORIG, 4: ORIG });
        await h.kick();
        await h.hold([{ index: 3, us: 1510 }], { 3: ORIG, 4: ORIG });
        await h.kick();
        assert.deepEqual(middles(fc, 4), [1210, 1220, 1210, 1200, 'orig']);
        assert.deepEqual(middles(fc, 3), [1510]);
        assert.deepEqual(Object.keys(h.servos), ['3']);
    });
});

describe('K3: a hold that is no longer wanted when its answer arrives', () => {
    test('lock closed while the arm check is under way: nothing held, nothing written', async () => {
        const fc = fakeFc();
        const g = gate();
        fc.armedGate = g.p;
        const h = new ServoHolder(fc.io, quick);
        const pending = h.hold([{ index: 3, us: 1950 }], { 3: ORIG });
        h.cancel();
        g.open();
        assert.equal(await pending, 'cancelled');
        assert.equal(h.held, false);
        assert.deepEqual(fc.writes, []);
    });

    test('page left (release) while the servo positions are read: nothing held, nothing recorded', async () => {
        const fc = fakeFc();
        const g = gate();
        fc.readGate = g.p;
        const h = new ServoHolder(fc.io, quick);
        const pending = h.hold([{ index: 3, us: 1950 }], { 3: ORIG });
        await Promise.resolve();
        await h.release();
        g.open();
        assert.equal(await pending, 'cancelled');
        assert.equal(h.held, false);
        assert.deepEqual(fc.writes, []);
        assert.deepEqual(fc.notes, []);
    });

    test('slider moved on (no lock change): the later hold still counts', async () => {
        const fc = fakeFc({ 3: 1500 });
        const h = new ServoHolder(fc.io, quick);
        const a = h.hold([{ index: 3, us: 1520 }], { 3: ORIG });
        const b = h.hold([{ index: 3, us: 1530 }], { 3: ORIG });
        assert.deepEqual([await a, await b], ['held', 'held']);
        await h.kick();
        assert.equal(h.servos[3].pos, 1530);
    });
});

describe('K4: held until the original config was answered', () => {
    test('release at once with a failed write: the servo stays held, the next release gets it out', async () => {
        const fc = fakeFc({ 3: 1500 });
        const h = new ServoHolder(fc.io, quick);
        await h.hold([{ index: 3, us: 1510 }], { 3: ORIG });
        await h.kick();
        fc.failWrites = 1;
        await assert.rejects(h.releaseNow());
        assert.equal(h.held, true);
        assert.deepEqual(fc.notes, [['note', 3, 1500]]);
        await h.release();
        assert.equal(h.held, false);
        assert.deepEqual(fc.writes.at(-1), [3, ORIG]);
        assert.deepEqual(fc.notes.at(-1), ['clear', 3]);
    });

    test('slow release whose last write fails: release() rejects, the servo stays held', async () => {
        const fc = fakeFc({ 3: 1500 });
        const errors = [];
        const h = new ServoHolder(fc.io, { ...quick, onError: (e) => errors.push(e.message) });
        await h.hold([{ index: 3, us: 1500 }], { 3: ORIG });
        await h.kick();
        // the ramp's write of the original config, the release at once after the error and
        // release()'s own last try all fail (two failures are absorbed by that last try)
        fc.failWrites = 3;
        await assert.rejects(h.release());
        assert.equal(h.held, true);
        assert.deepEqual(errors, ['no answer']);
    });

    test('taken again while its original config is written: it stays held and gets the held config again', async () => {
        const fc = fakeFc({ 3: 1500 });
        const h = new ServoHolder(fc.io, quick);
        await h.hold([{ index: 3, us: 1510 }], { 3: ORIG });
        await h.kick();
        // the other slider: servo 3 goes back to 1500 and gets its original config ...
        await h.hold([], { 3: ORIG });
        const g = gate();
        fc.writeGate = g.p;
        const loop = h.kick();
        await new Promise((r) => setTimeout(r, 0));
        // ... while that write is under way, servo 3 is taken again at 1500
        assert.equal(await h.hold([{ index: 3, us: 1500 }], { 3: ORIG }), 'held');
        fc.writeGate = null;
        g.open();
        await loop;
        await h.kick();
        assert.equal(h.held, true);
        assert.deepEqual(middles(fc), [1510, 1500, 'orig', 1500]);
    });

    test('watchdog: armed -> released at once; no status and no answer to the release -> failed, still held', async () => {
        const fc = fakeFc({ 3: 1500 });
        const h = new ServoHolder(fc.io, quick);
        await h.hold([{ index: 3, us: 1510 }], { 3: ORIG });
        await h.kick();
        assert.equal(await h.watchdog(), 'ok');
        fc.armed = null;
        fc.failWrites = 1;
        assert.equal(await h.watchdog(), 'failed');
        assert.equal(h.held, true);
        fc.armed = true;
        assert.equal(await h.watchdog(), 'released');
        assert.equal(h.held, false);
        assert.deepEqual(fc.writes.at(-1), [3, ORIG]);
        assert.equal(await h.watchdog(), 'idle');
    });

    test('a write error while ramping: reported, every servo released at once', async () => {
        const fc = fakeFc({ 3: 1500 });
        const errors = [];
        const h = new ServoHolder(fc.io, { ...quick, onError: (e) => errors.push(e.message) });
        fc.failWrites = 1;
        await h.hold([{ index: 3, us: 1600 }], { 3: ORIG });
        await h.kick();
        await new Promise((r) => setTimeout(r, 0));
        assert.deepEqual(errors, ['no answer']);
        assert.equal(h.held, false);
        assert.deepEqual(fc.writes, [[3, ORIG]]);
    });
});

// A lock opened again while release() still ramps back: the newer hold wins
describe('release() and a newer hold', () => {
    const tick = { sleep: () => new Promise((r) => setTimeout(r, 0)) };
    const steps = (list) => list.every((m, k) => k === 0 || m === 'orig' || list[k - 1] === 'orig' || Math.abs(m - list[k - 1]) <= 10);

    test('same lock again during the way back: no original config at once, held again at 1800 without a jump', async () => {
        const fc = fakeFc({ 3: 1500 });
        const h = new ServoHolder(fc.io, tick);
        await h.hold([{ index: 3, us: 1800 }], { 3: ORIG });
        await h.kick();
        h.cancel();
        const rel = h.release();
        for (let k = 0; k < 5; k++) await new Promise((r) => setTimeout(r, 0));
        h.cancel();
        assert.equal(await h.hold([{ index: 3, us: 1800 }], { 3: ORIG }), 'held');
        await rel;
        await h.kick();
        const m = middles(fc);
        assert.ok(!m.includes('orig'), m.join(' '));
        assert.ok(steps(m), m.join(' '));
        assert.equal(m.at(-1), 1800);
        assert.equal(h.held, true);
    });

    test('another lock during the way back: the first servo ramps back to its rest before its original config, the second is held', async () => {
        const fc = fakeFc({ 3: 1500, 4: 1500 });
        const h = new ServoHolder(fc.io, tick);
        await h.hold([{ index: 3, us: 1800 }], { 3: ORIG, 4: ORIG });
        await h.kick();
        h.cancel();
        const rel = h.release();
        for (let k = 0; k < 5; k++) await new Promise((r) => setTimeout(r, 0));
        h.cancel();
        assert.equal(await h.hold([{ index: 4, us: 1800 }], { 3: ORIG, 4: ORIG }), 'held');
        await rel;
        await h.kick();
        const m3 = middles(fc, 3);
        assert.ok(steps(m3), m3.join(' '));
        assert.deepEqual(m3.slice(-2), [1500, 'orig']);
        assert.equal(middles(fc, 4).at(-1), 1800);
        assert.deepEqual(Object.keys(h.servos), ['4']);
    });

    test('other group, its servo positions not reported: the first group still goes back and is released', async () => {
        const fc = fakeFc({ 3: 1500, 4: 1200 });
        const h = new ServoHolder(fc.io, quick);
        await h.hold([{ index: 4, us: 1220 }], { 3: ORIG, 4: ORIG });
        await h.kick();
        fc.out = null;
        assert.equal(await h.hold([{ index: 3, us: 1600 }], { 3: ORIG, 4: ORIG }), 'noOutput');
        await h.kick();
        assert.deepEqual(middles(fc, 4), [1210, 1220, 1210, 1200, 'orig']);
        assert.equal(h.held, false);
    });
});
