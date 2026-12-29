#!/usr/bin/env node
/**
 * VTOL avatars (js/vehicle3dModel.js describeBuild / describePreset for build.vtol and the
 * presets 38-45 of js/model.js): tilt rotors and the quadplane on the trainer, tail sitters
 * on the flying wing or the X-wing, stood on their tail.
 *
 * Expected values are written by hand from the layouts in js/vtolMixer.js (motor order, sides,
 * spins, top / bottom) and the tilt servo convention there (+1 airplane = thrust to the nose,
 * 0 = 45 degrees, hover at -0.8 = vertical). Rotations use three.js's own axis-angle code
 * (tests/helpers/vehicle3d.mjs turn), not the module's.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { loadMixerModel } from './helpers/mixerModel.mjs';
import { turn, stubTexture } from './helpers/vehicle3d.mjs';
import { startBuild } from '../js/servoWizardGenerator.js';
import { describePreset, describeBuild, jointAngle, VEHICLE_COLORS } from '../js/vehicle3dModel.js';
import { createVehicleModel } from '../js/vehicle3dScene.js';

const { allPresets } = await loadMixerModel(import.meta.url, 'vehicle-3d-vtol.test.mjs', 'vehicle3d-vtol-');

const PRESET_OF = { tiltY3: 38, tiltQuad: 39, tail2: 40, tail3Top: 41, tail3Bottom: 42, tail4: 43, xwing: 44, quadPusher: 45 };
const build = (layout, motors = {}, dropped = []) => ({ ...startBuild(null, PRESET_OF[layout]), vtol: { layout, motors, dropped } });
const describe3d = (...args) => describeBuild(build(...args));
const motors = (d) => d.parts.filter((p) => p.role === 'motor');
const part = (d, id) => d.parts.find((p) => p.id === id);
const near = (a, b, eps = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < eps);
const unitOf = (v) => v.clone().normalize().toArray();
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
// centre of the motor body (the cylinder of material 'motor')
const motorBody = (p) => { const c = p.meshes.find((m) => m.material === 'motor'); return c.from.map((v, i) => (v + c.to[i]) / 2); };

/*
 * Motors in layout order: "<label> <place> <spin>".
 * Tilt rotor (model frame, hover): x l / r / 0, z f (ahead of the wing root) / b (behind).
 * Tail sitter (airplane attitude, before the pose): x l / r / 0, y t (above) / d (below) / 0.
 */
const TILT_LAYOUTS = {
    tiltY3: ['M1 lf cw', 'M2 rf ccw', 'M3 0b cw'],
    tiltQuad: ['M1 lf cw', 'M2 rf ccw', 'M3 lb ccw', 'M4 rb cw'],
    quadPusher: ['M1 lf cw', 'M2 rf ccw', 'M3 lb ccw', 'M4 rb cw', 'M5 0b cw'],
};
const SITTER_LAYOUTS = {
    tail2: ['M1 l0 cw', 'M2 r0 ccw'],
    tail3Top: ['M1 l0 cw', 'M2 r0 ccw', 'M3 0t cw'],
    tail3Bottom: ['M1 l0 cw', 'M2 r0 ccw', 'M3 0d cw'],
    tail4: ['M1 lt cw', 'M2 rt ccw', 'M3 ld ccw', 'M4 rd cw'],
    xwing: ['M1 lt cw', 'M2 rt ccw', 'M3 ld ccw', 'M4 rd cw'],
};
const xOf = (o) => (o[0] > 1e-6 ? 'r' : o[0] < -1e-6 ? 'l' : '0');
const tiltPlace = (p) => xOf(p.rotor.origin) + (p.rotor.origin[2] < 0 ? 'f' : 'b');
const sitterPlace = (p) => xOf(p.rotor.origin) + (p.rotor.origin[1] > 0.05 ? 't' : p.rotor.origin[1] < -0.05 ? 'd' : '0');
const listed = (d, place) => motors(d).map((p) => `${p.label} ${place(p)} ${p.spin}`);

