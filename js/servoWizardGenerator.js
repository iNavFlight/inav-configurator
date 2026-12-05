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
    HEADTRACKER_PAN: 39,
    HEADTRACKER_TILT: 40,
    HEADTRACKER_ROLL: 41,
    RC_CH17: 42,
};

// Permanent box id of ARM (fc_msp_box.c:60)
const BOX_ARM = 0;

const SW_LIMITS = {
    MAX_SERVOS: 18,          // MAX_SUPPORTED_SERVOS, src/main/flight/servos.h:23
    MAX_RULES: 36,           // MAX_SERVO_RULES per mixer profile, servos.h:150, mixer_profile.h:35
    SBUS_PROPORTIONAL: 16,   // channels 0..15; 16 and 17 are digital (on/off), io/servo_sbus.c:93-114
    RC_CHANNEL_MIN: 5,
    RC_CHANNEL_MAX: 24,      // INPUT_RC_CH24 = 49
};

// Starting weights. Elevator butterfly compensation and the exact throws are
// tuned per model later; these only have to point the right way.
const SW_WEIGHTS = {
    FLAP_ROLL: 30,           // flaps follow the ailerons (full span ailerons)
    SNAP_FLAP: 30,           // flaps follow the elevator: stick back = flaps down (snap flaps)
    // Butterfly (crow braking) as MAX rules while its trigger is on: the same throws as the
    // earlier FEATURE FLAPS rules at flaperon_throw_offset 200 (-100 % x 200 us = -40 % x 500 us)
    FLAP_BUTTERFLY: -40,     // flaps down
    AILERON_BUTTERFLY: 0.32, // x segment factor, ailerons up
    CAMBER_SPEED: 10,        // MAX while the camber switch is high (speed): flaps a little up
    CAMBER_THERMAL: -20,     // MAX while it is low (thermal): flaps a little down
    ELEVATOR_BUTTERFLY: -4,  // placeholder, to be flown out on the real model
    VTAIL_BUTTERFLY: -2,     // placeholder, to be flown out on the real model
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
        aileronFactors: [100],          // % per segment, inboard -> outboard
        differential: DIFFERENTIAL.RULES,
        differentialRatio: 0.6,         // down throw / up throw
        flaps: 0,                       // per wing, 0..2
        butterfly: true,                // only effective with flaps
        camberFlaps: true,              // only effective with flaps
        // Flaps as ailerons (full span ailerons) and flaps with the elevator (snap flaps), only
        // effective with flaps; with a camber switch only while it is in the middle (normal)
        fullSpanAilerons: true,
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
        gimbal: { axes: 0, source: GIMBAL_SOURCE.HEADTRACKER },
        free: [],                       // [{ name, channel? }]
        channels: {},                   // spoiler, gear, mast, camber, gimbalTilt, gimbalPan, gimbalRoll
    };
}

// RC channel number (5..24) -> mixer input source, servos.h:35-38, :42-49, :69-76
function rcChannelInput(channel) {
    if (channel >= 5 && channel <= 8) {
        return SW_INPUT.RC_CH5 + channel - 5;
    }
    if (channel >= 9 && channel <= 16) {
        return SW_INPUT.RC_CH9 + channel - 9;
    }
    if (channel >= 17 && channel <= 24) {
        return SW_INPUT.RC_CH17 + channel - 17;
    }
    return null;
}

function clampInt(value, min, max, fallback) {
    const n = Number.isFinite(+value) ? Math.round(+value) : fallback;
    return Math.min(max, Math.max(min, n));
}

function oneOf(value, values, fallback) {
    return Object.values(values).includes(value) ? value : fallback;
}

// A camber switch: camber flaps, or flaperons (the ailerons as flaps)
const hasCamberSwitch = (b) => !!(b.camberFlaps || b.flaperons);

