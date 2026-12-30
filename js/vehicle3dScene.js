'use strict';

/*
 * three.js scene for a vehicle description from js/vehicle3dModel.js:
 * hinged surfaces that deflect, marking, servo / motor labels, picking a
 * part by screen position and the motor direction arrows.
 *
 *   const model = createVehicleModel(describePreset(preset));
 *   scene.add(model.object);
 *   model.frame(camera);
 *   model.setDeflection('aileron1L', 0.5);
 *   model.setMarked('aileron1L');
 *   const id = model.pickAt(event.clientX, event.clientY, camera, canvas);
 *
 * Works without a WebGL renderer (geometry only); labels need a DOM canvas
 * unless opts.labelTexture is given.
 */

import * as THREE from 'three';
import { jointAngle, panelPoint, VEHICLE_COLORS } from './vehicle3dModel.js';

const BASE_MATERIALS = {
    body: { color: 0xe9ecef, roughness: 0.65 },
    canopy: { color: 0x4a6fa5, roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.85 },
    dark: { color: 0x495057, roughness: 0.6 },
    carbon: { color: 0x343a40, roughness: 0.5 },
    metal: { color: 0xadb5bd, roughness: 0.35, metalness: 0.4 },
    motor: { color: 0x5c636a, roughness: 0.4, metalness: 0.3 },
    blade: { color: 0x343a40, roughness: 0.5 },
    prop: { color: 0x868e96, transparent: true, opacity: 0.16, depthWrite: false },
    // click volume: never drawn (no colour, no depth), but picked; no edges, no mark, not framed
    hit: { color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, colorWrite: false },
    lens: { color: 0x101418, roughness: 0.1, metalness: 0.2 },
    tyre: { color: 0x2b2b2b, roughness: 0.9 },
    accent: { color: 0x2f6f9f, roughness: 0.5 },
    // flight direction arrow, red as in resources/motor_order/tri.svg
    arrow: { color: 0xfa0600, roughness: 0.5 },
};
const EDGE_COLOR = 0x495057;
const NEUTRAL_SPIN_COLOR = 0x868e96;
// Named camera directions for frame(); 'default' is the description's own view. 'top' shows the nose up.
const VIEW_DIRECTIONS = { top: [0, 1, 0], side: [1, 0.05, 0], front: [0, 0.15, -1], rear: [0, 0.15, 1] };
const LEADER_COLOR = 0x495057;
// Label height as a share of the view height, until updateLabels() knows the canvas
const LABEL_SIZE = 0.034;
const NO_EDGES = new Set(['prop', 'lens', 'hit']);
// Colours of the mark (setMarked) and the motion arrows (setMotionArrows)
const MARK_COLOR = 0xffd400;
const MARK_OUTLINE = 0x111111;
// Motion arrows as the configurator draws its buttons: blue outline (#37a8db), white fill
const ARROW_COLOR = 0x37a8db;
const ARROW_FILL = 0xffffff;

// ---------------------------------------------------------------- geometry

/*
 * Ring point of a loft station. Profile 'ellipse' (default): centre y, width w,
 * height h. Profile 'vee' (boat hull): y is the deck, slightly crowned; below
 * it flared sides down to the chine (40 % of h), then a V bottom to the keel.
 */
function ringPoint(s, a, profile) {
    const c = Math.cos(a), sn = Math.sin(a);
    const x = (s.x || 0) + s.w / 2 * c;
    if (profile !== 'vee') return [x, s.y + s.h / 2 * sn, s.z];
    if (sn >= 0) return [x, s.y + 0.04 * s.w * sn, s.z];
    const t = Math.abs(c);
    const y = t > 0.8 ? s.y - 0.4 * s.h * (1 - t) / 0.2 : s.y - 0.4 * s.h - 0.6 * s.h * (0.8 - t) / 0.8;
    return [x, y, s.z];
}

function indexedGeometry(positions, index) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setIndex(index);
    g.computeVertexNormals();
    return g;
}

function loftGeometry(shape, segments = 28) {
    const st = shape.stations;
    const pos = [];
    const idx = [];
    st.forEach((s) => {
        for (let j = 0; j < segments; j++) pos.push(...ringPoint(s, 2 * Math.PI * j / segments, shape.profile));
    });
    for (let i = 0; i < st.length - 1; i++) {
        for (let j = 0; j < segments; j++) {
            const a = i * segments + j, b = i * segments + (j + 1) % segments;
            const c = (i + 1) * segments + (j + 1) % segments, d = (i + 1) * segments + j;
            idx.push(a, b, d, b, c, d);
        }
    }
    // flat caps where an end station is open
    [0, st.length - 1].forEach((i, k) => {
        const s = st[i];
        if (s.w < 1e-6 && s.h < 1e-6) return;
        const centre = pos.length / 3;
        pos.push(s.x || 0, shape.profile === 'vee' ? s.y - 0.4 * s.h : s.y, s.z);
        for (let j = 0; j < segments; j++) {
            const a = i * segments + j, b = i * segments + (j + 1) % segments;
            if (k === 0) idx.push(centre, b, a); else idx.push(centre, a, b);
        }
    });
    return indexedGeometry(pos, idx);
}

