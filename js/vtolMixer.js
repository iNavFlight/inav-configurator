'use strict';

/*
 * VTOL mixers: turns a description of the motors (where they sit, which way they turn, which
 * of them tilt) and the control surfaces of the servo wizard into the motor and servo rules
 * of both mixer profiles:
 *   profile 1 (index 0) airplane, profile 2 (index 1) hover, as docs/VTOL.md
 *
 * Pure module: no DOM, no MSP, no i18n.
 *
 * Body frame as the firmware's gyro: x to the nose, y left, z up, right hand rotation:
 *   roll > 0 = right, pitch > 0 = nose down, yaw > 0 = left
 * A motor rule takes yaw with the opposite sign (mixer.c:733: -motorYawMultiplier * yaw), a
 * servo rule does not (servos.c:656-658).
 *
 * Tail sitter: with tailsitter_orientation_offset the firmware turns the sensors so that the
 * nose points up (boardalignment.c:90-96 with +90 degrees pitch: x' = -z, y' = y, z' = x):
 *   hover roll = -airplane yaw, hover pitch = airplane pitch, hover yaw = airplane roll
 */

import { SW_INPUT, PRIMARY_ROLES, PLATFORM, isTiltLayout, isPermutation } from './servoWizardGenerator.js';

const PROP = { TRACTOR: 'tractor', PUSHER: 'pusher' };
const SPIN = { CW: 'cw', CCW: 'ccw' };   // seen from above in hover, i.e. from the side the thrust points to
// Way the propeller swings from hover to airplane
const TILT = { NONE: 'none', FORWARD: 'forward', BACKWARD: 'backward' };

// Motors of each layout. Tilt rotor: x forward, y left, seen from above. Tail sitter: y left,
// z up, seen from behind in airplane attitude. Only the proportions matter. Spin: neighbours
// turn against each other, as Quad X (js/model.js), rear right clockwise.
const LAYOUTS = {
    tiltY3: { motors: [
        { id: 'frontL', x: 1, y: 1, spin: SPIN.CW, tilt: TILT.FORWARD },
        { id: 'frontR', x: 1, y: -1, spin: SPIN.CCW, tilt: TILT.FORWARD },
        { id: 'rear', x: -1, y: 0, spin: SPIN.CW, tilt: TILT.NONE },
    ] },
    tiltQuad: { motors: [
        { id: 'frontL', x: 1, y: 1, spin: SPIN.CW, tilt: TILT.FORWARD },
        { id: 'frontR', x: 1, y: -1, spin: SPIN.CCW, tilt: TILT.FORWARD },
        { id: 'rearL', x: -1, y: 1, spin: SPIN.CCW, tilt: TILT.NONE },
        { id: 'rearR', x: -1, y: -1, spin: SPIN.CW, tilt: TILT.NONE },
    ] },
    tail2: { motors: [
        { id: 'left', y: 1, z: 0, spin: SPIN.CW },
        { id: 'right', y: -1, z: 0, spin: SPIN.CCW },
    ] },
    tail3Top: { motors: [
        { id: 'left', y: 1, z: 0, spin: SPIN.CW },
        { id: 'right', y: -1, z: 0, spin: SPIN.CCW },
        { id: 'top', y: 0, z: 1, spin: SPIN.CW },
    ] },
    tail3Bottom: { motors: [
        { id: 'left', y: 1, z: 0, spin: SPIN.CW },
        { id: 'right', y: -1, z: 0, spin: SPIN.CCW },
        { id: 'bottom', y: 0, z: -1, spin: SPIN.CW },
    ] },
    tail4: { motors: [
        { id: 'topL', y: 1, z: 1, spin: SPIN.CW },
        { id: 'topR', y: -1, z: 1, spin: SPIN.CCW },
        { id: 'bottomL', y: 1, z: -1, spin: SPIN.CCW },
        { id: 'bottomR', y: -1, z: -1, spin: SPIN.CW },
    ] },
};
LAYOUTS.xwing = LAYOUTS.tail4;
// Quadplane: four lift motors and one forward motor (forward: only for airplane flight and the
// transition), as the 4+1 example of docs/VTOL.md
LAYOUTS.quadPusher = { motors: [
    { id: 'frontL', x: 1, y: 1, spin: SPIN.CW, tilt: TILT.NONE },
    { id: 'frontR', x: 1, y: -1, spin: SPIN.CCW, tilt: TILT.NONE },
    { id: 'rearL', x: -1, y: 1, spin: SPIN.CCW, tilt: TILT.NONE },
    { id: 'rearR', x: -1, y: -1, spin: SPIN.CW, tilt: TILT.NONE },
    { id: 'pusher', x: -1.2, y: 0, spin: SPIN.CW, tilt: TILT.NONE, prop: PROP.PUSHER, forward: true },
] };

