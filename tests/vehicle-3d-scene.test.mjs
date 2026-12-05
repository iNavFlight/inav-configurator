#!/usr/bin/env node
/**
 * Tests for the three.js scene of the procedural vehicles (js/vehicle3dScene.js),
 * without a WebGL renderer: scene graph and part names, deflection turns the
 * hinged meshes about the hinge axis by the expected angle, highlight, labels,
 * picking a part by screen position, motor direction arrows.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { describeBuild, describePreset } from '../js/vehicle3dModel.js';
import { createVehicleModel } from '../js/vehicle3dScene.js';

// Labels need a canvas in the browser; in Node a 1x1 texture stands in.
const stubTexture = () => new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
const quadX = { id: 3, name: 'Quad X', platform: 0, servoMixer: [], motorMixer: [
    { throttle: 1, roll: -1, pitch: 1, yaw: -1 }, { throttle: 1, roll: -1, pitch: -1, yaw: 1 },
    { throttle: 1, roll: 1, pitch: 1, yaw: 1 }, { throttle: 1, roll: 1, pitch: -1, yaw: -1 }] };

const worldOf = (obj, local) => obj.localToWorld(local.clone());

// Mean of all vertex positions of the part's meshes, in world coordinates
function centroid(model, id, meshIndex) {
    model.object.updateMatrixWorld(true);
    const sum = new THREE.Vector3();
    let n = 0;
    const meshes = model.parts.get(id).meshes;
    (meshIndex === undefined ? meshes : [meshes[meshIndex]]).forEach((m) => {
        const a = m.geometry.attributes.position;
        for (let i = 0; i < a.count; i++) { sum.add(worldOf(m, new THREE.Vector3().fromBufferAttribute(a, i))); n++; }
    });
    return sum.multiplyScalar(1 / n);
}

describe('vehicle 3D scene', () => {
    const build = { ailerons: 2, flaps: 1, tail: 'conventional', drive: 'mast', gear: true, gimbal: { axes: 3 }, free: ['Licht'] };

    test('scene graph: root, content, labels, one group per part, one pivot per joint, meshes tagged with the part id', () => {
        const d = describeBuild(build);
        const model = createVehicleModel(d, { labelTexture: stubTexture });
        assert.equal(model.object.name, 'vehicle');
        assert.ok(model.object.getObjectByName('content'));
        for (const p of d.parts) {
            assert.ok(model.object.getObjectByName(`part:${p.id}`), p.id);
            p.joints.forEach((_, i) => assert.ok(model.object.getObjectByName(`joint:${p.id}:${i}`), `${p.id} joint ${i}`));
            const meshes = model.parts.get(p.id).meshes;
            assert.ok(meshes.length > 0, `${p.id} has meshes`);
            assert.ok(meshes.every((m) => m.userData.partId === p.id));
        }
        assert.deepEqual(model.partIds(), d.parts.map((p) => p.id));
        // motor on the mast rides on the mast joint
        let o = model.object.getObjectByName('part:motor1');
        let onMast = false;
        while (o) { if (o.name === 'joint:mast:0') onMast = true; o = o.parent; }
        assert.ok(onMast, 'motor1 hangs below the mast joint');
        // nested gimbal
        assert.ok(model.object.getObjectByName('joint:gimbalpan:0').getObjectByName('joint:gimbaltilt:0'));
    });

    test('elevator +1 turns 20 degrees about its hinge axis and lifts the trailing edge; rudder +1 swings it right', () => {
        const d = describeBuild(build);
        const model = createVehicleModel(d, { labelTexture: stubTexture });
        const elev = d.parts.find((p) => p.id === 'elevator');
        const before = centroid(model, 'elevator');
        assert.equal(model.setDeflection('elevator', 1), true);
        const pivot = model.object.getObjectByName('joint:elevator:0');
        const expected = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...elev.joints[0].axis), THREE.MathUtils.degToRad(20));
        assert.ok(pivot.quaternion.angleTo(expected) < 1e-6, 'pivot rotation = axis x 20 deg');
        const after = centroid(model, 'elevator');
        assert.ok(after.y > before.y + 0.002, `trailing edge up: ${before.y} -> ${after.y}`);
        // hinge points do not move
        const j = elev.joints[0];
        const hinge = new THREE.Vector3(...j.origin);
        const inner = pivot.children[0];
        model.object.updateMatrixWorld(true);
        assert.ok(worldOf(inner, hinge).distanceTo(hinge) < 1e-9);

        const r0 = centroid(model, 'rudder');
        model.setDeflection('rudder', 1);
        const r1 = centroid(model, 'rudder');
        assert.ok(r1.x > r0.x + 0.002, 'rudder TE right');
        assert.ok(Math.abs(r1.y - r0.y) < 0.002, 'rudder turns about a near vertical axis');

        assert.equal(model.getDeflection('rudder'), 1);
        model.setDeflection('rudder', 5);
        assert.equal(model.getDeflection('rudder'), 1, 'clamped');
        assert.equal(model.setDeflection('motor1', 1), false, 'static part');
        model.resetDeflections();
        assert.equal(model.getDeflection('rudder'), 0);
        assert.equal(model.getDeflection('gear'), 1, 'gear rests extended');
        assert.equal(model.getDeflection('mast'), -1, 'mast rests retracted');
    });

    test('highlight sets the emissive colour of exactly the chosen part', () => {
        const model = createVehicleModel(describeBuild(build), { labelTexture: stubTexture });
        const emissive = (id) => model.parts.get(id).meshes[0].material.emissive.getHex();
        assert.equal(emissive('aileron1L'), 0);
        model.setHighlight('aileron1L');
        assert.notEqual(emissive('aileron1L'), 0);
        assert.equal(emissive('aileron1R'), 0);
        model.setHighlight(['aileron1R', 'rudder']);
        assert.equal(emissive('aileron1L'), 0);
        assert.notEqual(emissive('rudder'), 0);
        model.clearHighlight();
        assert.equal(emissive('rudder'), 0);
        assert.deepEqual(model.highlighted, []);
    });

    test('labels: one sprite per labelled part, toggle, replace text', () => {
        const d = describeBuild(build);
        const model = createVehicleModel(d, { labelTexture: stubTexture });
        const layer = model.object.getObjectByName('labels');
        const sprites = () => layer.children.filter((o) => o.isSprite);
        assert.equal(sprites().length, d.parts.filter((p) => p.label).length);
        assert.ok(layer.getObjectByName('label:aileron1L'));
        model.setLabelsVisible(false);
        assert.equal(layer.visible, false);
        model.setLabel('aileron1L', 'S9');
        assert.equal(model.getLabel('aileron1L'), 'S9');
        model.setLabel('aileron1L', null);
        assert.equal(layer.getObjectByName('label:aileron1L'), undefined);
        // without a DOM and without a texture factory: no sprites, no error
        const bare = createVehicleModel(d);
        assert.equal(bare.object.getObjectByName('labels').children.filter((o) => o.isSprite).length, 0);
    });

    test('pick: the part under a screen position, null for empty space', () => {
        const d = describeBuild(build);
        const model = createVehicleModel(d, { labelTexture: stubTexture, labels: false });
        const camera = new THREE.PerspectiveCamera(40, 1.5, 0.01, 100);
        model.frame(camera, [0, 1, 0.0001]); // straight from above
        camera.updateMatrixWorld(true);
        for (const id of ['aileron2R', 'aileron1L', 'flap1L', 'elevator']) {
            // the elevator has one mesh per half; aim at the right half
            const ndc = centroid(model, id, id === 'elevator' ? 1 : undefined).project(camera);
            assert.equal(model.pick({ x: ndc.x, y: ndc.y }, camera), id, id);
        }
        // the fuselage is airframe: no part
        const nose = new THREE.Vector3(0, 0.05, -0.3).project(camera);
        assert.equal(model.pick({ x: nose.x, y: nose.y }, camera), null);
        assert.equal(model.pick({ x: 0.99, y: 0.99 }, camera), null);
    });

    test('frame: the whole model is inside the view', () => {
        const model = createVehicleModel(describeBuild(build), { labels: false });
        const camera = new THREE.PerspectiveCamera(40, 1.5, 0.01, 100);
        model.frame(camera);
        camera.updateMatrixWorld(true);
        model.object.updateMatrixWorld(true);
        let max = 0;
        model.object.traverse((o) => {
            if (!o.isMesh) return;
            const a = o.geometry.attributes.position;
            for (let i = 0; i < a.count; i++) {
                const p = worldOf(o, new THREE.Vector3().fromBufferAttribute(a, i)).project(camera);
                max = Math.max(max, Math.abs(p.x), Math.abs(p.y));
            }
        });
        assert.ok(max <= 1 && max > 0.7, `largest NDC ${max}`);
    });

    test('motors: direction arrows mirrored for clockwise, props spin about the thrust axis', () => {
        const model = createVehicleModel(describePreset(quadX), { labelTexture: stubTexture });
        const arrows = [];
        model.object.traverse((o) => { if (o.name === 'spinArrow') arrows.push(o); });
        assert.equal(arrows.length, 4);
        // M1 rear right: yaw -1 = clockwise -> mirrored arrow
        assert.equal(model.parts.get('motor1').arrow.children[0].scale.x, -1);
        assert.equal(model.parts.get('motor2').arrow.children[0].scale.x, 1);
        model.setSpinArrowsVisible(false);
        assert.ok(arrows.every((a) => !a.visible));
        model.spinProps(0.5);
        const q1 = model.parts.get('motor1').rotor.quaternion, q2 = model.parts.get('motor2').rotor.quaternion;
        const up = new THREE.Vector3(0, 1, 0);
        assert.ok(q1.angleTo(new THREE.Quaternion().setFromAxisAngle(up, -0.5)) < 1e-6, 'cw turns negative about +y');
        assert.ok(q2.angleTo(new THREE.Quaternion().setFromAxisAngle(up, 0.5)) < 1e-6, 'ccw turns positive about +y');
    });

    test('every geometry is finite and dispose() detaches the model', () => {
        const d = describeBuild(build, { style: 'jet' });
        const model = createVehicleModel(d, { labelTexture: stubTexture });
        model.object.traverse((o) => {
            if (!o.geometry) return;
            assert.ok(o.geometry.attributes.position.array.every(Number.isFinite), o.name);
        });
        const scene = new THREE.Scene();
        scene.add(model.object);
        model.dispose();
        assert.equal(model.object.parent, null);
    });
});