// Panel: airfoil (or flat plate) section lofted from root to tip, between chord fractions cut[0]..cut[1]
function panelGeometry(shape) {
    const flat = shape.profile === 'flat';
    const [x0, x1] = shape.cut || [0, 1];
    const K = flat ? 2 : 14;
    const xs = [];
    for (let k = 0; k < K; k++) xs.push(x0 + (x1 - x0) * (1 - Math.cos(Math.PI * k / (K - 1))) / 2);
    const section = (sec) => ({
        upper: xs.map((x) => panelPoint(shape, sec.le, sec.te, x, 'upper')),
        lower: xs.map((x) => panelPoint(shape, sec.le, sec.te, x, 'lower')),
    });
    const r = section(shape.root), t = section(shape.tip);
    const pos = [];
    const idx = [];
    const strip = (a, b) => {
        // a, b: arrays of points along root and tip, same length
        const base = pos.length / 3;
        a.forEach((p) => pos.push(...p));
        b.forEach((p) => pos.push(...p));
        const n = a.length;
        for (let k = 0; k < n - 1; k++) idx.push(base + k, base + k + 1, base + n + k, base + k + 1, base + n + k + 1, base + n + k);
    };
    strip(r.upper, t.upper);
    strip(r.lower.slice().reverse(), t.lower.slice().reverse());
    if (flat || x0 > 0.001) strip([r.lower[0], r.upper[0]], [t.lower[0], t.upper[0]]);
    if (flat || x1 < 0.999) strip([r.upper[K - 1], r.lower[K - 1]], [t.upper[K - 1], t.lower[K - 1]]);
    const cap = (s, reverse) => {
        const loop = s.upper.concat(s.lower.slice().reverse());
        const c = loop.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0]).map((v) => v / loop.length);
        const base = pos.length / 3;
        pos.push(...c);
        loop.forEach((p) => pos.push(...p));
        for (let k = 0; k < loop.length; k++) {
            const a = base + 1 + k, b = base + 1 + (k + 1) % loop.length;
            if (reverse) idx.push(base, b, a); else idx.push(base, a, b);
        }
    };
    cap(r, false);
    cap(t, true);
    return indexedGeometry(pos, idx);
}

const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
// raycast of objects a click passes through (edges, outlines, arrows)
const noRaycast = () => {};

// Turn obj so its +Y points from -> to; returns the distance
function placeAlong(obj, from, to) {
    const dir = v3(to).sub(v3(from));
    const length = dir.length();
    obj.quaternion.setFromUnitVectors(Y, dir.normalize());
    return length;
}

function shapeMesh(shape, material) {
    let geometry;
    const mesh = new THREE.Mesh(undefined, material);
    switch (shape.type) {
        case 'loft':
            geometry = loftGeometry(shape);
            break;
        case 'panel':
            geometry = panelGeometry(shape);
            break;
        case 'cylinder': {
            const length = placeAlong(mesh, shape.from, shape.to);
            geometry = new THREE.CylinderGeometry(shape.r, shape.r, length, 20);
            mesh.position.copy(v3(shape.from).add(v3(shape.to)).multiplyScalar(0.5));
            break;
        }
        case 'box':
            geometry = new THREE.BoxGeometry(shape.size[0], shape.size[1], shape.size[2]);
            mesh.position.copy(v3(shape.center));
            break;
        case 'disc':
            geometry = new THREE.CircleGeometry(shape.r, 48);
            mesh.quaternion.setFromUnitVectors(Z, v3(shape.normal).normalize());
            mesh.position.copy(v3(shape.center));
            break;
        case 'duct': {
            const length = placeAlong(mesh, shape.from, shape.to);
            const r = shape.r, t = shape.thick;
            const profile = [new THREE.Vector2(r, 0), new THREE.Vector2(r + t, 0), new THREE.Vector2(r + t, length),
                new THREE.Vector2(r, length), new THREE.Vector2(r, 0)];
            geometry = new THREE.LatheGeometry(profile, 32);
            mesh.position.copy(v3(shape.from));
            break;
        }
        default:
            throw new Error(`vehicle3dScene: unknown shape type ${shape.type}`);
    }
    mesh.geometry = geometry;
    return mesh;
}

// ---------------------------------------------------------------- labels

// Label canvas in pixels: as wide as the text with its margin, between the width of a servo
// number and the widest label
const LABEL_CANVAS = { height: 80, min: 160, max: 800, margin: 20 };
const LABEL_FONT = 'bold 46px sans-serif';

/*
 * Text and canvas width of a label. A text too long for the widest label (a free channel may have
 * any name) is cut and ends in "…". measure(text): its width in pixels.
 */
function labelLayout(text, measure) {
    const { min, max, margin } = LABEL_CANVAS;
    const room = max - 2 * margin;
    const letters = [...text];
    let shown = text;
    while (letters.length && measure(shown) > room) {
        letters.pop();
        shown = `${letters.join('').trimEnd()}…`;
    }
    return { text: shown, width: Math.max(min, Math.ceil(measure(shown)) + 2 * margin) };
}

