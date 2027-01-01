'use strict';

/*
 * Servo wizard generator: turns a description of a fixed-wing build
 * (wing segments, tail, options) into
 *   - the list of control surfaces with their servo mixer rules,
 *   - layout data for the clickable aircraft avatar,
 *   - a limit check against the firmware (servos, rules, outputs, SBUS),
 * and, once the user has identified every servo in the wizard, into the
 * final servo mixer rules and per-servo configuration.
 *
 * Pure module: no DOM, no MSP, no i18n. The UI turns `role`, `side` and
 * `segment` into translated labels.
 *
 * Sign convention (measured in SITL, INAV maintenance-10.x):
 *   STABILIZED_ROLL  > 0  = roll right
 *   STABILIZED_PITCH > 0  = pitch down (stick forward)
 *   STABILIZED_YAW   < 0  = yaw right (rcCommand[YAW] is negated, fc_core.c:451)
 * Every rule weight below is written so that a positive mix value means the
 * surface's canonical positive direction:
 *   kind 'flap'  (ailerons, elevons, flaps, elevator, V-tail panels): +1 = trailing edge up
 *                one servo for both ailerons (singleAileron, side null):
 *                +1 = right trailing edge up, left trailing edge down (= roll right)
 *   kind 'side'  (rudder):                                   +1 = trailing edge right
 *   kind 'ext'   (spoilers, gear, motor mast):               +1 = extended
 *   kind 'tilt' / 'pan' / 'roll' (gimbal):                   +1 = up / right / right
 *   kind 'free'  (user named channels):                      +1 = follows the RC channel
 * The wizard measures per servo in which direction the surface moves for a
 * raw output above middle; the servo rate sign is that measured direction.
 */

import { INAV_CONSTANTS } from './transpiler/transpiler/constants.js';

// Mixer input sources, src/main/flight/servos.h:27-86
const SW_INPUT = {
    STABILIZED_ROLL: 0,
    STABILIZED_PITCH: 1,
    STABILIZED_YAW: 2,
    RC_CH5: 8,
    GIMBAL_PITCH: 12,
    GIMBAL_ROLL: 13,
    FEATURE_FLAPS: 14,
    RC_CH9: 15,
    STABILIZED_ROLL_PLUS: 23,
    STABILIZED_ROLL_MINUS: 24,
    STABILIZED_PITCH_PLUS: 25,
    STABILIZED_PITCH_MINUS: 26,
    STABILIZED_YAW_PLUS: 27,
    STABILIZED_YAW_MINUS: 28,
    MAX: 29,                 // constant 500 (servos.c:694): a fixed position, with a condition
    MIXER_TRANSITION: 38,
    HEADTRACKER_PAN: 39,
    HEADTRACKER_TILT: 40,
    HEADTRACKER_ROLL: 41,
    RC_CH17: 42,
};

// Permanent box id of ARM (fc_msp_box.c:60)
const BOX_ARM = 0;

const SW_LIMITS = {
    MAX_SERVOS: 18,          // MAX_SUPPORTED_SERVOS, src/main/flight/servos.h:23
    MAX_RULES: 36,           // per mixer profile, where the FC does not say (FC.SERVO_RULES.getServoRulesCount())
    SBUS_PROPORTIONAL: 16,   // channels 0..15; 16 and 17 are digital (on/off), io/servo_sbus.c:93-114
    RC_CHANNEL_MIN: 5,
    RC_CHANNEL_MAX: 24,      // INPUT_RC_CH24 = 49
};

// Starting weights. The exact throws are tuned per model later; these only have to
// point the right way. The tail gets nothing for butterfly (keepCompensation).
const SW_WEIGHTS = {
    SNAP_FLAP: 30,           // flaps follow the elevator: stick back = flaps down (snap flaps)
    // Butterfly brake as MAX rules while its trigger is on: the same throws as the
    // earlier FEATURE FLAPS rules at flaperon_throw_offset 200 (-100 % x 200 us = -40 % x 500 us)
    FLAP_BUTTERFLY: -40,     // flaps down
    AILERON_BUTTERFLY: 0.32, // x segment factor, ailerons up
    CAMBER_SPEED: 10,        // MAX while the camber switch is high (speed): flaps a little up
    CAMBER_THERMAL: -20,     // MAX while it is low (thermal): flaps a little down
    ELEVON: 0.5,             // x segment factor, for roll and for pitch (js/model.js presets 8, 27: 50/50)
};

const DIFFERENTIAL = { RULES: 'rules', ENDPOINTS: 'endpoints', NONE: 'none' };
// NONE: flying wing, the wing surfaces are elevons. WING_RUDDER: flying wing with a rudder
// (one servo, rudder in a fin on the rear centre body). NO_RUDDER: elevator only, fin without rudder.
const TAIL = { CONVENTIONAL: 'conventional', VTAIL: 'vtail', NO_RUDDER: 'noRudder', NONE: 'none', WING_RUDDER: 'wingRudder' };

// Flying wing (elevons, no tail plane), with or without rudder
const isFlyingWing = (tail) => tail === TAIL.NONE || tail === TAIL.WING_RUDDER;
const SPOILER = { NONE: 'none', WING: 'wing', CENTER: 'center' };
// NOSE: one tractor motor in the nose (or FES). PUSHER: one motor at the back.
// TWIN / TWIN_TRACTOR: two motors on the wing with differential thrust, pushing behind the
// trailing edge or pulling in nacelles on the leading edge (same motor rules).
// MAST / EDF: retractable, not on a flying wing.
const DRIVE = { NONE: 'none', NOSE: 'nose', PUSHER: 'pusher', TWIN: 'twin', TWIN_TRACTOR: 'twinTractor', MAST: 'mast', EDF: 'edf' };
const isTwin = (drive) => drive === DRIVE.TWIN || drive === DRIVE.TWIN_TRACTOR;
const isMast = (drive) => drive === DRIVE.MAST || drive === DRIVE.EDF;
// GOGGLES: the gimbal takes no servo output (serial gimbal on a UART, e.g. Walksnail GM with
// head tracking from the goggles, docs/Serial Gimbal.md); always with axes 0
const GIMBAL_SOURCE = { HEADTRACKER: 'headtracker', STABILIZE: 'stabilize', RC: 'rc', GOGGLES: 'goggles' };

// RC channels the wizard hands out automatically. CH1-4 are the sticks; CH5-7 belong to
// the fixed core of the radio wizard (Modes tab), which never moves: ARM on CH5, then the
// stabilisation switch, then the RTH switch. The option channels start after them, and the
// radio wizard places its other mode switches around them (radioChannelPlan).
const AUTO_CHANNEL_START = 8;

function defaultBuild() {
    return {
        ailerons: 1,                    // segments per wing, 0..4 (elevons on a flying wing: 1..4)
        singleAileron: false,           // one servo drives both ailerons (only with 1 segment)
        aileronFactors: [100],          // % per segment, inboard -> outboard; ailerons: outboard 100, inward never more
        differential: DIFFERENTIAL.RULES,
        differentialRatio: 0.6,         // down throw / up throw
        flaps: 0,                       // per wing, 0..2
        butterfly: true,                // only effective with flaps
        camberFlaps: true,              // only effective with flaps
        // Flaps as ailerons (full span ailerons) and flaps with the elevator (snap flaps), only
        // effective with flaps; with a camber switch only while it is in the middle (normal)
        fullSpanAilerons: true,
        fullSpanFactor: 30,             // roll throw of the flaps with full span ailerons, %, at most the inner aileron's
        snapFlaps: false,
        // Flaperons: the ailerons also mixed as flaps (camber speed / thermal on the camber
        // switch) besides their aileron function; with or without flaps, not with one servo
        // for both ailerons (both sides must move the same way)
        flaperons: false,
        spoilers: SPOILER.NONE,
        tail: TAIL.CONVENTIONAL,
        drive: DRIVE.NOSE,
        gear: false,
        motorLock: true,                // only effective with a motor mast or retractable EDF
        // Differential thrust of two wing motors, % (yaw weight of the motor rules x 100);
        // null until the pilot sets it: then the FC's motor rules stay, or the preset's value
        diffThrust: null,
        gimbal: { axes: 0, source: GIMBAL_SOURCE.HEADTRACKER },
        free: [],                       // [{ name, channel? }]
        channels: {},                   // spoiler, gear, mast, camber, butterfly, gimbalTilt, gimbalPan, gimbalRoll
    };
}

// RC channels 5..24 and their mixer input sources: [first channel, last channel, input of
// the first], servos.h:35-38, :42-49, :69-76
const RC_INPUT_RANGES = [[5, 8, SW_INPUT.RC_CH5], [9, 16, SW_INPUT.RC_CH9], [17, 24, SW_INPUT.RC_CH17]];

// RC channel number (5..24) -> mixer input source, or null
function rcChannelInput(channel) {
    const range = RC_INPUT_RANGES.find(([first, last]) => channel >= first && channel <= last);
    return range ? range[2] + channel - range[0] : null;
}

// Mixer input source -> RC channel number (5..24), or null: the inverse of rcChannelInput
function inputRcChannel(input) {
    const range = RC_INPUT_RANGES.find(([first, last, base]) => input >= base && input <= base + last - first);
    return range ? range[0] + input - range[2] : null;
}

function clampInt(value, min, max, fallback) {
    const n = Number.isFinite(+value) ? Math.round(+value) : fallback;
    return Math.min(max, Math.max(min, n));
}

function oneOf(value, values, fallback) {
    return Object.values(values).includes(value) ? value : fallback;
}

const isSet = (value) => value !== undefined && value !== null;

// A camber switch: camber flaps, or flaperons (the ailerons as flaps)
const hasCamberSwitch = (b) => !!(b.camberFlaps || b.flaperons);

// Wing of a build with a valid tail: segments, single aileron servo, differential, flaps
// and what runs on them
function normalizeWing(b, d) {
    const wing = isFlyingWing(b.tail);
    // A flying wing needs at least one elevon per side
    b.ailerons = clampInt(b.ailerons, wing ? 1 : 0, 4, d.ailerons);
    // One servo for both ailerons: one segment, not on a flying wing (elevons are one per side)
    b.singleAileron = !!b.singleAileron && !wing && b.ailerons > 0;
    if (b.singleAileron) b.ailerons = 1;
    const factors = Array.isArray(b.aileronFactors) ? b.aileronFactors : [];
    b.aileronFactors = Array.from({ length: b.ailerons }, (_, i) => clampInt(factors[i], 10, 100, 100));
    // Ailerons: the outboard segment has the full throw, each one further in the same or less
    if (!wing && b.ailerons) {
        b.aileronFactors[b.ailerons - 1] = 100;
        for (let i = b.ailerons - 2; i >= 0; i--) b.aileronFactors[i] = Math.min(b.aileronFactors[i], b.aileronFactors[i + 1]);
    }
    b.differential = oneOf(b.differential, DIFFERENTIAL, d.differential);
    // Elevons and a single aileron servo have no differential: the elevons also carry pitch,
    // and one servo cannot move the two ailerons by different amounts.
    if (wing || b.singleAileron) b.differential = DIFFERENTIAL.NONE;
    b.differentialRatio = Math.min(1, Math.max(0, Number.isFinite(+b.differentialRatio) ? +b.differentialRatio : d.differentialRatio));
    // No flaps, butterfly or camber on a flying wing: the elevons are the only wing surfaces
    b.flaps = wing ? 0 : clampInt(b.flaps, 0, 2, d.flaps);
    const withFlaps = (option) => !!option && b.flaps > 0;
    b.butterfly = withFlaps(b.butterfly);
    b.camberFlaps = withFlaps(b.camberFlaps);
    b.flaperons = !!b.flaperons && b.ailerons > 0 && !wing && !b.singleAileron;
    b.fullSpanAilerons = withFlaps(b.fullSpanAilerons);
    b.fullSpanFactor = Math.min(clampInt(b.fullSpanFactor, 10, 100, d.fullSpanFactor), b.aileronFactors[0] ?? 100);
    b.snapFlaps = withFlaps(b.snapFlaps);
}

function normalizeGimbal(gimbal, d) {
    const g = { ...d, ...gimbal };
    g.axes = [0, 1, 2, 3].includes(+g.axes) ? +g.axes : 0;
    g.source = oneOf(g.source, GIMBAL_SOURCE, d.source);
    if (g.axes > 0 && g.source === GIMBAL_SOURCE.GOGGLES) g.source = d.source;
    return g;
}

// Functions of a build that need an RC channel, in the order the channels are handed out
function channelFunctions(b) {
    const needs = [];
    if (b.spoilers !== SPOILER.NONE) needs.push('spoiler');
    if (hasCamberSwitch(b)) needs.push('camber');
    // butterfly trigger: a channel compared by a logic condition (the Modes tab may change it)
    if (b.butterfly) needs.push('butterfly');
    if (b.gear) needs.push('gear');
    if (isMast(b.drive)) needs.push('mast');
    for (const axis of gimbalAxes(b.gimbal)) {
        if (gimbalAxisInput(b.gimbal.source, axis) === null) needs.push(gimbalChannelKey(axis));
    }
    return needs;
}

// RC channel of every function: a given one stays, the others get the next free channel from
// AUTO_CHANNEL_START on, the functions first, then the free channels (b.free, set in place)
function assignChannels(b) {
    const needs = channelFunctions(b);
    const given = b.channels || {};
    const channels = {};
    const taken = new Set();
    for (const key of needs) {
        if (isSet(given[key])) {
            channels[key] = +given[key];
            taken.add(+given[key]);
        }
    }
    b.free.forEach((f) => { if (isSet(f.channel)) taken.add(+f.channel); });

    let next = AUTO_CHANNEL_START;
    const nextFree = () => {
        while (taken.has(next)) next++;
        taken.add(next);
        return next;
    };
    for (const key of needs) {
        if (channels[key] === undefined) channels[key] = nextFree();
    }
    b.free.forEach((f) => { f.channel = isSet(f.channel) ? +f.channel : nextFree(); });
    return channels;
}

// platform_type, mixer.h:37-41; js/model.js has the same for the tabs
const PLATFORM = { MULTIROTOR: 0, AIRPLANE: 1, HELICOPTER: 2, TRICOPTER: 3, ROVER: 4, BOAT: 5 };

