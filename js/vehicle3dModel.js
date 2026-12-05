'use strict';

/*
 * Procedural 3D vehicle description: turns a mixer preset (js/model.js) or a
 * servo wizard build (js/servoWizardGenerator.js) into a list of parts with
 * shapes, hinges, throws, labels and servo / motor references.
 *
 * Pure module: no three.js, no DOM. js/vehicle3dScene.js builds the meshes.
 *
 * Model frame (metres): +X right (starboard), +Y up, +Z aft. The nose points
 * to -Z. Origin roughly at the wing root leading edge / frame centre.
 *
 * Description: { type, name, generic, parts: [part], airframe: [shape], view: [x, y, z], mount? }
 * mount (airplanes): [x, 0, z] where an FC sits, on top of the airframe above that point
 * Part: {
 *   id, role, kind, side ('L'|'R'|null), label, servo (number|null),
 *   motor (1-based motor rule index|null), spin ('cw'|'ccw'|null, seen from above),
 *   spinIrrelevant (multirotor motor with yaw weight 0: the direction does not matter to the mixer),
 *   color, movable, rest (deflection shown after reset), labelAt: [x, y, z],
 *   meshes: [shape]            static meshes of the part (model frame),
 *   joints: [joint]            hinged meshes, all driven by the same deflection,
 *   attach: partId|undefined   static meshes ride on that part's first joint,
 *   rotor: { origin, axis, r } spinning disc of a motor,
 * }
 * Joint: { origin, axis (unit), range: [deg at -1, deg at +1], neutral (deg at 0),
 *          sign (+1|-1, applied to the deflection), meshes: [shape], parent?: partId }
 * The axis is chosen so that a positive angle (right-hand rule) is the
 * surface's positive direction, i.e. the generator's convention:
 *   flap: +1 = trailing edge up, side: +1 = trailing edge right, ext: +1 = extended,
 *   tilt / pan / roll: +1 = up / right / right.
 * Shapes: loft, panel, cylinder, box, disc, sphere, duct (see the builders below).
 */

import { generate, isFlyingWing } from './servoWizardGenerator.js';
import { AVATAR_COLORS } from './servoWizardAvatar.js';

// js/model.js:52
const PLATFORM = { MULTIROTOR: 0, AIRPLANE: 1, HELICOPTER: 2, TRICOPTER: 3, ROVER: 4, BOAT: 5 };

// Servo mixer inputs, src/main/flight/servos.h:27-86
const IN = {
    ROLL: 0, PITCH: 1, YAW: 2, THROTTLE: 3, RC_ROLL: 4, RC_PITCH: 5, RC_YAW: 6, RC_THROTTLE: 7,
    GIMBAL_PITCH: 12, GIMBAL_ROLL: 13, FLAPS: 14,
    ROLL_PLUS: 23, ROLL_MINUS: 24, PITCH_PLUS: 25, PITCH_MINUS: 26, YAW_PLUS: 27, YAW_MINUS: 28,
    HT_PAN: 39, HT_TILT: 40, HT_ROLL: 41,
};

const COLORS = Object.assign({}, AVATAR_COLORS, {
    elevonL: AVATAR_COLORS.aileronL,
    elevonR: AVATAR_COLORS.aileronR,
    cw: '#f08c00',
    ccw: '#1c7ed6',
    motor: '#868e96',
    steer: AVATAR_COLORS.rudder,
});

// ---------------------------------------------------------------- vectors

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (a, b, t) => add(a, mul(sub(b, a), t));
const mirror = (a) => [-a[0], a[1], a[2]];
const rad = (deg) => deg * Math.PI / 180;

// Rotate p about the axis through origin by deg (right-hand rule, Rodrigues).
function rotatePoint(p, origin, axis, deg) {
    const k = unit(axis), v = sub(p, origin), a = rad(deg);
    const c = Math.cos(a), s = Math.sin(a);
    const r = add(add(mul(v, c), mul(cross(k, v), s)), mul(k, dot(k, v) * (1 - c)));
    return add(r, origin);
}

// Joint angle in degrees for a deflection f in -1..+1, piecewise linear
// through (-1, range[0]), (0, neutral), (+1, range[1]).
function jointAngle(joint, f) {
    const x = Math.max(-1, Math.min(1, (+f || 0) * (joint.sign || 1)));
    const n = joint.neutral ?? (joint.range[0] + joint.range[1]) / 2;
    return x >= 0 ? n + x * (joint.range[1] - n) : n - x * (joint.range[0] - n);
}

function deflectPoint(p, joint, f) {
    return rotatePoint(p, joint.origin, joint.axis, jointAngle(joint, f));
}

// ---------------------------------------------------------------- airfoil

/*
 * Section offsets in chord units at chord fraction x: [upper, lower] along the
 * panel's up vector. Symmetric NACA 4-digit thickness (closed trailing edge)
 * plus a NACA camber line with its maximum at 40 % chord.
 */
function airfoilOffsets(x, t, camber) {
    const xx = Math.max(0, Math.min(1, x));
    const yt = 5 * t * (0.2969 * Math.sqrt(xx) - 0.1260 * xx - 0.3516 * xx * xx + 0.2843 * xx ** 3 - 0.1036 * xx ** 4);
    const p = 0.4, m = camber || 0;
    const yc = xx < p ? m / (p * p) * (2 * p * xx - xx * xx) : m / ((1 - p) ** 2) * ((1 - 2 * p) + 2 * p * xx - xx * xx);
    return [yc + yt, yc - yt];
}

// Point on a panel section: le/te of the section, chord fraction x, 'upper'|'lower'|'mean'
function panelPoint(panel, le, te, x, where) {
    const chordVec = sub(te, le);
    const chord = len(chordVec);
    const n = sectionUp(panel, chordVec);
    let off;
    if (panel.profile === 'flat') {
        off = where === 'upper' ? panel.thick / 2 : where === 'lower' ? -panel.thick / 2 : 0;
    } else {
        const [u, l] = airfoilOffsets(x, panel.t, panel.camber);
        off = (where === 'upper' ? u : where === 'lower' ? l : (u + l) / 2) * chord;
    }
    return add(add(le, mul(chordVec, x)), mul(n, off));
}

// The panel's up vector made perpendicular to the chord
function sectionUp(panel, chordVec) {
    const c = unit(chordVec);
    return unit(sub(panel.up, mul(c, dot(panel.up, c))));
}

// ---------------------------------------------------------------- shapes

const loft = (stations, material = 'body', extra = {}) => Object.assign({ type: 'loft', stations, material }, extra);
const cylinder = (from, to, r, material = 'dark', extra = {}) => Object.assign({ type: 'cylinder', from, to, r, material }, extra);
const box = (center, size, material = 'body', extra = {}) => Object.assign({ type: 'box', center, size, material }, extra);
const disc = (center, normal, r, material = 'prop', extra = {}) => Object.assign({ type: 'disc', center, normal, r, material }, extra);
const sphere = (center, r, material = 'dark', extra = {}) => Object.assign({ type: 'sphere', center, r, material }, extra);
const duct = (from, to, r, thick, material = 'dark') => ({ type: 'duct', from, to, r, thick, material });

/*
 * Lifting surface (wing, stabiliser, fin, V-tail panel). Defined for the right
 * side; side 'L' mirrors x. at(side, s) gives leading and trailing edge at span
 * fraction s (0 = root, 1 = tip).
 */
function liftingSurface(cfg) {
    const d = Object.assign({ sweep: 0, t: 0.12, camber: 0.02, spanDir: [1, 0, 0], up: [0, 1, 0] }, cfg);
    d.spanDir = unit(d.spanDir);
    const m = (v, side) => (side === 'L' ? mirror(v) : v);
    d.at = (side, s) => {
        const dist = s * d.halfSpan;
        const le = add(add(m(d.root, side), mul(m(d.spanDir, side), dist)), [0, 0, dist * Math.tan(rad(d.sweep))]);
        const chord = d.rootChord + (d.tipChord - d.rootChord) * s;
        return { le, te: add(le, [0, 0, chord]) };
    };
    d.upFor = (side) => m(d.up, side);
    d.panel = (side, s0, s1, cut, extra = {}) => {
        const r = d.at(side, s0), tp = d.at(side, s1);
        return Object.assign({ type: 'panel', root: r, tip: tp, up: d.upFor(side), t: d.t, camber: d.camber,
            cut: cut || [0, 1], material: 'body' }, extra);
    };
    return d;
}

// dihedral angle (deg) -> span direction and up vector for the right side
function dihedral(deg) {
    const a = rad(deg);
    return { spanDir: [Math.cos(a), Math.sin(a), 0], up: [-Math.sin(a), Math.cos(a), 0] };
}

const GAP = 0.003; // m, visible slot between neighbouring surfaces

/*
 * Hinged trailing edge surface on a lifting surface: panel from span a..b
 * behind the hinge line at chord fraction `hinge`. Returns the joint.
 * kind 'flap' orients the axis for "+ = trailing edge up" (axis x < 0),
 * kind 'side' for "+ = trailing edge right" (axis y > 0).
 */
function trailingEdgeJoint(def, side, a, b, hinge, kind, range, extra = {}) {
    const g = GAP / def.halfSpan;
    const s0 = Math.min(a + g, b), s1 = Math.max(b - g, s0);
    const r = def.at(side, s0), tp = def.at(side, s1);
    const panel = def.panel(side, s0, s1, [hinge + 0.006, 1], { material: 'part' });
    const from = panelPoint(panel, r.le, r.te, hinge, 'mean');
    const to = panelPoint(panel, tp.le, tp.te, hinge, 'mean');
    return makeHingeJoint(from, to, kind, range, [panel], extra);
}

function makeHingeJoint(from, to, kind, range, meshes, extra = {}) {
    let axis = unit(sub(to, from));
    if (kind === 'side' ? axis[1] < 0 : axis[0] > 0) axis = mul(axis, -1);
    return Object.assign({ origin: from, axis, range, neutral: 0, sign: 1, meshes, hinge: { from, to } }, extra);
}

// Main structure of a lifting surface with the trailing edge cut away where
// hinged surfaces sit. cuts: [{ span: [a, b], hinge }]
function structurePanels(def, side, cuts) {
    const points = new Set([0, 1]);
    cuts.forEach((c) => { points.add(c.span[0]); points.add(c.span[1]); });
    const sorted = [...points].filter((p) => p >= 0 && p <= 1).sort((x, y) => x - y);
    const out = [];
    for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i], b = sorted[i + 1];
        if (b - a < 1e-6) continue;
        const mid = (a + b) / 2;
        const c = cuts.find((k) => mid > k.span[0] && mid < k.span[1]);
        out.push(def.panel(side, a, b, [0, c ? c.hinge : 1]));
    }
    return out;
}

