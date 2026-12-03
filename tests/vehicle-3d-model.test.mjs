#!/usr/bin/env node
/**
 * Tests for the procedural 3D vehicle description (js/vehicle3dModel.js):
 * every mixer preset of js/model.js gives a model, motor positions and
 * directions follow the motor mixer, airplane presets get the surfaces their
 * servo mixer drives, wizard builds get one movable part per generator
 * surface, hinges sit at the hinge line and positive deflection is the
 * generator's sign convention.
 *
 * Expected values are written by hand: motor positions from the position
 * comments in js/model.js (REAR_R, FRONT_L, ...), directions from
 * docs/Mixer.md (yaw weight > 0 = motor speeds up for a clockwise yaw, so its
 * propeller turns counter-clockwise seen from above). Rotations are checked
 * with three.js's own axis-angle code, not with the module's.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import * as THREE from 'three';
import { makeHarness } from './helpers/harness.mjs';
import { generate } from '../js/servoWizardGenerator.js';
import { describePreset, describeBuild, jointAngle, deriveMotorLayout, airfoilOffsets } from '../js/vehicle3dModel.js';

// js/model.js uses Vite-style extensionless imports; load it through rewritten copies.
const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'vehicle-3d-model.test.mjs', 'vehicle3d-');
const fileUrl = (rel) => pathToFileURL(join(repoRoot, rel)).href;
const motorMixRuleUrl = rewriteAndWrite('js/motorMixRule.js', [
    [/from '\.\/helpers'/, `from '${fileUrl('js/helpers.js')}'`, 'helpers import'],
], 'motorMixRule');
const modelUrl = rewriteAndWrite('js/model.js', [
    [/from '\.\/motorMixRule'/, `from '${motorMixRuleUrl}'`, 'motorMixRule import'],
    [/from '\.\/servoMixRule'/, `from '${fileUrl('js/servoMixRule.js')}'`, 'servoMixRule import'],
], 'model');
const { mixer, PLATFORM } = await import(modelUrl);

const allPresets = mixer.getLegacyList().concat(mixer.getList().filter((p) => !p.legacy));
const preset = (id) => allPresets.find((p) => p.id === id);
const motors = (d) => d.parts.filter((p) => p.role === 'motor');
const movable = (d) => d.parts.filter((p) => p.movable);
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);

// Independent rotation: three.js axis-angle about a joint, for deflection f
function turn(point, joint, deg) {
    return v3(point).sub(v3(joint.origin)).applyAxisAngle(v3(joint.axis).normalize(), THREE.MathUtils.degToRad(deg)).add(v3(joint.origin));
}

// x: r = right, l = left, 0 = centre line; z: f = front, b = back (aft), 0 = middle
function place(m) {
    const o = m.rotor.origin;
    const x = o[0] > 1e-6 ? 'r' : o[0] < -1e-6 ? 'l' : '0';
    const z = o[2] > 1e-6 ? 'b' : o[2] < -1e-6 ? 'f' : '0';
    return x + z;
}

/*
 * Multirotor / tricopter expectations, in motor order:
 * "<place> <spin>" with spin cw / ccw / - (yaw weight 0, direction unknown).
 * Places from the js/model.js comments, spin from the sign of the yaw weight.
 */
