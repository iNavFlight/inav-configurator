#!/usr/bin/env node
/**
 * Servo wizard page, W4b follow-up: strong mark of the chosen surface and motion
 * arrows (js/vehicle3dScene.js setMarked / pulse / setMotionArrows), and the check
 * that "continue" only goes to identification after the boot with the provisional
 * mixer (js/servoWizardSession.js bootedSince / continuePage).
 * Directions by hand from the model frame (vehicle3dModel.js): +X right, +Y up, +Z aft;
 * flap +1 = trailing edge up, side +1 = trailing edge right, ext +1 = extended.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { describeBuild } from '../js/vehicle3dModel.js';
import { createVehicleModel, stepTowards, EASE_MS } from '../js/vehicle3dScene.js';
import { bootedSince, continuePage, BOOT_TOLERANCE_S } from '../js/servoWizardSession.js';

const build = { ailerons: 1, flaps: 1, butterfly: true, tail: 'conventional', drive: 'none', spoilers: 'wing' };
const make = () => createVehicleModel(describeBuild(build));
const shells = (model) => {
    const out = [];
    model.object.traverse((o) => { if (o.name.startsWith('mark:')) out.push(o); });
    return out;
};
const arrowDir = (model, id) => {
    const a = model.object.getObjectByName(`motion:${id}`);
    return a ? new THREE.Vector3(0, 1, 0).applyQuaternion(a.quaternion) : null;
};

describe('strong mark', () => {
    test('outline on every mesh of the marked part, none elsewhere', () => {
        const model = make();
        const meshes = model.parts.get('aileron1L').meshes.length;
        model.setMarked('aileron1L');
        assert.equal(shells(model).length, meshes);
        assert.ok(shells(model).every((s) => s.name === 'mark:aileron1L'));
        assert.deepEqual(model.marked, ['aileron1L']);
    });

    test('colour pulled towards the mark colour, back exactly when cleared', () => {
        const model = make();
        const mat = model.parts.get('aileron1L').materials.part;
        const before = mat.color.getHex();
        model.setMarked(['aileron1L'], { color: 0xffd400 });
        assert.notEqual(mat.color.getHex(), before);
        // pulse phase 0.5 = weakest, still not the plain colour (0.35 of the way at least)
        model.pulse(0.5);
        assert.notEqual(mat.color.getHex(), before);
        model.setMarked(null);
        assert.equal(mat.color.getHex(), before);
        assert.equal(shells(model).length, 0);
        assert.deepEqual(model.marked, []);
    });

    test('the outline does not change what a click picks', () => {
        const model = make();
        model.setMarked('aileron1L');
        assert.ok(shells(model).every((s) => {
            const hits = [];
            s.raycast(new THREE.Raycaster(), hits);
            return hits.length === 0;
        }));
    });

    test('a new mark replaces the old one', () => {
        const model = make();
        model.setMarked('aileron1L');
        model.setMarked('rudder');
        assert.ok(shells(model).every((s) => s.name === 'mark:rudder'));
    });
});

describe('motion arrows', () => {
    test('aileron +1 (trailing edge up): arrow points up', () => {
        const model = make();
        assert.deepEqual(model.setMotionArrows({ aileron1L: 1 }), ['aileron1L']);
        const d = arrowDir(model, 'aileron1L');
        assert.ok(d.y > 0.9, `y ${d.y}`);
    });

    test('aileron -1: arrow points down', () => {
        const model = make();
        model.setMotionArrows({ aileron1R: -1 });
        assert.ok(arrowDir(model, 'aileron1R').y < -0.9);
    });

    test('rudder +1 (trailing edge right): arrow points right', () => {
        const model = make();
        model.setMotionArrows({ rudder: 1 });
        assert.ok(arrowDir(model, 'rudder').x > 0.9);
    });

    test('spoiler extended: arrow points up', () => {
        const model = make();
        model.setMotionArrows({ spoilerL: 1 });
        assert.ok(arrowDir(model, 'spoilerL').y > 0.7);
    });

    test('no arrow for 0, unknown parts; replaced by the next call; drawn on top', () => {
        const model = make();
        assert.deepEqual(model.setMotionArrows({ elevator: 0, nothing: 1, flap1L: -1 }), ['flap1L']);
        model.setMotionArrows({ elevator: 1 });
        assert.equal(model.object.getObjectByName('motion:flap1L'), undefined);
        const arrow = model.object.getObjectByName('motion:elevator');
        arrow.traverse((o) => { if (o.isMesh) assert.equal(o.material.depthTest, false); });
        model.setMotionArrows(null);
        assert.deepEqual(model.arrows, []);
    });

    test('arrows as the configurator draws: blue outline #37a8db, white fill on top', () => {
        const model = make();
        model.setMotionArrows({ aileron1L: 1 });
        const meshes = [];
        model.object.getObjectByName('motion:aileron1L').traverse((o) => { if (o.isMesh) meshes.push(o); });
        assert.equal(meshes.length, 2);
        const [outline, fill] = meshes.sort((x, y) => x.renderOrder - y.renderOrder);
        assert.equal(outline.material.color.getHex(), 0x37a8db);
        assert.equal(fill.material.color.getHex(), 0xffffff);
        assert.ok(fill.renderOrder > outline.renderOrder, 'fill drawn over the outline');
        // the fill is the same arrow shrunk: inside the outline on every side
        outline.geometry.computeBoundingBox();
        fill.geometry.computeBoundingBox();
        const o = outline.geometry.boundingBox, f = fill.geometry.boundingBox;
        assert.ok(f.min.x > o.min.x && f.max.x < o.max.x && f.min.y > o.min.y && f.max.y < o.max.y);
    });

    test('a flat arrow turns about its axis to face the camera (updateLabels)', () => {
        const model = make();
        model.setMotionArrows({ rudder: 1 });
        const holder = model.object.getObjectByName('motion:rudder');
        const face = holder.getObjectByName('arrowFace');
        for (const pos of [[2, 1, 3], [-3, 0.5, -1], [0.2, 4, 0.1]]) {
            const cam = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
            cam.position.set(...pos);
            cam.lookAt(0, 0, 0);
            model.updateLabels(cam, 0, 0);
            face.updateMatrixWorld(true);
            const normal = new THREE.Vector3(0, 0, 1).transformDirection(face.matrixWorld);
            const axis = new THREE.Vector3(0, 1, 0).transformDirection(face.matrixWorld);
            const toCam = cam.position.clone().sub(face.getWorldPosition(new THREE.Vector3()));
            // the part of the camera direction across the arrow axis lies along the face normal
            const across = toCam.sub(axis.clone().multiplyScalar(toCam.dot(axis))).normalize();
            assert.ok(normal.dot(across) > 0.999, `${pos}: ${normal.dot(across)}`);
        }
    });

    test('arrows do not change the framing (not part of the model bounds)', () => {
        const model = make();
        const r = model.bounds().radius;
        model.setMotionArrows({ aileron1L: 1, rudder: 1 });
        assert.equal(model.bounds().radius, r);
    });
});

describe('continue only after the boot with the provisional mixer', () => {
    const saved = { uptime: 40, at: 1_000_000 };

    test('no boot: the on time grew with the clock -> not booted', () => {
        assert.equal(bootedSince(saved, { uptime: 40 + 60, at: saved.at + 60_000 }), false);
        // whole seconds on the FC: one second short is still "no boot"
        assert.equal(bootedSince(saved, { uptime: 40 + 59, at: saved.at + 60_000 }), false);
    });

    test('boot right after saving: on time about the time passed since -> booted', () => {
        assert.equal(bootedSince(saved, { uptime: 9, at: saved.at + 10_000 }), true);
    });

    test('boot long after saving, on time already beyond the old one -> booted', () => {
        // saved at 40 s, 600 s later the FC shows 300 s: it booted 300 s ago
        assert.equal(bootedSince(saved, { uptime: 300, at: saved.at + 600_000 }), true);
    });

    test('within the tolerance it stays "not booted"', () => {
        const passed = 20;
        const edge = saved.uptime + passed - BOOT_TOLERANCE_S; // now.uptime + tol == saved + passed
        assert.equal(bootedSince(saved, { uptime: edge, at: saved.at + passed * 1000 }), false);
        assert.equal(bootedSince(saved, { uptime: edge - 1, at: saved.at + passed * 1000 }), true);
    });

    test('unknown values or a clock running backwards: not booted', () => {
        assert.equal(bootedSince(null, { uptime: 1, at: 2 }), false);
        assert.equal(bootedSince({ uptime: null, at: 1 }, { uptime: 1, at: 99_999 }), false);
        assert.equal(bootedSince(saved, { uptime: null, at: saved.at + 10_000 }), false);
        assert.equal(bootedSince(saved, { uptime: 1, at: saved.at - 1000 }), false);
    });

    test('page: identification only with the provisional mixer on the FC and booted', () => {
        assert.equal(continuePage({ provisionalSaved: false, provisionalOnFc: false, booted: false }), 'safety');
        assert.equal(continuePage({ provisionalSaved: true, provisionalOnFc: true, booted: true }), 'safety');
        assert.equal(continuePage({ provisionalSaved: true, provisionalOnFc: true, booted: false }), 'reboot');
        assert.equal(continuePage({ provisionalSaved: true, provisionalOnFc: false, booted: true }), 'reboot');
    });
});

describe('surfaces move like a servo and stay', () => {
    test('full throw 0 -> 1 in EASE_MS, then it stays at the target', () => {
        let f = 0;
        const dt = 16;
        let frames = 0;
        while (f !== 1 && frames < 1000) { f = stepTowards(f, 1, dt); frames++; }
        assert.equal(f, 1);
        assert.equal(frames, Math.ceil(EASE_MS / dt));
        assert.equal(stepTowards(1, 1, dt), 1, 'no swinging back');
    });

    test('back towards a negative target, never past it', () => {
        assert.equal(stepTowards(0.5, -0.5, EASE_MS), -0.5);
        assert.ok(Math.abs(stepTowards(0.5, -0.5, EASE_MS / 2) - 0) < 1e-12);
    });
});