// Thrust direction and propeller side of a motor on its tilt joint at deflection f
function tiltState(d, motorId) {
    const m = part(d, motorId);
    const joint = part(d, m.attach).joints[0];
    return (f) => {
        const deg = jointAngle(joint, f);
        const o = turn(m.rotor.origin, joint, deg);
        return { thrust: unitOf(turn(m.rotor.origin.map((v, i) => v + m.rotor.axis[i]), joint, deg).sub(o)),
            prop: unitOf(o.clone().sub(turn(joint.origin, joint, deg))) };
    };
}

const S = Math.SQRT1_2;
const STAND = (p) => turn(p, { origin: [0, 0, 0], axis: [1, 0, 0] }, 90);

describe('VTOL avatar: motors', () => {
    for (const [layout, expected] of Object.entries({ ...TILT_LAYOUTS, ...SITTER_LAYOUTS })) {
        test(`${layout}: motor parts are the layout's motors, numbered 1..n in layout order, spin coloured`, () => {
            const d = describe3d(layout);
            assert.deepEqual(listed(d, TILT_LAYOUTS[layout] ? tiltPlace : sitterPlace), expected);
            motors(d).forEach((p, i) => {
                assert.equal(p.motor, i + 1);
                assert.equal(p.id, `motor${i + 1}`);
                assert.equal(p.color, VEHICLE_COLORS[p.spin]);
            });
        });
    }

    test('spins come from the build', () => {
        assert.deepEqual(listed(describe3d('tiltQuad', { frontR: { spin: 'cw' }, rearL: { spin: 'cw' } }), tiltPlace),
            ['M1 lf cw', 'M2 rf cw', 'M3 lb cw', 'M4 rb cw']);
        assert.deepEqual(listed(describe3d('xwing', { topL: { spin: 'ccw' } }), sitterPlace), ['M1 lt ccw', 'M2 rt ccw', 'M3 ld ccw', 'M4 rd cw']);
    });

    test('tilt rotor and quadplane: the trainer, no tilt rotor drawn as a glider', () => {
        for (const layout of Object.keys(TILT_LAYOUTS)) {
            const d = describe3d(layout);
            assert.equal(d.style, 'trainer', layout);
            assert.equal(d.pose, undefined, layout);
        }
    });
});