// Fill defaults, clamp ranges, hand out RC channels. Never throws.
function normalizeBuild(input) {
    const d = defaultBuild();
    const b = Object.assign({}, d, input || {});

    b.tail = oneOf(b.tail, TAIL, d.tail);
    const wing = isFlyingWing(b.tail);
    // A flying wing needs at least one elevon per side
    b.ailerons = clampInt(b.ailerons, wing ? 1 : 0, 4, d.ailerons);
    // One servo for both ailerons: one segment, not on a flying wing (elevons are one per side)
    b.singleAileron = !!b.singleAileron && !wing && b.ailerons > 0;
    if (b.singleAileron) b.ailerons = 1;
    const factors = Array.isArray(b.aileronFactors) ? b.aileronFactors : [];
    b.aileronFactors = [];
    for (let i = 0; i < b.ailerons; i++) {
        b.aileronFactors.push(clampInt(factors[i], 10, 100, 100));
    }
    b.differential = oneOf(b.differential, DIFFERENTIAL, d.differential);
    // Elevons and a single aileron servo have no differential: the elevons also carry pitch,
    // and one servo cannot move the two ailerons by different amounts.
    if (wing || b.singleAileron) b.differential = DIFFERENTIAL.NONE;
    b.differentialRatio = Math.min(1, Math.max(0, Number.isFinite(+b.differentialRatio) ? +b.differentialRatio : d.differentialRatio));
    // No flaps, butterfly or camber on a flying wing: the elevons are the only wing surfaces
    b.flaps = wing ? 0 : clampInt(b.flaps, 0, 2, d.flaps);
    b.butterfly = !!b.butterfly && b.flaps > 0;
    b.camberFlaps = !!b.camberFlaps && b.flaps > 0;
    b.flaperons = !!b.flaperons && b.ailerons > 0 && !wing && !b.singleAileron;
    b.fullSpanAilerons = !!b.fullSpanAilerons && b.flaps > 0;
    b.snapFlaps = !!b.snapFlaps && b.flaps > 0;
    delete b.camberAilerons; // former option (camber on the ailerons), replaced by full span ailerons
    b.spoilers = oneOf(b.spoilers, SPOILER, d.spoilers);
    b.drive = oneOf(b.drive, DRIVE, d.drive);
    // A flying wing has no fuselage for a retractable mast or EDF: it pushes
    if (wing && isMast(b.drive)) b.drive = DRIVE.PUSHER;
    b.gear = !!b.gear;
    b.motorLock = !!b.motorLock && isMast(b.drive);

    const g = Object.assign({}, d.gimbal, b.gimbal || {});
    g.axes = [0, 2, 3].includes(+g.axes) ? +g.axes : 0;
    g.source = oneOf(g.source, GIMBAL_SOURCE, d.gimbal.source);
    if (g.axes > 0 && g.source === GIMBAL_SOURCE.GOGGLES) g.source = d.gimbal.source;
    b.gimbal = g;

    b.free = (Array.isArray(b.free) ? b.free : [])
        .map((f) => (typeof f === 'string' ? { name: f } : Object.assign({}, f)))
        .map((f) => ({ name: String(f.name || '').trim(), channel: f.channel }));

    // Which functions need an RC channel
    const needs = [];
    if (b.spoilers !== SPOILER.NONE) needs.push('spoiler');
    if (hasCamberSwitch(b)) needs.push('camber');
    // butterfly trigger: a channel compared by a logic condition (the Modes tab may change it)
    if (b.butterfly) needs.push('butterfly');
    if (b.gear) needs.push('gear');
    if (isMast(b.drive)) needs.push('mast');
    if (b.gimbal.axes > 0) {
        for (const axis of gimbalAxes(b.gimbal)) {
            if (gimbalAxisInput(b.gimbal.source, axis) === null) needs.push(gimbalChannelKey(axis));
        }
    }

    const given = Object.assign({}, b.channels || {});
    const channels = {};
    const taken = new Set();
    for (const key of needs) {
        if (given[key] !== undefined && given[key] !== null) {
            channels[key] = +given[key];
            taken.add(+given[key]);
        }
    }
    b.free.forEach((f) => { if (f.channel !== undefined && f.channel !== null) taken.add(+f.channel); });

    let next = AUTO_CHANNEL_START;
    const nextFree = () => {
        while (taken.has(next)) next++;
        taken.add(next);
        return next;
    };
    for (const key of needs) {
        if (channels[key] === undefined) channels[key] = nextFree();
    }
    b.free.forEach((f) => {
        f.channel = (f.channel === undefined || f.channel === null) ? nextFree() : +f.channel;
    });
    b.channels = channels;
    return b;
}

