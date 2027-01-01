'use strict';

/*
 * Status tab and alignment tool (js/fcAvatar3d.js): the same 3D avatar as the mixer
 * tab preview (js/mixerPreview3d.js), turned by the attitude on the status tab.
 * What to show comes from js/mixerPreviewModel.js, with the preset applied on the
 * FC and the FC's own mixer rules, or the servo wizard build while the FC has
 * exactly the rules the wizard wrote. No numbers on the surfaces: the tab shows
 * the attitude, the numbers belong to the mixer tab. For the same reason no free
 * channels, which only their labels tell apart.
 *
 *   const avatar = createStatusAvatar({ preset, servoRules, motorRules, wizard, reversed }, size, sizeWithoutMount);
 *   if (!avatar) -> keep the glTF model
 *   modelWrapper.add(avatar.object); ... avatar.dispose();
 *
 * avatar.object is centred on the model and scaled so its bounding sphere has the
 * radius size (scene units), so it can turn about its centre without leaving the view.
 * avatar.mount: where an FC sits on top of it (airplanes, same frame as object), or null.
 * sizeWithoutMount: the radius if there is no mount (default size).
 * avatar.fixedWing: airplane or flying wing; fitSpan(avatar, camera) scales those so the
 * span fills 90 % of the view width (level, heading 0; the tips may leave the view in a
 * steep bank).
 */

import * as THREE from 'three';
import { createVehicleModel } from './vehicle3dScene.js';
import { previewSource, previewDescription } from './mixerPreviewModel.js';

function createStatusAvatar({ preset, servoRules, motorRules, wizard, reversed }, size, sizeWithoutMount = size) {
    if (!preset) return null;
    const description = previewDescription(previewSource({ preset, loadedPresetId: preset.id, servoRules, motorRules, wizard, reversed }));
    description.parts = description.parts.filter((p) => p.role !== 'free');
    // the attitude turns it: a tail sitter's airplane profile has the airplane's, so it does not stand
    delete description.pose;
    const model = createVehicleModel(description, { labels: false });
    model.resetDeflections();
    const sphere = tightSphere(model.object, model.bounds());
    model.object.position.copy(sphere.center).negate();
    const object = new THREE.Group();
    object.name = 'statusAvatar';
    object.add(model.object);
    object.scale.setScalar((description.mount ? size : sizeWithoutMount) / sphere.radius);
    return {
        object,
        fixedWing: description.type === 'airplane' || description.type === 'flyingWing',
        points: framePoints(object, model.object),
        radius: sphere.radius,
        mount: mountPoint(object, model.object, description.mount),
        dispose() {
            model.dispose();
            object.removeFromParent();
        },
    };
}

// Calls visit(v) for every mesh vertex under root, v in the frame of the object `frame` (v is reused)
function eachVertex(root, frame, visit) {
    frame.updateMatrixWorld(true);
    const toFrame = frame.matrixWorld.clone().invert();
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();
    root.traverse((o) => {
        if (!o.isMesh) return;
        m.multiplyMatrices(toFrame, o.matrixWorld);
        const pos = o.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) visit(v.fromBufferAttribute(pos, i).applyMatrix4(m));
    });
}

/*
 * The box sphere (half the diagonal) is loose for an airplane: the corners of its box
 * are empty. Same centre, radius = the farthest vertex, so the model fills the view and
 * still stays inside the sphere whichever way it turns.
 */
function tightSphere(modelObject, boxSphere) {
    let r2 = 0;
    eachVertex(modelObject, modelObject, (v) => { r2 = Math.max(r2, v.distanceToSquared(boxSphere.center)); });
    return new THREE.Sphere(boxSphere.center.clone(), Math.sqrt(r2));
}

// At most this many model vertices are kept for fitSpan
const FIT_POINTS = 4000;

// Vertices of the model in the frame of object at scale 1 (x, y, z flat), every few
function framePoints(object, modelObject) {
    const all = [];
    eachVertex(modelObject, object, (v) => all.push([v.x, v.y, v.z]));
    const step = Math.max(1, Math.ceil(all.length / FIT_POINTS));
    return new Float32Array(all.filter((_, n) => n % step === 0).flat());
}