function defaultLabelTexture(fullText, color) {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.font = LABEL_FONT;
    const { text, width } = labelLayout(fullText, (s) => ctx.measureText(s).width);
    // a new size clears the canvas and its settings, the font too
    canvas.width = width;
    canvas.height = LABEL_CANVAS.height;
    const right = width - 4;
    ctx.fillStyle = color;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 4;
    const r = 18;
    ctx.beginPath();
    ctx.moveTo(r + 4, 4);
    ctx.arcTo(right, 4, right, 76, r);
    ctx.arcTo(right, 76, 4, 76, r);
    ctx.arcTo(4, 76, 4, 4, r);
    ctx.arcTo(4, 4, right, 4, r);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = LABEL_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 5;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.strokeText(text, width / 2, 42);
    ctx.fillText(text, width / 2, 42);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

// ---------------------------------------------------------------- spin arrow

// Direction arrow on the prop disc; spin null draws a closed grey ring with two
// dots instead: "turns, direction does not matter" (yaw weight 0).
function spinArrow(rotor, spin, color) {
    const group = new THREE.Group();
    const material = new THREE.MeshBasicMaterial({ color: spin ? color : NEUTRAL_SPIN_COLOR, side: THREE.DoubleSide });
    const R = rotor.r * 0.62, tube = Math.max(0.0015, rotor.r * 0.035), arc = Math.PI * 1.45;
    if (spin) {
        const torus = new THREE.Mesh(new THREE.TorusGeometry(R, tube, 6, 40, arc), material);
        const cone = new THREE.Mesh(new THREE.ConeGeometry(tube * 3, tube * 7, 12), material);
        // cone at the end of the arc, pointing along increasing angle (counter-clockwise seen from +z)
        cone.position.set(R * Math.cos(arc), R * Math.sin(arc), 0);
        cone.rotation.z = arc;
        group.add(torus, cone);
    } else {
        group.add(new THREE.Mesh(new THREE.TorusGeometry(R, tube * 0.8, 6, 48), material));
        [0, Math.PI].forEach((a) => {
            const dot = new THREE.Mesh(new THREE.SphereGeometry(tube * 2.4, 12, 8), material);
            dot.position.set(R * Math.cos(a + Math.PI / 2), R * Math.sin(a + Math.PI / 2), 0);
            group.add(dot);
        });
        group.name = 'spinNeutral';
    }
    if (spin === 'cw') group.scale.x = -1;
    const holder = new THREE.Group();
    holder.add(group);
    holder.quaternion.setFromUnitVectors(Z, v3(rotor.axis).normalize());
    holder.position.copy(v3(rotor.origin).add(v3(rotor.axis).multiplyScalar(rotor.r * 0.08 + 0.004)));
    holder.name = 'spinArrow';
    return holder;
}

// ---------------------------------------------------------------- model

/*
 * description: from describePreset() / describeBuild().
 * opts: { labelTexture(text, color) -> THREE.Texture|null, labels (default true),
 *         labelPixels (default 20) }
 */
function createVehicleModel(description, opts = {}) {
    const labelTexture = opts.labelTexture || defaultLabelTexture;
    const root = new THREE.Group();
    root.name = 'vehicle';
    const content = new THREE.Group();
    content.name = 'content';
    const labelLayer = new THREE.Group();
    labelLayer.name = 'labels';
    // description.pose turns the model frame for display (tail sitters stand nose up)
    const posed = new THREE.Group();
    posed.name = 'pose';
    if (description.pose) posed.quaternion.setFromAxisAngle(v3(description.pose.axis).normalize(), THREE.MathUtils.degToRad(description.pose.deg));
    root.add(posed);
    posed.add(content, labelLayer);

    const shared = {};
    const disposables = [];
    const baseMaterial = (name, color) => {
        const spec = { side: THREE.DoubleSide, ...(BASE_MATERIALS[name] || BASE_MATERIALS.body) };
        if (color !== undefined) spec.color = color;
        const m = new THREE.MeshStandardMaterial(spec);
        disposables.push(m);
        return m;
    };
    const edgeMaterial = new THREE.LineBasicMaterial({ color: EDGE_COLOR, transparent: true, opacity: 0.55 });
    disposables.push(edgeMaterial);

    const pickables = [];
    const addShape = (parent, shape, material, partId) => {
        const mesh = shapeMesh(shape, material);
        mesh.userData.partId = partId;
        if (shape.material === 'hit') mesh.userData.hit = true;
        mesh.name = partId ? `mesh:${partId}` : 'mesh:airframe';
        disposables.push(mesh.geometry);
        if (!NO_EDGES.has(shape.material)) {
            const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 28), edgeMaterial);
            edges.raycast = noRaycast;
            disposables.push(edges.geometry);
            mesh.add(edges);
        }
        parent.add(mesh);
        pickables.push(mesh);
        return mesh;
    };

    // static airframe, shared materials
    (description.airframe || []).forEach((shape) => {
        const key = shape.material || 'body';
        shared[key] = shared[key] || baseMaterial(key);
        addShape(content, shape, shared[key], null);
    });

    // parts: joints first (attachments and nested joints may refer to them)
    const parts = new Map();
    for (const part of description.parts) {
        const group = new THREE.Group();
        group.name = `part:${part.id}`;
        parts.set(part.id, { part, group, pivots: [], inner: [], meshes: [], materials: {}, deflection: part.rest || 0,
            arrow: null, label: null, labelText: part.label });
    }
    const materialFor = (entry, key) => {
        if (!entry.materials[key]) {
            entry.materials[key] = key === 'part' ? baseMaterial('body', new THREE.Color(entry.part.color)) : baseMaterial(key);
        }
        return entry.materials[key];
    };
    const containerOf = (id) => {
        const e = parts.get(id);
        return e && e.inner.length ? e.inner[0] : null;
    };
    const ordered = [];
    const visit = (part, seen = new Set()) => {
        if (ordered.includes(part) || seen.has(part.id)) return;
        seen.add(part.id);
        const deps = [part.attach, ...(part.joints || []).map((j) => j.parent)].filter(Boolean);
        deps.forEach((d) => { const p = parts.get(d); if (p) visit(p.part, seen); });
        ordered.push(part);
    };
    description.parts.forEach((p) => visit(p));

    for (const part of ordered) {
        const entry = parts.get(part.id);
        const host = (part.attach && containerOf(part.attach)) || content;
        host.add(entry.group);
        (part.joints || []).forEach((joint, i) => {
            const pivot = new THREE.Group();
            pivot.name = `joint:${part.id}:${i}`;
            pivot.position.copy(v3(joint.origin));
            const inner = new THREE.Group();
            inner.position.copy(v3(joint.origin)).multiplyScalar(-1);
            pivot.add(inner);
            const parent = (joint.parent && containerOf(joint.parent)) || entry.group;
            parent.add(pivot);
            entry.pivots.push(pivot);
            entry.inner.push(inner);
            joint.meshes.forEach((shape) => entry.meshes.push(addShape(inner, shape, materialFor(entry, shape.material || 'part'), part.id)));
        });
        if (part.rotor && (part.spin || part.spinIrrelevant)) {
            entry.arrow = spinArrow(part.rotor, part.spin, VEHICLE_COLORS[part.spin]);
            entry.group.add(entry.arrow);
        }
        (part.meshes || []).forEach((shape) => {
            entry.meshes.push(addShape(entry.group, shape, materialFor(entry, shape.material || 'part'), part.id));
        });
    }

    // Labels keep their size on screen. Until updateLabels() knows the canvas size they are
    // LABEL_SIZE x view height; afterwards labelPixels high (CSS pixels), decluttered, with leader lines.
    const labelPixels = opts.labelPixels ?? 20;
    const leaderMaterial = new THREE.LineBasicMaterial({ color: LEADER_COLOR, depthTest: false, transparent: true, opacity: 0.8 });
    disposables.push(leaderMaterial);
    const leaders = new THREE.LineSegments(new THREE.BufferGeometry()
        .setAttribute('position', new THREE.Float32BufferAttribute([], 3)), leaderMaterial);
    leaders.name = 'leaders';
    leaders.renderOrder = 9;
    leaders.raycast = noRaycast;
    leaders.frustumCulled = false;
    labelLayer.add(leaders);
    disposables.push(leaders.geometry);

    const isFree = (part) => part.role === 'free';
    let shown = { labels: true, names: true }; // names: the labels of the free channels
    const labelShown = (entry) => (isFree(entry.part) ? shown.names : shown.labels);
    const removeLabel = (entry) => {
        if (!entry.label) return;
        labelLayer.remove(entry.label);
        entry.label.material.map?.dispose();
        entry.label.material.dispose();
        entry.label = null;
    };
    const makeLabel = (entry) => {
        removeLabel(entry);
        if (!entry.labelText) return;
        const tex = labelTexture(entry.labelText, entry.part.color);
        if (!tex) return;
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true,
            sizeAttenuation: false }));
        entry.labelAspect = tex.image.width / tex.image.height;
        sprite.scale.set(LABEL_SIZE * entry.labelAspect, LABEL_SIZE, 1);
        entry.anchor = v3(entry.part.labelAt || entry.part.rotor?.origin || [0, 0, 0]);
        sprite.position.copy(entry.anchor);
        sprite.renderOrder = 10;
        sprite.userData.partId = entry.part.id;
        sprite.name = `label:${entry.part.id}`;
        sprite.visible = labelShown(entry);
        labelLayer.add(sprite);
        entry.label = sprite;
    };
    parts.forEach(makeLabel);
    labelLayer.visible = opts.labels !== false;

    // ---------------------------------------------------------------- API

    const applyDeflection = (entry) => {
        entry.part.joints.forEach((joint, i) => {
            const angle = THREE.MathUtils.degToRad(jointAngle(joint, entry.deflection));
            entry.pivots[i].quaternion.setFromAxisAngle(v3(joint.axis).normalize(), angle);
        });
    };
    parts.forEach((e) => { if (e.part.movable) applyDeflection(e); });

    let labelView = null; // { camera, width, height } of the last updateLabels()
    // sprite scale for a label labelPixels high: NDC height = scale * P11 (sizeAttenuation off)
    const labelScaleY = () => {
        if (!labelView.camera.isPerspectiveCamera) return LABEL_SIZE;
        const tanHalf = Math.tan(THREE.MathUtils.degToRad(labelView.camera.fov) / 2);
        return 2 * labelPixels * tanHalf / labelView.height;
    };

    // Screen rectangles { x, y, w, h } of the free channels' servos
    const freeSymbolRects = (camera, width, height) => description.parts.filter(isFree).map((p) => {
        const [{ center, size }] = p.meshes;
        const box = new THREE.Box2();
        for (let i = 0; i < 8; i++) {
            const corner = v3(center.map((c, k) => c + (i >> k & 1 ? 0.5 : -0.5) * size[k]));
            const ndc = labelLayer.localToWorld(corner).project(camera);
            box.expandByPoint(new THREE.Vector2((ndc.x + 1) / 2 * width, (1 - ndc.y) / 2 * height));
        }
        const c = box.getCenter(new THREE.Vector2()), s = box.getSize(new THREE.Vector2());
        return { x: c.x, y: c.y, w: s.x, h: s.y };
    });

    const api = {
        object: root,
        description,
        parts,
        /** Part ids, in description order. */
        partIds: () => description.parts.map((p) => p.id),
        /** Deflect a part: f in -1..+1 in the surface's convention (see vehicle3dModel.js). */
        setDeflection(id, f) {
            const e = parts.get(id);
            if (!e || !e.part.movable) return false;
            e.deflection = Math.max(-1, Math.min(1, +f || 0));
            applyDeflection(e);
            return true;
        },
        getDeflection(id) {
            const e = parts.get(id);
            return e ? e.deflection : undefined;
        },
        /** Back to the rest position (surfaces neutral, spoilers / mast retracted, gear down). */
        resetDeflections() {
            parts.forEach((e) => { if (e.part.movable) { e.deflection = e.part.rest || 0; applyDeflection(e); } });
        },
        /** Labels on or off; names: those of the free channels, if other than the rest. */
        setLabelsVisible(on, names = on) {
            shown = { labels: !!on, names: !!names };
            parts.forEach((e) => { if (e.label) e.label.visible = labelShown(e); });
            labelLayer.visible = shown.labels || shown.names;
        },
        /**
         * Size the labels to labelPixels on a canvas of width x height CSS pixels and move
         * overlapping ones apart, with a leader line to their part. Call after camera or
         * size changes (cheap enough for every frame). Returns the label rectangles in
         * pixels: [{ id, x, y, w, h, ax, ay }] (centre, size, anchor).
         */
        updateLabels(camera, width, height) {
            if (arrows.group.children.length) faceArrows(arrows.group, camera);
            if (!width || !height) return [];
            labelView = { camera, width, height };
            root.updateMatrixWorld(true);
            camera.updateMatrixWorld();
            const items = [];
            const sy = labelScaleY();
            parts.forEach((e) => {
                if (!e.label || !e.label.visible) return;
                e.label.scale.set(e.labelAspect * sy, sy, 1);
                const ndc = labelLayer.localToWorld(e.anchor.clone()).project(camera);
                items.push({ e, id: e.part.id, ndc, ax: (ndc.x + 1) / 2 * width, ay: (1 - ndc.y) / 2 * height,
                    w: e.labelAspect * labelPixels, h: labelPixels, behind: Math.abs(ndc.z) > 1 });
            });
            const visible = items.filter((i) => !i.behind);
            // names of free channels are long: they, and labels on a free symbol, take the space left
            const symbols = freeSymbolRects(camera, width, height);
            declutterLabels(visible.filter((i) => !isFree(i.e.part)), width, height, 3);
            const moves = (i) => isFree(i.e.part) || symbols.some((s) => overlap(i, s, 0));
            const kept = visible.filter((i) => !moves(i));
            placeLabels(visible.filter(moves), [...kept, ...symbols], width, height, 3);
            const toLocal = (x, y, z) => labelLayer.worldToLocal(new THREE.Vector3(x / width * 2 - 1, 1 - y / height * 2, z).unproject(camera));
            const lines = [];
            items.forEach((it) => {
                if (it.behind) { it.e.label.position.copy(it.e.anchor); return; }
                it.e.label.position.copy(toLocal(it.x, it.y, it.ndc.z));
                const dx = it.ax - it.x, dy = it.ay - it.y;
                if (Math.abs(dx) > it.w / 2 + 2 || Math.abs(dy) > it.h / 2 + 2) {
                    // from the anchor to the nearest point of the label's edge
                    const t = Math.min((it.w / 2) / Math.max(1e-6, Math.abs(dx)), (it.h / 2) / Math.max(1e-6, Math.abs(dy)));
                    const edge = toLocal(it.x + dx * t, it.y + dy * t, it.ndc.z);
                    lines.push(...it.e.anchor.toArray(), ...edge.toArray());
                }
            });
            leaders.geometry.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
            leaders.geometry.computeBoundingSphere();
            return visible.map(({ id, x, y, w, h, ax, ay }) => ({ id, x, y, w, h, ax, ay }));
        },
        /** Replace a part's label text (e.g. the identified servo number); null removes it. */
        setLabel(id, text) {
            const e = parts.get(id);
            if (!e) return false;
            e.labelText = text;
            makeLabel(e);
            if (labelView) api.updateLabels(labelView.camera, labelView.width, labelView.height);
            return true;
        },
        getLabel(id) { const e = parts.get(id); return e ? e.labelText : undefined; },
        /**
         * Part id at normalised device coordinates (-1..1), or null (nothing or airframe). Labels of
         * parts that are not pickable(id) let the click through to what they cover.
         */
        pick(ndc, camera, pickable = () => true) {
            const raycaster = new THREE.Raycaster();
            raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
            root.updateMatrixWorld(true);
            const targets = pickables.concat(labelLayer.visible ? labelLayer.children : []);
            const hits = raycaster.intersectObjects(targets, false).filter((h) => isVisible(h.object)
                && (!h.object.isSprite || pickable(h.object.userData.partId)));
            // labels are drawn on top of everything, so a label is what was clicked, not a part in front of it
            const hit = hits.find((h) => h.object.isSprite) || hits[0];
            return hit ? (hit.object.userData.partId ?? null) : null;
        },
        /** Part id under a mouse position on the canvas element, or null. */
        pickAt(clientX, clientY, camera, element, pickable) {
            const r = element.getBoundingClientRect();
            return api.pick({ x: ((clientX - r.left) / r.width) * 2 - 1, y: -((clientY - r.top) / r.height) * 2 + 1 }, camera, pickable);
        },
        /** Bounding sphere of the model (without labels). */
        bounds() {
            // from the pose group down: setFromObject would take its stale world matrix
            posed.updateMatrixWorld(true);
            const b = new THREE.Box3().setFromObject(content);
            return b.getBoundingSphere(new THREE.Sphere());
        },
        /** Place a perspective camera so the whole model is visible. Returns the target point. */
        frame(camera, view = 'default', margin = 1.12) {
            const direction = (typeof view === 'string' ? VIEW_DIRECTIONS[view] : view) || description.view;
            posed.updateMatrixWorld(true);
            const pts = [];
            const tmp = new THREE.Vector3();
            content.traverse((o) => {
                if (!o.isMesh || !isVisible(o) || o.userData.hit) return;
                const a = o.geometry.attributes.position;
                const step = Math.max(1, Math.floor(a.count / 400));
                for (let i = 0; i < a.count; i += step) pts.push(tmp.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld).clone());
            });
            if (labelLayer.visible) parts.forEach((e) => { if (e.label && e.label.visible) pts.push(labelLayer.localToWorld(e.anchor.clone())); });
            const center = new THREE.Box3().setFromPoints(pts).getCenter(new THREE.Vector3());
            const dir = v3(direction).normalize();
            // camera basis: looks along -dir, up as close to +y as possible
            const upRef = Math.abs(dir.y) > 0.99 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
            const right = new THREE.Vector3().crossVectors(upRef, dir).normalize();
            const up = new THREE.Vector3().crossVectors(dir, right).normalize();
            const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov || 45) / 2) / margin;
            const tanH = tanV * (camera.aspect || 1);
            // distance that fits every point; then shift the target so the projection is centred, and fit again
            const fit = () => pts.reduce((d, q) => {
                const p = q.clone().sub(center);
                const z = p.dot(dir);
                return Math.max(d, z + Math.abs(p.dot(right)) / tanH, z + Math.abs(p.dot(up)) / tanV);
            }, 0);
            let dist = fit();
            for (let k = 0; k < 2; k++) {
                let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
                pts.forEach((q) => {
                    const p = q.clone().sub(center);
                    const w = dist - p.dot(dir);
                    const sx = p.dot(right) / w, sy = p.dot(up) / w;
                    x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
                });
                center.addScaledVector(right, (x0 + x1) / 2 * dist).addScaledVector(up, (y0 + y1) / 2 * dist);
                dist = fit();
            }
            camera.up.copy(Math.abs(dir.y) > 0.99 ? up : new THREE.Vector3(0, 1, 0));
            camera.position.copy(center).add(dir.clone().multiplyScalar(dist));
            camera.near = dist / 100;
            camera.far = dist * 10;
            camera.lookAt(center);
            camera.updateProjectionMatrix();
            return center;
        },
        /**
         * Mark for a selection: a dark outline around every mesh of the parts, and their
         * colour pulls towards opts.color (default yellow).
         * pulse(phase 0..1) makes it pulse; without pulse() calls the mark stays at full
         * strength. Replaces the previous mark; null / [] removes it.
         */
        setMarked(ids, markOpts = {}) {
            clearMark();
            mark.color.set(markOpts.color ?? MARK_COLOR);
            mark.width = markOpts.width ?? api.bounds().radius * 0.012;
            new Set([].concat(ids ?? [])).forEach((id) => {
                const e = parts.get(id);
                if (!e) return;
                mark.ids.push(id);
                e.meshes.forEach((m) => {
                    if (m.userData.hit) return;
                    const shell = new THREE.Mesh(inflatedGeometry(m.geometry, mark.width), mark.outline);
                    shell.name = `mark:${id}`;
                    shell.raycast = noRaycast;
                    shell.renderOrder = -1;
                    m.add(shell);
                    mark.shells.push(shell);
                });
                Object.values(e.materials).forEach((mat) => {
                    if (!mat.userData.baseColor) mat.userData.baseColor = mat.color.clone();
                    mark.materials.push(mat);
                });
            });
            api.marked = [...mark.ids];
            api.pulse(1);
        },
        marked: [],
        /** Phase of the pulsing mark, 0..1 (0 and 1 = strongest). */
        pulse(phase) {
            const k = 0.5 + 0.5 * Math.cos(2 * Math.PI * (+phase || 0));
            mark.materials.forEach((mat) => {
                mat.color.copy(mat.userData.baseColor).lerp(mark.color, 0.5 + 0.45 * k);
                mat.emissive.copy(mark.color).multiplyScalar(0.35 * k);
            });
        },
        /**
         * Arrows for the direction each part moves when deflected to f (-1..1), drawn on top
         * of everything: map { id: f }; parts with f 0, unknown or not movable get none.
         * Replaces the previous arrows. Returns the ids that got an arrow.
         */
        setMotionArrows(map) {
            clearArrows();
            root.updateMatrixWorld(true);
            const size = api.bounds().radius * 0.17;
            const out = [];
            Object.entries(map || {}).forEach(([id, f]) => {
                const e = parts.get(id);
                if (!e?.part.movable || !f) return;
                const joint = e.part.joints[0];
                const turn = jointAngle(joint, f) - jointAngle(joint, 0);
                if (Math.abs(turn) < 1e-6) return;
                // centre of the moving meshes in the neutral position, in the model frame
                // (at full deflection a flap's centre swings forward and the arrow would too)
                const deflection = e.deflection;
                e.deflection = 0;
                applyDeflection(e);
                root.updateMatrixWorld(true);
                const box = new THREE.Box3();
                // the meshes of joint 0 only (they come first): a part with a joint on each wing
                // (one servo for both ailerons) would otherwise centre the arrow on the fuselage
                // and not a click volume (material 'hit'), which may reach far beyond the surface
                e.meshes.slice(0, joint.meshes.length).filter((m) => !m.userData.hit).forEach((m) => box.expandByObject(m));
                e.deflection = deflection;
                applyDeflection(e);
                if (box.isEmpty()) return;
                const centre = posed.worldToLocal(box.getCenter(new THREE.Vector3()));
                const dir = v3(joint.axis).normalize().cross(centre.clone().sub(v3(joint.origin)));
                if (dir.lengthSq() < 1e-12) return;
                dir.normalize().multiplyScalar(Math.sign(turn));
                const arrow = motionArrow(size, arrows);
                arrow.name = `motion:${id}`;
                arrow.quaternion.setFromUnitVectors(Y, dir);
                arrow.position.copy(centre).addScaledVector(dir, size * 0.12);
                arrows.group.add(arrow);
                out.push(id);
            });
            api.arrows = out;
            return out;
        },
        arrows: [],
        dispose() {
            clearMark();
            clearArrows();
            parts.forEach(removeLabel);
            disposables.forEach((d) => d.dispose());
            root.removeFromParent();
        },
    };

    // ---------------------------------------------------------------- mark and motion arrows
    const mark = { ids: [], shells: [], materials: [], color: new THREE.Color(MARK_COLOR), width: 0,
        outline: new THREE.MeshBasicMaterial({ color: MARK_OUTLINE, side: THREE.BackSide }) };
    disposables.push(mark.outline);
    function clearMark() {
        mark.shells.forEach((s) => { s.removeFromParent(); s.geometry.dispose(); });
        mark.materials.forEach((mat) => {
            mat.color.copy(mat.userData.baseColor);
            mat.emissive.set(0);
        });
        mark.ids = [];
        mark.shells = [];
        mark.materials = [];
        api.marked = [];
    }
    const arrows = {
        group: new THREE.Group(),
        material: new THREE.MeshBasicMaterial({ color: ARROW_COLOR, depthTest: false, depthWrite: false, transparent: true,
            side: THREE.DoubleSide }),
        fill: new THREE.MeshBasicMaterial({ color: ARROW_FILL, depthTest: false, depthWrite: false, transparent: true,
            opacity: 0.9, side: THREE.DoubleSide }),
        outline: arrowShape(0),
        inner: arrowShape(0.035),
    };
    arrows.group.name = 'motionArrows';
    posed.add(arrows.group);
    disposables.push(arrows.material, arrows.fill, arrows.outline, arrows.inner);
    function clearArrows() {
        arrows.group.clear();
        api.arrows = [];
    }

    return api;
}

