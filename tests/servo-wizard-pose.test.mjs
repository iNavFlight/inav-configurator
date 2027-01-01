#!/usr/bin/env node
/**
 * Check page without a radio: a click on a function stands the servos where the
 * final mixer moves them for it, as the firmware mixes (servos.c:843-874), scaled to the
 * distance of the safety page and inside min / max. Release writes the final config back;
 * nothing while armed, and the watchdog releases when the FC is armed or does not answer.
 *
 * Expected values by hand from the formula: u = sum(input * rule / 100) * servo rate / 100,
 * clamped to +-1, us = middle + u * offset, clamped to min / max.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { poseTargets, ControlPose } from '../js/servoWizardSession.js';
import { generate, buildMixer, controlChecks, endStopServos, SW_INPUT } from '../js/servoWizardGenerator.js';

const servo = (index, rate = 100, extra = {}) => ({ index, min: 1000, max: 2000, middle: 1500, rate, ...extra });

describe('poseTargets', () => {
    test('one rule, reversed servo, untouched servo stays at middle', () => {
        const mixer = {
            rules: [{ target: 1, input: SW_INPUT.STABILIZED_PITCH, rate: 100 }, { target: 2, input: SW_INPUT.STABILIZED_PITCH, rate: 100 },
                { target: 3, input: SW_INPUT.STABILIZED_ROLL, rate: 100 }],
            servos: [servo(1), servo(2, -100), servo(3)],
        };
        assert.deepEqual(poseTargets(mixer, { [SW_INPUT.STABILIZED_PITCH]: 1 }, 100),
            [{ index: 1, us: 1600 }, { index: 2, us: 1400 }, { index: 3, us: 1500 }]);
    });

    test('the whole distance whatever the mixer share (elevon at 50, a small share, more than full)', () => {
        const mixer = {
            rules: [{ target: 1, input: SW_INPUT.STABILIZED_ROLL, rate: 50 }, { target: 3, input: SW_INPUT.STABILIZED_ROLL, rate: 5 },
                { target: 2, input: SW_INPUT.STABILIZED_ROLL, rate: 100 }, { target: 2, input: SW_INPUT.FEATURE_FLAPS, rate: 100 }],
            servos: [servo(1), servo(2), servo(3, -100)],
        };
        assert.deepEqual(poseTargets(mixer, { [SW_INPUT.STABILIZED_ROLL]: 1, [SW_INPUT.FEATURE_FLAPS]: 1 }, 250),
            [{ index: 1, us: 1750 }, { index: 2, us: 1750 }, { index: 3, us: 1250 }]);
    });

    test('end stop functions (scaled) move by their share, at most the whole distance: rule 40 of 175 -> 70', () => {
        const mixer = { rules: [{ target: 4, input: SW_INPUT.RC_CH5, rate: 40 }, { target: 5, input: SW_INPUT.RC_CH5, rate: 300 }],
            servos: [servo(4), servo(5)] };
        assert.deepEqual(poseTargets(mixer, { [SW_INPUT.RC_CH5]: 1 }, 175, [4, 5]), [{ index: 4, us: 1570 }, { index: 5, us: 1675 }]);
    });

    test('never beyond min / max (end stop near middle)', () => {
        const mixer = { rules: [{ target: 1, input: SW_INPUT.RC_CH5, rate: 100 }], servos: [servo(1, 100, { max: 1540 })] };
        assert.deepEqual(poseTargets(mixer, { [SW_INPUT.RC_CH5]: 1 }, 175), [{ index: 1, us: 1540 }]);
        assert.deepEqual(poseTargets(mixer, { [SW_INPUT.RC_CH5]: 1 }, 175, [1]), [{ index: 1, us: 1540 }]);
    });

    test('generated glider: every check moves each surface the way controlChecks expects', () => {
        const gen = generate({ ailerons: 2, flaps: 1, butterfly: true, camberFlaps: true, tail: 'vtail', drive: 'nose', spoilers: 'none' });
        const assignment = gen.surfaces.map((s, p) => ({ surface: s.id, measured: p % 2 ? -1 : 1 }));
        const cfg = {};
        for (let i = 0; i < 18; i++) cfg[i] = { min: 1000, max: 2000, middle: 1500, rate: 100 };
        const mixer = buildMixer(gen, assignment, { servoConfig: cfg });
        // output direction of each surface: +1 if an output above middle moves it the positive way
        const servoOf = {};
        assignment.forEach((a, p) => { servoOf[a.surface] = { index: mixer.servos[p].index, dir: a.measured }; });
        for (const check of controlChecks(gen)) {
            const pose = poseTargets(mixer, check.inputs, 100);
            for (const [surface, sign] of Object.entries(check.expected)) {
                const s = servoOf[surface];
                const us = pose.find((p) => p.index === s.index).us;
                assert.equal(Math.sign(us - 1500) * s.dir, sign, `${check.id}: ${surface}`);
            }
        }
    });
});

/*
 * Every check of a model, as the check page clicks it: each surface the check moves goes the
 * whole chosen distance in its direction (no mixer weight shrinks it), the others stay at
 * neutral; end stop functions move in their direction, no further than that distance.
 * Servo directions alternate (reversed servos) and the endpoints are wide, so only the
 * offset limits the throw.
 */