// VTOL part of a build: { layout (js/vtolMixer.js LAYOUTS), motors: changes per motor id,
// dropped: control surfaces a tail sitter does without }. Any other build has none.
// A VTOL has its motors in the layout, so no drive. The elevons of an X-wing replace the wing's.
// Tail sitter: the same surfaces steer another axis in hover, so no aileron differential and no
// single aileron servo.
function normalizeVtol(b) {
    const { layout, motors, dropped, order } = b.vtol ?? {};
    if (!VTOL_PRESET[layout]) {
        delete b.vtol;
        return;
    }
    b.vtol = { layout, motors: { ...motors }, dropped: Array.isArray(dropped) ? [...dropped] : [] };
    // order[output] = motor id, as the motor step of the wizard found the wiring
    if (Array.isArray(order)) b.vtol.order = [...order];
    b.drive = DRIVE.NONE;
    if (layout === 'xwing') b.tail = TAIL.NONE;
    if (isTailsitter(b)) Object.assign(b, { differential: DIFFERENTIAL.NONE, singleAileron: false });
}

// Airplane attitude in hover too: tilt rotors and the quadplane; the other layouts are tail sitters
const isTiltLayout = (layout) => layout.startsWith('tilt') || layout === 'quadPusher';
const isTailsitter = (build) => !!build.vtol && !isTiltLayout(build.vtol.layout);

// Motors of an airplane drive the motor step of the wizard identifies: two wing motors left and
// right, one motor in the nose or at the back. Mast and EDF are not identified.
function airplaneMotorIds(drive) {
    if (isTwin(drive)) return ['L', 'R'];
    return drive === DRIVE.NOSE || drive === DRIVE.PUSHER ? ['M'] : [];
}

const isPermutation = (order, ids) => Array.isArray(order) && order.length === ids.length && ids.every((id) => order.includes(id));

/*
 * What the motor step found on an airplane: motorOrder[output] = motor id (two wing motors
 * only, the order decides the motor rules), motorSpin = { motor id: 'cw'|'ccw' } as seen from
 * the side the thrust points to. Anything that no longer fits the drive goes.
 */
function normalizeMotorIdent(b) {
    const ids = airplaneMotorIds(b.drive);
    if (!isTwin(b.drive) || !isPermutation(b.motorOrder, ids)) delete b.motorOrder;
    else b.motorOrder = [...b.motorOrder];
    const spin = Object.fromEntries(ids.filter((id) => ['cw', 'ccw'].includes(b.motorSpin?.[id])).map((id) => [id, b.motorSpin[id]]));
    if (Object.keys(spin).length) b.motorSpin = spin;
    else delete b.motorSpin;
}

// Fill defaults, clamp ranges, hand out RC channels. Never throws.
function normalizeBuild(input) {
    const d = defaultBuild();
    const b = { ...d, ...input };

    b.tail = oneOf(b.tail, TAIL, d.tail);
    normalizeVtol(b);
    normalizeWing(b, d);
    delete b.camberAilerons; // former option (camber on the ailerons), replaced by full span ailerons
    b.spoilers = oneOf(b.spoilers, SPOILER, d.spoilers);
    b.drive = oneOf(b.drive, DRIVE, d.drive);
    // A flying wing has no fuselage for a retractable mast or EDF: it pushes
    if (isFlyingWing(b.tail) && isMast(b.drive)) b.drive = DRIVE.PUSHER;
    b.gear = !!b.gear;
    b.motorLock = !!b.motorLock && isMast(b.drive);
    normalizeMotorIdent(b);
    const thrust = b.diffThrust === null || b.diffThrust === '' ? NaN : Number(b.diffThrust);
    b.diffThrust = isTwin(b.drive) && Number.isFinite(thrust) ? clampInt(thrust, 0, 100, 0) : null;
    b.gimbal = normalizeGimbal(b.gimbal, d.gimbal);
    b.free = (Array.isArray(b.free) ? b.free : [])
        .map((f) => (typeof f === 'string' ? { name: f } : { ...f }))
        .map((f) => ({ name: String(f.name || '').trim(), channel: f.channel }));
    b.channels = assignChannels(b);
    return b;
}

function gimbalAxes(gimbal) {
    if (gimbal.axes === 3) return ['tilt', 'pan', 'roll'];
    if (gimbal.axes === 2) return gimbal.source === GIMBAL_SOURCE.STABILIZE ? ['tilt', 'roll'] : ['tilt', 'pan'];
    return gimbal.axes === 1 ? ['tilt'] : [];
}

function gimbalChannelKey(axis) {
    return 'gimbal' + axis.charAt(0).toUpperCase() + axis.slice(1);
}

// Input source for a gimbal axis, or null if it runs from an RC channel.
function gimbalAxisInput(source, axis) {
    if (source === GIMBAL_SOURCE.HEADTRACKER) {
        return { tilt: SW_INPUT.HEADTRACKER_TILT, pan: SW_INPUT.HEADTRACKER_PAN, roll: SW_INPUT.HEADTRACKER_ROLL }[axis];
    }
    if (source === GIMBAL_SOURCE.STABILIZE) {
        // servos.c:707-708; there is no attitude input for pan
        return { tilt: SW_INPUT.GIMBAL_PITCH, roll: SW_INPUT.GIMBAL_ROLL }[axis] ?? null;
    }
    return null;
}

/*
 * Wing layout for the avatar: span fractions along one half wing,
 * 0 = root, 1 = tip. Flaps inboard, aileron segments outboard.
 */
function wingLayout(b) {
    const flapEnd = b.flaps > 0 ? 0.42 : 0.30;
    const flaps = [];
    for (let i = 0; i < b.flaps; i++) {
        const w = (flapEnd - 0.04) / b.flaps;
        flaps.push([0.04 + i * w, 0.04 + (i + 1) * w]);
    }
    const ailerons = [];
    for (let i = 0; i < b.ailerons; i++) {
        const w = (0.97 - flapEnd) / b.ailerons;
        ailerons.push([flapEnd + i * w, flapEnd + (i + 1) * w]);
    }
    return { flaps, ailerons, spoiler: [0.25, 0.55] };
}

const rollSign = (side) => (side === 'R' ? 1 : -1); // roll right: right trailing edge up

// A surface moved by one RC channel at full weight (spoiler, gear, mast, free channel)
const channelRules = (channel) => [{ input: rcChannelInput(channel), weight: 100 }];

/*
 * Switch conditions of the camber and butterfly rules.
 * Full span ailerons and snap flaps: with a camber switch only while it is in neutral.
 * The camber positions are fixed offsets (input MAX) while the switch is high (speed) or
 * low (thermal), so they do not depend on the radio's end points; butterfly likewise
 * while its trigger is on, and then the camber rules rest (butterfly before camber).
 * The conditions are logic conditions with fixed roles (wizardLogicConditions); here the
 * rules carry when (the role) and, for the checks, the switch input and its position:
 * whenSign 0 neutral, +1 high, -1 low; unlessInput: rests while that input is high.
 * Returns { butterfly: fields of a butterfly rule, camber(when, whenSign): fields of a camber rule }.
 */
function switchRules(b) {
    const camberInput = hasCamberSwitch(b) ? rcChannelInput(b.channels.camber) : null;
    const butterflyInput = b.butterfly ? rcChannelInput(b.channels.butterfly) : null;
    const unless = butterflyInput === null ? {} : { unlessInput: butterflyInput };
    return {
        butterfly: b.butterfly ? { when: 'butterfly', whenInput: butterflyInput, whenSign: 1 } : {},
        camber: (when, whenSign) => (hasCamberSwitch(b) ? { when, whenInput: camberInput, whenSign, ...unless } : {}),
    };
}

// Elevons of one side, js/model.js presets 8 and 27: roll and pitch 50 % each. Pitch down
// (stick forward) = trailing edges down on both sides.
function elevonSurfaces(b, layout, side) {
    return b.aileronFactors.map((f, k) => {
        const w = Math.max(1, Math.round(f * SW_WEIGHTS.ELEVON));
        return { id: `elevon${k + 1}${side}`, role: 'elevon', kind: 'flap', side, segment: k + 1,
            rules: [{ input: SW_INPUT.STABILIZED_ROLL, weight: rollSign(side) * w }, { input: SW_INPUT.STABILIZED_PITCH, weight: -w }],
            avatar: { zone: 'wing', span: layout.ailerons[k] }, factor: f };
    });
}

function flapRules(b, side, switches) {
    const camberMid = switches.camber('camberMid', 0);
    const rules = [];
    if (b.fullSpanAilerons) rules.push({ input: SW_INPUT.STABILIZED_ROLL, weight: rollSign(side) * b.fullSpanFactor, ...camberMid });
    // pitch +1 = stick forward (elevator trailing edge down): flaps up, stick back: flaps down
    if (b.snapFlaps) rules.push({ input: SW_INPUT.STABILIZED_PITCH, weight: SW_WEIGHTS.SNAP_FLAP, ...camberMid });
    if (b.butterfly) rules.push({ input: SW_INPUT.MAX, weight: SW_WEIGHTS.FLAP_BUTTERFLY, ...switches.butterfly });
    if (b.camberFlaps) {
        rules.push({ input: SW_INPUT.MAX, weight: SW_WEIGHTS.CAMBER_SPEED, ...switches.camber('camberSpeed', 1) });
        rules.push({ input: SW_INPUT.MAX, weight: SW_WEIGHTS.CAMBER_THERMAL, ...switches.camber('camberThermal', -1) });
    }
    return rules;
}

// f: factor of the segment in %
function aileronRules(b, side, f, switches) {
    const sg = rollSign(side);
    const rules = [];
    if (b.differential === DIFFERENTIAL.RULES) {
        // Up-going side gets the full throw, down-going side the reduced one.
        // ROLL_PLUS carries roll >= 0, ROLL_MINUS roll <= 0 (signed), servos.c:677-678.
        const [upInput, downInput] = side === 'R'
            ? [SW_INPUT.STABILIZED_ROLL_PLUS, SW_INPUT.STABILIZED_ROLL_MINUS]
            : [SW_INPUT.STABILIZED_ROLL_MINUS, SW_INPUT.STABILIZED_ROLL_PLUS];
        rules.push({ input: upInput, weight: sg * f });
        rules.push({ input: downInput, weight: sg * Math.max(1, Math.round(f * b.differentialRatio)) });
    } else {
        rules.push({ input: SW_INPUT.STABILIZED_ROLL, weight: sg * f });
    }
    if (b.butterfly) rules.push({ input: SW_INPUT.MAX, weight: Math.max(1, Math.round(f * SW_WEIGHTS.AILERON_BUTTERFLY)), ...switches.butterfly });
    if (b.flaperons) {
        // the camber positions of the flaps, times the segment factor
        const fw = (w) => Math.sign(w) * Math.max(1, Math.round(Math.abs(w) * f / 100));
        rules.push({ input: SW_INPUT.MAX, weight: fw(SW_WEIGHTS.CAMBER_SPEED), ...switches.camber('camberSpeed', 1) });
        rules.push({ input: SW_INPUT.MAX, weight: fw(SW_WEIGHTS.CAMBER_THERMAL), ...switches.camber('camberThermal', -1) });
    }
    return rules;
}

// One side of a wing with a tail: flaps inboard, then the aileron segments
function halfWingSurfaces(b, layout, side, switches) {
    const flaps = layout.flaps.map((span, k) => ({ id: `flap${k + 1}${side}`, role: 'flap', kind: 'flap', side, segment: k + 1,
        rules: flapRules(b, side, switches), avatar: { zone: 'wing', span } }));
    const ailerons = b.singleAileron ? [] : b.aileronFactors.map((f, k) => ({ id: `aileron${k + 1}${side}`, role: 'aileron',
        kind: 'flap', side, segment: k + 1, rules: aileronRules(b, side, f, switches),
        avatar: { zone: 'wing', span: layout.ailerons[k] }, factor: f }));
    return [...flaps, ...ailerons];
}

// Wing surfaces, left then right, each inboard to outboard, then the spoilers
function wingSurfaces(b, switches) {
    const layout = wingLayout(b);
    const out = [];
    for (const side of ['L', 'R']) {
        if (isFlyingWing(b.tail)) {
            out.push(...elevonSurfaces(b, layout, side));
        } else {
            if (b.singleAileron && side === 'L') {
                // One servo, both ailerons (js/model.js preset 29): +1 = right trailing edge up = roll right.
                // Listed first, as the left surfaces of the wing.
                const f = b.aileronFactors[0];
                out.push({ id: 'aileron', role: 'aileron', kind: 'flap', side: null, segment: null,
                    rules: [{ input: SW_INPUT.STABILIZED_ROLL, weight: f }], both: true,
                    avatar: { zone: 'wing', span: layout.ailerons[0], both: true }, factor: f });
            }
            out.push(...halfWingSurfaces(b, layout, side, switches));
        }
        if (b.spoilers === SPOILER.WING) {
            out.push({ id: `spoiler${side}`, role: 'spoiler', kind: 'ext', side, rules: channelRules(b.channels.spoiler),
                avatar: { zone: 'wingTop', span: layout.spoiler } });
        }
    }
    if (b.spoilers === SPOILER.CENTER) {
        out.push({ id: 'spoiler', role: 'spoiler', kind: 'ext', rules: channelRules(b.channels.spoiler), avatar: { zone: 'fuselageTop' } });
    }
    return out;
}

const rudderSurface = () => ({ id: 'rudder', role: 'rudder', kind: 'side',
    rules: [{ input: SW_INPUT.STABILIZED_YAW, weight: -100 }], avatar: { zone: 'fin' } });

// The tail has no butterfly rule: how much elevator the brake needs is flown out on the model
function tailSurfaces(b) {
    if (b.tail === TAIL.VTAIL) {
        return ['L', 'R'].map((side) => {
            // pitch down: both panels down; yaw right: right panel down, left up (seen from behind)
            const rules = [
                { input: SW_INPUT.STABILIZED_PITCH, weight: -50 },
                { input: SW_INPUT.STABILIZED_YAW, weight: side === 'R' ? 50 : -50 },
            ];
            return { id: `vtail${side}`, role: 'vtail', kind: 'flap', side, rules, avatar: { zone: 'tail' } };
        });
    }
    // Flying wing with rudder (js/model.js presets 35, 36): one servo, after the elevons
    if (isFlyingWing(b.tail)) return b.tail === TAIL.WING_RUDDER ? [rudderSurface()] : [];
    const elevator = { id: 'elevator', role: 'elevator', kind: 'flap', rules: [{ input: SW_INPUT.STABILIZED_PITCH, weight: -100 }],
        avatar: { zone: 'tail' } };
    // NO_RUDDER: fin without rudder (js/model.js preset 30)
    return b.tail === TAIL.NO_RUDDER ? [elevator] : [elevator, rudderSurface()];
}