// Copy of a geometry with every vertex moved out along its normal (outline shell)
function inflatedGeometry(geometry, width) {
    const g = geometry.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    const p = g.attributes.position;
    const n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
        p.setXYZ(i, p.getX(i) + n.getX(i) * width, p.getY(i) + n.getY(i) * width, p.getZ(i) + n.getZ(i) * width);
    }
    p.needsUpdate = true;
    g.computeBoundingSphere();
    return g;
}

/*
 * Flat arrow along +Y from 0 to 1 in the XY plane: shaft half width w, head half width hw,
 * head length hl. inset > 0 gives the same arrow shrunk by that margin (the fill inside the
 * outline).
 */
function arrowShape(inset = 0) {
    const w = 0.09 - inset, hw = 0.3 - inset * 2.2, hl = 0.42 - inset * 0.6;
    const y0 = inset, tip = 1 - inset * 2.2, neck = 1 - hl;
    const shape = new THREE.Shape();
    shape.moveTo(-w, y0);
    shape.lineTo(w, y0);
    shape.lineTo(w, neck);
    shape.lineTo(hw, neck);
    shape.lineTo(0, tip);
    shape.lineTo(-hw, neck);
    shape.lineTo(-w, neck);
    shape.closePath();
    return new THREE.ShapeGeometry(shape);
}