// Click targets of the motor reorder dialog (js/motorReorderDialog.js), px in its 200 x 200 frame,
// index = motor rule: tilt rotor seen from above with the nose up, tail sitter seen from behind in
// airplane attitude.
const vtolMotorPositions = (layoutId) => LAYOUTS[layoutId].motors.map((m) => ({ x: 100 - 60 * m.y, y: 100 - 60 * (m.x ?? m.z) }));

const WEIGHTS = {
    // Tilt servo, + = thrust to the nose, middle = 45 degrees: the airplane position is one end
    // point, hover is at 80 % towards the other one, transition brings it back to the middle.
    // Yaw: 22 % of the hover limit 400 (pid.c:2383) = 88 of 500. That half of the travel spans
    // 45 / 0.8 = 56.25 degrees, so full yaw swings each motor 88 / 500 x 56.25 = 9.9 degrees about
    // vertical, one forward, the other back, short of the rear endpoint 11.25 degrees behind
    // vertical (js/vtolBuild.js tiltRear): lift drops by 1 - cos 9.9 = 1.5 % on both sides alike.
    TILT_AIRPLANE: 100,
    TILT_HOVER: -80,
    TILT_TRANSITION: 80,
    TILT_YAW: 22,
    TILTROTOR_HOVER_SURFACE: 0.5,   // x airplane weight (docs/VTOL.md:163 and its example)
    // Forward motor in hover: off, and abs(-1.5) - 1 = 50 % while MIXER TRANSITION is on, as the
    // 4+1 example of docs/VTOL.md (Screenshots/mixerprofile_4puls1_mix.png)
    FORWARD_TRANSITION: -1.5,
    // Tail sitter: full throw in hover, about a third in airplane flight (INAV tail sitter guide)
    TAILSITTER_HOVER: 100,
    TAILSITTER_AIRPLANE: 35,
    // Differential thrust in airplane flight
    AIRPLANE_THRUST: 0.4,
};

// Tail sitters may leave out control surfaces from this number of motors on
const MIN_MOTORS_TO_DROP = 3;

const EPS = 1e-6;
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const scale = (a, f) => a.map((v) => v * f);
const round3 = (v) => Math.round(v * 1000) / 1000 || 0;

// What is left of row after taking out everything the others span: the smallest set of
// commands that moves this row and none of the others. null if there is none.
function independentPart(row, others) {
    const basis = [];
    const strip = (r) => basis.reduce((rest, q) => rest.map((v, i) => v - dot(r, q) * q[i]), r);
    others.forEach((o) => {
        const rest = strip(o);
        const norm = Math.sqrt(dot(rest, rest));
        if (norm > EPS) basis.push(scale(rest, 1 / norm));
    });
    const rest = strip(row);
    return dot(rest, rest) > EPS ? rest : null;
}

// Column of a motor mixer: highest and lowest weight 2 apart (Quad X +-1, tricopter pitch
// -0.667 / 1.333, js/model.js)
function motorColumn(row) {
    const span = Math.max(...row) - Math.min(...row);
    const mean = row.reduce((sum, v) => sum + v, 0) / row.length;
    return span > EPS ? row.map((v) => (v - mean) * 2 / span) : null;
}

/*
 * What the motors can do in hover, by arm (x forward, y left in the hover frame) and spin.
 * All motors give the same throttle, so the centre of gravity belongs in the middle of them.
 * Returns the mixer columns { roll, pitch, yaw }, null where the motors have no authority.
 * The propeller torque controls yaw only if it is independent of roll and pitch, i.e. with
 * four motors turning the right way. Fewer motors only have to balance each other: what is
 * left of the torque is a constant load on the surfaces or the tilt.
 * spin: problem code of the directions, or null.
 */