// Gear, motor mast, gimbal axes and free channels
function optionSurfaces(b) {
    const out = [];
    if (b.gear) {
        out.push({ id: 'gear', role: 'gear', kind: 'ext', rules: channelRules(b.channels.gear), avatar: { zone: 'fuselageBottom' } });
    }
    if (isMast(b.drive)) {
        out.push({ id: 'mast', role: b.drive === DRIVE.EDF ? 'edfMast' : 'motorMast', kind: 'ext',
            rules: channelRules(b.channels.mast), avatar: { zone: 'fuselageTop' } });
    }
    for (const axis of gimbalAxes(b.gimbal)) {
        const fixed = gimbalAxisInput(b.gimbal.source, axis);
        const input = fixed === null ? rcChannelInput(b.channels[gimbalChannelKey(axis)]) : fixed;
        // Direction of the attitude and head tracker inputs is not verified yet (bench).
        out.push({ id: `gimbal${axis}`, role: 'gimbal', kind: axis, segment: null,
            rules: [{ input, weight: 100 }], avatar: { zone: 'cockpit' }, signVerified: fixed === null });
    }
    b.free.forEach((f, i) => {
        out.push({ id: `free${i + 1}`, role: 'free', kind: 'free', name: f.name,
            rules: channelRules(f.channel), avatar: { zone: 'extra', index: i } });
    });
    return out;
}

/*
 * Build -> surfaces. Each surface:
 *   { id, role, kind, side ('L'|'R'|null), segment (1-based|null),
 *     rules: [{ input, weight }], avatar: { zone, span? }, signVerified, name? }
 * Order: wing (left then right, inboard to outboard), spoilers, tail,
 * options. This order is also the order of the provisional servo numbers.
 */
function buildSurfaces(build) {
    const b = normalizeBuild(build);
    // switch inputs of the camber and butterfly triggers (the checks set them; on the FC the
    // rules' conditions are the logic conditions of wizardLogicConditions)
    const switches = switchRules(b);
    const surfaces = [...wingSurfaces(b, switches), ...tailSurfaces(b), ...optionSurfaces(b)]
        .map((s) => ({ side: null, segment: null, signVerified: true, ...s }));
    return { build: b, surfaces };
}

// Problems of the RC channels of a build: invalid, shared, on the radio wizard's core
// channels, unnamed free channels, and option channels that also switch a mode
function channelProblems(b, modeRanges) {
    const problems = [];
    const used = {};
    const noteChannel = (ch, what) => {
        if (!(ch >= SW_LIMITS.RC_CHANNEL_MIN && ch <= SW_LIMITS.RC_CHANNEL_MAX) || !Number.isInteger(ch)) {
            problems.push({ code: 'CHANNEL_INVALID', severity: 'error', function: what, channel: ch });
            return;
        }
        used[ch] = used[ch] || [];
        used[ch].push(what);
    };
    Object.entries(b.channels).forEach(([key, ch]) => noteChannel(ch, key));
    b.free.forEach((f, i) => noteChannel(f.channel, `free${i + 1}`));
    Object.entries(used).forEach(([ch, list]) => {
        if (list.length > 1) problems.push({ code: 'CHANNEL_SHARED', severity: 'warning', channel: +ch, functions: list });
        // CH5-7: the fixed core of the radio wizard (ARM, stabilisation, RTH), see AUTO_CHANNEL_START
        if (+ch < AUTO_CHANNEL_START) problems.push({ code: 'CHANNEL_RADIO_CORE', severity: 'warning', channel: +ch, functions: list });
    });
    b.free.forEach((f, i) => {
        if (!f.name) problems.push({ code: 'FREE_CHANNEL_UNNAMED', severity: 'warning', index: i + 1 });
    });
    // Option channels that also switch a mode. A gear switch on the ARM channel
    // would arm the motor: error. Any other mode: warning, it may be intended (e.g. FLAPERON).
    const modeSeen = {};
    (modeRanges || []).forEach((m) => {
        const list = used[m.channel];
        const key = `${m.channel}/${m.permanentId}`;
        if (!list || modeSeen[key]) return;
        modeSeen[key] = true;
        const arms = m.permanentId === BOX_ARM;
        problems.push({ code: arms ? 'CHANNEL_ARMS' : 'CHANNEL_USED_BY_MODE', severity: arms ? 'error' : 'warning',
            channel: m.channel, mode: m.name, functions: list });
    });
    // not read is not "none": which modes these channels switch is then unknown
    const functions = Object.values(used).flat();
    if (modeRanges === null && functions.length) problems.push({ code: 'MODE_RANGES_UNKNOWN', severity: 'error', functions });
    return problems;
}

// More rules than a mixer profile holds: the problem with what would save rules
function ruleLimitProblem(b, ruleCount, maxRules) {
    const p = { code: 'TOO_MANY_RULES', severity: 'error', count: ruleCount, limit: maxRules, suggestions: [] };
    if (b.differential === DIFFERENTIAL.RULES && b.ailerons > 0) {
        const saved = 2 * b.ailerons;
        p.suggestions.push({ code: 'USE_ENDPOINT_DIFFERENTIAL', saves: saved, fits: ruleCount - saved <= maxRules });
    }
    if (b.gimbal.axes > 0) p.suggestions.push({ code: 'GIMBAL_OFF_FC', saves: b.gimbal.axes });
    return p;
}

// Servos on PWM outputs, on SBUS and without an output; servoOutputs undefined: all on PWM
function outputBudget(servoCount, servoOutputs, sbus) {
    if (!Number.isInteger(servoOutputs)) return { pwm: servoCount, sbus: 0, missing: 0 };
    const pwm = Math.min(servoCount, Math.max(0, servoOutputs));
    const rest = servoCount - pwm;
    return rest > 0 && sbus ? { pwm, sbus: rest, missing: 0 } : { pwm, sbus: 0, missing: rest };
}

/*
 * Full generation with limit check.
 * opts.servoOutputs: PWM outputs available for servos (from MSP2_INAV_OUTPUT_MAPPING),
 *                    undefined = not known yet, no output check
 * opts.maxRules:     servo rules a mixer profile of the FC holds, undefined = SW_LIMITS.MAX_RULES
 * opts.sbus:         SBUS servo output allowed (servo_protocol SBUS_PWM)
 * opts.modeRanges:   used mode ranges [{ channel (RC channel 5..), permanentId, name }], null = could not be read
 * opts.throttleIdle: setting throttle_idle in percent, undefined = not known
 * opts.surfaces, ruleCount: surfaces to use instead of the build's own, and the rules of the
 *                    mixer profile that has most (VTOL, js/vtolBuild.js)
 * Returns { build, surfaces, servoCount, ruleCount, outputs, problems, ok }.
 * problems: [{ code, severity: 'error'|'warning', ...details }]
 */
function generate(build, opts = {}) {
    const { build: b, surfaces: own } = buildSurfaces(build);
    const surfaces = opts.surfaces ?? own;
    const servoCount = surfaces.length;
    const ruleCount = opts.ruleCount ?? surfaces.reduce((n, s) => n + s.rules.length, 0);
    const problems = channelProblems(b, opts.modeRanges);

    if (servoCount > SW_LIMITS.MAX_SERVOS) {
        problems.push({ code: 'TOO_MANY_SERVOS', severity: 'error', count: servoCount, limit: SW_LIMITS.MAX_SERVOS });
    }
    const maxRules = opts.maxRules ?? SW_LIMITS.MAX_RULES;
    if (ruleCount > maxRules) problems.push(ruleLimitProblem(b, ruleCount, maxRules));

    const outputs = outputBudget(servoCount, opts.servoOutputs, opts.sbus);
    if (outputs.missing > 0) {
        problems.push({ code: 'NOT_ENOUGH_OUTPUTS', severity: 'error', missing: outputs.missing, sbusPossible: !opts.sbus });
    }
    if (opts.sbus && servoCount > SW_LIMITS.SBUS_PROPORTIONAL) {
        // SBUS channel = servo position; positions 16 and 17 are on/off only
        problems.push({ code: 'SBUS_DIGITAL_ONLY', severity: 'warning',
            positions: Array.from({ length: servoCount - SW_LIMITS.SBUS_PROPORTIONAL }, (_, i) => SW_LIMITS.SBUS_PROPORTIONAL + i + 1) });
    }

    // A rule with weight 0 ends the firmware's rule list (servos.c:170). Must never happen.
    surfaces.forEach((s) => s.rules.forEach((r) => {
        if (!r.weight || r.input === null || r.input === undefined) {
            problems.push({ code: 'INTERNAL_BAD_RULE', severity: 'error', surface: s.id });
        }
    }));

    // GIMBAL_PITCH / GIMBAL_ROLL are 0 unless the CAMSTAB mode is on (servos.c:706-711)
    if (b.gimbal.axes > 0 && b.gimbal.source === GIMBAL_SOURCE.STABILIZE) {
        problems.push({ code: 'GIMBAL_NEEDS_CAMSTAB', severity: 'warning' });
    }

    // Motor lock holds throttle at idle only. In failsafe and autonomous modes the motor is not
    // stopped with the stick low (mixer.c getMotorStatus), so with throttle_idle above 0 a
    // retracted prop would turn at idle. throttle_idle = 0 makes idle equal min_command.
    if (b.motorLock && opts.throttleIdle > 0) {
        problems.push({ code: 'MOTOR_LOCK_IDLE', severity: 'warning', count: opts.throttleIdle });
    }

    return { build: b, surfaces, servoCount, ruleCount, outputs, problems, ok: !problems.some((p) => p.severity === 'error') };
}

/*
 * Provisional mixer for the identification step: one placeholder rule per
 * servo, contiguous servo numbers firstServo..firstServo+count-1, so that the
 * firmware creates exactly `count` servo outputs after save and reboot
 * (servos.c:159-183, :213-216). Weight must not be 0 (servos.c:170). The input
 * FEATURE_FLAPS only acts while FLAPERON mode is on (and then by 1 %), so with
 * this mixer saved no surface follows the sticks: the wizard has to finish or
 * restore the backup, the UI says so.
 */
function provisionalMixer(count, firstServo = 1) {
    const rules = [];
    for (let i = 0; i < count; i++) {
        rules.push({ target: firstServo + i, input: SW_INPUT.FEATURE_FLAPS, rate: 1, speed: 0 });
    }
    return rules;
}

/*
 * Mixer preset the wizard records for a build (appliedMixerPreset, js/model.js). It selects
 * image and 3D model of the preset; the wizard writes its own rules. "Custom Airplane" (24)
 * is disabled and legacy, so builds without an exact preset get the closest enabled one.
 */
const PRESET = {
    FLYING_WING: 8, FLYING_WING_TWIN: 27, FLYING_WING_RUDDER: 35, FLYING_WING_RUDDER_TWIN: 36,
    AIRPLANE: 14, AIRPLANE_TWIN: 26, VTAIL: 28, VTAIL_TWIN: 34, VTAIL_SINGLE_AILERON: 29,
    NO_RUDDER: 30, NO_RUDDER_TWIN: 37,
};
// VTOL layouts (js/vtolMixer.js)
const VTOL_PRESET = { tiltY3: 38, tiltQuad: 39, tail2: 40, tail3Top: 41, tail3Bottom: 42, tail4: 43, xwing: 44, quadPusher: 45 };

function presetFor(build) {
    const b = normalizeBuild(build);
    if (b.vtol) return VTOL_PRESET[b.vtol.layout];
    const twin = isTwin(b.drive);
    switch (b.tail) {
        case TAIL.NONE: return twin ? PRESET.FLYING_WING_TWIN : PRESET.FLYING_WING;
        case TAIL.WING_RUDDER: return twin ? PRESET.FLYING_WING_RUDDER_TWIN : PRESET.FLYING_WING_RUDDER;
        case TAIL.VTAIL:
            if (twin) return PRESET.VTAIL_TWIN;
            return b.singleAileron ? PRESET.VTAIL_SINGLE_AILERON : PRESET.VTAIL;
        case TAIL.NO_RUDDER: return twin ? PRESET.NO_RUDDER_TWIN : PRESET.NO_RUDDER;
        default: return twin ? PRESET.AIRPLANE_TWIN : PRESET.AIRPLANE;
    }
}

/*
 * Airframe of a mixer preset, the reverse of presetFor: tail, drive and single aileron servo.
 * All these presets drive one aileron (elevon) servo per wing and no flap servo
 * (js/model.js; hasFlaps there is the FLAPERON mode, not a flap servo). null for other presets.
 */
const PRESET_AIRFRAME = {
    [PRESET.FLYING_WING]: { tail: TAIL.NONE, drive: DRIVE.PUSHER },
    [PRESET.FLYING_WING_TWIN]: { tail: TAIL.NONE, drive: DRIVE.TWIN },
    [PRESET.FLYING_WING_RUDDER]: { tail: TAIL.WING_RUDDER, drive: DRIVE.PUSHER },
    [PRESET.FLYING_WING_RUDDER_TWIN]: { tail: TAIL.WING_RUDDER, drive: DRIVE.TWIN },
    [PRESET.AIRPLANE]: { tail: TAIL.CONVENTIONAL, drive: DRIVE.NOSE },
    [PRESET.AIRPLANE_TWIN]: { tail: TAIL.CONVENTIONAL, drive: DRIVE.TWIN },
    [PRESET.VTAIL]: { tail: TAIL.VTAIL, drive: DRIVE.NOSE },
    [PRESET.VTAIL_TWIN]: { tail: TAIL.VTAIL, drive: DRIVE.TWIN },
    [PRESET.VTAIL_SINGLE_AILERON]: { tail: TAIL.VTAIL, drive: DRIVE.NOSE, singleAileron: true },
    [PRESET.NO_RUDDER]: { tail: TAIL.NO_RUDDER, drive: DRIVE.NOSE },
    [PRESET.NO_RUDDER_TWIN]: { tail: TAIL.NO_RUDDER, drive: DRIVE.TWIN },
    // the tail is the usual one, the wizard asks for it
    ...Object.fromEntries(Object.entries(VTOL_PRESET).map(([layout, id]) =>
        [id, { tail: isTiltLayout(layout) ? TAIL.CONVENTIONAL : TAIL.NONE, drive: DRIVE.NONE, vtol: { layout } }])),
};

function presetAirframe(presetId) {
    const a = PRESET_AIRFRAME[Number(presetId)];
    return a ? { ...a } : null;
}