const MOTORS = {
    1: ['0b -', 'rf -', 'lf -'],                                         // Tricopter: REAR, RIGHT, LEFT
    3: ['rb cw', 'rf ccw', 'lb ccw', 'lf cw'],                           // Quad X
    2: ['0b cw', 'r0 ccw', 'l0 ccw', '0f cw'],                           // Quad +
    6: ['0b ccw', 'rf cw', 'lf cw', '0b cw', 'rf ccw', 'lf ccw'],        // Y6: top REAR, RIGHT, LEFT, then UNDER_*
    7: ['rb ccw', 'rf cw', 'lb ccw', 'lf cw', '0f ccw', '0b cw'],        // Hex +
    9: ['0b cw', 'rf -', '0b ccw', 'lf -'],                              // Y4: REAR_TOP, FRONT_R, REAR_BOTTOM, FRONT_L
    10: ['rb ccw', 'rf ccw', 'lb cw', 'lf cw', 'r0 cw', 'l0 ccw'],       // Hex X
    11: ['rb cw', 'rf ccw', 'lb ccw', 'lf cw', 'rb ccw', 'rf cw', 'lb cw', 'lf ccw'], // Octo X8
    12: ['lf ccw', 'rf ccw', 'rb ccw', 'lb ccw', '0f cw', 'r0 cw', '0b cw', 'l0 cw'], // Octo Flat +
    13: ['lf ccw', 'rf ccw', 'rb ccw', 'lb ccw', 'lf cw', 'rf cw', 'rb cw', 'lb cw'], // Octo Flat X
    17: ['rb ccw', 'rf cw', 'lb cw', 'lf ccw'],                          // V-tail Quad
    18: ['rb cw', 'rf ccw', 'lb ccw', 'lf cw', 'r0 -', 'l0 -'],          // Hex H: RIGHT, LEFT have no weights
    // A-tail Quad: the js/model.js comments say REAR_R, FRONT_R, REAR_L, FRONT_L, but the rear pair has the
    // same weights; resources/motor_order/atail_quad.svg draws M1 rear left and M3 rear right, the SVG wins.
    22: ['lb ccw', 'rf -', 'rb cw', 'lf -'],
};

// Coaxial pairs: [top motor, bottom motor] (1-based)
const COAX = { 6: [[1, 4], [2, 5], [3, 6]], 9: [[1, 3]], 11: [[1, 5], [2, 6], [3, 7], [4, 8]] };

/*
 * Airplane presets: movable part id -> servo number, from the servo mixer
 * (lower servo number of a pair = left surface, as in the preset images).
 * Motors: place of each motor in order.
 */
const AIRPLANES = {
    8: { parts: { elevonL: 1, elevonR: 2 }, motors: ['0b'] },
    27: { parts: { elevonL: 1, elevonR: 2 }, motors: ['lb', 'rb'] },
    35: { parts: { elevonL: 1, elevonR: 2, rudder: 3 }, motors: ['0b'] },
    36: { parts: { elevonL: 1, elevonR: 2, rudder: 3 }, motors: ['lb', 'rb'] },
    14: { parts: { elevator: 1, aileron1L: 2, aileron1R: 3, rudder: 4 }, motors: ['0f'] },
    26: { parts: { elevator: 1, aileron1L: 2, aileron1R: 3, rudder: 4 }, motors: ['lf', 'rf'] },
    28: { parts: { aileron1L: 1, aileron1R: 2, vtailL: 3, vtailR: 4 }, motors: ['0f'] },
    34: { parts: { aileron1L: 1, aileron1R: 2, vtailL: 3, vtailR: 4 }, motors: ['lf', 'rf'] },
    29: { parts: { aileron: 1, vtailL: 2, vtailR: 3 }, motors: ['0f'] },
    30: { parts: { elevator: 1, aileron1L: 2, aileron1R: 3 }, motors: ['0f'] },
    37: { parts: { elevator: 1, aileron1L: 2, aileron1R: 3 }, motors: ['lf', 'rf'] },
    24: { parts: {}, motors: [] },
};

const OTHER = {
    1: { tailTilt: 4 },
    31: { steering: 3 },
    32: { rudder: 3 },
    4: { tiltL: 4, tiltR: 5 },
    20: { vaneL: 4, vaneR: 5 },
    21: { vane1: 3, vane2: 4, vane3: 5, vane4: 6 },
    15: {},
    16: {},
};

const BUILDS = [
    { ailerons: 1, flaps: 1, butterfly: true, tail: 'vtail', drive: 'none' },
    { ailerons: 2, flaps: 1, tail: 'conventional', drive: 'mast' },
    { ailerons: 1, flaps: 0, drive: 'nose' },
    { ailerons: 3, flaps: 2, spoilers: 'wing', drive: 'edf', gear: true, gimbal: { axes: 3, source: 'headtracker' }, free: ['Licht'] },
    { ailerons: 4, flaps: 2, spoilers: 'center', tail: 'vtail', drive: 'mast', gear: true, gimbal: { axes: 2, source: 'stabilize' },
        free: ['A', 'B', 'C'] },
    { ailerons: 0, flaps: 0, tail: 'conventional', drive: 'none' },
    { ailerons: 2, gimbal: { axes: 2, source: 'rc' }, gear: true },
];