// Arrow along +Y, length `size`: a flat outline arrow (geometries shared between arrows) that
// turns about its own axis to face the camera (faceArrows)
function motionArrow(size, arrows) {
    const holder = new THREE.Group();
    const flat = new THREE.Group();
    flat.name = 'arrowFace';
    [[arrows.outline, arrows.material, 12], [arrows.inner, arrows.fill, 13]].forEach(([geo, material, order]) => {
        const m = new THREE.Mesh(geo, material);
        m.renderOrder = order;
        m.raycast = noRaycast;
        flat.add(m);
    });
    holder.add(flat);
    holder.scale.setScalar(size);
    return holder;
}

// Turn every flat arrow about its axis so its face looks at the camera
function faceArrows(group, camera) {
    const c = new THREE.Vector3();
    group.children.forEach((holder) => {
        const flat = holder.getObjectByName('arrowFace');
        if (!flat) return;
        holder.updateMatrixWorld(true);
        holder.worldToLocal(c.copy(camera.position));
        flat.rotation.y = Math.atan2(c.x, c.z);
    });
}

/*
 * Move label rectangles apart until none overlap. items: [{ ax, ay, w, h }] in
 * pixels (anchor = wanted centre); sets x, y on each. Overlaps are resolved
 * along the axis with the smaller overlap, half for each label; labels stay
 * inside the width x height view. Deterministic.
 */