describe('VTOL avatar: tilting motors', () => {
    const tilts = (d) => d.parts.filter((p) => p.role === 'motorTilt').map((p) => `${p.id} ${p.label}`);
    const attached = (d) => motors(d).map((p) => p.attach ?? '-');

    test('a tilt joint exactly for each tilting motor, the motor rides on it', () => {
        // conventional tail, two ailerons: S1-S4, the tilt servos follow in layout order
        let d = describe3d('tiltY3');
        assert.deepEqual(tilts(d), ['tilt_frontL S5', 'tilt_frontR S6']);
        assert.deepEqual(attached(d), ['tilt_frontL', 'tilt_frontR', '-']);
        d = describe3d('tiltY3', { rear: { tilt: 'forward' } });
        assert.deepEqual(tilts(d), ['tilt_frontL S5', 'tilt_frontR S6', 'tilt_rear S7']);
        assert.deepEqual(attached(d), ['tilt_frontL', 'tilt_frontR', 'tilt_rear']);
        d = describe3d('tiltQuad', { frontL: { tilt: 'none' }, frontR: { tilt: 'none' }, rearL: { tilt: 'forward' }, rearR: { tilt: 'forward' } });
        assert.deepEqual(tilts(d), ['tilt_rearL S5', 'tilt_rearR S6']);
        assert.deepEqual(attached(d), ['-', '-', 'tilt_rearL', 'tilt_rearR']);
        for (const layout of ['quadPusher', ...Object.keys(SITTER_LAYOUTS)]) {
            d = describe3d(layout);
            assert.deepEqual(tilts(d), [], layout);
            assert.ok(attached(d).every((a) => a === '-'), layout);
        }
    });

    test('tilt servo: +1 horizontal (90 deg), 0 at 45 deg, -0.8 vertical; at rest in the airplane position', () => {
        const t = part(describe3d('tiltY3'), 'tilt_frontL');
        const j = t.joints[0];
        assert.ok(Math.abs(jointAngle(j, 1) - 90) < 1e-9);
        assert.ok(Math.abs(jointAngle(j, 0) - 45) < 1e-9);
        assert.ok(Math.abs(jointAngle(j, -0.8)) < 1e-9);
        assert.equal(t.rest, 1);
        assert.equal(t.movable, true);
    });

    // [prop, tilt, thrust and propeller side at +1 (airplane)]
    const CASES = [
        ['tractor', 'forward', [0, 0, -1], [0, 0, -1]],
        ['tractor', 'backward', [0, 0, 1], [0, 0, 1]],
        ['pusher', 'backward', [0, 0, -1], [0, 0, 1]],
        ['pusher', 'forward', [0, 0, 1], [0, 0, -1]],
    ];
    for (const [prop, tilt, thrust, side] of CASES) {
        test(`${prop} tilting ${tilt}: up in hover, the propeller swings ${tilt}`, () => {
            const state = tiltState(describe3d('tiltY3', { frontL: { prop, tilt } }), 'motor1');
            const hover = state(-0.8);
            assert.ok(near(hover.thrust, [0, 1, 0]), `hover thrust ${hover.thrust}`);
            assert.ok(near(hover.prop, prop === 'pusher' ? [0, -1, 0] : [0, 1, 0]), `hover propeller ${hover.prop}`);
            const air = state(1);
            assert.ok(near(air.thrust, thrust), `airplane thrust ${air.thrust}`);
            assert.ok(near(air.prop, side), `airplane propeller ${air.prop}`);
            const mid = state(0);
            assert.ok(near(mid.thrust, [0, S, thrust[2] * S]), `45 deg ${mid.thrust}`);
        });
    }

    test('a motor that does not tilt points up; tractor propeller above the motor, pusher below', () => {
        for (const prop of ['tractor', 'pusher']) {
            const m = part(describe3d('tiltY3', { rear: { prop } }), 'motor3');
            assert.equal(m.attach, undefined);
            assert.ok(near(m.rotor.axis, [0, 1, 0]));
            const dy = m.rotor.origin[1] - motorBody(m)[1];
            assert.ok(prop === 'tractor' ? dy > 0 : dy < 0, `${prop}: propeller ${dy > 0 ? 'above' : 'below'} the motor`);
        }
    });

    test('quadplane: four lift motors up on two booms, motor 5 pushes at the tail end along the fuselage', () => {
        const d = describe3d('quadPusher');
        const [m1, m2, m3, m4, m5] = motors(d);
        [m1, m2, m3, m4].forEach((m) => assert.ok(near(m.rotor.axis, [0, 1, 0]), m.id));
        // a boom on each side: front and rear motor in line
        assert.ok(Math.abs(m1.rotor.origin[0] - m3.rotor.origin[0]) < 1e-9 && Math.abs(m2.rotor.origin[0] - m4.rotor.origin[0]) < 1e-9);
        assert.equal(d.airframe.filter((s) => s.type === 'cylinder' && s.material === 'carbon').length, 2);
        // no pylon behind the wing for the forward motor (tiltY3 has one for its rear motor)
        assert.equal(d.airframe.filter((s) => s.type === 'box').length, 0);
        assert.equal(describe3d('tiltY3').airframe.filter((s) => s.type === 'box').length, 1);
        assert.ok(near(m5.rotor.axis, [0, 0, -1]), 'thrust to the nose');
        assert.equal(m5.rotor.origin[0], 0);
        assert.ok(m5.rotor.origin[2] > motorBody(m5)[2], 'propeller behind the motor');
        assert.ok(m5.rotor.origin[2] > Math.max(...d.airframe.filter((s) => s.type === 'loft').flatMap((s) => s.stations.map((st) => st.z))),
            'behind the fuselage');
    });
});