/*
 * Build the wizard starts with. The mixer tab's preset dropdown says which airframe the
 * model is; a build that already gives this preset stays as it is (flaps, segments,
 * spoilers ...). Otherwise the build starts from the preset's airframe and keeps only
 * the equipment that does not depend on it: gear, gimbal, free channels, channel
 * assignment, and the drive if it fits (one motor or two; a flying wing has no nose motor).
 * saved: a build started or written on this FC before; it comes back when the preset is picked
 * again (e.g. after a look at another preset in the same session).
 * A preset without an airframe (other platform, -1) leaves the build alone.
 */
function startBuild(build, presetId, saved) {
    const airframe = presetAirframe(presetId);
    if (!airframe) return normalizeBuild(build);
    if (build && presetFor(build) === Number(presetId)) return normalizeBuild(build);
    if (saved && presetFor(saved) === Number(presetId)) return normalizeBuild(saved);
    const b = normalizeBuild(build);
    const driveFits = !b.vtol && drivesFor(airframe).includes(b.drive);
    return normalizeBuild({
        ...airframe,
        drive: driveFits ? b.drive : airframe.drive,
        motorLock: b.motorLock,
        gear: b.gear,
        gimbal: b.gimbal,
        free: b.free,
        channels: b.channels,
    });
}

/*
 * Drives the wizard offers for a build: those that keep its preset, i.e. the number of
 * motors (the mixer tab's preset says one or two). Two motors push or pull; one motor on
 * a flying wing pushes (no nose, no mast); an airplane may also have no motor at all.
 */
function drivesFor(build) {
    const b = normalizeBuild(build);
    if (b.vtol) return [DRIVE.NONE];
    if (isTwin(b.drive)) return [DRIVE.TWIN, DRIVE.TWIN_TRACTOR];
    if (isFlyingWing(b.tail)) return [DRIVE.NONE, DRIVE.PUSHER];
    return [DRIVE.NONE, DRIVE.NOSE, DRIVE.PUSHER, DRIVE.MAST, DRIVE.EDF];
}

/*
 * Motor rules of the build, as in the matching preset (js/model.js motorMixer):
 *   one motor (nose, pusher, mast, EDF):  throttle 1                       presets 8, 35, 14, 28, 29, 30
 *   two motors on the wing (twin):        throttle 1, yaw +y / -y           presets 27, 36 (flying wing, y 0.1),
 *                                                                           26, 34, 37 (y 0.3)
 *   no drive:                             null, the wizard leaves the motor rules alone
 * Motor 1 has the positive yaw weight (as the presets; the 3D model puts it on the left wing),
 * unless the motor step found the right motor on output 1 (motorOrder): the left motor has the
 * positive weight wherever it is wired.
 * The twins' yaw weight is the build's differential thrust (diffThrust / 100) once set.
 * sign: -1 with motor_direction_inverted, which turns the yaw mix round (mixer.c motorYawMultiplier).
 */
const TWIN_YAW = { WING: 0.1, PLANE: 0.3 };

// Differential thrust of the preset, %
const defaultDiffThrust = (b) => Math.round(100 * (isFlyingWing(b.tail) ? TWIN_YAW.WING : TWIN_YAW.PLANE));

function motorRulesFor(build, sign = 1) {
    const b = normalizeBuild(build);
    if (b.drive === DRIVE.NONE) return null;
    if (isTwin(b.drive)) {
        const y = sign * (b.diffThrust ?? defaultDiffThrust(b)) / 100;
        return (b.motorOrder ?? ['L', 'R']).map((side) => ({ throttle: 1, roll: 0, pitch: 0, yaw: (side === 'L' ? y : -y) || 0 }));
    }
    return [{ throttle: 1, roll: 0, pitch: 0, yaw: 0 }];
}

// Yaw both ways in any order: the sides of the motors as the mixer gives them. Two or more motor
// rules without that (no yaw, one motor only, all the same sign) do not tell which motor is on which
// side: the wizard leaves them alone, a guess would steer against the rudder with motor 1 on the right
const twinSidesKnown = (rules) => rules.some((r) => r.throttle > 0 && r.yaw > 0) && rules.some((r) => r.throttle > 0 && r.yaw < 0);

// Motors on a wing only push: a roll or pitch weight is left over from a multirotor's mixer (a
// preset picked and saved without loading its rules), and so is the yaw weight of an only motor.
// Throttle does not matter, it may be tuned.
const tilts = (r) => r.throttle > 0 && (r.roll !== 0 || r.pitch !== 0);
const pushOnly = (rules) => rules.map((r) => (r.throttle > 0 ? { ...r, roll: 0, pitch: 0, yaw: running(rules) === 1 ? 0 : r.yaw } : r));

/*
 * Motor rules with a throttle weight below 0 are placeholders (docs/VTOL.md): they hold the slot of a
 * motor that does not run in this mixer profile, for example the lift motors of a VTOL. So the slot
 * says which motor it is, and a running motor never moves to another one.
 */
const running = (rules) => rules.filter((r) => r.throttle > 0).length;

/*
 * The motor rules of the FC that stay for a build, each on its slot, or null if the wizard writes
 * fresh ones (motorRulesFor): all of them without a drive, one for one motor, two or more for two wing
 * motors. Leftover weights go (pushOnly), but more than two motors with roll or pitch are a
 * multirotor's, not two wing motors. Without a drive the yaw weights of a multirotor go too: they stand
 * for the spin of its propellers, not for a side. airplane: the mixer profile the rules are from is an airplane's;
 * the weights of any other are none of the wizard's business.
 */
function keptMotorRules(build, rules, airplane = true) {
    const { drive } = normalizeBuild(build);
    const clean = airplane ? pushOnly(rules) : rules;
    if (drive === DRIVE.NONE) return airplane && rules.some(tilts) ? clean.map((r) => (r.throttle > 0 ? { ...r, yaw: 0 } : r)) : clean;
    if (!isTwin(drive)) return running(rules) === 1 ? clean : null;
    return running(rules) === 2 || (running(rules) > 2 && sameMotorRules(clean, rules)) ? clean : null;
}

/*
 * Why the wizard cannot give the build its motor rules without a guess which motor is which, before
 * anything is backed up: placeholders, and the rules do not stay (fresh ones start at slot 0); or the
 * other mixer profile has motors too (a VTOL) and the rules of this one would change. Without
 * placeholders nothing tells which of them lift. before, sign, airplane: as planMotorRules, the rules
 * before the run count, so a continued run is judged as a new one. other: motor rules of the other
 * mixer profile, by slot. Returns a list of problems.
 */
function motorRuleProblems(build, before, sign, airplane, other) {
    const now = usedMotorRules(before);
    if (now.some((r) => r.throttle < 0) && !keptMotorRules(build, now, airplane)) return [{ code: 'MOTOR_PLACEHOLDERS', severity: 'error' }];
    const changes = other.some((r) => r.throttle) && planMotorRules(build, before, sign, before, airplane).write;
    return changes ? [{ code: 'OTHER_PROFILE_MOTORS', severity: 'error' }] : [];
}

// The outer motors' yaw weight. Placeholders do not steer, whatever their weights
const outerYaw = (rules) => Math.max(...rules.map((r) => (r.throttle > 0 ? Math.abs(r.yaw) : 0)));
// Differential thrust of such rules, %
const diffThrustOf = (rules) => Math.round(100 * outerYaw(rules));

/*
 * Such rules set to a differential thrust of `percent`: the outer motors get it, the others the
 * same share of it as before (a middle motor stays at 0). Rules whose sides
 * are not known stay as they are (twinSidesKnown).
 * 3 decimals, as the configurator reads them (MotorMixRule.fromMsp).
 */
function withDiffThrust(rules, percent) {
    if (!twinSidesKnown(rules)) return rules;
    const outer = outerYaw(rules);
    return rules.map((r) => (r.throttle > 0 ? { ...r, yaw: Math.round(r.yaw * percent / 100 / outer * 1000) / 1000 || 0 } : r));
}

/*
 * The Drive box's slider: { percent, locked }. percent: the build's value, else the twin rules',
 * else the preset's. before: the motor rules before the run (backup), which give sides and ratio,
 * also once the run wrote others (a slider pulled to 0 and up again gets the old ratio back).
 * airplane: see keptMotorRules; rules that go do not count.
 */
function diffThrustFor(build, before, airplane = true) {
    const b = normalizeBuild(build);
    const twin = keptMotorRules(b, usedMotorRules(before), airplane);
    if (twin && !twinSidesKnown(twin)) return { percent: 0, locked: true };
    if (b.diffThrust !== null) return { percent: b.diffThrust, locked: false };
    return { percent: twin ? diffThrustOf(twin) : defaultDiffThrust(b), locked: false };
}

// Motor rules as the configurator reads them back: 3 decimals (MotorMixRule.fromMsp).
// tolerance in thousandths
function sameMotorRule(a, b, tolerance = 0) {
    const eq = (x, y) => Math.abs(Math.round((+x || 0) * 1000) - Math.round((+y || 0) * 1000)) <= tolerance;
    return eq(a.throttle, b.throttle) && eq(a.roll, b.roll) && eq(a.pitch, b.pitch) && eq(a.yaw, b.yaw);
}
const sameMotorRules = (a, b) => a.length === b.length && a.every((r, i) => sameMotorRule(r, b[i]));

const usedMotorRules = (rules) => {
    const out = [];
    for (const r of rules || []) {
        if (!r.throttle) break; // the firmware's list ends at the first unused motor (mixer.c computeMotorCount)
        out.push({ throttle: +r.throttle, roll: +r.roll || 0, pitch: +r.pitch || 0, yaw: +r.yaw || 0 });
    }
    return out;
};

/*
 * What the wizard does with the motor rules of the current mixer profile.
 * current: the FC's motor rules of this profile [{ throttle, roll, pitch, yaw }] (used ones first).
 * Rules that already fit the build are kept, so a tuned mix survives a second run:
 * one motor for a one-motor build; for TWIN two or more motors, set to the build's
 * differential thrust once the pilot set one, if their sides are known (twinSidesKnown).
 * Roll and pitch weights do not fit an airplane (keptMotorRules): the wizard takes them out, or
 * writes fresh rules, and names those that change (lostMotorRules).
 * Nothing already on the FC is written again.
 * sign: -1 with motor_direction_inverted, for fresh rules only (motorRulesFor). before: the
 * motor rules before the run (backup): what stays comes from them, on their slots, also if the run (or
 * an earlier version of the wizard) wrote others since. Two wing motors get the sides of their order
 * (motorOrder, withSides).
 * Returns { rules: motor rules after the run, write: the wizard writes them,
 *           slots: motor rule slots it writes (0..slots-1; unused ones get throttle 0) }.
 */
function planMotorRules(build, current, sign = 1, before = current, airplane = true) {
    const b = normalizeBuild(build);
    const now = usedMotorRules(current);
    const kept = keptMotorRules(build, usedMotorRules(before), airplane);
    let rules = kept || motorRulesFor(build, sign);
    if (kept && isTwin(b.drive) && b.diffThrust !== null) rules = withDiffThrust(rules, b.diffThrust);
    if (kept) rules = withSides(rules, b, sign);
    return sameMotorRules(rules, now) ? { rules: now, write: false, slots: 0 } : { rules, write: true, slots: Math.max(now.length, rules.length) };
}

/*
 * Two running motors and an order (motorOrder): they get its sides on their slots, left + and right -
 * (sign: motor_direction_inverted). Rules with their sides known are swapped whole, tuned weights and
 * all. Rules that do not tell the sides keep their larger weight with the sign of their side; 0 stays
 * 0 (the slider is locked for them, diffThrustFor). Such an order is the motor step's of this run: a
 * new run starts without one unless the FC's rules tell the sides (withFcWiring).
 */
function withSides(rules, b, sign) {
    const slots = rules.flatMap((r, k) => (r.throttle > 0 ? [k] : [])); // behind any -1 placeholders
    if (!b.motorOrder || slots.length !== 2) return rules;
    const [i, j] = slots;
    const [left, right] = b.motorOrder.map((side) => (side === 'L' ? sign : -sign));
    const out = [...rules];
    if (twinSidesKnown([rules[i], rules[j]])) {
        if (Math.sign(rules[i].yaw) !== left) [out[i], out[j]] = [rules[j], rules[i]];
        return out;
    }
    const weight = outerYaw(rules);
    out[i] = { ...rules[i], yaw: left * weight || 0 };
    out[j] = { ...rules[j], yaw: right * weight || 0 };
    return out;
}

/*
 * The motor rules from before the run that the wizard's replace, with their motor number (1-based):
 * [{ motor, throttle, roll, pitch, yaw }]. Of rules that stay, those that lose a weight. None if all
 * of them have full throttle and nothing else: nothing set by hand goes then. None for a VTOL: its
 * motors, roll and pitch weights and all, are js/vtolWrite.js's.
 */
function lostMotorRules(build, before, airplane = true) {
    if (normalizeBuild(build).vtol) return [];
    const base = usedMotorRules(before).map((r, i) => ({ motor: i + 1, ...r }));
    const kept = keptMotorRules(build, usedMotorRules(before), airplane);
    if (kept) return base.filter((r, i) => !sameMotorRule(r, kept[i]));
    return base.every((r) => r.throttle === 1 && !r.roll && !r.pitch && !r.yaw) ? [] : base;
}

/*
 * Motor outputs at boot: the firmware counts motor slots used in any mixer profile, from
 * slot 0 up to the first one unused in all of them (mixer.c computeMotorCount); servo outputs
 * follow after them (pwm_mapping.c). other: motor rules of the other mixer profile, by slot.
 */
function motorOutputCount(rules, other = []) {
    let count = 0;
    while (rules[count]?.throttle || other[count]?.throttle) count++;
    return count;
}

/*
 * Check the wizard's identification.
 * assignment: array indexed by servo position (0 = firstServo) of
 *             { surface: id, measured: +1|-1 } or null ("nothing moved").
 */
function checkAssignment(surfaces, assignment) {
    const problems = [];
    const seen = {};
    assignment.forEach((a, pos) => {
        if (!a) return;
        if (!surfaces.some((s) => s.id === a.surface)) {
            problems.push({ code: 'UNKNOWN_SURFACE', severity: 'error', position: pos, surface: a.surface });
            return;
        }
        if (a.measured !== 1 && a.measured !== -1) {
            problems.push({ code: 'NO_DIRECTION', severity: 'error', position: pos, surface: a.surface });
        }
        seen[a.surface] = seen[a.surface] || [];
        seen[a.surface].push(pos);
    });
    Object.entries(seen).forEach(([id, positions]) => {
        if (positions.length > 1) problems.push({ code: 'DUPLICATE_SURFACE', severity: 'error', surface: id, positions });
    });
    // A servo where "nothing moved" always leaves a surface missing: there are as many
    // servos as surfaces, so no separate check for unused outputs. Skipped elements
    // (skipElements) are not in surfaces: their servo stays unused.
    surfaces.forEach((s) => {
        if (!seen[s.id]) problems.push({ code: 'SURFACE_MISSING', severity: 'error', surface: s.id });
    });
    return problems;
}