function declutterLabels(items, width, height, pad = 2) {
    items.forEach((it) => { it.x = it.ax; it.y = it.ay; });
    const clamp = (it) => {
        it.x = Math.min(Math.max(it.x, it.w / 2), Math.max(it.w / 2, width - it.w / 2));
        it.y = Math.min(Math.max(it.y, it.h / 2), Math.max(it.h / 2, height - it.h / 2));
    };
    items.forEach(clamp);
    for (let iter = 0; iter < 400; iter++) {
        let moved = false;
        for (let i = 0; i < items.length; i++) {
            for (let j = i + 1; j < items.length; j++) {
                if (!pushApart(items[i], items[j], j - i, pad)) continue;
                moved = true;
                clamp(items[i]);
                clamp(items[j]);
            }
        }
        if (!moved) break;
    }
    return items;
}

// Move two overlapping label rectangles apart (b after a in the list by `order` places, which
// settles ties). Returns false when they do not overlap.
function pushApart(a, b, order, pad) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const ox = (a.w + b.w) / 2 + pad - Math.abs(dx);
    const oy = (a.h + b.h) / 2 + pad - Math.abs(dy);
    if (ox <= 0 || oy <= 0) return false;
    if (oy <= ox) {
        const s = Math.sign(dy) || Math.sign((b.ay - a.ay) || (b.ax - a.ax) || order);
        a.y -= s * (oy / 2 + 0.01);
        b.y += s * (oy / 2 + 0.01);
    } else {
        const s = Math.sign(dx) || Math.sign((b.ax - a.ax) || order);
        a.x -= s * (ox / 2 + 0.01);
        b.x += s * (ox / 2 + 0.01);
    }
    return true;
}

