'use strict';

/*
 * WebGL view of a vehicle description (js/vehicle3dModel.js, js/vehicle3dScene.js):
 * renderer, orbit camera, resize, rendering on demand, named views, picking by
 * click, and the animations of the servo wizard (pulsing mark, surfaces moving to
 * their deflection once, like a servo, and staying there; motion arrows). Used by the
 * servo wizard page (js/servoWizardViewer.js) and the mixer tab preview (js/mixerPreview3d.js).
 *
 *   const viewer = createVehicleViewer(element, { className, onPick: (id) => ..., pickable: (id) => ..., modelOptions });
 *   if (!viewer) -> no WebGL, keep the 2D fallback
 *   viewer.setDescription(description, key)   new model if key changed
 *   viewer.show({ labels, marked, markColor, deflections, animate, oscillate, arrows, pick })
 *   viewer.dispose()                           frees the WebGL context
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { createVehicleModel, addDefaultLights, stepTowards } from './vehicle3dScene.js';

// As js/webgl_utils.js: hardware WebGL, else software, else none
function webglAvailable() {
    if (typeof window === 'undefined' || !window.WebGLRenderingContext) return false;
    const probe = document.createElement('canvas');
    try {
        if (probe.getContext('webgl') || probe.getContext('experimental-webgl')) return true;
        return !!(probe.getContext('webgl', { failIfMajorPerformanceCaveat: false })
            || probe.getContext('experimental-webgl', { failIfMajorPerformanceCaveat: false }));
    } catch (e) {
        return false;
    }
}

// A click, not the end of an orbit drag
const CLICK_TOLERANCE_PX = 4;
// One pulse of the mark (surfaces move with stepTowards, js/vehicle3dScene.js)
const PULSE_PERIOD_MS = 1100;
// state.oscillate: these surfaces swing to both sides around neutral (finding a surface), one period
const OSCILLATE_PERIOD_MS = 1200;

function createVehicleViewer(container, opts = {}) {
    if (!webglAvailable()) return null;
    const canvas = document.createElement('canvas');
    canvas.className = opts.className;
    let renderer;
    try {
        renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    } catch (e) {
        console.error('vehicle 3D', e);
        return null;
    }
    container.appendChild(canvas);
    renderer.setPixelRatio(window.devicePixelRatio || 1);

    const scene = new THREE.Scene();
    addDefaultLights(scene);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
    const controls = new OrbitControls(camera, canvas);

    let model = null;
    let modelKey = null;
    let framed = false;
    let pickMode = false;
    let pending = false;
    let disposed = false;
    let view = 'default';
    let state = {};
    let loop = null;           // animation frame of a moving surface / the pulse
    let lastTick = 0;
    const start = performance.now();

    function draw() {
        // labels at a fixed pixel size, moved apart, with leader lines (vehicle3dScene.js)
        if (model) model.updateLabels(camera, canvas.clientWidth, canvas.clientHeight);
        renderer.render(scene, camera);
    }

    function render() {
        if (pending || disposed || loop) return;
        pending = true;
        requestAnimationFrame(() => {
            pending = false;
            if (!disposed) draw();
        });
    }
    controls.addEventListener('change', render);
    // The top view looks along -y with the nose up; orbiting goes on with +y up again
    controls.addEventListener('start', () => { camera.up.set(0, 1, 0); });

    // Where a movable part should stand: the state's deflection, else its rest position
    function targetOf(id) {
        return state.deflections?.[id] ?? model.parts.get(id).part.rest;
    }
    // Surfaces that swing to both sides (state.oscillate)
    function oscillatingIds() {
        if (!model) return [];
        return (state.oscillate || []).filter((id) => state.deflections?.[id]);
    }
    function movingIds() {
        if (!model) return [];
        const osc = oscillatingIds();
        return model.partIds().filter((id) => !osc.includes(id) && model.parts.get(id).part.movable
            && Math.abs(model.getDeflection(id) - targetOf(id)) > 1e-4);
    }
    // Moving surfaces and the pulsing mark need a frame loop; everything else renders on demand
    function needsLoop() {
        return movingIds().length > 0 || oscillatingIds().length > 0 || (state.marked || []).length > 0;
    }
    function tick() {
        loop = null;
        if (disposed || !model) return;
        const now = performance.now();
        const dt = Math.min(50, now - (lastTick || now));
        lastTick = now;
        movingIds().forEach((id) => model.setDeflection(id, stepTowards(model.getDeflection(id), targetOf(id), dt)));
        const k = Math.sin(2 * Math.PI * (now - start) / OSCILLATE_PERIOD_MS);
        oscillatingIds().forEach((id) => model.setDeflection(id, state.deflections[id] * k));
        if (model.marked.length) model.pulse((now - start) / PULSE_PERIOD_MS);
        draw();
        if (needsLoop()) loop = requestAnimationFrame(tick);
        else lastTick = 0;
    }
    function updateLoop() {
        if (needsLoop()) {
            if (!loop) loop = requestAnimationFrame(tick);
        } else if (loop) {
            cancelAnimationFrame(loop);
            loop = null;
            render();
        }
    }

    // Direction of the 'default' view; null = the description's own
    let defaultDirection = null;

    function frame() {
        if (!model || !canvas.clientWidth || !canvas.clientHeight) return;
        controls.target.copy(model.frame(camera, view === 'default' && defaultDirection ? defaultDirection : view));
        controls.update();
        framed = true;
        render();
    }

    function resize() {
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (!w || !h) return;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        if (!framed) frame();
        render();
    }
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (observer) observer.observe(container);

    // The pickable part under the mouse, or null
    function partAt(e) {
        if (!model) return null;
        const id = model.pickAt(e.clientX, e.clientY, camera, canvas, opts.pickable);
        return id && (!opts.pickable || opts.pickable(id)) ? id : null;
    }

    let down = null;
    const onDown = (e) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e) => {
        if (!down || !pickMode) return;
        const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        down = null;
        if (moved > CLICK_TOLERANCE_PX) return;
        const id = partAt(e);
        if (id && opts.onPick) opts.onPick(id);
    };
    let hoverPending = false;
    const onMove = (e) => {
        if (!pickMode || hoverPending) return;
        hoverPending = true;
        requestAnimationFrame(() => {
            hoverPending = false;
            if (!disposed) canvas.style.cursor = partAt(e) ? 'pointer' : '';
        });
    };
    const onDouble = () => frame();
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('dblclick', onDouble);

    // Labels compared with the model itself (a description may fill in its own)
    function applyLabels(labels) {
        Object.entries(labels || {}).forEach(([id, text]) => {
            if ((model.getLabel(id) ?? null) !== text) model.setLabel(id, text);
        });
    }

    function applyState() {
        if (!model) return;
        applyLabels(state.labels);
        // from behind only the names of the free channels: their place does not tell them apart
        model.setLabelsVisible(view !== 'rear', true);
        // animate: the surfaces move to their new deflection (tick) and stay; else they jump there
        if (!state.animate) {
            model.resetDeflections();
            Object.entries(state.deflections || {}).forEach(([id, f]) => model.setDeflection(id, f));
        }
        model.setMarked(state.marked, { color: state.markColor });
        model.setMotionArrows(state.arrows || null);
        pickMode = !!state.pick;
        if (!pickMode) canvas.style.cursor = '';
        canvas.classList.toggle('is-picking', pickMode);
    }

    return {
        /** New model when the key differs from the current one (same key: kept, with its camera). */
        setDescription(description, key) {
            if (disposed || (model && key === modelKey)) return false;
            if (model) model.dispose();
            model = createVehicleModel(description, opts.modelOptions || {});
            scene.add(model.object);
            modelKey = key;
            framed = false;
            applyState();
            frame();
            updateLoop();
            return true;
        },
        /*
         * state: { labels: { id: text|null }, marked: [ids] (pulsing), markColor,
         *          deflections: { id: -1..1 },
         *          animate (move to the deflections like a servo, then stay; else jump there),
         *          oscillate ([ids] of them swinging to both sides instead), arrows ({ id: -1..1 }:
         *          motion arrows for these directions), pick }
         */
        show(next) {
            if (disposed) return;
            state = { ...next };
            applyState();
            if (!framed) resize();
            updateLoop();
            render();
        },
        // Camera direction: 'default' (the model's own view) or 'top' / 'side' / 'front' / 'rear'
        setView(name) {
            view = name || 'default';
            if (model) model.setLabelsVisible(view !== 'rear', true);
            frame();
        },
        /** Direction [x, y, z] the 'default' view uses (null: the model's own); reframes if shown. */
        setDefaultDirection(dir) {
            const same = JSON.stringify(dir || null) === JSON.stringify(defaultDirection);
            defaultDirection = dir || null;
            if (!same && view === 'default') frame();
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            if (loop) cancelAnimationFrame(loop);
            loop = null;
            if (observer) observer.disconnect();
            canvas.removeEventListener('pointerdown', onDown);
            canvas.removeEventListener('pointerup', onUp);
            canvas.removeEventListener('pointermove', onMove);
            canvas.removeEventListener('dblclick', onDouble);
            controls.dispose();
            if (model) model.dispose();
            model = null;
            renderer.dispose();
            renderer.forceContextLoss();
            canvas.remove();
        },
    };
}

export { createVehicleViewer };
