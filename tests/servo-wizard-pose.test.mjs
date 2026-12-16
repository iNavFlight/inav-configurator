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
import { generate, buildMixer, controlChecks, SW_INPUT } from '../js/servoWizardGenerator.js';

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

    test('share of the mix: rule 50 -> half the distance; more than full stick -> the distance', () => {
        const mixer = {
            rules: [{ target: 1, input: SW_INPUT.STABILIZED_ROLL, rate: 50 },
                { target: 2, input: SW_INPUT.STABILIZED_ROLL, rate: 100 }, { target: 2, input: SW_INPUT.FEATURE_FLAPS, rate: 100 }],
            servos: [servo(1), servo(2)],
        };
        assert.deepEqual(poseTargets(mixer, { [SW_INPUT.STABILIZED_ROLL]: 1, [SW_INPUT.FEATURE_FLAPS]: 1 }, 250),
            [{ index: 1, us: 1625 }, { index: 2, us: 1750 }]);
    });

    test('never beyond min / max (end stop near middle)', () => {
        const mixer = { rules: [{ target: 1, input: SW_INPUT.RC_CH5, rate: 100 }], servos: [servo(1, 100, { max: 1540 })] };
        assert.deepEqual(poseTargets(mixer, { [SW_INPUT.RC_CH5]: 1 }, 175), [{ index: 1, us: 1540 }]);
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

function fakeIo() {
    const io = { writes: [], armed: false, fail: false };
    io.isArmed = async () => { if (io.fail) throw new Error('timeout'); return io.armed; };
    io.writeServoConfig = async (i, c) => { io.writes.push([i, c.middle, c.rate]); };
    return io;
}

describe('ControlPose', () => {
    const mixer = { rules: [{ target: 1, input: SW_INPUT.STABILIZED_PITCH, rate: 100 }], servos: [servo(1), servo(2, -80)] };

    test('show: rate 0 at the target for every servo of the mixer; release: final config back', async () => {
        const io = fakeIo();
        const pose = new ControlPose(io, mixer.servos, { offset: 175 });
        await pose.show(mixer, { [SW_INPUT.STABILIZED_PITCH]: 1 });
        assert.deepEqual(io.writes, [[1, 1675, 0], [2, 1500, 0]]);
        assert.equal(pose.posed, true);
        io.writes = [];
        assert.equal(await pose.release(), true);
        assert.deepEqual(io.writes, [[1, 1500, 100], [2, 1500, -80]]);
        assert.equal(await pose.release(), false, 'nothing to release twice');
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
            const pose = new ControlPose(io, mixer.servos);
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