function hoverColumns(motors) {
    const roll = motors.map((m) => m.y);
    const pitch = motors.map((m) => -m.x);
    const torque = motors.map((m) => (m.spin === SPIN.CW ? 1 : -1)); // reaction of a clockwise propeller: yaw left
    const thrust = motors.map(() => 1);
    const pure = [thrust, roll, pitch].every((row) => Math.abs(dot(torque, row)) < EPS);
    const four = motors.length === 4;
    return {
        roll: motorColumn(roll),
        pitch: motorColumn(pitch),
        yaw: four && pure ? torque : null,
        spin: four ? (pure ? null : 'SPIN_NO_YAW') : (Math.abs(dot(torque, thrust)) > 1 ? 'SPIN_UNBALANCED' : null),
    };
}

// throttle 1 and the given columns; yaw with the sign of the motor mixer
function motorRules(motors, { roll, pitch, yaw }, runs = () => true) {
    return motors.map((m, i) => (runs(m)
        ? { throttle: 1, roll: round3(roll?.[i] ?? 0), pitch: round3(pitch?.[i] ?? 0), yaw: round3(-(yaw?.[i] ?? 0)) }
        : { throttle: -1, roll: 0, pitch: 0, yaw: 0 })); // keeps the output of a stopped motor (mixer.c:125-146)
}

// Layout with the user's changes per motor: { [id]: { prop, spin, tilt } }; a forward motor keeps
// its propeller and does not tilt
function vtolMotors(layoutId, changes = {}) {
    return LAYOUTS[layoutId].motors.map((m) => ({ prop: PROP.TRACTOR, ...m, ...changes[m.id], ...(m.forward && { prop: m.prop, tilt: m.tilt }) }));
}

const AXES = ['roll', 'pitch', 'yaw'];
const AXIS_OF_INPUT = {
    [SW_INPUT.STABILIZED_ROLL]: 'roll',
    [SW_INPUT.STABILIZED_ROLL_PLUS]: 'roll',
    [SW_INPUT.STABILIZED_ROLL_MINUS]: 'roll',
    [SW_INPUT.STABILIZED_PITCH]: 'pitch',
    [SW_INPUT.STABILIZED_PITCH_PLUS]: 'pitch',
    [SW_INPUT.STABILIZED_PITCH_MINUS]: 'pitch',
    [SW_INPUT.STABILIZED_YAW]: 'yaw',
    [SW_INPUT.STABILIZED_YAW_PLUS]: 'yaw',
    [SW_INPUT.STABILIZED_YAW_MINUS]: 'yaw',
};
const isStabilized = (r) => AXIS_OF_INPUT[r.input] !== undefined;
const isPrimary = (s) => PRIMARY_ROLES.includes(s.role);
// Gear, gimbal and free channels work in both profiles. Flap functions (camber, butterfly:
// rules with a condition) and the stabilised rules of flaps belong to the airplane.
const keptInHover = (s) => s.rules.filter((r) => !isStabilized(r) && !r.when);

/* ---------------------------------------------------------------- tilt rotor */

// Thrust points up in hover and has to end up pointing to the nose: a propeller on top pulls
// (tractor) and swings forward, one below pushes and swings backward.
const thrustForward = (m) => m.tilt === (m.prop === PROP.PUSHER ? TILT.BACKWARD : TILT.FORWARD);

function tiltSurface(m) {
    const side = Math.sign(m.y);
    const airplane = [{ input: SW_INPUT.MAX, weight: WEIGHTS.TILT_AIRPLANE }];
    const hover = [
        { input: SW_INPUT.MAX, weight: WEIGHTS.TILT_HOVER },
        { input: SW_INPUT.MIXER_TRANSITION, weight: WEIGHTS.TILT_TRANSITION },
    ];
    // yaw left: left motor back, right motor forward; a motor in the middle has no lever
    if (side) hover.push({ input: SW_INPUT.STABILIZED_YAW, weight: -side * WEIGHTS.TILT_YAW });
    return { surface: { id: `tilt_${m.id}`, role: 'motorTilt', kind: 'motorTilt', side: null, segment: null, signVerified: true,
        motor: m.id, avatar: { zone: 'motor', motor: m.id } }, airplane, hover };
}

