'use strict';

/*
 * VTOL builds of the servo wizard: from build.vtol (js/servoWizardGenerator.js) and the layouts
 * of js/vtolMixer.js to what each mixer profile gets (js/vtolWrite.js writes it), the positions
 * of the tilt servos and the checks of both profiles.
 *
 * Pure module: no DOM, no MSP, no i18n.
 */

import { generate, buildSurfaces, normalizeBuild, buildMixer, controlChecks, presetFor, isTailsitter, inputValue, ruleActive, SW_INPUT, FIRST_SERVO } from './servoWizardGenerator.js';
import { SERVO_US_MIN, SERVO_US_MAX } from './servoDeflections.js';
import { planVtol, VTOL_WEIGHTS } from './vtolMixer.js';

const isTilt = (s) => s.role === 'motorTilt';

/*
 * generate() for any build. A VTOL build gets the surfaces of its airplane profile and
 * vtol: planVtol(), whose hover profile has the same surfaces with their own rules.
 */
function generateBuild(build, opts = {}) {
    const b = normalizeBuild(build);
    if (!b.vtol) return generate(b, opts);
    const vtol = planVtol({ ...b.vtol, surfaces: buildSurfaces(b).surfaces });
    const g = generate(b, { ...opts, surfaces: vtol.profiles[0].surfaces,
        ruleCount: Math.max(...vtol.profiles.map((p) => p.surfaces.reduce((n, s) => n + s.rules.length, 0))) });
    return { ...g, vtol, problems: [...vtol.problems, ...g.problems], ok: vtol.ok && g.ok };
}

// The surfaces of a (skipElements) result with their rules in hover
const hoverSurfaces = (generated) => generated.vtol.profiles[1].surfaces.filter((s) => generated.surfaces.some((x) => x.id === s.id));

/*
 * Tilt servo. The user sets three positions in us: horizontal (airplane), middle (45 degrees,
 * transition) and vertical (hover). Horizontal and middle are the endpoint and the middle of the
 * servo. Hover is at 80 % of the way to the rear endpoint, which leaves the rest for yaw, so that
 * endpoint follows from the other two. The thrust turns to the nose on the output side
 * sign(rate), as measured while identifying. Positions carry the servo they were set on: { index,
 * rate, horizontal, middle, vertical }.
 */
const TILT_MIN_TRAVEL = 100;        // between two neighbouring positions
const TILT_START_TRAVEL = 200;      // first guess: short, the user goes on from there
const HOVER_SHARE = -VTOL_WEIGHTS.TILT_HOVER / 100;

// The positions as the joint of the 3D model and the servo travel show them: -1..1 of the servo,
// + = thrust to the nose (js/vehicle3dModel.js TILT_RANGE)
const TILT_POSITIONS = { horizontal: 1, middle: 0, vertical: -HOVER_SHARE, rear: -1 };

const tiltRear = ({ middle, vertical }) => Math.round(middle + (vertical - middle) / HOVER_SHARE);

const frontEnd = (rate) => (rate > 0 ? SERVO_US_MAX : SERVO_US_MIN);

function tiltConfig(positions, rate) {
    const { horizontal, middle } = positions;
    const [min, max] = rate > 0 ? [tiltRear(positions), horizontal] : [horizontal, tiltRear(positions)];
    return { min, middle, max, rate };
}

// No servo that turns a motor is written without its endpoints on both sides of the middle
const isTiltOrdered = ({ min, middle, max }) => min < middle && middle < max;

