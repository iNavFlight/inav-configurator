#!/usr/bin/env node
/**
 * Motor step of the servo wizard (tabs/servoWizardMotors.js, js/servoWizardMotors.js), the twitch
 * engine it shares with the motor reorder dialog (js/motorTwitch.js), and the click volume of the
 * tilt servos on the propeller disc (js/vehicle3dModel.js).
 *
 * Expected values by hand: the motor rules from the layouts of js/vtolMixer.js (roll = y, pitch = -x,
 * yaw = -torque, a clockwise propeller's torque +1), the twin yaw weights of js/model.js (0.3 airplane),
 * the spin convention "seen from the side the thrust points to". The spin check goes through the 3D
 * model's own geometry (rotor axis, tilt joint, pose), rotated with three.js, not with the module.
 */

import { test, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { cut, cutLoose, read } from './helpers/cut.mjs';
import { turn, stubTexture } from './helpers/vehicle3d.mjs';
import { startBuild, normalizeBuild, motorRulesFor, planMotorRules, usedMotorRules } from '../js/servoWizardGenerator.js';
import { generateBuild, vtolProfiles } from '../js/vtolBuild.js';
import { describeBuild, jointAngle } from '../js/vehicle3dModel.js';
import { createVehicleModel } from '../js/vehicle3dScene.js';
import {
    wizardMotors, motorOrderOf, withFcWiring, motorPartId, motorOfPart, spinFromSeen, motorViewDirection, withMotorResult, spinReversals, twinSameSpin,
} from '../js/servoWizardMotors.js';
import { stepStates } from '../js/servoWizardUi.js';
import { resumePlan } from '../js/servoWizardSession.js';
import { createMotorTwitch, probeMotorWizard, RESTART_MS } from '../js/motorTwitch.js';

const PRESET_OF = { tiltY3: 38, tiltQuad: 39, tail2: 40, tail3Top: 41, xwing: 44, quadPusher: 45 };
const vtolBuild = (layout, vtol = {}) => { const b = startBuild(null, PRESET_OF[layout]); return { ...b, vtol: { ...b.vtol, ...vtol } }; };
// airplane presets of js/model.js: 26 twin pusher (conventional tail), 8 flying wing with one pusher
const airplane = (patch) => ({ ...startBuild(null, 26), ...patch });
const flip = (s) => (s === 'cw' ? 'ccw' : 'cw');
const rule = (throttle, roll, pitch, yaw) => ({ throttle, roll, pitch, yaw });
const v3 = (a) => new THREE.Vector3(...a);

describe('spin: what the user sees, in the project convention', () => {
    test('from behind the sense is the other way round, from above it is the same', () => {
        assert.equal(spinFromSeen('cw', 'behind'), 'ccw');
        assert.equal(spinFromSeen('ccw', 'behind'), 'cw');
        assert.equal(spinFromSeen('cw', 'above'), 'cw');
        assert.equal(spinFromSeen('ccw', 'above'), 'ccw');
    });

    test('which motor is judged from where', () => {
        const views = (b) => wizardMotors(b).map((m) => `${m.id} ${m.view}${m.tilts ? ' tilts' : ''}`);
        assert.deepEqual(views(vtolBuild('tiltY3')), ['frontL behind tilts', 'frontR behind tilts', 'rear above']);
        assert.deepEqual(views(vtolBuild('quadPusher')), ['frontL above', 'frontR above', 'rearL above', 'rearR above', 'pusher behind']);
        assert.deepEqual(views(vtolBuild('tail3Top')), ['left behind', 'right behind', 'top behind']);
        assert.deepEqual(views(airplane({ drive: 'twin' })), ['L behind', 'R behind']);
        assert.deepEqual(views(airplane({ drive: 'twinTractor' })), ['L behind', 'R behind']);
        assert.deepEqual(views(startBuild(null, 8)), ['M behind']);
        assert.deepEqual(views(airplane({ ...startBuild(null, 14), drive: 'nose' })), ['M behind']);
        assert.deepEqual(views(airplane({ ...startBuild(null, 14), drive: 'mast' })), []);
        assert.deepEqual(views(airplane({ ...startBuild(null, 14), drive: 'none' })), []);
    });

    // The user answers clockwise for every motor, looking from the camera the step turns to. The
    // stored spin, drawn on the model (counter-clockwise seen from the tip of rotor.axis for 'ccw'),
    // must look clockwise from that camera: same sense if the camera is on the thrust side, else the other.
    const cases = [['tiltY3', vtolBuild('tiltY3')], ['tiltQuad', vtolBuild('tiltQuad')], ['quadPusher', vtolBuild('quadPusher')],
        ['tail3Top', vtolBuild('tail3Top')], ['xwing', vtolBuild('xwing')], ['twin pusher', airplane({ drive: 'twin' })],
        ['twin tractor', airplane({ drive: 'twinTractor' })], ['flying wing pusher', startBuild(null, 8)]];
    for (const [name, build] of cases) {
        test(`${name}: "clockwise" from the step's camera reads clockwise on the model`, () => {
            const list = wizardMotors(build);
            const found = list.map((m) => ({ id: m.id, spin: spinFromSeen('cw', m.view) }));
            const after = withMotorResult(build, found);
            const d = describeBuild(after);
            list.forEach((m) => {
                const p = d.parts.find((x) => x.id === motorPartId(after, m.id));
                assert.equal(p.spin, found.find((f) => f.id === m.id).spin, `${m.id} drawn with the stored spin`);
                // thrust in the world: the tilt joint at rest (airplane position), then the pose
                let axis = v3(p.rotor.axis);
                if (p.attach) {
                    const joint = d.parts.find((x) => x.id === p.attach).joints[0];
                    const rest = d.parts.find((x) => x.id === p.attach).rest;
                    axis = turn(p.rotor.axis, { origin: [0, 0, 0], axis: joint.axis }, jointAngle(joint, rest));
                }
                if (d.pose) axis.applyAxisAngle(v3(d.pose.axis).normalize(), THREE.MathUtils.degToRad(d.pose.deg));
                const camera = v3(motorViewDirection(after, m.view)).normalize();
                const dot = camera.dot(axis.normalize());
                assert.ok(Math.abs(dot) > 0.9, `${m.id}: the camera looks along the thrust (${dot})`);
                const seen = dot > 0 ? p.spin : flip(p.spin);
                assert.equal(seen, 'cw', m.id);
            });
        });
    }

    test('a tail sitter is seen from behind below it, top side up (pose +90 deg about x)', () => {
        assert.deepEqual(motorViewDirection(vtolBuild('tail2'), 'behind'), [0, -1, 0.15]);
        const behind = v3([0, 0.15, 1]).applyAxisAngle(v3([1, 0, 0]), Math.PI / 2);
        assert.ok(behind.distanceTo(v3([0, -1, 0.15])) < 1e-9);
        assert.deepEqual(motorViewDirection(vtolBuild('tiltY3'), 'behind'), [0, 0.15, 1]);
        assert.deepEqual(motorViewDirection(vtolBuild('tiltY3'), 'above'), [0, 1, 0]);
    });
});

describe('VTOL: output order in both profiles', () => {
    // tiltQuad hover (layout order): frontL (1, 1, -1, -1), frontR (1, -1, -1, 1), rearL (1, 1, 1, 1),
    // rearR (1, -1, 1, -1); airplane: front motors run, rear ones keep their output stopped (-1)
    const HOVER = { frontL: rule(1, 1, -1, -1), frontR: rule(1, -1, -1, 1), rearL: rule(1, 1, 1, 1), rearR: rule(1, -1, 1, -1) };
    const AIRPLANE = { frontL: rule(1, 0, 0, 0), frontR: rule(1, 0, 0, 0), rearL: rule(-1, 0, 0, 0), rearR: rule(-1, 0, 0, 0) };

    test('layout order without a result', () => {
        const g = generateBuild(vtolBuild('tiltQuad'));
        assert.deepEqual(g.vtol.order, ['frontL', 'frontR', 'rearL', 'rearR']);
        assert.deepEqual(g.vtol.profiles[1].motorRules, ['frontL', 'frontR', 'rearL', 'rearR'].map((id) => HOVER[id]));
    });

    test('output i carries the mix of the motor found on it, in both profiles', () => {
        const order = ['rearR', 'frontL', 'rearL', 'frontR'];
        const b = withMotorResult(vtolBuild('tiltQuad'), order.map((id) => ({ id, spin: { frontL: 'cw', frontR: 'ccw', rearL: 'ccw', rearR: 'cw' }[id] })));
        assert.deepEqual(b.vtol.order, order);
        const g = generateBuild(b);
        const [airplaneProfile, hoverProfile] = vtolProfiles(g, [[], []]);
        assert.deepEqual(hoverProfile.motorRules, [rule(1, -1, 1, -1), rule(1, 1, -1, -1), rule(1, 1, 1, 1), rule(1, -1, -1, 1)]);
        assert.deepEqual(airplaneProfile.motorRules, [rule(-1, 0, 0, 0), rule(1, 0, 0, 0), rule(-1, 0, 0, 0), rule(1, 0, 0, 0)]);
        assert.deepEqual(hoverProfile.motorRules, order.map((id) => HOVER[id]));
        assert.deepEqual(airplaneProfile.motorRules, order.map((id) => AIRPLANE[id]));
        // the model numbers the motors by output: M1 is the rear right motor (x > 0 right, z > 0 behind)
        const m1 = describeBuild(b).parts.find((p) => p.id === 'motor1');
        assert.ok(m1.rotor.origin[0] > 0 && m1.rotor.origin[2] > 0, JSON.stringify(m1.rotor.origin));
        assert.equal(motorOfPart(b, 'motor1'), 'rearR');
        assert.equal(motorOfPart(b, 'tilt_frontR'), 'frontR');
        assert.equal(motorOfPart(b, 'aileron1L'), null);
    });

    test('a measured spin goes into the mix: yaw follows the motor, not the layout', () => {
        // all four turned the other way round: yaw = -torque, every sign flips
        const spins = { frontL: 'ccw', frontR: 'cw', rearL: 'cw', rearR: 'ccw' };
        const b = withMotorResult(vtolBuild('tiltQuad'), ['frontL', 'frontR', 'rearL', 'rearR'].map((id) => ({ id, spin: spins[id] })));
        assert.deepEqual(generateBuild(b).vtol.profiles[1].motorRules.map((r) => r.yaw), [1, -1, -1, 1]);
        assert.deepEqual(spinReversals(b), []);
    });

    test('an order that does not name every motor once is the layout order', () => {
        for (const order of [['frontL', 'frontL', 'rearL', 'rearR'], ['frontL', 'frontR', 'rearL'], ['a', 'b', 'c', 'd']]) {
            const b = vtolBuild('tiltQuad', { order });
            assert.deepEqual(motorOrderOf(b), ['frontL', 'frontR', 'rearL', 'rearR'], JSON.stringify(order));
        }
        assert.deepEqual(normalizeBuild(vtolBuild('tiltQuad', { order: ['rearR', 'frontL', 'rearL', 'frontR'] })).vtol.order, ['rearR', 'frontL', 'rearL', 'frontR']);
    });

    test('a combination the plan rejects names the motors to reverse', () => {
        const qp = vtolBuild('quadPusher');
        assert.deepEqual(spinReversals(qp), []);
        // one lift motor the other way: that one
        assert.deepEqual(spinReversals({ ...qp, vtol: { ...qp.vtol, motors: { frontL: { spin: 'ccw' } } } }), ['frontL']);
        // all four clockwise: a diagonal pair (frontL, rearR) the other way gives the quad X pattern
        const all = Object.fromEntries(['frontL', 'frontR', 'rearL', 'rearR'].map((id) => [id, { spin: 'cw' }]));
        const g = generateBuild({ ...qp, vtol: { ...qp.vtol, motors: all } });
        assert.ok(g.problems.some((p) => p.code === 'SPIN_NO_YAW' && p.severity === 'error'));
        assert.deepEqual(spinReversals({ ...qp, vtol: { ...qp.vtol, motors: all } }), ['frontL', 'rearR']);
        // the forward motor's spin does not matter
        assert.deepEqual(spinReversals({ ...qp, vtol: { ...qp.vtol, motors: { pusher: { spin: 'ccw' } } } }), []);
        // tiltY3, all three clockwise: torque 3 > 1, one motor the other way leaves 1
        const y3 = vtolBuild('tiltY3');
        assert.deepEqual(spinReversals({ ...y3, vtol: { ...y3.vtol, motors: { frontR: { spin: 'cw' } } } }), ['frontL']);
    });
});

describe('a new run starts from the wiring on the FC, not from an earlier run', () => {
    // hover rules of tiltQuad wired rearR, frontL, rearL, frontR (by hand from the layout, see above)
    const rewired = [rule(1, -1, 1, -1), rule(1, 1, -1, -1), rule(1, 1, 1, 1), rule(1, -1, -1, 1)];
    const stale = (b) => ({ ...b, vtol: { ...b.vtol, order: ['frontR', 'rearR', 'frontL', 'rearL'], motors: { frontL: { spin: 'ccw' } } } });

    test('VTOL: the order the hover rules show if the FC carries this layout, else the layout order; the spin stays', () => {
        const b = stale(vtolBuild('tiltQuad'));
        const fc = (vtolLayout, hover) => ({ vtolLayout, hover, rules: [] });
        const wired = withFcWiring(b, fc('tiltQuad', rewired));
        assert.deepEqual(wired.vtol.order, ['rearR', 'frontL', 'rearL', 'frontR']);
        assert.equal(wired.vtol.motors.frontL.spin, 'ccw');
        assert.deepEqual(motorOrderOf(withFcWiring(b, fc('tiltY3', rewired))), ['frontL', 'frontR', 'rearL', 'rearR'], 'another layout on the FC');
        assert.deepEqual(motorOrderOf(withFcWiring(b, fc(null, rewired))), ['frontL', 'frontR', 'rearL', 'rearR'], 'no VTOL preset on the FC');
        assert.deepEqual(motorOrderOf(withFcWiring(b, fc('tiltQuad', rewired.map(() => rule(1, 0, 0, 0))))), ['frontL', 'frontR', 'rearL', 'rearR'], 'rules it cannot read');
    });

    test('two wing motors: by the yaw sign of rule 1; one motor or no two opposite yaws: no order', () => {
        const b = airplane({ drive: 'twin', motorOrder: ['R', 'L'], motorSpin: { L: 'cw', R: 'ccw' } });
        const fc = (rules, sign) => ({ vtolLayout: null, hover: [], rules, sign });
        assert.deepEqual(withFcWiring(b, fc([rule(1, 0, 0, 0.25), rule(1, 0, 0, -0.25)])).motorOrder, ['L', 'R']);
        // motor_direction_inverted turns the yaw mix round: the left motor yaws negative
        assert.deepEqual(withFcWiring(b, fc([rule(1, 0, 0, -0.25), rule(1, 0, 0, 0.25)], -1)).motorOrder, ['L', 'R']);
        assert.deepEqual(withFcWiring(b, fc([rule(1, 0, 0, 0.25), rule(1, 0, 0, -0.25)], -1)).motorOrder, ['R', 'L']);
        assert.deepEqual(withFcWiring(airplane({ drive: 'twin' }), fc([rule(1, 0, 0, -0.3), rule(1, 0, 0, 0.3)])).motorOrder, ['R', 'L']);
        assert.equal(withFcWiring(b, fc([rule(1, 0, 0, 0)])).motorOrder, undefined);
        // two motors without yaw (0 % differential thrust): neither the order found before nor a new one;
        // an order with unknown sides is only the motor step's of this run
        assert.equal(withFcWiring(b, fc([rule(1, 0, 0, 0), rule(1, 0, 0, 0)])).motorOrder, undefined);
        assert.equal(withFcWiring(airplane({ drive: 'twin' }), fc([rule(1, 0, 0, 0), rule(1, 0, 0, 0)])).motorOrder, undefined);
        assert.deepEqual(withFcWiring(b, fc([rule(1, 0, 0, 0.25), rule(1, 0, 0, -0.25)])).motorSpin, { L: 'cw', R: 'ccw' });
    });

    test('the run takes it before the provisional mixer is written; the build page shows it', () => {
        const wizard = read('tabs/servoWizard.js');
        const W = { build: stale(vtolBuild('tiltQuad')) };
        let saved = null;
        cutLoose(wizard, 'function startBuildRun() {', { W, preflightProblems: () => [], withFcWiring, generateForFc: generateBuild,
            fcWiring: () => ({ vtolLayout: 'tiltQuad', hover: rewired, rules: [] }), saveBuild: (b) => { saved = b; } })();
        // build, stored build and plan (the provisional mixer is written from it) in one order
        const order = ['rearR', 'frontL', 'rearL', 'frontR'];
        assert.deepEqual([W.build.vtol.order, saved.vtol.order, W.gen.vtol.order], [order, order, order]);
        // the stale spin stays (yaw), the place of each motor follows the FC
        const place = (r) => [r.throttle, r.roll, r.pitch];
        assert.deepEqual(W.gen.vtol.profiles[1].motorRules.map(place), rewired.map(place));
        // what the FC reports: the VTOL preset of the active profile, the hover rules of the other one
        const FC = { MIXER_CONFIG: { appliedMixerPreset: 39 }, CONFIG: { mixer_profile: 0 } };
        // the other profile as answered: every slot, the unused ones too (takeMotorMixer)
        const fc = { otherMotorRules: [...rewired, ...Array(8).fill(rule(0, 0, 0, 0))] };
        const fcWiring = cutLoose(wizard, 'function fcWiring() {', { W: fc, FC, mixer: { getById: (id) => (id === 39 ? { vtol: 'tiltQuad' } : { }) },
            readMotorRulesPlain: () => [rule(1, 0, 0, 0)], motorSign: () => 1, usedMotorRules });
        assert.deepEqual(fcWiring(), { vtolLayout: 'tiltQuad', hover: rewired, rules: [rule(1, 0, 0, 0)], sign: 1 });
        // an answer that could not be read: no hover rules, the layout order
        fc.otherMotorRules = null;
        assert.deepEqual(fcWiring().hover, []);
        fc.otherMotorRules = [...rewired, ...Array(8).fill(rule(0, 0, 0, 0))];
        // the hover profile active (mixer profile 2) reports the VTOL preset too: its own rules are hover's
        FC.CONFIG.mixer_profile = 1;
        assert.deepEqual(fcWiring().hover, [rule(1, 0, 0, 0)]);
        FC.MIXER_CONFIG.appliedMixerPreset = 3;
        assert.equal(fcWiring().vtolLayout, null);
    });
});

describe('airplane: two wing motors by their side', () => {
    test('the left motor has the positive yaw weight wherever it is wired', () => {
        assert.deepEqual(motorRulesFor(airplane({ drive: 'twin' })).map((r) => r.yaw), [0.3, -0.3]);
        const swapped = withMotorResult(airplane({ drive: 'twin' }), [{ id: 'R', spin: 'cw' }, { id: 'L', spin: 'ccw' }]);
        assert.deepEqual(swapped.motorOrder, ['R', 'L']);
        assert.deepEqual(swapped.motorSpin, { R: 'cw', L: 'ccw' });
        assert.deepEqual(motorRulesFor(swapped).map((r) => r.yaw), [-0.3, 0.3]);
        // on the model motor 1 is now the right one (the right wing is at +x)
        const d = describeBuild(swapped);
        const right = describeBuild(airplane({ drive: 'twin' })).parts.find((p) => p.id === 'motor2');
        assert.ok(right.rotor.origin[0] > 0);
        assert.deepEqual(d.parts.find((p) => p.id === 'motor1').rotor.origin, right.rotor.origin);
        assert.equal(motorOfPart(swapped, 'motor1'), 'R');
    });

    test('rules on the FC: kept in the right order, swapped with their tuned weights, else the preset', () => {
        const swapped = airplane({ drive: 'twin', motorOrder: ['R', 'L'] });
        const fc = [rule(1, 0, 0, 0.25), rule(1, 0, 0, -0.25)];
        assert.deepEqual(planMotorRules(airplane({ drive: 'twin' }), fc), { rules: fc, write: false, slots: 0 });
        assert.deepEqual(planMotorRules(swapped, fc), { rules: [fc[1], fc[0]], write: true, slots: 2 });
        assert.deepEqual(planMotorRules(swapped, [fc[1], fc[0]]), { rules: [fc[1], fc[0]], write: false, slots: 0 });
        assert.deepEqual(planMotorRules(swapped, [rule(1, 0, 0, 0)]).rules.map((r) => r.yaw), [-0.3, 0.3]);
    });

    // two rules that do not steer both ways (no yaw, one motor only, the same sign): the FC does not
    // say which motor is on which side. "Keep order and rotation" keeps the order the run started with,
    // and that has none for such rules (withFcWiring), so it never makes up a yaw; the order the step of
    // this run found gives the sides (left +, right -)
    test('rules whose sides are not known: "Keep order and rotation" never makes up a yaw, the order found gives the sides', () => {
        const unknown = [[0, 0], [0.3, 0], [0, -0.3], [0.3, 0.3], [-0.25, -0.3]].map(([a, b]) => [rule(1, 0, 0, a), rule(1, 0, 0, b)]);
        for (const fc of unknown) {
            for (const order of [undefined, ['L', 'R'], ['R', 'L']]) {
                for (const diffThrust of [null, 0, 30]) {
                    for (const sign of [1, -1]) {
                        // Keep: the run starts from the wiring on the FC (startBuildRun), the step finds nothing
                        const kept = withFcWiring(airplane({ drive: 'twin', motorOrder: order, diffThrust }), { vtolLayout: null, hover: [], rules: fc, sign });
                        const found = withMotorResult(airplane({ drive: 'twin', diffThrust }), (order ?? ['L', 'R']).map((id) => ({ id, spin: 'cw' })));
                        const at = JSON.stringify({ fc, order, diffThrust, sign });
                        assert.equal(kept.motorOrder, undefined, at);
                        assert.deepEqual(planMotorRules(kept, fc, sign), { rules: fc, write: false, slots: 0 }, at);
                        const weight = Math.max(...fc.map((r) => Math.abs(r.yaw * 100))); // the slider is locked for them
                        const sided = (order ?? ['L', 'R']).map((side) => Math.round((side === 'L' ? sign : -sign) * weight * 10) / 1000 || 0);
                        assert.deepEqual(planMotorRules(found, fc, sign).rules.map((r) => r.yaw), sided, at);
                    }
                }
            }
        }
    });

    test('a VTOL does not take this way: its motor rules come from the layout in both profiles (js/vtolWrite.js)', () => {
        const unknown = [rule(1, 0, 0, 0.3), rule(1, 0, 0, 0)];
        for (const layout of Object.keys(PRESET_OF)) {
            const b = normalizeBuild({ ...vtolBuild(layout), drive: 'twin', motorOrder: ['R', 'L'] });
            assert.deepEqual([b.drive, b.motorOrder, motorRulesFor(b)], ['none', undefined, null], layout);
            assert.deepEqual(planMotorRules(b, unknown), { rules: unknown, write: false, slots: 0 }, layout);
            assert.deepEqual(generateBuild(b).vtol.profiles.map((p) => p.motorRules), generateBuild(vtolBuild(layout)).vtol.profiles.map((p) => p.motorRules), layout);
        }
        // the page asks planMotorRules only for an airplane
        assert.match(read('tabs/servoWizard.js'), /function motorPlanFor\(build\) \{\n[^\n]*\n\s*if \(build\.vtol\) return [^\n]*\n\s*const plan = planMotorRules\(/);
    });

    test('one motor: the spin is kept and drawn, the rule does not change', () => {
        const b = withMotorResult(startBuild(null, 8), [{ id: 'M', spin: 'ccw' }]);
        assert.deepEqual(b.motorSpin, { M: 'ccw' });
        assert.equal(b.motorOrder, undefined);
        assert.deepEqual(motorRulesFor(b), [rule(1, 0, 0, 0)]);
        assert.equal(describeBuild(b).parts.find((p) => p.id === 'motor1').spin, 'ccw');
    });

    test('the same spin on both wing motors is a warning, and stale results go with the drive', () => {
        assert.equal(twinSameSpin(airplane({ drive: 'twin', motorSpin: { L: 'cw', R: 'cw' } })), true);
        assert.equal(twinSameSpin(airplane({ drive: 'twin', motorSpin: { L: 'cw', R: 'ccw' } })), false);
        const nose = normalizeBuild({ ...startBuild(null, 14), drive: 'nose', motorOrder: ['R', 'L'], motorSpin: { L: 'cw', M: 'ccw' } });
        assert.equal(nose.motorOrder, undefined);
        assert.deepEqual(nose.motorSpin, { M: 'ccw' });
        const vtol = normalizeBuild({ ...vtolBuild('tiltY3'), motorSpin: { M: 'cw' } });
        assert.equal(vtol.motorSpin, undefined);
    });
});

describe('twitch engine (js/motorTwitch.js)', () => {
    function fakeIo() {
        const io = { sent: [], replies: [], lostAfterMs: () => 36000 };
        io.start = (output, reply) => { io.sent.push(`start ${output}`); io.replies.push(reply); };
        io.stop = (reply) => { io.sent.push('stop'); if (reply) io.replies.push(reply); };
        return io;
    }

    test('one start in flight, repeated inside the firmware limit, stop ends it', () => {
        // the clock starts late: 0 would read as "no start in flight"
        mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
        try {
            const io = fakeIo();
            let want = 0;
            const tw = createMotorTwitch(io, { wanted: () => want });
            tw.run();
            assert.deepEqual(io.sent, ['start 0']);
            mock.timers.tick(RESTART_MS);
            assert.deepEqual(io.sent, ['start 0'], 'no second start while the first waits for its reply');
            io.replies.shift()({});
            mock.timers.tick(RESTART_MS);
            assert.deepEqual(io.sent, ['start 0', 'start 0']);
            // the wanted output changed while a start was under way: its reply sends the new one
            want = 1;
            io.replies.shift()({});
            assert.deepEqual(io.sent, ['start 0', 'start 0', 'start 1']);
            assert.ok(RESTART_MS < 2200, 'repeat inside 2.2 s, the earliest end of a sequence');
            tw.stop();
            assert.equal(io.sent.at(-1), 'stop');
            assert.equal(tw.repeatingNow, false);
            io.replies.shift()({});
            mock.timers.tick(5 * RESTART_MS);
            assert.equal(io.sent.at(-1), 'stop', 'nothing after the stop');
        } finally {
            mock.timers.reset();
        }
    });

    test('a late reply when nothing is wanted any more stops the FC; a refusal is reported', () => {
        const io = fakeIo();
        let want = 2;
        let refused = 0;
        const tw = createMotorTwitch(io, { wanted: () => want, onRefused: () => { refused++; } });
        tw.start(2);
        want = -1;
        io.replies.shift()({});
        assert.deepEqual(io.sent, ['start 2', 'stop']);
        want = 3;
        tw.start(3);
        io.replies.shift()({ error: true });
        assert.equal(refused, 1);
    });

    test('probe: an answered stop is support, an error or silence is none', async () => {
        const result = (reply) => new Promise((resolve) => {
            const io = { stop: (cb) => { if (reply !== 'silent') cb(reply); } };
            probeMotorWizard(io, resolve, 20);
        });
        assert.equal(await result({}), true);
        assert.equal(await result({ error: true }), false);
        assert.equal(await result(null), false);
        assert.equal(await result('silent'), false);
    });
});

describe('the step on the page (tabs/servoWizardMotors.js)', () => {
    const page = read('tabs/servoWizardMotors.js');
    const wizard = read('tabs/servoWizard.js');

    test('without firmware support: one line, nothing measured, the build stays', () => {
        const W = { page: 'motors', build: vtolBuild('tiltY3'), gen: { servoCount: 6 } };
        const before = JSON.stringify(W.build);
        const S = { phase: 'probe', cancelProbe: null, result: null };
        let rendered = 0;
        const probe = cut(page, 'function probe() {', { S, W, render: () => { rendered++; }, motorTwitchIo: { stop: (cb) => cb({ error: true }) },
            probeMotorWizard });
        probe();
        assert.deepEqual([S.phase, S.result, rendered], ['none', 'kept', 1]);
        const button = (action, label, cls = '', disabled = false) => `[${action}${disabled ? ' disabled' : ''}]`;
        const nextButtons = cut(page, 'const nextButtons = ', { W, button, t: (k) => k, planError: () => false, helpButton: (a, l, h, c, d) => button(a, l, c, d) + (h ? `(?${h})` : ''), redoButton: () => '[redo]' }, ';\n');
        const html = cut(page, 'function contentMotors() {', { S, W, t: (k) => k, hasTilt: () => true, noteP: (x) => `<${x}>`, nextButtons })();
        // the line, then on to the checks; no Start, nothing to tick
        assert.match(html, /^<servoWizardMotorsNoFirmware><div class="servo-wizard-buttons">\s*\[redo\]\s*\[abort\]\s*\[to-control\]\s*<\/div>$/, html);
        assert.equal(JSON.stringify(W.build), before);
        // nothing is wanted from the engine: no output twitches
        const wanted = cut(page, 'const wanted = ', { S, motors: () => [{}, {}] }, ';\n');
        assert.equal(wanted(), -1);
        Object.assign(S, { phase: 'locating', found: [{}] });
        assert.equal(wanted(), 1);
        S.found = [{}, {}];
        assert.equal(wanted(), -1, 'all found');
    });

    test('stopping the step: the engine stops, back to the safety question with the props unconfirmed; the tab cleanup writes the stop directly', () => {
        const sent = [];
        const S = { phase: 'locating', cancelProbe: null, propsOff: true, found: [{ id: 'a' }], picked: 'b' };
        const twitch = { repeatingNow: true, stop: () => { sent.push('stop'); } };
        const $ = () => ({ off: () => { sent.push('keys off'); } });
        const stopTwitch = cut(page, 'function stopTwitch() {', { $, twitch, document: {} });
        cut(page, 'function stopMotorStep() {', { S, twitch, stopTwitch })();
        assert.deepEqual([S.phase, S.propsOff, S.found, S.picked, sent], ['warning', false, [], null, ['keys off', 'stop']]);
        let direct = 0;
        Object.assign(S, { phase: 'locating' });
        cut(page, 'function cleanupMotorStep() {', { S, twitch, stopMotorStep: () => { S.phase = 'warning'; }, sendMotorStopDirect: () => { direct++; } })();
        assert.equal(direct, 1);
        // the done step is left alone: its result stays
        Object.assign(S, { phase: 'done', propsOff: true, found: [{ id: 'a' }] });
        twitch.repeatingNow = false;
        cut(page, 'function stopMotorStep() {', { S, twitch, stopTwitch })();
        assert.deepEqual([S.phase, S.found.length], ['done', 1]);
    });

    test('leaving the step stops the motors: any other action, hiding the view, the mixer tab cleanup first', async () => {
        // any action but the step's own stops the motors before it runs
        const log = [];
        const handlers = {};
        const $view = { on: (event, selector, fn) => { handlers[selector] = fn; return $view; }, off: () => $view };
        const W = { page: 'motors' };
        let vtol = false;
        let held = 0; // actions run without a reload of the tab (writing): not the motor step's, not a VTOL's
        const bindView = cutLoose(wizard, 'function bindView() {', {
            W, $: (el) => (el === '#servo-wizard-view' ? $view : { hasClass: () => false, data: () => el.action }), isVtol: () => vtol, stopMotorStep: () => log.push('stop'),
            MOTOR_ACTIONS: { 'motors-start': () => log.push('start') },
            ACTIONS: { abort: () => log.push('abort'), 'to-control': () => log.push('to-control') }, VTOL_ACTIONS: {},
            userAction: (fn) => fn(), writing: (fn) => { held++; return fn(); }, bindVtol: () => {}, bindMotors: () => {}, savesAndReboots: () => false,
        });
        bindView();
        const click = (action) => handlers['[data-action]'].call({ action }, { preventDefault() {} });
        click('abort');
        click('to-control');
        click('motors-start');
        assert.deepEqual(log, ['stop', 'abort', 'stop', 'to-control', 'start']);
        W.page = 'review';
        log.length = 0;
        click('abort');
        assert.deepEqual(log, ['abort']);
        assert.equal(held, 3);
        vtol = true;
        click('abort');
        assert.equal(held, 3);
        // hiding the view
        log.length = 0;
        const chain = new Proxy({}, { get: (t, k) => () => chain });
        cutLoose(wizard, 'function hideView() {', { W, stopMotorStep: () => log.push('stop'), $: () => chain, manualMode: { want: async () => {} },
            disposeViewer: () => log.push('viewer'), disposeTips: () => {}, logError: () => {} })();
        assert.deepEqual(log, ['stop', 'viewer']);
        // the mixer tab: the motors stop before any cleanup that waits
        log.length = 0;
        const mixerTab = new Function('servoWizard', 'servoDeflections', 'mixerPreview3d', '$',
            `const mixerTab = {}; ${read('tabs/mixer.js').match(/mixerTab\.cleanup = function[\s\S]*?\n\};/)[0]} return mixerTab;`)(
            { stopMotors: () => log.push('motors'), cleanup: (cb) => { log.push('wizard'); cb(); } },
            { cleanup: (cb) => { log.push('deflections'); setTimeout(cb, 0); } }, { dispose: () => log.push('preview') }, () => ({ not: () => ({ remove() {} }), remove() {} }));
        await new Promise((resolve) => mixerTab.cleanup(resolve));
        assert.deepEqual(log, ['motors', 'preview', 'deflections', 'wizard']);
    });

    test('tilt servos no longer held during the step: the motors stop before the error shows', async () => {
        const log = [];
        const W = { page: 'motors', busy: false, vtol: { holder: { watchdog: async () => 'lost' } } };
        const tiltWatchdog = cutLoose(read('tabs/servoWizardVtol.js'), 'async function tiltWatchdog(', { W, t: (k) => k, tiltError: (text) => log.push(`error ${text}`) });
        const watchdogTick = cutLoose(wizard, 'async function watchdogTick() {', { W, hasTilt: () => true, tiltWatchdog, stopMotorStep: () => log.push('stop') });
        await watchdogTick();
        assert.deepEqual(log, ['stop', 'error servoWizardPoseLost']);
        log.length = 0;
        W.vtol.holder.watchdog = async () => 'ok';
        await watchdogTick();
        assert.deepEqual(log, []);
        // on the tilt page there is no motor step to stop
        W.page = 'tilt';
        W.vtol.holder.watchdog = async () => 'released';
        await watchdogTick();
        assert.deepEqual(log, ['error servoWizardPoseArmedReleased']);
    });

    test('on the way to the motors the watchdog stays on, also when the hold or the restore fails', async () => {
        const run = async (fail) => {
            const log = [];
            const step = (name) => async () => {
                log.push(name);
                if (fail === name) throw new Error(name);
            };
            const toMotors = cut(page, 'async function toMotors() {', { hasTilt: () => true, startWatchdog: () => log.push('watchdog'),
                endSession: step('restore'), holdAirplane: step('hold'), enterMotors: () => log.push('motors') });
            const error = await toMotors().then(() => null, (e) => e.message);
            return [log, error];
        };
        assert.deepEqual(await run(null), [['restore', 'watchdog', 'hold', 'motors'], null]);
        assert.deepEqual(await run('hold'), [['restore', 'watchdog', 'hold'], 'hold']);
        assert.deepEqual(await run('restore'), [['restore', 'watchdog'], 'restore']);
    });

    test('nothing twitches before the props are off, and never while armed', async () => {
        const S = { phase: 'warning', propsOff: false };
        let ran = 0;
        const env = { S, W: { page: 'motors' }, t: (k) => k, twitch: { reset: () => {}, run: () => { ran++; } }, $: () => ({ off: () => ({ on: () => {} }) }),
            document: {}, onKey: () => {}, fcIo: { isArmed: async () => armed },
            hasTilt: () => tilt, holdAirplane: async () => { held.push('hold'); }, startWatchdog: () => { held.push('watchdog'); } };
        let armed = false;
        let tilt = false;
        const held = [];
        env.canStart = cut(page, 'const canStart = ', env, ';\n');
        const start = cut(page, 'async function start() {', env);
        await start();
        assert.equal(ran, 0, 'props not confirmed');
        S.propsOff = true;
        armed = true;
        await assert.rejects(start(), /servoWizardArmed/);
        assert.equal(ran, 0);
        armed = false;
        await start();
        assert.deepEqual([ran, S.phase, held], [1, 'locating', []]);
        // arming released the tilt servos: held again before a motor twitches
        tilt = true;
        Object.assign(S, { phase: 'warning', propsOff: true });
        await start();
        assert.deepEqual([ran, held], [2, ['hold', 'watchdog']]);
        // the page changed or the props were unticked while the FC was asked: no start
        for (const change of [() => { env.W.page = 'review'; }, () => { S.propsOff = false; }, () => { S.phase = 'done'; }]) {
            Object.assign(S, { phase: 'warning', propsOff: true });
            env.W.page = 'motors';
            env.fcIo.isArmed = async () => { change(); return false; };
            ran = 0;
            await start();
            assert.equal(ran, 0, String(change));
        }
    });

    // quadPusher with every lift motor clockwise: SPIN_NO_YAW, an error (see above)
    const allCw = (b) => ({ ...b, vtol: { ...b.vtol, motors: Object.fromEntries(['frontL', 'frontR', 'rearL', 'rearR'].map((id) => [id, { spin: 'cw' }])) } });

    // The actions of the step with its own cancel functions, W and S given
    function motorActions(env) {
        env.resetMotorStep = cut(page, 'function resetMotorStep() {', env);
        env.cancelMotorStep = cut(page, 'function cancelMotorStep() {', env);
        return cutLoose(page, 'const MOTOR_ACTIONS = {', env, '\n};');
    }

    test('cancel after the result: the build as before the step, the props confirmed again, nothing found any more', async () => {
        const before = vtolBuild('quadPusher');
        const measured = allCw(before);
        const W = { build: measured, gen: generateBuild(measured) };
        assert.ok(W.gen.problems.some((p) => p.severity === 'error'));
        const S = { phase: 'done', propsOff: true, found: [{ id: 'a' }], picked: null, result: 'measured', buildBefore: before };
        let stopped = 0;
        let saved = null;
        const runs = [];
        const actions = motorActions({ S, W, stopTwitch: () => { stopped++; }, wizardMotors, generateForFc: generateBuild,
            saveBuild: (b) => { saved = b; }, saveRun: (phase) => { runs.push([phase, W.build]); } });
        await actions['motors-cancel']();
        assert.deepEqual([S.phase, S.propsOff, S.found, S.result, stopped], ['warning', false, [], null, 1]);
        // "keep" now keeps what was there before the step
        assert.equal(W.build, before);
        assert.equal(saved, before);
        // nor does "continue" after an interruption bring the result back
        assert.equal(runs.length, 1);
        assert.equal(runs[0][0], 'identify');
        assert.equal(runs[0][1], before);
        assert.deepEqual(W.gen.problems.filter((p) => p.severity === 'error'), []);
        const summary = cut(page, 'function summaryMotors() {', { S, t: (k, a) => (a ? `${k} ${a}` : k) });
        assert.equal(summary(), 'servoWizardSummaryMotorsKept');
    });

    test('an error in the plan: Next and Keep disabled in every phase, the actions refuse it', async () => {
        const wizardSrc = read('tabs/servoWizard.js');
        const W = { page: 'motors', gen: generateBuild(allCw(vtolBuild('quadPusher'))) };
        const button = (action, label, cls = '', disabled = false) => `[${action}${disabled ? ' disabled' : ''}]`;
        const planError = cut(page, 'const planError = ', { W }, ';\n');
        const nextButtons = cut(page, 'const nextButtons = ', { W, button, t: (k) => k, planError, helpButton: (a, l, h, c, d) => button(a, l, c, d) + (h ? `(?${h})` : ''), redoButton: () => '[redo]' }, ';\n');
        assert.match(nextButtons('keep'), /\[to-control disabled\]/);
        const refusePlanErrors = cutLoose(wizardSrc, 'function refusePlanErrors() {', { W, problemText: (p) => `problem ${p.code}` });
        assert.throws(refusePlanErrors, /problem SPIN_NO_YAW/);
        const log = [];
        const env = { W, fcIo: { isArmed: async () => false }, refusePlanErrors, hasMotorStep: () => true, hasTilt: () => false, toControl: async () => log.push('control'),
            motorsToApply: () => log.push('apply'), releasePose: async () => log.push('release'), endSession: async () => log.push('end'),
            canApply: () => true };
        const vtol = cutLoose(read('tabs/servoWizardVtol.js'), 'const VTOL_ACTIONS = {', env, '\n};');
        const airplane = cutLoose(wizardSrc, 'const ACTIONS = {', env, '\n};');
        const vtolApply = cutLoose(read('tabs/servoWizardVtol.js'), 'async function apply() {', env);
        for (const run of [vtol['to-control'], airplane['to-control'], airplane.apply, vtolApply]) await assert.rejects(run(), /problem SPIN_NO_YAW/);
        W.gen.servoCount = 0;
        await assert.rejects(vtol['to-control'](), /problem SPIN_NO_YAW/);
        assert.deepEqual(log, [], 'nothing ran');
        // as before the step: on
        W.gen = generateBuild(vtolBuild('quadPusher'));
        assert.match(nextButtons('keep'), /\[to-control\]/);
        await vtol['to-control']();
        assert.deepEqual(log, ['control']);
    });

    test('the direction question of a tail sitter says where behind is on the bench', () => {
        const W = { build: vtolBuild('tail2') };
        const env = { W, viewOf: (id) => ({ left: 'behind', top: 'above' })[id], isTailsitter: (b) => !!b.vtol && b.vtol.layout.startsWith('tail') };
        const questionOf = cut(page, 'const questionOf = ', env, ';\n');
        assert.equal(questionOf('left'), 'tailsitter');
        W.build = vtolBuild('tiltY3');
        assert.equal(questionOf('left'), 'behind');
        const en = JSON.parse(read('locale/en/messages.json'));
        assert.match(en.servoWizardMotorsDirection_tailsitter.message, /from behind in flight direction, i\.e\. from below while it stands on its tail/);
    });

    test('without WebGL the top view is not clickable in the step: its buttons only', () => {
        const classes = [];
        const stage = { toggleClass: (c, on) => { classes.push([c, on]); return stage; }, html: () => stage };
        const W = { viewer: null, page: 'motors', gen: { surfaces: [] } };
        const updateModel = cutLoose(read('tabs/servoWizard.js'), 'function updateModel() {', {
            W, $: () => ({ find: (sel) => (sel === '.servo-wizard-stage' ? stage : { text: () => {} }) }), modelHint: () => '',
            modelState: () => ({ labels: {}, marked: [], deflections: {}, pick: true }), avatar: () => '' });
        updateModel();
        W.page = 'identify';
        updateModel();
        assert.deepEqual(classes, [['is-clickable', false], ['is-clickable', true]]);
    });

    test('every text the step builds from an id exists, in English and German', () => {
        const keys = new Set([...page.matchAll(/'((?:servoWizard|controlAxis|motorReorder)\w+)'/g)].map((m) => m[1]));
        ['behind', 'above'].forEach((v) => keys.add(`servoWizardMotorsDirection_${v}`).add(`servoWizardMotorsSeen_${v}`));
        keys.add('servoWizardMotorsDirection_tailsitter');
        ['servoWizardPage_motors', 'servoWizardStepInfo_motors', 'servoWizardControlTwin'].forEach((k) => keys.add(k));
        assert.ok(keys.size > 25, String(keys.size));
        for (const lang of ['en', 'de']) {
            const messages = JSON.parse(read(`locale/${lang}/messages.json`));
            const missing = [...keys].filter((k) => !messages[k]?.message);
            assert.deepEqual(missing, [], lang);
        }
    });

    test('an airplane gets the step only with one motor rule per motor it finds, and none with motors in the other mixer profile', () => {
        const W = { build: null };
        const rules = { rules: [] };
        let other = false;
        const hasMotorStep = cut(page, 'function hasMotorStep() {', { W, wizardMotors, motorPlanFor: () => rules, otherMotors: () => other });
        assert.equal(hasMotorStep(), false, 'no build');
        W.build = airplane({ drive: 'twin' });
        rules.rules = [{}, {}];
        assert.equal(hasMotorStep(), true, 'two twin rules');
        // lift motors in the other profile: no step, it would twitch them
        other = true;
        assert.equal(hasMotorStep(), false, 'motors in the other profile');
        W.build = vtolBuild('tiltQuad');
        assert.equal(hasMotorStep(), true, 'a VTOL: its motors are the layout\'s');
        W.build = airplane({ drive: 'twin' });
        other = false;
        // "two engines or more": four motors that steer like twins, the step only knows left and right
        rules.rules = [{}, {}, {}, {}];
        assert.equal(hasMotorStep(), false, 'four twin rules');
        W.build = vtolBuild('tiltQuad');
        assert.equal(hasMotorStep(), true, 'a VTOL has its motors in the layout');
    });

    test('the step comes after the servos and the tilt positions, before the checks; a VTOL without servos on to apply', async () => {
        const log = [];
        const W = { page: 'review', gen: { servoCount: 4 } };
        let motorStep = true;
        let tilt = false;
        const env = { W, fcIo: { isArmed: async () => false }, hasMotorStep: () => motorStep, hasTilt: () => tilt, toMotors: async () => log.push('motors'), toTilt: async () => log.push('tilt'),
            toControl: async () => log.push('control'), motorsToApply: () => log.push('apply'), refusePlanErrors: () => {},
            requireLogicConditions: () => {}, requireRunProfile: async () => {} };
        const vtol = cutLoose(read('tabs/servoWizardVtol.js'), 'const VTOL_ACTIONS = {', env, '\n};');
        const go = async (page) => { W.page = page; log.length = 0; await vtol['to-control'](); return log.join(); };
        assert.equal(await go('review'), 'motors');
        assert.equal(await go('motors'), 'control');
        tilt = true;
        assert.equal(await go('review'), 'tilt');
        assert.equal(await go('tilt'), 'motors');
        motorStep = false;
        assert.equal(await go('tilt'), 'control');
        W.gen.servoCount = 0;
        assert.equal(await go('motors'), 'apply');
        // the airplane: the motors before anything of the checks runs
        W.gen.servoCount = 4;
        motorStep = true;
        const airplane = cutLoose(wizard, 'const ACTIONS = {', { ...env, endSession: async () => log.push('end session') }, '\n};');
        W.page = 'review';
        log.length = 0;
        await airplane['to-control']();
        assert.deepEqual(log, ['motors']);
    });

    test('motors corrected in a second pass: the plan starts from the rules just written', async () => {
        const log = [];
        const W = { mixer: { rules: [] }, lcWrites: [], motorPlan: { write: true } };
        const env = { W, requireRunProfile: async () => {}, requirePlanned: async () => { log.push('read back'); }, setMixerConfigForBuild: () => {}, saveMixerConfig: async () => {}, putServoRules: () => {}, sendServoRules: async () => {},
            writeRunServoConfigs: async () => {}, writeLogicConditionSlots: async () => {}, motorPlanWrites: () => [{ index: 0, throttle: 1 }],
            writeMotorRules: async (writes) => { log.push(`write ${writes.length}`); } };
        const write = cut(wizard, 'async function writeFinalToRam() {', env);
        await write();
        assert.deepEqual(log, ['write 1', 'read back']);
        W.motorPlan.write = false;
        await write();
        assert.deepEqual(log.slice(2), ['write 0', 'read back']);
    });

    test('motors are clicked on the 3D model, buttons only without it', () => {
        const S = { phase: 'locating', found: [], picked: null, list: [{ id: 'topL' }, { id: 'topR' }] };
        const html = (viewer) => cutLoose(page, 'function locatingHtml() {', { S, W: { viewer }, motors: () => S.list, t: (key, args) => (args ? `${key} ${args.join(' ')}` : key), nameOf: (id) => id,
            foundTable: () => '', cancelButton: () => '', button: (a) => `[${a}]` })();
        assert.doesNotMatch(html({}), /data-motor-id/);
        assert.match(html({}), /motorReorderClickSpinning 1/);
        assert.deepEqual([...html(null).matchAll(/data-motor-id="(\w+)"/g)].map((m) => m[1]), ['topL', 'topR'], 'no WebGL: the buttons');
    });

    test('cancelling in the motor step stays in the motor box, as before the sub-step', async () => {
        const before = { vtol: { layout: 'xwing' } };
        const W = { page: 'motors', build: before };
        const S = { phase: 'locating', propsOff: true, found: [{ id: 'topL', spin: 'cw' }], picked: 'topR', cancelProbe: null, buildBefore: before };
        const env = { S, W, twitch: { repeatingNow: true, stop: () => {} }, render: () => {}, $: () => ({ off: () => {} }), document: {} };
        env.stopTwitch = cut(page, 'function stopTwitch() {', env);
        env.stopMotorStep = cut(page, 'function stopMotorStep() {', env);
        const emergencyStop = cut(page, 'function emergencyStop() {', env);
        const state = () => ({ page: W.page, build: W.build, phase: S.phase, propsOff: S.propsOff, found: S.found, picked: S.picked });
        const asBefore = { page: 'motors', build: before, phase: 'warning', propsOff: false, found: [], picked: null };
        emergencyStop(); // STOP and any key
        assert.deepEqual(state(), asBefore);

        // the button that cancels, in every phase that has something to cancel
        const actions = motorActions({ ...env, wizardMotors: () => [], generateForFc: (b) => ({ for: b }), saveBuild: () => {}, saveRun: () => {} });
        const measured = { vtol: { layout: 'xwing', motors: { topL: { spin: 'ccw' } } } };
        for (const [phase, build] of [['locating', before], ['error', before], ['done', measured]]) {
            Object.assign(S, { phase, propsOff: true, found: [{ id: 'topL' }], picked: 'topR', list: [] });
            W.build = build;
            await actions['motors-cancel']();
            assert.deepEqual(state(), asBefore, phase);
            assert.equal(W.build, before, phase);
            assert.equal(W.gen.for, before, phase);
        }
        // the box of the motor step stays the active one (X-wing: no tilt step, box 5)
        assert.deepEqual(stepStates(W.page, { servos: true, motors: true }).find((s) => s.state === 'active'), { id: 'motors', number: 5, state: 'active' });
    });

    test('a result the plan cannot take: the error in the motor box, the build as before the step', () => {
        const before = { id: 'before' };
        const W = { page: 'motors', build: before, error: null };
        const S = { phase: 'locating', propsOff: true, found: [], picked: 'topL', buildBefore: before };
        let rendered = 0;
        const env = { S, W, viewOf: () => 'behind', spinFromSeen, motors: () => [{ id: 'topL' }], stopTwitch: () => {}, wizardMotors: () => [],
            generateForFc: (b) => ({ for: b }), render: () => { rendered++; }, t: (k, a) => `${k} ${a}`,
            finish: () => { W.build = { id: 'measured' }; throw new Error('no plan'); } };
        env.resetMotorStep = cut(page, 'function resetMotorStep() {', env);
        cut(page, 'function answer(seen) {', env)('cw');
        assert.deepEqual([W.page, W.build, W.gen, W.error, rendered], ['motors', before, { for: before }, 'servoWizardErrorGeneric no plan', 1]);
        assert.deepEqual([S.phase, S.propsOff, S.found, S.picked], ['warning', false, [], null]);
    });

    test('the step has its own cancel button, apart from the abort of the whole run', () => {
        const button = (action, label) => `[${action}: ${label}]`;
        const t = (k) => k;
        const html = (phase) => {
            const S = { phase, propsOff: false, found: [], picked: null };
            const env = { S, W: { viewer: {}, gen: { servoCount: 4 } }, t, button, hasTilt: () => false, motors: () => [], planError: () => false,
                noteP: (x) => x, warningP: (x) => x, errorP: (x) => x, toggleRow: () => '', foundTable: () => '', resultProblems: () => '', helpButton: (a, l, h, c, d) => button(a, l, c, d) + (h ? `(?${h})` : ''), redoButton: () => '[redo]' };
            env.cancelButton = cut(page, 'const cancelButton = ', env, ';\n');
            env.nextButtons = cut(page, 'const nextButtons = ', env, ';\n');
            env.locatingHtml = cut(page, 'function locatingHtml() {', env);
            return cut(page, 'function contentMotors() {', env)();
        };
        const cancel = '[motors-cancel: servoWizardMotorsCancel]';
        const abort = '[abort: servoWizardMotorsAbortRun]';
        const shown = (phase) => [html(phase).includes(cancel), html(phase).includes(abort)];
        // phase: [cancel the step, abort the run]
        assert.deepEqual(Object.fromEntries(['none', 'warning', 'locating', 'error', 'done'].map((p) => [p, shown(p)])), {
            none: [false, true], warning: [false, true], locating: [true, false], error: [true, true], done: [true, true] });
        // the two never share a row
        assert.doesNotMatch(html('done'), /motors-cancel[^<]*\[/);
        // help right after the button it explains; Keep only where the step offers it instead of Next
        assert.ok(html('done').includes(`${cancel}(?servoWizardMotorsCancelHelp)`));
        assert.ok(html('warning').includes('[to-control: servoWizardMotorsKeep](?servoWizardMotorsKeepHelp)'));
        assert.ok(!html('none').includes('servoWizardMotorsKeepHelp'));
    });

    test('aborting the run from the motor step: closed and rebooted, or the error page, never an earlier box', async () => {
        const source = read('tabs/servoWizardVtol.js');
        const backup = { servoConfig: [{ min: 1000, max: 2000, middle: 1500, rate: 100 }] };
        // restore: what the FC does with the backup; returns the run record while the servos are written back, the first thing sent
        // store: false for a store that cannot write; servos: what releasing the tilt servos leaves held, null: released
        async function abortWith(restore, store = true, servos = null) {
            const W = { page: 'motors', backup, provisionalSaved: true, provisionalBoot: { uptime: 5, at: 0 }, vtol: { holder: { held: servos === 'held' } }, safety: {} };
            const log = [];
            let run = { fc: 'A', phase: 'safety', backup, provisionalSaved: true };
            let during = null;
            const saveRun = (phase) => {
                if (!store) throw new Error('quota');
                run = { ...run, phase, provisionalBoot: W.provisionalBoot };
            };
            const abort = cutLoose(source, 'async function abort() {', { W, endSession: async () => {}, freeServosDisarmed: async () => {}, restoreServos: async () => {
                during = run;
                log.push('servos');
                if (servos) throw new Error('not released');
            },
                saveRun, startWatchdog: () => log.push('watchdog'), logError: () => log.push('logged'), vtolTask: (fn) => fn({}),
                restoreVtol: restore, t: (k) => k, plain: (k) => k, reasonText: (e) => e.message, GUI: { log: () => {} }, abortAsks: () => null,
                endRun: () => { run = null; log.push('ended'); }, hideView: () => log.push('closed'), rebootFc: () => log.push('reboot') });
            const error = await abort().then(() => null, (e) => e.message);
            return { page: W.page, log, run, during, error };
        }
        // cut off, the FC may still have the provisional mixer and the servos of the backup
        const reopened = (run) => resumePlan({ run, fcKey: 'A', rules: [], servoConfig: backup.servoConfig, provisional: true }).page;

        const done = await abortWith(async () => {});
        assert.deepEqual([done.log, done.run, done.error], [['servos', 'ended', 'closed', 'reboot'], null, null]);
        assert.equal(reopened(done.during), 'interrupted', 'tab or connection lost meanwhile');
        assert.equal(done.during.provisionalBoot, null, '"continue" writes the provisional mixer again');

        const failed = await abortWith(async () => { throw new Error('no answer'); });
        assert.deepEqual([failed.page, failed.log, failed.error], ['interrupted', ['servos'], 'servoWizardVtolRestoreFailed']);
        assert.ok(stepStates(failed.page, { servos: true, motors: true }).every((s) => s.state === 'locked'));
        assert.equal(reopened(failed.run), 'interrupted');

        // a store that cannot write does not hold up the stop: held servos are released all the same
        const unsaved = await abortWith(async () => {}, false);
        assert.deepEqual([unsaved.log, unsaved.error], [['logged', 'servos', 'ended', 'closed', 'reboot'], null]);

        // the tilt servos not released: still held, the page stays with the watchdog that lets them go once armed
        const held = await abortWith(async () => {}, true, 'held');
        assert.deepEqual([held.page, held.log, held.error], ['motors', ['servos', 'watchdog'], 'not released']);
        // released, but their configs not written back: nothing on the old page works any more
        const free = await abortWith(async () => {}, true, 'free');
        assert.deepEqual([free.page, free.log, free.error], ['interrupted', ['servos'], 'not released']);
    });
});

describe('tilt servo: the propeller disc is its click target', () => {
    const d = describeBuild(vtolBuild('tiltY3'));
    const motor = d.parts.find((p) => p.attach === 'tilt_frontL');
    const tilt = d.parts.find((p) => p.id === 'tilt_frontL');
    const joint = tilt.joints[0];

    // A camera on the thrust side of the disc at deflection f, aimed at a point 0.7 r off the hub
    function aim(f) {
        const deg = jointAngle(joint, f);
        const hub = turn(motor.rotor.origin, joint, deg);
        const thrust = turn(motor.rotor.origin.map((v, i) => v + motor.rotor.axis[i]), joint, deg).sub(hub).normalize();
        const side = turn(motor.rotor.origin.map((v, i) => v + (i === 0 ? 1 : 0)), joint, deg).sub(hub).normalize();
        const target = hub.clone().addScaledVector(side, 0.7 * motor.rotor.r);
        return { target, from: target.clone().addScaledVector(thrust, 0.6) };
    }
    function pickAt(model, { target, from }) {
        const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
        camera.position.copy(from);
        camera.lookAt(target);
        camera.updateMatrixWorld(true);
        camera.updateProjectionMatrix();
        model.object.updateMatrixWorld(true);
        return model.pick({ x: 0, y: 0 }, camera);
    }

    test('a click anywhere on the disc names the tilt servo, and the volume swings with the joint', () => {
        const model = createVehicleModel(d, { labelTexture: stubTexture, labels: false });
        for (const f of [1, 0, -0.8]) {
            model.setDeflection('tilt_frontL', f);
            assert.equal(pickAt(model, aim(f)), 'tilt_frontL', `deflection ${f}`);
        }
        // where the disc stood in hover, nothing of the servo is left once it is in the airplane position
        model.setDeflection('tilt_frontL', 1);
        assert.notEqual(pickAt(model, aim(-0.8)), 'tilt_frontL');
    });

    test('nothing visible changes: never drawn, inside the disc, the bounds stay', () => {
        const hits = joint.meshes.filter((m) => m.material === 'hit');
        assert.equal(hits.length, 1);
        assert.ok(hits[0].r < motor.rotor.r);
        const model = createVehicleModel(d, { labels: false });
        const meshes = [];
        model.object.traverse((o) => { if (o.isMesh && o.userData.hit) meshes.push(o); });
        assert.equal(meshes.length, 2, 'one per tilting motor');
        meshes.forEach((m) => assert.deepEqual([m.material.colorWrite, m.material.depthWrite], [false, false]));
        const without = structuredClone(d);
        without.parts.forEach((p) => (p.joints || []).forEach((j) => { j.meshes = j.meshes.filter((m) => m.material !== 'hit'); }));
        const a = model.bounds(), b = createVehicleModel(without, { labels: false }).bounds();
        assert.ok(Math.abs(a.radius - b.radius) < 1e-9 && a.center.distanceTo(b.center) < 1e-9, `${a.radius} ${b.radius}`);
    });
});

// Motor step: the propeller disc names its motor (a tilting motor's disc is its tilt servo's click
// volume, motorOfPart maps it), seen from the side the step looks from; only the airframe may hide it
describe('motor step: the propeller disc is the click target of its motor', () => {
    const cases = [...Object.keys(PRESET_OF).map((l) => [l, vtolBuild(l)]), ['twin', airplane({ drive: 'twin' })],
        ['twin tractor', airplane({ drive: 'twinTractor' })], ['flying wing pusher', startBuild(null, 8)], ['nose', { ...startBuild(null, 14), drive: 'nose' }]];
    for (const [name, b] of cases) {
        test(name, () => {
            const d = describeBuild(b);
            delete d.pose;  // the rays below are in model coordinates
            const model = createVehicleModel(d, { labelTexture: stubTexture, labels: false });
            for (const m of wizardMotors(b)) {
                const p = d.parts.find((x) => x.id === motorPartId(b, m.id));
                let hub = v3(p.rotor.origin);
                let axis = v3(p.rotor.axis);
                if (p.attach) {
                    const tilt = d.parts.find((x) => x.id === p.attach);
                    const deg = jointAngle(tilt.joints[0], tilt.rest);
                    model.setDeflection(p.attach, tilt.rest);
                    hub = turn(p.rotor.origin, tilt.joints[0], deg);
                    axis = turn(p.rotor.origin.map((v, i) => v + p.rotor.axis[i]), tilt.joints[0], deg).sub(hub);
                }
                axis.normalize();
                const u = new THREE.Vector3(1, 0, 0);
                if (Math.abs(u.dot(axis)) > 0.9) u.set(0, 1, 0);
                u.addScaledVector(axis, -u.dot(axis)).normalize();
                const w = axis.clone().cross(u);
                const side = m.view === 'above' ? 1 : -1;  // from above: thrust side; from behind: the other
                const named = [...Array(8).keys()].map((k) => {
                    const target = hub.clone().addScaledVector(u, 0.7 * p.rotor.r * Math.cos(k * Math.PI / 4))
                        .addScaledVector(w, 0.7 * p.rotor.r * Math.sin(k * Math.PI / 4));
                    const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
                    camera.position.copy(target).addScaledVector(axis, side * 0.6);
                    camera.lookAt(target);
                    camera.updateMatrixWorld(true);
                    camera.updateProjectionMatrix();
                    model.object.updateMatrixWorld(true);
                    const id = model.pick({ x: 0, y: 0 }, camera);
                    return id && motorOfPart(b, id);
                });
                assert.ok(named.filter((id) => id === m.id).length >= 6, `${m.id}: ${named}`);
                assert.ok(named.every((id) => !id || id === m.id), `${m.id}: another motor named, ${named}`);
            }
        });
    }
});

// planMotorRules gives two wing motors the sides of their order: only the motor step of this run sets
// one where the FC's rules do not tell the sides, so none of an earlier run may come in
describe('the order the motor step found: this run\'s, and only this run\'s', () => {
    const wizard = read('tabs/servoWizard.js');
    const motorsPage = read('tabs/servoWizardMotors.js');
    const unknown = [[0, 0], [0.3, 0.3], [0, 0.3]].map(([a, b]) => [rule(1, 0, 0, a), rule(1, 0, 0, b)]);
    const startRun = (build, rules) => {
        const W = { build };
        cutLoose(wizard, 'function startBuildRun() {', { W, preflightProblems: () => [], withFcWiring, generateForFc: () => ({}),
            fcWiring: () => ({ vtolLayout: null, hover: [], rules, sign: 1 }), saveBuild: () => {} })();
        return W.build;
    };

    test('a new run: an order stored with an earlier one goes if the FC\'s rules do not tell the sides', () => {
        for (const rules of unknown) {
            const build = startRun(airplane({ drive: 'twin', motorOrder: ['R', 'L'], diffThrust: 30 }), rules);
            assert.equal(build.motorOrder, undefined, JSON.stringify(rules));
            assert.deepEqual(planMotorRules(build, rules), { rules, write: false, slots: 0 });
        }
        assert.deepEqual(startRun(airplane({ drive: 'twin' }), [rule(1, 0, 0, -0.3), rule(1, 0, 0, 0.3)]).motorOrder, ['R', 'L'], 'from the FC\'s yaws');
    });

    // the step as entered, "Keep order and rotation" ('to-control') leaves the build as it is, cancel takes the one before it
    const step = (build) => {
        const W = { build, gen: { problems: [] }, page: 'identify' };
        const S = {};
        const env = { W, S, wizardMotors: () => [], probe: () => {}, problemKey: String, stopTwitch: () => {}, generateForFc: () => ({ problems: [] }) };
        return { W, enter: cutLoose(motorsPage, 'function enterMotors() {', env), cancel: cutLoose(motorsPage, 'function resetMotorStep() {', env) };
    };

    test('"Keep order and rotation" without a measurement: no order, so no yaw is made up', () => {
        for (const rules of unknown) {
            const s = step(startRun(airplane({ drive: 'twin', motorOrder: ['L', 'R'] }), rules));
            s.enter();
            assert.equal(s.W.build.motorOrder, undefined);
            assert.deepEqual(planMotorRules(s.W.build, rules).write, false);
        }
    });

    test('measured once, it stays for the run: "redo" and the step again, kept or cancelled', () => {
        const found = withMotorResult(airplane({ drive: 'twin' }), [{ id: 'R', spin: 'cw' }, { id: 'L', spin: 'cw' }]);
        const s = step(found);
        s.enter();
        assert.deepEqual(s.W.build.motorOrder, ['R', 'L'], 'kept');
        s.cancel();
        assert.deepEqual(s.W.build.motorOrder, ['R', 'L'], 'cancelled');
        assert.deepEqual(planMotorRules(s.W.build, unknown[1]).rules.map((r) => r.yaw), [-0.3, 0.3]);
    });

    test('a reboot and "continue" take the stored build as it is; only the build page and "Next" there start from the FC', () => {
        const lines = wizard.split('\n').filter((l) => l.includes('withFcWiring(W.build, fcWiring())')).map((l) => l.trim());
        assert.deepEqual(lines, ['W.build = withFcWiring(W.build, fcWiring());', "if (W.page === 'build') W.build = withFcWiring(W.build, fcWiring());"]);
        assert.match(wizard.slice(wizard.indexOf('function startBuildRun() {')), /^function startBuildRun\(\) \{[^}]*W\.build = withFcWiring/);
        const calls = [...wizard.matchAll(/startBuildRun\(\);/g), ...read('tabs/servoWizardVtol.js').matchAll(/startBuildRun\(\);/g)].length;
        assert.equal(calls, 2, "'build-next' of the airplane and of the VTOL, nowhere else");
        assert.match(wizard, /else if \(!W\.build \|\| W\.buildFc !== fcKey\(\)\) W\.build = normalizeBuild\(loadSavedBuild\(\) \|\| \{\}\);/);
    });

    test('the order found is in the stored build and the run record at once, "continue" takes it back from there', () => {
        const log = [];
        const W = { build: airplane({ drive: 'twin' }) };
        const S = { found: [{ id: 'R', spin: 'cw' }, { id: 'L', spin: 'cw' }] };
        cutLoose(motorsPage, 'function finish() {', { W, S, withMotorResult, wizardMotors, generateForFc: () => ({}),
            saveBuild: (b) => log.push(['build', b.motorOrder]), saveRun: () => log.push(['run', W.build.motorOrder]) })();
        assert.deepEqual(log, [['build', ['R', 'L']], ['run', ['R', 'L']]]);
        assert.match(wizard, /W\.build = normalizeBuild\(run\.build\);/);
        assert.deepEqual(normalizeBuild(W.build).motorOrder, ['R', 'L']);
    });
});

describe('the run\'s motor rules next to the other mixer profile', () => {
    const wizard = read('tabs/servoWizard.js');

    test('motors in the other profile: the yaw from the order the step found is refused (OTHER_PROFILE_MOTORS)', async () => {
        const { motorOutputCount, motorRuleProblems } = await import('../js/servoWizardGenerator.js');
        const fc = [rule(1, 0, 0, 0.3), rule(1, 0, 0, 0.3)];
        const W = { otherMotorRules: [] };
        const env = { W, planMotorRules, motorRuleProblems, motorOutputCount, readMotorRulesPlain: () => fc, motorSign: () => 1, motorRulesBefore: () => fc, onAirplane: () => true,
            isVtol: () => false, motorSlotsKnown: () => true, FC: { MOTOR_RULES: { getMotorCount: () => 8 } }, LAYOUTS: {} };
        const consts = wizard.match(/const otherMotors = [^;]*;\nconst motorBuild = [^;]*;/)[0];
        const fn = (start) => wizard.slice(wizard.indexOf(start), wizard.indexOf('\n}', wizard.indexOf(start)) + 2);
        const [motorPlanFor, motorProblems] = new Function(...Object.keys(env), `${consts}\n${fn('function motorPlanFor(')}${fn('function motorProblems(')}; return [motorPlanFor, motorProblems];`)(...Object.values(env));
        W.build = withMotorResult(airplane({ drive: 'twin' }), [{ id: 'R', spin: 'cw' }, { id: 'L', spin: 'cw' }]);
        assert.deepEqual(motorPlanFor(W.build).rules.map((r) => r.yaw), [-0.3, 0.3]);
        assert.deepEqual(motorProblems(), []);
        W.otherMotorRules = [rule(1, -1, 1, 0), rule(1, 1, 1, 0)];
        assert.deepEqual(motorProblems().map((p) => p.code), ['OTHER_PROFILE_MOTORS']);
    });

    test('a VTOL: neither the airplane\'s refusal of motor rules nor its mixer profile check, both profiles are js/vtolWrite.js\'s', async () => {
        const W = { ownMotorRules: [], otherMotorRules: [rule(1, 0, 0, 0)] };
        const env = { W, isVtol: () => true, motorRuleProblems: () => [{ code: 'OTHER_PROFILE_MOTORS' }], motorBuild: (b) => b, motorRulesBefore: () => [], motorSign: () => 1, onAirplane: () => false,
            motorSlotsKnown: () => Array.isArray(W.ownMotorRules) && Array.isArray(W.otherMotorRules), fcIo: { mixerProfile: async () => { throw new Error('asked'); } } };
        const motorProblems = cut(wizard, 'function motorProblems() {', env);
        assert.deepEqual(motorProblems(), []);
        W.otherMotorRules = null;
        assert.deepEqual(motorProblems().map((p) => p.code), ['MOTOR_RULES_UNKNOWN']);
        await cut(wizard, 'async function requireRunProfile() {', env)();
        env.isVtol = () => false;
        await assert.rejects(cut(wizard, 'async function requireRunProfile() {', env)(), /asked/);
    });
});