describe('VTOL avatar: tail sitters', () => {
    test('stood on the tail: nose up, the trailing edge down; tractors at the leading edge', () => {
        for (const layout of Object.keys(SITTER_LAYOUTS)) {
            const d = describe3d(layout);
            assert.deepEqual(d.pose, { axis: [1, 0, 0], deg: 90 }, layout);
            const stations = d.airframe.filter((s) => s.type === 'loft').flatMap((s) => s.stations.map((st) => [st.x || 0, st.y, st.z]));
            const nose = stations.reduce((a, b) => (b[2] < a[2] ? b : a));
            assert.ok(STAND(nose).y > 0.25, `${layout}: nose up (${STAND(nose).y})`);
            assert.ok(stations.every((p) => STAND(p).y <= STAND(nose).y + 1e-9), `${layout}: the nose is the top of the body`);
            const hinges = d.parts.filter((p) => p.role === 'elevon').map((p) => STAND(p.joints[0].origin).y);
            for (const m of motors(d)) {
                assert.ok(near(m.rotor.axis, [0, 0, -1]), `${layout} ${m.id}: thrust to the nose`);
                assert.ok(m.rotor.origin[2] < motorBody(m)[2], `${layout} ${m.id}: propeller in front of the motor`);
                assert.ok(hinges.every((y) => STAND(m.rotor.origin).y > y), `${layout} ${m.id}: above the trailing edge`);
            }
        }
    });

    test('a pusher on a tail sitter sits at the trailing edge, propeller behind', () => {
        const m = part(describe3d('tail2', { left: { prop: 'pusher' } }), 'motor1');
        assert.ok(m.rotor.origin[2] > motorBody(m)[2]);
        assert.ok(near(m.rotor.axis, [0, 0, -1]));
        assert.ok(m.rotor.origin[2] > 0.1, 'behind the wing');
    });
});

describe('VTOL avatar: X-wing', () => {
    const panels = (d) => d.airframe.filter((s) => s.type === 'panel');
    // front view angle of a panel's leading edge, degrees above the horizontal
    const dihedralOf = (p) => {
        const v = sub(p.tip.le, p.root.le);
        return Math.atan2(v[1], Math.abs(v[0])) * 180 / Math.PI;
    };

    test('two wing pairs from the root, 18 degrees apart (+-9 about the wing plane), no fin', () => {
        const d = describe3d('xwing');
        assert.equal(d.style, 'xwing');
        const angles = [...new Set(panels(d).map((p) => Math.round(dihedralOf(p) * 1e6) / 1e6))].sort((a, b) => a - b);
        assert.deepEqual(angles, [-9, 9]);
        for (const side of [1, -1]) {
            const own = panels(d).filter((p) => Math.sign(p.tip.le[0]) === side);
            assert.ok(own.some((p) => dihedralOf(p) > 0) && own.some((p) => dihedralOf(p) < 0), `two panels on side ${side}`);
        }
        // a fin stands on the centre line: up vector across the span
        assert.ok(panels(d).every((p) => Math.abs(p.up[1]) > 0.9), 'no fin');
        assert.ok(!d.parts.some((p) => p.role === 'rudder'));
        // Mini Drak: 1.0 m span
        const span = 2 * Math.max(...panels(d).map((p) => Math.abs(p.tip.le[0])));
        assert.ok(Math.abs(span - 1) < 0.02, `span ${span}`);
    });

    test('one motor nacelle in front of each panel; upper and lower propellers do not overlap', () => {
        const d = describe3d('xwing');
        const le = Math.min(...panels(d).flatMap((p) => [p.root.le[2], p.tip.le[2]]));
        const [topL, topR, bottomL, bottomR] = motors(d);
        motors(d).forEach((m) => assert.ok(m.rotor.origin[2] < le, `${m.id} ahead of the leading edge`));
        for (const [a, b] of [[topL, bottomL], [topR, bottomR]]) {
            const gap = Math.hypot(a.rotor.origin[0] - b.rotor.origin[0], a.rotor.origin[1] - b.rotor.origin[1]);
            assert.ok(gap > a.rotor.r + b.rotor.r, `${a.id} / ${b.id}: ${gap} apart`);
        }
    });

    test('a trailing edge surface per panel only where the build has it; +1 lifts the trailing edge', () => {
        const elevons = (dropped) => describe3d('xwing', {}, dropped).parts.filter((p) => p.role === 'elevon').map((p) => `${p.id} ${p.label}`);
        assert.deepEqual(elevons([]), ['elevon_topL S1', 'elevon_topR S2', 'elevon_bottomL S3', 'elevon_bottomR S4']);
        assert.deepEqual(elevons(['elevon_topL', 'elevon_bottomR']), ['elevon_topR S1', 'elevon_bottomL S2']);
        assert.deepEqual(elevons(['elevon_topL', 'elevon_topR', 'elevon_bottomL', 'elevon_bottomR']), []);
        const d = describe3d('xwing');
        for (const id of ['elevon_topL', 'elevon_topR', 'elevon_bottomL', 'elevon_bottomR']) {
            const j = part(d, id).joints[0];
            assert.ok(id.includes('top') ? j.origin[1] > 0 : j.origin[1] < 0, `${id} on its pair`);
            const te = j.meshes[0].root.te;
            assert.ok(turn(te, j, jointAngle(j, 1)).y > te[1], `${id}: +1 trailing edge up`);
        }
        // without surfaces the four panels stay, uncut
        assert.equal(panels(describe3d('xwing', {}, ['elevon_topL', 'elevon_topR', 'elevon_bottomL', 'elevon_bottomR'])).length, 4);
    });

    test('tail4 sheds the elevons it does without (4 motors)', () => {
        const ids = (dropped) => describe3d('tail4', {}, dropped).parts.filter((p) => p.role === 'elevon').map((p) => p.id);
        assert.deepEqual(ids([]), ['elevon1L', 'elevon1R']);
        assert.deepEqual(ids(['elevon1R']), ['elevon1L']);
    });
});