/*
 * Endpoints the wizard wrote, by servo number, with the limits they were made from.
 * Kept with the result of an applied run so the next run starts from the same limits.
 */
// previous: the memory of the run before; its entries stay for servos this run did not write
// (skipped elements), whose endpoints are still that run's.
function endpointMemory(servos, previous) {
    const out = { ...previous };
    servos.forEach((s) => {
        out[s.index] = { written: { min: s.min, max: s.max, middle: s.middle }, source: { ...s.source } };
    });
    return out;
}

// Aileron differential of a build, as kept with the result of an applied run
function differentialOf(build) {
    const b = normalizeBuild(build);
    return { mode: b.differential, ratio: b.differentialRatio };
}

/*
 * Camber and butterfly positions of flaps and ailerons: MAX rules that act in one switch
 * position, set as servo outputs in the Throws Wizard. Alone in its position (the sticks
 * centred, the other switch rules resting) such a rule puts the servo at
 *   middle + trunc(trunc(servo rate x trunc(500 x rate / 100) / 100) x scale),
 * scale = (max - middle) / 500 above the middle, (middle - min) / 500 below it, as float,
 * clamped to min..max (servos.c:155-156, :843-874; MAX = 500, :694).
 */
const POSITION_ROLES = ['camberSpeed', 'camberThermal', 'butterfly'];
const POSITION_SURFACES = ['flap', 'aileron'];
const RULE_RATE_MAX = 1000;  // servoMixer_t.rate, servos.h:143

const isPositionRule = (surface, r) => POSITION_SURFACES.includes(surface.role) && r.input === SW_INPUT.MAX
    && POSITION_ROLES.includes(r.when);

// Servo output of a position rule with rule rate `rate`; cfg: { min, max, middle, rate }
function positionOutput(cfg, rate) {
    const mix = Math.trunc(cfg.rate * Math.trunc(500 * rate / 100) / 100);
    const scale = Math.fround((mix > 0 ? cfg.max - cfg.middle : cfg.middle - cfg.min) / 500);
    return Math.max(cfg.min, Math.min(cfg.max, cfg.middle + Math.trunc(Math.fround(mix * scale))));
}

/*
 * Rule rate for the servo output us (limited to min..max): whole %, the closest output of the
 * rounded rate and its neighbours (the firmware truncates), within the int16 limit and never 0
 * (a rate of 0 ends the firmware's rule list, servos.c:170). keep: a rate that stays as long
 * as it gives that output (so an untouched position is not rewritten); its sign also decides
 * a position on the middle.
 */
function positionRate(cfg, us, keep) {
    const want = Math.max(cfg.min, Math.min(cfg.max, Math.round(us)));
    if (keep && positionOutput(cfg, keep) === want) return keep;
    const d = want - cfg.middle;
    const span = d > 0 ? cfg.max - cfg.middle : cfg.middle - cfg.min;
    const r = span && cfg.rate ? Math.round(d * 10000 / (cfg.rate * span)) : 0;
    const fit = (x) => Math.max(-RULE_RATE_MAX, Math.min(RULE_RATE_MAX, x)) || Math.sign(keep) || 1;
    const miss = (x) => Math.abs(positionOutput(cfg, x) - want);
    return [r - 1, r + 1].map(fit).reduce((best, x) => (miss(x) < miss(best) ? x : best), fit(r));
}

/*
 * Endpoints the Throws Wizard saved, by servo number, with what they were set for (keepsThrows).
 * servos: [{ index, min, max, rate, positions? }]; servoOf: { surfaceId: servo number };
 * differential: differentialOf() the build on the FC.
 * positions: { role: { us, rate, condition } }, the camber and butterfly positions of the
 * servo as saved (keptPosition).
 */
function throwsMemory(servos, servoOf, differential) {
    const surfaceOf = new Map(Object.entries(servoOf).map(([id, index]) => [index, id]));
    return Object.fromEntries(servos.map((s) => [s.index,
        { surface: surfaceOf.get(s.index), direction: Math.sign(s.rate) || 1, min: s.min, max: s.max, differential,
            ...(s.positions ? { positions: s.positions } : {}) }]));
}

/*
 * Output of a camber or butterfly position the Throws Wizard set, for rule r of identified
 * servo x, or null: kept for the same surface and servo direction while the FC still has the
 * rate the Throws Wizard wrote (rules: the FC's servo rules before the run). The output is
 * what stays; the rate follows the endpoints of this run.
 */
function keptPosition(x, r, throws, rules) {
    const saved = throws?.[x.index];
    const pos = saved?.positions?.[r.when];
    if (!pos || saved.surface !== x.a.surface || saved.direction !== x.a.measured) return null;
    const still = (rules || []).some((f) => f.target === x.index && f.input === SW_INPUT.MAX
        && f.condition === pos.condition && f.rate === pos.rate);
    return still ? pos : null;
}

// The Throws Wizard's memory after a run: the positions of the identified servos as this run
// kept them (with the rate and condition it wrote), every other entry as it was
function throwsAfterRun(throws, identified, positions) {
    if (!throws) return throws;
    const out = { ...throws };
    identified.forEach(({ index }) => {
        if (!out[index]) return;
        const { positions: _old, ...entry } = out[index];
        out[index] = positions[index] ? { ...entry, positions: positions[index] } : entry;
    });
    return out;
}

// Are the endpoints in cfg still the ones set in the Throws Wizard (saved: its throwsMemory
// entry), for the same surface, servo direction and differential? The middle may have changed (trim).
function keepsThrows(saved, cfg, a, build) {
    if (!saved || saved.min !== cfg.min || saved.max !== cfg.max) return false;
    return saved.surface === a.surface && saved.direction === a.measured
        && saved.differential.mode === build.differential && saved.differential.ratio === build.differentialRatio;
}

/*
 * Aileron segments whose endpoints stay as the Throws Wizard set them: decided for left and
 * right together, else the two sides would get different throws and the model would roll
 * unevenly. A skipped side is not written and does not count; one servo for both ailerons
 * (segment null) decides alone. identified: [{ index, a, surface, cfg }]
 */
function segmentsWithThrows(identified, throws, build) {
    const ailerons = identified.filter((x) => x.surface.role === 'aileron');
    const changed = new Set(ailerons.filter((x) => !keepsThrows(throws?.[x.index], x.cfg, x.a, build)).map((x) => x.surface.segment));
    return new Set(ailerons.map((x) => x.surface.segment).filter((segment) => !changed.has(segment)));
}

// Aileron endpoints from the limits in source: symmetric, with the smaller side, so never
// beyond the user's limits
function aileronEndpoints(cfg, source, measured, build) {
    const span = Math.max(0, Math.min(cfg.middle - source.min, source.max - cfg.middle));
    const out = { min: cfg.middle - span, max: cfg.middle + span };
    if (build.differential !== DIFFERENTIAL.ENDPOINTS) return out;
    // Output above middle moves the surface in the measured direction.
    // Up is the full throw, down is reduced by the differential ratio (servos.c:155-156).
    if (measured === 1) out.min = Math.round(cfg.middle - span * build.differentialRatio);
    else out.max = Math.round(cfg.middle + span * build.differentialRatio);
    return out;
}

/*
 * { min, max, source } of an identified servo. Only ailerons get new endpoints, and only
 * unless they were set in the Throws Wizard; every other servo keeps its own.
 * previous: this servo's entry of endpointMemory(); kept: segmentsWithThrows()
 */
function servoEndpoints({ a, surface, cfg }, build, previous, kept) {
    const now = { min: cfg.min, max: cfg.max };
    if (surface.role !== 'aileron') return { ...now, source: now };
    // Endpoints still exactly as the last run wrote them: start from that run's limits,
    // so a second run neither shrinks the throw again nor widens it beyond them.
    const own = previous && ['min', 'max', 'middle'].every((k) => previous.written[k] === cfg[k]);
    const source = own ? { min: previous.source.min, max: previous.source.max } : now;
    const ends = kept.has(surface.segment) ? now : aileronEndpoints(cfg, source, a.measured, build);
    return { ...ends, source };
}

// Rule of the final mixer for surface rule r on servo target. condition: the logic condition
// of a rule that only acts in a switch position (conditions[when], -1 = always); whenInput:
// the input outside whose middle it rests
function mixerRule(target, r, conditions) {
    const rule = { target, input: r.input, rate: r.weight, speed: r.speed || 0, condition: -1 };
    if (r.when) {
        rule.condition = (conditions || {})[r.when] ?? -1;
        rule.whenInput = r.whenInput;
        rule.whenSign = r.whenSign;
    }
    if (r.unlessInput !== undefined) rule.unlessInput = r.unlessInput;
    return rule;
}

/*
 * Elevator or V-tail in the butterfly brake: the wizard writes no rule for it, a compensation
 * the pilot flew out and entered on the Mixer tab stays. Looked at are the FC's rules before
 * the run on the servos that were elevator or V-tail in the last run (before.servos), and on
 * those it does not name but this run identifies as such; all but the stick's (roll, pitch, yaw).
 *   butterfly rule: input MAX, and its condition tests on the FC what this run's butterfly
 *     condition tests (testsTrigger); the slot number alone says nothing, the slot may be empty
 *     or reused
 *   default: the share earlier versions of the wizard wrote (OLD_COMPENSATION), exactly
 * Only defaults: dropped. Else the butterfly rules are what the pilot flies with, a default
 * beside them included (one V-tail side tuned, the other not): all are kept, with rate and
 * speed, on the butterfly condition of this run, or none. None when one of the servos is no
 * longer the same kind of tail servo, when its rate would mean something else (sameSense), or
 * without room for them. All that is not taken over is lost, to be told before Apply.
 * room: rules left in the mixer profile. before: buildMixer's opts.before.
 * Returns { kept, dropped, lost }: rules of the FC.
 */
const OLD_COMPENSATION = { elevator: -4, vtail: -2 };
const PITCH_INPUTS = [SW_INPUT.STABILIZED_PITCH, SW_INPUT.STABILIZED_PITCH_PLUS, SW_INPUT.STABILIZED_PITCH_MINUS];
const ROLL_INPUTS = [SW_INPUT.STABILIZED_ROLL, SW_INPUT.STABILIZED_ROLL_PLUS, SW_INPUT.STABILIZED_ROLL_MINUS];
const STICK_INPUTS = [...PITCH_INPUTS, ...ROLL_INPUTS, SW_INPUT.STABILIZED_YAW, SW_INPUT.STABILIZED_YAW_PLUS, SW_INPUT.STABILIZED_YAW_MINUS];

// 'elevator' or 'vtail' for the surface ids elevator, vtailL, vtailR
const tailRole = (id) => Object.keys(OLD_COMPENSATION).find((role) => id?.startsWith(role));
// The wizard's rule that never moves a servo (provisionalMixer, buildMixer)
const isPlaceholder = (r) => r.input === SW_INPUT.FEATURE_FLAPS && r.rate === 1;

// Does condition c of the FC (conditions, before the run) act when the run's butterfly condition
// `trigger` does? The same operation and operands; the activator the same, none or a failsafe
// gate (an older setup gets the gate with this run), not one of the pilot's own.
function testsTrigger(c, trigger, conditions) {
    if (!c || !trigger || !sameLogicCondition({ ...c, activatorId: trigger.activatorId }, trigger)) return false;
    return c.activatorId === trigger.activatorId || c.activatorId === -1 || isFailsafeGate(conditions[c.activatorId]);
}

/*
 * Does a rate on this servo mean the same after the run? With a pitch rule signed as the
 * wizard's (negative) compensation and pitch keep their relation, whichever way the servo turns
 * (a reversed linkage turns both). named: the last run knows it as a tail servo; else a servo
 * that also follows roll may be an elevon.
 */
function sameSense(target, rules, named) {
    const rates = (inputs) => rules.filter((r) => r.target === target && r.rate && inputs.includes(r.input)).map((r) => r.rate);
    return rates(PITCH_INPUTS).some((rate) => rate < 0) && (named || !rates(ROLL_INPUTS).length);
}

function keepCompensation(identified, rules, before, room) {
    if (!before) return { kept: [], dropped: [], lost: [] };
    const now = new Map(identified.map((x) => [x.index, x.surface.id]));
    const last = new Map(Object.entries(before.servos || {}).map(([id, index]) => [index, id]));
    const was = (r) => tailRole(last.get(r.target) ?? now.get(r.target));
    const found = rules.filter((r) => was(r) && r.rate && !STICK_INPUTS.includes(r.input) && !isPlaceholder(r));
    const butterfly = (r) => r.input === SW_INPUT.MAX && testsTrigger(before.conditions[r.condition], before.trigger, before.conditions);
    // the slot of the last run is enough to tell an old default (butterfly off by now)
    const byDefault = (r) => r.input === SW_INPUT.MAX && r.rate === OLD_COMPENSATION[was(r)] && (butterfly(r) || r.condition === before.role);
    const same = (r) => tailRole(now.get(r.target)) === was(r) && sameSense(r.target, rules, last.has(r.target));
    const tuned = found.some((r) => butterfly(r) && !byDefault(r));
    const dropped = tuned ? [] : found.filter(byDefault);
    const own = tuned ? found.filter(butterfly) : [];
    const kept = own.length <= room && own.every(same) ? own : [];
    return { kept, dropped, lost: found.filter((r) => !dropped.includes(r) && !kept.includes(r)) };
}

