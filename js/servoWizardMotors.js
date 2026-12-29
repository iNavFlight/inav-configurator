'use strict';

/*
 * Motor step of the servo wizard (tabs/servoWizardMotors.js): the firmware twitches one motor
 * output after the other (js/motorTwitch.js), the user names the motor and the way it turns.
 * From that the build gets the wiring (which output drives which motor) and the spins.
 *
 * Spin convention of the project (js/vtolMixer.js SPIN, js/vehicle3dModel.js rotor.axis): as seen
 * from the side the thrust points to. A lift motor is seen from above, so the user's answer is the
 * spin. A motor whose thrust points to the nose is judged from behind, in flight direction, i.e.
 * from the other side: clockwise seen from behind is counter-clockwise seen from the front.
 * What the user sees is how the motor runs as built; the mixer follows it, as INAV does with
 * motor_direction_inverted. Only a combination the plan rejects needs a motor reversed by hand.
 *
 * Pure module: no DOM, no MSP, no i18n.
 */

import { normalizeBuild, isTailsitter, isTwin, airplaneMotorIds } from './servoWizardGenerator.js';
import { generateBuild } from './vtolBuild.js';
import { TILT, SPIN, planVtol, wiredMotors } from './vtolMixer.js';

// Where the user looks from: 'behind' (thrust to the nose), 'above' (thrust up)
const VIEW = { BEHIND: 'behind', ABOVE: 'above' };

/*
 * Motors of a build in layout order: [{ id, view, tilts }]. VTOL: the layout's ids; tilting motors
 * are judged in the airplane position, tail sitter motors in airplane attitude. Airplane: 'L' and
 * 'R' for two wing motors, 'M' for one in the nose or at the back. None for any other build.
 */
function wizardMotors(build) {
    const b = normalizeBuild(build);
    if (!b.vtol) return airplaneMotorIds(b.drive).map((id) => ({ id, view: VIEW.BEHIND, tilts: false }));
    const tailsitter = isTailsitter(b);
    const gen = generateBuild(b);
    return gen.vtol.motors.map((m) => {
        const tilts = !tailsitter && !m.forward && m.tilt !== TILT.NONE;
        return { id: m.id, view: tailsitter || m.forward || tilts ? VIEW.BEHIND : VIEW.ABOVE, tilts };
    });
}

// order[output] = motor id: as the build has it, else the layout order
function motorOrderOf(build) {
    const b = normalizeBuild(build);
    if (b.vtol) return generateBuild(b).vtol.order;
    return b.motorOrder ?? airplaneMotorIds(b.drive);
}

/*
 * The build with the wiring of the FC as it is before a run, never one stored with an earlier run:
 * the motors may have been rewired or reordered (Outputs tab) since.
 * fc: { vtolLayout: layout of the FC's VTOL preset (null: none), hover: used motor rules of its
 *       hover profile, rules: used motor rules of the active profile, sign: -1 with
 *       motor_direction_inverted, which turns the yaw mix round }
 * VTOL: the order wiredMotors() reads from the hover rules if the FC carries this layout, else the
 * layout order. Two wing motors: by the yaw sign of rule 1 (left yaws positive, times sign); both
 * without yaw (differential thrust 0 %) say nothing against the order found before; else left, right.
 * Spins stay: their sign on the FC depends on motor_direction_inverted too.
 */
function withFcWiring(build, fc) {
    const b = normalizeBuild(build);
    if (b.vtol) {
        const { layout } = b.vtol;
        const wired = fc.vtolLayout === layout ? wiredMotors(layout, fc.hover) : null;
        const ids = planVtol({ layout }).order;
        const { order, ...vtol } = b.vtol;
        return normalizeBuild({ ...b, vtol: wired ? { ...vtol, order: wired.map((i) => ids[i]) } : vtol });
    }
    const { motorOrder, ...rest } = b;
    const [first, second] = fc.rules;
    const two = isTwin(b.drive) && fc.rules.length === 2;
    if (two && first.yaw === 0 && second.yaw === 0) return b;
    const twin = two && first.yaw * second.yaw < 0;
    return normalizeBuild(twin ? { ...rest, motorOrder: first.yaw * (fc.sign ?? 1) > 0 ? ['L', 'R'] : ['R', 'L'] } : rest);
}

