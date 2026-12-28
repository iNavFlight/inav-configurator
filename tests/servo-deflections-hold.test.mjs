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

/*
 * The neutral point set on the page is the neutral point after locking (1500 -> 1462,
 * lock, the elevon stays at 1462). This fake FC computes every output from the config in its
 * RAM and the mixer value, as servos.c:843-866 does: rate 0 -> middle; else
 * rate * mix / 100, scaled by (max - middle) / 500 above, (middle - min) / 500 below,
 * cut toward zero, + middle, clamped. So a jump shows as a step of more than 10 us.
 */
function physFc(configs, mix) {
    const ram = structuredClone(configs);
    const fc = fakeFc({});
    fc.mix = mix;            // { index: mixer value -500..500 }
    fc.trace = {};           // { index: [outputs after each write] }
    fc.unsaved = [];
    const output = (i) => {
        const c = ram[i];
        if (c.rate === 0) return Math.max(c.min, Math.min(c.max, c.middle));
        const v = c.rate * (fc.mix[i] || 0) / 100;
        const s = Math.trunc(v > 0 ? v * (c.max - c.middle) / 500 : v * (c.middle - c.min) / 500);
        return Math.max(c.min, Math.min(c.max, c.middle + s));
    };
    Object.keys(ram).forEach((i) => { fc.trace[i] = [output(i)]; });
    fc.io.readOutputs = async () => Object.keys(ram).reduce((a, i) => { a[i] = output(i); return a; }, []);
    const write = fc.io.writeServoConfig;
    fc.io.writeServoConfig = async (i, cfg) => {
        await write(i, cfg);
        ram[i] = { ...cfg };
        fc.trace[i].push(output(i));
    };
    fc.io.noteUnsaved = (i, cfg) => fc.unsaved.push([i, cfg.middle, cfg.max]);
    fc.ram = ram;
    fc.output = output;
    return fc;
}
const smooth = (list) => list.every((us, k) => k === 0 || Math.abs(us - list[k - 1]) <= 10);
const ELEVON = { min: 1000, max: 2000, middle: 1500, rate: 100 };
const GEAR = { min: 1000, max: 1900, middle: 1500, rate: 100 };