/*
 * Final mixer from a complete identification.
 * opts.firstServo:   number of the first servo (default 1)
 * opts.servoConfig:  current servo config by servo number { min, max, middle }
 *                    (default 1000/2000/1500)
 * opts.previous:     endpointMemory() of the last applied run, or null
 * opts.throws:       throwsMemory() of the Throws Wizard since, or null
 * opts.rules:        the FC's servo rules before the run [{ target, input, rate, condition }]
 *                    (camber and butterfly positions of the Throws Wizard, keptPosition)
 * opts.conditions:   logic condition index per rule condition, { camberMid, camberSpeed,
 *                    camberThermal } (planLogicConditions)
 * opts.before:       for the pilot's butterfly compensation (keepCompensation): { conditions:
 *                    the FC's logic conditions before the run by index, trigger: this run's
 *                    butterfly condition or undefined, role: index of the last run's, servos:
 *                    servo number by surface of the last run }; default: nothing is kept or told
 * opts.maxRules:     as for generate(), the room for that compensation
 * Returns { rules: [{ target, input, rate, speed, condition, whenInput?, whenSign? }],
 *           servos: [{ index, min, max, middle, rate, source: { min, max } }], problems,
 *           throws: opts.throws as it is after this run (throwsAfterRun),
 *           build, surfaces: of generated, with the kept compensation (for controlChecks),
 *           compensation: keepCompensation() }.
 * Nothing is returned if the identification has errors.
 */
function buildMixer(generated, assignment, opts = {}) {
    const firstServo = opts.firstServo ?? 1;
    const problems = checkAssignment(generated.surfaces, assignment);
    if (problems.some((p) => p.severity === 'error')) {
        return { rules: [], servos: [], problems };
    }
    const byId = Object.fromEntries(generated.surfaces.map((s) => [s.id, s]));
    // without the servos where nothing moved (only possible with a skipped element, skipElements)
    const identified = assignment.map((a, pos) => ({ a, index: firstServo + pos })).filter((x) => x.a)
        .map(({ a, index }) => ({ a, index, surface: byId[a.surface],
            cfg: { min: 1000, max: 2000, middle: 1500, ...opts.servoConfig?.[index] } }));
    const kept = segmentsWithThrows(identified, opts.throws, generated.build);
    const servos = identified.map((x) => ({ index: x.index, middle: x.cfg.middle, rate: 100 * x.a.measured,
        ...servoEndpoints(x, generated.build, opts.previous?.[x.index], kept) }));
    // rules the surfaces need, one more to keep the lowest servo (below)
    const needed = identified.reduce((n, x) => n + x.surface.rules.length, 0)
        + (identified.some((x) => x.index === firstServo && x.surface.rules.length) ? 0 : 1);
    const compensation = keepCompensation(identified, opts.rules || [], opts.before, (opts.maxRules ?? SW_LIMITS.MAX_RULES) - needed);
    identified.forEach((x) => {
        const own = compensation.kept.filter((r) => r.target === x.index).map((r) => ({ input: SW_INPUT.MAX, weight: r.rate, speed: r.speed,
            ...switchRules(generated.build).butterfly }));
        if (own.length) x.surface = { ...x.surface, rules: [...x.surface.rules, ...own] };
    });
    const surfaces = generated.surfaces.map((s) => identified.find((x) => x.surface.id === s.id).surface);
    const positions = {};
    const rules = identified.flatMap((x, k) => x.surface.rules.map((r) => {
        const rule = mixerRule(x.index, r, opts.conditions);
        const pos = isPositionRule(x.surface, r) ? keptPosition(x, r, opts.throws, opts.rules) : null;
        if (pos) {
            rule.rate = positionRate(servos[k], pos.us, pos.rate);
            positions[x.index] = { ...positions[x.index], [r.when]: { us: pos.us, rate: rule.rate, condition: rule.condition } };
        }
        return rule;
    }));
    // No rule on the first servo (nothing moved there, or its surface has no function): the lowest
    // servo of all rules sets where the servo outputs start (servos.c:159-183, getServoCount
    // 1 + max - min), so without a rule there every other servo would move one pad down. A rule
    // that never moves the servo keeps the range, as the provisional mixer does: FEATURE_FLAPS
    // acts only in the FLAPERON mode, which the wizard leaves off (has_flaps).
    // Outputs above the highest identified one need nothing: the servos below keep their pads.
    if (rules.length && !rules.some((r) => r.target === firstServo)) {
        rules.unshift({ target: firstServo, input: SW_INPUT.FEATURE_FLAPS, rate: 1, speed: 0, condition: -1, placeholder: true });
    }
    return { rules, servos, problems, throws: throwsAfterRun(opts.throws, identified, positions), build: generated.build, surfaces, compensation };
}

/*
 * Elements left out of a run (not installed yet, e.g. the landing gear): the run goes on
 * without them, they get no servo rule and no endpoints, their output stays as it is. The
 * build keeps them, so the next run offers them again.
 * generated: generate(); skipped: surface ids.
 * Returns generate()'s fields with only the remaining surfaces, plus
 *   skipped:     the skipped ids that are surfaces of the build, in build order
 *   functions:   RC channel functions still needed (radioChannelPlan: keys of build.channels
 *                and free<n>); a channel only a skipped element read is left out
 *   lcBuild:     the build for planLogicConditions: camber, butterfly, camber middle, motor
 *                lock and spoilers only while a remaining element needs them
 *   primaryMissing: skipped primary control surfaces (the model cannot be controlled without)
 */
const PRIMARY_ROLES = ['aileron', 'elevator', 'rudder', 'elevon', 'vtail'];

function skipElements(generated, skipped) {
    const ids = new Set(skipped || []);
    const surfaces = generated.surfaces.filter((s) => !ids.has(s.id));
    const left = generated.surfaces.filter((s) => ids.has(s.id));
    const b = generated.build;
    const whens = new Set(surfaces.flatMap((s) => s.rules.map((r) => r.when).filter(Boolean)));
    const has = (id) => surfaces.some((s) => s.id === id);
    const camber = ['camberSpeed', 'camberThermal', 'camberMid'].some((w) => whens.has(w));
    const needs = {
        camber,
        butterfly: whens.has('butterfly'),
        spoiler: surfaces.some((s) => s.role === 'spoiler'),
        gear: has('gear'),
        mast: has('mast'),
        gimbalTilt: has('gimbaltilt'),
        gimbalPan: has('gimbalpan'),
        gimbalRoll: has('gimbalroll'),
    };
    const functions = [...Object.keys(b.channels).filter((k) => needs[k] !== false),
        ...b.free.map((f, i) => `free${i + 1}`).filter(has)];
    // Does the spoiler channel also switch a mode (or may it) or move something else that is left?
    // Butterfly and camber do not count: in failsafe they are off and neutral, whatever the channel says.
    const moves = (f) => functions.includes(f) && !['spoiler', 'butterfly', 'camber'].includes(f);
    const spoilerShared = generated.problems.some((p) => p.functions?.includes('spoiler')
        && (['CHANNEL_USED_BY_MODE', 'CHANNEL_ARMS', 'MODE_RANGES_UNKNOWN'].includes(p.code)
            || (p.code === 'CHANNEL_SHARED' && p.functions.some(moves))));
    const lcBuild = { ...b, camberFlaps: b.camberFlaps && camber, flaperons: b.flaperons && camber,
        butterfly: b.butterfly && needs.butterfly, fullSpanAilerons: b.fullSpanAilerons && whens.has('camberMid'),
        snapFlaps: b.snapFlaps && whens.has('camberMid'), motorLock: b.motorLock && needs.mast,
        spoilers: needs.spoiler ? b.spoilers : SPOILER.NONE, spoilerShared };
    return { ...generated, surfaces, ruleCount: surfaces.reduce((n, s) => n + s.rules.length, 0), skipped: left.map((s) => s.id),
        functions, lcBuild, primaryMissing: left.filter((s) => PRIMARY_ROLES.includes(s.role)).map((s) => s.id) };
}

// Elements that can be skipped at servo position pos: not skipped yet and not identified on another servo
function skipChoices(surfaces, assignment, pos, skipped = []) {
    const skip = new Set(skipped);
    return surfaces.filter((s) => !skip.has(s.id)
        && !(assignment || []).some((a, p) => p !== pos && a && a.surface === s.id)).map((s) => s.id);
}

/*
 * The gimbal on the identification page: the camera is clicked once per servo, then one answer
 * names the axis and its direction. The axes of the build (tilt, pan, roll), skipped ones left
 * out; taken: another servo already has that axis.
 */
const GIMBAL_AXES = ['tilt', 'pan', 'roll'];

function gimbalAxisChoices(surfaces, assignment, pos, skipped = []) {
    const skip = new Set(skipped);
    return surfaces.filter((s) => s.role === 'gimbal' && !skip.has(s.id))
        .sort((x, y) => GIMBAL_AXES.indexOf(x.kind) - GIMBAL_AXES.indexOf(y.kind))
        .map((s) => ({ surface: s.id, axis: s.kind,
            taken: (assignment || []).some((a, p) => p !== pos && a && a.surface === s.id) }));
}

// Logic condition operations and operand types, src/main/programming/logic_condition.h:34-81, :100-108
const LC = {
    OP_EQUAL: 1,
    OP_GREATER_THAN: 2,
    OP_LOWER_THAN: 3,
    OP_LOW: 4,                  // operand A < 1333 (logic_condition.c:130-132)
    OP_MID: 5,                  // operand A 1333..1666 (logic_condition.c:134-136)
    OP_HIGH: 6,                 // operand A > 1666 (logic_condition.c:138-140)
    OP_AND: 7,
    OP_NOR: 11,
    OP_NOT: 12,
    OP_STICKY: 13,              // true from operand A on until B (logic_condition.c:166-178)
    OP_MUL: 16,
    OP_OVERRIDE_THROTTLE: 29,
    OP_OVERRIDE_RC_CHANNEL: 38, // channel A (1-based) reads as B us while it is on (logic_condition.c:438-443, rx.c:685-692)
    OP_DELAY: 48,
    OPERAND_VALUE: 0,
    OPERAND_RC_CHANNEL: 1,      // 1-based channel number, logic_condition.c:1117-1121
    OPERAND_FLIGHT: 2,
    OPERAND_LC: 4,
    FLIGHT_IS_ARMED: 17,
    FLIGHT_IS_FAILSAFE: 24,     // 1 while the failsafe phase is not idle, logic_condition.h:136, logic_condition.c:916-917
    FLIGHT_ACTIVE_MIXER_PROFILE: 38,
};

const LC_COUNT = INAV_CONSTANTS.MAX_LOGIC_CONDITIONS;
const MOTOR_LOCK = { THRESHOLD_US: 1700, DELAY_MS: 2000, COUNT: 4 };

function isFreeLogicCondition(c) {
    return !c.enabled && !c.operation && !c.operandAValue && !c.operandBValue;
}

// Both operands of condition c as [type, value]
const operandsOf = (c) => [[c.operandAType, c.operandAValue], [c.operandBType, c.operandBValue]];

// The slots condition c refers to: its activator and its LC operands
const lcLinks = (c) => [c.activatorId, ...operandsOf(c)
    .filter(([type]) => type === LC.OPERAND_LC).map(([, value]) => value)].filter((i) => Number.isInteger(i) && i >= 0);

// Slots something refers to: an enabled condition or a servo rule (its condition). Not free even
// when empty: whatever refers to it would act on what is written there.
function linkedLogicConditions(conditions, rules = []) {
    return new Set([...conditions.filter((c) => c && c.enabled).flatMap(lcLinks),
        ...rules.filter((r) => r && r.rate && r.condition >= 0).map((r) => r.condition)]);
}

/*
 * Logic conditions of the wizard, in free slots (existing: array of { enabled, activatorId,
 * operation, operandAType, operandAValue, operandBType, operandBValue, flags } by LC index),
 * none of linked (slots something refers to, linkedLogicConditions).
 *
 * Motor lock for a motor mast or retractable EDF: throttle is held at idle
 * until the mast channel has been above 1700 us for 2 s.
 *   A: mast channel > 1700
 *   B: DELAY(A, 2000 ms)                 true once A has held for 2 s (logic_condition.c:203-219)
 *   C: NOT(B)
 *   D: OVERRIDE_THROTTLE(0), active on C  clamped to throttle idle (mixer.c:752-755)
 * Limitation: the override clamps to idle, it cannot stop the motor. With
 * throttle_idle > 0 the motor turns at idle while the mast is in, unless the
 * throttle stick is low (motor stop). A real stop needs firmware.
 *
 * Triggers with fixed roles (as agreed with the radio wizard): the Modes tab sets channel
 * and thresholds of these, the wizard hangs the surface positions on them (servo rule input
 * MAX with the condition; a rule whose condition is false gets input 0, servos.c:821-823).
 * Defaults (logic_condition.c:122-164):
 *   camberSpeed:   camber channel GREATER_THAN 1666     speed position
 *   camberThermal: camber channel LOWER_THAN 1333       thermal position
 *   camberMid:     NOR(camberSpeed, camberThermal)      neutral: full span ailerons, snap flaps
 *                  (the wizard's; the Modes tab never changes it)
 *   butterfly:     butterfly channel GREATER_THAN 1666  butterfly brake (the Modes tab may turn it
 *                  into an AND of its own comparisons; the index stays)
 * Butterfly before camber: with butterfly on the camber rules rest, through helpers of the
 * wizard's own (only with both):
 *   notButterfly = NOT(butterfly); speed / thermal / mid = AND(role, notButterfly)
 * Logic conditions run in index order (logic_condition.c:1187-1188); a reference to a later
 * one is one cycle late, which does not matter for a switch.
 * RC failsafe (AUX channels hold their last value, rx.c:504-510): butterfly off, camber
 * neutral. camberSpeed, camberThermal and butterfly have the failsafe gate NOT(FLIGHT
 * IS_FAILSAFE) as activator (FAILSAFE_GATE), so it holds from Apply on: the
 * previous roles' gate (prevGate), else a new one after the other slots, in none that anything
 * refers to (referred, the wizard's own old slots included), first in the list (written before
 * the roles). It is not stored: the roles' activator names it; it is
 * never cleared (what else reads it is not known).
 *
 * Spoilers go in during RC failsafe, else pulled ones would stay out:
 *   A: FLIGHT IS_FAILSAFE EQUAL 1
 *   B: OVERRIDE RC CHANNEL(spoiler channel, 1000), active on A
 * The channel then reads as with the lever at "retracted", so the servos go to that endpoint,
 * whatever their direction, endpoints and rule weights; the spoiler rules stay as they are and no
 * rule is needed. Only while the channel does nothing else (planSpoilerSlots): the override would
 * move that too. The gate cannot switch B (it is 0 in failsafe). retract: write the two;
 * spoilerSlots: [A, B] already on the FC; B then keeps its value, else both get slots after the
 * gate, by the same rule.
 *
 * fixed: role -> index of a role condition kept from the last run (planLogicConditions): not
 * taken anew; its content stays as on the FC (it may have been changed since), written only to
 * get the gate (activator -1). A kept role on another activator (the user's) stays as it is.
 * Returns { conditions: [{ index, ...fields, role? }], roles: { camberSpeed?, camberThermal?,
 * camberMid?, butterfly? }, ruleConditions: { camberSpeed?, camberThermal?, camberMid?,
 * butterfly? } (the condition of the rules of each role, helpers where butterfly comes first),
 * keep: [index] (fixed roles and spoiler conditions already there, not to write), ungated: [index]
 * (kept roles on the user's activator, not off in failsafe), problems }.
 */