const MODELS = {
    flyingWing: { tail: 'none', drive: 'pusher', spoilers: 'none' },
    flyingWingRudder: { tail: 'wingRudder', drive: 'pusher', spoilers: 'none' },
    vTailGlider: { ailerons: 2, flaps: 1, butterfly: true, camberFlaps: true, tail: 'vtail', drive: 'nose', spoilers: 'none' },
    normalModel: { ailerons: 1, flaps: 1, tail: 'conventional', drive: 'nose', spoilers: 'wing', gear: true },
    mastGlider: { ailerons: 2, flaps: 1, butterfly: true, tail: 'conventional', drive: 'mast', spoilers: 'center', gear: true },
};

function modelPoses(build) {
    const gen = generate(build);
    const assignment = gen.surfaces.map((s, p) => ({ surface: s.id, measured: p % 2 ? -1 : 1 }));
    const cfg = {};
    for (let i = 0; i < 18; i++) cfg[i] = { min: 900, max: 2100, middle: 1500, rate: 100 };
    const mixer = buildMixer(gen, assignment, { servoConfig: cfg });
    const scaled = endStopServos(gen.surfaces, assignment, mixer.servos[0].index);
    return { gen, assignment, mixer, scaled };
}

describe('check poses: the chosen distance, fully, for every check of every model', () => {
    for (const [name, build] of Object.entries(MODELS)) {
        for (const offset of [100, 175, 250]) {
            test(`${name}, ${offset} us`, () => {
                const { gen, assignment, mixer, scaled } = modelPoses(build);
                const checks = controlChecks(gen);
                assert.ok(checks.length >= 3, 'roll both ways and pitch at least (yaw only with a rudder)');
                for (const check of checks) {
                    const pose = poseTargets(mixer, check.inputs, offset, scaled);
                    assignment.forEach((a, p) => {
                        const index = mixer.servos[p].index;
                        const us = pose.find((x) => x.index === index).us;
                        const sign = check.expected[a.surface] || 0;
                        const label = `${check.id}: ${a.surface}`;
                        if (scaled.includes(index)) {
                            assert.ok(Math.abs(us - 1500) <= offset, label);
                            assert.equal(Math.sign(us - 1500) * a.measured || 0, sign, label);
                        } else {
                            assert.equal(us, 1500 + sign * a.measured * offset, label);
                        }
                    });
                }
            });
        }
    }

    test('end stop servos are exactly the spoilers, gear, mast and free channels', () => {
        const { assignment, mixer, scaled } = modelPoses({ ...MODELS.mastGlider, free: [{ name: 'Tow hook' }] });
        const servoOf = (id) => mixer.servos[assignment.findIndex((a) => a.surface === id)].index;
        assert.deepEqual(scaled, ['spoiler', 'gear', 'mast', 'free1'].map(servoOf));
    });
});

function fakeIo() {
    const io = { writes: [], armed: false, fail: false };
    io.isArmed = async () => { if (io.fail) throw new Error('timeout'); return io.armed; };
    io.writeServoConfig = async (i, c) => { io.writes.push([i, c.middle, c.rate]); };
    return io;
}