function gimbalAxes(gimbal) {
    if (gimbal.axes === 3) return ['tilt', 'pan', 'roll'];
    if (gimbal.axes === 2) return gimbal.source === GIMBAL_SOURCE.STABILIZE ? ['tilt', 'roll'] : ['tilt', 'pan'];
    return [];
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

function round(v) {
    return Math.round(v);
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
    const layout = wingLayout(b);
    const surfaces = [];
    const add = (s) => surfaces.push(Object.assign({ side: null, segment: null, signVerified: true }, s));

    const wing = isFlyingWing(b.tail);
    // switch inputs of the camber and butterfly triggers (the checks set them; on the FC the
    // rules' conditions are the logic conditions of wizardLogicConditions)
    const camberInput = hasCamberSwitch(b) ? rcChannelInput(b.channels.camber) : null;
    const butterflyInput = b.butterfly ? rcChannelInput(b.channels.butterfly) : null;
    const butterflyRule = b.butterfly ? { when: 'butterfly', whenInput: butterflyInput, whenSign: 1 } : {};
    for (const side of ['L', 'R']) {
        const sg = side === 'R' ? 1 : -1; // roll right: right trailing edge up
        if (wing) {
            // Elevons, js/model.js presets 8 and 27: roll and pitch 50 % each. Pitch down
            // (stick forward) = trailing edges down on both sides.
            for (let i = 1; i <= b.ailerons; i++) {
                const f = b.aileronFactors[i - 1];
                const w = Math.max(1, round(f * SW_WEIGHTS.ELEVON));
                add({ id: `elevon${i}${side}`, role: 'elevon', kind: 'flap', side, segment: i,
                    rules: [{ input: SW_INPUT.STABILIZED_ROLL, weight: sg * w }, { input: SW_INPUT.STABILIZED_PITCH, weight: -w }],
                    avatar: { zone: 'wing', span: layout.ailerons[i - 1] }, factor: f });
            }
            if (b.spoilers === SPOILER.WING) {
                add({ id: `spoiler${side}`, role: 'spoiler', kind: 'ext', side,
                    rules: [{ input: rcChannelInput(b.channels.spoiler), weight: 100 }],
                    avatar: { zone: 'wingTop', span: layout.spoiler } });
            }
            continue;
        }
        if (b.singleAileron && side === 'L') {
            // One servo, both ailerons (js/model.js preset 29): +1 = right trailing edge up = roll right.
            // Listed first, as the left surfaces of the wing.
            const f = b.aileronFactors[0];
            const rules = [{ input: SW_INPUT.STABILIZED_ROLL, weight: f }];
            add({ id: 'aileron', role: 'aileron', kind: 'flap', side: null, segment: null, rules, both: true,
                avatar: { zone: 'wing', span: layout.ailerons[0], both: true }, factor: f });
        }
        // Full span ailerons and snap flaps: with a camber switch only while it is in neutral.
        // The camber positions are fixed offsets (input MAX) while the switch is high (speed) or
        // low (thermal), so they do not depend on the radio's end points; butterfly likewise
        // while its trigger is on, and then the camber rules rest (butterfly before camber).
        // The conditions are logic conditions with fixed roles (wizardLogicConditions); here the
        // rules carry when (the role) and, for the checks, the switch input and its position:
        // whenSign 0 neutral, +1 high, -1 low; unlessInput: rests while that input is high.
        const camberRule = (when, whenSign) => (hasCamberSwitch(b) ? Object.assign({ when, whenInput: camberInput, whenSign },
            butterflyInput !== null ? { unlessInput: butterflyInput } : {}) : {});
        const camberMid = camberRule('camberMid', 0);
        for (let i = 1; i <= b.flaps; i++) {
            const rules = [];
            if (b.fullSpanAilerons) rules.push({ input: SW_INPUT.STABILIZED_ROLL, weight: sg * SW_WEIGHTS.FLAP_ROLL, ...camberMid });
            // pitch +1 = stick forward (elevator trailing edge down): flaps up, stick back: flaps down
            if (b.snapFlaps) rules.push({ input: SW_INPUT.STABILIZED_PITCH, weight: SW_WEIGHTS.SNAP_FLAP, ...camberMid });
            if (b.butterfly) rules.push({ input: SW_INPUT.MAX, weight: SW_WEIGHTS.FLAP_BUTTERFLY, ...butterflyRule });
            if (b.camberFlaps) {
                rules.push({ input: SW_INPUT.MAX, weight: SW_WEIGHTS.CAMBER_SPEED, ...camberRule('camberSpeed', 1) });
                rules.push({ input: SW_INPUT.MAX, weight: SW_WEIGHTS.CAMBER_THERMAL, ...camberRule('camberThermal', -1) });
            }
            add({ id: `flap${i}${side}`, role: 'flap', kind: 'flap', side, segment: i, rules,
                avatar: { zone: 'wing', span: layout.flaps[i - 1] } });
        }
        for (let i = 1; i <= (b.singleAileron ? 0 : b.ailerons); i++) {
            const f = b.aileronFactors[i - 1];
            const rules = [];
            if (b.differential === DIFFERENTIAL.RULES) {
                // Up-going side gets the full throw, down-going side the reduced one.
                // ROLL_PLUS carries roll >= 0, ROLL_MINUS roll <= 0 (signed), servos.c:677-678.
                const upInput = side === 'R' ? SW_INPUT.STABILIZED_ROLL_PLUS : SW_INPUT.STABILIZED_ROLL_MINUS;
                const downInput = side === 'R' ? SW_INPUT.STABILIZED_ROLL_MINUS : SW_INPUT.STABILIZED_ROLL_PLUS;
                rules.push({ input: upInput, weight: sg * f });
                rules.push({ input: downInput, weight: sg * Math.max(1, round(f * b.differentialRatio)) });
            } else {
                rules.push({ input: SW_INPUT.STABILIZED_ROLL, weight: sg * f });
            }
            if (b.butterfly) rules.push({ input: SW_INPUT.MAX, weight: Math.max(1, round(f * SW_WEIGHTS.AILERON_BUTTERFLY)), ...butterflyRule });
            if (b.flaperons) {
                // the camber positions of the flaps, times the segment factor
                const fw = (w) => Math.sign(w) * Math.max(1, round(Math.abs(w) * f / 100));
                rules.push({ input: SW_INPUT.MAX, weight: fw(SW_WEIGHTS.CAMBER_SPEED), ...camberRule('camberSpeed', 1) });
                rules.push({ input: SW_INPUT.MAX, weight: fw(SW_WEIGHTS.CAMBER_THERMAL), ...camberRule('camberThermal', -1) });
            }
            add({ id: `aileron${i}${side}`, role: 'aileron', kind: 'flap', side, segment: i, rules,
                avatar: { zone: 'wing', span: layout.ailerons[i - 1] }, factor: f });
        }
        if (b.spoilers === SPOILER.WING) {
            add({ id: `spoiler${side}`, role: 'spoiler', kind: 'ext', side,
                rules: [{ input: rcChannelInput(b.channels.spoiler), weight: 100 }],
                avatar: { zone: 'wingTop', span: layout.spoiler } });
        }
    }
    if (b.spoilers === SPOILER.CENTER) {
        add({ id: 'spoiler', role: 'spoiler', kind: 'ext',
            rules: [{ input: rcChannelInput(b.channels.spoiler), weight: 100 }],
            avatar: { zone: 'fuselageTop' } });
    }

    if (b.tail === TAIL.VTAIL) {
        for (const side of ['L', 'R']) {
            // pitch down: both panels down; yaw right: right panel down, left up (seen from behind)
            const rules = [
                { input: SW_INPUT.STABILIZED_PITCH, weight: -50 },
                { input: SW_INPUT.STABILIZED_YAW, weight: side === 'R' ? 50 : -50 },
            ];
            if (b.butterfly) rules.push({ input: SW_INPUT.MAX, weight: SW_WEIGHTS.VTAIL_BUTTERFLY, ...butterflyRule });
            add({ id: `vtail${side}`, role: 'vtail', kind: 'flap', side, rules, avatar: { zone: 'tail' } });
        }
    } else if (!wing) {
        const rules = [{ input: SW_INPUT.STABILIZED_PITCH, weight: -100 }];
        if (b.butterfly) rules.push({ input: SW_INPUT.MAX, weight: SW_WEIGHTS.ELEVATOR_BUTTERFLY, ...butterflyRule });
        add({ id: 'elevator', role: 'elevator', kind: 'flap', rules, avatar: { zone: 'tail' } });
        // NO_RUDDER: fin without rudder (js/model.js preset 30)
        if (b.tail !== TAIL.NO_RUDDER) {
            add({ id: 'rudder', role: 'rudder', kind: 'side',
                rules: [{ input: SW_INPUT.STABILIZED_YAW, weight: -100 }], avatar: { zone: 'fin' } });
        }
    } else if (b.tail === TAIL.WING_RUDDER) {
        // Flying wing with rudder (js/model.js presets 35, 36): one servo, after the elevons
        add({ id: 'rudder', role: 'rudder', kind: 'side',
            rules: [{ input: SW_INPUT.STABILIZED_YAW, weight: -100 }], avatar: { zone: 'fin' } });
    }

    if (b.gear) {
        add({ id: 'gear', role: 'gear', kind: 'ext',
            rules: [{ input: rcChannelInput(b.channels.gear), weight: 100 }], avatar: { zone: 'fuselageBottom' } });
    }
    if (isMast(b.drive)) {
        add({ id: 'mast', role: b.drive === DRIVE.EDF ? 'edfMast' : 'motorMast', kind: 'ext',
            rules: [{ input: rcChannelInput(b.channels.mast), weight: 100 }], avatar: { zone: 'fuselageTop' } });
    }
    for (const axis of gimbalAxes(b.gimbal)) {
        const fixed = gimbalAxisInput(b.gimbal.source, axis);
        const input = fixed !== null ? fixed : rcChannelInput(b.channels[gimbalChannelKey(axis)]);
        // Direction of the attitude and head tracker inputs is not verified yet (bench).
        add({ id: `gimbal${axis}`, role: 'gimbal', kind: axis, segment: null,
            rules: [{ input, weight: 100 }], avatar: { zone: 'cockpit' }, signVerified: fixed === null });
    }
    b.free.forEach((f, i) => {
        add({ id: `free${i + 1}`, role: 'free', kind: 'free', name: f.name,
            rules: [{ input: rcChannelInput(f.channel), weight: 100 }], avatar: { zone: 'extra', index: i } });
    });

    return { build: b, surfaces };
}

/*
 * Full generation with limit check.
 * opts.servoOutputs: PWM outputs available for servos (from MSP2_INAV_OUTPUT_MAPPING),
 *                    undefined = not known yet, no output check
 * opts.sbus:         SBUS servo output allowed (servo_protocol SBUS_PWM)
 * opts.modeRanges:   used mode ranges [{ channel (RC channel 5..), permanentId, name }]
 * opts.throttleIdle: setting throttle_idle in percent, undefined = not known
 * Returns { build, surfaces, servoCount, ruleCount, outputs, problems, ok }.
 * problems: [{ code, severity: 'error'|'warning', ...details }]
 */
function generate(build, opts = {}) {
    const { build: b, surfaces } = buildSurfaces(build);
    const servoCount = surfaces.length;
    const ruleCount = surfaces.reduce((n, s) => n + s.rules.length, 0);
    const problems = [];

    // RC channels
    const used = {};
    const noteChannel = (ch, what) => {
        if (!(ch >= SW_LIMITS.RC_CHANNEL_MIN && ch <= SW_LIMITS.RC_CHANNEL_MAX) || !Number.isInteger(ch)) {
            problems.push({ code: 'CHANNEL_INVALID', severity: 'error', function: what, channel: ch });
            return;
        }
        (used[ch] = used[ch] || []).push(what);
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
    // Option channels that also switch a mode (S7). A gear switch on the ARM channel
    // would arm the motor: error. Any other mode: warning, it may be intended (e.g. FLAPERON).
    const modeSeen = {};
    (opts.modeRanges || []).forEach((m) => {
        const list = used[m.channel];
        const key = `${m.channel}/${m.permanentId}`;
        if (!list || modeSeen[key]) return;
        modeSeen[key] = true;
        const arms = m.permanentId === BOX_ARM;
        problems.push({ code: arms ? 'CHANNEL_ARMS' : 'CHANNEL_USED_BY_MODE', severity: arms ? 'error' : 'warning',
            channel: m.channel, mode: m.name, functions: list });
    });

    if (servoCount > SW_LIMITS.MAX_SERVOS) {
        problems.push({ code: 'TOO_MANY_SERVOS', severity: 'error', count: servoCount, limit: SW_LIMITS.MAX_SERVOS });
    }
    if (ruleCount > SW_LIMITS.MAX_RULES) {
        const p = { code: 'TOO_MANY_RULES', severity: 'error', count: ruleCount, limit: SW_LIMITS.MAX_RULES, suggestions: [] };
        if (b.differential === DIFFERENTIAL.RULES && b.ailerons > 0) {
            const saved = 2 * b.ailerons;
            p.suggestions.push({ code: 'USE_ENDPOINT_DIFFERENTIAL', saves: saved, fits: ruleCount - saved <= SW_LIMITS.MAX_RULES });
        }
        if (b.gimbal.axes > 0) p.suggestions.push({ code: 'GIMBAL_OFF_FC', saves: b.gimbal.axes });
        problems.push(p);
    }

    const outputs = { pwm: servoCount, sbus: 0, missing: 0 };
    if (Number.isInteger(opts.servoOutputs)) {
        outputs.pwm = Math.min(servoCount, Math.max(0, opts.servoOutputs));
        const rest = servoCount - outputs.pwm;
        if (rest > 0 && opts.sbus) {
            outputs.sbus = rest;
        } else {
            outputs.missing = rest;
        }
        if (outputs.missing > 0) {
            problems.push({ code: 'NOT_ENOUGH_OUTPUTS', severity: 'error', missing: outputs.missing, sbusPossible: !opts.sbus });
        }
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

function presetFor(build) {
    const b = normalizeBuild(build);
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
 * saved: the build last written to this FC; it comes back when the preset is picked
 * again (e.g. after a look at another preset in the same session).
 * A preset without an airframe (other platform, -1) leaves the build alone.
 */
function startBuild(build, presetId, saved) {
    const airframe = presetAirframe(presetId);
    if (!airframe) return normalizeBuild(build);
    if (build && presetFor(build) === Number(presetId)) return normalizeBuild(build);
    if (saved && presetFor(saved) === Number(presetId)) return normalizeBuild(saved);
    const b = normalizeBuild(build);
    const driveFits = drivesFor(airframe).includes(b.drive);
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
 * Motor 1 has the positive yaw weight (as the presets; the 3D model puts it on the left wing).
 */
const TWIN_YAW = { WING: 0.1, PLANE: 0.3 };

function motorRulesFor(build) {
    const b = normalizeBuild(build);
    if (b.drive === DRIVE.NONE) return null;
    if (isTwin(b.drive)) {
        const y = isFlyingWing(b.tail) ? TWIN_YAW.WING : TWIN_YAW.PLANE;
        return [{ throttle: 1, roll: 0, pitch: 0, yaw: y }, { throttle: 1, roll: 0, pitch: 0, yaw: -y }];
    }
    return [{ throttle: 1, roll: 0, pitch: 0, yaw: 0 }];
}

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
 * one motor for a one-motor build, two motors with yaw +/- (motor 1 positive) for TWIN.
 * Returns { rules: motor rules after the run, write: the wizard writes them,
 *           slots: motor rule slots it writes (0..slots-1; unused ones get throttle 0) }.
 */
function planMotorRules(build, current) {
    const now = usedMotorRules(current);
    const want = motorRulesFor(build);
    const keep = (rules) => ({ rules, write: false, slots: 0 });
    if (!want) return keep(now);
    if (want.length === 1 && now.length === 1) return keep(now);
    if (want.length === 2 && now.length === 2 && now[0].yaw > 0 && now[1].yaw < 0) return keep(now);
    return { rules: want, write: true, slots: Math.max(now.length, want.length) };
}

/*
 * Motor outputs at boot: the firmware counts motor slots used in any mixer profile, from
 * slot 0 up to the first unused one (mixer.c computeMotorCount); servo outputs follow
 * after them (pwm_mapping.c). other: motor rules of the other mixer profile.
 */
function motorOutputCount(rules, other = []) {
    return Math.max(usedMotorRules(rules).length, usedMotorRules(other).length);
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
        (seen[a.surface] = seen[a.surface] || []).push(pos);
    });
    Object.entries(seen).forEach(([id, positions]) => {
        if (positions.length > 1) problems.push({ code: 'DUPLICATE_SURFACE', severity: 'error', surface: id, positions });
    });
    // A servo where "nothing moved" always leaves a surface missing: there are as many
    // servos as surfaces, so no separate check for unused outputs.
    surfaces.forEach((s) => {
        if (!seen[s.id]) problems.push({ code: 'SURFACE_MISSING', severity: 'error', surface: s.id });
    });
    return problems;
}

/*
 * Endpoints the wizard wrote, by servo number, with the limits they were made from.
 * Kept with the result of an applied run so the next run starts from the same limits.
 */
function endpointMemory(servos) {
    const out = {};
    servos.forEach((s) => {
        out[s.index] = { written: { min: s.min, max: s.max, middle: s.middle }, source: { ...s.source } };
    });
    return out;
}

/*
 * Final mixer from a complete identification.
 * opts.firstServo:   number of the first servo (default 1)
 * opts.servoConfig:  current servo config by servo number { min, max, middle }
 *                    (default 1000/2000/1500)
 * opts.previous:     endpointMemory() of the last applied run, or null
 * opts.conditions:   logic condition index per rule condition, { camberMid, camberSpeed,
 *                    camberThermal } (planLogicConditions)
 * Returns { rules: [{ target, input, rate, speed, condition, whenInput?, whenSign? }],
 *           servos: [{ index, min, max, middle, rate, source: { min, max } }], problems }.
 * Nothing is returned if the identification has errors.
 */
function buildMixer(generated, assignment, opts = {}) {
    const firstServo = opts.firstServo ?? 1;
    const problems = checkAssignment(generated.surfaces, assignment);
    if (problems.some((p) => p.severity === 'error')) {
        return { rules: [], servos: [], problems };
    }
    const byId = Object.fromEntries(generated.surfaces.map((s) => [s.id, s]));
    const b = generated.build;
    const rules = [];
    const servos = [];
    assignment.forEach((a, pos) => {
        const index = firstServo + pos;
        const cfg = Object.assign({ min: 1000, max: 2000, middle: 1500 }, (opts.servoConfig || {})[index] || {});
        const s = byId[a.surface];
        // condition: the logic condition of a rule that only acts in a switch position
        // (opts.conditions[when], -1 = always); whenInput: the input outside whose middle it rests
        s.rules.forEach((r) => rules.push(Object.assign({ target: index, input: r.input, rate: r.weight, speed: 0,
            condition: r.when ? (opts.conditions || {})[r.when] ?? -1 : -1 },
            r.when ? { whenInput: r.whenInput, whenSign: r.whenSign } : {}, r.unlessInput !== undefined ? { unlessInput: r.unlessInput } : {})));
        // Endpoints still exactly as the last run wrote them: start from that run's limits,
        // so a second run neither shrinks the throw again nor widens it beyond them.
        // Only ailerons get new endpoints, every other servo keeps its own.
        const prev = (opts.previous || {})[index];
        const own = s.role === 'aileron' && prev && prev.written.min === cfg.min && prev.written.max === cfg.max
            && prev.written.middle === cfg.middle;
        const source = own ? { min: prev.source.min, max: prev.source.max } : { min: cfg.min, max: cfg.max };
        let { min, max } = source;
        if (s.role === 'aileron') {
            // Ailerons start symmetric, with the smaller side: never beyond the user's limits.
            const span = Math.max(0, Math.min(cfg.middle - source.min, source.max - cfg.middle));
            min = cfg.middle - span;
            max = cfg.middle + span;
            if (b.differential === DIFFERENTIAL.ENDPOINTS) {
                // Output above middle moves the surface in the measured direction.
                // Up is the full throw, down is reduced by the differential ratio (servos.c:155-156).
                if (a.measured === 1) {
                    min = round(cfg.middle - span * b.differentialRatio);
                } else {
                    max = round(cfg.middle + span * b.differentialRatio);
                }
            }
        }
        servos.push({ index, min, max, middle: cfg.middle, rate: 100 * a.measured, source });
    });
    return { rules, servos, problems };
}

// Logic condition operations and operand types, src/main/programming/logic_condition.h:34-81, :100-108
const LC = {
    OP_GREATER_THAN: 2,
    OP_LOWER_THAN: 3,
    OP_LOW: 4,                  // operand A < 1333 (logic_condition.c:130-132)
    OP_MID: 5,                  // operand A 1333..1666 (logic_condition.c:134-136)
    OP_HIGH: 6,                 // operand A > 1666 (logic_condition.c:138-140)
    OP_AND: 7,
    OP_NOR: 11,
    OP_NOT: 12,
    OP_OVERRIDE_THROTTLE: 29,
    OP_DELAY: 48,
    OPERAND_VALUE: 0,
    OPERAND_RC_CHANNEL: 1,      // 1-based channel number, logic_condition.c:1117-1121
    OPERAND_LC: 4,
};

const MOTOR_LOCK = { THRESHOLD_US: 1700, DELAY_MS: 2000, COUNT: 4 };

function isFreeLogicCondition(c) {
    return !c.enabled && !c.operation && !c.operandAValue && !c.operandBValue;
}

/*
 * Logic conditions of the wizard, in free slots (existing: array of { enabled, activatorId,
 * operation, operandAType, operandAValue, operandBType, operandBValue, flags } by LC index).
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
 *   butterfly:     butterfly channel GREATER_THAN 1666  crow braking (the Modes tab may turn it
 *                  into an AND of its own comparisons; the index stays)
 * Butterfly before camber: with butterfly on the camber rules rest, through helpers of the
 * wizard's own (only with both):
 *   notButterfly = NOT(butterfly); speed / thermal / mid = AND(role, notButterfly)
 * Logic conditions run in index order (logic_condition.c:1187-1188); a reference to a later
 * one is one cycle late, which does not matter for a switch.
 *
 * fixed: role -> index of a role condition kept from the last run (planLogicConditions):
 * not taken anew and not written (the Modes tab may have set it).
 * Returns { conditions: [{ index, ...fields, role? }], roles: { camberSpeed?, camberThermal?,
 * camberMid?, butterfly? }, ruleConditions: { camberSpeed?, camberThermal?, camberMid?,
 * butterfly? } (the condition of the rules of each role, helpers where butterfly comes first),
 * keep: [index] (fixed roles, not to write), problems }.
 */
const CAMBER_SPEED_US = 1666;
const CAMBER_THERMAL_US = 1333;
const BUTTERFLY_ON_US = 1666;
const LC_ROLES = ['camberSpeed', 'camberThermal', 'camberMid', 'butterfly'];

// Roles a build needs: the camber three with any camber switch (camber flaps or flaperons)
const wantedLogicRoles = (b) => [...(hasCamberSwitch(b) ? ['camberSpeed', 'camberThermal', 'camberMid'] : []),
    ...(b.butterfly ? ['butterfly'] : [])];

function wizardLogicConditions(build, existing, fixed = {}) {
    const b = normalizeBuild(build);
    const camber = hasCamberSwitch(b);
    // full span / snap rules carry when 'camberMid' whenever there is a camber switch
    // (buildSurfaces camberRule), so their condition must exist then, flaperons alone included
    const mid = camber && (b.fullSpanAilerons || b.snapFlaps);
    const wantRoles = wantedLogicRoles(b);
    const helpers = camber && b.butterfly ? ['notButterfly', 'speed', 'thermal', ...(mid ? ['mid'] : [])] : [];
    const keepRoles = wantRoles.filter((r) => fixed[r] !== undefined && r !== 'camberMid');
    const needed = (b.motorLock ? MOTOR_LOCK.COUNT : 0) + wantRoles.length - keepRoles.length + helpers.length
        - (fixed.camberMid !== undefined && wantRoles.includes('camberMid') ? 1 : 0);
    const reserved = new Set(Object.values(fixed));
    const free = [];
    existing.forEach((c, i) => { if (free.length < needed && !reserved.has(i) && isFreeLogicCondition(c)) free.push(i); });
    if (free.length < needed) {
        return { conditions: [], roles: {}, ruleConditions: {}, keep: [], problems: [{ code: 'NO_FREE_LOGIC_CONDITIONS', severity: 'error', needed, free: free.length }] };
    }
    const lc = (index, activatorId, operation, aType, aValue, bType, bValue, role) => Object.assign(
        { index, enabled: 1, activatorId, operation, operandAType: aType, operandAValue: aValue, operandBType: bType, operandBValue: bValue, flags: 0 },
        role ? { role } : {});
    const conditions = [];
    const roles = {};
    const take = (role) => (fixed[role] !== undefined ? fixed[role] : free.shift());
    if (b.motorLock) {
        const [a, bIdx, c, d] = free.splice(0, MOTOR_LOCK.COUNT);
        conditions.push(
            lc(a, -1, LC.OP_GREATER_THAN, LC.OPERAND_RC_CHANNEL, b.channels.mast, LC.OPERAND_VALUE, MOTOR_LOCK.THRESHOLD_US),
            lc(bIdx, -1, LC.OP_DELAY, LC.OPERAND_LC, a, LC.OPERAND_VALUE, MOTOR_LOCK.DELAY_MS),
            lc(c, -1, LC.OP_NOT, LC.OPERAND_LC, bIdx, LC.OPERAND_VALUE, 0),
            lc(d, c, LC.OP_OVERRIDE_THROTTLE, LC.OPERAND_VALUE, 0, LC.OPERAND_VALUE, 0),
        );
    }
    if (camber) {
        roles.camberSpeed = take('camberSpeed');
        roles.camberThermal = take('camberThermal');
        roles.camberMid = take('camberMid');
        conditions.push(lc(roles.camberSpeed, -1, LC.OP_GREATER_THAN, LC.OPERAND_RC_CHANNEL, b.channels.camber, LC.OPERAND_VALUE, CAMBER_SPEED_US, 'camberSpeed'));
        conditions.push(lc(roles.camberThermal, -1, LC.OP_LOWER_THAN, LC.OPERAND_RC_CHANNEL, b.channels.camber, LC.OPERAND_VALUE, CAMBER_THERMAL_US, 'camberThermal'));
        conditions.push(lc(roles.camberMid, -1, LC.OP_NOR, LC.OPERAND_LC, roles.camberSpeed, LC.OPERAND_LC, roles.camberThermal, 'camberMid'));
    }
    if (b.butterfly) {
        roles.butterfly = take('butterfly');
        conditions.push(lc(roles.butterfly, -1, LC.OP_GREATER_THAN, LC.OPERAND_RC_CHANNEL, b.channels.butterfly, LC.OPERAND_VALUE, BUTTERFLY_ON_US, 'butterfly'));
    }
    const ruleConditions = { ...roles };
    if (helpers.length) {
        const not = free.shift();
        conditions.push(lc(not, -1, LC.OP_NOT, LC.OPERAND_LC, roles.butterfly, LC.OPERAND_VALUE, 0));
        for (const [role, key] of [['camberSpeed', 'speed'], ['camberThermal', 'thermal'], ['camberMid', 'mid']]) {
            if (!helpers.includes(key)) continue;
            const i = free.shift();
            conditions.push(lc(i, -1, LC.OP_AND, LC.OPERAND_LC, roles[role], LC.OPERAND_LC, not));
            ruleConditions[role] = i;
        }
    }
    if (!mid) delete ruleConditions.camberMid;
    return { conditions, roles, ruleConditions, keep: keepRoles.map((r) => roles[r]), problems: [] };
}

const EMPTY_LOGIC_CONDITION = { enabled: 0, activatorId: -1, operation: 0, operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 };

function sameLogicCondition(a, b) {
    return !!a && !!b && !!a.enabled === !!b.enabled && a.activatorId === b.activatorId && a.operation === b.operation
        && a.operandAType === b.operandAType && a.operandAValue === b.operandAValue
        && a.operandBType === b.operandBType && a.operandBValue === b.operandBValue;
}

/*
 * Is c (a slot on the FC) still the role condition role, in a form the wizard or the Modes tab
 * writes? roles: all role indexes { camberSpeed?, camberThermal?, camberMid?, butterfly? }.
 * Activator and flags are free (the Modes tab may gate the roles on NOT(FLIGHT IS_FAILSAFE)).
 *   camberSpeed / camberThermal / butterfly: GREATER_THAN (2) or LOWER_THAN (3) of an RC
 *     channel (operand type 1) against a value (type 0)
 *   butterfly also: AND (7) of two other conditions (type 4), the Modes tab's helpers of a
 *     range in the middle (two distinct slots that are no role)
 *   camberMid: NOR (11) of exactly the camberSpeed and camberThermal roles (type 4), either order
 */
const isLcIndex = (i) => Number.isInteger(i) && i >= 0 && i < 64; // MAX_LOGIC_CONDITIONS, logic_condition.h:29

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
 * Returns { conditions (to write), all (every condition of the wizard now, for the store),
 * roles, ruleConditions, clears, problems }; clears are EMPTY conditions with an index.
 */
function planLogicConditions(build, existing, previous) {
    const prev = Array.isArray(previous) ? { lc: previous, roles: {} } : (previous || { lc: [], roles: {} });
    const prevLc = prev.lc || [];
    const prevRoles = prev.roles || {};
    const roleAt = new Map(Object.entries(prevRoles).map(([role, i]) => [i, role]));
    const prevValid = prevLc.length > 0 && roleAt.size === Object.keys(prevRoles).length
        && Object.entries(prevRoles).every(([role, i]) => logicRoleMatches(role, existing[i], prevRoles))
        && prevLc.every((p) => roleAt.has(p.index) || sameLogicCondition(existing[p.index], p));
    // roles the build still wants keep their slot and content; every other previous slot is free
    const want = new Set(wantedLogicRoles(normalizeBuild(build)));
    const fixed = {};
    Object.entries(prevRoles).forEach(([role, i]) => { if (want.has(role)) fixed[role] = i; });
    const keptSlots = new Set(Object.values(fixed));
    const ex = existing.map((c) => ({ ...c }));
    if (prevValid) {
        prevLc.forEach((p) => { if (!keptSlots.has(p.index)) ex[p.index] = { ...EMPTY_LOGIC_CONDITION }; });
        roleAt.forEach((role, i) => { if (!keptSlots.has(i)) ex[i] = { ...EMPTY_LOGIC_CONDITION }; });
    }
    const r = wizardLogicConditions(build, ex, prevValid ? fixed : {});
    if (r.problems.length) return { conditions: [], all: [], roles: {}, ruleConditions: {}, clears: [], problems: r.problems };
    const used = new Set(r.conditions.map((c) => c.index));
    // a previous slot is cleared only when no condition of this run takes it
    const prevSlots = new Set([...prevLc.map((p) => p.index), ...roleAt.keys()]);
    const clears = prevValid
        ? [...prevSlots].filter((i) => !used.has(i)).sort((a, b) => a - b).map((i) => ({ index: i, ...EMPTY_LOGIC_CONDITION }))
        : [];
    // kept role conditions stay as the FC has them (the Modes tab's channel and thresholds)
    const keep = new Set(r.keep);
    const all = r.conditions.map((c) => (keep.has(c.index) ? { ...existing[c.index], index: c.index, role: c.role } : c));
    return { conditions: r.conditions.filter((c) => !keep.has(c.index)), all, roles: r.roles, ruleConditions: r.ruleConditions,
        clears, problems: [] };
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

function radioChannelPlan(build) {
    const b = normalizeBuild(build);
    const out = Object.entries(b.channels).map(([key, channel]) => ({ channel, function: key, ...RADIO_CHANNEL[key] }));
    b.free.forEach((f, i) => out.push({ channel: f.channel, function: `free${i + 1}`, name: f.name || '', control: 'proportional', high: 'follows' }));
    return out.sort((x, y) => x.channel - y.channel || x.function.localeCompare(y.function));
}

// RC channel numbers (5..24) a servo mixer reads (rules of the FC, without names): for a
// mixer the wizard did not write, or written on another computer. Inverse of rcChannelInput.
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
        for (const [type, value] of [[c.operandAType, c.operandAValue], [c.operandBType, c.operandBValue]]) {
            if (type === LC.OPERAND_RC_CHANNEL && value >= 5) channels.add(value);
            if (type === LC.OPERAND_LC) fromCondition(value);
        }
    };
    (rules || []).forEach((r) => {
        if (!r || !r.rate) return;
        fromCondition(r.condition);
        const i = r.input;
        if (i >= SW_INPUT.RC_CH5 && i < SW_INPUT.RC_CH5 + 4) channels.add(5 + i - SW_INPUT.RC_CH5);
        else if (i >= SW_INPUT.RC_CH9 && i < SW_INPUT.RC_CH9 + 8) channels.add(9 + i - SW_INPUT.RC_CH9);
        else if (i >= SW_INPUT.RC_CH17 && i < SW_INPUT.RC_CH17 + 8) channels.add(17 + i - SW_INPUT.RC_CH17);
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
    SW_WEIGHTS,
    LC,
    MOTOR_LOCK,
    DIFFERENTIAL,
    TAIL,
    isFlyingWing,
    SPOILER,
    DRIVE,
    GIMBAL_SOURCE,
    defaultBuild,
    normalizeBuild,
    rcChannelInput,
    buildSurfaces,
    generate,
    provisionalMixer,
    checkAssignment,
    buildMixer,
    endpointMemory,
    controlChecks,
    expectedDeflection,
    radioChannelPlan,
    rcChannelsInRules,
    AUTO_CHANNEL_START,
    wizardLogicConditions,
    planLogicConditions,
    logicRoleMatches,
    sameLogicCondition,
    LC_ROLES,
    EMPTY_LOGIC_CONDITION,
    PRESET,
    TWIN_YAW,
    isTwin,
    isMast,
    drivesFor,
    presetFor,
    presetAirframe,
    startBuild,
    motorRulesFor,
    usedMotorRules,
    planMotorRules,
    motorOutputCount,
};