const CAMBER_SPEED_US = 1666;
const CAMBER_THERMAL_US = 1333;
const BUTTERFLY_ON_US = 1666;
const CAMBER_ROLES = ['camberSpeed', 'camberThermal', 'camberMid'];
const GATED_ROLES = ['camberSpeed', 'camberThermal', 'butterfly'];

// Roles a build needs: the camber three with any camber switch (camber flaps or flaperons)
const wantedLogicRoles = (b) => [...(hasCamberSwitch(b) ? CAMBER_ROLES : []), ...(b.butterfly ? ['butterfly'] : [])];

// Operands of a logic condition as [type, value]
const operand = {
    value: (v) => [LC.OPERAND_VALUE, v],
    channel: (channel) => [LC.OPERAND_RC_CHANNEL, channel],
    flight: (value) => [LC.OPERAND_FLIGHT, value],
    lc: (index) => [LC.OPERAND_LC, index],
};

// An enabled logic condition at slot index; a, b: operands; role: its fixed role, if any
function logicCondition(index, activatorId, operation, a, b, role) {
    const c = { index, enabled: 1, activatorId, operation, operandAType: a[0], operandAValue: a[1],
        operandBType: b[0], operandBValue: b[1], flags: 0 };
    return role ? { ...c, role } : c;
}

// The motor lock in four slots (A, B, C, D above)
function motorLockConditions([a, b, c, d], mastChannel) {
    return [
        logicCondition(a, -1, LC.OP_GREATER_THAN, operand.channel(mastChannel), operand.value(MOTOR_LOCK.THRESHOLD_US)),
        logicCondition(b, -1, LC.OP_DELAY, operand.lc(a), operand.value(MOTOR_LOCK.DELAY_MS)),
        logicCondition(c, -1, LC.OP_NOT, operand.lc(b), operand.value(0)),
        logicCondition(d, c, LC.OP_OVERRIDE_THROTTLE, operand.value(0), operand.value(0)),
    ];
}

// Operation and operands of each role condition; roles: the slot of every role
const ROLE_CONDITION = {
    camberSpeed: (b) => [LC.OP_GREATER_THAN, operand.channel(b.channels.camber), operand.value(CAMBER_SPEED_US)],
    camberThermal: (b) => [LC.OP_LOWER_THAN, operand.channel(b.channels.camber), operand.value(CAMBER_THERMAL_US)],
    camberMid: (b, roles) => [LC.OP_NOR, operand.lc(roles.camberSpeed), operand.lc(roles.camberThermal)],
    butterfly: (b) => [LC.OP_GREATER_THAN, operand.channel(b.channels.butterfly), operand.value(BUTTERFLY_ON_US)],
};

const SPOILER_RETRACTED_US = 1000;

// Condition A of the spoilers, 1 during the failsafe
const SPOILER_FAILSAFE = Object.freeze({ enabled: 1, activatorId: -1, operation: LC.OP_EQUAL, operandAType: LC.OPERAND_FLIGHT,
    operandAValue: LC.FLIGHT_IS_FAILSAFE, operandBType: LC.OPERAND_VALUE, operandBValue: 1, flags: 0 });
const isSpoilerFailsafe = (c) => sameLogicCondition(c, SPOILER_FAILSAFE) && !c.flags;
// c is A or B, as the wizard stores them
const isSpoilerCondition = (c) => isSpoilerFailsafe(c) || c.operation === LC.OP_OVERRIDE_RC_CHANNEL;

// Is c an override of that channel, switched on or not?
const overridesChannel = (c, channel) => c.operation === LC.OP_OVERRIDE_RC_CHANNEL && c.operandAType === LC.OPERAND_VALUE && c.operandAValue === channel;

// Does slot i retract the spoilers on that channel in failsafe? The value on the retracted side
// is free (the pilot may have set another one).
function retractsSpoilers(conditions, i, channel) {
    const c = conditions[i];
    return !!c && !!c.enabled && !c.flags && overridesChannel(c, channel)
        && c.operandBType === LC.OPERAND_VALUE && c.operandBValue < 1500 && isSpoilerFailsafe(conditions[c.activatorId]);
}

function wizardLogicConditions(build, existing, fixed = {}, linked = linkedLogicConditions(existing),
    { prevGate, referred = linked, retract = false, spoilerSlots } = {}) {
    const b = normalizeBuild(build);
    const camber = hasCamberSwitch(b);
    // full span / snap rules carry when 'camberMid' whenever there is a camber switch
    // (buildSurfaces switchRules), so their condition must exist then, flaperons alone included
    const mid = camber && (b.fullSpanAilerons || b.snapFlaps);
    const wantRoles = wantedLogicRoles(b);
    // butterfly before camber: one helper per camber role with rules, plus notButterfly
    const helperRoles = camber && b.butterfly ? CAMBER_ROLES.filter((r) => mid || r !== 'camberMid') : [];
    const keepRoles = wantRoles.filter((r) => fixed[r] !== undefined && r !== 'camberMid');
    // failsafe gate: for the new gated roles and the kept ones still without activator
    const toGate = wantRoles.filter((r) => GATED_ROLES.includes(r) && (fixed[r] === undefined || existing[fixed[r]].activatorId === -1));
    const newGate = toGate.length > 0 && prevGate === undefined;
    // kept roles on an activator of the user's: left alone, not off in failsafe (told on Apply)
    const ungated = keepRoles.filter((r) => GATED_ROLES.includes(r) && !toGate.includes(r)
        && !isFailsafeGate(existing[existing[fixed[r]].activatorId])).map((r) => fixed[r]);
    const needed = (b.motorLock ? MOTOR_LOCK.COUNT : 0) + wantRoles.filter((r) => fixed[r] === undefined).length
        + (helperRoles.length ? helperRoles.length + 1 : 0);
    const reserved = new Set([...Object.values(fixed), ...linked]);
    const free = [];
    existing.forEach((c, i) => { if (free.length < needed && !reserved.has(i) && isFreeLogicCondition(c)) free.push(i); });
    // a new gate and the spoilers' two after those, never in a slot anything refers to (the gate
    // is true outside failsafe)
    const extraNeeded = (newGate ? 1 : 0) + (retract && !spoilerSlots ? 2 : 0);
    const extra = [];
    existing.forEach((c, i) => {
        if (extra.length < extraNeeded && !reserved.has(i) && !referred.has(i) && !free.includes(i) && isFreeLogicCondition(c)) extra.push(i);
    });
    if (free.length < needed || extra.length < extraNeeded) {
        const problem = { code: 'NO_FREE_LOGIC_CONDITIONS', severity: 'error', needed: needed + extraNeeded, free: free.length + extra.length };
        return { conditions: [], roles: {}, ruleConditions: {}, keep: [], problems: [problem] };
    }
    const gate = newGate ? extra.shift() : prevGate;
    const conditions = b.motorLock ? motorLockConditions(free.splice(0, MOTOR_LOCK.COUNT), b.channels.mast) : [];
    const roles = {};
    wantRoles.forEach((role) => { roles[role] = fixed[role] !== undefined ? fixed[role] : free.shift(); });
    conditions.push(...wantRoles.map((role) => {
        const i = roles[role];
        if (!keepRoles.includes(role)) return logicCondition(i, toGate.includes(role) ? gate : -1, ...ROLE_CONDITION[role](b, roles), role);
        return { ...existing[i], index: i, activatorId: toGate.includes(role) ? gate : existing[i].activatorId, role };
    }));
    const ruleConditions = { ...roles };
    if (helperRoles.length) {
        const not = free.shift();
        conditions.push(logicCondition(not, -1, LC.OP_NOT, operand.lc(roles.butterfly), operand.value(0)));
        for (const role of helperRoles) {
            ruleConditions[role] = free.shift();
            conditions.push(logicCondition(ruleConditions[role], -1, LC.OP_AND, operand.lc(roles[role]), operand.lc(not)));
        }
    }
    if (!mid) delete ruleConditions.camberMid;
    if (newGate) conditions.unshift({ index: gate, ...FAILSAFE_GATE });
    const keep = keepRoles.filter((r) => !toGate.includes(r)).map((r) => roles[r]);
    if (retract) {
        const [a, i] = spoilerSlots || extra;
        const retracted = spoilerSlots ? existing[i].operandBValue : SPOILER_RETRACTED_US;
        const pair = [{ index: a, ...SPOILER_FAILSAFE },
            logicCondition(i, a, LC.OP_OVERRIDE_RC_CHANNEL, operand.value(b.channels.spoiler), operand.value(retracted))];
        conditions.push(...pair);
        keep.push(...pair.filter((c) => sameLogicCondition(existing[c.index], c)).map((c) => c.index));
    }
    return { conditions, roles, ruleConditions, keep, ungated, problems: [] };
}

const EMPTY_LOGIC_CONDITION = { enabled: 0, activatorId: -1, operation: 0, operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 };

function sameLogicCondition(a, b) {
    return !!a && !!b && !!a.enabled === !!b.enabled && a.activatorId === b.activatorId && a.operation === b.operation
        && a.operandAType === b.operandAType && a.operandAValue === b.operandAValue
        && a.operandBType === b.operandBType && a.operandBValue === b.operandBValue;
}

// The failsafe gate NOT(FLIGHT IS_FAILSAFE), 1 while there is no failsafe,
// flags included
const FAILSAFE_GATE = Object.freeze({ enabled: 1, activatorId: -1, operation: LC.OP_NOT, operandAType: LC.OPERAND_FLIGHT,
    operandAValue: LC.FLIGHT_IS_FAILSAFE, operandBType: LC.OPERAND_VALUE, operandBValue: 0, flags: 0 });
const isFailsafeGate = (c) => sameLogicCondition(c, FAILSAFE_GATE) && c.flags === 0;

/*
 * Is c (a slot on the FC) still the role condition role, in a form the wizard or the Modes tab
 * writes? roles: all role indexes { camberSpeed?, camberThermal?, camberMid?, butterfly? }.
 * Activator and flags are free (the roles hang on the failsafe gate, or on the user's activator).
 *   camberSpeed / camberThermal / butterfly: GREATER_THAN (2) or LOWER_THAN (3) of an RC
 *     channel (operand type 1) against a value (type 0)
 *   butterfly also: AND (7) of two other conditions (type 4), the Modes tab's helpers of a
 *     range in the middle (two distinct slots that are no role)
 *   camberMid: NOR (11) of exactly the camberSpeed and camberThermal roles (type 4), either order
 */
const isLcIndex = (i) => Number.isInteger(i) && i >= 0 && i < LC_COUNT;

function logicRoleMatches(role, c, roles) {
    if (!c || !c.enabled) return false;
    const roleSlots = new Set(Object.values(roles || {}));
    const compare = (c.operation === LC.OP_GREATER_THAN || c.operation === LC.OP_LOWER_THAN)
        && c.operandAType === LC.OPERAND_RC_CHANNEL && c.operandBType === LC.OPERAND_VALUE;
    if (role === 'camberSpeed' || role === 'camberThermal') return compare;
    if (role === 'butterfly') {
        return compare || (c.operation === LC.OP_AND && c.operandAType === LC.OPERAND_LC && c.operandBType === LC.OPERAND_LC
            && isLcIndex(c.operandAValue) && isLcIndex(c.operandBValue) && c.operandAValue !== c.operandBValue
            && !roleSlots.has(c.operandAValue) && !roleSlots.has(c.operandBValue));
    }
    if (role === 'camberMid') {
        const s = roles.camberSpeed;
        const t = roles.camberThermal;
        return c.operation === LC.OP_NOR && c.operandAType === LC.OPERAND_LC && c.operandBType === LC.OPERAND_LC
            && isLcIndex(s) && isLcIndex(t) && s !== t
            && ((c.operandAValue === s && c.operandBValue === t) || (c.operandAValue === t && c.operandBValue === s));
    }
    return false;
}

/*
 * Logic conditions with memory of the previous wizard run.
 * previous: { lc: the conditions the wizard wrote last time, roles: their role indexes }
 * (kept in the configurator store; an array alone is the older form without roles).
 * If they are still on the FC (role conditions: still in a role form, logicRoleMatches, since
 * the Modes tab sets channel and thresholds; all others unchanged field by field), their slots
 * are reused, the role conditions the build still wants keep their content; slots no longer
 * needed (roles the build dropped included) are free for the new conditions, and cleared when
 * none of them takes the slot. If one slot no longer matches, the whole set counts as
 * foreign: new slots, nothing cleared, so slots the user changed since are never touched.
 * The spoilers' two are looked at apart from that set (planSpoilerSlots).
 * Returns { conditions (to write), all (every condition of the wizard now, for the store),
 * roles, ruleConditions, clears, ungated, spoilerShared (planSpoilerSlots), overrides, spoilerOverrides,
 * readers, problems };
 * clears are EMPTY conditions with an index. For the page to tell, never touched: overrides, those
 * of a channel of the build that are not the wizard's (the user's, or left from a run the store
 * does not know any more; switched off ones only on the spoiler channel, where they keep the
 * wizard from writing its own); spoilerOverrides, those of them that keep the spoilers from
 * retracting in failsafe (instead of the wizard's own override, or run after it); readers, the
 * conditions that see the spoiler channel retracted in failsafe: the user's, and role conditions on his activator (not off or neutral then).
 * build: with spoilerShared from skipElements().lcBuild.
 * otherRules: servo rules of the other mixer profile, which stay. Empty slots they or a condition
 * refer to are not taken, except the wizard's own previous slots: what refers to those finds its
 * condition there again. spoilerServos: servo numbers of the spoilers, undefined = not known yet.
 */