function midTE(def, side, a, b, lift = 0.02) {
    const r = def.at(side, (a + b) / 2);
    return add(add(r.te, mul(def.upFor(side), lift)), [0, 0, 0.03]);
}

// ---------------------------------------------------------------- rule access

const ruleValue = (rule, getter, key) => {
    if (rule && typeof rule[getter] === 'function') return +rule[getter]();
    return +((rule && rule[key]) ?? 0);
};
const motorRule = (r) => ({
    throttle: ruleValue(r, 'getThrottle', 'throttle'),
    roll: ruleValue(r, 'getRoll', 'roll'),
    pitch: ruleValue(r, 'getPitch', 'pitch'),
    yaw: ruleValue(r, 'getYaw', 'yaw'),
});
const servoRule = (r) => ({
    target: ruleValue(r, 'getTarget', 'target'),
    input: ruleValue(r, 'getInput', 'input'),
    rate: ruleValue(r, 'getRate', 'rate'),
});

function inputAxis(input) {
    if ([IN.ROLL, IN.RC_ROLL, IN.ROLL_PLUS, IN.ROLL_MINUS].includes(input)) return 'roll';
    if ([IN.PITCH, IN.RC_PITCH, IN.PITCH_PLUS, IN.PITCH_MINUS].includes(input)) return 'pitch';
    if ([IN.YAW, IN.RC_YAW, IN.YAW_PLUS, IN.YAW_MINUS].includes(input)) return 'yaw';
    if (input === IN.FLAPS) return 'flaps';
    if (input === IN.GIMBAL_PITCH || input === IN.HT_TILT) return 'gimbalTilt';
    if (input === IN.GIMBAL_ROLL || input === IN.HT_ROLL) return 'gimbalRoll';
    if (input === IN.HT_PAN) return 'gimbalPan';
    return 'other';
}

/*
 * Servo mixer -> one entry per servo target with the axes it follows, sorted
 * by servo number. Rules with rate 0 are ignored (servos.c:170 ends the list
 * at the first one, the configurator does not send them).
 */
function servoTargets(servoMixer) {
    const map = new Map();
    (servoMixer || []).map(servoRule).forEach((r) => {
        if (!r.rate) return;
        if (!map.has(r.target)) map.set(r.target, { servo: r.target, axes: new Set(), rules: [] });
        const e = map.get(r.target);
        e.axes.add(inputAxis(r.input));
        e.rules.push(r);
    });
    return [...map.values()].sort((a, b) => a.servo - b.servo);
}

// Fixed-wing role of a servo from the axes it follows
function airplaneRole(axes) {
    const has = (a) => axes.has(a);
    if (has('roll') && has('pitch')) return 'elevon';
    if (has('pitch') && has('yaw')) return 'vtail';
    if (has('roll')) return 'aileron';
    if (has('pitch')) return 'elevator';
    if (has('yaw')) return 'rudder';
    if (has('flaps')) return 'flap';
    if (has('gimbalTilt')) return 'gimbalTilt';
    if (has('gimbalRoll')) return 'gimbalRoll';
    if (has('gimbalPan')) return 'gimbalPan';
    return 'free';
}

// ---------------------------------------------------------------- motors

const MR_RADIUS = { 3: 0.20, 4: 0.16, 6: 0.24, 8: 0.30 };

// Preset ids whose motor geometry the weights cannot tell (js/model.js)
const PRESET_HINTS = {
    17: { tiltRear: 'vtail' },                        // V-tail Quad: rear motors on a V
    22: { splitCoincident: true, tiltRear: 'atail' }, // A-tail Quad: rear pair side by side, yaw by tilt
};

/*
 * Multirotor / tricopter motor layout from the motor mixer:
 *   roll weight  > 0 -> motor on the left  (it speeds up to roll right)
 *   pitch weight > 0 -> motor at the rear  (it speeds up to pitch down)
 *   yaw weight   > 0 -> propeller turns counter-clockwise seen from above
 *     (it speeds up for a clockwise yaw request, docs/Mixer.md "YAW";
 *      the reaction torque of a CCW prop turns the frame clockwise),
 *   yaw weight   < 0 -> clockwise, 0 -> unknown (null).
 * Motors with the same roll/pitch weights are stacked coaxially, the first one
 * on top. Motors without roll and pitch weights go to the sides, right first.
 * opts.reversed (motor_direction_inverted) swaps all directions.
 */
function deriveMotorLayout(motorMixer, opts = {}) {
    const hints = opts.hints || {};
    const rules = (motorMixer || []).map(motorRule).map((r, i) => Object.assign(r, { index: i + 1 }))
        .filter((r) => r.throttle !== 0);
    const n = rules.length;
    const R = opts.radius || MR_RADIUS[n] || 0.18;
    const maxMag = Math.max(1e-9, ...rules.map((r) => Math.hypot(r.roll, r.pitch)));
    const maxX = Math.max(...rules.map((r) => Math.abs(r.roll) / maxMag * R));
    const keyOf = (r) => `${r.roll.toFixed(3)}/${r.pitch.toFixed(3)}`;
    const total = new Map();
    rules.forEach((r) => total.set(keyOf(r), (total.get(keyOf(r)) || 0) + 1));
    const seen = new Map();
    let unplaced = 0;
    return rules.map((r) => {
        let x = -r.roll / maxMag * R, z = r.pitch / maxMag * R;
        let derived = true, stack = 0;
        if (Math.hypot(r.roll, r.pitch) < 1e-6) {
            // no roll/pitch authority (e.g. Hex H centre motors): sides, right first
            x = (unplaced % 2 === 0 ? 1 : -1) * R * 0.8;
            z = 0;
            unplaced++;
            derived = false;
        } else {
            const key = keyOf(r);
            const count = seen.get(key) || 0;
            seen.set(key, count + 1);
            if (hints.splitCoincident && total.get(key) > 1) {
                // side by side instead of stacked; first one on the left, as
                // resources/motor_order/atail_quad.svg draws the A-tail (M1 rear left, M3 rear right)
                x = (count === 0 ? -1 : 1) * 0.67 * maxX;
                derived = false;
            } else {
                stack = count;
            }
        }
        let spin = r.yaw > 0 ? 'ccw' : r.yaw < 0 ? 'cw' : null;
        if (spin && opts.reversed) spin = spin === 'cw' ? 'ccw' : 'cw';
        return { index: r.index, rule: { throttle: r.throttle, roll: r.roll, pitch: r.pitch, yaw: r.yaw },
            x, z, stack, spin, derived };
    });
}

/*
 * Fixed-wing motors: one motor on the centre line; with several, the yaw
 * weight tells the side (yaw > 0 speeds up for a yaw to the right, so that
 * motor sits on the left wing). The propeller direction is not in the mixer.
 */
function airplaneMotors(motorMixer) {
    const rules = (motorMixer || []).map(motorRule).map((r, i) => Object.assign(r, { index: i + 1 }))
        .filter((r) => r.throttle !== 0);
    if (rules.length <= 1) return rules.map((r) => ({ index: r.index, side: null, rule: r }));
    let alt = 0;
    return rules.map((r) => {
        let side = r.yaw > 0 ? 'L' : r.yaw < 0 ? 'R' : null;
        if (!side) side = (alt++ % 2 === 0) ? 'L' : 'R';
        return { index: r.index, side, rule: r };
    });
}

// ---------------------------------------------------------------- part helpers

function makePart(p) {
    return Object.assign({ side: null, label: null, servo: null, motor: null, spin: null, color: COLORS.option,
        meshes: [], joints: [], rest: 0, kind: 'static' }, p, { movable: !!(p.joints && p.joints.length) });
}

/*
 * Motor with propeller. axis: thrust direction (unit), at: hub position.
 * Returns the meshes and the rotor description.
 */