// Value of one position as it can be set: the others stay where they are, the rear endpoint
// stays within what the firmware allows
function limitTilt(positions, field, us, rate) {
    const front = Math.sign(rate);
    const { horizontal, middle, vertical } = positions;
    const rear = frontEnd(-rate);
    const [a, b] = {
        horizontal: [middle + front * TILT_MIN_TRAVEL, frontEnd(rate)],
        vertical: [middle - front * TILT_MIN_TRAVEL, middle + Math.trunc((rear - middle) * HOVER_SHARE)],
        // tiltRear() of the kept vertical at the limit, solved for the middle
        middle: [vertical + front * TILT_MIN_TRAVEL,
            front * Math.min(front * (horizontal - front * TILT_MIN_TRAVEL), front * Math.trunc((vertical - HOVER_SHARE * rear) / (1 - HOVER_SHARE)))],
    }[field];
    return Math.max(Math.min(a, b), Math.min(Math.max(a, b), Math.round(us)));
}

// Positions to start with: the first of earlier that were set on this servo, turning this way
function tiltStart({ index, rate }, middle, ...earlier) {
    const front = Math.sign(rate);
    const known = earlier.find((p) => p?.index === index && Math.sign(p.rate) === front);
    return known ? { ...known } : { index, rate, horizontal: middle + front * TILT_START_TRAVEL, middle, vertical: middle - front * TILT_START_TRAVEL };
}

/*
 * Mixers of the identified servos: [airplane, hover] as buildMixer(), with the same servo configs.
 * tilt: { surfaceId: positions } for every tilt servo
 */
function vtolMixers(generated, assignment, opts, tilt) {
    const airplane = buildMixer(generated, assignment, opts);
    const servos = airplane.servos.map((s) => {
        const a = assignment[s.index - FIRST_SERVO];
        return tilt[a.surface] ? { index: s.index, ...tiltConfig(tilt[a.surface], s.rate), tilt: true } : s;
    });
    // butterfly and its compensation belong to the airplane
    const hover = buildMixer({ ...generated, surfaces: hoverSurfaces(generated) }, assignment, { ...opts, before: undefined });
    return [{ ...airplane, servos }, { ...hover, servos }];
}

/*
 * Time in ms for the way of the tilt servos and the power of the lift motors in the transition that
 * starts in the airplane and in the hover profile. Only with it and the dynamic mixer does the
 * firmware turn the motors up before it changes to hover (servos.c servoNeedsTargetTransitionPreview)
 * and let the rear motor follow them; without, the rear lifts at full power while the front still
 * pulls forward.
 * It is also the time the tilt servos take back if a failsafe or the airspeed timeout aborts the
 * transition (mixer_profile.c abortTransition). On the way to hover the rear motor stops at once
 * then, and with a return to home the front motors go on, tilted up: so no longer than needed. To
 * airplane shorter still, as the lift motors run on for the same time after the change, when the
 * front no longer lifts.
 */
const TILT_RAMP = [2000, 600];

/*
 * What both mixer profiles get: [{ settings, motorRules, servoRules }], airplane first.
 * servoRules: rules of each profile. The motor rules contain the real spin, so
 * motor_direction_inverted is off. Nothing but the pilot's switch changes the profile:
 * mixer_automated_switch is off. Both profiles carry the VTOL preset, so that the Mixer tab shows
 * the airplane in either (js/vtolSwitch.js vtolMixerView); the firmware only stores it
 * (fc_msp.c, mixer_profile.c). The transition of motors that tilt: js/vtolWrite.js fitTransition
 * adapts it to the FC.
 */
function vtolProfiles(generated, servoRules) {
    const tilts = hoverSurfaces(generated).some(isTilt);
    return generated.vtol.profiles.map(({ platform, tailsitter, motorRules }, i) => ({
        settings: {
            platform_type: platform,
            model_preview_type: presetFor(generated.build),
            has_flaps: 0,
            motor_direction_inverted: 0,
            mixer_control_profile_linking: 1,
            tailsitter_orientation_offset: tailsitter ? 1 : 0,
            mixer_automated_switch: 0,
            // off and 0 also replace what an earlier setup has left; tail sitters need them off (docs/VTOL.md)
            mixer_vtol_transition_dynamic_mixer: tilts ? 1 : 0,
            mixer_vtol_transition_scale_ramp_time_ms: tilts ? TILT_RAMP[i] : 0,
            // why: js/vtolWrite.js writeFinalVtol; a tilt rotor keeps its setting
            ...(isTailsitter(generated.build) ? { mixer_vtol_manualswitch_autotransition_controller: 0 } : {}),
            motorstop_on_low: i ? 0 : 1, // in hover as every multirotor preset (js/model.js)
            // of the mixer that was there before: 1000 = as without
            transition_pid_mmix_multiplier_roll: 1000,
            transition_pid_mmix_multiplier_pitch: 1000,
            transition_pid_mmix_multiplier_yaw: 1000,
        },
        motorRules,
        servoRules: servoRules[i],
    }));
}