const mapOf = (parts) => Object.fromEntries(parts.map((p) => [p.id, p.servo]));

describe('vehicle 3D model: presets', () => {
    test('js/model.js has 34 presets and every one gives a model with parts or airframe', () => {
        assert.equal(allPresets.length, 34);
        for (const p of allPresets) {
            const d = describePreset(p);
            assert.ok(d.parts.length + d.airframe.length > 0, p.name);
            assert.ok(Array.isArray(d.view) && d.view.length === 3, p.name);
        }
    });

    test('model type per platform', () => {
        const expected = { [PLATFORM.MULTIROTOR]: ['multirotor', 'bicopter', 'dualcopter', 'singlecopter'],
            [PLATFORM.TRICOPTER]: ['tricopter'], [PLATFORM.AIRPLANE]: ['airplane', 'flyingWing'],
            [PLATFORM.HELICOPTER]: ['heli'], [PLATFORM.ROVER]: ['rover'], [PLATFORM.BOAT]: ['boat'] };
        for (const p of allPresets) assert.ok(expected[p.platform].includes(describePreset(p).type), `${p.name}: ${describePreset(p).type}`);
        assert.equal(describePreset(preset(8)).type, 'flyingWing');
        assert.equal(describePreset(preset(14)).type, 'airplane');
    });

    for (const [id, list] of Object.entries(MOTORS)) {
        test(`motor count, places and directions follow the motor mixer: ${preset(+id).name}`, () => {
            const d = describePreset(preset(+id));
            const m = motors(d);
            assert.equal(m.length, preset(+id).motorMixer.length);
            assert.deepEqual(m.map((x) => x.motor), m.map((_, i) => i + 1));
            assert.deepEqual(m.map((x) => `${place(x)} ${x.spin || '-'}`), list);
            assert.deepEqual(m.map((x) => x.label), m.map((_, i) => `M${i + 1}`));
        });
    }

    test('coaxial motors: same place, first one on top', () => {
        for (const [id, pairs] of Object.entries(COAX)) {
            const m = motors(describePreset(preset(+id)));
            for (const [top, bottom] of pairs) {
                const a = m[top - 1].rotor.origin, b = m[bottom - 1].rotor.origin;
                assert.ok(Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[2] - b[2]) < 1e-9, `${id}: M${top}/M${bottom} same place`);
                assert.ok(a[1] > b[1], `${id}: M${top} above M${bottom}`);
            }
        }
    });

    test('motor_direction_inverted swaps every known direction and keeps unknown ones', () => {
        const normal = motors(describePreset(preset(9)));
        const rev = motors(describePreset(preset(9), { reversed: true }));
        assert.deepEqual(normal.map((m) => m.spin), ['cw', null, 'ccw', null]);
        assert.deepEqual(rev.map((m) => m.spin), ['ccw', null, 'cw', null]);
    });

    test('custom motor rules on the FC override the preset (custom mixers)', () => {
        // a "wide X": front motors far out to the sides
        const rules = [{ throttle: 1, roll: -1, pitch: -0.3, yaw: 1 }, { throttle: 1, roll: 1, pitch: -0.3, yaw: -1 },
            { throttle: 1, roll: 0, pitch: 1, yaw: 0 }];
        const m = motors(describePreset(preset(23), { motorMixer: rules }));
        assert.deepEqual(m.map((x) => `${place(x)} ${x.spin || '-'}`), ['rf ccw', 'lf cw', '0b -']);
        assert.equal(describePreset(preset(23), { motorMixer: rules }).generic, false);
        // unused rules (throttle 0) are not motors
        const layout = deriveMotorLayout([{ throttle: 1, roll: 1, pitch: 1, yaw: 1 }, { throttle: 0, roll: -1, pitch: 1, yaw: 1 }]);
        assert.equal(layout.length, 1);
    });

    test('presets without rules are drawn generic, without numbers', () => {
        for (const id of [23, 25, 24, 15, 16, 4, 20, 21]) assert.equal(describePreset(preset(id)).generic, true, preset(id).name);
        const custom = describePreset(preset(23));
        assert.equal(motors(custom).length, 4);
        assert.ok(motors(custom).every((m) => m.label === null && m.spin === null && m.motor === null));
    });

    for (const [id, exp] of Object.entries(AIRPLANES)) {
        test(`airplane preset gets exactly the surfaces its servo mixer drives: ${preset(+id).name}`, () => {
            const p = preset(+id);
            const d = describePreset(p);
            assert.deepEqual(mapOf(movable(d)), exp.parts);
            const driven = [...new Set(p.servoMixer.map((r) => r.getTarget()))].sort();
            assert.deepEqual(movable(d).map((x) => x.servo).sort(), driven);
            assert.deepEqual(motors(d).filter((m) => m.motor !== null).map(place), exp.motors);
            movable(d).forEach((x) => assert.equal(x.label, `S${x.servo}`));
        });
    }

    test('single aileron servo drives both ailerons in opposite directions', () => {
        const a = describePreset(preset(29)).parts.find((x) => x.id === 'aileron');
        assert.equal(a.joints.length, 2);
        assert.deepEqual(a.joints.map((j) => j.sign), [1, -1]);
        assert.ok(a.joints[0].origin[0] < 0 && a.joints[1].origin[0] > 0, 'left joint first');
    });

    for (const [id, exp] of Object.entries(OTHER)) {
        test(`servo parts of ${preset(+id).name}`, () => {
            assert.deepEqual(mapOf(movable(describePreset(preset(+id)))), exp);
        });
    }

    test('servos a multirotor mixer drives without a known surface become generic servo parts', () => {
        const d = describePreset(preset(3), { servoMixer: [{ target: 0, input: 12, rate: 100 }, { target: 7, input: 8, rate: 50 }] });
        assert.deepEqual(mapOf(movable(d)), { servo0: 0, servo7: 7 });
    });
});