describe('neutral point after locking: the values set on the page, unsaved until Save', () => {
    test('elevon 1500 -> 1462, locked: stays at 1462 under the new config, recorded as unsaved', async () => {
        const fc = physFc({ 3: ELEVON }, {});
        const h = new ServoHolder(fc.io, quick);
        const edited = { 3: { ...ELEVON, middle: 1462 } };
        assert.equal(await h.hold([{ index: 3, us: 1462 }], { 3: ELEVON }, edited), 'held');
        await h.kick();
        await h.release();
        assert.equal(fc.output(3), 1462);
        assert.deepEqual(fc.ram[3], edited[3]);
        assert.ok(smooth(fc.trace[3]), fc.trace[3].join(' '));
        assert.equal(h.held, false);
        assert.equal(h.dirty, true);
        assert.deepEqual(fc.unsaved, [[3, 1462, 2000]]);
        assert.deepEqual(fc.notes, [['note', 3, 1500]], 'the record stays until saved or put back');
    });

    test('then an endpoint unlocked and locked: from 1462 to it and back to 1462, never through 1500', async () => {
        const fc = physFc({ 3: ELEVON }, {});
        const h = new ServoHolder(fc.io, quick);
        const edited = { 3: { ...ELEVON, middle: 1462 } };
        await h.hold([{ index: 3, us: 1462 }], { 3: ELEVON }, edited);
        await h.kick();
        await h.release();
        edited[3].max = 1900;
        assert.equal(await h.hold([{ index: 3, us: 1900 }], { 3: ELEVON }, edited), 'held');
        await h.kick();
        assert.equal(fc.output(3), 1900);
        await h.release();
        assert.equal(fc.output(3), 1462);
        assert.deepEqual(fc.ram[3], { ...ELEVON, middle: 1462, max: 1900 });
        assert.ok(smooth(fc.trace[3]), fc.trace[3].join(' '));
        assert.deepEqual(fc.unsaved.at(-1), [3, 1462, 1900]);
    });

    test('another surface unlocked: the first stays where its new neutral point is', async () => {
        const fc = physFc({ 3: ELEVON, 4: ELEVON }, {});
        const h = new ServoHolder(fc.io, quick);
        const loaded = { 3: ELEVON, 4: ELEVON };
        const edited = { 3: { ...ELEVON, middle: 1462 }, 4: { ...ELEVON } };
        await h.hold([{ index: 3, us: 1462 }], loaded, edited);
        await h.kick();
        // straight to the other surface, servo 3 still held: it goes to its free position
        assert.equal(await h.hold([{ index: 4, us: 1600 }], loaded, edited), 'held');
        await h.kick();
        assert.equal(fc.output(3), 1462);
        assert.equal(fc.output(4), 1600);
        assert.deepEqual(Object.keys(h.unsaved), ['3']);
        assert.ok(smooth(fc.trace[3]) && smooth(fc.trace[4]));
    });

    test('gear standing at its end (rest far from the middle): no jump when its middle and max change', async () => {
        const fc = physFc({ 5: GEAR }, { 5: 500 });
        assert.equal(fc.output(5), 1900);
        const h = new ServoHolder(fc.io, quick);
        const edited = { 5: { ...GEAR, middle: 1450 } };
        await h.hold([{ index: 5, us: 1450 }], { 5: GEAR }, edited);
        await h.kick();
        edited[5].max = 1850;
        await h.release();
        assert.equal(fc.output(5), 1850, 'extended, at the new endpoint');
        assert.ok(smooth(fc.trace[5]), fc.trace[5].join(' '));
    });

    test('back to the loaded value before locking: released as before, nothing unsaved', async () => {
        const fc = physFc({ 3: ELEVON }, {});
        const h = new ServoHolder(fc.io, quick);
        const edited = { 3: { ...ELEVON, middle: 1462 } };
        await h.hold([{ index: 3, us: 1462 }], { 3: ELEVON }, edited);
        await h.kick();
        edited[3].middle = 1500;
        await h.release();
        assert.equal(h.dirty, false);
        assert.deepEqual(fc.notes, [['note', 3, 1500], ['clear', 3]]);
        assert.deepEqual(fc.unsaved, []);
    });

    test('left without saving (back, tab, disconnect): slowly back to the loaded config, from where the servo stands now', async () => {
        const fc = physFc({ 3: ELEVON }, {});
        const h = new ServoHolder(fc.io, quick);
        await h.hold([{ index: 3, us: 1462 }], { 3: ELEVON }, { 3: { ...ELEVON, middle: 1462 } });
        await h.kick();
        await h.release();
        fc.mix[3] = 100;   // a stick moved it meanwhile: 1462 + 100 * 538 / 500 = 1569
        assert.equal(fc.output(3), 1569);
        fc.trace[3] = [fc.output(3)];
        await h.release(true);
        assert.deepEqual(fc.ram[3], ELEVON);
        assert.equal(fc.output(3), 1600);
        assert.ok(smooth(fc.trace[3]), fc.trace[3].join(' '));
        assert.equal(h.dirty, false);
        assert.deepEqual(fc.notes.at(-1), ['clear', 3]);
    });

    test('armed or no answer with only unsaved servos: the loaded configs at once', async () => {
        for (const [setup, state] of [[(fc) => { fc.armed = true; }, 'released'], [(fc) => { fc.armed = null; }, 'lost']]) {
            const fc = physFc({ 3: ELEVON }, {});
            const h = new ServoHolder(fc.io, quick);
            await h.hold([{ index: 3, us: 1462 }], { 3: ELEVON }, { 3: { ...ELEVON, middle: 1462 } });
            await h.kick();
            await h.release();
            assert.equal(await h.watchdog(), 'ok');
            setup(fc);
            assert.equal(await h.watchdog(), state);
            assert.deepEqual(fc.ram[3], ELEVON);
            assert.equal(h.dirty, false);
            assert.equal(await h.watchdog(), 'idle');
        }
    });

    test('a failed write of the loaded config: it stays unsaved, the next try gets it out', async () => {
        const fc = physFc({ 3: ELEVON }, {});
        const h = new ServoHolder(fc.io, quick);
        await h.hold([{ index: 3, us: 1462 }], { 3: ELEVON }, { 3: { ...ELEVON, middle: 1462 } });
        await h.kick();
        await h.release();
        fc.failWrites = 1;
        await assert.rejects(h.releaseNow());
        assert.equal(h.dirty, true);
        await h.releaseNow();
        assert.deepEqual(fc.ram[3], ELEVON);
        assert.equal(h.dirty, false);
    });

    test('saved: nothing left to put back, no write', async () => {
        const fc = physFc({ 3: ELEVON }, {});
        const h = new ServoHolder(fc.io, quick);
        await h.hold([{ index: 3, us: 1462 }], { 3: ELEVON }, { 3: { ...ELEVON, middle: 1462 } });
        await h.kick();
        await h.release();
        const writes = fc.writes.length;
        h.forgetUnsaved();
        assert.equal(h.dirty, false);
        assert.equal(fc.writes.length, writes);
        assert.deepEqual(fc.notes.at(-1), ['clear', 3]);
        await h.release(true);
        assert.equal(fc.writes.length, writes, 'leaving after the save puts nothing back');
    });
});