function tiltrotor(motors, surfaces) {
    const problems = [];
    const lift = motors.filter((m) => !m.forward);
    const tilting = lift.filter((m) => m.tilt !== TILT.NONE);
    tilting.filter((m) => !thrustForward(m)).forEach((m) => problems.push({ code: 'TILT_THRUST_BACKWARD', severity: 'error', motor: m.id }));
    if (!tilting.length && !motors.some((m) => m.forward)) problems.push({ code: 'NO_TILT_MOTOR', severity: 'error' });
    // more thrust on one side would turn the airplane
    if (Math.abs(tilting.reduce((sum, m) => sum + m.y, 0)) > EPS) problems.push({ code: 'TILT_ONE_SIDED', severity: 'error' });

    const hover = hoverColumns(lift);
    const liftRules = motorRules(lift, hover);
    const hoverMotorRules = motors.map((m) => (m.forward ? { throttle: WEIGHTS.FORWARD_TRANSITION, roll: 0, pitch: 0, yaw: 0 } : liftRules.shift()));
    const tiltYaw = tilting.some((m) => m.y !== 0);
    if (hover.spin) problems.push({ code: hover.spin, severity: tiltYaw ? 'warning' : 'error' });
    else if (!hover.yaw && !tiltYaw) problems.push({ code: 'AXIS_UNCOVERED', severity: 'error', axis: 'yaw', profile: 1 });

    // airplanes fly without a rudder, but not without roll and pitch
    ['roll', 'pitch'].filter((axis) => !surfaces.some((s) => isPrimary(s) && s.rules.some((r) => AXIS_OF_INPUT[r.input] === axis && !r.when)))
        .forEach((axis) => problems.push({ code: 'AXIS_UNCOVERED', severity: 'error', axis, profile: 0 }));

    const tilts = tilting.map(tiltSurface);
    const hoverRules = (s) => [
        ...(isPrimary(s) ? s.rules.filter((r) => isStabilized(r) && !r.when) : [])
            .map((r) => ({ ...r, weight: Math.round(r.weight * WEIGHTS.TILTROTOR_HOVER_SURFACE) || Math.sign(r.weight) })),
        ...keptInHover(s),
    ];
    return { problems, profiles: [
        { platform: PLATFORM.AIRPLANE, tailsitter: false, motorRules: motorRules(motors, {}, (m) => m.forward || m.tilt !== TILT.NONE),
            surfaces: [...surfaces, ...tilts.map((t) => ({ ...t.surface, rules: t.airplane }))] },
        { platform: lift.length === 3 ? PLATFORM.TRICOPTER : PLATFORM.MULTIROTOR, tailsitter: false, motorRules: hoverMotorRules,
            surfaces: [...surfaces.map((s) => ({ ...s, rules: hoverRules(s) })), ...tilts.map((t) => ({ ...t.surface, rules: t.hover }))] },
    ] };
}

/* ---------------------------------------------------------------- tail sitter */

// Four wing panels at 45 degrees, one elevon each, + = trailing edge up. The air pushes the
// tail against the deflection: moment of that force at (-1, y, z).
function xwingSurfaces() {
    return [['topL', 1, 1], ['topR', -1, 1], ['bottomL', 1, -1], ['bottomR', -1, -1]].map(([id, y, z]) => {
        const up = { y: -y * z, z: 1 };                  // across the panel, trailing edge up
        const effect = { roll: -y * up.z + z * up.y, pitch: -up.z, yaw: up.y };
        return { id: `elevon_${id}`, role: 'elevon', kind: 'flap', side: y > 0 ? 'L' : 'R', segment: null, signVerified: true,
            factor: 100, effect, rules: [], avatar: { zone: 'xwing', panel: id } };
    });
}

// Axes a surface turns the airplane about when it moves in its positive direction: the signs
// of its stabilised rules
function surfaceEffect(s) {
    if (s.effect) return s.effect;
    const effect = { roll: 0, pitch: 0, yaw: 0 };
    s.rules.filter(isStabilized).forEach((r) => { effect[AXIS_OF_INPUT[r.input]] = Math.sign(r.weight); });
    return effect;
}

/*
 * Weights of the surfaces per axis, -1..1. motorAxes: axes the motors control by thrust.
 * Pitch and yaw need a set of surfaces that moves only that axis. Roll is the axis motors are
 * weak at (propeller torque), so it may disturb an axis the motors hold: a single elevon left
 * on a wing becomes an aileron, rollDisturbs then names that axis. The factor of a surface is
 * its share in every command.
 */