describe('vehicle 3D model: wizard builds', () => {
    for (const b of BUILDS) {
        test(`one movable part per generator surface: ${JSON.stringify(b)}`, () => {
            const surfaces = generate(b).surfaces;
            const d = describeBuild(b);
            const ids = movable(d).map((p) => p.id);
            assert.deepEqual([...ids].sort(), surfaces.map((s) => s.id).sort());
            assert.equal(new Set(ids).size, ids.length, 'no duplicate ids');
            // provisional servo numbers in generator order, from 1
            surfaces.forEach((s, i) => {
                const part = d.parts.find((p) => p.id === s.id);
                assert.equal(part.servo, i + 1);
                assert.equal(part.label, `S${i + 1}`);
                assert.equal(part.side, s.side);
            });
        });
    }

    test('labels can be given per surface and firstServo shifts the numbers', () => {
        const d = describeBuild({ ailerons: 1 }, { firstServo: 3, labels: { elevator: 'S12' } });
        assert.equal(d.parts.find((p) => p.id === 'aileron1L').label, 'S3');
        assert.equal(d.parts.find((p) => p.id === 'elevator').label, 'S12');
    });

    test('drive: nose motor is motor 1, mast and EDF carry motor 1 on the folding mast', () => {
        assert.equal(describeBuild({ drive: 'nose' }).parts.find((p) => p.id === 'motor1').motor, 1);
        for (const drive of ['mast', 'edf']) {
            const d = describeBuild({ drive });
            assert.equal(d.parts.find((p) => p.id === 'motor1').attach, 'mast', drive);
        }
        assert.equal(describeBuild({ drive: 'none' }).parts.filter((p) => p.role === 'motor').length, 0);
    });

    test('gimbal joints are nested pan -> roll -> tilt', () => {
        const d = describeBuild({ gimbal: { axes: 3 } });
        const j = (id) => d.parts.find((p) => p.id === id).joints[0];
        assert.equal(j('gimbalpan').parent, undefined);
        assert.equal(j('gimbalroll').parent, 'gimbalpan');
        assert.equal(j('gimbaltilt').parent, 'gimbalroll');
    });
});