function planLogicConditions(build, existing, previous, otherRules = [], spoilerServos = undefined) {
    const prev = Array.isArray(previous) ? { lc: previous, roles: {} } : (previous || { lc: [], roles: {} });
    const prevRoles = prev.roles || {};
    const roleSlots = new Set(Object.values(prevRoles));
    const isSpoilers = (p) => !roleSlots.has(p.index) && isSpoilerCondition(p);
    const prevLc = (prev.lc || []).filter((p) => !isSpoilers(p));
    const b = normalizeBuild(build);
    const spoilers = planSpoilerSlots(b, existing, (prev.lc || []).filter(isSpoilers), otherRules, spoilerServos);
    const roleAt = new Map(Object.entries(prevRoles).map(([role, i]) => [i, role]));
    const prevValid = prevLc.length > 0 && roleAt.size === Object.keys(prevRoles).length
        && Object.entries(prevRoles).every(([role, i]) => logicRoleMatches(role, existing[i], prevRoles))
        && prevLc.every((p) => roleAt.has(p.index) || sameLogicCondition(existing[p.index], p));
    // roles the build still wants keep their slot and content; every other previous slot is free
    const want = new Set(wantedLogicRoles(b));
    const fixed = {};
    Object.entries(prevRoles).forEach(([role, i]) => { if (want.has(role)) fixed[role] = i; });
    const keptSlots = new Set(Object.values(fixed));
    const ex = existing.map((c) => ({ ...c }));
    if (prevValid) {
        prevLc.forEach((p) => { if (!keptSlots.has(p.index)) ex[p.index] = { ...EMPTY_LOGIC_CONDITION }; });
        roleAt.forEach((role, i) => { if (!keptSlots.has(i)) ex[i] = { ...EMPTY_LOGIC_CONDITION }; });
    }
    spoilers.freed.forEach((i) => { ex[i] = { ...EMPTY_LOGIC_CONDITION }; });
    const prevSlots = new Set([...prevLc.map((p) => p.index), ...roleAt.keys()]);
    const referred = linkedLogicConditions(ex, otherRules);
    const linked = new Set(referred);
    if (prevValid) prevSlots.forEach((i) => linked.delete(i));
    const prevGate = prevValid ? [...roleAt.keys()].map((i) => existing[i].activatorId).find((a) => isFailsafeGate(existing[a])) : undefined;
    const r = wizardLogicConditions(build, ex, prevValid ? fixed : {}, linked, { prevGate, referred, retract: spoilers.retract, spoilerSlots: spoilers.slots });
    if (r.problems.length) return { conditions: [], all: [], roles: {}, ruleConditions: {}, clears: [], problems: r.problems };
    const used = new Set(r.conditions.map((c) => c.index));
    // a previous slot is cleared only when no condition of this run takes it
    const clears = [...(prevValid ? prevSlots : []), ...spoilers.freed].filter((i) => !used.has(i)).sort((a, b) => a - b)
        .map((i) => ({ index: i, ...EMPTY_LOGIC_CONDITION }));
    // kept role conditions come as the FC has them (channel and thresholds may have been changed since)
    const keep = new Set(r.keep);
    // what is left on the FC beside the wizard's; the two conditions of a butterfly range
    // are off in failsafe with the role
    const wizards = r.conditions.filter((c) => !r.ungated.includes(c.index));
    const range = wizards.filter((c) => c.role === 'butterfly').flatMap(lcLinks);
    const mine = new Set([...wizards.map((c) => c.index), ...range]);
    const others = (test) => ex.flatMap((c, i) => (!mine.has(i) && test(c) ? [i] : []));
    const { spoiler } = b.channels;
    const channels = [...Object.values(b.channels), ...b.free.map((f) => f.channel)];
    const overrides = others((c) => (c.enabled && channels.some((ch) => overridesChannel(c, ch))) || overridesChannel(c, spoiler));
    // conditions run in index order and the last override wins (logic_condition.c:438-443, :1187-1189)
    const wizardsOverride = r.conditions.find((c) => overridesChannel(c, spoiler))?.index;
    const spoilerOverrides = b.spoilers === SPOILER.NONE || spoilers.shared ? [] : overrides.filter((i) => overridesChannel(ex[i], spoiler)
        && (wizardsOverride === undefined || (ex[i].enabled && i > wizardsOverride)));
    const readers = others((c) => spoilers.retract && c.enabled && operandsOf(c).some(([type, v]) => type === LC.OPERAND_RC_CHANNEL && v === spoiler));
    // stored: every condition but the gate
    return { conditions: r.conditions.filter((c) => !keep.has(c.index)), all: r.conditions.filter((c) => !isFailsafeGate(c)),
        roles: r.roles, ruleConditions: r.ruleConditions, clears, ungated: r.ungated, spoilerShared: spoilers.shared, overrides, spoilerOverrides, readers, problems: [] };
}

// Does the other mixer profile (its rules) use the channel for anything but the spoilers? A copy of
// this profile moves the same servos with it, retracted at the same end (positive rate).
const usedInOtherProfile = (channel, rules, spoilerServos) => rules.some((r) => r.rate && inputRcChannel(r.input) === channel
    && !(spoilerServos.includes(r.target) && r.rate > 0));

/*
 * The spoilers' two conditions for this run. stored: those of the last run.
 * Returns { retract: the wizard has the two on the FC, slots: [A, B] to use again (undefined: new
 * ones), freed: the last run's slots no longer needed, shared: the channel does something else
 * too, so the spoilers do not retract }.
 * Used again: the last run's while still in their form (the retracted value may differ), also
 * when the channel moved; else a pair on the FC that retracts this channel already, so there is
 * never a second one. Any other override of this channel (the last run's B changed by the user,
 * switched off or not) is the user's: left alone, and no pair is written beside it.
 * A is freed only while nothing but B refers to it, switched off conditions included.
 */
function planSpoilerSlots(b, existing, stored, otherRules, spoilerServos) {
    const channel = b.channels.spoiler;
    const wanted = b.spoilers !== SPOILER.NONE;
    const shared = wanted && (!!b.spoilerShared || (!!spoilerServos && usedInOtherProfile(channel, otherRules, spoilerServos)));
    const a = stored.find(isSpoilerFailsafe);
    const o = stored.find((p) => p.operation === LC.OP_OVERRIDE_RC_CHANNEL);
    const ours = !!a && !!o && retractsSpoilers(existing, o.index, o.operandAValue) && existing[o.index].activatorId === a.index;
    const loose = !!a && isSpoilerFailsafe(existing[a.index]) && !otherRules.some((r) => r.rate && r.condition === a.index)
        && !existing.some((c, i) => !(ours && i === o.index) && lcLinks(c).includes(a.index));
    const freed = [...(loose ? [a.index] : []), ...(ours ? [o.index] : [])];
    const found = ours ? o.index : existing.findIndex((c, i) => retractsSpoilers(existing, i, channel));
    const there = found >= 0 && existing[found].operandAValue === channel;
    if (!wanted || shared || (!there && existing.some((c) => overridesChannel(c, channel)))) return { retract: false, freed, shared };
    if (found < 0) return { retract: true, freed, shared };
    const slots = [existing[found].activatorId, found];
    return { retract: true, slots, freed: freed.filter((i) => !slots.includes(i)), shared };
}

/*
 * For the radio wizard: which RC channels the build uses besides the sticks, what
 * they do and which side is which, so the radio's mixer and the mode switches can be laid
 * out around them. Sorted by channel.
 *   { channel, function, name?, control, high }
 *   function: camber | butterfly | spoiler | gear | mast | gimbalTilt | gimbalPan | gimbalRoll | free<n>
 *   control:  'switch3' (three positions), 'switch2' (two), 'proportional' (slider or knob)
 *   high:     what a high channel value (above 1500 us) does, in the generator's sign
 *             convention: camber 'speed' (reflex, low = thermal), butterfly 'on', spoiler / gear / mast
 *             'extended', gimbal 'up' / 'right' / 'right', free channels 'follows'
 */
const RADIO_CHANNEL = {
    camber: { control: 'switch3', high: 'speed' },
    butterfly: { control: 'switch2', high: 'on' },
    spoiler: { control: 'proportional', high: 'extended' },
    gear: { control: 'switch2', high: 'extended' },
    mast: { control: 'switch2', high: 'extended' },
    gimbalTilt: { control: 'proportional', high: 'up' },
    gimbalPan: { control: 'proportional', high: 'right' },
    gimbalRoll: { control: 'proportional', high: 'right' },
};

// only: functions to keep (skipElements().functions), default all
function radioChannelPlan(build, only) {
    const b = normalizeBuild(build);
    const out = Object.entries(b.channels).map(([key, channel]) => ({ channel, function: key, ...RADIO_CHANNEL[key] }));
    b.free.forEach((f, i) => out.push({ channel: f.channel, function: `free${i + 1}`, name: f.name || '', control: 'proportional', high: 'follows' }));
    const keep = only ? new Set(only) : null;
    return out.filter((c) => !keep || keep.has(c.function))
        .sort((x, y) => x.channel - y.channel || x.function.localeCompare(y.function));
}

// RC channel numbers (5..24) a servo mixer reads (rules of the FC, without names): for a
// mixer the wizard did not write, or written on another computer.
// With logicConditions (by index): also the RC channel a rule's condition tests (the camber
// switch, whose positions are MAX rules with a condition on that channel).
function rcChannelsInRules(rules, logicConditions) {
    const channels = new Set();
    // RC channels a condition tests, also through the conditions it refers to (AND, NOR, NOT)
    const seen = new Set();
    const fromCondition = (index) => {
        const c = logicConditions && index >= 0 ? logicConditions[index] : null;
        if (!c || !c.enabled || seen.has(index)) return;
        seen.add(index);
        for (const [type, value] of operandsOf(c)) {
            if (type === LC.OPERAND_RC_CHANNEL && value >= 5) channels.add(value);
            if (type === LC.OPERAND_LC) fromCondition(value);
        }
    };
    (rules || []).forEach((r) => {
        if (!r || !r.rate) return;
        fromCondition(r.condition);
        const channel = inputRcChannel(r.input);
        if (channel !== null) channels.add(channel);
    });
    return [...channels].sort((a, b) => a - b);
}

/*
 * Control checks for the last wizard page: stick and switch positions as
 * mixer input values (+1 = full), and per surface the expected direction.
 */
function controlChecks(generated) {
    const b = generated.build;
    const camber = b.channels.camber !== undefined ? rcChannelInput(b.channels.camber) : null;
    const ch = (key) => (b.channels[key] !== undefined ? rcChannelInput(b.channels[key]) : null);
    const list = [
        { id: 'rollRight', inputs: { [SW_INPUT.STABILIZED_ROLL]: 1, [SW_INPUT.STABILIZED_ROLL_PLUS]: 1 } },
        { id: 'rollLeft', inputs: { [SW_INPUT.STABILIZED_ROLL]: -1, [SW_INPUT.STABILIZED_ROLL_MINUS]: -1 } },
        { id: 'pitchDown', inputs: { [SW_INPUT.STABILIZED_PITCH]: 1 } },
        { id: 'yawRight', inputs: { [SW_INPUT.STABILIZED_YAW]: -1 } }, // fc_core.c:451
    ];
    if (ch('butterfly') !== null) list.push({ id: 'butterfly', inputs: { [ch('butterfly')]: 1 } });
    if (camber !== null) {
        list.push({ id: 'camberSpeed', inputs: { [camber]: 1 } });
        list.push({ id: 'camberThermal', inputs: { [camber]: -1 } });
    }
    for (const key of ['spoiler', 'gear', 'mast']) {
        if (ch(key) !== null) list.push({ id: key, inputs: { [ch(key)]: 1 } });
    }
    return list
        .map((c) => Object.assign(c, { expected: expectedDeflection(generated.surfaces, c.inputs) }))
        .filter((c) => Object.keys(c.expected).length > 0);
}

// A function with an end stop near the middle: spoilers, gear, mast (kind 'ext'), free channels
const isEndStop = (s) => s.kind === 'ext' || s.kind === 'free';

// Their servo numbers: the check page keeps their mixer share (poseTargets `scaled`)
function endStopServos(surfaces, assignment, firstServo = 1) {
    const ids = new Set(surfaces.filter(isEndStop).map((s) => s.id));
    return assignment.flatMap((a, p) => (a && ids.has(a.surface) ? [firstServo + p] : []));
}

// Per surface: sign of the mix for the given inputs (+1/-1), surfaces at rest omitted.
// A rule with a switch condition acts only in its switch position: whenSign 0 = neutral
// (input 0), +1 = high, -1 = low. Input MAX is always full (+1).
const ruleActive = (r, inputs) => {
    if (r.unlessInput !== undefined && (inputs[r.unlessInput] || 0) > 0) return false;
    if (r.whenInput === undefined) return true;
    const v = Math.sign(inputs[r.whenInput] || 0);
    return v === (r.whenSign || 0);
};
const inputValue = (input, inputs) => (input === SW_INPUT.MAX ? 1 : inputs[input] || 0);

function expectedDeflection(surfaces, inputs) {
    const out = {};
    surfaces.forEach((s) => {
        const v = s.rules.reduce((sum, r) => sum + (ruleActive(r, inputs) ? r.weight * inputValue(r.input, inputs) : 0), 0);
        if (v) out[s.id] = Math.sign(v);
    });
    return out;
}

export {
    SW_INPUT,
    SW_LIMITS,
    LC,
    LC_COUNT,
    MOTOR_LOCK,
    DIFFERENTIAL,
    TAIL,
    isFlyingWing,
    SPOILER,
    DRIVE,
    GIMBAL_SOURCE,
    normalizeBuild,
    rcChannelInput,
    buildSurfaces,
    generate,
    provisionalMixer,
    checkAssignment,
    buildMixer,
    skipElements,
    skipChoices,
    gimbalAxisChoices,
    PRIMARY_ROLES,
    endpointMemory,
    throwsMemory,
    POSITION_ROLES,
    RULE_RATE_MAX,
    isPositionRule,
    positionOutput,
    positionRate,
    differentialOf,
    controlChecks,
    endStopServos,
    isEndStop,
    expectedDeflection,
    ruleActive,
    inputValue,
    radioChannelPlan,
    rcChannelsInRules,
    AUTO_CHANNEL_START,
    wizardLogicConditions,
    planLogicConditions,
    isSpoilerCondition,
    lcLinks,
    linkedLogicConditions,
    logicRoleMatches,
    logicCondition,
    operand,
    isFreeLogicCondition,
    isPlaceholder,
    sameLogicCondition,
    EMPTY_LOGIC_CONDITION,
    isTwin,
    airplaneMotorIds,
    isPermutation,
    isMast,
    PLATFORM,
    isTiltLayout,
    isTailsitter,
    drivesFor,
    presetFor,
    presetAirframe,
    startBuild,
    motorRulesFor,
    usedMotorRules,
    planMotorRules,
    diffThrustFor,
    lostMotorRules,
    keptMotorRules,
    motorRuleProblems,
    sameMotorRule,
    motorOutputCount,
};
