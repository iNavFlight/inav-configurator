#!/usr/bin/env node
/**
 * Drives of the servo wizard: the mixer tab's preset sets the airframe, so the
 * drive dropdown offers only drives that keep it (drivesFor): one motor or two. Two
 * motors push behind the trailing edge (twin) or pull in nacelles on the leading edge
 * (twinTractor), with the same motor rules (the yaw of differential thrust does not
 * depend on where the propeller sits). A flying wing has no retractable mast or EDF.
 *
 * Expected values by hand: presets and motor rules from js/model.js (26/34/37 yaw 0.3,
 * 27/36 yaw 0.1); model frame of js/vehicle3dModel.js (nose to -Z, tail to +Z).
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeBuild, presetFor, drivesFor, motorRulesFor, startBuild, isTwin } from '../js/servoWizardGenerator.js';
import { describeBuild } from '../js/vehicle3dModel.js';

const en = JSON.parse(readFileSync(new URL('../locale/en/messages.json', import.meta.url)));

const ONE_PLANE = ['none', 'nose', 'pusher', 'mast', 'edf'];
const ONE_WING = ['none', 'pusher'];
const TWO = ['twin', 'twinTractor'];

describe('drives offered per preset (start build of the preset)', () => {
    const cases = { 8: ONE_WING, 35: ONE_WING, 27: TWO, 36: TWO, 14: ONE_PLANE, 28: ONE_PLANE, 29: ONE_PLANE, 30: ONE_PLANE,
        26: TWO, 34: TWO, 37: TWO };
    for (const [id, drives] of Object.entries(cases)) {
        test(`preset ${id}`, () => {
            const b = startBuild(null, +id);
            assert.deepEqual(drivesFor(b), drives);
            for (const d of drives) assert.equal(presetFor({ ...b, drive: d }), +id, `${d} keeps preset ${id}`);
        });
    }
});

describe('flying wing without mast or EDF', () => {
    for (const tail of ['none', 'wingRudder']) {
        for (const drive of ['mast', 'edf']) {
            test(`${tail} + ${drive} -> pusher, no mast servo, no motor lock`, () => {
                const b = normalizeBuild({ tail, drive, motorLock: true });
                assert.equal(b.drive, 'pusher');
                assert.equal(b.motorLock, false);
                assert.equal(b.channels.mast, undefined);
            });
        }
    }
    test('an airplane keeps its mast', () => {
        assert.equal(normalizeBuild({ tail: 'conventional', drive: 'mast' }).drive, 'mast');
    });
});

describe('twin tractor', () => {
    test('same preset and motor rules as twin pusher', () => {
        for (const tail of ['none', 'wingRudder', 'conventional', 'vtail', 'noRudder']) {
            assert.equal(presetFor({ tail, drive: 'twinTractor' }), presetFor({ tail, drive: 'twin' }), tail);
            assert.deepEqual(motorRulesFor({ tail, drive: 'twinTractor' }), motorRulesFor({ tail, drive: 'twin' }), tail);
        }
        assert.deepEqual(motorRulesFor({ tail: 'conventional', drive: 'twinTractor' }).map((m) => m.yaw), [0.3, -0.3]);
        assert.ok(isTwin('twinTractor') && isTwin('twin') && !isTwin('pusher'));
    });

    test('texts', () => {
        assert.equal(en.servoWizardDriveNose.message, 'single tractor');
        assert.equal(en.servoWizardDrivePusher.message, 'single pusher');
        assert.equal(en.servoWizardDriveTwin.message, 'twin pusher');
        assert.equal(en.servoWizardDriveTwinTractor.message, 'twin tractor');
    });
});

describe('3D: where the two propellers sit', () => {
    // propeller disc of motor n: rotor origin and axis
    const rotors = (build) => describeBuild(build).parts.filter((p) => p.role === 'motor').map((p) => ({ motor: p.motor, ...p.rotor }));
    // leading and trailing edge z of the wing near the motor: from the airframe extent is enough here,
    // the wing root leading edge is at z <= 0 and the propellers sit clearly ahead of or behind it
    for (const tail of ['none', 'conventional']) {
        test(`${tail}: twin pushes (axis +Z, behind the wing), twinTractor pulls (axis -Z, ahead of it)`, () => {
            const push = rotors({ tail, drive: 'twin' });
            const pull = rotors({ tail, drive: 'twinTractor' });
            assert.deepEqual(push.map((r) => r.motor), [1, 2]);
            assert.deepEqual(pull.map((r) => r.motor), [1, 2]);
            push.forEach((r) => assert.deepEqual(r.axis, [0, 0, 1]));
            pull.forEach((r) => assert.deepEqual(r.axis, [0, 0, -1]));
            // motor 1 on the left wing (-X), motor 2 on the right
            assert.ok(push[0].origin[0] < 0 && push[1].origin[0] > 0);
            assert.ok(pull[0].origin[0] < 0 && pull[1].origin[0] > 0);
            // the pusher propeller is behind the tractor propeller by more than a wing chord at that station
            assert.ok(push[0].origin[2] - pull[0].origin[2] > 0.2, `${push[0].origin[2]} vs ${pull[0].origin[2]}`);
        });
    }

    test('twinTractor on an airplane has a nacelle (more than the propeller meshes)', () => {
        const parts = describeBuild({ tail: 'conventional', drive: 'twinTractor' }).parts.filter((p) => p.role === 'motor');
        const push = describeBuild({ tail: 'none', drive: 'twin' }).parts.filter((p) => p.role === 'motor');
        assert.ok(parts[0].meshes.some((m) => m.type === 'loft' && m.material === 'body'));
        assert.ok(!push[0].meshes.some((m) => m.type === 'loft' && m.material === 'body'), 'flying wing pusher: no nacelle');
    });
});

describe('camera gimbal: goggle control', () => {
    test('no servo, no RC channel, no gimbal part, source kept as goggles', () => {
        const b = normalizeBuild({ tail: 'conventional', drive: 'nose', gimbal: { axes: 0, source: 'goggles' } });
        assert.deepEqual(b.gimbal, { axes: 0, source: 'goggles' });
        const none = normalizeBuild({ tail: 'conventional', drive: 'nose' });
        assert.equal(describeBuild(b).parts.filter((p) => p.role === 'gimbal').length, 0);
        assert.deepEqual(Object.keys(b.channels), Object.keys(none.channels));
        assert.equal(presetFor(b), 14);
    });

    test('back to 2 axes: a servo source again (head tracker), not goggles', () => {
        const b = normalizeBuild({ gimbal: { axes: 2, source: 'goggles' } });
        assert.deepEqual(b.gimbal, { axes: 2, source: 'headtracker' });
    });

    test('texts', () => {
        assert.equal(en.servoWizardGimbalGoggles.message, 'goggle control (no servo output)');
        assert.match(en.servoWizardGimbalHelp.message, /"Goggle control" uses no servo output/);
    });
});