// The write of the free config takes one MSP round trip: what happens meanwhile
describe('while the config set on the page is being written', () => {
    const lockedUntilWrite = async () => {
        const fc = physFc({ 3: ELEVON }, {});
        const h = new ServoHolder(fc.io, quick);
        await h.hold([{ index: 3, us: 1462 }], { 3: ELEVON }, { 3: { ...ELEVON, middle: 1462 } });
        await h.kick();
        const g = gate();
        fc.writeGate = g.p;
        const locked = h.release();
        await new Promise((r) => setTimeout(r, 0));
        return { fc, h, g, locked };
    };

    test('recorded as unsaved before the write: a connection lost before its answer is still undone', async () => {
        const { fc, g, locked } = await lockedUntilWrite();
        assert.deepEqual(fc.unsaved, [[3, 1462, 2000]]);
        fc.writeGate = null;
        g.open();
        await locked;
    });

    test('page left meanwhile (restore): the loaded config ends up on the FC, nothing unsaved', async () => {
        const { fc, h, g, locked } = await lockedUntilWrite();
        const restored = h.release(true);
        fc.writeGate = null;
        g.open();
        await Promise.all([locked, restored]);
        assert.deepEqual(fc.ram[3], ELEVON);
        assert.equal(h.dirty, false);
        assert.ok(smooth(fc.trace[3]), fc.trace[3].join(' '));
    });

    test('an unsaved servo unlocked while its loaded config is written at once: busy, its record stays', async () => {
        const fc = physFc({ 3: ELEVON }, {});
        const h = new ServoHolder(fc.io, quick);
        await h.hold([{ index: 3, us: 1462 }], { 3: ELEVON }, { 3: { ...ELEVON, middle: 1462 } });
        await h.kick();
        await h.release();
        const g = gate();
        fc.writeGate = g.p;
        const now = h.releaseNow();
        assert.equal(await h.hold([{ index: 3, us: 1600 }], { 3: ELEVON }, { 3: { ...ELEVON } }), 'busy');
        fc.writeGate = null;
        g.open();
        await now;
        assert.deepEqual(fc.ram[3], ELEVON);
        assert.deepEqual(fc.notes.at(-1), ['clear', 3]);
        assert.equal(h.dirty, false);
    });
});
