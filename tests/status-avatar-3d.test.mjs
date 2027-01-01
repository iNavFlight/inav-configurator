#!/usr/bin/env node
/**
 * Status tab 3D view (tabs/setup.js, js/statusAvatar3d.js): the avatar of the mixer
 * tab for every preset in js/model.js and for a servo wizard build. It is centred on
 * its box, its farthest point lies at the requested radius, it has no number labels and
 * no free channels, and with the camera of the tab (distance 125, 15 degrees above,
 * fov 50) it stays inside the view for any attitude, in the 4:3 and 16:10 shape of
 * the canvas and in the low one of a 1366 x 768 screen.
 * Airplanes and flying wings instead (fitSpan): level, the span takes 90 % of the view
 * width, unless the height would pass 90 % of the view height; then the height takes 90 %.
 * It stops earlier at the lower edge of the view, or at 95 % of the way to the camera.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { loadMixerModel } from './helpers/mixerModel.mjs';
import { createStatusAvatar, fitSpan } from '../js/statusAvatar3d.js';
import { previewSource, previewDescription } from '../js/mixerPreviewModel.js';

const { PLATFORM, allPresets } = await loadMixerModel(import.meta.url, 'status-avatar-3d.test.mjs', 'status-avatar-');

// As tabs/setup.js
const CAMERA_DISTANCE = 125;
const AVATAR_RADIUS = 52;
const ELEVATION = 15 * Math.PI / 180;
const FORMATS = [[800, 600], [1280, 800], [1230, 643], [830, 293], [1700, 400]];

const wing = allPresets.find((p) => p.id === 35);
const avatarOf = (preset, { servoRules = [], wizard = null, size = AVATAR_RADIUS, sizeWithoutMount } = {}) => (
    createStatusAvatar({ preset, servoRules, motorRules: [], wizard, reversed: false }, size, sizeWithoutMount));

function camera(w, h) {
    const c = new THREE.PerspectiveCamera(50, w / h, 1, 10000);
    c.position.set(0, CAMERA_DISTANCE * Math.sin(ELEVATION), CAMERA_DISTANCE * Math.cos(ELEVATION));
    c.lookAt(0, 0, 0);
    c.updateMatrixWorld(true);
    return c;
}

// Largest |x| or |y| of all mesh points in normalised device coordinates
function ndcMax(object, cam) {
    object.updateMatrixWorld(true);
    let max = 0;
    object.traverse((o) => {
        if (!o.isMesh) return;
        const a = o.geometry.attributes.position;
        const step = Math.max(1, Math.floor(a.count / 300));
        for (let i = 0; i < a.count; i += step) {
            const p = o.localToWorld(new THREE.Vector3().fromBufferAttribute(a, i)).project(cam);
            max = Math.max(max, Math.abs(p.x), Math.abs(p.y));
        }
    });
    return max;
}

// The rotations of tabs/setup.js render3D: model x = -pitch, z = -roll, wrapper y = -yaw
function attitude(avatar, roll, pitch, yaw) {
    const wrapper = new THREE.Object3D();
    wrapper.add(avatar.object);
    avatar.object.rotation.set(-pitch * Math.PI / 180, 0, -roll * Math.PI / 180);
    wrapper.rotation.y = -yaw * Math.PI / 180;
    return wrapper;
}

const ATTITUDES = [];
for (const roll of [-90, -45, 0, 45, 90, 180]) {
    for (const pitch of [-90, -45, 0, 45, 90]) {
        for (const yaw of [0, 45, 90, 135]) ATTITUDES.push([roll, pitch, yaw]);
    }
}

// Distance of the farthest mesh point from the origin
function farthest(avatar) {
    avatar.object.updateMatrixWorld(true);
    let far = 0;
    avatar.object.traverse((o) => {
        if (!o.isMesh) return;
        const a = o.geometry.attributes.position;
        for (let i = 0; i < a.count; i++) far = Math.max(far, o.localToWorld(new THREE.Vector3().fromBufferAttribute(a, i)).length());
    });
    return far;
}

function check(avatar) {
    const centre = new THREE.Box3().setFromObject(avatar.object).getCenter(new THREE.Vector3());
    assert.ok(centre.length() < 0.01 * AVATAR_RADIUS, `centred (${centre.toArray()})`);
    const far = farthest(avatar);
    assert.ok(Math.abs(far - AVATAR_RADIUS) < 0.01 * AVATAR_RADIUS, `farthest point ${far}`);
    assert.equal(avatar.object.getObjectByName('labels').visible, false, 'no numbers');
    if (avatar.fixedWing) {
        checkSpan(avatar);
        return;
    }
    for (const [w, h] of FORMATS) {
        const cam = camera(w, h);
        for (const [roll, pitch, yaw] of ATTITUDES) {
            const wrapper = attitude(avatar, roll, pitch, yaw);
            const max = ndcMax(wrapper, cam);
            assert.ok(max < 1, `${w}x${h} roll ${roll} pitch ${pitch} yaw ${yaw}: ${max.toFixed(2)} outside the view`);
        }
    }
    avatar.dispose();
}

// Level and heading 0, measured on all mesh points: span 90 % of the width, or height 90 %
function checkSpan(avatar) {
    for (const [w, h] of FORMATS) {
        const cam = camera(w, h);
        fitSpan(avatar, cam);
        avatar.object.updateMatrixWorld(true);
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        avatar.object.traverse((o) => {
            if (!o.isMesh) return;
            const a = o.geometry.attributes.position;
            for (let i = 0; i < a.count; i++) {
                const p = o.localToWorld(new THREE.Vector3().fromBufferAttribute(a, i)).project(cam);
                x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
            }
        });
        const width = (x1 - x0) / 2, height = (y1 - y0) / 2;
        assert.ok(width < 0.91 && height < 0.91, `${w}x${h}: width ${width.toFixed(3)} height ${height.toFixed(3)}`);
        const fitted = avatar.object.scale.x;
        fitSpan(avatar, cam);
        assert.ok(Math.abs(avatar.object.scale.x / fitted - 1) < 0.005, `${w}x${h}: settled`);
        const reach = avatar.object.scale.x * avatar.radius / CAMERA_DISTANCE;
        assert.ok(reach < 0.951, `${w}x${h}: ${reach.toFixed(3)} of the way to the camera`);
        assert.ok(width > 0.885 || height > 0.885 || reach > 0.949 || y0 < -0.97, `${w}x${h}: width ${width.toFixed(3)} height ${height.toFixed(3)}, neither at 90 %`);
        assert.ok(x0 > -1 && x1 < 1 && y0 > -1 && y1 < 1, `${w}x${h}: level, inside the view`);
    }
    avatar.dispose();
}

describe('status tab avatar for every preset', () => {
    for (const preset of allPresets) {
        test(`${preset.id} ${preset.name}`, () => {
            check(avatarOf(preset));
        });
    }
});

describe('status tab avatar: what it shows', () => {
    test('servo wizard build on the FC: the build, as in the mixer tab', () => {
        const build = { ailerons: 2, flaps: 1, butterfly: true, tail: 'vtail', drive: 'mast', free: [{ name: 'X', channel: 9 }] };
        const avatar = avatarOf(wing, { wizard: { build, labels: {} } });
        assert.ok(avatar.object.getObjectByName('part:mast'));
        assert.equal(avatar.object.getObjectByName('part:free1'), undefined, 'no free channel');
        check(avatar);
    });

    test('fitSpan with a canvas of no usable shape (aspect 0, NaN, Infinity): scale unchanged, then fits again', () => {
        const avatar = avatarOf(wing);
        const cam = camera(800, 600);
        assert.ok(fitSpan(avatar, cam) > 0.88);
        const fitted = avatar.object.scale.x;
        for (const aspect of [0, NaN, Infinity, -1]) {
            cam.aspect = aspect;
            cam.updateProjectionMatrix();
            assert.equal(fitSpan(avatar, cam), null, `aspect ${aspect}`);
            assert.equal(avatar.object.scale.x, fitted, `aspect ${aspect}: scale kept`);
        }
        cam.aspect = 800 / 600;
        cam.updateProjectionMatrix();
        assert.ok(fitSpan(avatar, cam) > 0.88, 'fits again once the canvas has a shape');
        assert.ok(Math.abs(avatar.object.scale.x / fitted - 1) < 0.01);
        avatar.dispose();
    });

    test('free channels (servos on RC CH9 / CH10): numbered in the mixer tab, left out here', () => {
        const extra = [{ target: 4, input: 15, rate: 100 }, { target: 5, input: 16, rate: 100 }];
        const quad = allPresets.find((p) => p.id === 3);
        for (const [preset, servoRules] of [[wing, [...wing.servoMixer, ...extra]], [quad, extra]]) {
            const src = previewSource({ preset, loadedPresetId: preset.id, servoRules, motorRules: [], wizard: null });
            const free = previewDescription(src).parts.filter((p) => p.role === 'free');
            assert.deepEqual(free.map((p) => p.label), ['S4', 'S5'], `${preset.name}: mixer tab`);
            const avatar = avatarOf(preset, { servoRules });
            for (const p of free) assert.equal(avatar.object.getObjectByName(`part:${p.id}`), undefined, `${preset.name}: ${p.id}`);
            check(avatar);
        }
    });

    test('no preset (mixer not configured): none, the tab keeps its glTF model', () => {
        assert.equal(avatarOf(undefined), null);
    });
});

// Alignment tool (tabs/magnetometer.js): the large radius only for an airplane with a mount
// (view centred on the board); any other vehicle sits centred at the origin, the camera
// (about 135 away) stays well outside its box and the whole model stays in view.
describe('alignment tool avatar size', () => {
    // As tabs/magnetometer.js: AVATAR_RADIUS_ON_AIRFRAME, AVATAR_RADIUS, the camera
    const onAirframe = 252;
    const small = 42;
    const camPos = new THREE.Vector3(-95, 82, 50);

    for (const preset of allPresets) {
        test(`${preset.id} ${preset.name}`, () => {
            const avatar = avatarOf(preset, { size: onAirframe, sizeWithoutMount: small });
            assert.equal(!!avatar.mount, avatar.fixedWing, 'a mount only on airplanes');
            const radius = avatar.mount ? onAirframe : small;
            const far = farthest(avatar);
            assert.ok(Math.abs(far - radius) < 0.01 * radius, `farthest point ${far}`);
            if (avatar.mount) {
                avatar.dispose();
                return;
            }
            const box = new THREE.Box3().setFromObject(avatar.object, true);
            assert.ok(box.distanceToPoint(camPos) > 0.5 * camPos.length(), `camera ${box.distanceToPoint(camPos).toFixed(1)} from the box`);
            for (const [w, h] of FORMATS) {
                const cam = new THREE.PerspectiveCamera(50, w / h, 1, 10000);
                cam.position.copy(camPos);
                cam.lookAt(0, 0, 0);
                cam.updateMatrixWorld(true);
                const max = ndcMax(avatar.object, cam);
                assert.ok(max < 1, `${w}x${h}: ${max.toFixed(2)} outside the view`);
            }
            avatar.dispose();
        });
    }
});

// Alignment tool: the FC board sits on the airframe, never inside it. A finer grid of
// rays than the code's (21 x 21 against 5 x 5) over the board's patch (5 % of the radius to each
// side) finds no surface above the mount.
describe('FC board on top of every airplane', () => {
    function highestUnder(avatar, half, n) {
        const meshes = [];
        avatar.object.updateMatrixWorld(true);
        avatar.object.traverse((o) => { if (o.isMesh && o.name === 'mesh:airframe') meshes.push(o); });
        const ray = new THREE.Raycaster();
        let top = -Infinity;
        for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
                const x = avatar.mount.x + (i / (n - 1) * 2 - 1) * half;
                const z = avatar.mount.z + (j / (n - 1) * 2 - 1) * half;
                ray.set(new THREE.Vector3(x, 1e4, z), new THREE.Vector3(0, -1, 0));
                const hit = ray.intersectObjects(meshes, false)[0];
                if (hit) top = Math.max(top, hit.point.y);
            }
        }
        return top;
    }
    function checkBoard(avatar) {
        const top = highestUnder(avatar, 0.05 * AVATAR_RADIUS, 21);
        assert.ok(top <= avatar.mount.y + 0.01 * AVATAR_RADIUS, `surface ${top.toFixed(2)} above the mount ${avatar.mount.y.toFixed(2)}`);
        avatar.dispose();
    }

    for (const preset of allPresets.filter((p) => p.platform === PLATFORM.AIRPLANE)) {
        test(`${preset.id} ${preset.name}`, () => checkBoard(avatarOf(preset)));
    }
    test('a glider build of the servo wizard too', () => {
        checkBoard(avatarOf(wing, { wizard: { build: { ailerons: 2, flaps: 1, tail: 'conventional', drive: 'mast' }, labels: {} } }));
    });
});
