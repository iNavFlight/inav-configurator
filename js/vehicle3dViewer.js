'use strict';

/*
 * WebGL view of a vehicle description (js/vehicle3dModel.js, js/vehicle3dScene.js):
 * renderer, orbit camera, resize, rendering on demand, named views, picking by
 * click, and the animations of the servo wizard (pulsing mark, surfaces swinging
 * between neutral and their deflection, motion arrows). Used by the servo wizard
 * page (js/servoWizardViewer.js) and the mixer tab preview (js/mixerPreview3d.js).
 *
 *   const viewer = createVehicleViewer(element, { onPick: (id) => ... });
 *   if (!viewer) -> no WebGL, keep the 2D fallback
 *   viewer.setDescription(description, key)   new model if key changed
 *   viewer.show({ labels, highlight, marked, markColor, deflections, animate, arrows, pick })
 *   viewer.dispose()                           frees the WebGL context
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { createVehicleModel, addDefaultLights } from './vehicle3dScene.js';

// As the alignment tool (tabs/magnetometer.js): hardware WebGL, else software, else none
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
// One swing neutral -> deflection -> neutral, and one pulse of the mark
const SWING_PERIOD_MS = 1600;
const PULSE_PERIOD_MS = 1100;

// Deflection factor of a swing at time t (ms): 0 at neutral, 1 at the full deflection
function swing(t) {
    return 0.5 - 0.5 * Math.cos(2 * Math.PI * t / SWING_PERIOD_MS);
}

function createVehicleViewer(container, opts = {}) {
    if (!webglAvailable()) return null;
    const canvas = document.createElement('canvas');
    canvas.className = opts.className || 'vehicle-3d-canvas';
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
    let view = opts.view || 'default';
    let state = {};
    let preview = null;        // { id, f } while a direction button is under the mouse
    let loop = null;           // animation frame of the swing / pulse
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

    // Swinging surfaces and the pulsing mark need a frame loop; everything else renders on demand
    function swinging() {
        if (preview) return { [preview.id]: preview.f };
        return state.animate ? (state.deflections || {}) : null;
    }
    function needsLoop() {
        const sw = swinging();
        return (sw && Object.values(sw).some((f) => f)) || (state.pulse !== false && (state.marked || []).length > 0);
    }
    function tick() {
        loop = null;
        if (disposed || !model) return;
        const t = performance.now() - start;
        const sw = swinging();
        if (sw) {
            const k = swing(t);
            Object.entries(sw).forEach(([id, f]) => model.setDeflection(id, f * k));
        }
        if (state.pulse !== false && model.marked.length) model.pulse(t / PULSE_PERIOD_MS);
        draw();
        if (needsLoop()) loop = requestAnimationFrame(tick);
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
        const id = model.pickAt(e.clientX, e.clientY, camera, canvas);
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
        model.setLabelsVisible(state.labelsVisible !== false && view !== 'rear');
        model.resetDeflections();
        Object.entries(state.deflections || {}).forEach(([id, f]) => model.setDeflection(id, f));
        model.setHighlight(state.highlight && state.highlight.length ? state.highlight : null);
        model.setMarked(state.marked && state.marked.length ? state.marked : null, { color: state.markColor });
        model.setMotionArrows(state.arrows ? state.deflections : null);
        pickMode = !!state.pick;
        if (!pickMode) canvas.style.cursor = '';
        canvas.classList.toggle('is-picking', pickMode);
    }

    return {
        /** New model when the key differs from the current one (same key: kept, with its camera). */
        setDescription(description, key) {
            if (disposed || (model && key === modelKey)) return false;
            if (model) model.dispose();
            preview = null;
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
         * state: { labels: { id: text|null }, labelsVisible, highlight: [ids], marked: [ids],
         *          markColor, pulse (default on), deflections: { id: -1..1 },
         *          animate (swing the deflections), arrows (motion arrows for them), pick }
         */
        show(next) {
            if (disposed) return;
            state = { ...next };
            preview = null;
            applyState();
            if (!framed) resize();
            updateLoop();
            render();
        },
        // One part swinging to f with its arrow (direction buttons); f 0 ends the preview
        preview(id, f) {
            if (!model || disposed) return;
            if (f) {
                preview = { id, f };
                model.setMotionArrows({ [id]: f });
            } else {
                preview = null;
                model.setDeflection(id, (state.deflections || {})[id] || 0);
                model.setMotionArrows(state.arrows ? state.deflections : null);
            }
            updateLoop();
            render();
        },
        resetView: frame,
        // Camera direction: 'default' (the model's own view) or 'top' / 'side' / 'front' / 'rear'
        setView(name) {
            view = name || 'default';
            if (model) model.setLabelsVisible(state.labelsVisible !== false && view !== 'rear');
            frame();
        },
        get view() { return view; },
        /** Direction [x, y, z] the 'default' view uses (null: the model's own); reframes if shown. */
        setDefaultDirection(dir) {
            const same = JSON.stringify(dir || null) === JSON.stringify(defaultDirection);
            defaultDirection = dir || null;
            if (!same && view === 'default') frame();
        },
        get model() { return model; },
        get camera() { return camera; },
        render,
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

export { createVehicleViewer, webglAvailable, swing, SWING_PERIOD_MS };
