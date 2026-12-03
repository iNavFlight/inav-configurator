#!/usr/bin/env node
/**
 * Views of the 3D models (js/vehicle3dScene.js) for every model of the W4a
 * preview (31 presets and the wizard builds): frame() fills the view in the
 * target formats 4:3 and 16:10, for the standard view and the top view, and
 * after updateLabels() no two label rectangles overlap.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import * as THREE from 'three';
import { makeHarness } from './helpers/harness.mjs';
import { describePreset, describeBuild } from '../js/vehicle3dModel.js';
import { createVehicleModel, declutterLabels } from '../js/vehicle3dScene.js';

const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'vehicle-3d-views.test.mjs', 'vehicle3d-views-');
const fileUrl = (rel) => pathToFileURL(join(repoRoot, rel)).href;
const motorMixRuleUrl = rewriteAndWrite('js/motorMixRule.js', [
    [/from '\.\/helpers'/, `from '${fileUrl('js/helpers.js')}'`, 'helpers import'],
], 'motorMixRule');
const modelUrl = rewriteAndWrite('js/model.js', [
    [/from '\.\/motorMixRule'/, `from '${motorMixRuleUrl}'`, 'motorMixRule import'],
    [/from '\.\/servoMixRule'/, `from '${fileUrl('js/servoMixRule.js')}'`, 'servoMixRule import'],
], 'model');
const { mixer } = await import(modelUrl);
const allPresets = mixer.getLegacyList().concat(mixer.getList().filter((p) => !p.legacy));

// The builds of the preview page (glider-preset/w4/preview/preview.js)
const BUILDS = {
    glider4: [{ ailerons: 1, flaps: 1, butterfly: true, tail: 'vtail', drive: 'none' }],
    glider6mast: [{ ailerons: 2, flaps: 1, butterfly: true, tail: 'conventional', drive: 'mast' }],
    motorglider: [{ ailerons: 1, flaps: 0, tail: 'conventional', drive: 'nose' }],
    jet: [{ ailerons: 1, flaps: 1, butterfly: false, tail: 'conventional', drive: 'none', gear: true,
        gimbal: { axes: 3, source: 'headtracker' } }, { style: 'jet' }],
    ventus: [{ ailerons: 3, flaps: 1, butterfly: true, spoilers: 'wing', tail: 'conventional', drive: 'edf' }],
    full: [{ ailerons: 2, flaps: 2, spoilers: 'center', tail: 'vtail', drive: 'mast', gear: true,
        gimbal: { axes: 2, source: 'rc' }, free: ['Licht', 'Schlepp'] }],
};
const MODELS = allPresets.map((p) => [p.name, () => describePreset(p)])
    .concat(Object.entries(BUILDS).map(([k, [b, o]]) => [`build ${k}`, () => describeBuild(b, o)]));
const FORMATS = [[800, 600], [1280, 800]];
const stubTexture = () => new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);

// Extent of all meshes in normalised device coordinates
function ndcExtent(model, camera) {
    camera.updateMatrixWorld(true);
    model.object.updateMatrixWorld(true);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    model.object.getObjectByName('content').traverse((o) => {
        if (!o.isMesh) return;
        const a = o.geometry.attributes.position;
        for (let i = 0; i < a.count; i++) {
            const p = o.localToWorld(new THREE.Vector3().fromBufferAttribute(a, i)).project(camera);
            x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
        }
    });
    return { x0, x1, y0, y1 };
}

const overlaps = (rects) => {
    const out = [];
    for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i], b = rects[j];
            if (Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2) out.push(`${a.id}/${b.id}`);
        }
    }
    return out;
};

describe('vehicle 3D views', () => {
    test('declutterLabels: separates overlapping rectangles and keeps them in the view', () => {
        const items = [0, 1, 2, 3].map((i) => ({ id: `l${i}`, ax: 100 + i, ay: 50, w: 40, h: 20 }));
        declutterLabels(items, 300, 200, 0);
        assert.deepEqual(overlaps(items), []);
        items.forEach((it) => assert.ok(it.x >= 20 && it.x <= 280 && it.y >= 10 && it.y <= 190, `${it.id} inside`));
        // labels that do not touch stay on their anchor
        const free = [{ ax: 50, ay: 50, w: 40, h: 20 }, { ax: 200, ay: 150, w: 40, h: 20 }];
        declutterLabels(free, 300, 200, 2);
        assert.deepEqual(free.map((f) => [f.x, f.y]), [[50, 50], [200, 150]]);
    });

    for (const [name, describe3d] of MODELS) {
        test(`${name}: fills 4:3 and 16:10 in standard and top view, labels do not overlap`, () => {
            const model = createVehicleModel(describe3d(), { labelTexture: stubTexture });
            for (const [w, h] of FORMATS) {
                const camera = new THREE.PerspectiveCamera(40, w / h, 0.01, 100);
                for (const view of ['default', 'top']) {
                    model.frame(camera, view);
                    const e = ndcExtent(model, camera);
                    const fill = Math.max((e.x1 - e.x0) / 2, (e.y1 - e.y0) / 2);
                    assert.ok(e.x0 >= -1 && e.x1 <= 1 && e.y0 >= -1 && e.y1 <= 1, `${w}x${h} ${view}: inside the view`);
                    assert.ok(fill >= 0.7, `${w}x${h} ${view}: fill ${fill.toFixed(2)}`);
                    const rects = model.updateLabels(camera, w, h);
                    assert.deepEqual(overlaps(rects), [], `${w}x${h} ${view}: label overlap`);
                    rects.forEach((r) => assert.ok(r.x - r.w / 2 >= -0.01 && r.x + r.w / 2 <= w + 0.01
                        && r.y - r.h / 2 >= -0.01 && r.y + r.h / 2 <= h + 0.01, `${r.id} inside the canvas`));
                }
            }
        });
    }

    test('labels: 20 px high on any canvas, sprite follows the decluttered rectangle', () => {
        const model = createVehicleModel(describeBuild(BUILDS.full[0]), { labelTexture: stubTexture });
        for (const [w, h] of FORMATS) {
            const camera = new THREE.PerspectiveCamera(40, w / h, 0.01, 100);
            model.frame(camera);
            const rects = model.updateLabels(camera, w, h);
            for (const r of rects) {
                const s = model.object.getObjectByName(`label:${r.id}`);
                // projected sprite height: scale.y x P11 (sizeAttenuation off) in NDC -> pixels
                const px = s.scale.y * camera.projectionMatrix.elements[5] * h / 2;
                assert.ok(Math.abs(px - r.h) < 1e-6 && Math.abs(r.h - 20) < 1e-9, `${r.id}: ${px} px`);
                const p = model.object.localToWorld(s.position.clone()).project(camera);
                assert.ok(Math.abs((p.x + 1) / 2 * w - r.x) < 0.01 && Math.abs((1 - p.y) / 2 * h - r.y) < 0.01, `${r.id} placed`);
            }
            const leaders = model.object.getObjectByName('leaders');
            const moved = rects.filter((r) => Math.abs(r.x - r.ax) > r.w / 2 + 2 || Math.abs(r.y - r.ay) > r.h / 2 + 2).length;
            assert.ok(moved > 0, 'this build needs decluttering');
            assert.equal(leaders.geometry.attributes.position.count, 2 * moved, 'one leader line per moved label');
            // the highlighted part's label grows by 35 %
            model.setHighlight('rudder');
            const big = model.updateLabels(camera, w, h).find((r) => r.id === 'vtailL' || r.id === 'rudder');
            model.setHighlight('vtailL');
            const hl = model.updateLabels(camera, w, h).find((r) => r.id === 'vtailL');
            assert.ok(Math.abs(hl.h - 27) < 1e-9 && Math.abs(hl.w - 54) < 1e-9, `highlighted label ${hl.w}x${hl.h}`);
            assert.ok(big, 'label found');
            model.clearHighlight();
        }
    });

    test("frame(camera, 'top'): straight from above, nose up on the screen", () => {
        const model = createVehicleModel(describeBuild(BUILDS.glider4[0]), { labels: false });
        const camera = new THREE.PerspectiveCamera(40, 4 / 3, 0.01, 100);
        const target = model.frame(camera, 'top');
        const off = camera.position.clone().sub(target);
        assert.ok(off.y > 0 && Math.hypot(off.x, off.z) < 1e-6 * off.y, 'camera above the target');
        camera.updateMatrixWorld(true);
        const nose = new THREE.Vector3(0, 0, -0.5).project(camera), tail = new THREE.Vector3(0, 0, 0.9).project(camera);
        assert.ok(nose.y > tail.y, 'nose above tail on screen');
        const right = new THREE.Vector3(1, 0, 0).project(camera), left = new THREE.Vector3(-1, 0, 0).project(camera);
        assert.ok(right.x > left.x, 'right wing on the right');
        // the named default equals the description's view direction
        const target2 = model.frame(camera, 'default');
        const dir = camera.position.clone().sub(target2).normalize();
        const want = new THREE.Vector3(...model.description.view).normalize();
        assert.ok(dir.angleTo(want) < 0.05, 'default = description view');
    });
});