/*
 * Checks of both profiles: [{ id, profile, inputs, expected: { surfaceId: -1|1 } }], expected from
 * where the surface rests in that profile. The tilt servos only move with yaw in hover; their
 * positions are confirmed on their own page.
 * Full stick is +-1. Yaw in hover ends at 400 of 500 (pid.c getPidSumLimit). A tail sitter uses a third of
 * its throws in airplane flight; the check shows all of it, else little would move.
 */
const HOVER_YAW = 0.8;
const HOVER_CHECKS = [
    { id: 'hoverRollRight', inputs: { [SW_INPUT.STABILIZED_ROLL]: 1, [SW_INPUT.STABILIZED_ROLL_PLUS]: 1 } },
    { id: 'hoverPitchDown', inputs: { [SW_INPUT.STABILIZED_PITCH]: 1 } },
    { id: 'hoverYawRight', inputs: { [SW_INPUT.STABILIZED_YAW]: -HOVER_YAW } },
];

// Sum of the rules of surface s in a pose: weight x input, input MAX always full
const ruleSum = (s, inputs) => s.rules.reduce((v, r) => v + (ruleActive(r, inputs) ? r.weight * inputValue(r.input, inputs) : 0), 0);

function vtolChecks(generated) {
    const scale = isTailsitter(generated.build) ? 100 / VTOL_WEIGHTS.TAILSITTER_AIRPLANE : 1;
    const airplane = controlChecks({ ...generated, surfaces: generated.surfaces.filter((s) => !isTilt(s)) })
        .map((c) => ({ ...c, profile: 0, inputs: Object.fromEntries(Object.entries(c.inputs)
            .map(([input, v]) => [input, Number(input) <= SW_INPUT.STABILIZED_YAW ? v * scale : v])) }));
    const hover = HOVER_CHECKS.map((c) => ({ ...c, profile: 1, expected: Object.fromEntries(hoverSurfaces(generated)
        .map((s) => [s.id, Math.sign(ruleSum(s, c.inputs) - ruleSum(s, {}))]).filter(([, v]) => v)) }));
    return [...airplane, ...hover.filter((c) => Object.keys(c.expected).length)];
}

/*
 * Where each tilt servo stands in a check (vtolChecks), -1..1 as the joint of the 3D model and the
 * servo travel (poseTargets in js/servoWizardSession.js): +1 airplane, 0 = 45 degrees, -0.8
 * vertical. The sum of its rules in the profile of the check, so a hover check starts from the
 * hover position and yaw only swings the motors a little about it (VTOL_WEIGHTS.TILT_YAW).
 * Returns { surfaceId: position } of the tilt servos of that profile.
 */
function tiltPositions(generated, check) {
    const surfaces = check.profile ? hoverSurfaces(generated) : generated.surfaces;
    return Object.fromEntries(surfaces.filter(isTilt).map((s) => [s.id, Math.max(-1, Math.min(1, ruleSum(s, check.inputs) / 100))]));
}

export { generateBuild, isTilt, TILT_POSITIONS, tiltRear, tiltConfig, isTiltOrdered, limitTilt, tiltStart, vtolMixers, vtolProfiles, vtolChecks, tiltPositions };