describe('ControlPose', () => {
    const noSleep = async () => {};
    const mixer = { rules: [{ target: 1, input: SW_INPUT.STABILIZED_PITCH, rate: 100 }], servos: [servo(1), servo(2, -80)] };

    test('show: neutral first (400 ms), then rate 0 at the target for the servos that move; release: final config back', async () => {
        const io = fakeIo();
        const waits = [];
        const pose = new ControlPose(io, mixer.servos, { offset: 175, sleep: async (ms) => { waits.push(ms); } });
        await pose.show(mixer, { [SW_INPUT.STABILIZED_PITCH]: 1 });
        assert.deepEqual(io.writes, [[1, 1500, 0], [2, 1500, 0], [1, 1675, 0]]);
        assert.deepEqual(waits, [400]);
        assert.equal(pose.posed, true);
        io.writes = [];
        assert.equal(await pose.release(), true);
        assert.deepEqual(io.writes, [[1, 1500, 100], [2, 1500, -80]]);
        assert.equal(await pose.release(), false, 'nothing to release twice');
    });

    test('release: a failed write keeps the pose (posed), the next release writes every servo again', async () => {
        const io = fakeIo();
        const pose = new ControlPose(io, mixer.servos, { sleep: noSleep });
        await pose.show(mixer, { [SW_INPUT.STABILIZED_PITCH]: 1 });
        const { writeServoConfig } = io;
        io.writeServoConfig = async () => { throw new Error('no answer'); };
        await assert.rejects(pose.release(), /no answer/);
        assert.equal(pose.posed, true);
        Object.assign(io, { writeServoConfig, writes: [] });
        assert.equal(await pose.release(), true);
        assert.equal(pose.posed, false);
        assert.deepEqual(io.writes, [[1, 1500, 100], [2, 1500, -80]]);
    });

    test('every click starts from neutral: each check of a flying wing in turn, the same check twice', async () => {
        const { gen, mixer, scaled } = modelPoses(MODELS.flyingWing);
        const io = fakeIo();
        const pose = new ControlPose(io, mixer.servos, { offset: 250, scaled, sleep: noSleep });
        const checks = controlChecks(gen);
        const neutral = mixer.servos.map((s) => [s.index, 1500, 0]);
        for (const check of [...checks, checks[0], checks[0]]) {
            io.writes = [];
            await pose.show(mixer, check.inputs);
            const target = poseTargets(mixer, check.inputs, 250, scaled).filter((t) => t.us !== 1500).map((t) => [t.index, t.us, 0]);
            assert.ok(target.length > 0, check.id);
            assert.deepEqual(io.writes, [...neutral, ...target], check.id);
        }
    });

    test('neutral is the middle inside min / max', async () => {
        const servos = [servo(1, 100, { middle: 1500, min: 1520, max: 2000 })];
        const io = fakeIo();
        const pose = new ControlPose(io, servos, { offset: 100, sleep: noSleep });
        await pose.show({ rules: [{ target: 1, input: SW_INPUT.STABILIZED_PITCH, rate: 100 }], servos }, { [SW_INPUT.STABILIZED_PITCH]: -1 });
        // down to min = neutral here: it already stands there
        assert.deepEqual(io.writes, [[1, 1520, 0]]);
    });

    test('armed during the neutral wait: released, nothing posed', async () => {
        const io = fakeIo();
        let checks = 0;
        io.isArmed = async () => (checks++ > 0);
        const pose = new ControlPose(io, mixer.servos, { offset: 175, sleep: noSleep });
        await assert.rejects(pose.show(mixer, { [SW_INPUT.STABILIZED_PITCH]: 1 }), /ARMED/);
        assert.deepEqual(io.writes, [[1, 1500, 0], [2, 1500, 0], [1, 1500, 100], [2, 1500, -80]]);
        assert.equal(pose.posed, false);
    });

    test('armed: no pose', async () => {
        const io = fakeIo();
        io.armed = true;
        const pose = new ControlPose(io, mixer.servos);
        await assert.rejects(pose.show(mixer, { [SW_INPUT.STABILIZED_PITCH]: 1 }), /ARMED/);
        assert.deepEqual(io.writes, []);
        assert.equal(pose.posed, false);
    });

    test('watchdog: armed or no status -> released', async () => {
        for (const [setup, state] of [[(io) => { io.armed = true; }, 'released'], [(io) => { io.fail = true; }, 'lost']]) {
            const io = fakeIo();
            const pose = new ControlPose(io, mixer.servos, { sleep: noSleep });
            await pose.show(mixer, { [SW_INPUT.STABILIZED_PITCH]: -1 });
            assert.equal(await pose.watchdog(), 'ok');
            setup(io);
            io.writes = [];
            assert.equal(await pose.watchdog(), state);
            assert.deepEqual(io.writes, [[1, 1500, 100], [2, 1500, -80]]);
            assert.equal(await pose.watchdog(), 'idle');
        }
    });

    test('distance only from the safety choices', () => {
        assert.equal(new ControlPose(fakeIo(), [], { offset: 400 }).offset, 100);
        assert.equal(new ControlPose(fakeIo(), [], { offset: 250 }).offset, 250);
    });
});