describe('VTOL avatar: presets', () => {
    for (const [layout, id] of Object.entries(PRESET_OF)) {
        test(`${id} ${layout}: the default build of the preset`, () => {
            const preset = allPresets.find((p) => p.id === id);
            assert.equal(preset.vtol, layout);
            const d = describePreset(preset);
            assert.equal(d.generic, false);
            assert.deepEqual(JSON.parse(JSON.stringify(d)), JSON.parse(JSON.stringify(describeBuild(startBuild(null, id)))));
            assert.equal(motors(d).length, (TILT_LAYOUTS[layout] || SITTER_LAYOUTS[layout]).length);
        });
    }

    // the motor reorder may have swapped the FC's rules: numbers only for the wizard's own build
    test('with the FC rules no motor numbers', () => {
        const preset = allPresets.find((p) => p.id === 38);
        assert.deepEqual(motors(describePreset(preset)).map((p) => p.label), ['M1', 'M2', 'M3']);
        const d = describePreset(preset, { motorMixer: [{ throttle: 1, roll: 0, pitch: 0, yaw: 0 }] });
        assert.deepEqual(motors(d).map((p) => p.label), [null, null, null]);
    });
});

describe('VTOL avatar: scene', () => {
    const worldBox = (model, id) => {
        model.object.updateMatrixWorld(true);
        const box = new THREE.Box3();
        model.parts.get(id).meshes.forEach((m) => box.expandByObject(m));
        return box;
    };

    test('the pose stands the model up; motion arrows sit on their surface', () => {
        const d = describePreset(allPresets.find((p) => p.id === 44));
        const model = createVehicleModel(d, { labelTexture: stubTexture });
        const hub = model.parts.get('motor1').group.localToWorld(new THREE.Vector3(...d.parts.find((p) => p.id === 'motor1').rotor.origin));
        const elevon = worldBox(model, 'elevon_topR').getCenter(new THREE.Vector3());
        assert.ok(hub.y > worldBox(model, 'elevon_topR').max.y + 0.2, `propeller above the trailing edge (${hub.y} / ${elevon.y})`);
        const box = new THREE.Box3().setFromObject(model.object.getObjectByName('content'));
        assert.ok(box.max.y > 0.25 && box.min.y > -0.35, `stands: y ${box.min.y}..${box.max.y}`);
        assert.deepEqual(model.setMotionArrows({ elevon_topR: 1 }), ['elevon_topR']);
        const arrow = model.object.getObjectByName('motion:elevon_topR');
        const at = arrow.getWorldPosition(new THREE.Vector3());
        assert.ok(at.distanceTo(elevon) < 0.05, `arrow ${at.toArray()} at the elevon ${elevon.toArray()}`);
        model.dispose();
    });
});