function propellerMeshes(at, axis, r, opts = {}) {
    const a = unit(axis);
    const bell = opts.bell ?? r * 0.13;
    const meshes = [];
    const base = sub(at, mul(a, bell * 1.4));
    meshes.push(cylinder(base, sub(at, mul(a, bell * 0.25)), bell * 0.75, 'motor'));
    meshes.push(cylinder(sub(at, mul(a, bell * 0.25)), add(at, mul(a, bell * 0.2)), bell * 0.3, 'metal'));
    // two-blade propeller across the hub as a thin plate, the scene spins it
    const ref = Math.abs(a[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const bladeDir = unit(cross(a, ref));
    const chordDir = unit(cross(a, bladeDir));
    const w = Math.max(0.006, r * 0.09);
    const hubPt = add(at, mul(a, 0.002));
    const end = (k) => add(hubPt, mul(bladeDir, k * r * 0.96));
    meshes.push({ type: 'panel', root: { le: add(end(-1), mul(chordDir, -w / 2)), te: add(end(-1), mul(chordDir, w / 2)) },
        tip: { le: add(end(1), mul(chordDir, -w / 2)), te: add(end(1), mul(chordDir, w / 2)) },
        up: a, profile: 'flat', thick: Math.max(0.0015, r * 0.012), cut: [0, 1], material: 'blade', rotor: true });
    meshes.push(disc(add(at, mul(a, 0.001)), a, r, 'prop', { rotor: true }));
    return { meshes, rotor: { origin: at, axis: a, r } };
}

function motorPart(index, at, axis, r, spin, extra = {}) {
    const { meshes, rotor } = propellerMeshes(at, axis, r, extra);
    return makePart(Object.assign({ id: `motor${index}`, role: 'motor', kind: 'motor', motor: index, spin,
        label: index ? `M${index}` : null, color: spin ? COLORS[spin] : COLORS.motor, meshes, rotor,
        labelAt: add(at, mul(unit(axis), r * 0.35 + 0.02)) }, extra.part || {}));
}

const servoLabel = (servo) => (servo === null || servo === undefined ? null : `S${servo}`);

// ---------------------------------------------------------------- fixed wing

const RANGES = {
    aileron: [-20, 25], elevon: [-25, 25], flap: [-50, 20], elevator: [-20, 20], vtail: [-25, 25],
    rudder: [-30, 30], spoiler: [0, 75],
};

/*
 * Airframe dimensions per style (metres, rough scale models):
 * trainer 1.4 m, flying wing 1.2 m, glider 3.0 m, motor glider 2.5 m, jet 1.0 m.
 */
function airplaneGeometry(style, tail) {
    if (style === 'wing') {
        const wing = liftingSurface(Object.assign({ root: [0, 0, -0.17], halfSpan: 0.6, rootChord: 0.36, tipChord: 0.16,
            sweep: 28, t: 0.11, camber: 0.01 }, dihedral(1)));
        const tip = wing.at('R', 1);
        return {
            wing,
            winglet: liftingSurface({ root: add(tip.le, [0, 0, 0.03]), halfSpan: 0.11, rootChord: 0.13, tipChord: 0.07,
                sweep: 35, spanDir: [0.15, 1, 0], up: [1, -0.15, 0], t: 0.09, camber: 0 }),
            // only with a yaw servo: fin on the rear centre body, behind the mast foot (z 0.05) and with its
            // trailing edge at z 0.20..0.205, about 3 cm ahead of the pusher propeller (z 0.23)
            fin: liftingSurface({ root: [0, 0.02, 0.07], halfSpan: 0.15, rootChord: 0.13, tipChord: 0.065, sweep: 25,
                spanDir: [0, 1, 0], up: [1, 0, 0], t: 0.09, camber: 0 }),
            body: [loft([
                { z: -0.30, w: 0.0, h: 0.0, y: 0.0 }, { z: -0.27, w: 0.06, h: 0.045, y: 0.005 },
                { z: -0.18, w: 0.10, h: 0.075, y: 0.012 }, { z: 0.05, w: 0.11, h: 0.07, y: 0.01 },
                { z: 0.17, w: 0.07, h: 0.04, y: 0.005 }, { z: 0.20, w: 0.04, h: 0.02, y: 0.004 },
            ]), loft([{ z: -0.23, w: 0, h: 0, y: 0.04 }, { z: -0.19, w: 0.05, h: 0.03, y: 0.045 },
                { z: -0.10, w: 0.06, h: 0.035, y: 0.046 }, { z: -0.04, w: 0, h: 0, y: 0.044 }], 'canopy')],
            nose: [0, 0.005, -0.30], tailEnd: [0, 0.005, 0.2], bottomY: -0.03, gimbalAt: [0, -0.035, -0.22],
            mastAt: [0, 0.03, 0.05], gearAt: { nose: [0, -0.03, -0.2], mains: [[0.08, -0.03, 0.08]] },
        };
    }
    if (style === 'jet') {
        const wing = liftingSurface(Object.assign({ root: [0, -0.005, -0.12], halfSpan: 0.5, rootChord: 0.42, tipChord: 0.14,
            sweep: 35, t: 0.08, camber: 0.01 }, dihedral(-1)));
        const g = {
            wing,
            stab: liftingSurface(Object.assign({ root: [0, 0.012, 0.40], halfSpan: 0.22, rootChord: 0.17, tipChord: 0.07,
                sweep: 35, t: 0.08, camber: 0 }, dihedral(0))),
            fin: liftingSurface({ root: [0, 0.055, 0.34], halfSpan: 0.19, rootChord: 0.22, tipChord: 0.08, sweep: 45,
                spanDir: [0, 1, 0], up: [1, 0, 0], t: 0.08, camber: 0 }),
            body: [loft([
                { z: -0.66, w: 0, h: 0, y: 0 }, { z: -0.6, w: 0.045, h: 0.05, y: 0.002 },
                { z: -0.45, w: 0.10, h: 0.11, y: 0.008 }, { z: -0.2, w: 0.13, h: 0.13, y: 0.01 },
                { z: 0.2, w: 0.12, h: 0.12, y: 0.01 }, { z: 0.5, w: 0.09, h: 0.09, y: 0.012 },
                { z: 0.62, w: 0.085, h: 0.085, y: 0.012 },
            ]), loft([{ z: -0.5, w: 0, h: 0, y: 0.05 }, { z: -0.44, w: 0.06, h: 0.05, y: 0.06 },
                { z: -0.3, w: 0.075, h: 0.06, y: 0.065 }, { z: -0.15, w: 0.05, h: 0.04, y: 0.06 },
                { z: -0.08, w: 0, h: 0, y: 0.057 }], 'canopy'),
            // intakes
            loft([{ z: -0.22, w: 0.0, h: 0.0, y: -0.01, x: 0.07 }, { z: -0.2, w: 0.045, h: 0.06, y: -0.01, x: 0.07 },
                { z: 0.05, w: 0.04, h: 0.055, y: -0.005, x: 0.062 }, { z: 0.15, w: 0, h: 0, y: 0, x: 0.055 }]),
            loft([{ z: -0.22, w: 0.0, h: 0.0, y: -0.01, x: -0.07 }, { z: -0.2, w: 0.045, h: 0.06, y: -0.01, x: -0.07 },
                { z: 0.05, w: 0.04, h: 0.055, y: -0.005, x: -0.062 }, { z: 0.15, w: 0, h: 0, y: 0, x: -0.055 }])],
            nose: [0, 0, -0.66], tailEnd: [0, 0.012, 0.62], bottomY: -0.055, gimbalAt: [0, -0.06, -0.42],
            mastAt: [0, 0.07, 0.1], gearAt: { nose: [0, -0.055, -0.40], mains: [[0.13, -0.03, 0.08]] },
        };
        if (tail === 'vtail') {
            delete g.stab; delete g.fin;
            g.vtail = liftingSurface(Object.assign({ root: [0, 0.03, 0.36], halfSpan: 0.24, rootChord: 0.22, tipChord: 0.08,
                sweep: 40, t: 0.08, camber: 0 }, dihedral(38)));
        }
        return g;
    }
    if (style === 'glider' || style === 'motorglider') {
        const half = style === 'glider' ? 1.5 : 1.25;
        const g = {
            wing: liftingSurface(Object.assign({ root: [0, 0.035, -0.1], halfSpan: half, rootChord: 0.22, tipChord: 0.09,
                sweep: 1, t: 0.12, camber: 0.035 }, dihedral(3))),
            body: [loft([
                { z: -0.56, w: 0, h: 0, y: -0.008 }, { z: -0.53, w: 0.05, h: 0.055, y: -0.006 },
                { z: -0.45, w: 0.085, h: 0.1, y: -0.002 }, { z: -0.3, w: 0.095, h: 0.11, y: 0 },
                { z: -0.12, w: 0.092, h: 0.105, y: 0.004 }, { z: 0.02, w: 0.075, h: 0.085, y: 0.01 },
                { z: 0.18, w: 0.048, h: 0.052, y: 0.016 }, { z: 0.5, w: 0.032, h: 0.036, y: 0.022 },
                { z: 0.88, w: 0.024, h: 0.028, y: 0.026 }, { z: 0.97, w: 0.012, h: 0.016, y: 0.027 },
            ]), loft([{ z: -0.47, w: 0, h: 0, y: 0.035 }, { z: -0.42, w: 0.06, h: 0.05, y: 0.042 },
                { z: -0.28, w: 0.074, h: 0.065, y: 0.046 }, { z: -0.16, w: 0.06, h: 0.05, y: 0.046 },
                { z: -0.1, w: 0, h: 0, y: 0.044 }], 'canopy')],
            nose: [0, -0.008, -0.56], tailEnd: [0, 0.027, 0.97], bottomY: -0.055, gimbalAt: [0, -0.058, -0.40],
            mastAt: [0, 0.045, 0.16], gearAt: style === 'glider'
                ? { mainCentre: [0, -0.055, -0.07] }
                : { nose: [0, -0.05, -0.42], mains: [[0.07, -0.04, 0.0]] },
        };
        if (tail === 'vtail') {
            g.vtail = liftingSurface(Object.assign({ root: [0, 0.03, 0.78], halfSpan: 0.32, rootChord: 0.17, tipChord: 0.1,
                sweep: 15, t: 0.09, camber: 0 }, dihedral(35)));
        } else {
            g.fin = liftingSurface({ root: [0, 0.035, 0.74], halfSpan: 0.26, rootChord: 0.2, tipChord: 0.13, sweep: 25,
                spanDir: [0, 1, 0], up: [1, 0, 0], t: 0.09, camber: 0 });
            const top = g.fin.at(null, 1);
            g.stab = liftingSurface(Object.assign({ root: add(top.le, [0, 0.008, 0.01]), halfSpan: 0.30, rootChord: 0.13,
                tipChord: 0.085, sweep: 3, t: 0.09, camber: 0 }, dihedral(0)));
        }
        return g;
    }
    // trainer
    const g = {
        wing: liftingSurface(Object.assign({ root: [0, 0.062, -0.1], halfSpan: 0.7, rootChord: 0.22, tipChord: 0.17,
            sweep: 0, t: 0.13, camber: 0.03 }, dihedral(3))),
        body: [loft([
            { z: -0.43, w: 0.07, h: 0.075, y: 0.0 }, { z: -0.38, w: 0.10, h: 0.11, y: 0.0 },
            { z: -0.22, w: 0.115, h: 0.13, y: 0.004 }, { z: 0.02, w: 0.11, h: 0.125, y: 0.006 },
            { z: 0.22, w: 0.075, h: 0.085, y: 0.014 }, { z: 0.46, w: 0.04, h: 0.05, y: 0.024 },
            { z: 0.6, w: 0.022, h: 0.03, y: 0.03 },
        ]), loft([{ z: -0.3, w: 0, h: 0, y: 0.05 }, { z: -0.26, w: 0.07, h: 0.06, y: 0.058 },
            { z: -0.12, w: 0.08, h: 0.07, y: 0.062 }, { z: -0.1, w: 0, h: 0, y: 0.062 }], 'canopy')],
        nose: [0, 0, -0.43], tailEnd: [0, 0.03, 0.6], bottomY: -0.06, gimbalAt: [0, -0.065, -0.3],
        mastAt: [0, 0.07, 0.15], gearAt: { nose: [0, -0.055, -0.36], mains: [[0.1, -0.05, -0.02]] },
    };
    if (tail === 'vtail') {
        g.vtail = liftingSurface(Object.assign({ root: [0, 0.03, 0.44], halfSpan: 0.24, rootChord: 0.16, tipChord: 0.1,
            sweep: 12, t: 0.09, camber: 0 }, dihedral(35)));
    } else {
        g.stab = liftingSurface(Object.assign({ root: [0, 0.03, 0.47], halfSpan: 0.26, rootChord: 0.13, tipChord: 0.1,
            sweep: 5, t: 0.09, camber: 0 }, dihedral(0)));
        g.fin = liftingSurface({ root: [0, 0.042, 0.45], halfSpan: 0.17, rootChord: 0.16, tipChord: 0.085, sweep: 32,
            spanDir: [0, 1, 0], up: [1, 0, 0], t: 0.09, camber: 0 });
    }
    return g;
}

const HINGE = { aileron: 0.75, elevon: 0.76, flap: 0.72, elevator: 0.64, vtail: 0.64, rudder: 0.6 };

/*
 * Fixed-wing airframe from a surface list.
 * spec: { style, tail ('conventional'|'vtail'|'none'), surfaces: [s], motors: [{ index, place, side }],
 *         labels: { [id]: text } }
 * surface s: { id, role, kind, side, span?, servo, label, both? (one servo, both wings, mirrored),
 *              index? (free channels), axis? (gimbal) }
 */
function buildAirplane(spec) {
    const g = airplaneGeometry(spec.style, spec.tail);
    const parts = [];
    const airframe = [].concat(g.body);
    const surfaces = spec.surfaces;
    const byRole = (role) => surfaces.filter((s) => s.role === role);
    const partBase = (s) => ({ id: s.id, role: s.role, kind: s.kind, side: s.side || null, servo: s.servo ?? null,
        label: s.label ?? servoLabel(s.servo), name: s.name });

    // ---- wing with trailing edge surfaces and spoilers
    const wingCuts = { L: [], R: [] };
    const teRoles = ['aileron', 'flap', 'elevon'];
    const teSurfaces = surfaces.filter((s) => teRoles.includes(s.role));
    for (const s of teSurfaces) {
        const sides = s.both || !s.side ? ['L', 'R'] : [s.side];
        sides.forEach((side) => wingCuts[side].push({ span: s.span, hinge: HINGE[s.role] }));
    }
    for (const side of ['L', 'R']) airframe.push(...structurePanels(g.wing, side, wingCuts[side]));
    if (g.winglet) {
        for (const side of ['L', 'R']) airframe.push(g.winglet.panel(side, 0, 1));
    }
    for (const s of teSurfaces) {
        // one servo for both sides, mirrored: the side `mirrorSide` (default right) moves the other way.
        // With the left side mirrored the right joint comes first (the motion arrow uses joint 0).
        const mirrorLeft = s.both && s.mirrored && s.mirrorSide === 'L';
        const sides = mirrorLeft ? ['R', 'L'] : (s.both || !s.side ? ['L', 'R'] : [s.side]);
        const joints = sides.map((side) => trailingEdgeJoint(g.wing, side, s.span[0], s.span[1], HINGE[s.role], 'flap',
            RANGES[s.role], { sign: s.both && s.mirrored && side === (s.mirrorSide || 'R') ? -1 : 1 }));
        const colorKey = s.role === 'elevon' ? 'elevon' : s.role;
        parts.push(makePart(Object.assign(partBase(s), { joints, segment: s.segment ?? null,
            color: COLORS[colorKey + (sides.length === 1 ? sides[0] : 'L')] || COLORS.aileronL,
            labelAt: midTE(g.wing, mirrorLeft ? 'R' : sides[sides.length - 1], s.span[0], s.span[1]) })));
    }
    for (const s of byRole('spoiler')) {
        const sides = s.side ? [s.side] : ['L', 'R'];
        const span = s.span || [0.25, 0.55];
        const joints = sides.map((side) => spoilerJoint(g.wing, side, span));
        parts.push(makePart(Object.assign(partBase(s), { joints, color: COLORS.spoiler, rest: -1,
            labelAt: add(spoilerJoint(g.wing, sides[sides.length - 1], span).origin, [0, 0.04, 0]) })));
    }

    // ---- tail
    // flying wing with a yaw servo: the fin on the rear centre body carries the rudder (+ = trailing edge right),
    // the rudder starts above the body
    const wingRudder = spec.style === 'wing' ? byRole('rudder')[0] : undefined;
    if (wingRudder) {
        const span = [0.1, 1];
        airframe.push(...structurePanels(g.fin, null, [{ span, hinge: HINGE.rudder }]));
        const joint = trailingEdgeJoint(g.fin, null, span[0], span[1], HINGE.rudder, 'side', RANGES.rudder);
        const mid = g.fin.at(null, 0.55);
        parts.push(makePart(Object.assign(partBase(wingRudder), { joints: [joint], color: COLORS.rudder,
            labelAt: add(mid.te, [0.03, 0, 0.01]) })));
    }
    if (g.vtail && spec.tail === 'vtail') {
        const panels = byRole('vtail');
        const cuts = (side) => panels.filter((p) => p.side === side || p.both).map(() => ({ span: [0.06, 1], hinge: HINGE.vtail }));
        for (const side of ['L', 'R']) airframe.push(...structurePanels(g.vtail, side, cuts(side)));
        for (const s of panels) {
            const sides = s.both ? ['L', 'R'] : [s.side];
            const joints = sides.map((side) => trailingEdgeJoint(g.vtail, side, 0.06, 1, HINGE.vtail, 'flap', RANGES.vtail));
            parts.push(makePart(Object.assign(partBase(s), { joints, color: COLORS['vtail' + (s.side || 'L')],
                labelAt: midTE(g.vtail, sides[0], 0.06, 1, 0.025) })));
        }
    } else if (g.stab && spec.tail !== 'none') {
        const elevators = byRole('elevator');
        const sidesOf = (s) => (s.side ? [s.side] : ['L', 'R']);
        for (const side of ['L', 'R']) {
            const cut = elevators.some((e) => sidesOf(e).includes(side)) ? [{ span: [0.04, 1], hinge: HINGE.elevator }] : [];
            airframe.push(...structurePanels(g.stab, side, cut));
        }
        for (const s of elevators) {
            const sides = sidesOf(s);
            // one joint per half: on a swept stabiliser the two hinge lines are not in line
            const joints = sides.map((side) => trailingEdgeJoint(g.stab, side, 0.04, 1, HINGE.elevator, 'flap', RANGES.elevator));
            parts.push(makePart(Object.assign(partBase(s), { joints, color: COLORS.elevator,
                labelAt: midTE(g.stab, sides[sides.length - 1], 0.04, 1, 0.025) })));
        }
        const rudders = byRole('rudder');
        const top = 1;
        airframe.push(...structurePanels(g.fin, null, rudders.length ? [{ span: [0.04, top], hinge: HINGE.rudder }] : []));
        for (const s of rudders.slice(0, 1)) {
            const joint = trailingEdgeJoint(g.fin, null, 0.04, top, HINGE.rudder, 'side', RANGES.rudder);
            const mid = g.fin.at(null, 0.55);
            parts.push(makePart(Object.assign(partBase(s), { joints: [joint], color: COLORS.rudder,
                labelAt: add(mid.te, [0.03, 0, 0.01]) })));
        }
    }

    // ---- drive
    for (const m of spec.motors || []) {
        parts.push(...airplaneMotorParts(g, spec, m));
    }

    // ---- options
    const gear = surfaces.find((s) => s.role === 'gear');
    if (gear) parts.push(gearPart(g, gear, partBase(gear)));
    const mast = surfaces.find((s) => s.role === 'motorMast' || s.role === 'edfMast');
    if (mast) parts.push(...mastParts(g, mast, partBase(mast), spec));
    parts.push(...gimbalParts(g.gimbalAt, surfaces.filter((s) => s.role === 'gimbal'), partBase));
    surfaces.filter((s) => s.role === 'free').forEach((s, i, list) => {
        parts.push(freePart(s, partBase(s), i, list.length, [0, g.bottomY - 0.12, 0.0]));
    });

    // where an FC would sit: above the wing root at mid chord
    const mount = [0, 0, g.wing.root[2] + g.wing.rootChord / 2];
    return { airframe, parts, mount };
}

function spoilerJoint(def, side, span) {
    const g = GAP / def.halfSpan;
    const s0 = span[0] + g, s1 = span[1] - g;
    const r = def.at(side, s0), tp = def.at(side, s1);
    const ref = def.panel(side, s0, s1);
    const lift = 0.0015;
    const up = def.upFor(side);
    const f0 = add(panelPoint(ref, r.le, r.te, 0.36, 'upper'), mul(up, lift));
    const t0 = add(panelPoint(ref, r.le, r.te, 0.52, 'upper'), mul(up, lift));
    const f1 = add(panelPoint(ref, tp.le, tp.te, 0.36, 'upper'), mul(up, lift));
    const t1 = add(panelPoint(ref, tp.le, tp.te, 0.52, 'upper'), mul(up, lift));
    const plate = { type: 'panel', root: { le: f0, te: t0 }, tip: { le: f1, te: t1 }, up, profile: 'flat', thick: 0.002,
        cut: [0, 1], material: 'part' };
    return Object.assign(makeHingeJoint(f0, f1, 'flap', RANGES.spoiler, [plate]), { neutral: undefined });
}

function airplaneMotorParts(g, spec, m) {
    const parts = airplaneMotorPartsRaw(g, spec, m);
    if (!m.index) parts.forEach((p) => { p.id = 'propeller'; p.motor = null; p.label = null; });
    return parts;
}

function airplaneMotorPartsRaw(g, spec, m) {
    if (m.place === 'nose') {
        const r = spec.style === 'trainer' ? 0.13 : 0.14;
        const at = add(g.nose, [0, 0, -0.035]);
        const spinner = loft([{ z: at[2] - 0.03, w: 0, h: 0, y: at[1] }, { z: at[2] - 0.015, w: 0.03, h: 0.03, y: at[1] },
            { z: at[2] + 0.025, w: 0.045, h: 0.045, y: at[1] }], 'metal');
        const p = motorPart(m.index, at, [0, 0, -1], r, null, { bell: 0.015 });
        p.meshes.push(spinner);
        return [p];
    }
    if (m.place === 'pusher') {
        const at = add(g.tailEnd, [0, 0, 0.03]);
        return [motorPart(m.index, at, [0, 0, 1], 0.11, null, { bell: 0.015 })];
    }
    if (m.place === 'pusherPod') {
        // pusher on a pylon above the fuselage behind the wing (the tail is in the way at the end)
        const h = 0.13;
        const at = add(g.mastAt, [0, h, 0.03]);
        const p = motorPart(m.index, at, [0, 0, 1], 0.1, null, { bell: 0.014 });
        p.meshes.push(box(add(g.mastAt, [0, h / 2, 0]), [0.012, h, 0.04], 'body'));
        return [p];
    }
    if (m.place === 'tailEdf') {
        const at = g.tailEnd;
        const p = makePart({ id: `motor${m.index}`, role: 'motor', kind: 'motor', motor: m.index, label: `M${m.index}`,
            color: COLORS.motor, meshes: [duct(add(at, [0, 0, -0.06]), add(at, [0, 0, 0.005]), 0.04, 0.006, 'metal'),
                disc(add(at, [0, 0, -0.02]), [0, 0, 1], 0.034, 'dark')], labelAt: add(at, [0, 0.07, 0.02]) });
        return [p];
    }
    // wing motors on the given side: 'wingPusher' behind the trailing edge, 'wingTractor' in a
    // nacelle on the leading edge; 'wing' (preset, no build): a flying wing pushes, an airplane pulls
    const side = m.side || 'L';
    const wing = spec.style === 'wing';
    const s = wing ? 0.3 : 0.32;
    const st = g.wing.at(side, s);
    const pusher = m.place === 'wingPusher' || (m.place === 'wing' && wing);
    if (pusher) {
        const at = add(st.te, [0, wing ? 0 : -0.012, 0.03]);
        const p = motorPart(m.index, at, [0, 0, 1], wing ? 0.09 : 0.1, null, { bell: 0.012 });
        // an airplane wing is thin: the motor sits on the end of a nacelle under the wing
        if (!wing) {
            p.meshes.push(loft([{ z: st.le[2] - 0.04, w: 0, h: 0, y: at[1] - 0.004, x: st.le[0] },
                { z: st.le[2] - 0.015, w: 0.04, h: 0.045, y: at[1] - 0.004, x: st.le[0] },
                { z: st.le[2] + 0.05, w: 0.05, h: 0.055, y: at[1], x: lerp(st.le, st.te, 0.3)[0] },
                { z: at[2] - 0.005, w: 0.03, h: 0.03, y: at[1], x: at[0] }], 'body'));
        }
        return [p];
    }
    const r = wing ? 0.09 : 0.11;
    const at = add(st.le, [0, -0.012, wing ? -0.08 : -0.09]);
    const p = motorPart(m.index, at, [0, 0, -1], r, null, { bell: wing ? 0.012 : 0.014 });
    // nacelle from the propeller back into the wing; a flying wing's chord is short
    const tail = wing ? Math.min(0.16, (st.te[2] - st.le[2]) * 0.8) : 0.2;
    p.meshes.push(loft([{ z: at[2] + 0.005, w: 0.03, h: 0.03, y: at[1], x: at[0] },
        { z: at[2] + 0.04, w: 0.05, h: 0.055, y: at[1], x: at[0] },
        { z: st.le[2] + tail * 0.6, w: 0.045, h: 0.05, y: at[1] + 0.004, x: at[0] },
        { z: st.le[2] + tail, w: 0, h: 0, y: at[1] + 0.008, x: at[0] }], 'body'));
    return [p];
}

// Retractable gear: + = extended, legs fold up (nose leg forward, mains inward)
function gearPart(g, s, base) {
    const joints = [];
    const wheel = (hub, r, w) => cylinder(add(hub, [-w / 2, 0, 0]), add(hub, [w / 2, 0, 0]), r, 'dark');
    const leg = (top, length, r) => {
        const hub = add(top, [0, -length, 0]);
        return { meshes: [cylinder(top, hub, 0.004, 'metal'), wheel(hub, r, r * 0.7)], hub };
    };
    if (g.gearAt.mainCentre) {
        const top = g.gearAt.mainCentre;
        const l = leg(top, 0.035, 0.03);
        joints.push({ origin: top, axis: [1, 0, 0], range: [80, 0], sign: 1, meshes: l.meshes });
    }
    if (g.gearAt.nose) {
        const top = g.gearAt.nose;
        const l = leg(top, 0.08, 0.022);
        joints.push({ origin: top, axis: [1, 0, 0], range: [85, 0], sign: 1, meshes: l.meshes });
    }
    for (const m of g.gearAt.mains || []) {
        for (const side of ['L', 'R']) {
            const top = side === 'L' ? mirror(m) : m;
            const l = leg(top, 0.09, 0.026);
            // left leg folds inward = towards +x: rotation about +z; right leg about -z
            joints.push({ origin: top, axis: side === 'L' ? [0, 0, 1] : [0, 0, -1], range: [85, 0], sign: 1, meshes: l.meshes });
        }
    }
    const first = g.gearAt.nose || g.gearAt.mainCentre;
    return makePart(Object.assign(base, { joints, color: COLORS.option, rest: 1,
        labelAt: add(first, [0.05, -0.05, 0]) }));
}

// Folding motor mast (+ = extended): pylon rotates aft into the fuselage.
function mastParts(g, s, base, spec) {
    const foot = g.mastAt;
    const edf = s.role === 'edfMast';
    const h = edf ? 0.09 : 0.15;
    const topAt = add(foot, [0, h, 0]);
    const pylon = box(add(foot, [0, h / 2, 0]), [0.012, h, 0.035], 'part');
    const joint = { origin: foot, axis: [1, 0, 0], range: [95, 0], sign: 1, meshes: [pylon] };
    const mastPart = makePart(Object.assign(base, { joints: [joint], color: COLORS.option, rest: -1,
        labelAt: add(topAt, [0.05, 0.03, 0]) }));
    let motor;
    if (edf) {
        motor = makePart({ id: 'motor1', role: 'motor', kind: 'motor', motor: 1, label: 'M1', color: COLORS.motor,
            attach: s.id, labelAt: add(topAt, [-0.06, 0.05, 0]),
            meshes: [duct(add(topAt, [0, 0.035, -0.06]), add(topAt, [0, 0.035, 0.06]), 0.035, 0.005, 'metal'),
                disc(add(topAt, [0, 0.035, -0.02]), [0, 0, -1], 0.03, 'dark')] });
    } else {
        motor = motorPart(1, add(topAt, [0, 0, -0.03]), [0, 0, -1], spec.style === 'glider' ? 0.13 : 0.12, null,
            { bell: 0.014, part: { attach: s.id } });
    }
    return [mastPart, motor];
}

/*
 * Gimbal: nested joints pan (outer) -> roll -> tilt (camera). The camera looks
 * forward (-z). Axes so that + is up / right / right (generator convention):
 *   pan  about -y (camera turns to +x), tilt about +x (camera looks up),
 *   roll about -z (the camera's up vector leans to +x, i.e. clockwise seen from behind).
 */
function gimbalParts(mount, gimbals, partBase) {
    if (!gimbals.length) return [];
    const order = ['pan', 'roll', 'tilt'].filter((k) => gimbals.some((s) => s.kind === k));
    const parts = [];
    let parent;
    const c = add(mount, [0, -0.03, 0]);
    order.forEach((k, i) => {
        const s = gimbals.find((x) => x.kind === k);
        let joint, meshes;
        if (k === 'pan') {
            meshes = [cylinder(mount, add(mount, [0, -0.012, 0]), 0.022, 'part'), box(add(mount, [0, -0.02, 0]), [0.05, 0.006, 0.012], 'part')];
            joint = { origin: mount, axis: [0, -1, 0], range: [-60, 60], neutral: 0, sign: 1, meshes };
        } else if (k === 'roll') {
            meshes = [box(add(c, [0, 0.008, 0.012]), [0.05, 0.03, 0.006], 'part')];
            joint = { origin: c, axis: [0, 0, -1], range: [-30, 30], neutral: 0, sign: 1, meshes };
        } else {
            meshes = [box(c, [0.03, 0.026, 0.034], 'part'), cylinder(add(c, [0, 0, -0.017]), add(c, [0, 0, -0.026]), 0.009, 'dark'),
                disc(add(c, [0, 0, -0.0265]), [0, 0, -1], 0.007, 'lens')];
            joint = { origin: c, axis: [1, 0, 0], range: [-45, 45], neutral: 0, sign: 1, meshes };
        }
        if (parent) joint.parent = parent;
        const base = partBase(s);
        parts.push(makePart(Object.assign(base, { joints: [joint], color: COLORS.gimbal,
            labelAt: add(c, [0.06 + i * 0.07, -0.03 - i * 0.03, 0]) })));
        parent = s.id;
    });
    return parts;
}

// Free channel: a servo with a horn, in a row below the model
function freePart(s, base, i, n, row) {
    const at = add(row, [(i - (n - 1) / 2) * 0.07, 0, 0]);
    const body = box(at, [0.04, 0.02, 0.04], 'dark');
    const hornOrigin = add(at, [0, 0.012, 0]);
    const horn = box(add(hornOrigin, [0.012, 0.002, 0]), [0.03, 0.003, 0.008], 'part');
    return makePart(Object.assign(base, { meshes: [body], color: COLORS.free,
        joints: [{ origin: hornOrigin, axis: [0, 1, 0], range: [-45, 45], neutral: 0, sign: 1, meshes: [horn] }],
        labelAt: add(at, [0, 0.04, 0]) }));
}

// ---------------------------------------------------------------- presets

/*
 * Preset -> fixed-wing surface list. Symmetric pairs: the lower servo number is
 * the left surface (as in the preset images, js/model.js imageOutputsNumbers:
 * first ROLL marker red/left). A single aileron servo drives both ailerons,
 * the right one mirrored.
 */
function presetAirplaneSurfaces(servoMixer) {
    const targets = servoTargets(servoMixer);
    const groups = {};
    targets.forEach((t) => { const role = airplaneRole(t.axes); (groups[role] = groups[role] || []).push(t); });
    const surfaces = [];
    const pair = (role, list, span, kind, ids) => {
        if (list.length === 1) {
            surfaces.push({ id: ids.single, role, kind, side: null, span, servo: list[0].servo, both: true,
                mirrored: role === 'aileron' || role === 'elevon' });
            return;
        }
        for (let i = 0; i + 1 < list.length; i += 2) {
            const seg = i / 2 + 1;
            const segSpan = list.length > 2 ? splitSpan(span, Math.floor(list.length / 2), seg - 1) : span;
            surfaces.push({ id: ids.pair(seg, 'L'), role, kind, side: 'L', span: segSpan, servo: list[i].servo, segment: seg });
            surfaces.push({ id: ids.pair(seg, 'R'), role, kind, side: 'R', span: segSpan, servo: list[i + 1].servo, segment: seg });
        }
        if (list.length % 2 === 1 && list.length > 1) groups.free = (groups.free || []).concat(list.slice(-1));
    };
    const hasFlaps = (groups.flap || []).length > 0;
    if (groups.aileron) pair('aileron', groups.aileron, hasFlaps ? [0.45, 0.95] : [0.5, 0.95], 'flap',
        { single: 'aileron', pair: (seg, side) => `aileron${seg}${side}` });
    if (groups.flap) pair('flap', groups.flap, [0.06, 0.42], 'flap', { single: 'flap', pair: (seg, side) => `flap${seg}${side}` });
    if (groups.elevon) pair('elevon', groups.elevon, [0.3, 0.95], 'flap', { single: 'elevon', pair: (seg, side) => (seg > 1 ? `elevon${seg}${side}` : `elevon${side}`) });
    if (groups.vtail) {
        groups.vtail.slice(0, 2).forEach((t, i, l) => surfaces.push({ id: l.length === 1 ? 'vtail' : `vtail${i ? 'R' : 'L'}`,
            role: 'vtail', kind: 'flap', side: l.length === 1 ? null : (i ? 'R' : 'L'), both: l.length === 1, servo: t.servo }));
        groups.free = (groups.free || []).concat(groups.vtail.slice(2));
    }
    if (groups.elevator) {
        const l = groups.elevator;
        if (l.length >= 2) {
            surfaces.push({ id: 'elevatorL', role: 'elevator', kind: 'flap', side: 'L', servo: l[0].servo });
            surfaces.push({ id: 'elevatorR', role: 'elevator', kind: 'flap', side: 'R', servo: l[1].servo });
            groups.free = (groups.free || []).concat(l.slice(2));
        } else {
            surfaces.push({ id: 'elevator', role: 'elevator', kind: 'flap', servo: l[0].servo });
        }
    }
    if (groups.rudder) {
        surfaces.push({ id: 'rudder', role: 'rudder', kind: 'side', servo: groups.rudder[0].servo });
        groups.free = (groups.free || []).concat(groups.rudder.slice(1));
    }
    const gimbalKinds = { gimbalTilt: 'tilt', gimbalRoll: 'roll', gimbalPan: 'pan' };
    Object.entries(gimbalKinds).forEach(([role, kind]) => {
        (groups[role] || []).slice(0, 1).forEach((t) => surfaces.push({ id: `gimbal${kind}`, role: 'gimbal', kind, servo: t.servo }));
        groups.free = (groups.free || []).concat((groups[role] || []).slice(1));
    });
    (groups.free || []).sort((a, b) => a.servo - b.servo).forEach((t, i) => surfaces.push({ id: `servo${t.servo}`, role: 'free', kind: 'free',
        servo: t.servo, index: i }));
    return surfaces;
}

function splitSpan(span, n, i) {
    const w = (span[1] - span[0]) / n;
    return [span[0] + i * w, span[0] + (i + 1) * w];
}

function describeAirplanePreset(preset, motorMixer, servoMixer) {
    const surfaces = presetAirplaneSurfaces(servoMixer);
    const isWing = surfaces.some((s) => s.role === 'elevon') && !surfaces.some((s) => s.role === 'elevator' || s.role === 'vtail');
    const tail = isWing ? 'none' : surfaces.some((s) => s.role === 'vtail') ? 'vtail' : 'conventional';
    const style = isWing ? 'wing' : 'trainer';
    const motors = airplaneMotors(motorMixer).map((m) => ({ index: m.index, side: m.side,
        place: m.side ? 'wing' : (isWing ? 'pusher' : 'nose') }));
    // no motor rules (Custom Airplane): an unnumbered nose propeller so it still looks like a plane
    if (!motors.length) motors.push({ index: 0, place: isWing ? 'pusher' : 'nose' });
    const { airframe, parts, mount } = buildAirplane({ style, tail, surfaces, motors });
    return { type: isWing ? 'flyingWing' : 'airplane', style, airframe, parts, mount, view: [0.8, 1.2, 1.3] };
}

// ---------------------------------------------------------------- multirotor

function multirotorBody(R) {
    const s = R / 0.16;
    return [
        loft([{ z: -0.08 * s, w: 0, h: 0, y: 0 }, { z: -0.07 * s, w: 0.05 * s, h: 0.02 * s, y: 0 },
            { z: -0.03 * s, w: 0.08 * s, h: 0.026 * s, y: 0 }, { z: 0.04 * s, w: 0.08 * s, h: 0.026 * s, y: 0 },
            { z: 0.075 * s, w: 0.05 * s, h: 0.02 * s, y: 0 }, { z: 0.085 * s, w: 0, h: 0, y: 0 }]),
        loft([{ z: -0.065 * s, w: 0, h: 0, y: 0.012 * s }, { z: -0.055 * s, w: 0.04 * s, h: 0.03 * s, y: 0.018 * s },
            { z: 0.0, w: 0.055 * s, h: 0.04 * s, y: 0.022 * s }, { z: 0.05 * s, w: 0.04 * s, h: 0.03 * s, y: 0.02 * s },
            { z: 0.06 * s, w: 0, h: 0, y: 0.015 * s }], 'canopy'),
        // camera at the front marks the nose
        cylinder([0, 0.004 * s, -0.07 * s], [0, 0.004 * s, -0.09 * s], 0.009 * s, 'dark'),
        disc([0, 0.004 * s, -0.0905 * s], [0, 0, -1], 0.007 * s, 'lens'),
    ];
}

function minDistance(points) {
    let d = Infinity;
    for (let i = 0; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
            const dd = Math.hypot(points[i][0] - points[j][0], points[i][1] - points[j][1]);
            if (dd > 1e-6) d = Math.min(d, dd);
        }
    }
    return d;
}

/*
 * Multirotor / tricopter from the motor layout.
 * opts: { reversed, hints, tailServo (tricopter yaw servo number), generic }
 */
function describeMultirotor(motorMixer, opts = {}) {
    const layout = deriveMotorLayout(motorMixer, opts);
    const R = Math.max(...layout.map((m) => Math.hypot(m.x, m.z)), 0.1);
    const s = R / 0.16;
    const pts = layout.filter((m) => m.stack === 0).map((m) => [m.x, m.z]);
    const propR = Math.min(0.45 * minDistance(pts), 0.55 * R, 0.2);
    const airframe = multirotorBody(R);
    const parts = [];
    const hints = opts.hints || {};
    // V-tail / A-tail: the rear motors sit on a tail boom with a V (arms up, motors tilted inwards)
    // or an inverted V (arms down, motors tilted outwards), as in resources/motor_order/*_quad.svg
    const rearTilt = (m) => (hints.tiltRear && m.z > 0 ? (hints.tiltRear === 'vtail' ? 40 : -40) : 0);
    const rearZ = Math.max(...layout.map((m) => m.z));
    const boomEnd = hints.tiltRear ? [0, 0, rearZ * (hints.tiltRear === 'vtail' ? 1.35 : 0.5)] : null;
    if (boomEnd) airframe.push(cylinder([0, 0, 0], boomEnd, 0.009 * s, 'carbon'));
    for (const m of layout) {
        const tilt = rad(rearTilt(m));
        const sx = m.x >= 0 ? 1 : -1;
        const axis = tilt ? [-sx * Math.sin(tilt), Math.cos(tilt), 0] : [0, 1, 0];
        const armEnd = [m.x, tilt ? Math.sign(tilt) * 0.035 * s : 0, m.z];
        if (m.stack === 0) {
            airframe.push(cylinder(tilt ? boomEnd : [0, 0, 0], armEnd, 0.0075 * s, 'carbon'));
            airframe.push(cylinder(add(armEnd, mul(axis, -0.006 * s)), add(armEnd, mul(axis, 0.006 * s)), 0.016 * s, 'carbon'));
        }
        const dir = m.stack === 0 ? axis : mul(axis, -1);
        const hub = add(armEnd, mul(dir, 0.03 * s));
        const thrust = [0, 1, 0];
        const p = motorPart(opts.generic ? 0 : m.index, hub, tilt ? axis : thrust, propR, opts.generic ? null : m.spin,
            { bell: 0.014 * s });
        if (m.stack !== 0) {
            // bottom motor of a coaxial pair: motor hangs under the arm, prop below
            const { meshes, rotor } = propellerMeshes(hub, [0, -1, 0], propR, { bell: 0.014 * s });
            p.meshes = meshes;
            p.rotor = Object.assign(rotor, { axis: [0, 1, 0] });
            p.labelAt = add(hub, [0, -0.03 * s, 0]);
        }
        if (opts.generic) { p.id = `motor${m.index}`; p.label = null; p.motor = null; }
        // yaw weight 0: the mixer does not use this motor for yaw, its direction does not matter to the FC
        p.spinIrrelevant = !opts.generic && !m.spin;
        p.positionDerived = m.derived;
        parts.push(p);
    }
    if (opts.tailServo !== undefined && opts.tailServo !== null) {
        // tricopter: the yaw servo tilts the rear motor about the boom; + = thrust to the right
        const rear = parts.find((p) => p.rotor && p.rotor.origin[2] > 0 && Math.abs(p.rotor.origin[0]) < 1e-6);
        if (rear) {
            const origin = [0, 0, rear.rotor.origin[2]];
            const servoBox = box(add(origin, [0.018 * s, 0.0, -0.025 * s]), [0.012 * s, 0.02 * s, 0.024 * s], 'part');
            parts.splice(parts.indexOf(rear), 0, makePart({ id: 'tailTilt', role: 'tailTilt', kind: 'tilt', servo: opts.tailServo,
                label: servoLabel(opts.tailServo), color: COLORS.rudder, meshes: [servoBox],
                joints: [{ origin, axis: [0, 0, -1], range: [-25, 25], neutral: 0, sign: 1,
                    meshes: [box(add(origin, [0, 0.008 * s, 0]), [0.03 * s, 0.006 * s, 0.03 * s], 'part')] }],
                labelAt: add(origin, [0.06 * s, 0.03 * s, 0]) }));
            rear.attach = 'tailTilt';
        }
    }
    return { airframe, parts, layout, view: [0.7, 1.1, 1.0] };
}

// Generic tilting / vane machines without mixer rules (js/model.js marks them disabled)
function describeBicopter(reversed) {
    // no mixer rules: directions from resources/motor_order/bicopter.svg (M1 left CW, M2 right CCW)
    const flip = (s) => (reversed ? (s === 'cw' ? 'ccw' : 'cw') : s);
    const airframe = [loft([{ z: -0.07, w: 0, h: 0, y: 0 }, { z: -0.05, w: 0.07, h: 0.06, y: 0 },
        { z: 0.05, w: 0.07, h: 0.06, y: 0 }, { z: 0.08, w: 0, h: 0, y: 0 }]),
    cylinder([-0.2, 0.02, 0], [0.2, 0.02, 0], 0.008, 'carbon')];
    const parts = [];
    // SERVO.BICOPTER_LEFT / _RIGHT = 4 / 5 (js/model.js:15-16); motor 1 left, 2 right (assumed)
    [['L', 4, 1, 'cw'], ['R', 5, 2, 'ccw']].forEach(([side, servo, motor, spin]) => {
        const x = side === 'L' ? -0.2 : 0.2;
        const origin = [x, 0.02, 0];
        const id = `tilt${side}`;
        parts.push(makePart({ id, role: 'tilt', kind: 'tilt', side, servo, label: servoLabel(servo),
            color: COLORS['aileron' + side], meshes: [box(add(origin, [0, -0.015, 0]), [0.02, 0.02, 0.03], 'dark')],
            joints: [{ origin, axis: [-1, 0, 0], range: [-30, 30], neutral: 0, sign: 1,
                meshes: [box(add(origin, [0, 0.012, 0]), [0.03, 0.006, 0.03], 'part')] }],
            labelAt: add(origin, [side === 'L' ? -0.06 : 0.06, 0.0, 0]) }));
        const p = motorPart(motor, add(origin, [0, 0.045, 0]), [0, 1, 0], 0.15, flip(spin), { bell: 0.016, part: { attach: id } });
        parts.push(p);
    });
    return { airframe, parts, view: [0.6, 0.9, 1.2] };
}

/*
 * Control vanes in the prop wash, hinged at their top edge along the radial
 * direction. defs: [{ id, servo, angle (deg, 0 = front, 90 = right), side?, color? }].
 * + = right-hand rotation about the outward radial axis (generic, not verified
 * against any firmware convention: these machines have no preset rules).
 */
function vaneParts(centre, defs, r) {
    return defs.map((v) => {
        const a = rad(v.angle);
        const dir = [Math.sin(a), 0, -Math.cos(a)];
        const mid = add(centre, mul(dir, r * 0.5));
        const p0 = add(mid, mul(dir, -r * 0.4)), p1 = add(mid, mul(dir, r * 0.4));
        const plate = { type: 'panel', root: { le: p0, te: add(p0, [0, -0.05, 0]) }, tip: { le: p1, te: add(p1, [0, -0.05, 0]) },
            up: cross(dir, [0, 1, 0]), profile: 'flat', thick: 0.003, cut: [0, 1], material: 'part' };
        return makePart({ id: v.id, role: 'vane', kind: 'vane', side: v.side || null, servo: v.servo, label: servoLabel(v.servo),
            color: v.color || COLORS.rudder,
            joints: [{ origin: mid, axis: dir, range: [-25, 25], neutral: 0, sign: 1, meshes: [plate] }],
            labelAt: add(mid, add(mul(dir, r * 0.75), [0, -0.03, 0])) });
    });
}

function describeSinglecopter(coax) {
    const r = 0.13;
    const airframe = [duct([0, 0.025, 0], [0, coax ? 0.105 : 0.095, 0], r + 0.01, 0.005, 'body'),
        cylinder([0, -0.06, 0], [0, 0.04, 0], 0.03, 'body'),
        cylinder([-r - 0.01, 0.06, 0], [r + 0.01, 0.06, 0], 0.004, 'carbon'),
        cylinder([0, 0.06, -r - 0.01], [0, 0.06, r + 0.01], 0.004, 'carbon')];
    for (const a of [0, 1, 2, 3]) {
        const ang = a * Math.PI / 2 + Math.PI / 4;
        airframe.push(cylinder([Math.cos(ang) * (r + 0.01), 0.02, Math.sin(ang) * (r + 0.01)],
            [Math.cos(ang) * (r + 0.04), -0.12, Math.sin(ang) * (r + 0.04)], 0.004, 'carbon'));
    }
    const parts = [];
    if (coax) {
        // Dualcopter: SERVO.DUALCOPTER_LEFT / _RIGHT = 4 / 5 (js/model.js:17-18), two coaxial motors
        parts.push(motorPart(1, [0, 0.085, 0], [0, 1, 0], r * 0.92, null, { bell: 0.016 }));
        parts.push(motorPart(2, [0, 0.035, 0], [0, 1, 0], r * 0.92, null, { bell: 0.016 }));
        parts.push(...vaneParts([0, 0, 0], [
            { id: 'vaneL', servo: 4, angle: 270, side: 'L', color: COLORS.aileronL },
            { id: 'vaneR', servo: 5, angle: 90, side: 'R', color: COLORS.aileronR },
        ], r));
    } else {
        // Singlecopter: SERVO.SINGLECOPTER_1..4 = 3..6 (js/model.js:19-22); vane order front, right, rear, left (assumed)
        parts.push(motorPart(1, [0, 0.07, 0], [0, 1, 0], r * 0.92, null, { bell: 0.016 }));
        parts.push(...vaneParts([0, 0, 0], [3, 4, 5, 6].map((servo, i) => ({ id: `vane${i + 1}`, servo, angle: i * 90 })), r));
    }
    return { airframe, parts, view: [0.8, 0.8, 1.2] };
}

// ---------------------------------------------------------------- heli, rover, boat

function describeHeli(preset) {
    const swash90 = preset && preset.id === 16;
    const airframe = [
        loft([{ z: -0.3, w: 0, h: 0, y: 0.0 }, { z: -0.27, w: 0.08, h: 0.09, y: 0.005 }, { z: -0.15, w: 0.12, h: 0.15, y: 0.02 },
            { z: 0.05, w: 0.11, h: 0.14, y: 0.025 }, { z: 0.15, w: 0.05, h: 0.06, y: 0.04 }, { z: 0.18, w: 0.03, h: 0.035, y: 0.045 }]),
        loft([{ z: -0.29, w: 0, h: 0, y: 0.02 }, { z: -0.25, w: 0.08, h: 0.08, y: 0.03 }, { z: -0.15, w: 0.1, h: 0.1, y: 0.05 },
            { z: -0.1, w: 0, h: 0, y: 0.06 }], 'canopy'),
        cylinder([0, 0.045, 0.15], [0, 0.06, 0.62], 0.012, 'body'),
        { type: 'panel', root: { le: [0, 0.05, 0.56], te: [0, 0.05, 0.64] }, tip: { le: [0, 0.16, 0.6], te: [0, 0.16, 0.65] },
            up: [1, 0, 0], t: 0.1, camber: 0, cut: [0, 1], material: 'body' },
        cylinder([0, 0.095, -0.0], [0, 0.17, 0.0], 0.008, 'metal'),
        cylinder([-0.07, -0.11, -0.2], [-0.07, -0.11, 0.18], 0.006, 'metal'),
        cylinder([0.07, -0.11, -0.2], [0.07, -0.11, 0.18], 0.006, 'metal'),
        cylinder([-0.07, -0.11, -0.1], [-0.04, -0.05, -0.1], 0.004, 'metal'),
        cylinder([0.07, -0.11, -0.1], [0.04, -0.05, -0.1], 0.004, 'metal'),
        cylinder([-0.07, -0.11, 0.08], [-0.04, -0.05, 0.08], 0.004, 'metal'),
        cylinder([0.07, -0.11, 0.08], [0.04, -0.05, 0.08], 0.004, 'metal'),
        // swash plate with its three servo links, 120 deg (Heli 120) or 90 deg (Heli 90) apart
        cylinder([0, 0.11, 0], [0, 0.118, 0], 0.03, 'metal'),
    ];
    const linkAngles = swash90 ? [-90, 0, 90] : [0, 120, 240];
    linkAngles.forEach((a) => {
        const p = [Math.sin(rad(a)) * 0.03, 0.11, -Math.cos(rad(a)) * 0.03];
        airframe.push(cylinder(add(p, [0, -0.045, 0]), p, 0.0025, 'dark'));
    });
    const parts = [];
    const main = motorPart(0, [0, 0.175, 0], [0, 1, 0], 0.4, null, { bell: 0.02 });
    main.id = 'mainRotor'; main.role = 'rotor'; main.label = null; main.motor = null;
    parts.push(main);
    const tail = motorPart(0, [0.03, 0.12, 0.61], [1, 0, 0], 0.07, null, { bell: 0.008 });
    tail.id = 'tailRotor'; tail.role = 'rotor'; tail.label = null; tail.motor = null;
    parts.push(tail);
    return { airframe, parts, view: [0.8, 0.7, 1.2] };
}

function describeRover(motorMixer, servoMixer) {
    const steerServo = servoTargets(servoMixer).find((t) => t.axes.has('yaw'));
    const W = 0.13, L = 0.15, wr = 0.06, ww = 0.05, y0 = 0.0;
    const airframe = [
        box([0, y0 + 0.01, 0], [0.18, 0.025, 0.4], 'carbon'),
        loft([{ z: -0.22, w: 0.0, h: 0.0, y: 0.05 }, { z: -0.2, w: 0.2, h: 0.07, y: 0.05 }, { z: -0.05, w: 0.24, h: 0.11, y: 0.07 },
            { z: 0.12, w: 0.24, h: 0.1, y: 0.07 }, { z: 0.21, w: 0.2, h: 0.06, y: 0.055 }, { z: 0.22, w: 0, h: 0, y: 0.05 }]),
    ];
    const wheel = (hub) => [cylinder(add(hub, [-ww / 2, 0, 0]), add(hub, [ww / 2, 0, 0]), wr, 'tyre'),
        cylinder(add(hub, [-ww / 2 - 0.001, 0, 0]), add(hub, [ww / 2 + 0.001, 0, 0]), wr * 0.55, 'metal')];
    // rear wheels fixed
    for (const sx of [-1, 1]) airframe.push(...wheel([sx * W, y0, L]));
    const parts = [];
    const joints = [-1, 1].map((sx) => ({ origin: [sx * W, y0, -L], axis: [0, -1, 0], range: [-30, 30], neutral: 0, sign: 1,
        meshes: wheel([sx * W, y0, -L]) }));
    if (steerServo) {
        parts.push(makePart({ id: 'steering', role: 'steering', kind: 'pan', servo: steerServo.servo,
            label: servoLabel(steerServo.servo), color: COLORS.steer, joints, labelAt: [W + 0.06, 0.08, -L] }));
    } else {
        joints.forEach((j) => airframe.push(...j.meshes));
    }
    airplaneMotors(motorMixer).forEach((m, i) => {
        parts.push(makePart({ id: `motor${m.index}`, role: 'motor', kind: 'motor', motor: m.index, label: `M${m.index}`,
            color: COLORS.motor, meshes: [cylinder([-0.03 + i * 0.06, 0.03, L - 0.04], [0.03 + i * 0.06, 0.03, L - 0.04], 0.02, 'motor')],
            labelAt: [i * 0.06, 0.16, L] }));
    });
    return { airframe, parts, view: [0.8, 0.8, 1.1] };
}

function describeBoat(motorMixer, servoMixer) {
    const rudderServo = servoTargets(servoMixer).find((t) => t.axes.has('yaw'));
    /*
     * Deep-V hull (profile 'vee': flat deck, flared sides down to the chine, V bottom to the keel).
     * Stations [z, beam, depth, deck height]: the sheer rises and the bow closes to a point.
     */
    const hull = [[-0.40, 0.0, 0.03, 0.085], [-0.37, 0.07, 0.07, 0.078], [-0.30, 0.14, 0.095, 0.07], [-0.18, 0.2, 0.105, 0.064],
        [0.02, 0.22, 0.105, 0.06], [0.22, 0.215, 0.1, 0.058], [0.34, 0.205, 0.095, 0.057]];
    const st = (scaleW, scaleH, dy) => hull.map(([z, w, h, y]) => ({ z, w: w * scaleW, h: h * scaleH, y: y + dy }));
    const deckAt = (z) => 0.06 - (z < -0.18 ? (z + 0.18) * 0.12 : 0);
    const airframe = [
        loft(st(1, 1, 0), 'body', { profile: 'vee' }),
        // coloured stripe along the sheer
        // (ends just ahead of the transom, so its end cap stays inside the hull)
        loft(st(1.012, 0.3, -0.012).map((x) => Object.assign(x, { z: Math.min(x.z, 0.336) })), 'accent', { profile: 'vee' }),
        // cabin with windscreen, hatch, antenna
        loft([{ z: -0.16, w: 0, h: 0, y: deckAt(-0.16) + 0.004 }, { z: -0.13, w: 0.1, h: 0.04, y: deckAt(-0.13) + 0.008 },
            { z: -0.04, w: 0.14, h: 0.07, y: deckAt(-0.04) + 0.012 }, { z: 0.08, w: 0.14, h: 0.07, y: deckAt(0.08) + 0.012 },
            { z: 0.14, w: 0.12, h: 0.05, y: deckAt(0.14) + 0.008 }, { z: 0.16, w: 0, h: 0, y: deckAt(0.16) + 0.004 }], 'canopy'),
        box([0, 0.064, 0.24], [0.1, 0.006, 0.08], 'dark'),
        cylinder([0.03, 0.09, 0.1], [0.03, 0.2, 0.12], 0.0015, 'metal'),
    ];
    const parts = [];
    const motors = airplaneMotors(motorMixer);
    motors.forEach((m) => {
        const x = motors.length > 1 ? (m.side === 'L' ? -0.05 : 0.05) : 0;
        const hub = [x, -0.046, 0.37];
        const p = motorPart(m.index, hub, [0, 0, 1], 0.03, null, { bell: 0.006 });
        // flex shaft through the hull bottom, strut under the transom
        p.meshes.unshift(cylinder([x, -0.022, 0.2], add(hub, [0, 0, -0.012]), 0.0035, 'metal'),
            cylinder([x, -0.03, 0.33], [x, -0.044, 0.352], 0.003, 'metal'));
        p.labelAt = [x - 0.05, -0.03, 0.39];
        parts.push(p);
    });
    if (rudderServo) {
        // rudder on a transom bracket on the starboard side, beside the propeller
        const origin = [0.045, 0.012, 0.356];
        const plate = { type: 'panel', root: { le: origin, te: add(origin, [0, 0, 0.042]) },
            tip: { le: add(origin, [0, -0.085, 0]), te: add(origin, [0, -0.085, 0.034]) }, up: [1, 0, 0], t: 0.12, camber: 0,
            cut: [0, 1], material: 'part' };
        parts.push(makePart({ id: 'rudder', role: 'rudder', kind: 'side', servo: rudderServo.servo, label: servoLabel(rudderServo.servo),
            color: COLORS.rudder, meshes: [box([0.045, 0.022, 0.347], [0.014, 0.022, 0.014], 'dark')],
            joints: [{ origin, axis: [0, 1, 0], range: [-30, 30], neutral: 0, sign: 1, meshes: [plate] }],
            labelAt: [0.09, -0.04, 0.39] }));
    }
    return { airframe, parts, view: [0.8, 0.75, 1.1] };
}

// ---------------------------------------------------------------- public API

// Quad X weights, used to draw "Custom" multirotors without motor rules (js/model.js:98-101)
const GENERIC_QUAD = [
    { throttle: 1, roll: -1, pitch: 1, yaw: -1 }, { throttle: 1, roll: -1, pitch: -1, yaw: 1 },
    { throttle: 1, roll: 1, pitch: 1, yaw: 1 }, { throttle: 1, roll: 1, pitch: -1, yaw: -1 },
];
// Tricopter weights (js/model.js:81-83)
const GENERIC_TRI = [
    { throttle: 1, roll: 0, pitch: 1.333333, yaw: 0 }, { throttle: 1, roll: -1, pitch: -0.666667, yaw: 0 },
    { throttle: 1, roll: 1, pitch: -0.666667, yaw: 0 },
];

/*
 * Mixer preset (an entry of js/model.js mixerList, or any object with
 * { id?, name?, platform, motorMixer, servoMixer }) -> description.
 * opts.motorMixer / opts.servoMixer: the rules actually on the FC (custom mixers),
 *   MotorMixRule / ServoMixRule objects or plain { throttle, roll, pitch, yaw } /
 *   { target, input, rate }. Default: the preset's own rules.
 * opts.reversed: motor_direction_inverted.
 */
function describePreset(preset, opts = {}) {
    const motorMixer = opts.motorMixer || preset.motorMixer || [];
    const servoMixer = opts.servoMixer || preset.servoMixer || [];
    const hasMotors = motorMixer.map(motorRule).some((r) => r.throttle !== 0);
    let d;
    let generic = false;
    switch (preset.platform) {
        case PLATFORM.AIRPLANE:
            d = describeAirplanePreset(preset, motorMixer, servoMixer);
            generic = !hasMotors && servoTargets(servoMixer).length === 0;
            break;
        case PLATFORM.TRICOPTER: {
            const yaw = servoTargets(servoMixer).find((t) => t.axes.has('yaw'));
            generic = !hasMotors;
            d = describeMultirotor(hasMotors ? motorMixer : GENERIC_TRI, { reversed: opts.reversed, generic,
                tailServo: yaw ? yaw.servo : null });
            d.type = 'tricopter';
            break;
        }
        case PLATFORM.HELICOPTER:
            d = describeHeli(preset); d.type = 'heli'; generic = true;
            break;
        case PLATFORM.ROVER:
            d = describeRover(motorMixer, servoMixer); d.type = 'rover';
            break;
        case PLATFORM.BOAT:
            d = describeBoat(motorMixer, servoMixer); d.type = 'boat';
            break;
        default:
            if (!hasMotors && preset.id === 4) { d = describeBicopter(opts.reversed); d.type = 'bicopter'; generic = true; break; }
            if (!hasMotors && preset.id === 20) { d = describeSinglecopter(true); d.type = 'dualcopter'; generic = true; break; }
            if (!hasMotors && preset.id === 21) { d = describeSinglecopter(false); d.type = 'singlecopter'; generic = true; break; }
            generic = !hasMotors;
            d = describeMultirotor(hasMotors ? motorMixer : GENERIC_QUAD, { reversed: opts.reversed, generic,
                hints: hasMotors ? (PRESET_HINTS[preset.id] || {}) : {} });
            d.type = 'multirotor';
    }
    // servos a multirotor / tricopter / rover mixer drives that the model does not show as a surface
    const shown = new Set(d.parts.map((p) => p.servo).filter((s) => s !== null));
    const extra = servoTargets(servoMixer).filter((t) => !shown.has(t.servo));
    if (extra.length && preset.platform !== PLATFORM.AIRPLANE) {
        extra.forEach((t, i) => d.parts.push(freePart({ id: `servo${t.servo}` }, { id: `servo${t.servo}`, role: 'free',
            kind: 'free', servo: t.servo, label: servoLabel(t.servo) }, i, extra.length, [0, -0.15, 0])));
    }
    return Object.assign({ name: preset.name || '', presetId: preset.id ?? null, generic, platform: preset.platform }, d);
}

/*
 * Servo wizard build -> description. One movable part per generator surface,
 * same id. Labels default to the provisional servo numbers (firstServo + order,
 * as provisionalMixer() hands them out). opts: { style: 'glider'|'motorglider'|
 * 'trainer'|'jet', firstServo, labels: { [surfaceId]: text } }.
 * A flying wing (tail 'none' or 'wingRudder') is always the 'wing' style; its rudder
 * sits in a fin on the rear centre body.
 * Motors as the build's motor rules (motorRulesFor): one motor (nose, pusher, mast, EDF)
 * is motor 1; two wing motors (twin pushing, twinTractor pulling) are motor 1 left, motor 2 right (motor 1 has the
 * positive yaw weight, as airplaneMotors() places it).
 * One servo for both ailerons (singleAileron) is one part with a joint on each wing,
 * the left one mirrored (+1 = right trailing edge up).
 */
function describeBuild(build, opts = {}) {
    const gen = generate(build);
    const b = gen.build;
    const wing = isFlyingWing(b.tail);
    const powered = ['nose', 'pusher', 'twin', 'twinTractor'].includes(b.drive);
    const style = wing ? 'wing' : (opts.style || (powered ? 'motorglider' : 'glider'));
    const first = opts.firstServo ?? 1;
    const labels = opts.labels || {};
    const surfaces = gen.surfaces.map((s, i) => ({
        id: s.id, role: s.role, kind: s.kind, side: s.side, segment: s.segment, name: s.name,
        span: s.avatar && s.avatar.span, servo: first + i,
        label: labels[s.id] !== undefined ? labels[s.id] : servoLabel(first + i),
        index: s.avatar && s.avatar.index,
        ...(s.both ? { both: true, mirrored: true, mirrorSide: 'L' } : {}),
    }));
    const motors = [];
    if (b.drive === 'nose') motors.push({ index: 1, place: 'nose' });
    if (b.drive === 'pusher') motors.push({ index: 1, place: style === 'wing' ? 'pusher' : 'pusherPod' });
    if (b.drive === 'twin') motors.push({ index: 1, side: 'L', place: 'wingPusher' }, { index: 2, side: 'R', place: 'wingPusher' });
    if (b.drive === 'twinTractor') motors.push({ index: 1, side: 'L', place: 'wingTractor' }, { index: 2, side: 'R', place: 'wingTractor' });
    if (style === 'jet' && b.drive === 'none') motors.push({ index: 1, place: 'tailEdf' });
    const tail = wing ? 'none' : (b.tail === 'vtail' ? 'vtail' : 'conventional');
    const { airframe, parts, mount } = buildAirplane({ style, tail, surfaces, motors });
    return { type: wing ? 'flyingWing' : 'airplane', style, name: opts.name || '', generic: false, platform: PLATFORM.AIRPLANE,
        airframe, parts, mount, view: style === 'jet' || wing ? [0.8, 1.2, 1.3] : [0.7, 1.5, 1.2], build: b };
}

export {
    PLATFORM as VEHICLE_PLATFORM,
    COLORS as VEHICLE_COLORS,
    describePreset,
    describeBuild,
    deriveMotorLayout,
    airplaneMotors,
    servoTargets,
    airplaneRole,
    jointAngle,
    rotatePoint,
    deflectPoint,
    airfoilOffsets,
    panelPoint,
    sectionUp,
};