// Rectangles { x, y, w, h } (centre, size) closer than pad
const overlap = (a, b, pad) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + pad && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + pad;

/*
 * Put labels, the widest first, on the spot nearest to their anchor that touches none of the
 * `taken` rectangles ({ x, y, w, h }) and no label placed before; sets x, y. That spot is on the
 * anchor or against the edge of a rectangle or of the view. Without a free spot: on the anchor.
 */
function placeLabels(items, taken, width, height, pad) {
    const placed = [...taken];
    [...items].sort((a, b) => b.w - a.w).forEach((it) => {
        const spots = (axis, side, length) => {
            const min = it[side] / 2, max = Math.max(min, length - min);
            const edges = placed.flatMap((r) => [-1, 1].map((s) => r[axis] + s * ((r[side] + it[side]) / 2 + pad)));
            return [Math.min(Math.max(it[`a${axis}`], min), max), ...edges.filter((v) => v >= min && v <= max)];
        };
        const xs = spots('x', 'w', width), ys = spots('y', 'h', height);
        [it.x, it.y] = [xs[0], ys[0]];
        let best = Infinity;
        for (const x of xs) {
            for (const y of ys) {
                const d = Math.hypot(x - it.ax, y - it.ay);
                // 0.01: a label against an edge does not overlap it
                if (d >= best || placed.some((r) => overlap(r, { ...it, x, y }, pad - 0.01))) continue;
                best = d;
                [it.x, it.y] = [x, y];
            }
        }
        placed.push(it);
    });
}

function isVisible(obj) {
    for (let o = obj; o; o = o.parent) if (!o.visible) return false;
    return true;
}

// A surface moves to a new deflection like a servo: once, full throw 0 -> 1 in EASE_MS, then
// it stays. One animation step from cur towards target by at most dt / EASE_MS.
const EASE_MS = 300;
function stepTowards(cur, target, dt) {
    const max = dt / EASE_MS;
    const d = target - cur;
    return Math.abs(d) <= max ? target : cur + Math.sign(d) * max;
}

/** Lights matching the configurator's light theme. */
function addDefaultLights(scene) {
    const hemi = new THREE.HemisphereLight(0xffffff, 0x9aa0a8, 1.9);
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(1.5, 3, 2);
    const fill = new THREE.DirectionalLight(0xffffff, 0.6);
    fill.position.set(-2, 1, -1.5);
    scene.add(hemi, key, fill);
    return [hemi, key, fill];
}

export { createVehicleModel, addDefaultLights, declutterLabels, placeLabels, labelLayout, stepTowards, EASE_MS };