// Width, height and lower edge (NDC: the view is 2 wide and high, its lower edge -1) of the
// points at scale s, level and heading 0
function viewExtent(points, s, camera) {
    const v = new THREE.Vector3();
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < points.length; i += 3) {
        v.set(points[i] * s, points[i + 1] * s, points[i + 2] * s).project(camera);
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
    }
    return { width: x1 - x0, height: y1 - y0, bottom: y0 };
}

// Largest radius of a fitted avatar, as a share of the camera distance. Without it a wide,
// low view (a 1366 x 768 screen) asks for a wing that reaches past the camera, where the
// projection flips and the scale collapses
const MAX_RADIUS = 0.95;
// Share of the view's width and height a fitted avatar takes at most
const VIEW_SHARE = 0.9;

/*
 * Scale a fixed-wing avatar so its span takes VIEW_SHARE of the view width, as long as its
 * height (level, seen from the camera) stays within that share of the view height and its
 * lowest part just above the view's lower edge. However it turns, it stays clear of the camera
 * (MAX_RADIUS).
 * The camera must look at the origin with its matrices updated. Returns the share reached,
 * or null and leaves the scale as it is when the view has no usable shape (a hidden canvas
 * gives an aspect of 0, NaN or Infinity, and with it a scale that never recovers).
 */
function fitSpan(avatar, camera) {
    const usable = (x) => Number.isFinite(x) && x > 0;
    if (!avatar?.fixedWing || !usable(camera.aspect)) return null;
    camera.updateMatrixWorld(true);
    let s = avatar.object.scale.x;
    const max = MAX_RADIUS * camera.position.length() / avatar.radius;
    // perspective is not linear in the scale: half the step (of the logarithm), for the full
    // one swings around the lower edge; these rounds settle it to well under 1 %
    for (let i = 0; i < 16; i++) {
        const e = viewExtent(avatar.points, s, camera);
        const k = Math.min(2 * VIEW_SHARE / e.width, 2 * VIEW_SHARE / e.height, -0.98 / e.bottom);
        if (!usable(k)) return null;
        const next = Math.min(s * Math.sqrt(k), max);
        const settled = Math.abs(next / s - 1) < 0.001;
        s = next;
        if (settled) break;
    }
    avatar.object.scale.setScalar(s);
    return viewExtent(avatar.points, s, camera).width / 2;
}

/*
 * Half width of the patch under the FC board, as a share of the avatar's radius: the board
 * of the alignment tool is 24 scene units wide on an avatar of radius 252 (0.048).
 */
const MOUNT_FOOTPRINT = 0.05;
const MOUNT_GRID = 5;

/*
 * The description's mount (model frame, metres) on top of the airframe, in the frame
 * object sits in (scene units), or null without a mount: the highest point of the airframe's
 * surface under the board's patch, found by rays from above (a search over the vertices
 * misses the surface of a loft between its stations, and the board sinks into the body).
 */
function mountPoint(object, modelObject, mount) {
    if (!mount) return null;
    object.updateMatrixWorld(true);
    const meshes = [];
    modelObject.traverse((o) => { if (o.isMesh && o.name === 'mesh:airframe') meshes.push(o); });
    const box = new THREE.Box3();
    meshes.forEach((m) => box.expandByObject(m));
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const toWorld = modelObject.matrixWorld;
    const toModel = toWorld.clone().invert();
    // model frame: half width of the patch in metres
    const half = MOUNT_FOOTPRINT * sphere.radius / object.scale.x;
    const ray = new THREE.Raycaster();
    const down = new THREE.Vector3(0, -1, 0).transformDirection(toWorld);
    let top = -Infinity;
    for (let i = 0; i < MOUNT_GRID; i++) {
        for (let j = 0; j < MOUNT_GRID; j++) {
            const x = mount[0] + (i / (MOUNT_GRID - 1) * 2 - 1) * half;
            const z = mount[2] + (j / (MOUNT_GRID - 1) * 2 - 1) * half;
            const from = new THREE.Vector3(x, 0, z).applyMatrix4(toWorld);
            from.y = box.max.y + 1;
            ray.set(from, down);
            const hit = ray.intersectObjects(meshes, false)[0];
            if (hit) top = Math.max(top, hit.point.clone().applyMatrix4(toModel).y);
        }
    }
    return new THREE.Vector3(mount[0], top, mount[2]).applyMatrix4(toWorld);
}

export { createStatusAvatar, fitSpan };
