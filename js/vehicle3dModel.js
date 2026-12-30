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
 * Description: { type, style? (airplanes), generic (drawn without the mixer's rules),
 *                parts: [part], airframe: [shape], view: [x, y, z], mount?, pose? }
 * mount (airplanes): [x, 0, z] where an FC sits, on top of the airframe above that point
 * pose (tail sitters): { axis, deg } turns the whole model (parts, labels) for display, e.g. nose up;
 *   everything in the description stays in the model frame, view is a direction after the turn
 * Part: {
 *   id, role, kind, side ('L'|'R'|null), label, servo (number|null),
 *   motor (1-based motor rule index|null), spin ('cw'|'ccw'|null, seen from above),
 *   spinIrrelevant (multirotor motor with yaw weight 0: the direction does not matter to the mixer),
 *   color, movable, rest (deflection shown after reset), labelAt: [x, y, z],
 *   meshes: [shape]            static meshes of the part (model frame),
 *   joints: [joint]            hinged meshes, all driven by the same deflection,
 *   attach: partId|undefined   static meshes ride on that part's first joint,
 *   rotor: { origin, axis, r } propeller disc of a motor,
 * }
 * Joint: { origin, axis (unit), range: [deg at -1, deg at +1], neutral (deg at 0; without it
 *          the middle of the range), sign (+1|-1, applied to the deflection), meshes: [shape],
 *          parent?: partId }
 * The axis is chosen so that a positive angle (right-hand rule) is the
 * surface's positive direction, i.e. the generator's convention:
 *   flap: +1 = trailing edge up, side: +1 = trailing edge right, ext: +1 = extended,
 *   tilt / pan / roll: +1 = up / right / right.
 * Shapes: loft, panel, cylinder, box, disc, duct (see the builders below).
 */

import { isFlyingWing, isTailsitter, startBuild } from './servoWizardGenerator.js';
import { generateBuild } from './vtolBuild.js';
import { AVATAR_COLORS } from './servoWizardAvatar.js';

// As PLATFORM in js/model.js
const PLATFORM = { MULTIROTOR: 0, AIRPLANE: 1, HELICOPTER: 2, TRICOPTER: 3, ROVER: 4, BOAT: 5 };

// Axis a servo follows, by servo mixer input (src/main/flight/servos.h:27-86)
const INPUT_AXIS = {
    0: 'roll', 4: 'roll', 23: 'roll', 24: 'roll',       // STABILIZED_ROLL, RC_ROLL, STABILIZED_ROLL_PLUS / _MINUS
    1: 'pitch', 5: 'pitch', 25: 'pitch', 26: 'pitch',   // the same for pitch
    2: 'yaw', 6: 'yaw', 27: 'yaw', 28: 'yaw',           // and yaw
    14: 'flaps',                                        // FEATURE_FLAPS
    12: 'gimbalTilt', 40: 'gimbalTilt',                 // GIMBAL_PITCH, HEADTRACKER_TILT
    13: 'gimbalRoll', 41: 'gimbalRoll',                 // GIMBAL_ROLL, HEADTRACKER_ROLL
    39: 'gimbalPan',                                    // HEADTRACKER_PAN
};

const COLORS = {
    ...AVATAR_COLORS,
    elevonL: AVATAR_COLORS.aileronL,
    elevonR: AVATAR_COLORS.aileronR,
    cw: '#f08c00',
    ccw: '#1c7ed6',
    motor: '#868e96',
    steer: AVATAR_COLORS.rudder,
};
const SIDES = ['L', 'R'];

// ---------------------------------------------------------------- vectors

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (from, to, t) => add(from, mul(sub(to, from), t));
const mirror = (a) => [-a[0], a[1], a[2]];
const rad = (deg) => deg * Math.PI / 180;
// Point p turned by deg about the axis through origin (right-hand rule)
function rotate(p, origin, axis, deg) {
    const a = unit(axis), v = sub(p, origin), c = Math.cos(rad(deg)), s = Math.sin(rad(deg));
    return add(origin, add(add(mul(v, c), mul(cross(a, v), s)), mul(a, dot(a, v) * (1 - c))));
}

// Joint angle in degrees for a deflection f in -1..+1, piecewise linear
// through (-1, range[0]), (0, neutral), (+1, range[1]).
function jointAngle(joint, f) {
    const x = Math.max(-1, Math.min(1, (+f || 0) * (joint.sign || 1)));
    const n = joint.neutral ?? (joint.range[0] + joint.range[1]) / 2;
    return x >= 0 ? n + x * (joint.range[1] - n) : n - x * (joint.range[0] - n);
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
    // a flat plate has its thickness in metres, an airfoil its offsets in chord units
    const flat = panel.profile === 'flat';
    const [upper, lower] = flat ? [panel.thick / 2, -panel.thick / 2] : airfoilOffsets(x, panel.t, panel.camber);
    const off = { upper, lower, mean: (upper + lower) / 2 }[where] * (flat ? 1 : chord);
    return add(add(le, mul(chordVec, x)), mul(n, off));
}

// The panel's up vector made perpendicular to the chord
function sectionUp(panel, chordVec) {
    const c = unit(chordVec);
    return unit(sub(panel.up, mul(c, dot(panel.up, c))));
}

// ---------------------------------------------------------------- shapes

const loft = (stations, material = 'body', extra = {}) => ({ type: 'loft', stations, material, ...extra });
const cylinder = (from, to, r, material = 'dark') => ({ type: 'cylinder', from, to, r, material });
const box = (center, size, material = 'body') => ({ type: 'box', center, size, material });
const disc = (center, normal, r, material = 'prop') => ({ type: 'disc', center, normal, r, material });
const duct = (from, to, r, thick, material = 'dark') => ({ type: 'duct', from, to, r, thick, material });
// Flat plate between two sections { le, te }
const plate = (root, tip, up, thick, material = 'part') => (
    { type: 'panel', root, tip, up, profile: 'flat', thick, cut: [0, 1], material });

/*
 * Lifting surface (wing, stabiliser, fin, V-tail panel). Defined for the right
 * side; side 'L' mirrors x. at(side, s) gives leading and trailing edge at span
 * fraction s (0 = root, 1 = tip).
 */
function liftingSurface(cfg) {
    const d = { sweep: 0, t: 0.12, camber: 0.02, spanDir: [1, 0, 0], up: [0, 1, 0], ...cfg };
    d.spanDir = unit(d.spanDir);
    const m = (v, side) => (side === 'L' ? mirror(v) : v);
    d.at = (side, s) => {
        const dist = s * d.halfSpan;
        const le = add(add(m(d.root, side), mul(m(d.spanDir, side), dist)), [0, 0, dist * Math.tan(rad(d.sweep))]);
        const chord = d.rootChord + (d.tipChord - d.rootChord) * s;
        return { le, te: add(le, [0, 0, chord]) };
    };
    d.upFor = (side) => m(d.up, side);
    d.panel = (side, s0, s1, cut = [0, 1], material = 'body') => (
        { type: 'panel', root: d.at(side, s0), tip: d.at(side, s1), up: d.upFor(side), t: d.t, camber: d.camber, cut, material });
    return d;
}

// Fin: stands on the centre line, symmetric section
const finSurface = (cfg) => liftingSurface({ spanDir: [0, 1, 0], up: [1, 0, 0], camber: 0, ...cfg });

// dihedral angle (deg) -> span direction and up vector for the right side
function dihedral(deg) {
    const a = rad(deg);
    return { spanDir: [Math.cos(a), Math.sin(a), 0], up: [-Math.sin(a), Math.cos(a), 0] };
}

const GAP = 0.003; // m, visible slot between neighbouring surfaces

// Hinge line (chord fraction) and throw (deg at -1 and +1) of the hinged surfaces
const HINGE = { aileron: 0.75, elevon: 0.76, flap: 0.72, elevator: 0.64, vtail: 0.64, rudder: 0.6 };
const RANGES = {
    aileron: [-20, 25], elevon: [-25, 25], flap: [-50, 20], elevator: [-20, 20], vtail: [-25, 25],
    rudder: [-30, 30], spoiler: [0, 75],
};

/*
 * Joint about the line from -> to. kind 'flap' orients the axis for
 * "+ = trailing edge up" (axis x < 0), kind 'side' for "+ = trailing edge right" (axis y > 0).
 */
function hingeJoint(from, to, kind, range, meshes) {
    let axis = unit(sub(to, from));
    if (kind === 'side' ? axis[1] < 0 : axis[0] > 0) axis = mul(axis, -1);
    return { origin: from, axis, range, sign: 1, meshes };
}

/*
 * Hinged trailing edge surface of a role on a lifting surface: the panel over
 * span [a, b] behind the role's hinge line. Returns the joint.
 */
function trailingEdgeJoint(def, side, span, role, sign = 1) {
    const g = GAP / def.halfSpan;
    const s0 = Math.min(span[0] + g, span[1]), s1 = Math.max(span[1] - g, s0);
    const panel = def.panel(side, s0, s1, [HINGE[role] + 0.006, 1], 'part');
    const from = panelPoint(panel, panel.root.le, panel.root.te, HINGE[role], 'mean');
    const to = panelPoint(panel, panel.tip.le, panel.tip.te, HINGE[role], 'mean');
    return { ...hingeJoint(from, to, role === 'rudder' ? 'side' : 'flap', RANGES[role], [panel]), neutral: 0, sign };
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

function midTE(def, side, span, lift) {
    const r = def.at(side, (span[0] + span[1]) / 2);
    return add(add(r.te, mul(def.upFor(side), lift)), [0, 0, 0.03]);
}

// ---------------------------------------------------------------- rule access

// Value of a mixer rule: MotorMixRule / ServoMixRule objects have getters, plain rules the field
const ruleValue = (rule, getter, key) => Number(typeof rule?.[getter] === 'function' ? rule[getter]() : rule?.[key]) || 0;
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

// Motor rules with a throttle weight, numbered as the FC numbers its motors (rule index + 1)
const activeMotors = (motorMixer) => (motorMixer || []).map((r, i) => ({ ...motorRule(r), index: i + 1 }))
    .filter((r) => r.throttle !== 0);

/*
 * Servo mixer -> one entry per servo target with the axes it follows, sorted
 * by servo number. Rules with rate 0 are ignored (servos.c:170 ends the list
 * at the first one, the configurator does not send them).
 */
function servoTargets(servoMixer) {
    const axes = new Map();
    (servoMixer || []).map(servoRule).filter((r) => r.rate).forEach((r) => {
        if (!axes.has(r.target)) axes.set(r.target, new Set());
        axes.get(r.target).add(INPUT_AXIS[r.input] || 'other');
    });
    return [...axes].map(([servo, followed]) => ({ servo, axes: followed })).sort((a, b) => a.servo - b.servo);
}

// Number of the first servo that follows yaw (tail tilt, steering, rudder), or null
const yawServo = (servoMixer) => servoTargets(servoMixer).find((t) => t.axes.has('yaw'))?.servo ?? null;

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

const OPPOSITE_SPIN = { cw: 'ccw', ccw: 'cw' };
const turned = (spin, reversed) => (reversed ? OPPOSITE_SPIN[spin] : spin);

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
 * Returns [{ index, x, z, stack (0 = on top), spin }].
 */
function deriveMotorLayout(motorMixer, opts = {}) {
    const rules = activeMotors(motorMixer);
    const R = opts.radius || MR_RADIUS[rules.length] || 0.18;
    const maxMag = Math.max(1e-9, ...rules.map((r) => Math.hypot(r.roll, r.pitch)));
    const maxX = Math.max(...rules.map((r) => Math.abs(r.roll) / maxMag * R));
    const keyOf = (r) => `${r.roll.toFixed(3)}/${r.pitch.toFixed(3)}`;
    const total = new Map();
    rules.forEach((r) => total.set(keyOf(r), (total.get(keyOf(r)) || 0) + 1));
    const seen = new Map();
    let unplaced = 0;
    return rules.map((r) => {
        const motor = { index: r.index, x: -r.roll / maxMag * R, z: r.pitch / maxMag * R, stack: 0, spin: null };
        if (r.yaw) motor.spin = turned(r.yaw > 0 ? 'ccw' : 'cw', opts.reversed);
        if (Math.hypot(r.roll, r.pitch) < 1e-6) {
            // no roll/pitch authority (e.g. Hex H centre motors): sides, right first
            motor.x = (unplaced % 2 === 0 ? 1 : -1) * R * 0.8;
            motor.z = 0;
            unplaced++;
            return motor;
        }
        const key = keyOf(r);
        const count = seen.get(key) || 0;
        seen.set(key, count + 1);
        if (opts.hints?.splitCoincident && total.get(key) > 1) {
            // side by side instead of stacked; first one on the left, as
            // resources/motor_order/atail_quad.svg draws the A-tail (M1 rear left, M3 rear right)
            motor.x = (count === 0 ? -1 : 1) * 0.67 * maxX;
        } else {
            motor.stack = count;
        }
        return motor;
    });
}

/*
 * Fixed-wing motors: one motor on the centre line; with several, the yaw
 * weight tells the side (yaw > 0 speeds up for a yaw to the right, so that
 * motor sits on the left wing). The propeller direction is not in the mixer.
 * Returns [{ index, side ('L'|'R'|null) }].
 */
function airplaneMotors(motorMixer) {
    const rules = activeMotors(motorMixer);
    let alternate = 0;
    return rules.map((r) => {
        let side = null;
        if (rules.length > 1) {
            if (r.yaw > 0) side = 'L';
            else if (r.yaw < 0) side = 'R';
            else side = SIDES[alternate++ % 2];
        }
        return { index: r.index, side };
    });
}

// ---------------------------------------------------------------- part helpers

function makePart(p) {
    return { side: null, label: null, servo: null, motor: null, spin: null, color: COLORS.option,
        meshes: [], joints: [], rest: 0, kind: 'static', ...p, movable: !!p.joints?.length };
}

const servoLabel = (servo) => (servo === null || servo === undefined ? null : `S${servo}`);

// Part of a surface: identity and label from the surface { id, role, kind, side?, servo?, label? }
const surfacePart = (s, props) => makePart({ id: s.id, role: s.role, kind: s.kind, side: s.side || null, servo: s.servo ?? null,
    label: s.label ?? servoLabel(s.servo), ...props });

// Sides a surface sits on: its own, or both (one servo for both, or no side given)
const sidesOf = (s) => (s.both || !s.side ? SIDES : [s.side]);

/*
 * Motor with propeller. axis: thrust direction, at: hub position, bell: motor radius.
 * Returns the meshes and the rotor description.
 */
function propellerMeshes(at, axis, r, bell) {
    const a = unit(axis);
    const meshes = [];
    const base = sub(at, mul(a, bell * 1.4));
    meshes.push(cylinder(base, sub(at, mul(a, bell * 0.25)), bell * 0.75, 'motor'));
    meshes.push(cylinder(sub(at, mul(a, bell * 0.25)), add(at, mul(a, bell * 0.2)), bell * 0.3, 'metal'));
    // two-blade propeller across the hub as a thin plate
    const ref = Math.abs(a[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const bladeDir = unit(cross(a, ref));
    const chordDir = unit(cross(a, bladeDir));
    const w = Math.max(0.006, r * 0.09);
    const hubPt = add(at, mul(a, 0.002));
    const end = (k) => add(hubPt, mul(bladeDir, k * r * 0.96));
    const section = (k) => ({ le: add(end(k), mul(chordDir, -w / 2)), te: add(end(k), mul(chordDir, w / 2)) });
    meshes.push(plate(section(-1), section(1), a, Math.max(0.0015, r * 0.012), 'blade'));
    meshes.push(disc(add(at, mul(a, 0.001)), a, r));
    return { meshes, rotor: { origin: at, axis: a, r } };
}

// A motor of the mixer, numbered as its rule; index 0: not numbered
const motorBase = (index) => ({ id: `motor${index}`, role: 'motor', kind: 'motor', motor: index,
    label: index ? `M${index}` : null, color: COLORS.motor });

// Motor with propeller as a part; props override it (spin, attach, labelAt, ...)
function motorPart(index, at, axis, r, bell, props = {}) {
    const { meshes, rotor } = propellerMeshes(at, axis, r, bell);
    return makePart({ ...motorBase(index), color: props.spin ? COLORS[props.spin] : COLORS.motor, meshes, rotor,
        labelAt: add(at, mul(unit(axis), r * 0.35 + 0.02)), ...props });
}

// ---------------------------------------------------------------- fixed wing

// Fuselage and canopy lofts are listed nose to tail: stations { z, w, h, y }
function flyingWingGeometry() {
    const wing = liftingSurface({ root: [0, 0, -0.17], halfSpan: 0.6, rootChord: 0.36, tipChord: 0.16,
        sweep: 28, t: 0.11, camber: 0.01, ...dihedral(1) });
    const tip = wing.at('R', 1);
    return {
        wing,
        winglet: liftingSurface({ root: add(tip.le, [0, 0, 0.03]), halfSpan: 0.11, rootChord: 0.13, tipChord: 0.07,
            sweep: 35, spanDir: [0.15, 1, 0], up: [1, -0.15, 0], t: 0.09, camber: 0 }),
        // only with a yaw servo: fin on the rear centre body, behind the mast foot (z 0.05) and with its
        // trailing edge at z 0.20..0.205, about 3 cm ahead of the pusher propeller (z 0.23)
        fin: finSurface({ root: [0, 0.02, 0.07], halfSpan: 0.15, rootChord: 0.13, tipChord: 0.065, sweep: 25, t: 0.09 }),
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

function jetGeometry(vtail) {
    const intake = (sx) => loft([{ z: -0.22, w: 0.0, h: 0.0, y: -0.01, x: sx * 0.07 }, { z: -0.2, w: 0.045, h: 0.06, y: -0.01, x: sx * 0.07 },
        { z: 0.05, w: 0.04, h: 0.055, y: -0.005, x: sx * 0.062 }, { z: 0.15, w: 0, h: 0, y: 0, x: sx * 0.055 }]);
    const g = {
        wing: liftingSurface({ root: [0, -0.005, -0.12], halfSpan: 0.5, rootChord: 0.42, tipChord: 0.14,
            sweep: 35, t: 0.08, camber: 0.01, ...dihedral(-1) }),
        body: [loft([
            { z: -0.66, w: 0, h: 0, y: 0 }, { z: -0.6, w: 0.045, h: 0.05, y: 0.002 },
            { z: -0.45, w: 0.10, h: 0.11, y: 0.008 }, { z: -0.2, w: 0.13, h: 0.13, y: 0.01 },
            { z: 0.2, w: 0.12, h: 0.12, y: 0.01 }, { z: 0.5, w: 0.09, h: 0.09, y: 0.012 },
            { z: 0.62, w: 0.085, h: 0.085, y: 0.012 },
        ]), loft([{ z: -0.5, w: 0, h: 0, y: 0.05 }, { z: -0.44, w: 0.06, h: 0.05, y: 0.06 },
            { z: -0.3, w: 0.075, h: 0.06, y: 0.065 }, { z: -0.15, w: 0.05, h: 0.04, y: 0.06 },
            { z: -0.08, w: 0, h: 0, y: 0.057 }], 'canopy'),
        intake(1), intake(-1)],
        nose: [0, 0, -0.66], tailEnd: [0, 0.012, 0.62], bottomY: -0.055, gimbalAt: [0, -0.06, -0.42],
        mastAt: [0, 0.07, 0.1], gearAt: { nose: [0, -0.055, -0.40], mains: [[0.13, -0.03, 0.08]] },
    };
    if (vtail) {
        g.vtail = liftingSurface({ root: [0, 0.03, 0.36], halfSpan: 0.24, rootChord: 0.22, tipChord: 0.08,
            sweep: 40, t: 0.08, camber: 0, ...dihedral(38) });
    } else {
        g.stab = liftingSurface({ root: [0, 0.012, 0.40], halfSpan: 0.22, rootChord: 0.17, tipChord: 0.07,
            sweep: 35, t: 0.08, camber: 0, ...dihedral(0) });
        g.fin = finSurface({ root: [0, 0.055, 0.34], halfSpan: 0.19, rootChord: 0.22, tipChord: 0.08, sweep: 45, t: 0.08 });
    }
    return g;
}

// Glider (a single retractable wheel) and motor glider (shorter span, nose and main gear)
function gliderGeometry(vtail, style) {
    const glider = style === 'glider';
    const g = {
        wing: liftingSurface({ root: [0, 0.035, -0.1], halfSpan: glider ? 1.5 : 1.25, rootChord: 0.22, tipChord: 0.09,
            sweep: 1, t: 0.12, camber: 0.035, ...dihedral(3) }),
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
        mastAt: [0, 0.045, 0.16], gearAt: glider
            ? { mainCentre: [0, -0.055, -0.07] }
            : { nose: [0, -0.05, -0.42], mains: [[0.07, -0.04, 0.0]] },
    };
    if (vtail) {
        g.vtail = liftingSurface({ root: [0, 0.03, 0.78], halfSpan: 0.32, rootChord: 0.17, tipChord: 0.1,
            sweep: 15, t: 0.09, camber: 0, ...dihedral(35) });
    } else {
        // T-tail: the stabiliser sits on top of the fin
        g.fin = finSurface({ root: [0, 0.035, 0.74], halfSpan: 0.26, rootChord: 0.2, tipChord: 0.13, sweep: 25, t: 0.09 });
        const top = g.fin.at(null, 1);
        g.stab = liftingSurface({ root: add(top.le, [0, 0.008, 0.01]), halfSpan: 0.30, rootChord: 0.13,
            tipChord: 0.085, sweep: 3, t: 0.09, camber: 0, ...dihedral(0) });
    }
    return g;
}

function trainerGeometry(vtail) {
    const g = {
        wing: liftingSurface({ root: [0, 0.062, -0.1], halfSpan: 0.7, rootChord: 0.22, tipChord: 0.17,
            sweep: 0, t: 0.13, camber: 0.03, ...dihedral(3) }),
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
    if (vtail) {
        g.vtail = liftingSurface({ root: [0, 0.03, 0.44], halfSpan: 0.24, rootChord: 0.16, tipChord: 0.1,
            sweep: 12, t: 0.09, camber: 0, ...dihedral(35) });
    } else {
        g.stab = liftingSurface({ root: [0, 0.03, 0.47], halfSpan: 0.26, rootChord: 0.13, tipChord: 0.1,
            sweep: 5, t: 0.09, camber: 0, ...dihedral(0) });
        g.fin = finSurface({ root: [0, 0.042, 0.45], halfSpan: 0.17, rootChord: 0.16, tipChord: 0.085, sweep: 32, t: 0.09 });
    }
    return g;
}

// Opening angle (deg) between the two wing pairs of the X-wing, symmetric about the wing plane
const XWING_OPENING = 18;

/*
 * X-wing tail sitter: the planform of a Ritewing Mini Drak (1.0 m, forward swept outer panels,
 * long centre body) without its fins. A second wing pair grows out of the same root: the upper
 * pair (wing) and the lower pair (wingLow) are XWING_OPENING apart.
 */
function xwingGeometry() {
    const pair = (deg) => liftingSurface({ root: [0.09, 0, 0], halfSpan: 0.41, rootChord: 0.232, tipChord: 0.2,
        sweep: -3, t: 0.1, camber: 0.01, ...dihedral(deg) });
    return {
        wing: pair(XWING_OPENING / 2),
        wingLow: pair(-XWING_OPENING / 2),
        // blunt nose 0.13 wide, widening in a concave curve to 0.24 at the wing root
        body: [loft([
            { z: -0.285, w: 0.08, h: 0.035, y: 0.004 }, { z: -0.27, w: 0.13, h: 0.06, y: 0.006 },
            { z: -0.18, w: 0.135, h: 0.075, y: 0.01 }, { z: -0.1, w: 0.15, h: 0.08, y: 0.01 },
            { z: -0.04, w: 0.185, h: 0.075, y: 0.008 }, { z: 0, w: 0.24, h: 0.065, y: 0.006 },
            { z: 0.23, w: 0.24, h: 0.04, y: 0.004 }, { z: 0.27, w: 0.2, h: 0.03, y: 0.003 },
        ]), loft([{ z: -0.22, w: 0, h: 0, y: 0.035 }, { z: -0.18, w: 0.07, h: 0.03, y: 0.04 },
            { z: -0.06, w: 0.08, h: 0.03, y: 0.04 }, { z: -0.02, w: 0, h: 0, y: 0.037 }], 'canopy')],
        nose: [0, 0.004, -0.285], tailEnd: [0, 0.003, 0.27], bottomY: -0.035, gimbalAt: [0, -0.035, -0.2],
        mastAt: [0, 0.03, 0.1], gearAt: { nose: [0, -0.03, -0.2], mains: [[0.08, -0.03, 0.12]] },
    };
}

/*
 * Airframe dimensions per style (metres, rough scale models):
 * trainer 1.4 m, flying wing 1.2 m, glider 3.0 m, motor glider 2.5 m, jet 1.0 m, X-wing 1.0 m.
 * A V-tail (vtail) replaces stabiliser and fin; the flying wing has neither.
 */
const AIRFRAMES = { wing: flyingWingGeometry, jet: jetGeometry, glider: gliderGeometry, motorglider: gliderGeometry,
    xwing: xwingGeometry };
const airplaneGeometry = (style, vtail) => (AIRFRAMES[style] || trainerGeometry)(vtail, style);

// Hinged span of the tail surfaces; wing surfaces bring their own
const TAIL_SPAN = { vtail: [0.06, 1], elevator: [0.04, 1] };

/*
 * Hinged trailing edge surfaces on the two halves of a lifting surface, and its
 * fixed structure around them. One servo for both halves: the half s.mirror moves
 * the other way and comes last (the motion arrow uses joint 0); the part has the
 * left colour and its label on the half labelSide.
 */
function addHinged(out, def, surfaces, labelSide, lift = 0.02) {
    const spanOf = (s) => s.span || TAIL_SPAN[s.role];
    for (const side of SIDES) {
        const cuts = surfaces.filter((s) => sidesOf(s).includes(side)).map((s) => ({ span: spanOf(s), hinge: HINGE[s.role] }));
        out.airframe.push(...structurePanels(def, side, cuts));
    }
    for (const s of surfaces) {
        const sides = s.mirror === 'L' ? ['R', 'L'] : sidesOf(s);
        // one joint per half: on a swept surface the two hinge lines are not in line
        const joints = sides.map((side) => trailingEdgeJoint(def, side, spanOf(s), s.role, side === s.mirror ? -1 : 1));
        const own = sides.length === 1 ? sides[0] : null;
        out.parts.push(surfacePart(s, { joints, color: COLORS[s.role + (own || 'L')] || COLORS[s.role],
            labelAt: midTE(def, own || labelSide, spanOf(s), lift) }));
    }
}

// Fin with the rudder s (+ = trailing edge right) from span fraction `from` up; without s a plain fin
function addFin(out, def, s, from) {
    const span = [from, 1];
    out.airframe.push(...structurePanels(def, null, s ? [{ span, hinge: HINGE.rudder }] : []));
    if (!s) return;
    out.parts.push(surfacePart(s, { joints: [trailingEdgeJoint(def, null, span, 'rudder')], color: COLORS.rudder,
        labelAt: add(def.at(null, 0.55).te, [0.03, 0, 0.01]) }));
}

// Spoiler: a plate on the upper side between 36 % and 52 % chord, hinged at its front edge (+ = extended)
function spoilerJoint(def, side, span) {
    const g = GAP / def.halfSpan;
    const ref = def.panel(side, span[0] + g, span[1] - g);
    const up = def.upFor(side);
    const section = (sec) => ({ le: add(panelPoint(ref, sec.le, sec.te, 0.36, 'upper'), mul(up, 0.0015)),
        te: add(panelPoint(ref, sec.le, sec.te, 0.52, 'upper'), mul(up, 0.0015)) });
    const root = section(ref.root), tip = section(ref.tip);
    return hingeJoint(root.le, tip.le, 'flap', RANGES.spoiler, [plate(root, tip, up, 0.002)]);
}

function spoilerPart(def, s) {
    const joints = sidesOf(s).map((side) => spoilerJoint(def, side, s.span || [0.25, 0.55]));
    return surfacePart(s, { joints, color: COLORS.spoiler, rest: -1, labelAt: add(joints[joints.length - 1].origin, [0, 0.04, 0]) });
}

function noseMotor(g, m, style) {
    const at = add(g.nose, [0, 0, -0.035]);
    const p = motorPart(m.index, at, [0, 0, -1], style === 'trainer' ? 0.13 : 0.14, 0.015);
    // spinner
    p.meshes.push(loft([{ z: at[2] - 0.03, w: 0, h: 0, y: at[1] }, { z: at[2] - 0.015, w: 0.03, h: 0.03, y: at[1] },
        { z: at[2] + 0.025, w: 0.045, h: 0.045, y: at[1] }], 'metal'));
    return p;
}

const pusherMotor = (g, m) => motorPart(m.index, add(g.tailEnd, [0, 0, 0.03]), [0, 0, 1], 0.11, 0.015);

// Pusher on a pylon above the fuselage behind the wing (the tail is in the way at the end)
function pusherPodMotor(g, m) {
    const h = 0.13;
    const p = motorPart(m.index, add(g.mastAt, [0, h, 0.03]), [0, 0, 1], 0.1, 0.014);
    p.meshes.push(box(add(g.mastAt, [0, h / 2, 0]), [0.012, h, 0.04], 'body'));
    return p;
}

const tailEdf = (g, m) => makePart({ ...motorBase(m.index), labelAt: add(g.tailEnd, [0, 0.07, 0.02]),
    meshes: [duct(add(g.tailEnd, [0, 0, -0.06]), add(g.tailEnd, [0, 0, 0.005]), 0.04, 0.006, 'metal'),
        disc(add(g.tailEnd, [0, 0, -0.02]), [0, 0, 1], 0.034, 'dark')] });

/*
 * Wing motor on the side m.side: 'wingPusher' behind the trailing edge, 'wingTractor' in a
 * nacelle on the leading edge; 'wing' (preset, no build): a flying wing pushes, an airplane pulls.
 * Nacelle lofts: stations { z, w, h, y, x }.
 */
function wingMotor(g, m, style) {
    const wing = style === 'wing';
    const st = g.wing.at(m.side || 'L', wing ? 0.3 : 0.32);
    if (m.place === 'wingPusher' || (m.place === 'wing' && wing)) {
        const at = add(st.te, [0, wing ? 0 : -0.012, 0.03]);
        const p = motorPart(m.index, at, [0, 0, 1], wing ? 0.09 : 0.1, 0.012);
        // an airplane wing is thin: the motor sits on the end of a nacelle under the wing
        if (!wing) {
            p.meshes.push(loft([{ z: st.le[2] - 0.04, w: 0, h: 0, y: at[1] - 0.004, x: st.le[0] },
                { z: st.le[2] - 0.015, w: 0.04, h: 0.045, y: at[1] - 0.004, x: st.le[0] },
                { z: st.le[2] + 0.05, w: 0.05, h: 0.055, y: at[1], x: lerp(st.le, st.te, 0.3)[0] },
                { z: at[2] - 0.005, w: 0.03, h: 0.03, y: at[1], x: at[0] }], 'body'));
        }
        return p;
    }
    const at = add(st.le, [0, -0.012, wing ? -0.08 : -0.09]);
    const p = motorPart(m.index, at, [0, 0, -1], wing ? 0.09 : 0.11, wing ? 0.012 : 0.014);
    // nacelle from the propeller back into the wing; a flying wing's chord is short
    const tail = wing ? Math.min(0.16, (st.te[2] - st.le[2]) * 0.8) : 0.2;
    p.meshes.push(loft([{ z: at[2] + 0.005, w: 0.03, h: 0.03, y: at[1], x: at[0] },
        { z: at[2] + 0.04, w: 0.05, h: 0.055, y: at[1], x: at[0] },
        { z: st.le[2] + tail * 0.6, w: 0.045, h: 0.05, y: at[1] + 0.004, x: at[0] },
        { z: st.le[2] + tail, w: 0, h: 0, y: at[1] + 0.008, x: at[0] }], 'body'));
    return p;
}

const MOTOR_PLACES = { nose: noseMotor, pusher: pusherMotor, pusherPod: pusherPodMotor, tailEdf };

// Motor m: { index, place, side?, spin? } of a fixed wing; index 0 is a propeller without a motor rule.
// With a spin (motor step of the wizard) the arrow reads as seen from the side the thrust points
// to, the nose, also on a pusher.
function airplaneMotorPart(g, m, style) {
    const part = (MOTOR_PLACES[m.place] || wingMotor)(g, m, style);
    if (m.spin && part.rotor) Object.assign(part, { spin: m.spin, color: COLORS[m.spin], rotor: { ...part.rotor, axis: [0, 0, -1] } });
    return m.index ? part : Object.assign(part, { id: 'propeller', motor: null });
}

// Retractable gear: + = extended, legs fold up (nose leg forward, mains inward)
function gearPart(gearAt, s) {
    const leg = (top, length, r, axis, fold = 85) => {
        const hub = add(top, [0, -length, 0]);
        const w = r * 0.7;
        return { origin: top, axis, range: [fold, 0], sign: 1, meshes: [cylinder(top, hub, 0.004, 'metal'),
            cylinder(add(hub, [-w / 2, 0, 0]), add(hub, [w / 2, 0, 0]), r, 'dark')] };
    };
    const joints = [];
    if (gearAt.mainCentre) joints.push(leg(gearAt.mainCentre, 0.035, 0.03, [1, 0, 0], 80));
    if (gearAt.nose) joints.push(leg(gearAt.nose, 0.08, 0.022, [1, 0, 0]));
    for (const m of gearAt.mains || []) {
        // left leg folds inward = towards +x: rotation about +z; right leg about -z
        joints.push(leg(mirror(m), 0.09, 0.026, [0, 0, 1]), leg(m, 0.09, 0.026, [0, 0, -1]));
    }
    return surfacePart(s, { joints, color: COLORS.option, rest: 1,
        labelAt: add(gearAt.nose || gearAt.mainCentre, [0.05, -0.05, 0]) });
}

// Folding motor mast (+ = extended): pylon rotates aft into the fuselage, motor 1 or an EDF rides on it
function mastParts(g, s, style) {
    const foot = g.mastAt;
    const edf = s.role === 'edfMast';
    const h = edf ? 0.09 : 0.15;
    const topAt = add(foot, [0, h, 0]);
    const pylon = box(add(foot, [0, h / 2, 0]), [0.012, h, 0.035], 'part');
    const mast = surfacePart(s, { joints: [{ origin: foot, axis: [1, 0, 0], range: [95, 0], sign: 1, meshes: [pylon] }],
        color: COLORS.option, rest: -1, labelAt: add(topAt, [0.05, 0.03, 0]) });
    if (edf) {
        return [mast, makePart({ ...motorBase(1), attach: s.id, labelAt: add(topAt, [-0.06, 0.05, 0]),
            meshes: [duct(add(topAt, [0, 0.035, -0.06]), add(topAt, [0, 0.035, 0.06]), 0.035, 0.005, 'metal'),
                disc(add(topAt, [0, 0.035, -0.02]), [0, 0, -1], 0.03, 'dark')] })];
    }
    return [mast, motorPart(1, add(topAt, [0, 0, -0.03]), [0, 0, -1], style === 'glider' ? 0.13 : 0.12, 0.014, { attach: s.id })];
}

// Click volume of the gimbal: centred below the mount, about twice the parts' extent
// (pan bracket 0.05 wide, roll plate 0.05 x 0.03, camera 0.03 x 0.026 x 0.034, from the mount down to -0.045)
const GIMBAL_HIT = { offset: [0, -0.028, -0.004], size: [0.1, 0.075, 0.08] };

/*
 * Gimbal: nested joints pan (outer) -> roll -> tilt (camera). The camera looks
 * forward (-z). Axes so that + is up / right / right (generator convention):
 *   pan  about -y (camera turns to +x), tilt about +x (camera looks up),
 *   roll about -z (the camera's up vector leans to +x, i.e. clockwise seen from behind).
 */
function gimbalParts(mount, gimbals) {
    const c = add(mount, [0, -0.03, 0]);
    const joint = {
        pan: { origin: mount, axis: [0, -1, 0], range: [-60, 60], meshes: [cylinder(mount, add(mount, [0, -0.012, 0]), 0.022, 'part'),
            box(add(mount, [0, -0.02, 0]), [0.05, 0.006, 0.012], 'part')] },
        roll: { origin: c, axis: [0, 0, -1], range: [-30, 30], meshes: [box(add(c, [0, 0.008, 0.012]), [0.05, 0.03, 0.006], 'part')] },
        tilt: { origin: c, axis: [1, 0, 0], range: [-45, 45], meshes: [box(c, [0.03, 0.026, 0.034], 'part'),
            cylinder(add(c, [0, 0, -0.017]), add(c, [0, 0, -0.026]), 0.009, 'dark'), disc(add(c, [0, 0, -0.0265]), [0, 0, -1], 0.007, 'lens')] },
    };
    const axes = Object.keys(joint).map((kind) => gimbals.find((s) => s.kind === kind)).filter(Boolean);
    return axes.map((s, i) => surfacePart(s, {
        // The outer part carries an invisible click volume around the whole assembly (material
        // 'hit', js/vehicle3dScene.js): the small parts alone are hard to hit with the mouse
        // A tilt-only gimbal gets a stem: without pan bracket and roll plate the camera would float
        meshes: i === 0 ? [box(add(mount, GIMBAL_HIT.offset), GIMBAL_HIT.size, 'hit'),
            ...(s.kind === 'tilt' ? [cylinder(mount, add(c, [0, 0.013, 0]), 0.006, 'part')] : [])] : [],
        joints: [{ ...joint[s.kind], neutral: 0, sign: 1, parent: axes[i - 1]?.id }],
        color: COLORS.gimbal,
        labelAt: add(c, [0.06 + i * 0.07, -0.03 - i * 0.03, 0]),
    }));
}

// Free channels: a servo with a horn each (size: its side length), in rows of `perRow` centred on
// `row`; sweep: how far the outer ones are ahead of the middle, as a share of their distance to it.
// The label is below its servo on the screen, where it does not hide it, and the next row below
// that: aft (for the view from above) and down (for the low ones from behind).
const freeSurface = (servo) => ({ id: `servo${servo}`, role: 'free', kind: 'free', servo });
function freeParts(surfaces, row, { size = 0.04, pitch = 0.07, perRow = surfaces.length, sweep = 0 } = {}) {
    const scaled = (v) => mul(v, size);
    const below = (aft, down) => scaled([0, -down, aft]);
    return surfaces.map((s, i) => {
        const line = Math.floor(i / perRow);
        const inLine = Math.min(perRow, surfaces.length - line * perRow);
        const x = (i % perRow - (inLine - 1) / 2) * pitch;
        const at = add(row, add([x, 0, -sweep * Math.abs(x)], below(line * 2, line * 1.8)));
        const hornOrigin = add(at, scaled([0, 0.3, 0]));
        const horn = box(add(hornOrigin, scaled([0.3, 0.05, 0])), scaled([0.75, 0.075, 0.2]), 'part');
        // the grey of the motor labels: a name in white is hard to read on the lighter COLORS.free
        return surfacePart(s, { meshes: [box(at, scaled([1, 0.5, 1]), 'dark')], color: COLORS.motor,
            joints: [{ origin: hornOrigin, axis: [0, 1, 0], range: [-45, 45], neutral: 0, sign: 1, meshes: [horn] }],
            labelAt: add(at, below(1.2, 0.7)) });
    });
}

// ---------------------------------------------------------------- VTOL

/*
 * Motor of a VTOL layout (js/vtolMixer.js vtolMotors: { prop, spin, ... }) with its foot at
 * `foot` and thrust along `thrust`: the propeller in front of the motor (tractor) or behind it
 * (pusher). rotor.axis is the thrust direction, so the spin reads as seen from the side the
 * thrust points to (from above in hover, as the layouts give it).
 */
function vtolMotorPart(index, m, foot, thrust, r, bell) {
    const t = unit(thrust);
    const out = m.prop === 'pusher' ? mul(t, -1) : t;
    const p = motorPart(index, add(foot, mul(out, bell * 1.4 + 0.004)), out, r, bell, { spin: m.spin || null });
    p.rotor = { ...p.rotor, axis: t };
    return p;
}

const layoutSide = (m) => (m.y > 0 ? 'L' : m.y < 0 ? 'R' : null); // layouts: y left

// Nacelle along z at (x, y) from z0 to z1; open: the end the motor sits on ('front'|'rear')
function nacelle(x, y, z0, z1, open) {
    const st = [{ z: z0, w: 0.03, h: 0.03 }, { z: z0 + 0.03, w: 0.045, h: 0.05 }, { z: z1 - 0.05, w: 0.04, h: 0.045 }, { z: z1, w: 0, h: 0 }];
    if (open === 'rear') st.reverse().forEach((s, i) => { s.z = [z0, z0 + 0.05, z1 - 0.03, z1][i]; });
    return loft(st.map((s) => ({ ...s, x, y })), 'body');
}

/*
 * Tilt servo angle (deg away from vertical) at the servo position: +1 airplane (90, thrust to
 * the nose), 0 = 45, hover at -0.8 = 0 (js/vtolMixer.js WEIGHTS): 45 - 0.8 * (45 - r0) = 0.
 */
const TILT_RANGE = [-11.25, 90];
const TILT_NEUTRAL = 45;

/*
 * Tilt rotor / quadplane on the trainer: front motors on nacelles
 * under the wing, rear motors on a pylon behind the wing (centre) or on booms from the nacelles
 * (sides), a forward motor pushes at the tail end. Lift motors point up in hover. A tilting motor
 * rides on the joint of its tilt servo (generator surface tilt_<motor>), shown in the airplane
 * position; the propeller swings to the side its tilt names.
 */
const LIFT = { span: 0.4, ahead: 0.12, r: 0.11, rearR: 0.1, bell: 0.014, pylon: 0.17 };
// Forward motor at the tail end: a small propeller just behind the fin, so the status tab (camera
// behind the model, js/statusAvatar3d.js fitSpan) still shows all of it
const FORWARD = { r: 0.06, bell: 0.01, gap: 0.005 };

// Motor number of a VTOL motor: its output (order: motor id per output, js/vtolMixer.js planVtol)
const outputNumber = (order, m, i) => (order ? order.indexOf(m.id) + 1 || i + 1 : i + 1);

/*
 * Click volume of a tilt servo: the propeller disc of its motor (material 'hit', never drawn), on
 * the joint so it swings with the motor. A thin cylinder through the disc, inside the radius of the
 * drawn disc: the joints are small and hard to hit with the mouse.
 */
const TILT_HIT_HALF = 0.006;
const tiltHit = (rotor) => cylinder(sub(rotor.origin, mul(rotor.axis, TILT_HIT_HALF)), add(rotor.origin, mul(rotor.axis, TILT_HIT_HALF)),
    rotor.r * 0.99, 'hit');

function tiltrotorParts(g, motors, tilts, out, order) {
    const tailZ = (g.stab || g.vtail || { root: g.tailEnd }).root[2];
    const rearZ = (g.wing.root[2] + g.wing.rootChord + tailZ) / 2;
    const lift = motors.filter((m) => !m.forward);
    const stations = {};
    for (const side of SIDES) {
        const own = lift.filter((m) => layoutSide(m) === side);
        if (!own.length) continue;
        const st = g.wing.at(side, LIFT.span);
        const n = stations[side] = { x: st.le[0], y: st.le[1] - 0.012, front: st.le[2] - LIFT.ahead };
        out.airframe.push(nacelle(n.x, n.y, n.front, st.te[2] + 0.03, 'front'));
        if (own.some((m) => m.x < 0)) out.airframe.push(cylinder([n.x, n.y, st.te[2]], [n.x, n.y, rearZ + 0.03], 0.008, 'carbon'));
    }
    if (lift.some((m) => m.x < 0 && !layoutSide(m))) {
        out.airframe.push(box([0, (0.04 + LIFT.pylon) / 2, rearZ], [0.012, LIFT.pylon - 0.04, 0.04], 'body'));
    }
    motors.forEach((m, i) => {
        const side = layoutSide(m);
        const up = m.prop === 'pusher' ? -1 : 1;  // the motor stands on top, a pusher hangs below
        const n = outputNumber(order, m, i);
        if (m.forward) {
            out.parts.push(vtolMotorPart(n, m, add(g.tailEnd, [0, 0, FORWARD.gap]), [0, 0, -1], FORWARD.r, FORWARD.bell));
            return;
        }
        let foot;
        if (m.x > 0) foot = [stations[side].x, stations[side].y + up * 0.02, stations[side].front + 0.015];
        else foot = side ? [stations[side].x, stations[side].y + up * 0.008, rearZ] : [0, LIFT.pylon, rearZ];
        const motor = vtolMotorPart(n, m, foot, [0, 1, 0], m.x > 0 ? LIFT.r : LIFT.rearR, LIFT.bell);
        const s = tilts.find((t) => t.motor === m.id);
        if (s) {
            // the propeller swings to the front (forward) or back: about -x or +x, a pusher's the other way
            const axis = [(m.tilt === 'forward' ? -1 : 1) * up, 0, 0];
            const joint = { origin: foot, axis, range: TILT_RANGE, neutral: TILT_NEUTRAL, sign: 1,
                meshes: [box(foot, [0.03, 0.005, 0.03], 'part'), tiltHit(motor.rotor)] };
            const tilt = surfacePart(s, { color: side ? COLORS['aileron' + side] : COLORS.rudder, rest: 1, joints: [joint],
                meshes: [cylinder(add(foot, [-0.02, 0, 0]), add(foot, [0.02, 0, 0]), 0.005, 'dark')],
                labelAt: add(foot, [(side === 'L' ? -1 : 1) * 0.08, -0.04, 0]) });
            // label where the motor is at rest
            Object.assign(motor, { attach: s.id, labelAt: rotate(motor.labelAt, foot, axis, jointAngle(joint, tilt.rest)) });
            out.parts.push(tilt);
        }
        out.parts.push(motor);
    });
}

/*
 * Tail sitter motors at the leading edge, tractors (a pusher at the trailing edge): left / right
 * on the wing, top / bottom above / below it on a strut (airplane attitude, layouts: y left, z up),
 * a centre motor ahead of the nose. On the X-wing one motor on each panel, top on the upper pair.
 */
const SITTER = {
    wing: { span: 0.3, offset: 0.11, r: 0.09, bell: 0.012 },
    // upper and lower propeller 2 * (0.7 * 0.41 * sin 9 + 0.04 * cos 9) = 0.169 apart > 2 * 0.075
    xwing: { span: 0.7, offset: 0.04, r: 0.075, bell: 0.011 },
};

function tailsitterParts(g, motors, out, order) {
    const cfg = g.wingLow ? SITTER.xwing : SITTER.wing;
    motors.forEach((m, i) => {
        const side = layoutSide(m);
        const def = g.wingLow && m.z < 0 ? g.wingLow : g.wing;
        const off = m.z ? Math.sign(m.z) * cfg.offset : -0.012;
        let c, zLe, zTe;
        const meshes = [];
        if (side) {
            const st = def.at(side, cfg.span);
            c = add(st.le, mul(def.upFor(side), off));
            [zLe, zTe] = [st.le[2], st.te[2]];
            if (m.z) meshes.push(cylinder(add(st.le, [0, 0, 0.04]), add(c, [0, 0, 0.04]), 0.005, 'body'));
        } else {
            c = [0, g.nose[1] + Math.sign(m.z) * SITTER.wing.offset * 1.1, 0];
            [zLe, zTe] = [g.nose[2] + 0.05, g.wing.root[2] + g.wing.rootChord * 0.6];
            if (m.z) meshes.push(cylinder([0, Math.sign(m.z) * 0.02, zLe + 0.08], [0, c[1], zLe + 0.08], 0.005, 'body'));
        }
        const pusher = m.prop === 'pusher';
        const foot = [c[0], c[1], pusher ? zTe + 0.015 : zLe - 0.07];
        meshes.push(pusher ? nacelle(c[0], c[1], zLe - 0.02, foot[2], 'rear')
            : nacelle(c[0], c[1], foot[2], zLe + Math.min(0.16, (zTe - zLe) * 0.8), 'front'));
        const p = vtolMotorPart(outputNumber(order, m, i), m, foot, [0, 0, -1], cfg.r, cfg.bell);
        p.meshes.unshift(...meshes);
        out.parts.push(p);
    });
}

// Tail sitters stand on the trailing edge, nose up: +90 deg about +x turns the nose (-z) to +y
const STAND = { axis: [1, 0, 0], deg: 90 };
const STAND_VIEW = [0.9, 0.8, 1.3];
// Hinged span of the X-wing elevons on their panel
const XWING_ELEVON_SPAN = [0.12, 0.95];

/*
 * Free channels of an airplane: behind the tail, clear of the airframe and the propellers in the
 * views of the servo wizard page. Size and distance follow the wing, which sets how large the model
 * is drawn. With a tail the outer ones are beside it, in the space behind the wing: the model is
 * hardly drawn smaller for them.
 */
function airplaneFreeParts(g, surfaces) {
    const tipX = g.wing.at('R', 1).te[0];
    const defs = [g.wing, g.winglet, g.stab, g.vtail, g.fin].filter(Boolean);
    const aft = Math.max(g.tailEnd[2], ...defs.flatMap((d) => [0, 1].map((s) => d.at('R', s).te[2])));
    return freeParts(surfaces, [0, g.bottomY, aft + 0.15 * tipX],
        { size: 0.12 * tipX, pitch: 0.55 * tipX, perRow: 3, sweep: g.stab || g.vtail ? 0.8 : 0 });
}

/*
 * Fixed-wing airframe from a surface list.
 * spec: { style, vtail (V-tail instead of stabiliser and fin), surfaces: [s], motors: [{ index, place, side, spin? }],
 *         vtol?: { motors (vtolMotors), tilts (motor tilt surfaces), order (motor id per output) } }
 * surface s: { id, role, kind, side, span?, servo, label, both? (one servo for both wings),
 *              mirror? (with both: the side 'L'|'R' that moves the other way) }
 */
function buildAirplane({ style, vtail, surfaces, motors, vtol }) {
    const g = airplaneGeometry(style, vtail);
    const out = { airframe: [...g.body], parts: [] };
    const byRole = (...roles) => surfaces.filter((s) => roles.includes(s.role));

    // wing with trailing edge surfaces, winglets and spoilers; the X-wing has an elevon per panel (s.panel)
    if (g.wingLow) {
        const onPair = (pair) => byRole('elevon').filter((s) => s.panel?.startsWith(pair)).map((s) => ({ ...s, span: XWING_ELEVON_SPAN }));
        addHinged(out, g.wing, onPair('top'), 'R');
        addHinged(out, g.wingLow, onPair('bottom'), 'R', -0.02);
    } else {
        addHinged(out, g.wing, byRole('aileron', 'flap', 'elevon'), 'R');
    }
    if (g.winglet) out.airframe.push(...SIDES.map((side) => g.winglet.panel(side, 0, 1)));
    out.parts.push(...byRole('spoiler').map((s) => spoilerPart(g.wing, s)));

    // tail
    const [rudder] = byRole('rudder');
    if (g.vtail) {
        addHinged(out, g.vtail, byRole('vtail'), 'L', 0.025);
    } else if (g.stab) {
        addHinged(out, g.stab, byRole('elevator'), 'R', 0.025);
        addFin(out, g.fin, rudder, 0.04);
    } else if (rudder) {
        // flying wing with a yaw servo: the fin on the rear centre body carries the rudder, which starts above the body
        addFin(out, g.fin, rudder, 0.1);
    }

    // drive and options
    out.parts.push(...motors.map((m) => airplaneMotorPart(g, m, style)));
    if (vtol?.tailsitter) tailsitterParts(g, vtol.motors, out, vtol.order);
    else if (vtol) tiltrotorParts(g, vtol.motors, vtol.tilts, out, vtol.order);
    const [gear] = byRole('gear');
    if (gear) out.parts.push(gearPart(g.gearAt, gear));
    const [mast] = byRole('motorMast', 'edfMast');
    if (mast) out.parts.push(...mastParts(g, mast, style));
    out.parts.push(...gimbalParts(g.gimbalAt, byRole('gimbal')), ...airplaneFreeParts(g, byRole('free')));

    // mount: where an FC would sit, above the wing root at mid chord
    return { ...out, mount: [0, 0, g.wing.root[2] + g.wing.rootChord / 2] };
}

// ---------------------------------------------------------------- presets

function splitSpan(span, n, i) {
    const w = (span[1] - span[0]) / n;
    return [span[0] + i * w, span[0] + (i + 1) * w];
}

/*
 * Preset -> fixed-wing surface list. Symmetric pairs: the lower servo number is
 * the left surface (as in the preset images, js/model.js imageOutputsNumbers:
 * first ROLL marker red/left). A single aileron or elevon servo drives both
 * sides, the right one mirrored. Servos beyond what the airframe has surfaces
 * for are drawn as free channels.
 */
function presetAirplaneSurfaces(servoMixer) {
    const targets = servoTargets(servoMixer);
    const byRole = (role) => targets.filter((t) => airplaneRole(t.axes) === role);
    const surfaces = [];
    const spare = byRole('free');
    // wing surfaces in pairs from the root outwards; the first elevon pair is elevonL / elevonR
    const wingPairs = (role, span) => {
        const list = byRole(role);
        if (list.length === 1) {
            surfaces.push({ id: role, role, kind: 'flap', span, servo: list[0].servo, both: true, mirror: role === 'flap' ? null : 'R' });
            return;
        }
        for (let i = 0; i + 1 < list.length; i += 2) {
            const seg = i / 2 + 1;
            const segSpan = list.length > 2 ? splitSpan(span, Math.floor(list.length / 2), seg - 1) : span;
            const name = role === 'elevon' && seg === 1 ? role : role + seg;
            SIDES.forEach((side, k) => surfaces.push({ id: name + side, role, kind: 'flap', side, span: segSpan, servo: list[i + k].servo }));
        }
        if (list.length % 2 === 1) spare.push(list[list.length - 1]);
    };
    // tail surfaces: the first two servos are the left and the right half, a single servo drives both
    const tailHalves = (role) => {
        const list = byRole(role);
        if (list.length === 1) surfaces.push({ id: role, role, kind: 'flap', servo: list[0].servo });
        else list.slice(0, 2).forEach((t, i) => surfaces.push({ id: role + SIDES[i], role, kind: 'flap', side: SIDES[i], servo: t.servo }));
        spare.push(...list.slice(2));
    };
    const single = (role, surface) => {
        const [first, ...rest] = byRole(role);
        if (first) surfaces.push({ ...surface, servo: first.servo });
        spare.push(...rest);
    };
    wingPairs('aileron', byRole('flap').length ? [0.45, 0.95] : [0.5, 0.95]);
    wingPairs('flap', [0.06, 0.42]);
    wingPairs('elevon', [0.3, 0.95]);
    tailHalves('vtail');
    tailHalves('elevator');
    single('rudder', { id: 'rudder', role: 'rudder', kind: 'side' });
    Object.entries({ gimbalTilt: 'tilt', gimbalRoll: 'roll', gimbalPan: 'pan' })
        .forEach(([role, kind]) => single(role, { id: `gimbal${kind}`, role: 'gimbal', kind }));
    spare.sort((a, b) => a.servo - b.servo).forEach((t) => surfaces.push(freeSurface(t.servo)));
    return surfaces;
}

function describeAirplanePreset({ motorMixer, servoMixer }) {
    const surfaces = presetAirplaneSurfaces(servoMixer);
    const has = (role) => surfaces.some((s) => s.role === role);
    const wing = has('elevon') && !has('elevator') && !has('vtail');
    const centre = wing ? 'pusher' : 'nose';
    const motors = airplaneMotors(motorMixer).map((m) => ({ ...m, place: m.side ? 'wing' : centre }));
    const generic = !motors.length && !surfaces.length;
    // no motor rules (Custom Airplane): an unnumbered propeller so it still looks like a plane
    if (!motors.length) motors.push({ index: 0, place: centre });
    const style = wing ? 'wing' : 'trainer';
    return { type: wing ? 'flyingWing' : 'airplane', style, generic, view: [0.8, 1.2, 1.3],
        ...buildAirplane({ style, vtail: has('vtail'), surfaces, motors }) };
}

// ---------------------------------------------------------------- multirotor

function multirotorBody(R) {
    const s = R / 0.16;
    return [
        loft([{ z: -0.08 * s, w: 0, h: 0, y: 0 }, { z: -0.07 * s, w: 0.05 * s, h: 0.02 * s, y: 0 },
            { z: -0.03 * s, w: 0.08 * s, h: 0.026 * s, y: 0 }, { z: 0.04 * s, w: 0.08 * s, h: 0.026 * s, y: 0 },
            { z: 0.075 * s, w: 0.05 * s, h: 0.02 * s, y: 0 }, { z: 0.085 * s, w: 0, h: 0, y: 0 }]),
        // camera at the front marks the nose
        cylinder([0, 0.004 * s, -0.07 * s], [0, 0.004 * s, -0.09 * s], 0.009 * s, 'dark'),
        disc([0, 0.004 * s, -0.0905 * s], [0, 0, -1], 0.007 * s, 'lens'),
        // flight direction on top, as the red arrow of the INAV preset images
        box([0, 0.015 * s, 0.025 * s], [0.018 * s, 0.004 * s, 0.07 * s], 'arrow'),
        loft([{ z: -0.01 * s, w: 0.06 * s, h: 0.004 * s, y: 0.015 * s }, { z: -0.075 * s, w: 0, h: 0.004 * s, y: 0.015 * s }], 'arrow'),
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

// V-tail / A-tail: the rear motors sit on a tail boom with a V (arms up, motors tilted inwards)
// or an inverted V (arms down, motors tilted outwards), as in resources/motor_order/*_quad.svg.
// deg: tilt of the rear motors; boom: where the boom ends, as a share of the rear motors' z
const REAR_TILT = { vtail: { deg: 40, boom: 1.35 }, atail: { deg: -40, boom: 0.5 } };

/*
 * One motor of the layout on its arm. frame: { s (scale), propR, generic, rear (REAR_TILT entry),
 * boomEnd }. Returns the arm's shapes (none for the lower motor of a coaxial pair) and the part.
 */
function multirotorMotor(m, { s, propR, generic, rear, boomEnd }) {
    const top = m.stack === 0;
    const tilt = rad(rear && m.z > 0 ? rear.deg : 0);
    const sx = m.x >= 0 ? 1 : -1;
    const axis = tilt ? [-sx * Math.sin(tilt), Math.cos(tilt), 0] : [0, 1, 0];
    const armEnd = [m.x, tilt ? Math.sign(tilt) * 0.035 * s : 0, m.z];
    const hub = add(armEnd, mul(axis, (top ? 0.03 : -0.03) * s));
    const part = motorPart(m.index, hub, axis, propR, 0.014 * s, { spin: generic ? null : m.spin });
    // yaw weight 0: the mixer does not use this motor for yaw, its direction does not matter to the FC
    part.spinIrrelevant = !generic && !m.spin;
    // generic: the motors have no numbers
    if (generic) Object.assign(part, { motor: null, label: null });
    if (top) {
        return { part, arm: [cylinder(tilt ? boomEnd : [0, 0, 0], armEnd, 0.0075 * s, 'carbon'),
            cylinder(add(armEnd, mul(axis, -0.006 * s)), add(armEnd, mul(axis, 0.006 * s)), 0.016 * s, 'carbon')] };
    }
    // lower motor of a coaxial pair: it hangs under the arm with the propeller below
    const { meshes, rotor } = propellerMeshes(hub, [0, -1, 0], propR, 0.014 * s);
    Object.assign(part, { meshes, rotor: { ...rotor, axis: [0, 1, 0] }, labelAt: add(hub, [0, -0.03 * s, 0]) });
    return { part, arm: [] };
}

// Tricopter: the yaw servo tilts the rear motor about the boom; + = thrust to the right
function addTailTilt(parts, servo, s) {
    const rear = parts.find((p) => p.rotor.origin[2] > 0 && Math.abs(p.rotor.origin[0]) < 1e-6);
    if (!rear) return;
    const origin = [0, 0, rear.rotor.origin[2]];
    parts.splice(parts.indexOf(rear), 0, makePart({ id: 'tailTilt', role: 'tailTilt', kind: 'tilt', servo,
        label: servoLabel(servo), color: COLORS.rudder,
        meshes: [box(add(origin, [0.018 * s, 0.0, -0.025 * s]), [0.012 * s, 0.02 * s, 0.024 * s], 'part')],
        joints: [{ origin, axis: [0, 0, -1], range: [-25, 25], neutral: 0, sign: 1,
            meshes: [box(add(origin, [0, 0.008 * s, 0]), [0.03 * s, 0.006 * s, 0.03 * s], 'part')] }],
        labelAt: add(origin, [0.06 * s, 0.03 * s, 0]) }));
    rear.attach = 'tailTilt';
}

/*
 * Multirotor / tricopter from the motor layout.
 * opts: { reversed, hints (PRESET_HINTS entry), tailServo (tricopter yaw servo number), generic }
 */
function describeMultirotor(motorMixer, opts = {}) {
    const layout = deriveMotorLayout(motorMixer, opts);
    const R = Math.max(...layout.map((m) => Math.hypot(m.x, m.z)), 0.1);
    const s = R / 0.16;
    const tops = layout.filter((m) => m.stack === 0).map((m) => [m.x, m.z]);
    const frame = { s, propR: Math.min(0.45 * minDistance(tops), 0.55 * R, 0.2), generic: !!opts.generic,
        rear: REAR_TILT[opts.hints?.tiltRear], boomEnd: null };
    const airframe = multirotorBody(R);
    if (frame.rear) {
        frame.boomEnd = [0, 0, Math.max(...layout.map((m) => m.z)) * frame.rear.boom];
        airframe.push(cylinder([0, 0, 0], frame.boomEnd, 0.009 * s, 'carbon'));
    }
    const parts = layout.map((m) => {
        const { part, arm } = multirotorMotor(m, frame);
        airframe.push(...arm);
        return part;
    });
    if ((opts.tailServo ?? null) !== null) addTailTilt(parts, opts.tailServo, s);
    return { airframe, parts, view: [0.7, 1.1, 1.0] };
}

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

function describeTricopterPreset({ motorMixer, servoMixer, reversed }) {
    const generic = !activeMotors(motorMixer).length;
    return { type: 'tricopter', generic,
        ...describeMultirotor(generic ? GENERIC_TRI : motorMixer, { reversed, generic, tailServo: yawServo(servoMixer) }) };
}

// Generic tilting / vane machines without mixer rules (js/model.js marks them disabled)
function describeBicopter({ reversed }) {
    const airframe = [loft([{ z: -0.07, w: 0, h: 0, y: 0 }, { z: -0.05, w: 0.07, h: 0.06, y: 0 },
        { z: 0.05, w: 0.07, h: 0.06, y: 0 }, { z: 0.08, w: 0, h: 0, y: 0 }]),
    cylinder([-0.2, 0.02, 0], [0.2, 0.02, 0], 0.008, 'carbon')];
    const parts = [];
    // SERVO.BICOPTER_LEFT / _RIGHT = 4 / 5 (js/model.js:15-16); motor 1 left, 2 right (assumed);
    // no mixer rules: directions from resources/motor_order/bicopter.svg (M1 left CW, M2 right CCW)
    [['L', 4, 1, 'cw'], ['R', 5, 2, 'ccw']].forEach(([side, servo, motor, spin]) => {
        const x = side === 'L' ? -0.2 : 0.2;
        const origin = [x, 0.02, 0];
        const id = `tilt${side}`;
        parts.push(makePart({ id, role: 'tilt', kind: 'tilt', side, servo, label: servoLabel(servo),
            color: COLORS['aileron' + side], meshes: [box(add(origin, [0, -0.015, 0]), [0.02, 0.02, 0.03], 'dark')],
            joints: [{ origin, axis: [-1, 0, 0], range: [-30, 30], neutral: 0, sign: 1,
                meshes: [box(add(origin, [0, 0.012, 0]), [0.03, 0.006, 0.03], 'part')] }],
            labelAt: add(origin, [side === 'L' ? -0.06 : 0.06, 0.0, 0]) }));
        parts.push(motorPart(motor, add(origin, [0, 0.045, 0]), [0, 1, 0], 0.15, 0.016, { spin: turned(spin, reversed), attach: id }));
    });
    return { type: 'bicopter', airframe, parts, view: [0.6, 0.9, 1.2] };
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
        const vane = plate({ le: p0, te: add(p0, [0, -0.05, 0]) }, { le: p1, te: add(p1, [0, -0.05, 0]) }, cross(dir, [0, 1, 0]), 0.003);
        return makePart({ id: v.id, role: 'vane', kind: 'vane', side: v.side || null, servo: v.servo, label: servoLabel(v.servo),
            color: v.color || COLORS.rudder,
            joints: [{ origin: mid, axis: dir, range: [-25, 25], neutral: 0, sign: 1, meshes: [vane] }],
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
        parts.push(motorPart(1, [0, 0.085, 0], [0, 1, 0], r * 0.92, 0.016));
        parts.push(motorPart(2, [0, 0.035, 0], [0, 1, 0], r * 0.92, 0.016));
        parts.push(...vaneParts([0, 0, 0], [
            { id: 'vaneL', servo: 4, angle: 270, side: 'L', color: COLORS.aileronL },
            { id: 'vaneR', servo: 5, angle: 90, side: 'R', color: COLORS.aileronR },
        ], r));
    } else {
        // Singlecopter: SERVO.SINGLECOPTER_1..4 = 3..6 (js/model.js:19-22); vane order front, right, rear, left (assumed)
        parts.push(motorPart(1, [0, 0.07, 0], [0, 1, 0], r * 0.92, 0.016));
        parts.push(...vaneParts([0, 0, 0], [3, 4, 5, 6].map((servo, i) => ({ id: `vane${i + 1}`, servo, angle: i * 90 })), r));
    }
    return { type: coax ? 'dualcopter' : 'singlecopter', airframe, parts, view: [0.8, 0.8, 1.2] };
}

// Presets without motor rules that are no quad, by preset id (js/model.js)
const GENERIC_MACHINES = { 4: describeBicopter, 20: () => describeSinglecopter(true), 21: () => describeSinglecopter(false) };

function describeMultirotorPreset(input) {
    const generic = !activeMotors(input.motorMixer).length;
    const machine = generic && GENERIC_MACHINES[input.preset.id];
    if (machine) return { generic, ...machine(input) };
    const hints = generic ? undefined : PRESET_HINTS[input.preset.id];
    return { type: 'multirotor', generic,
        ...describeMultirotor(generic ? GENERIC_QUAD : input.motorMixer, { reversed: input.reversed, generic, hints }) };
}

// ---------------------------------------------------------------- heli, rover, boat

function describeHeli({ preset }) {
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
        // swash plate with its three servo links, 120 deg (Heli 120) or 90 deg (Heli 90, preset 16) apart
        cylinder([0, 0.11, 0], [0, 0.118, 0], 0.03, 'metal'),
    ];
    (preset.id === 16 ? [-90, 0, 90] : [0, 120, 240]).forEach((a) => {
        const p = [Math.sin(rad(a)) * 0.03, 0.11, -Math.cos(rad(a)) * 0.03];
        airframe.push(cylinder(add(p, [0, -0.045, 0]), p, 0.0025, 'dark'));
    });
    const rotor = { role: 'rotor', motor: null };
    const parts = [
        motorPart(0, [0, 0.175, 0], [0, 1, 0], 0.4, 0.02, { ...rotor, id: 'mainRotor' }),
        motorPart(0, [0.03, 0.12, 0.61], [1, 0, 0], 0.07, 0.008, { ...rotor, id: 'tailRotor' }),
    ];
    return { type: 'heli', generic: true, airframe, parts, view: [0.8, 0.7, 1.2] };
}

function describeRover({ motorMixer, servoMixer }) {
    const steerServo = yawServo(servoMixer);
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
    if (steerServo === null) {
        joints.forEach((j) => airframe.push(...j.meshes));
    } else {
        parts.push(makePart({ id: 'steering', role: 'steering', kind: 'pan', servo: steerServo,
            label: servoLabel(steerServo), color: COLORS.steer, joints, labelAt: [W + 0.06, 0.08, -L] }));
    }
    airplaneMotors(motorMixer).forEach((m, i) => {
        parts.push(makePart({ ...motorBase(m.index), labelAt: [i * 0.06, 0.16, L],
            meshes: [cylinder([-0.03 + i * 0.06, 0.03, L - 0.04], [0.03 + i * 0.06, 0.03, L - 0.04], 0.02, 'motor')] }));
    });
    return { type: 'rover', airframe, parts, view: [0.8, 0.8, 1.1] };
}

function describeBoat({ motorMixer, servoMixer }) {
    const rudderServo = yawServo(servoMixer);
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
        loft(st(1.012, 0.3, -0.012).map((x) => ({ ...x, z: Math.min(x.z, 0.336) })), 'accent', { profile: 'vee' }),
        // cabin with windscreen, hatch, antenna
        loft([{ z: -0.16, w: 0, h: 0, y: deckAt(-0.16) + 0.004 }, { z: -0.13, w: 0.1, h: 0.04, y: deckAt(-0.13) + 0.008 },
            { z: -0.04, w: 0.14, h: 0.07, y: deckAt(-0.04) + 0.012 }, { z: 0.08, w: 0.14, h: 0.07, y: deckAt(0.08) + 0.012 },
            { z: 0.14, w: 0.12, h: 0.05, y: deckAt(0.14) + 0.008 }, { z: 0.16, w: 0, h: 0, y: deckAt(0.16) + 0.004 }], 'canopy'),
        box([0, 0.064, 0.24], [0.1, 0.006, 0.08], 'dark'),
        cylinder([0.03, 0.09, 0.1], [0.03, 0.2, 0.12], 0.0015, 'metal'),
    ];
    const motors = airplaneMotors(motorMixer);
    const parts = motors.map((m) => {
        let x = 0;
        if (motors.length > 1) x = m.side === 'L' ? -0.05 : 0.05;
        const hub = [x, -0.046, 0.37];
        const p = motorPart(m.index, hub, [0, 0, 1], 0.03, 0.006, { labelAt: [x - 0.05, -0.03, 0.39] });
        // flex shaft through the hull bottom, strut under the transom
        p.meshes.unshift(cylinder([x, -0.022, 0.2], add(hub, [0, 0, -0.012]), 0.0035, 'metal'),
            cylinder([x, -0.03, 0.33], [x, -0.044, 0.352], 0.003, 'metal'));
        return p;
    });
    if (rudderServo !== null) {
        // rudder on a transom bracket on the starboard side, beside the propeller
        const origin = [0.045, 0.012, 0.356];
        const blade = { type: 'panel', root: { le: origin, te: add(origin, [0, 0, 0.042]) },
            tip: { le: add(origin, [0, -0.085, 0]), te: add(origin, [0, -0.085, 0.034]) }, up: [1, 0, 0], t: 0.12, camber: 0,
            cut: [0, 1], material: 'part' };
        parts.push(makePart({ id: 'rudder', role: 'rudder', kind: 'side', servo: rudderServo, label: servoLabel(rudderServo),
            color: COLORS.rudder, meshes: [box([0.045, 0.022, 0.347], [0.014, 0.022, 0.014], 'dark')],
            joints: [{ origin, axis: [0, 1, 0], range: [-30, 30], neutral: 0, sign: 1, meshes: [blade] }],
            labelAt: [0.09, -0.04, 0.39] }));
    }
    return { type: 'boat', airframe, parts, view: [0.8, 0.75, 1.1] };
}

// ---------------------------------------------------------------- public API

// Platforms other than the multirotor (js/model.js platform ids)
const PLATFORM_DESCRIBERS = {
    [PLATFORM.AIRPLANE]: describeAirplanePreset,
    [PLATFORM.TRICOPTER]: describeTricopterPreset,
    [PLATFORM.HELICOPTER]: describeHeli,
    [PLATFORM.ROVER]: describeRover,
    [PLATFORM.BOAT]: describeBoat,
};

/*
 * Mixer preset (an entry of js/model.js mixerList, or any object with
 * { id?, platform, motorMixer, servoMixer }) -> description.
 * opts.motorMixer / opts.servoMixer: the rules actually on the FC (custom mixers),
 *   MotorMixRule / ServoMixRule objects or plain { throttle, roll, pitch, yaw } /
 *   { target, input, rate }. Default: the preset's own rules.
 * opts.reversed: motor_direction_inverted.
 * A VTOL preset (field vtol) draws its default servo wizard build: the mixers of its two
 * profiles do not tell where the motors sit. With the FC's rules no motor numbers, the motor
 * reorder may have changed them.
 */
function describePreset(preset, opts = {}) {
    if (preset.vtol) {
        const d = describeBuild(startBuild(null, preset.id));
        if (opts.motorMixer?.length) d.parts.filter((p) => p.role === 'motor').forEach((p) => { p.label = null; });
        return d;
    }
    const input = { preset, reversed: opts.reversed, motorMixer: opts.motorMixer || preset.motorMixer || [],
        servoMixer: opts.servoMixer || preset.servoMixer || [] };
    const d = { generic: false, ...(PLATFORM_DESCRIBERS[preset.platform] || describeMultirotorPreset)(input) };
    if (preset.platform !== PLATFORM.AIRPLANE) {
        // servos a multirotor / tricopter / rover mixer drives that the model does not show as a surface
        const shown = new Set(d.parts.map((p) => p.servo));
        const extra = servoTargets(input.servoMixer).filter((t) => !shown.has(t.servo));
        d.parts.push(...freeParts(extra.map((t) => freeSurface(t.servo)), [0, -0.15, 0]));
    }
    return d;
}

// Motors of a wizard build, as its motor rules number them (motorRulesFor); spins and the order of
// two wing motors as the motor step found them (build.motorSpin, build.motorOrder)
function buildMotors({ drive, motorOrder, motorSpin = {} }, style) {
    if (drive === 'nose') return [{ index: 1, place: 'nose', spin: motorSpin.M }];
    if (drive === 'pusher') return [{ index: 1, place: style === 'wing' ? 'pusher' : 'pusherPod', spin: motorSpin.M }];
    if (drive === 'twin' || drive === 'twinTractor') {
        const place = drive === 'twin' ? 'wingPusher' : 'wingTractor';
        const order = motorOrder || ['L', 'R'];
        return ['L', 'R'].map((side) => ({ index: order.indexOf(side) + 1, side, place, spin: motorSpin[side] }));
    }
    if (drive === 'none' && style === 'jet') return [{ index: 1, place: 'tailEdf' }];
    return [];
}

/*
 * Servo wizard build -> description. One movable part per generator surface,
 * same id. Labels default to the provisional servo numbers (firstServo + order,
 * as provisionalMixer() hands them out). opts: { style: 'glider'|'motorglider'|
 * 'trainer'|'jet', firstServo, labels: { [surfaceId]: text } }.
 * A flying wing (tail 'none' or 'wingRudder') is always the 'wing' style; its rudder
 * sits in a fin on the rear centre body. Without opts.style a build with a motor on
 * the airframe is a motor glider, any other a glider.
 * Motors as the build's motor rules (motorRulesFor): one motor (nose, pusher, mast, EDF)
 * is motor 1; two wing motors (twin pushing, twinTractor pulling) are motor 1 left, motor 2 right (motor 1 has the
 * positive yaw weight, as airplaneMotors() places it).
 * One servo for both ailerons (singleAileron) is one part with a joint on each wing,
 * the left one mirrored (+1 = right trailing edge up).
 * VTOL (build.vtol): the surfaces of its airplane profile in the wizard's order (generateBuild:
 * without those a tail sitter does without, an X-wing's four elevons in place of the wing's,
 * the motor tilt servos), the motors of its layout numbered in layout order. A tilt rotor is the
 * trainer, a tail sitter the flying wing or the X-wing, stood on its tail (pose).
 */
function describeBuild(build, opts = {}) {
    const gen = generateBuild(build);
    const b = gen.build;
    const wing = isFlyingWing(b.tail);
    const powered = ['nose', 'pusher', 'twin', 'twinTractor'].includes(b.drive);
    let style = opts.style || (powered ? 'motorglider' : 'glider');
    if (b.vtol) style = 'trainer';
    if (wing) style = 'wing';
    if (b.vtol?.layout === 'xwing') style = 'xwing';
    const first = opts.firstServo ?? 1;
    const labels = opts.labels || {};
    const surfaces = gen.surfaces.map((s, i) => ({
        id: s.id, role: s.role, kind: s.kind, side: s.side, span: s.avatar?.span, panel: s.avatar?.panel, motor: s.motor,
        servo: first + i, label: labels[s.id] === undefined ? servoLabel(first + i) : labels[s.id],
        both: !!s.both, mirror: s.both ? 'L' : null,
    }));
    const vtol = gen.vtol && { tailsitter: isTailsitter(b), motors: gen.vtol.motors, order: gen.vtol.order,
        tilts: surfaces.filter((s) => s.role === 'motorTilt') };
    const d = { type: wing ? 'flyingWing' : 'airplane', style, generic: false,
        view: style === 'jet' || wing ? [0.8, 1.2, 1.3] : [0.7, 1.5, 1.2],
        ...buildAirplane({ style, vtail: b.tail === 'vtail', surfaces, motors: buildMotors(b, style), vtol }) };
    if (vtol?.tailsitter) Object.assign(d, { pose: { ...STAND }, view: STAND_VIEW });
    return d;
}

export {
    COLORS as VEHICLE_COLORS,
    describePreset,
    describeBuild,
    deriveMotorLayout,
    motorRule,
    servoRule,
    jointAngle,
    airfoilOffsets,
    panelPoint,
};