function surfaceColumns(surfaces, motorAxes) {
    const share = surfaces.map((s) => Math.sqrt((s.factor ?? 100) / 100)); // once in the rows, once in the result
    const effects = surfaces.map(surfaceEffect);
    const rows = Object.fromEntries(AXES.map((a) => [a, effects.map((e, i) => e[a] * share[i])]));
    const column = (axis, others) => {
        const part = independentPart(rows[axis], others.map((a) => rows[a]));
        return part && scale(part.map((v, i) => v * share[i]), 1 / Math.max(...part.map((v, i) => Math.abs(v / share[i]))));
    };
    const pureRoll = column('roll', ['pitch', 'yaw']);
    const roll = pureRoll || column('roll', ['pitch', 'yaw'].filter((a) => !motorAxes[a]));
    return {
        roll,
        pitch: column('pitch', ['roll', 'yaw']),
        yaw: column('yaw', ['roll', 'pitch']),
        rollDisturbs: roll && !pureRoll ? ['pitch', 'yaw'].filter((a) => Math.abs(dot(roll, effects.map((e) => e[a]))) > EPS) : [],
    };
}

// Rules of surface i: inputs = { axis: [input, sign] }
function surfaceRules(i, columns, inputs, weight) {
    return AXES.flatMap((axis) => {
        const [input, sign] = inputs[axis];
        const w = Math.round((columns[axis]?.[i] ?? 0) * weight);
        return w ? [{ input, weight: sign * w }] : [];
    });
}

const AIRPLANE_INPUTS = { roll: [SW_INPUT.STABILIZED_ROLL, 1], pitch: [SW_INPUT.STABILIZED_PITCH, 1], yaw: [SW_INPUT.STABILIZED_YAW, 1] };
// Airplane axis -> axis in hover
const HOVER_AXIS = { roll: 'yaw', pitch: 'pitch', yaw: 'roll' };
const HOVER_INPUTS = { roll: [SW_INPUT.STABILIZED_YAW, 1], pitch: [SW_INPUT.STABILIZED_PITCH, 1], yaw: [SW_INPUT.STABILIZED_ROLL, -1] };

function tailsitter(motors, allSurfaces, dropped) {
    const problems = [];
    motors.filter((m) => m.prop === PROP.PUSHER).forEach((m) => problems.push({ code: 'TAILSITTER_PUSHER', severity: 'error', motor: m.id }));
    const surfaces = motors.length < MIN_MOTORS_TO_DROP ? allSurfaces : allSurfaces.filter((s) => !dropped.includes(s.id));

    // arms in the hover frame: forward is the belly side (x' = -z)
    const hover = hoverColumns(motors.map((m) => ({ x: -m.z, y: m.y, spin: m.spin })));
    // the same authority about the airplane axes
    const motorAxes = { roll: hover.yaw, pitch: hover.pitch, yaw: hover.roll && scale(hover.roll, -1) };
    const primary = surfaces.filter(isPrimary);
    const columns = surfaceColumns(primary, motorAxes);

    AXES.filter((a) => !columns[a] && !motorAxes[a]).forEach((axis) => problems.push({ code: 'AXIS_UNCOVERED', severity: 'error', axis, profile: 0 }));
    // in hover only the surfaces behind the propellers have air: those of the wing
    const blown = surfaceColumns(primary.filter((s) => ['wing', 'xwing'].includes(s.avatar.zone)), motorAxes);
    AXES.filter((a) => !blown[a] && !motorAxes[a]).forEach((a) => problems.push({ code: 'AXIS_UNCOVERED', severity: 'error', axis: HOVER_AXIS[a], profile: 1 }));
    if (hover.spin) problems.push({ code: hover.spin, severity: columns.roll ? 'warning' : 'error' });
    columns.rollDisturbs.forEach((axis) => problems.push({ code: 'ROLL_DISTURBS', severity: 'warning', axis }));
    primary.filter((s, i) => !AXES.some((a) => Math.abs(columns[a]?.[i] ?? 0) > EPS)).forEach((s) => problems.push({ code: 'SURFACE_UNUSED', severity: 'warning', surface: s.id }));
    // The firmware stops mixing the motors of an airplane while the throttle stick is low
    // (mixer.c getMotorStatus) and in an emergency landing (mixTable fwEmergencyLanding). Yaw can
    // wait: flying wings have no rudder anyway.
    ['roll', 'pitch'].filter((a) => !columns[a] && motorAxes[a]).forEach((axis) => problems.push({ code: 'AXIS_NEEDS_THROTTLE', severity: 'warning', axis }));

    // Airplane: differential thrust always helps yaw, the other axes only without a surface
    const airplane = {
        roll: !columns.roll && motorAxes.roll, // the weak propeller torque: all of it
        pitch: !columns.pitch && motorAxes.pitch && scale(motorAxes.pitch, WEIGHTS.AIRPLANE_THRUST),
        yaw: motorAxes.yaw && scale(motorAxes.yaw, WEIGHTS.AIRPLANE_THRUST),
    };
    const withRules = (inputs, weight, rest) => surfaces.map((s) => ({ ...s, rules: isPrimary(s)
        ? [...surfaceRules(primary.indexOf(s), columns, inputs, weight), ...rest(s)] : rest(s) }));
    return { problems, profiles: [
        { platform: PLATFORM.AIRPLANE, tailsitter: false, motorRules: motorRules(motors, airplane),
            surfaces: withRules(AIRPLANE_INPUTS, WEIGHTS.TAILSITTER_AIRPLANE, (s) => s.rules.filter((r) => !isPrimary(s) || !isStabilized(r))) },
        // TRICOPTER as the INAV tail sitter template
        { platform: PLATFORM.TRICOPTER, tailsitter: true, motorRules: motorRules(motors, hover),
            surfaces: withRules(HOVER_INPUTS, WEIGHTS.TAILSITTER_HOVER, keptInHover) },
    ] };
}