describe('vehicle 3D model: hinges and directions', () => {
    test('jointAngle: piecewise linear through range and neutral, sign flips', () => {
        const flap = { range: [-20, 25], neutral: 0 };
        assert.equal(jointAngle(flap, 1), 25);
        assert.equal(jointAngle(flap, -1), -20);
        assert.equal(jointAngle(flap, 0.5), 12.5);
        assert.equal(jointAngle(flap, -0.5), -10);
        assert.equal(jointAngle(flap, 3), 25, 'clamped');
        const ext = { range: [0, 75] };
        assert.equal(jointAngle(ext, 0), 37.5);
        assert.equal(jointAngle(ext, -1), 0);
        assert.equal(jointAngle({ range: [-20, 25], neutral: 0, sign: -1 }, 1), -20);
    });

    test('airfoil: closed trailing edge, thickness at 30 % chord about the thickness ratio', () => {
        const [u1, l1] = airfoilOffsets(1, 0.12, 0);
        assert.ok(Math.abs(u1 - l1) < 1e-3);
        const [u, l] = airfoilOffsets(0.3, 0.12, 0);
        assert.ok(Math.abs((u - l) - 0.12) < 0.003, `${u - l}`);
    });

    // every hinged trailing edge surface of all presets and builds
    const surfaceJoints = () => {
        const out = [];
        const add = (d, name) => d.parts.filter((p) => p.movable && (p.kind === 'flap' || p.kind === 'side') && p.role !== 'spoiler')
            .forEach((p) => p.joints.forEach((j) => j.meshes.filter((m) => m.type === 'panel')
                .forEach((m) => out.push({ name: `${name}/${p.id}`, part: p, joint: j, panel: m }))));
        allPresets.forEach((p) => add(describePreset(p), p.name));
        BUILDS.forEach((b, i) => add(describeBuild(b), `build${i}`));
        add(describeBuild(BUILDS[3], { style: 'jet' }), 'jet');
        add(describeBuild(BUILDS[4], { style: 'jet' }), 'jet-vtail');
        add(describeBuild(BUILDS[0], { style: 'trainer' }), 'trainer');
        return out;
    };

    const distToAxis = (p, j) => {
        const v = v3(p).sub(v3(j.origin));
        return v.clone().sub(v3(j.axis).normalize().multiplyScalar(v.dot(v3(j.axis).normalize()))).length();
    };
    const edge = (panel, sec, x) => v3(panel[sec].le).lerp(v3(panel[sec].te), x).toArray();
    const teMid = (panel) => v3(panel.root.te).add(v3(panel.tip.te)).multiplyScalar(0.5);

    test('hinge axis runs along the front edge of every surface (hinge side), trailing edge away from it', () => {
        const list = surfaceJoints();
        assert.ok(list.length > 60, `${list.length} surfaces checked`);
        for (const { name, joint, panel } of list) {
            const x0 = panel.cut[0];
            for (const sec of ['root', 'tip']) {
                const chord = v3(panel[sec].te).distanceTo(v3(panel[sec].le));
                // the hinge lies on the camber line, at most camber x chord above the chord line,
                // plus the 0.6 % chord slot in front of the surface
                const tol = (panel.camber || 0) * chord + 0.012 * chord + 0.002;
                assert.ok(distToAxis(edge(panel, sec, x0), joint) < tol, `${name}: hinge edge on axis (${sec})`);
                assert.ok(distToAxis(panel[sec].te, joint) > 0.15 * chord, `${name}: trailing edge off the axis (${sec})`);
            }
        }
    });

    test('positive deflection: flap kinds move the trailing edge up, rudders to the right', () => {
        for (const { name, part, joint, panel } of surfaceJoints()) {
            const te = teMid(panel);
            const moved = turn(te.toArray(), joint, jointAngle(joint, 1));
            const d = moved.clone().sub(te);
            if (part.kind === 'flap') {
                // up = the panel's up vector, which points upwards (y > 0) on every surface
                assert.ok(panel.up[1] > 0, `${name}: panel up points up`);
                assert.ok(d.dot(v3(panel.up)) * (joint.sign || 1) > 0, `${name}: TE moves ${joint.sign < 0 ? 'down (mirrored)' : 'up'}`);
                assert.ok(d.y * (joint.sign || 1) > 0, `${name}: TE y`);
            } else {
                assert.ok(d.x > 0, `${name}: rudder TE moves right`);
            }
        }
    });

    test('positive deflection of the options: spoilers out, gear down, mast up, gimbal up/right/right', () => {
        const d = describeBuild({ ailerons: 1, spoilers: 'wing', gear: true, drive: 'mast', gimbal: { axes: 3, source: 'rc' } });
        const part = (id) => d.parts.find((p) => p.id === id);
        const at = (joint, p, f) => turn(p, joint, jointAngle(joint, f));
        // spoiler: rear edge higher when extended
        const sp = part('spoilerR').joints[0];
        const spTe = sp.meshes[0].root.te;
        assert.ok(at(sp, spTe, 1).y > at(sp, spTe, -1).y + 0.01);
        assert.ok(Math.abs(at(sp, spTe, -1).y - spTe[1]) < 1e-9, 'retracted = flat');
        assert.equal(part('spoilerR').rest, -1);
        // gear: every wheel lower when extended, for every airframe style (glider: one centre wheel,
        // the others: nose leg plus two main legs folding inwards)
        for (const style of ['glider', 'motorglider', 'trainer', 'jet']) {
            const gear = describeBuild({ gear: true }, { style }).parts.find((p) => p.id === 'gear');
            assert.equal(gear.joints.length, style === 'glider' ? 1 : 3, style);
            assert.equal(gear.rest, 1);
            for (const j of gear.joints) {
                const hub = j.meshes[1].from;
                assert.ok(at(j, hub, 1).y < at(j, hub, -1).y - 0.01, `${style}: wheel down when extended`);
                assert.ok(Math.abs(at(j, hub, 1).y - hub[1]) < 1e-9, `${style}: extended = as modelled`);
                if (Math.abs(j.origin[0]) > 0.01) {
                    // main legs fold inwards, under the fuselage
                    assert.ok(Math.abs(at(j, hub, -1).x) < Math.abs(hub[0]) - 0.03, `${style}: main leg folds inwards`);
                }
            }
        }
        // mast: top higher when extended
        const mj = part('mast').joints[0];
        const top = [mj.origin[0], mj.origin[1] + 0.1, mj.origin[2]];
        assert.ok(at(mj, top, 1).y > at(mj, top, -1).y + 0.05);
        assert.equal(part('mast').rest, -1);
        // gimbal: the lens (in front of the joint) turns right for pan +, up for tilt +;
        // a point above the roll centre leans right for roll +
        const pan = part('gimbalpan').joints[0], tilt = part('gimbaltilt').joints[0], roll = part('gimbalroll').joints[0];
        const ahead = (j) => [j.origin[0], j.origin[1], j.origin[2] - 0.05];
        assert.ok(at(pan, ahead(pan), 1).x > 0.01);
        assert.ok(at(tilt, ahead(tilt), 1).y > tilt.origin[1] + 0.01);
        assert.ok(at(roll, [roll.origin[0], roll.origin[1] + 0.05, roll.origin[2]], 1).x > 0.01);
    });

    test('tricopter yaw servo tilts the rear motor to the right, rover steers right, boat rudder trailing edge right', () => {
        const tri = describePreset(preset(1)).parts.find((p) => p.id === 'tailTilt').joints[0];
        const above = [tri.origin[0], tri.origin[1] + 0.05, tri.origin[2]];
        assert.ok(turn(above, tri, jointAngle(tri, 1)).x > 0.01);
        const rear = describePreset(preset(1)).parts.find((p) => p.id === 'motor1');
        assert.equal(rear.attach, 'tailTilt');
        const steer = describePreset(preset(31)).parts.find((p) => p.id === 'steering');
        for (const j of steer.joints) {
            const front = [j.origin[0], j.origin[1], j.origin[2] - 0.05];
            assert.ok(turn(front, j, jointAngle(j, 1)).x > j.origin[0] + 0.01);
        }
        const rud = describePreset(preset(32)).parts.find((p) => p.id === 'rudder').joints[0];
        const te = v3(rud.meshes[0].root.te).add(v3(rud.meshes[0].tip.te)).multiplyScalar(0.5);
        assert.ok(turn(te.toArray(), rud, jointAngle(rud, 1)).x > 0.005);
    });
});