// Part id of a motor on the 3D model of the build (js/vehicle3dModel.js: motor<output number>)
const motorPartId = (build, id) => `motor${motorOrderOf(build).indexOf(id) + 1}`;

// Motor a click on the model names: a motor part, or the propeller disc of a tilting motor, which
// is the click volume of its tilt servo (tilt_<motor id>). null for anything else.
function motorOfPart(build, partId) {
    const order = motorOrderOf(build);
    const n = /^motor(\d+)$/.exec(partId);
    if (n) return order[+n[1] - 1] ?? null;
    const tilt = /^tilt_(.+)$/.exec(partId);
    return tilt && order.includes(tilt[1]) ? tilt[1] : null;
}

const flip = (spin) => (spin === SPIN.CW ? SPIN.CCW : SPIN.CW);

// The user's answer (cw / ccw as seen from view) in the project's convention
const spinFromSeen = (seen, view) => (view === VIEW.ABOVE ? seen : flip(seen));

/*
 * Camera direction (as js/vehicle3dViewer.js setDefaultDirection takes it) for a view: from behind
 * as the 'rear' view, from above as 'top' (nose up). A tail sitter stands on its tail on the model
 * (vehicle3dModel.js pose: +90 degrees about x, (x, y, z) -> (x, -z, y)), so behind is below there.
 */
const BEHIND = [0, 0.15, 1];
const ABOVE = [0, 1, 0];
function motorViewDirection(build, view) {
    if (view === VIEW.ABOVE) return ABOVE;
    const [x, y, z] = BEHIND;
    return isTailsitter(normalizeBuild(build)) ? [x, -z, y] : BEHIND;
}

/*
 * The build with what the motor step found: found[output] = { id, spin } for every output.
 * VTOL: vtol.order and the spin of every motor; airplane: the order of two wing motors and the spins.
 */
function withMotorResult(build, found) {
    const b = normalizeBuild(build);
    const order = found.map((f) => f.id);
    const spins = Object.fromEntries(found.map((f) => [f.id, f.spin]));
    if (b.vtol) {
        const motors = { ...b.vtol.motors };
        order.forEach((id) => { motors[id] = { ...motors[id], spin: spins[id] }; });
        return normalizeBuild({ ...b, vtol: { ...b.vtol, motors, order } });
    }
    return normalizeBuild({ ...b, motorOrder: order, motorSpin: spins });
}

const spinProblems = (problems) => problems.filter((p) => p.code.startsWith('SPIN_'));

/*
 * Motors to reverse by hand (two motor wires swapped, or the ESC's direction) so that the plan
 * has no spin problem any more: the fewest, the first such set in layout order. [] without a
 * spin problem, or if no set helps. The forward motor of a quadplane does not count.
 */
function spinReversals(build) {
    const b = normalizeBuild(build);
    if (!b.vtol) return [];
    const plan = (motors) => generateBuild({ ...b, vtol: { ...b.vtol, motors } }).vtol;
    const now = plan(b.vtol.motors);
    if (!spinProblems(now.problems).length) return [];
    const ids = now.motors.filter((m) => !m.forward).map((m) => m.id);
    const spinOf = Object.fromEntries(now.motors.map((m) => [m.id, m.spin]));
    const sets = (k, from = 0) => (k === 0 ? [[]] : ids.slice(from).flatMap((id, i) => sets(k - 1, from + i + 1).map((rest) => [id, ...rest])));
    for (let k = 1; k <= ids.length; k++) {
        const found = sets(k).find((set) => {
            const motors = { ...b.vtol.motors };
            set.forEach((id) => { motors[id] = { ...motors[id], spin: flip(spinOf[id]) }; });
            return !spinProblems(plan(motors).problems).length;
        });
        if (found) return found;
    }
    return [];
}

// Two wing motors that turn the same way: their torque does not cancel (a warning, not an error)
function twinSameSpin(build) {
    const b = normalizeBuild(build);
    return !b.vtol && !!b.motorSpin?.L && b.motorSpin.L === b.motorSpin.R;
}

export {
    wizardMotors, motorOrderOf, withFcWiring, motorPartId, motorOfPart, spinFromSeen, motorViewDirection,
    withMotorResult, spinProblems, spinReversals, twinSameSpin,
};
