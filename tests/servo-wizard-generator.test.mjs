#!/usr/bin/env node
/**
 * Tests for the servo wizard generator (js/servoWizardGenerator.js).
 *
 * The generator turns a fixed-wing build description into servo mixer rules.
 * Directions follow the sign convention measured in SITL:
 *   STABILIZED_ROLL > 0 = roll right, STABILIZED_PITCH > 0 = pitch down,
 *   STABILIZED_YAW < 0 = yaw right (rcCommand[YAW] is negated, fc_core.c:451).
 * The wizard identifies each servo by driving it and asking the user which
 * surface moved and in which direction; these tests simulate that with
 * arbitrary wiring and servo orientation.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    SW_INPUT, SW_LIMITS, DIFFERENTIAL, TAIL, SPOILER, DRIVE, GIMBAL_SOURCE,
    normalizeBuild, rcChannelInput, buildSurfaces, generate, provisionalMixer,
    checkAssignment, buildMixer, controlChecks, expectedDeflection,
    motorLockConditions, LC, MOTOR_LOCK, planMotorLock,
} from '../js/servoWizardGenerator.js';

// Example: 5 m Ventus 3. Per wing 3 aileron segments, 1 flap, 1 spoiler,
// T-tail, retractable EDF, retractable gear, gimbal off the FC.
const VENTUS = {
    ailerons: 3, aileronFactors: [60, 80, 100], differential: DIFFERENTIAL.RULES,
    flaps: 1, butterfly: true, camberFlaps: true, camberAilerons: false,
    spoilers: SPOILER.WING, tail: TAIL.CONVENTIONAL, drive: DRIVE.EDF, gear: true,
    gimbal: { axes: 0 }, free: [],
};

// Deterministic pseudo random generator for wiring simulations
function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}

// Random physical wiring: servo position -> surface, and the physical
// direction the surface moves for a raw output above middle.
function randomWiring(surfaces, rand) {
    const order = surfaces.map((s) => s.id);
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    return order.map((id) => ({ surface: id, dir: rand() < 0.5 ? 1 : -1 }));
}

// What the real model does for the given inputs with the mixer the wizard wrote.
function physicalResponse(mixer, truth, inputs) {
    const out = {};
    truth.forEach((t, pos) => {
        const servo = mixer.servos[pos];
        const mix = mixer.rules
            .filter((r) => r.target === servo.index)
            .reduce((sum, r) => sum + r.rate * (inputs[r.input] || 0), 0);
        const value = (servo.rate / 100) * mix; // servos.c: rate * mix, then + middle
        if (value) out[t.surface] = Math.sign(value) * t.dir;
    });
    return out;
}

describe('input numbers match the firmware (servos.h:27-86)', () => {
    test('fixed inputs', () => {
        assert.equal(SW_INPUT.STABILIZED_ROLL, 0);
        assert.equal(SW_INPUT.STABILIZED_PITCH, 1);
        assert.equal(SW_INPUT.STABILIZED_YAW, 2);
        assert.equal(SW_INPUT.FEATURE_FLAPS, 14);
        assert.equal(SW_INPUT.STABILIZED_ROLL_PLUS, 23);
        assert.equal(SW_INPUT.STABILIZED_ROLL_MINUS, 24);
        assert.equal(SW_INPUT.HEADTRACKER_PAN, 39);
    });

    test('RC channels 5..24', () => {
        assert.equal(rcChannelInput(5), 8);
        assert.equal(rcChannelInput(8), 11);
        assert.equal(rcChannelInput(9), 15);
        assert.equal(rcChannelInput(16), 22);
        assert.equal(rcChannelInput(17), 42);
        assert.equal(rcChannelInput(24), 49);
        assert.equal(rcChannelInput(4), null);
        assert.equal(rcChannelInput(25), null);
    });
});

describe('Ventus 3 example', () => {
    test('14 servos, 31 rules, 12 PWM + 2 SBUS', () => {
        const g = generate(VENTUS, { servoOutputs: 12, sbus: true });
        assert.equal(g.servoCount, 14);
        assert.equal(g.ruleCount, 31);
        assert.deepEqual(g.outputs, { pwm: 12, sbus: 2, missing: 0 });
        assert.equal(g.ok, true, JSON.stringify(g.problems));
    });

    test('without SBUS: 2 outputs missing, reported as error', () => {
        const g = generate(VENTUS, { servoOutputs: 12, sbus: false });
        assert.equal(g.ok, false);
        const p = g.problems.find((x) => x.code === 'NOT_ENOUGH_OUTPUTS');
        assert.equal(p.missing, 2);
        assert.equal(p.sbusPossible, true);
    });

    test('camber on the ailerons: 37 rules, over the limit, endpoint differential suggested and fits', () => {
        const g = generate({ ...VENTUS, camberAilerons: true });
        assert.equal(g.ruleCount, 37);
        assert.equal(g.ok, false);
        const p = g.problems.find((x) => x.code === 'TOO_MANY_RULES');
        assert.equal(p.limit, SW_LIMITS.MAX_RULES);
        const s = p.suggestions.find((x) => x.code === 'USE_ENDPOINT_DIFFERENTIAL');
        assert.equal(s.fits, true);
        const g2 = generate({ ...VENTUS, camberAilerons: true, differential: DIFFERENTIAL.ENDPOINTS });
        assert.equal(g2.ruleCount, 31);
        assert.equal(g2.ok, true);
    });

    test('plus 3-axis gimbal and 2 free channels: 19 servos, too many', () => {
        const g = generate({ ...VENTUS, gimbal: { axes: 3, source: GIMBAL_SOURCE.HEADTRACKER }, free: ['Licht', 'Pilot'] });
        assert.equal(g.servoCount, 19);
        assert.ok(g.problems.some((x) => x.code === 'TOO_MANY_SERVOS'));
        assert.equal(g.ok, false);
    });

    test('RC channels handed out from CH6, CH5 left for arming, no duplicates', () => {
        const b = normalizeBuild(VENTUS);
        const chans = Object.values(b.channels);
        assert.ok(chans.every((c) => c >= 6));
        assert.equal(new Set(chans).size, chans.length);
    });
});

describe('the four glider types', () => {
    test('2-flap wing, conventional tail, pure glider: 4 servos', () => {
        const g = generate({ ailerons: 1, flaps: 0, tail: TAIL.CONVENTIONAL, drive: DRIVE.NONE });
        assert.deepEqual(g.surfaces.map((s) => s.id), ['aileron1L', 'aileron1R', 'elevator', 'rudder']);
        assert.equal(g.ruleCount, 6);
        assert.equal(g.ok, true);
    });

    test('V-tail: two panels, no elevator or rudder', () => {
        const g = generate({ ailerons: 1, tail: TAIL.VTAIL });
        const ids = g.surfaces.map((s) => s.id);
        assert.ok(ids.includes('vtailL') && ids.includes('vtailR'));
        assert.ok(!ids.includes('elevator') && !ids.includes('rudder'));
    });

    test('4-flap wing with butterfly: flaps and ailerons get the butterfly rule', () => {
        const g = generate({ ailerons: 1, flaps: 1, butterfly: true });
        const ids = g.surfaces.filter((s) => s.rules.some((r) => r.input === SW_INPUT.FEATURE_FLAPS)).map((s) => s.id);
        assert.deepEqual(ids.sort(), ['aileron1L', 'aileron1R', 'elevator', 'flap1L', 'flap1R']);
    });

    test('butterfly and camber are dropped without flaps', () => {
        const b = normalizeBuild({ flaps: 0, butterfly: true, camberFlaps: true });
        assert.equal(b.butterfly, false);
        assert.equal(b.camberFlaps, false);
        assert.equal(b.channels.camber, undefined);
    });
});

describe('directions (W0 sign table)', () => {
    const g = generate({ ...VENTUS });
    const checks = Object.fromEntries(controlChecks(g).map((c) => [c.id, c.expected]));
    const UP = 1, DOWN = -1, RIGHT = 1, OUT = 1;

    test('roll right: right ailerons and flap up, left down', () => {
        for (const id of ['aileron1R', 'aileron2R', 'aileron3R', 'flap1R']) assert.equal(checks.rollRight[id], UP, id);
        for (const id of ['aileron1L', 'aileron2L', 'aileron3L', 'flap1L']) assert.equal(checks.rollRight[id], DOWN, id);
        assert.equal(checks.rollRight.elevator, undefined);
    });

    test('roll left: mirror image', () => {
        assert.equal(checks.rollLeft.aileron1L, UP);
        assert.equal(checks.rollLeft.aileron1R, DOWN);
    });

    test('pitch down: elevator down', () => {
        assert.deepEqual(checks.pitchDown, { elevator: DOWN });
    });

    test('yaw right: rudder right', () => {
        assert.deepEqual(checks.yawRight, { rudder: RIGHT });
    });

    test('butterfly: ailerons up, flaps down', () => {
        assert.equal(checks.butterfly.aileron3L, UP);
        assert.equal(checks.butterfly.flap1R, DOWN);
    });

    test('camber switch high = speed = flaps slightly up, low = thermal = down', () => {
        assert.deepEqual(checks.camberSpeed, { flap1L: UP, flap1R: UP });
        assert.deepEqual(checks.camberThermal, { flap1L: DOWN, flap1R: DOWN });
    });

    test('camber on the ailerons follows the flaps', () => {
        const c = Object.fromEntries(controlChecks(generate({ ...VENTUS, camberAilerons: true })).map((x) => [x.id, x.expected]));
        assert.equal(c.camberSpeed.aileron2L, UP);
        assert.equal(c.camberThermal.aileron2R, DOWN);
    });

    test('spoilers, gear and mast extend', () => {
        assert.deepEqual(checks.spoiler, { spoilerL: OUT, spoilerR: OUT });
        assert.deepEqual(checks.gear, { gear: OUT });
        assert.deepEqual(checks.mast, { mast: OUT });
    });

    test('V-tail: pitch down both panels down; yaw right right panel down, left up', () => {
        const v = Object.fromEntries(controlChecks(generate({ ailerons: 1, tail: TAIL.VTAIL })).map((x) => [x.id, x.expected]));
        assert.deepEqual(v.pitchDown, { vtailL: DOWN, vtailR: DOWN });
        assert.deepEqual(v.yawRight, { vtailL: UP, vtailR: DOWN });
    });
});

describe('aileron differential', () => {
    const mix = (surfaces, id, inputs) => surfaces.find((s) => s.id === id).rules
        .reduce((sum, r) => sum + r.weight * (inputs[r.input] || 0), 0);
    const ROLL_R = { [SW_INPUT.STABILIZED_ROLL]: 1, [SW_INPUT.STABILIZED_ROLL_PLUS]: 1 };
    const ROLL_L = { [SW_INPUT.STABILIZED_ROLL]: -1, [SW_INPUT.STABILIZED_ROLL_MINUS]: -1 };

    test('via rules: the up-going aileron gets the full throw, the down-going one 60 %', () => {
        const { surfaces } = buildSurfaces({ ailerons: 1, aileronFactors: [100], differential: DIFFERENTIAL.RULES });
        assert.equal(mix(surfaces, 'aileron1R', ROLL_R), 100);
        assert.equal(mix(surfaces, 'aileron1L', ROLL_R), -60);
        assert.equal(mix(surfaces, 'aileron1L', ROLL_L), 100);
        assert.equal(mix(surfaces, 'aileron1R', ROLL_L), -60);
    });

    test('segment factors scale the throw', () => {
        const { surfaces } = buildSurfaces({ ailerons: 3, aileronFactors: [60, 80, 100] });
        assert.equal(mix(surfaces, 'aileron1R', ROLL_R), 60);
        assert.equal(mix(surfaces, 'aileron2R', ROLL_R), 80);
        assert.equal(mix(surfaces, 'aileron3R', ROLL_R), 100);
    });

    test('via endpoints: the down side of the servo is shortened, depending on servo orientation', () => {
        const g = generate({ ailerons: 1, differential: DIFFERENTIAL.ENDPOINTS, tail: TAIL.CONVENTIONAL });
        assert.equal(g.surfaces.find((s) => s.id === 'aileron1R').rules.length, 1);
        // aileron1L normal, aileron1R reversed
        const m = buildMixer(g, [
            { surface: 'aileron1L', measured: 1 }, { surface: 'aileron1R', measured: -1 },
            { surface: 'elevator', measured: 1 }, { surface: 'rudder', measured: 1 },
        ]);
        assert.deepEqual(m.servos[0], { index: 1, min: 1200, max: 2000, middle: 1500, rate: 100 });
        assert.deepEqual(m.servos[1], { index: 2, min: 1000, max: 1800, middle: 1500, rate: -100 });
        assert.deepEqual(m.servos[2], { index: 3, min: 1000, max: 2000, middle: 1500, rate: 100 });
    });
});

describe('wizard identification with arbitrary wiring', () => {
    const builds = [
        VENTUS,
        { ...VENTUS, camberAilerons: true, differential: DIFFERENTIAL.ENDPOINTS },
        { ailerons: 1, tail: TAIL.VTAIL, flaps: 1, butterfly: true },
        { ailerons: 2, aileronFactors: [80, 100], flaps: 2, spoilers: SPOILER.CENTER, drive: DRIVE.MAST },
        { ailerons: 1, drive: DRIVE.NONE },
    ];

    test('correct clicks give the right deflection on every control check, for 200 random wirings each', () => {
        const rand = rng(42);
        for (const build of builds) {
            const g = generate(build);
            for (let run = 0; run < 200; run++) {
                const truth = randomWiring(g.surfaces, rand);
                const assignment = truth.map((t) => ({ surface: t.surface, measured: t.dir }));
                const mixer = buildMixer(g, assignment);
                assert.deepEqual(mixer.problems, []);
                for (const c of controlChecks(g)) {
                    assert.deepEqual(physicalResponse(mixer, truth, c.inputs), c.expected, `${c.id} run ${run}`);
                }
            }
        }
    });

    test('left and right aileron swapped: identification passes, the roll check catches it', () => {
        const g = generate(VENTUS);
        const truth = randomWiring(g.surfaces, rng(7));
        const assignment = truth.map((t) => ({ surface: t.surface, measured: t.dir }));
        const iL = assignment.findIndex((a) => a.surface === 'aileron1L');
        const iR = assignment.findIndex((a) => a.surface === 'aileron1R');
        assignment[iL] = { ...assignment[iL], surface: 'aileron1R' };
        assignment[iR] = { ...assignment[iR], surface: 'aileron1L' };
        assert.deepEqual(checkAssignment(g.surfaces, assignment), []);
        const mixer = buildMixer(g, assignment);
        const roll = controlChecks(g).find((c) => c.id === 'rollRight');
        const got = physicalResponse(mixer, truth, roll.inputs);
        assert.notEqual(got.aileron1L, roll.expected.aileron1L);
        assert.notEqual(got.aileron1R, roll.expected.aileron1R);
    });

    test('wrong direction clicked: the control check shows the surface moving the wrong way', () => {
        const g = generate({ ailerons: 1 });
        const truth = randomWiring(g.surfaces, rng(3));
        const assignment = truth.map((t) => ({ surface: t.surface, measured: t.surface === 'elevator' ? -t.dir : t.dir }));
        const mixer = buildMixer(g, assignment);
        const pitch = controlChecks(g).find((c) => c.id === 'pitchDown');
        assert.equal(physicalResponse(mixer, truth, pitch.inputs).elevator, -pitch.expected.elevator);
    });

    test('a surface clicked twice blocks the result', () => {
        const g = generate({ ailerons: 1 });
        const a = [
            { surface: 'aileron1L', measured: 1 }, { surface: 'aileron1L', measured: 1 },
            { surface: 'elevator', measured: 1 }, { surface: 'rudder', measured: 1 },
        ];
        const codes = checkAssignment(g.surfaces, a).map((p) => p.code).sort();
        assert.deepEqual(codes, ['DUPLICATE_SURFACE', 'SURFACE_MISSING']);
        assert.deepEqual(buildMixer(g, a).rules, []);
    });

    test('"nothing moved" on an output: warning only if all surfaces are found elsewhere', () => {
        const g = generate({ ailerons: 1 });
        const a = [
            { surface: 'aileron1L', measured: 1 }, null, { surface: 'aileron1R', measured: 1 },
            { surface: 'elevator', measured: 1 }, { surface: 'rudder', measured: -1 },
        ];
        const p = checkAssignment(g.surfaces, a);
        assert.deepEqual(p.map((x) => x.code), ['OUTPUT_UNUSED']);
        const m = buildMixer(g, a);
        assert.deepEqual(m.servos.map((s) => s.index), [1, 2, 3, 4, 5]);
        assert.equal(m.rules.some((r) => r.target === 2), false);
    });

    test('missing direction blocks the result', () => {
        const g = generate({ ailerons: 1 });
        const a = g.surfaces.map((s) => ({ surface: s.id, measured: 1 }));
        a[0].measured = 0;
        assert.ok(checkAssignment(g.surfaces, a).some((p) => p.code === 'NO_DIRECTION'));
    });
});

describe('firmware constraints', () => {
    test('no rule ever has weight 0 (it ends the rule list, servos.c:170), over all build combinations', () => {
        let n = 0;
        for (const ailerons of [0, 1, 2, 3, 4])
            for (const flaps of [0, 1, 2])
                for (const tail of Object.values(TAIL))
                    for (const spoilers of Object.values(SPOILER))
                        for (const drive of Object.values(DRIVE))
                            for (const differential of Object.values(DIFFERENTIAL))
                                for (const axes of [0, 2, 3])
                                    for (const source of Object.values(GIMBAL_SOURCE))
                                        for (const camberAilerons of [false, true]) {
                                            const g = generate({ ailerons, aileronFactors: [10, 50, 80, 100], flaps, tail, spoilers,
                                                drive, differential, differentialRatio: 0.01, gear: true,
                                                gimbal: { axes, source }, free: ['A'], camberAilerons });
                                            for (const s of g.surfaces) for (const r of s.rules) {
                                                assert.notEqual(r.weight, 0, s.id);
                                                assert.ok(Number.isInteger(r.input), s.id);
                                            }
                                            assert.equal(g.problems.some((p) => p.code === 'INTERNAL_BAD_RULE'), false);
                                            n++;
                                        }
        assert.ok(n > 1000);
    });

    test('provisional mixer: one rule per servo, contiguous numbers, weight not 0', () => {
        const rules = provisionalMixer(14);
        assert.equal(rules.length, 14);
        assert.deepEqual(rules.map((r) => r.target), Array.from({ length: 14 }, (_, i) => i + 1));
        assert.ok(rules.every((r) => r.rate !== 0 && r.input === SW_INPUT.FEATURE_FLAPS));
    });

    test('final servo numbers are contiguous from 1', () => {
        const g = generate(VENTUS);
        const a = g.surfaces.map((s) => ({ surface: s.id, measured: 1 }));
        const m = buildMixer(g, a);
        assert.deepEqual(m.servos.map((s) => s.index), Array.from({ length: 14 }, (_, i) => i + 1));
        assert.equal(m.rules.length, 31);
    });

    test('SBUS: servo positions 17 and 18 are on/off only', () => {
        const g = generate({ ...VENTUS, gimbal: { axes: 3, source: GIMBAL_SOURCE.HEADTRACKER }, free: ['Licht'] },
            { servoOutputs: 12, sbus: true });
        assert.equal(g.servoCount, 18);
        const p = g.problems.find((x) => x.code === 'SBUS_DIGITAL_ONLY');
        assert.deepEqual(p.positions, [17, 18]);
    });
});

describe('RC channels', () => {
    test('given channels are kept, the rest skips them', () => {
        const b = normalizeBuild({ ...VENTUS, channels: { camber: 6 } });
        assert.equal(b.channels.camber, 6);
        assert.ok(!Object.entries(b.channels).some(([k, c]) => k !== 'camber' && c === 6));
    });

    test('invalid channel is an error, shared channel a warning', () => {
        const g = generate({ ...VENTUS, channels: { spoiler: 3, gear: 7, mast: 7 } });
        assert.ok(g.problems.some((p) => p.code === 'CHANNEL_INVALID' && p.channel === 3));
        assert.ok(g.problems.some((p) => p.code === 'CHANNEL_SHARED' && p.channel === 7 && p.severity === 'warning'));
    });

    test('free channels keep their names and get their own channel', () => {
        const g = generate({ ailerons: 1, free: ['Licht', { name: 'Pilot', channel: 12 }] });
        const free = g.surfaces.filter((s) => s.role === 'free');
        assert.deepEqual(free.map((s) => s.name), ['Licht', 'Pilot']);
        assert.equal(free[1].rules[0].input, rcChannelInput(12));
    });

    test('gimbal: head tracker inputs need no channel, RC source does; attitude signs flagged unverified', () => {
        const ht = generate({ ailerons: 1, gimbal: { axes: 3, source: GIMBAL_SOURCE.HEADTRACKER } });
        assert.deepEqual(ht.surfaces.filter((s) => s.role === 'gimbal').map((s) => s.rules[0].input), [40, 39, 41]);
        assert.ok(ht.surfaces.filter((s) => s.role === 'gimbal').every((s) => s.signVerified === false));
        const st = normalizeBuild({ gimbal: { axes: 3, source: GIMBAL_SOURCE.STABILIZE } });
        assert.deepEqual(Object.keys(st.channels), ['gimbalPan']);
        const rc = normalizeBuild({ gimbal: { axes: 2, source: GIMBAL_SOURCE.RC } });
        assert.deepEqual(Object.keys(rc.channels).sort(), ['gimbalPan', 'gimbalTilt']);
    });
});

describe('avatar data', () => {
    test('wing segments do not overlap and run root to tip, flaps inboard', () => {
        const { surfaces } = buildSurfaces({ ailerons: 3, flaps: 2 });
        const right = surfaces.filter((s) => s.side === 'R' && s.avatar.zone === 'wing');
        assert.deepEqual(right.map((s) => s.id), ['flap1R', 'flap2R', 'aileron1R', 'aileron2R', 'aileron3R']);
        for (let i = 1; i < right.length; i++) {
            assert.ok(right[i].avatar.span[0] >= right[i - 1].avatar.span[1] - 1e-9);
        }
        assert.ok(right.at(-1).avatar.span[1] <= 1);
    });

    test('expectedDeflection omits surfaces at rest', () => {
        const { surfaces } = buildSurfaces({ ailerons: 1 });
        assert.deepEqual(expectedDeflection(surfaces, {}), {});
    });
});

describe('motor lock for mast and retractable EDF (logic conditions)', () => {
    const empty = () => Array.from({ length: 64 }, () => ({ enabled: 0, activatorId: -1, operation: 0,
        operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 }));

    // Minimal model of the firmware LC evaluation for these four operations
    function simulate(conds, rcUs, msSteps) {
        const val = {}, state = {};
        let t = 0, override = false;
        for (const dt of msSteps) {
            t += dt;
            override = false;
            for (const c of [...conds].sort((x, y) => x.index - y.index)) {
                const act = c.activatorId < 0 ? true : !!val[c.activatorId];
                if (!act) { val[c.index] = 0; continue; }
                const opA = c.operandAType === LC.OPERAND_RC_CHANNEL ? rcUs : c.operandAType === LC.OPERAND_LC ? (val[c.operandAValue] || 0) : c.operandAValue;
                const opB = c.operandBValue;
                if (c.operation === LC.OP_GREATER_THAN) val[c.index] = opA > opB ? 1 : 0;
                if (c.operation === LC.OP_NOT) val[c.index] = opA ? 0 : 1;
                if (c.operation === LC.OP_DELAY) {
                    const st = state[c.index] || (state[c.index] = { timeout: 0 });
                    if (opA) { if (!st.timeout) st.timeout = t + opB; val[c.index] = t > st.timeout ? 1 : 0; }
                    else { st.timeout = 0; val[c.index] = 0; }
                }
                if (c.operation === LC.OP_OVERRIDE_THROTTLE) { override = true; val[c.index] = opA; }
            }
        }
        return override;
    }

    test('four conditions in free slots, mast channel and 2 s delay', () => {
        const existing = empty();
        existing[0] = { ...existing[0], enabled: 1, operation: 1 }; // slot 0 in use
        const { conditions, problems } = motorLockConditions({ ...VENTUS }, existing);
        assert.deepEqual(problems, []);
        assert.deepEqual(conditions.map((c) => c.index), [1, 2, 3, 4]);
        const mastCh = normalizeBuild(VENTUS).channels.mast;
        assert.equal(conditions[0].operandAValue, mastCh);
        assert.equal(conditions[0].operandBValue, MOTOR_LOCK.THRESHOLD_US);
        assert.equal(conditions[1].operandBValue, MOTOR_LOCK.DELAY_MS);
        assert.equal(conditions[3].operation, LC.OP_OVERRIDE_THROTTLE);
        assert.equal(conditions[3].activatorId, conditions[2].index);
    });

    test('throttle held while the mast is in and for 2 s after it is out, released afterwards', () => {
        const { conditions } = motorLockConditions(VENTUS, empty());
        assert.equal(simulate(conditions, 1000, [20, 20, 20]), true);           // mast in
        assert.equal(simulate(conditions, 2000, [20, 500, 1000]), true);        // out for 1.5 s
        assert.equal(simulate(conditions, 2000, [20, 1000, 1000, 100]), false); // out for 2.1 s
    });

    test('no motor lock without mast, or when switched off', () => {
        assert.deepEqual(motorLockConditions({ ...VENTUS, drive: DRIVE.NOSE }, empty()).conditions, []);
        assert.deepEqual(motorLockConditions({ ...VENTUS, motorLock: false }, empty()).conditions, []);
    });

    test('not enough free slots is an error, nothing written', () => {
        const full = empty().map((c) => ({ ...c, enabled: 1, operation: 1 }));
        full[10] = empty()[0];
        const r = motorLockConditions(VENTUS, full);
        assert.deepEqual(r.conditions, []);
        assert.equal(r.problems[0].code, 'NO_FREE_LOGIC_CONDITIONS');
        assert.equal(r.problems[0].free, 1);
    });
});

describe('aileron endpoints on a second wizard run', () => {
    test('an already shortened aileron is made symmetric first, not shortened twice', () => {
        const g = generate({ ailerons: 1, differential: DIFFERENTIAL.ENDPOINTS });
        const a = [{ surface: 'aileron1L', measured: 1 }, { surface: 'aileron1R', measured: 1 },
            { surface: 'elevator', measured: 1 }, { surface: 'rudder', measured: 1 }];
        const m = buildMixer(g, a, { servoConfig: { 1: { min: 1200, max: 2000, middle: 1500 } } });
        assert.equal(m.servos[0].min, 1200);
        const g2 = generate({ ailerons: 1, differential: DIFFERENTIAL.RULES });
        const m2 = buildMixer(g2, a, { servoConfig: { 1: { min: 1200, max: 2000, middle: 1500 } } });
        assert.deepEqual([m2.servos[0].min, m2.servos[0].max], [1000, 2000]);
    });
});

describe('motor lock across wizard runs', () => {
    const empty = () => Array.from({ length: 64 }, () => ({ enabled: 0, activatorId: -1, operation: 0,
        operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 }));
    const writeTo = (fc, conds) => conds.forEach((c) => { fc[c.index] = { ...c }; });

    test('second run with the lock on reuses the same slots', () => {
        const fc = empty();
        const first = planMotorLock(VENTUS, fc, null);
        writeTo(fc, first.conditions);
        const second = planMotorLock(VENTUS, fc, first.conditions);
        assert.deepEqual(second.conditions.map((c) => c.index), first.conditions.map((c) => c.index));
        assert.deepEqual(second.clears, []);
    });

    test('second run with the lock off clears the slots of the first run', () => {
        const fc = empty();
        const first = planMotorLock(VENTUS, fc, null);
        writeTo(fc, first.conditions);
        const second = planMotorLock({ ...VENTUS, motorLock: false }, fc, first.conditions);
        assert.deepEqual(second.conditions, []);
        assert.deepEqual(second.clears.map((c) => c.index), [0, 1, 2, 3]);
        assert.ok(second.clears.every((c) => c.enabled === 0 && c.operation === 0 && c.activatorId === -1));
    });

    test('slots the user changed since are left alone', () => {
        const fc = empty();
        const first = planMotorLock(VENTUS, fc, null);
        writeTo(fc, first.conditions);
        fc[1] = { ...fc[1], operandBValue: 3000 }; // user changed the delay
        const second = planMotorLock({ ...VENTUS, motorLock: false }, fc, first.conditions);
        assert.deepEqual(second.clears, []);
        const third = planMotorLock(VENTUS, fc, first.conditions);
        assert.deepEqual(third.conditions.map((c) => c.index), [4, 5, 6, 7]);
    });
});