/*
 * layout:   key of LAYOUTS
 * motors:   changes per motor id, vtolMotors()
 * surfaces: generate(build).surfaces of the servo wizard; on an X-wing its four elevons take
 *           the place of the primary surfaces
 * dropped:  ids of the control surfaces a tail sitter does without, from MIN_MOTORS_TO_DROP motors on
 * order:    order[output] = motor id, how the motors are wired (motor step of the wizard); without
 *           it, or if it does not name every motor once, the layout order
 * Returns { motors, controls, profiles: [airplane, hover], problems, ok, order }; motors in layout
 * order, motor rule i of both profiles drives the motor order[i]; controls: all control
 * surfaces, also the dropped ones; a profile is
 *   { platform, tailsitter, motorRules: [{ throttle, roll, pitch, yaw }], surfaces }
 * with the same surfaces in the same order in both, so one identification fits both profiles.
 * The motor rules contain the real spin: motor_direction_inverted belongs OFF in both profiles.
 */
function planVtol({ layout, motors: changes, surfaces = [], dropped = [], order }) {
    const motors = vtolMotors(layout, changes);
    const all = layout === 'xwing' ? [...xwingSurfaces(), ...surfaces.filter((s) => !isPrimary(s))] : surfaces;
    const plan = isTiltLayout(layout) ? tiltrotor(motors, all) : tailsitter(motors, all, dropped);
    const ids = motors.map((m) => m.id);
    const wired = isPermutation(order, ids) ? [...order] : ids;
    const profiles = plan.profiles.map((p) => ({ ...p, motorRules: wired.map((id) => p.motorRules[ids.indexOf(id)]) }));
    return { motors, controls: all.filter(isPrimary), ...plan, profiles, order: wired, ok: !plan.problems.some((p) => p.severity === 'error') };
}

/*
 * Which layout motor each motor rule of the FC drives, from its hover rule: the signs of roll and
 * pitch and whether it only runs in the transition tell the motors of every layout apart; spin and
 * tilt do not change them. hoverRules: [{ throttle, roll, pitch }] of the hover profile.
 * Returns [layout motor index per rule], or null if a rule fits no motor or two rules the same.
 */
function wiredMotors(layoutId, hoverRules) {
    const sign = (v) => Math.sign(Math.round(v * 1000));
    const key = (r) => `${sign(r.roll)},${sign(r.pitch)},${r.throttle <= -1.05}`;
    const keys = planVtol({ layout: layoutId }).profiles[1].motorRules.map(key);
    const wired = hoverRules.map((r) => keys.indexOf(key(r)));
    const unique = new Set(wired).size === keys.length && wired.length === keys.length;
    return unique && !wired.includes(-1) ? wired : null;
}

export { PROP, SPIN, TILT, LAYOUTS, MIN_MOTORS_TO_DROP, WEIGHTS as VTOL_WEIGHTS, planVtol, vtolMotorPositions, wiredMotors };
