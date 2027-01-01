#!/usr/bin/env node
/**
 * Free channels of the servo wizard in the 3D model: the symbol carries the name the pilot typed
 * (js/servoWizardUi.js withFreeNames, tabs/servoWizard.js updateModel), a label as wide as its text
 * (js/vehicle3dScene.js), a symbol beside the airframe that a click finds, and the same mark and
 * motion arrow as a control surface.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { cutLoose, read } from './helpers/cut.mjs';
import { makeHarness } from './helpers/harness.mjs';
import { stubTexture } from './helpers/vehicle3d.mjs';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { startBuild, generate } from '../js/servoWizardGenerator.js';
import { describeBuild } from '../js/vehicle3dModel.js';
import * as scene from '../js/vehicle3dScene.js';
import * as U from '../js/servoWizardUi.js';

const { createVehicleModel } = scene;
const LONG = 'position light on the left and right wing tip';
const free = ['tow release', 'lights', LONG].map((name) => ({ name }));
const six = ['tow release', 'lights', LONG, 'camera', 'canopy', 'tail wheel'].map((name) => ({ name }));
// presets of js/model.js: 26 twin pusher, 8 flying wing
const BUILDS = {
    glider: { ailerons: 1, tail: 'conventional', drive: 'none', free },
    motorglider: { ailerons: 2, flaps: 1, tail: 'conventional', drive: 'nose', gear: true, gimbal: { axes: 3, source: 'rc' }, free },
    'glider, six names': { ailerons: 1, tail: 'vtail', drive: 'mast', free: six },
    'V-tail, two names': { ailerons: 1, flaps: 1, tail: 'vtail', drive: 'nose', free: free.slice(0, 2) },
    twin: { ...startBuild(null, 26), free },
    wing: { ...startBuild(null, 8), free },
};
// Views of the page: the model's own, top, and the check page (tabs/servoWizard.js CHECK_VIEW)
const VIEWS = { default: 'default', top: 'top', check: [0.45, 0.42, 1.35] };
const STAGE = [640, 600];

// A label texture as wide as the text would be: 26 px a letter on the 80 px high canvas, at most 800
const textTexture = (text) => {
    const tex = stubTexture();
    tex.image = { width: Math.min(800, Math.max(160, 26 * text.length + 40)), height: 80 };
    return tex;
};
const cameraOn = (model, view, [w, h] = STAGE) => {
    const camera = new THREE.PerspectiveCamera(40, w / h, 0.01, 100);
    model.frame(camera, view);
    camera.updateMatrixWorld(true);
    model.object.updateMatrixWorld(true);
    return camera;
};
const visibleLabels = (model) => model.object.getObjectByName('labels').children.filter((o) => o.isSprite && o.visible).map((o) => o.userData.partId);

// Labels inside the canvas, none over another, none over the symbol of a free channel
function checkLabels(model, camera, rects, [w, h], view) {
    rects.forEach((a, i) => {
        assert.ok(a.x - a.w / 2 >= -0.01 && a.x + a.w / 2 <= w + 0.01 && a.y - a.h / 2 >= -0.01 && a.y + a.h / 2 <= h + 0.01, `${view} ${a.id} inside`);
        rects.slice(i + 1).forEach((b) => assert.ok(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.y - b.y) >= (a.h + b.h) / 2, `${view} ${a.id}/${b.id}`));
    });
    for (const id of freeIds(model)) {
        const p = new THREE.Box3().setFromObject(model.parts.get(id).meshes.at(-1)).getCenter(new THREE.Vector3()).project(camera);
        const [x, y] = [(p.x + 1) / 2 * w, (1 - p.y) / 2 * h];
        const over = rects.filter((r) => Math.abs(r.x - x) < r.w / 2 && Math.abs(r.y - y) < r.h / 2).map((r) => r.id);
        assert.deepEqual(over, [], `${view}: over the symbol ${id}`);
    }
}
// Width and height of the airframe with its surfaces on the canvas: the diagonal in pixels
function drawnSize(model, camera, [w, h]) {
    const box = new THREE.Box2();
    model.object.getObjectByName('content').traverse((o) => {
        if (!o.isMesh || o.userData.hit || /^mesh:free/.test(o.name)) return;
        const a = o.geometry.attributes.position;
        for (let i = 0; i < a.count; i++) {
            const p = new THREE.Vector3().fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld).project(camera);
            box.expandByPoint(new THREE.Vector2(p.x * w / 2, p.y * h / 2));
        }
    });
    return box.getSize(new THREE.Vector2()).length();
}
// js/vehicle3dViewer.js on a canvas of STAGE size: without WebGL and with every frame drawn at once
const drawn = {};
globalThis.viewerImports = {
    three: { ...THREE, WebGLRenderer: class {
        setPixelRatio() {}
        setSize() {}
        render(shown, camera) { shown.updateMatrixWorld(); camera.updateMatrixWorld(); drawn.camera = camera; }
    } },
    'three/examples/jsm/controls/OrbitControls': { OrbitControls },
    './vehicle3dScene.js': { ...scene, createVehicleModel: (...args) => (drawn.model = createVehicleModel(...args)) },
};
const { createVehicleViewer } = await import(makeHarness(import.meta.url, 'servo-wizard-free-names.test.mjs', 'vehicle-viewer-').rewriteAndWrite('js/vehicle3dViewer.js',
    [[/^import (?:\* as )?(.+) from ('.+');$/gm, 'const $1 = globalThis.viewerImports[$2];', 'imports']], 'vehicle3dViewer'));
function viewerOf(description, opts) {
    const handlers = {};
    const size = { clientWidth: STAGE[0], clientHeight: STAGE[1] };
    const canvas = { ...size, style: {}, classList: { toggle() {} }, addEventListener: (type, fn) => { (handlers[type] ??= []).push(fn); }, removeEventListener() {},
        getRootNode: () => canvas, getBoundingClientRect: () => ({ left: 10, top: 20, width: STAGE[0], height: STAGE[1] }) };
    Object.assign(globalThis, { window: {}, document: { createElement: () => canvas }, requestAnimationFrame: (f) => f(), ResizeObserver: class { observe() {} } });
    const viewer = createVehicleViewer({ ...size, appendChild() {} }, { modelOptions: { labelTexture: textTexture }, ...opts });
    for (const name of ['window', 'document', 'ResizeObserver']) delete globalThis[name];
    viewer.setDescription(description, 'key');
    // ours is the last listener, after the orbit controls'
    return { viewer, click: (e) => ['pointerdown', 'pointerup'].forEach((type) => handlers[type].at(-1)(e)) };
}
const freeIds = (model) => model.partIds().filter((id) => /^free\d+$/.test(id));

describe('names of the free channels', () => {
    const surfaces = [{ id: 'aileron1L', role: 'aileron' }, { id: 'free1', role: 'free', name: 'tow release' },
        { id: 'free2', role: 'free', name: 'lights' }, { id: 'free3', role: 'free', name: '' }];

    test('the name alone until the servo is found, then after its number; surfaces keep their own label', () => {
        assert.deepEqual(U.withFreeNames(surfaces, { aileron1L: null, free1: null, free2: '7', free3: null }),
            { aileron1L: null, free1: 'tow release', free2: '7: lights', free3: null });
        assert.deepEqual(U.withFreeNames(surfaces, { aileron1L: '1', free1: 'S0', free3: '4', motor1: 'M1' }),
            { aileron1L: '1', free1: 'S0: tow release', free2: 'lights', free3: '4', motor1: 'M1' });
    });

    test('the given labels are not changed', () => {
        const labels = { free1: null };
        U.withFreeNames(surfaces, labels);
        assert.deepEqual(labels, { free1: null });
    });

    // tabs/servoWizard.js updateModel() with a page state, the FC's part replaced
    function shown(page, labels, { viewer = true, skipped = [] } = {}) {
        const out = {};
        const stage = { toggleClass: () => stage, html: (h) => { out.avatar = h; return stage; } };
        const W = { page, skipped, build: BUILDS.glider, gen: generate(BUILDS.glider),
            viewer: viewer && { show: (b, state) => { out.state = state; }, setDefaultDirection: () => {} } };
        cutLoose(read('tabs/servoWizard.js'), 'function updateModel() {', { W, withFreeNames: U.withFreeNames, CHECK_VIEW: [0, 0, 1],
            $: () => ({ find: (sel) => (sel === '.servo-wizard-stage' ? stage : { text: () => {} }) }), modelHint: () => '', motorLabels: () => ({}),
            motorDirection: () => null, modelState: () => ({ labels, marked: [], deflections: {}, pick: true }),
            avatar: (stateOf) => Object.fromEntries(W.gen.surfaces.map((s) => [s.id, stateOf(s)])) })();
        return out;
    }
    const none = () => Object.fromEntries(generate(BUILDS.glider).surfaces.map((s) => [s.id, null]));

    test('wizard page: every name on the model from the build page on, the clickable parts stay the surfaces', () => {
        const { state } = shown('build', none());
        assert.deepEqual([state.labels.free1, state.labels.free2, state.labels.free3], ['tow release', 'lights', LONG]);
        // js/servoWizardViewer.js: what has a key here can be clicked
        assert.equal(state.labels.aileron1L, null);
        assert.deepEqual(Object.keys(state.labels), Object.keys(none()));
        assert.equal(shown('control', { ...none(), free2: '6' }).state.labels.free2, '6: lights');
    });

    test('a free channel left out of the run has no label from then on; the pages before a run know nothing of the last one', () => {
        const skipped = ['free2'];
        for (const page of ['identify', 'review', 'control', 'apply']) {
            const { labels } = shown(page, none(), { skipped }).state;
            assert.deepEqual([labels.free1, labels.free2, labels.free3], ['tow release', null, LONG], page);
        }
        for (const page of ['build', 'reboot', 'safety']) assert.equal(shown(page, none(), { skipped }).state.labels.free2, 'lights', page);
    });

    test('without WebGL: a free channel only named is not drawn as identified', () => {
        const { avatar } = shown('identify', { ...none(), free2: '6' }, { viewer: false });
        assert.deepEqual([avatar.free1.assigned, avatar.free2.assigned, avatar.free2.label], [false, true, '6']);
    });

    test('mixer tab and Throws Wizard: servo number and name', () => {
        const build = { ailerons: 0, tail: 'conventional', drive: 'none', free: [{ name: 'tow release', channel: 9 }] };
        const rules = [[1, 1, 100], [2, 2, 100], [5, 12, 100]];
        const entry = { build, result: { rules, servos: { elevator: 1, rudder: 2, free1: 5 } } };
        const p = U.wizardPreview({ entry, appliedPreset: 14, rules: rules.map(([target, input, rate]) => ({ target, input, rate })), presetFor: () => 14 });
        assert.deepEqual(p.labels, { elevator: 'S1', rudder: 'S2', free1: 'S5: tow release' });
        // left out of the run: no servo, no label
        const left = { build, result: { rules: rules.slice(0, 2), servos: { elevator: 1, rudder: 2 } } };
        const q = U.wizardPreview({ entry: left, appliedPreset: 14, rules: rules.slice(0, 2).map(([target, input, rate]) => ({ target, input, rate })), presetFor: () => 14 });
        assert.deepEqual(q.labels, { elevator: 'S1', rudder: 'S2', free1: null });
    });
});

describe('label as wide as its text', () => {
    // 10 px a letter, "…" as well
    const measure = (text) => text.length * 10;

    test('short texts keep the width they had, longer ones get it with 20 px on each side', () => {
        assert.deepEqual(scene.labelLayout('S12', measure), { text: 'S12', width: 160 });
        assert.deepEqual(scene.labelLayout('123456789012', measure), { text: '123456789012', width: 160 });
        assert.deepEqual(scene.labelLayout('1234567890123', measure), { text: '1234567890123', width: 170 });
    });

    test('a text beyond the widest label ends in "…"', () => {
        // widest 800, less 40: 76 letters fit
        assert.equal(scene.labelLayout('x'.repeat(76), measure).text, 'x'.repeat(76));
        assert.deepEqual(scene.labelLayout('x'.repeat(77), measure), { text: `${'x'.repeat(75)}…`, width: 800 });
        assert.equal(scene.labelLayout('x'.repeat(78), measure).text, `${'x'.repeat(75)}…`, 'no more cut than needed');
        // no space before the dots: 74 letters and a space, cut there
        assert.equal(scene.labelLayout(`${'x'.repeat(74)} ${'y'.repeat(9)}`, measure).text, `${'x'.repeat(74)}…`);
    });

    test('the canvas has the width of the text, the text in the font it was measured in stands in its middle', () => {
        const drawn = [];
        const canvas = { getContext: () => ctx, set width(v) { this.w = v; ctx.font = '10px sans-serif'; }, get width() { return this.w; } };
        const none = () => {};
        const ctx = { font: '10px sans-serif', beginPath: none, moveTo: none, arcTo: none, closePath: none, fill: none, stroke: none, strokeText: none,
            measureText: (s) => ({ width: s.length * Number(ctx.font.match(/(\d+)px/)[1]) / 2 }), fillText: (...a) => drawn.push([...a, ctx.font]) };
        globalThis.document = { createElement: () => canvas };
        try {
            createVehicleModel(describeBuild({ ailerons: 0, tail: 'conventional', drive: 'none', free: [free[0]] }, { labels: { free1: 'tow release' } }));
        } finally {
            delete globalThis.document;
        }
        // 11 letters of 23 px and the margins: 293
        assert.equal(canvas.width, 293);
        assert.deepEqual(drawn, [['S1', 80, 42, 'bold 46px sans-serif'], ['S2', 80, 42, 'bold 46px sans-serif'],
            ['tow release', 146.5, 42, 'bold 46px sans-serif']]);
    });

    test('a name goes to the nearest free spot, the widest first', () => {
        const at = (items, taken) => {
            scene.placeLabels(items, taken, 200, 100, 2);
            return items.map((i) => [i.x, i.y]);
        };
        const symbol = { x: 100, y: 50, w: 20, h: 10 };
        // free anchor: stays; beside the symbol: 5 + 5 + 2 px up or down, 10 + 20 + 2 px left or right
        assert.deepEqual(at([{ ax: 40, ay: 20, w: 40, h: 10 }], [symbol]), [[40, 20]]);
        assert.deepEqual(at([{ ax: 100, ay: 53, w: 40, h: 10 }], [symbol]), [[100, 62]]);
        assert.deepEqual(at([{ ax: 130, ay: 50, w: 40, h: 10 }], [symbol]), [[132, 50]]);
        // outside: moved in
        assert.deepEqual(at([{ ax: 195, ay: 98, w: 40, h: 10 }], []), [[180, 95]]);
        // the wide one keeps its place, the other gives way
        assert.deepEqual(at([{ ax: 100, ay: 53, w: 20, h: 10 }, { ax: 100, ay: 50, w: 80, h: 10 }], []), [[100, 62], [100, 50]]);
        // no room at all: on the anchor
        assert.deepEqual(at([{ ax: 100, ay: 50, w: 40, h: 10 }], [{ x: 100, y: 50, w: 200, h: 100 }]), [[100, 50]]);
    });

    test('sprite and rectangle follow the texture', () => {
        const model = createVehicleModel(describeBuild(BUILDS.glider, { labels: { free1: 'tow release', aileron1L: '1' } }), { labelTexture: textTexture });
        const camera = cameraOn(model, 'default');
        const rects = Object.fromEntries(model.updateLabels(camera, ...STAGE).map((r) => [r.id, r]));
        // 11 letters: 326 x 80 px on the canvas, 81.5 x 20 on the screen
        assert.deepEqual([rects.free1.w, rects.free1.h, rects.aileron1L.w], [81.5, 20, 40]);
        const sprite = model.object.getObjectByName('label:free1');
        assert.ok(Math.abs(sprite.scale.x / sprite.scale.y - 4.075) < 1e-9);
    });
});

describe('symbols of the free channels', () => {
    for (const [name, build] of Object.entries(BUILDS)) {
        const make = ({ prefix = '', labelPixels, of = build } = {}) => {
            const { surfaces } = generate(of);
            const labels = U.withFreeNames(surfaces, Object.fromEntries(surfaces.map((s, i) => [s.id, `${prefix}${i + 1}`])));
            return createVehicleModel(describeBuild(of, { labels }), { labelTexture: textTexture, labelPixels });
        };

        test(`${name}: labels inside the view, none over another, none over a symbol`, () => {
            const model = make();
            for (const [view, dir] of Object.entries(VIEWS)) {
                const camera = cameraOn(model, dir);
                const rects = model.updateLabels(camera, ...STAGE);
                assert.equal(rects.filter((r) => /^free/.test(r.id)).length, build.free.length, view);
                checkLabels(model, camera, rects, STAGE, view);
            }
        });

        test(`${name}: the same in the small preview of the mixer tab`, () => {
            // js/mixerPreview3d.js: square, 13 px labels; the servo numbers there are "S1"
            const small = [176, 176];
            const model = make({ prefix: 'S', labelPixels: 13 });
            const camera = cameraOn(model, 'default', small);
            const rects = model.updateLabels(camera, ...small);
            assert.equal(rects.filter((r) => /^free/.test(r.id)).length, build.free.length);
            checkLabels(model, camera, rects, small, 'mixer tab');
        });

        test(`${name}: drawn hardly smaller than without free channels`, () => {
            // up to three: 10 %; a second row takes more room
            const least = build.free.length > 3 ? 0.8 : 0.9;
            const model = make(), bare = make({ of: { ...build, free: [] } });
            for (const [view, dir] of Object.entries(VIEWS)) {
                const share = drawnSize(model, cameraOn(model, dir), STAGE) / drawnSize(bare, cameraOn(bare, dir), STAGE);
                assert.ok(share >= least, `${view}: ${share.toFixed(2)}`);
            }
        });

        test(`${name}: from behind only the names, on free ground; the other views show every label again`, () => {
            const { surfaces } = generate(build);
            const labels = U.withFreeNames(surfaces, Object.fromEntries(surfaces.map((s, i) => [s.id, `${i + 1}`])));
            const { viewer } = viewerOf(describeBuild(build, { labels }));
            const { model } = drawn;
            const count = visibleLabels(model).length;
            const show = (view) => {
                viewer.setView(view);
                const want = view === 'rear' ? freeIds(model).length : count;
                assert.equal(visibleLabels(model).length, want);
                // and it stays so with the next state of the page, and with a new label
                model.setLabel('aileron1L', '7');
                assert.equal(visibleLabels(model).length, want);
                viewer.show({ labels });
                return [drawn.camera, model.updateLabels(drawn.camera, ...STAGE)];
            };
            const [camera, names] = show('rear');
            assert.deepEqual(names.map((r) => r.id), freeIds(model));
            checkLabels(model, camera, names, STAGE, 'rear');
            assert.deepEqual(visibleLabels(model), freeIds(model));
            assert.equal(show('default')[1].length, count);
        });

        test(`${name}: symbol in plain sight, large enough for the mouse, found by a click`, () => {
            const model = make();
            model.setLabelsVisible(false); // the symbol itself, not its label
            const ids = freeIds(model);
            assert.equal(ids.length, build.free.length);
            for (const [view, dir] of Object.entries(VIEWS)) {
                const camera = cameraOn(model, dir);
                for (const id of ids) {
                    const box = new THREE.Box3().setFromObject(model.parts.get(id).meshes.at(-1));
                    const px = [];
                    for (let i = 0; i < 8; i++) {
                        const p = new THREE.Vector3(...['x', 'y', 'z'].map((k, n) => (i >> n & 1 ? box.max : box.min)[k])).project(camera);
                        px.push([(p.x + 1) / 2 * STAGE[0], (1 - p.y) / 2 * STAGE[1]]);
                    }
                    const extent = (k) => Math.max(...px.map((p) => p[k])) - Math.min(...px.map((p) => p[k]));
                    assert.ok(extent(0) >= 20 && extent(1) >= 14, `${view} ${id}: ${extent(0).toFixed(1)} x ${extent(1).toFixed(1)} px`);
                    const c = box.getCenter(new THREE.Vector3()).project(camera);
                    assert.equal(model.pick({ x: c.x, y: c.y }, camera), id, `${view} ${id}`);
                }
            }
        });
    }

    test('label in the grey of the motor labels', () => {
        const colors = {};
        createVehicleModel(describeBuild(BUILDS.glider), { labelTexture: (text, color) => { colors[text] = color; return stubTexture(); } });
        // S1, S2 ailerons, S3 elevator, S4 rudder, S5 the first free channel
        assert.equal(colors.S5, '#868e96');
    });

    test('a click on a label finds its part, whatever the label covers', () => {
        const model = createVehicleModel(describeBuild(BUILDS.glider, { labels: { free1: 'tow release' } }), { labelTexture: textTexture });
        const camera = cameraOn(model, 'top');
        model.updateLabels(camera, ...STAGE);
        const label = model.object.getObjectByName('label:free1');
        // the label is drawn on top of everything: here over the fuselage, and behind it for a ray
        const nose = new THREE.Vector3(0, -0.3, -0.3);
        label.position.copy(nose);
        const ndc = nose.project(camera);
        assert.equal(model.pick({ x: ndc.x, y: ndc.y }, camera), 'free1');
        model.setLabelsVisible(false);
        assert.equal(model.pick({ x: ndc.x, y: ndc.y }, camera), null, 'without labels the fuselage');
    });

    test('a click on a motor label is for what lies under it while motors are not clicked', () => {
        const build = { ailerons: 1, tail: 'conventional', drive: 'nose' };
        const ids = generate(build).surfaces.map((s) => s.id);
        const clicked = [];
        // the wizard page's rule: only surfaces are clicked
        const { viewer, click } = viewerOf(describeBuild(build, { labels: Object.fromEntries(ids.map((id) => [id, null])) }),
            { pickable: (id) => ids.includes(id), onPick: (id) => clicked.push(id) });
        viewer.setView('top');
        viewer.show({ pick: true });
        const { model, camera } = drawn;
        const clickAt = (point) => {
            const ndc = point.clone().project(camera);
            click({ clientX: 10 + (ndc.x + 1) / 2 * STAGE[0], clientY: 20 + (1 - ndc.y) / 2 * STAGE[1] });
        };
        const centre = (id) => new THREE.Box3().setFromObject(model.parts.get(id).meshes[0]).getCenter(new THREE.Vector3());
        clickAt(centre('motor1'));
        assert.deepEqual(clicked, [], 'a motor');
        // the label pushed over the elevator
        model.object.getObjectByName('label:motor1').position.copy(centre('elevator'));
        clickAt(centre('elevator'));
        assert.deepEqual(clicked, ['elevator']);
    });

    test('marked and driven like a surface: outline on every mesh, mark colour on every material, motion arrow', () => {
        const model = createVehicleModel(describeBuild(BUILDS.glider), { labelTexture: stubTexture });
        const names = (prefix) => { const out = []; model.object.traverse((o) => { if (o.name.startsWith(prefix)) out.push(o.name); }); return out; };
        const look = (id) => {
            model.setMarked([id], { color: 0xffd400 });
            const { meshes, materials } = model.parts.get(id);
            assert.equal(names('mark:').length, meshes.length, id);
            assert.ok(names('mark:').every((n) => n === `mark:${id}`), id);
            return [...new Set(Object.values(materials).map((m) => m.emissive.getHex()))];
        };
        assert.deepEqual(look('free1'), look('aileron1L'));
        assert.deepEqual(model.setMotionArrows({ aileron1L: 1, free1: 1, free2: 0 }), ['aileron1L', 'free1']);
        const [a, b] = ['motion:aileron1L', 'motion:free1'].map((n) => model.object.getObjectByName(n));
        assert.equal(a.scale.x, b.scale.x, 'the same arrow');
        assert.ok(model.setDeflection('free1', 1));
    });
});
