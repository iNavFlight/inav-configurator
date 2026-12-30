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
    wizardLogicConditions, LC, MOTOR_LOCK, planLogicConditions,
} from '../js/servoWizardGenerator.js';
import { poseTargets } from '../js/servoWizardSession.js';
import { lcOwners } from '../js/servoWizardLcOwners.js';

// Example: 5 m Ventus 3. Per wing 3 aileron segments, 1 flap, 1 spoiler,
// T-tail, retractable EDF, retractable gear, gimbal off the FC.
const VENTUS = {
    ailerons: 3, aileronFactors: [60, 80, 100], differential: DIFFERENTIAL.RULES,
    flaps: 1, butterfly: true, camberFlaps: true, fullSpanAilerons: true, snapFlaps: false,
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
// As the firmware: a rule whose logic condition is false gets input 0 (servos.c:821-823);
// LOW / MID / HIGH test the RC channel against 1333 / 1666 us (logic_condition.c:130-140),
// the channel at 1500 + 500 x its input; input MAX is a constant 500 (servos.c:694).
// operands logic_condition.c:1117-1134, operations :122-164; RC channel at 1500 + 500 x input.
// A false activator gives 0 (logic_condition.c:569-598); flight operand 24 is IS_FAILSAFE
// (logic_condition.h:136), inputs.failsafe here.
function lcValue(byIndex, i, inputs) {
    const c = byIndex[i];
    if (!c) throw new Error(`condition ${i} missing`);
    if (c.activatorId >= 0 && !lcValue(byIndex, c.activatorId, inputs)) return false;
    const operand = (type, value) => (type === LC.OPERAND_RC_CHANNEL ? 1500 + 500 * (inputs[rcChannelInput(value)] || 0)
        : type === LC.OPERAND_LC ? (lcValue(byIndex, value, inputs) ? 1 : 0)
            : type === 2 && value === 24 ? (inputs.failsafe ? 1 : 0) : value);
    const a = operand(c.operandAType, c.operandAValue);
    const b = operand(c.operandBType, c.operandBValue);
    switch (c.operation) {
        case LC.OP_GREATER_THAN: return a > b;
        case LC.OP_LOWER_THAN: return a < b;
        case LC.OP_LOW: return a < 1333;
        case LC.OP_MID: return a >= 1333 && a <= 1666;
        case LC.OP_HIGH: return a > 1666;
        case LC.OP_AND: return !!(a && b);
        case LC.OP_NOR: return !(a || b);
        case LC.OP_NOT: return !a;
        default: throw new Error(`operation ${c.operation} not simulated`);
    }
}
const conditionTrue = (byIndex, i, inputs) => lcValue(byIndex, i, inputs);

function physicalResponse(mixer, truth, inputs, lcs = []) {
    const out = {};
    const byIndex = Object.fromEntries(lcs.map((c) => [c.index, c]));
    truth.forEach((t, pos) => {
        const servo = mixer.servos[pos];
        const mix = mixer.rules
            .filter((r) => r.target === servo.index)
            .filter((r) => r.condition < 0 || conditionTrue(byIndex, r.condition, inputs))
            .reduce((sum, r) => sum + r.rate * (r.input === SW_INPUT.MAX ? 1 : inputs[r.input] || 0), 0);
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
    test('14 servos, 32 rules, 12 PWM + 2 SBUS', () => {
        const g = generate(VENTUS, { servoOutputs: 12, sbus: true });
        assert.equal(g.servoCount, 14);
        assert.equal(g.ruleCount, 32);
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

    // By hand: ailerons 3 x 2 sides x (up, down, butterfly) = 18, flaps 2 x (butterfly, camber
    // speed, camber thermal) = 6, spoilers 2, elevator 1 (pitch), rudder 1, gear 1,
    // EDF 1 = 30; full span ailerons +1 roll rule per flap, snap flaps +1 pitch rule per flap
    test('full span ailerons and snap flaps: one rule each per flap', () => {
        assert.equal(generate({ ...VENTUS, fullSpanAilerons: false }).ruleCount, 30);
        assert.equal(generate(VENTUS).ruleCount, 32);
        assert.equal(generate({ ...VENTUS, snapFlaps: true }).ruleCount, 34);
    });

    test('4 aileron segments and snap flaps: 40 rules, over the limit, endpoint differential suggested and fits', () => {
        const big = { ...VENTUS, ailerons: 4, aileronFactors: [40, 60, 80, 100], snapFlaps: true };
        const g = generate(big);
        assert.equal(g.ruleCount, 40); // 34 + 1 segment x 2 sides x 3
        assert.equal(g.ok, false);
        const p = g.problems.find((x) => x.code === 'TOO_MANY_RULES');
        assert.equal(p.limit, SW_LIMITS.MAX_RULES);
        const s = p.suggestions.find((x) => x.code === 'USE_ENDPOINT_DIFFERENTIAL');
        assert.equal(s.fits, true);
        const g2 = generate({ ...big, differential: DIFFERENTIAL.ENDPOINTS });
        assert.equal(g2.ruleCount, 32); // 40 - one rule per aileron servo (8)
        assert.equal(g2.ok, true);
    });

    test('the rule count of the FC is the limit: 40 rules fit on 40, 42 and 72, 36 without a count', () => {
        const big = { ...VENTUS, ailerons: 4, aileronFactors: [40, 60, 80, 100], snapFlaps: true };
        const limit = (maxRules) => generate(big, { maxRules }).problems.find((x) => x.code === 'TOO_MANY_RULES')?.limit;
        assert.deepEqual([undefined, 39, 40, 42, 72].map(limit), [36, 39, undefined, undefined, undefined]);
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
        // MAX rules on the butterfly trigger (own channel), no FEATURE FLAPS (butterfly is not flaperon)
        const ids = g.surfaces.filter((s) => s.rules.some((r) => r.input === SW_INPUT.MAX && r.when === 'butterfly')).map((s) => s.id);
        assert.deepEqual(ids.sort(), ['aileron1L', 'aileron1R', 'flap1L', 'flap1R']);
        assert.ok(g.surfaces.every((s) => s.rules.every((r) => r.input !== SW_INPUT.FEATURE_FLAPS)));
        assert.equal(g.build.channels.butterfly, 9); // after the camber channel (8)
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

    test('camber stays on the flaps; the ailerons do not camber', () => {
        assert.equal(checks.camberSpeed.aileron2L, undefined);
        assert.equal(normalizeBuild({ ...VENTUS, camberAilerons: true }).camberAilerons, undefined);
    });

    test('full span ailerons: the flaps roll with the ailerons, right trailing edge up', () => {
        assert.equal(checks.rollRight.flap1R, UP);
        assert.equal(checks.rollRight.flap1L, DOWN);
        const off = Object.fromEntries(controlChecks(generate({ ...VENTUS, fullSpanAilerons: false })).map((x) => [x.id, x.expected]));
        assert.equal(off.rollRight.flap1R, undefined);
    });

    test('snap flaps: stick forward flaps up with the elevator down, stick back flaps down', () => {
        const c = Object.fromEntries(controlChecks(generate({ ...VENTUS, snapFlaps: true })).map((x) => [x.id, x.expected]));
        assert.deepEqual([c.pitchDown.flap1L, c.pitchDown.flap1R, c.pitchDown.elevator], [UP, UP, DOWN]);
        assert.equal(checks.pitchDown.flap1L, undefined, 'without snap flaps the flaps stay');
    });

    test('with a camber switch, roll and snap rules of the flaps act only with the switch in the middle', () => {
        const g = generate({ ...VENTUS, snapFlaps: true });
        const camber = g.build.channels.camber;
        const flap = g.surfaces.find((x) => x.id === 'flap1R');
        const conditioned = flap.rules.filter((r) => r.when === 'camberMid');
        assert.deepEqual(conditioned.map((r) => [r.input, r.whenInput]), [[SW_INPUT.STABILIZED_ROLL, rcChannelInput(camber)], [SW_INPUT.STABILIZED_PITCH, rcChannelInput(camber)]]);
        // butterfly (MAX on its trigger) and the camber positions (MAX, high / low); the camber
        // rules rest while butterfly is on
        const bf = rcChannelInput(g.build.channels.butterfly);
        assert.deepEqual(flap.rules.filter((r) => r.input === SW_INPUT.MAX).map((r) => [r.when, r.whenSign, Math.sign(r.weight), r.unlessInput]),
            [['butterfly', 1, -1, undefined], ['camberSpeed', 1, 1, bf], ['camberThermal', -1, -1, bf]]);
        assert.deepEqual(expectedDeflection([flap], { [rcChannelInput(camber)]: 1, [bf]: 1 }), { flap1R: DOWN }, 'butterfly before camber');
        // roll with the switch on speed: the flaps do not roll
        assert.deepEqual(expectedDeflection([flap], { [SW_INPUT.STABILIZED_ROLL]: 1, [rcChannelInput(camber)]: 1 }), { flap1R: UP }, 'only the camber');
        assert.deepEqual(expectedDeflection([flap], { [SW_INPUT.STABILIZED_ROLL]: 1 }), { flap1R: UP });
        assert.deepEqual(expectedDeflection([flap], { [SW_INPUT.STABILIZED_ROLL]: -1 }), { flap1R: DOWN });
        assert.deepEqual(expectedDeflection([flap], { [SW_INPUT.STABILIZED_ROLL]: -1, [rcChannelInput(camber)]: 1 }), { flap1R: UP }, 'speed camber, no roll');
        // no camber switch: always
        const g2 = generate({ ...VENTUS, camberFlaps: false, snapFlaps: true });
        assert.ok(g2.surfaces.find((x) => x.id === 'flap1R').rules.filter((r) => [SW_INPUT.STABILIZED_ROLL, SW_INPUT.STABILIZED_PITCH].includes(r.input)).every((r) => !r.when));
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

    test('segment factors: the outboard aileron has 100 %, inward never more; elevons are free', () => {
        assert.deepEqual(normalizeBuild({ ailerons: 3, aileronFactors: [90, 50, 80] }).aileronFactors, [50, 50, 100]);
        assert.deepEqual(normalizeBuild({ ailerons: 1, aileronFactors: [70] }).aileronFactors, [100]);
        assert.deepEqual(normalizeBuild({ tail: TAIL.NONE, ailerons: 3, aileronFactors: [90, 50, 80] }).aileronFactors, [90, 50, 80]);
    });

    test('full span ailerons: the flaps roll with their own factor, at most the inner aileron\'s', () => {
        const flapRoll = (build) => mix(buildSurfaces({ flaps: 1, fullSpanAilerons: true, camberFlaps: false, ...build }).surfaces, 'flap1R', ROLL_R);
        assert.equal(flapRoll({ ailerons: 2, aileronFactors: [80, 100] }), 30);
        assert.equal(flapRoll({ ailerons: 2, aileronFactors: [80, 100], fullSpanFactor: 50 }), 50);
        assert.equal(flapRoll({ ailerons: 2, aileronFactors: [40, 100], fullSpanFactor: 50 }), 40);
    });

    test('via endpoints: the down side of the servo is shortened, depending on servo orientation', () => {
        const g = generate({ ailerons: 1, differential: DIFFERENTIAL.ENDPOINTS, tail: TAIL.CONVENTIONAL });
        assert.equal(g.surfaces.find((s) => s.id === 'aileron1R').rules.length, 1);
        // aileron1L normal, aileron1R reversed
        const m = buildMixer(g, [
            { surface: 'aileron1L', measured: 1 }, { surface: 'aileron1R', measured: -1 },
            { surface: 'elevator', measured: 1 }, { surface: 'rudder', measured: 1 },
        ]);
        const source = { min: 1000, max: 2000 };
        assert.deepEqual(m.servos[0], { index: 1, min: 1200, max: 2000, middle: 1500, rate: 100, source });
        assert.deepEqual(m.servos[1], { index: 2, min: 1000, max: 1800, middle: 1500, rate: -100, source });
        assert.deepEqual(m.servos[2], { index: 3, min: 1000, max: 2000, middle: 1500, rate: 100, source });
    });
});

describe('wizard identification with arbitrary wiring', () => {
    const builds = [
        VENTUS,
        { ...VENTUS, snapFlaps: true, differential: DIFFERENTIAL.ENDPOINTS },
        { ailerons: 1, tail: TAIL.VTAIL, flaps: 1, butterfly: true },
        { ailerons: 2, aileronFactors: [80, 100], flaps: 2, spoilers: SPOILER.CENTER, drive: DRIVE.MAST },
        { ailerons: 1, drive: DRIVE.NONE },
    ];

    test('correct clicks give the right deflection on every control check, for 200 random wirings each', () => {
        const rand = rng(42);
        for (const build of builds) {
            const g = generate(build);
            // the logic conditions as written to the FC, motor lock aside
            const lc = wizardLogicConditions(build, Array.from({ length: 64 }, () => ({ enabled: 0, operation: 0, operandAValue: 0, operandBValue: 0 })));
            const lcs = lc.conditions;
            for (let run = 0; run < 200; run++) {
                const truth = randomWiring(g.surfaces, rand);
                const assignment = truth.map((t) => ({ surface: t.surface, measured: t.dir }));
                const mixer = buildMixer(g, assignment, { conditions: lc.ruleConditions });
                assert.deepEqual(mixer.problems, []);
                for (const c of controlChecks(g)) {
                    assert.deepEqual(physicalResponse(mixer, truth, c.inputs, lcs), c.expected, `${c.id} run ${run}`);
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
                                for (const axes of [0, 1, 2, 3])
                                    for (const source of Object.values(GIMBAL_SOURCE))
                                        for (const snapFlaps of [false, true]) {
                                            const g = generate({ ailerons, aileronFactors: [10, 50, 80, 100], flaps, tail, spoilers,
                                                drive, differential, differentialRatio: 0.01, gear: true,
                                                gimbal: { axes, source }, free: ['A'], snapFlaps, fullSpanAilerons: !snapFlaps });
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
        assert.equal(m.rules.length, 32);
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

    test('one axis gimbal: tilt only, from any source', () => {
        const tilt = (source) => generate({ ailerons: 1, gimbal: { axes: 1, source } }).surfaces.filter((s) => s.role === 'gimbal');
        assert.deepEqual(tilt(GIMBAL_SOURCE.HEADTRACKER).map((s) => [s.kind, s.rules[0].input]), [['tilt', SW_INPUT.HEADTRACKER_TILT]]);
        assert.deepEqual(tilt(GIMBAL_SOURCE.STABILIZE).map((s) => [s.kind, s.rules[0].input]), [['tilt', SW_INPUT.GIMBAL_PITCH]]);
        const rc = normalizeBuild({ gimbal: { axes: 1, source: GIMBAL_SOURCE.RC } });
        assert.deepEqual(Object.keys(rc.channels), ['gimbalTilt']);
        assert.deepEqual(tilt(GIMBAL_SOURCE.RC).map((s) => [s.kind, s.rules[0].input]), [['tilt', rcChannelInput(rc.channels.gimbalTilt)]]);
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

// Motor lock alone: no condition for the camber middle (full span ailerons and snap flaps off)
// Without the spoilers, which add two conditions of their own (servo-wizard-spoiler-failsafe.test.mjs)
const NO_SPOILERS = { ...VENTUS, spoilers: SPOILER.NONE };
const LOCK = { ...NO_SPOILERS, fullSpanAilerons: false, camberFlaps: false, butterfly: false };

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
        const { conditions, problems } = wizardLogicConditions({ ...LOCK }, existing);
        assert.deepEqual(problems, []);
        assert.deepEqual(conditions.map((c) => c.index), [1, 2, 3, 4]);
        const mastCh = normalizeBuild(LOCK).channels.mast;
        assert.equal(conditions[0].operandAValue, mastCh);
        assert.equal(conditions[0].operandBValue, MOTOR_LOCK.THRESHOLD_US);
        assert.equal(conditions[1].operandBValue, MOTOR_LOCK.DELAY_MS);
        assert.equal(conditions[3].operation, LC.OP_OVERRIDE_THROTTLE);
        assert.equal(conditions[3].activatorId, conditions[2].index);
    });

    test('throttle held while the mast is in and for 2 s after it is out, released afterwards', () => {
        const { conditions } = wizardLogicConditions(LOCK, empty());
        assert.equal(simulate(conditions, 1000, [20, 20, 20]), true);           // mast in
        assert.equal(simulate(conditions, 2000, [20, 500, 1000]), true);        // out for 1.5 s
        assert.equal(simulate(conditions, 2000, [20, 1000, 1000, 100]), false); // out for 2.1 s
    });

    test('no motor lock without mast, or when switched off', () => {
        assert.deepEqual(wizardLogicConditions({ ...LOCK, drive: DRIVE.NOSE }, empty()).conditions, []);
        assert.deepEqual(wizardLogicConditions({ ...LOCK, motorLock: false }, empty()).conditions, []);
    });

    test('not enough free slots is an error, nothing written', () => {
        const full = empty().map((c) => ({ ...c, enabled: 1, operation: 1 }));
        full[10] = empty()[0];
        const r = wizardLogicConditions(LOCK, full);
        assert.deepEqual(r.conditions, []);
        assert.equal(r.problems[0].code, 'NO_FREE_LOGIC_CONDITIONS');
        assert.equal(r.problems[0].free, 1);
    });
});

// Aileron endpoints on a second wizard run: see "B3" in servo-wizard-review.test.mjs

describe('motor lock across wizard runs', () => {
    const empty = () => Array.from({ length: 64 }, () => ({ enabled: 0, activatorId: -1, operation: 0,
        operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 }));
    const writeTo = (fc, conds) => conds.forEach((c) => { fc[c.index] = { ...c }; });

    test('second run with the lock on reuses the same slots', () => {
        const fc = empty();
        const first = planLogicConditions(LOCK, fc, null);
        writeTo(fc, first.conditions);
        const second = planLogicConditions(LOCK, fc, first.conditions);
        assert.deepEqual(second.conditions.map((c) => c.index), first.conditions.map((c) => c.index));
        assert.deepEqual(second.clears, []);
    });

    test('second run with the lock off clears the slots of the first run', () => {
        const fc = empty();
        const first = planLogicConditions(LOCK, fc, null);
        writeTo(fc, first.conditions);
        const second = planLogicConditions({ ...LOCK, motorLock: false }, fc, first.conditions);
        assert.deepEqual(second.conditions, []);
        assert.deepEqual(second.clears.map((c) => c.index), [0, 1, 2, 3]);
        assert.ok(second.clears.every((c) => c.enabled === 0 && c.operation === 0 && c.activatorId === -1));
    });

    test('slots the user changed since are left alone', () => {
        const fc = empty();
        const first = planLogicConditions(LOCK, fc, null);
        writeTo(fc, first.conditions);
        fc[1] = { ...fc[1], operandBValue: 3000 }; // user changed the delay
        const second = planLogicConditions({ ...LOCK, motorLock: false }, fc, first.conditions);
        assert.deepEqual(second.clears, []);
        const third = planLogicConditions(LOCK, fc, first.conditions);
        assert.deepEqual(third.conditions.map((c) => c.index), [4, 5, 6, 7]);
    });
});

// Triggers with fixed roles (as agreed with the radio wizard): camberSpeed = camber
// channel > 1666, camberThermal = < 1333, camberMid = NOR(speed, thermal), butterfly = butterfly
// channel > 1666; helpers of the wizard so that butterfly comes before camber:
// NOT(butterfly), AND(role, NOT butterfly). Operations GREATER_THAN 2, LOWER_THAN 3, AND 7,
// NOR 11, NOT 12; operands value 0, RC channel 1, LC 4 (logic_condition.h).
describe('logic conditions with roles (camber, butterfly)', () => {
    const empty = () => Array.from({ length: 64 }, () => ({ enabled: 0, activatorId: -1, operation: 0,
        operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 }));
    const writeTo = (fc, conds) => conds.forEach((c) => { fc[c.index] = { ...c }; });
    const fields = (c) => [c.operation, c.operandAType, c.operandAValue, c.operandBType, c.operandBValue];
    const ch = normalizeBuild(VENTUS).channels;

    test('after the motor lock: the four roles, then the helpers', () => {
        const r = wizardLogicConditions(VENTUS, empty());
        assert.deepEqual(r.problems, []);
        assert.deepEqual(r.roles, { camberSpeed: 4, camberThermal: 5, camberMid: 6, butterfly: 7 });
        const at = Object.fromEntries(r.conditions.map((c) => [c.index, c]));
        assert.deepEqual(fields(at[4]), [2, 1, ch.camber, 0, 1666]);
        assert.deepEqual(fields(at[5]), [3, 1, ch.camber, 0, 1333]);
        assert.deepEqual(fields(at[6]), [11, 4, 4, 4, 5]);
        assert.deepEqual(fields(at[7]), [2, 1, ch.butterfly, 0, 1666]);
        assert.deepEqual(fields(at[8]), [12, 4, 7, 0, 0]);          // NOT butterfly
        assert.deepEqual(fields(at[9]), [7, 4, 4, 4, 8]);           // speed and not butterfly
        assert.deepEqual(fields(at[10]), [7, 4, 5, 4, 8]);          // thermal and not butterfly
        assert.deepEqual(fields(at[11]), [7, 4, 6, 4, 8]);          // neutral and not butterfly
        assert.deepEqual(r.ruleConditions, { camberSpeed: 9, camberThermal: 10, camberMid: 11, butterfly: 7 });
    });

    test('without butterfly no helpers, the rules on the roles; without full span / snap no neutral rule', () => {
        const noBf = wizardLogicConditions({ ...VENTUS, motorLock: false, butterfly: false }, empty());
        assert.deepEqual(noBf.roles, { camberSpeed: 0, camberThermal: 1, camberMid: 2 });
        assert.deepEqual(noBf.ruleConditions, { camberSpeed: 0, camberThermal: 1, camberMid: 2 });
        const plain = wizardLogicConditions({ ...VENTUS, motorLock: false, butterfly: false, fullSpanAilerons: false }, empty());
        assert.deepEqual(plain.ruleConditions, { camberSpeed: 0, camberThermal: 1 });
        assert.deepEqual(wizardLogicConditions({ ...NO_SPOILERS, motorLock: false, butterfly: false, camberFlaps: false }, empty()).conditions, []);
        const bfOnly = wizardLogicConditions({ ...NO_SPOILERS, motorLock: false, camberFlaps: false }, empty());
        assert.deepEqual([bfOnly.roles, bfOnly.ruleConditions, bfOnly.conditions.length], [{ butterfly: 0 }, { butterfly: 0 }, 2], 'role and failsafe gate');
    });

    test('buildMixer: each flap rule on the condition of its role', () => {
        const build = { ...VENTUS, snapFlaps: true, motorLock: false };
        const g = generate(build);
        const { ruleConditions: rc } = wizardLogicConditions(build, empty());
        const m = buildMixer(g, g.surfaces.map((s) => ({ surface: s.id, measured: 1 })), { conditions: rc });
        const flapTargets = g.surfaces.map((s, i) => (s.role === 'flap' ? i + 1 : null)).filter(Boolean);
        const onFlap = m.rules.filter((r) => r.target === flapTargets[0]).map((r) => [r.input, r.condition]);
        assert.deepEqual(onFlap, [[SW_INPUT.STABILIZED_ROLL, rc.camberMid], [SW_INPUT.STABILIZED_PITCH, rc.camberMid],
            [SW_INPUT.MAX, rc.butterfly], [SW_INPUT.MAX, rc.camberSpeed], [SW_INPUT.MAX, rc.camberThermal]]);
    });

    test('second run: role conditions the Modes tab changed are kept as they are, the rest is reused', () => {
        const fc = empty();
        const first = planLogicConditions(VENTUS, fc, null);
        writeTo(fc, first.conditions);
        const prev = { lc: first.all, roles: first.roles };
        // the Modes tab: camber on CH12 with 1250 / 1750, butterfly as AND of its own helpers
        fc[4] = { ...fc[4], operandAValue: 12, operandBValue: 1750 };
        fc[5] = { ...fc[5], operandAValue: 12, operandBValue: 1250 };
        fc[20] = { ...fc[20], enabled: 1, operation: 2, operandAType: 1, operandAValue: 13, operandBValue: 1400 };
        fc[21] = { ...fc[21], enabled: 1, operation: 3, operandAType: 1, operandAValue: 13, operandBValue: 1600 };
        fc[7] = { ...fc[7], operation: 7, operandAType: 4, operandAValue: 20, operandBType: 4, operandBValue: 21 };
        const second = planLogicConditions(VENTUS, fc, prev);
        assert.deepEqual(second.roles, first.roles);
        assert.deepEqual(second.ruleConditions, first.ruleConditions);
        // the roles the Modes tab sets are not written again; the wizard's own are
        assert.deepEqual(second.conditions.map((c) => c.index).sort((a, b) => a - b), [0, 1, 2, 3, 6, 8, 9, 10, 11]);
        assert.deepEqual(second.clears, []);
        assert.deepEqual(fields(second.all.find((c) => c.index === 4)), [2, 1, 12, 0, 1750], 'stored as the FC has it');
    });

    test('second run without butterfly clears its role and the helpers; camber keeps its slots', () => {
        const fc = empty();
        const first = planLogicConditions(VENTUS, fc, null);
        writeTo(fc, first.conditions);
        const second = planLogicConditions({ ...VENTUS, butterfly: false }, fc, { lc: first.all, roles: first.roles });
        assert.deepEqual(second.roles, { camberSpeed: 4, camberThermal: 5, camberMid: 6 });
        assert.deepEqual(second.clears.map((c) => c.index), [7, 8, 9, 10, 11]);
    });

    test('a role slot emptied since (not in use) makes the whole set foreign: new slots, nothing cleared', () => {
        const fc = empty();
        const first = planLogicConditions(VENTUS, fc, null);
        writeTo(fc, first.conditions);
        fc[7] = { ...fc[7], enabled: 0 };
        const second = planLogicConditions(VENTUS, fc, { lc: first.all, roles: first.roles });
        assert.deepEqual(second.clears, []);
        assert.ok(Object.values(second.roles).every((i) => i >= 7 && i !== 4));
    });
});

// Flaperons: the ailerons also mixed as flaps, besides their aileron
// function: the camber positions (MAX on the camber roles) times the segment factor.
// By hand: speed 10 x f / 100, thermal -20 x f / 100; f = 80 -> 8 / -16, f = 100 -> 10 / -20.
describe('flaperons', () => {
    const UP = 1, DOWN = -1;
    const PLANE = { ailerons: 2, aileronFactors: [80, 100], differential: DIFFERENTIAL.RULES, differentialRatio: 0.6,
        flaps: 0, tail: TAIL.CONVENTIONAL, drive: DRIVE.NOSE, flaperons: true };

    test('without flaps: a camber channel, and the ailerons carry the camber positions', () => {
        const g = generate(PLANE);
        assert.equal(g.build.channels.camber, 8);
        const at = (id) => g.surfaces.find((s) => s.id === id).rules.filter((r) => r.input === SW_INPUT.MAX).map((r) => [r.weight, r.when]);
        assert.deepEqual(at('aileron2R'), [[10, 'camberSpeed'], [-20, 'camberThermal']]);
        assert.deepEqual(at('aileron1R'), [[8, 'camberSpeed'], [-16, 'camberThermal']]);
        assert.deepEqual(at('aileron1L'), [[8, 'camberSpeed'], [-16, 'camberThermal']], 'both sides the same way');
        // 4 aileron servos x (up, down) = 8, elevator 1, rudder 1 = 10; flaperons + 2 per aileron = 18
        assert.equal(generate({ ...PLANE, flaperons: false }).ruleCount, 10);
        assert.equal(g.ruleCount, 18);
    });

    test('checks: speed moves every aileron up, thermal down; roll stays a roll', () => {
        const c = Object.fromEntries(controlChecks(generate(PLANE)).map((x) => [x.id, x.expected]));
        assert.deepEqual(c.camberSpeed, { aileron1L: UP, aileron2L: UP, aileron1R: UP, aileron2R: UP });
        assert.deepEqual(c.camberThermal, { aileron1L: DOWN, aileron2L: DOWN, aileron1R: DOWN, aileron2R: DOWN });
        assert.deepEqual(c.rollRight, { aileron1L: DOWN, aileron2L: DOWN, aileron1R: UP, aileron2R: UP });
    });

    test('logic conditions: the camber roles without flaps too', () => {
        const r = wizardLogicConditions(PLANE, Array.from({ length: 64 }, () => ({ enabled: 0, operation: 0, operandAValue: 0, operandBValue: 0 })));
        assert.deepEqual(r.roles, { camberSpeed: 0, camberThermal: 1, camberMid: 2 });
        assert.deepEqual(r.ruleConditions, { camberSpeed: 0, camberThermal: 1 });
    });

    test('not with one servo for both ailerons, not on a flying wing', () => {
        assert.equal(normalizeBuild({ ...PLANE, ailerons: 1, singleAileron: true }).flaperons, false);
        assert.equal(normalizeBuild({ ...PLANE, tail: TAIL.NONE }).flaperons, false);
        assert.equal(normalizeBuild({ ...PLANE, flaperons: false }).channels.camber, undefined);
    });

    test('with flaps and camber flaps: flaps and ailerons share the camber switch', () => {
        const g = generate({ ...PLANE, flaps: 1, camberFlaps: true, butterfly: false });
        const camberOn = g.surfaces.filter((s) => s.rules.some((r) => r.when === 'camberSpeed')).map((s) => s.id).sort();
        assert.deepEqual(camberOn, ['aileron1L', 'aileron1R', 'aileron2L', 'aileron2R', 'flap1L', 'flap1R']);
    });
});

// Full span ailerons and snap flaps rest outside camber neutral whenever there is a camber
// switch, flaperons alone included. The check page (poseTargets) rests them by whenInput /
// whenSign / unlessInput; on the FC a rule acts only while its logic condition is true
// (servos.c:821-823). Both must give the same servo for every switch position.
describe('camber neutral condition: rules, FC and check page agree', () => {
    const empty = () => Array.from({ length: 64 }, () => ({ enabled: 0, activatorId: -1, operation: 0,
        operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 }));
    const FLAPERON_FLAPS = { ailerons: 2, aileronFactors: [80, 100], differential: DIFFERENTIAL.RULES, differentialRatio: 0.6,
        flaps: 1, tail: TAIL.CONVENTIONAL, drive: DRIVE.NOSE, flaperons: true, camberFlaps: false,
        fullSpanAilerons: true, snapFlaps: true, butterfly: false };

    test('flaperons, flaps with full span / snap, no camber flaps: the neutral condition exists', () => {
        const r = wizardLogicConditions(FLAPERON_FLAPS, empty());
        assert.deepEqual(r.roles, { camberSpeed: 0, camberThermal: 1, camberMid: 2 });
        assert.deepEqual(r.ruleConditions, { camberSpeed: 0, camberThermal: 1, camberMid: 2 });
        // with butterfly: roles 0-3, NOT(butterfly) 4, AND helpers 5-7; neutral rules on AND(LC 2, LC 4)
        const bf = wizardLogicConditions({ ...FLAPERON_FLAPS, butterfly: true }, empty());
        assert.deepEqual(bf.ruleConditions, { camberSpeed: 5, camberThermal: 6, camberMid: 7, butterfly: 3 });
        const c7 = bf.conditions.find((c) => c.index === 7);
        assert.deepEqual([c7.operation, c7.operandAType, c7.operandAValue, c7.operandBType, c7.operandBValue], [7, 4, 2, 4, 4]);
    });

    test('every rule with a switch condition has a logic condition, and FC and check page move each servo alike', () => {
        const builds = [FLAPERON_FLAPS, { ...FLAPERON_FLAPS, butterfly: true }, { ...VENTUS, snapFlaps: true },
            { ...FLAPERON_FLAPS, camberFlaps: true, butterfly: true }];
        for (const build of builds) {
            const g = generate(build);
            const lc = wizardLogicConditions(build, empty());
            const byIndex = Object.fromEntries(lc.conditions.map((c) => [c.index, c]));
            const mixer = buildMixer(g, g.surfaces.map((s) => ({ surface: s.id, measured: 1 })), { conditions: lc.ruleConditions });
            assert.deepEqual(mixer.rules.filter((r) => r.whenInput !== undefined && r.condition < 0), [], 'no switch rule always on');
            const ch = g.build.channels;
            for (const camber of [-1, 0, 1]) {
                for (const butterfly of build.butterfly ? [-1, 1] : [-1]) {
                    const inputs = { [SW_INPUT.STABILIZED_ROLL]: 1, [SW_INPUT.STABILIZED_PITCH]: 1, [rcChannelInput(ch.camber)]: camber };
                    if (build.butterfly) inputs[rcChannelInput(ch.butterfly)] = butterfly;
                    // the FC's view: only rules whose condition holds, no switch fields
                    const fcMixer = { servos: mixer.servos, rules: mixer.rules
                        .filter((r) => r.condition < 0 || lcValue(byIndex, r.condition, inputs))
                        .map((r) => ({ target: r.target, input: r.input, rate: r.rate })) };
                    assert.deepEqual(poseTargets(fcMixer, inputs), poseTargets(mixer, inputs), `camber ${camber} butterfly ${butterfly}`);
                }
            }
        }
    });
});

// Memory of the previous run against what the FC holds now. A role slot counts only in a role
// form (the wizard's or the Modes tab's), so a store older than the FC never takes the user's
// conditions for roles. Expected slots by hand from the free-slot order (lowest first).
describe('previous run: role slots checked by form', () => {
    const empty = () => Array.from({ length: 64 }, () => ({ enabled: 0, activatorId: -1, operation: 0,
        operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 }));
    const writeTo = (fc, conds) => conds.forEach((c) => { fc[c.index] = { ...c }; });
    const lc = (op, aType, aValue, bType = 0, bValue = 0, activatorId = -1) => ({ enabled: 1, activatorId, operation: op,
        operandAType: aType, operandAValue: aValue, operandBType: bType, operandBValue: bValue, flags: 0 });
    const CAMBER = { ...NO_SPOILERS, butterfly: false, motorLock: false };

    test('stale store, roles only, the user\'s conditions in the slots: left alone, new slots', () => {
        const first = planLogicConditions(CAMBER, empty(), null);
        assert.deepEqual(first.roles, { camberSpeed: 0, camberThermal: 1, camberMid: 2 });
        const fc = empty();                           // FC reset, then the user's own
        fc[0] = lc(2, 2, 1, 0, 100);                  // FLIGHT home distance > 100
        fc[1] = lc(29, 0, 1200, 0, 0, 0);             // OVERRIDE_THROTTLE while LC 0
        fc[2] = lc(12, 4, 0);                         // NOT(LC 0)
        const second = planLogicConditions(CAMBER, fc, { lc: first.all, roles: first.roles });
        assert.deepEqual(second.roles, { camberSpeed: 3, camberThermal: 4, camberMid: 5 });
        assert.deepEqual(second.conditions.map((c) => c.index).sort((a, b) => a - b), [3, 4, 5, 6], 'roles and failsafe gate');
        assert.deepEqual(second.clears, []);
    });

    test('a dropped role whose slot now holds the user\'s condition is not cleared', () => {
        const fc = empty();
        const first = planLogicConditions(VENTUS, fc, null);
        writeTo(fc, first.conditions);
        fc[7] = lc(29, 0, 1200);                      // butterfly slot reused by the user
        const second = planLogicConditions({ ...VENTUS, butterfly: false }, fc, { lc: first.all, roles: first.roles });
        assert.equal(second.clears.some((c) => c.index === 7), false);
        assert.equal(second.conditions.some((c) => c.index === 7), false);
    });

    test('camberMid must be the NOR of the two camber roles (either order); other content makes the set foreign', () => {
        const fc = empty();
        const first = planLogicConditions(CAMBER, fc, null);
        writeTo(fc, first.conditions);
        const prev = { lc: first.all, roles: first.roles };
        fc[2] = lc(11, 4, 1, 4, 0);                   // NOR(thermal, speed)
        assert.deepEqual(planLogicConditions(CAMBER, fc, prev).roles, first.roles);
        fc[2] = lc(7, 4, 0, 4, 1);                    // AND(speed, thermal): not the role
        const third = planLogicConditions(CAMBER, fc, prev);
        // slot 3: the first run's failsafe gate, still in use by its roles
        assert.deepEqual([third.roles, third.clears], [{ camberSpeed: 4, camberThermal: 5, camberMid: 6 }, []]);
    });

    test('the Modes tab\'s forms stay roles: gated comparisons, butterfly below a threshold', () => {
        const fc = empty();
        const first = planLogicConditions(VENTUS, fc, null);
        writeTo(fc, first.conditions);
        fc[30] = lc(12, 2, 24);                       // NOT(FLIGHT IS_FAILSAFE)
        fc[4] = lc(2, 1, 12, 0, 1750, 30);
        fc[5] = lc(3, 1, 12, 0, 1250, 30);
        fc[7] = lc(3, 1, 13, 0, 1300, 30);
        const second = planLogicConditions(VENTUS, fc, { lc: first.all, roles: first.roles });
        assert.deepEqual(second.roles, first.roles);
        assert.deepEqual(second.conditions.map((c) => c.index).sort((a, b) => a - b), [0, 1, 2, 3, 6, 8, 9, 10, 11]);
        assert.deepEqual(second.clears, []);
    });

    test('slots of a dropped role are free again: an almost full FC still fits', () => {
        // first: roles 0-3, NOT(butterfly) 4, AND speed 5, AND thermal 6 (no neutral rules)
        const FIRST = { ...NO_SPOILERS, motorLock: false, fullSpanAilerons: false };
        const fc = empty();
        const first = planLogicConditions(FIRST, fc, null);
        assert.deepEqual([first.roles, first.all.length], [{ camberSpeed: 0, camberThermal: 1, camberMid: 2, butterfly: 3 }, 7]);
        writeTo(fc, first.conditions);
        for (let i = 8; i < 64; i++) fc[i] = lc(2, 1, 9, 0, 1000 + i);   // the user's (7: the failsafe gate)
        // second: butterfly off, motor lock on: 4 slots needed, free are 3 (butterfly) and 4-6
        const second = planLogicConditions({ ...FIRST, butterfly: false, motorLock: true }, fc, { lc: first.all, roles: first.roles });
        assert.deepEqual(second.problems, []);
        assert.deepEqual(second.roles, { camberSpeed: 0, camberThermal: 1, camberMid: 2 });
        const at = Object.fromEntries(second.conditions.map((c) => [c.index, c]));
        assert.deepEqual(Object.keys(at).map(Number), [2, 3, 4, 5, 6]);
        assert.deepEqual([at[3].operation, at[4].operation, at[5].operation, at[6].operation, at[6].activatorId],
            [LC.OP_GREATER_THAN, LC.OP_DELAY, LC.OP_NOT, LC.OP_OVERRIDE_THROTTLE, 5]);
        assert.deepEqual(second.clears, [], 'slot 3 taken by the motor lock, not cleared');
    });
});

// RC failsafe holds the last channel values (rx.c:505): with the butterfly switch on the brake
// would stay out through the failsafe RTH. camberSpeed, camberThermal and butterfly hang on one
// gate NOT(FLIGHT IS_FAILSAFE) as activator, right from Apply: in failsafe butterfly is off and the NOR camberMid is true (neutral).
describe('RC failsafe: the role conditions on the failsafe gate', () => {
    const EMPTY = { enabled: 0, activatorId: -1, operation: 0, operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 };
    const empty = () => Array.from({ length: 64 }, () => ({ ...EMPTY }));
    const writeTo = (fc, conds) => conds.forEach(({ index, role, ...c }) => { fc[index] = { ...c }; });
    const apply = (fc, plan) => writeTo(fc, [...plan.conditions, ...plan.clears]);
    const lc = (op, aType, aValue, bType = 0, bValue = 0, activatorId = -1) => ({ enabled: 1, activatorId, operation: op,
        operandAType: aType, operandAValue: aValue, operandBType: bType, operandBValue: bValue, flags: 0 });
    const isGate = (c) => !!c && c.enabled === 1 && c.activatorId === -1 && c.operation === 12 && c.operandAType === 2
        && c.operandAValue === 24 && c.operandBType === 0 && c.operandBValue === 0 && c.flags === 0;
    const fields = (c) => [c.operation, c.operandAType, c.operandAValue, c.operandBType, c.operandBValue];
    const previous = (plan) => ({ lc: plan.all, roles: plan.roles });
    const CAMBER = { ...NO_SPOILERS, butterfly: false, motorLock: false };
    const BUTTERFLY = { ...NO_SPOILERS, camberFlaps: false, motorLock: false };
    // the FC after a first run, then turned into what an older wizard left: no gate, roles on -1
    const olderSetup = () => {
        const fc = empty();
        const first = planLogicConditions(VENTUS, fc, null);
        apply(fc, first);
        fc[12] = { ...EMPTY };
        [4, 5, 7].forEach((i) => { fc[i] = { ...fc[i], activatorId: -1 }; });
        return { fc, first };
    };

    test('first run: one gate after the helpers, written before the roles; camberMid and helpers stay ungated', () => {
        const r = planLogicConditions(VENTUS, empty(), null);
        assert.deepEqual(r.problems, []);
        // motor lock 0-3, roles 4-7, helpers 8-11, the gate in the next free slot
        assert.equal(r.conditions[0].index, 12, 'written first');
        assert.ok(isGate(r.conditions[0]));
        const act = Object.fromEntries(r.conditions.map((c) => [c.index, c.activatorId]));
        assert.deepEqual([act[4], act[5], act[7]], [12, 12, 12]);
        assert.deepEqual([act[6], act[8], act[9], act[10], act[11]], [-1, -1, -1, -1, -1]);
        assert.equal(Object.values(r.roles).includes(12), false, 'the gate is no role');
        assert.equal(r.all.some((c) => c.index === 12), false, 'known by the roles\' activator, not stored');
        for (const build of [CAMBER, BUTTERFLY]) {
            const p = planLogicConditions(build, empty(), null);
            const gate = p.conditions[0];
            assert.ok(isGate(gate), 'camber or butterfly alone: gate too');
            assert.ok(p.conditions.filter((c) => c.role && c.role !== 'camberMid').every((c) => c.activatorId === gate.index));
        }
        const none = planLogicConditions({ ...VENTUS, butterfly: false, camberFlaps: false }, empty(), null);
        assert.equal(none.conditions.some(isGate), false, 'no role, no gate');
    });

    test('failsafe with the switches held: butterfly off, flaps neutral; link back: the switches count again', () => {
        for (const build of [VENTUS, CAMBER, BUTTERFLY]) {
            const r = planLogicConditions(build, empty(), null);
            const byIndex = Object.fromEntries(r.conditions.map((c) => [c.index, c]));
            const ch = normalizeBuild(build).channels;
            const state = (camber, butterfly, failsafe) => Object.fromEntries(Object.entries(r.ruleConditions).map(([role, i]) =>
                [role, lcValue(byIndex, i, { [rcChannelInput(ch.camber)]: camber, [rcChannelInput(ch.butterfly)]: butterfly, failsafe })]));
            const has = (role) => r.ruleConditions[role] !== undefined;
            for (const camber of [-1, 0, 1]) {
                const fs = state(camber, 1, true);
                assert.equal(Object.values(fs).filter(Boolean).length, has('camberMid') ? 1 : 0, `${camber}: only neutral`);
                if (has('camberMid')) assert.equal(fs.camberMid, true);
            }
            if (has('butterfly')) assert.equal(state(0, 1, false).butterfly, true, 'butterfly back');
            if (has('camberSpeed')) {
                assert.equal(state(1, -1, false).camberSpeed, true, 'speed back');
                assert.equal(state(-1, -1, false).camberThermal, true, 'thermal back');
            }
        }
    });

    test('second run: the gate stays, no second one, the gated roles are not written again', () => {
        const fc = empty();
        const first = planLogicConditions(VENTUS, fc, null);
        apply(fc, first);
        const second = planLogicConditions(VENTUS, fc, previous(first));
        assert.deepEqual(second.problems, []);
        assert.equal(second.conditions.some((c) => [4, 5, 7, 12].includes(c.index)), false);
        assert.deepEqual(second.clears, []);
        apply(fc, second);
        assert.equal(fc.filter(isGate).length, 1);
        assert.deepEqual([fc[4], fc[5], fc[7]].map((c) => c.activatorId), [12, 12, 12]);
        const third = planLogicConditions(VENTUS, fc, previous(second));
        assert.deepEqual([third.roles, third.conditions.some(isGate)], [first.roles, false]);
    });

    test('an older setup without gate gets it on the next run; channel and thresholds changed since stay', () => {
        const { fc, first } = olderSetup();
        fc[4] = { ...fc[4], operandAValue: 12, operandBValue: 1750 };
        fc[5] = { ...fc[5], operandAValue: 12, operandBValue: 1250 };
        const second = planLogicConditions(VENTUS, fc, previous(first));
        assert.deepEqual(second.problems, []);
        assert.ok(isGate(second.conditions[0]), 'gate first');
        assert.equal(second.conditions[0].index, 12);
        apply(fc, second);
        assert.deepEqual([fc[4], fc[5], fc[7]].map((c) => c.activatorId), [12, 12, 12]);
        assert.deepEqual(fields(fc[4]), [2, 1, 12, 0, 1750]);
        assert.deepEqual(fields(fc[5]), [3, 1, 12, 0, 1250]);
        assert.equal(second.all.find((c) => c.index === 4).activatorId, 12, 'stored as written');
        assert.equal(fc.filter(isGate).length, 1);
    });

    test('a gate added to an older setup since is taken over: no second gate', () => {
        const { fc, first } = olderSetup();
        // the gate in a free slot, the three roles on it
        const gate = 30;
        fc[gate] = lc(12, 2, 24);
        [4, 5, 7].forEach((i) => { fc[i] = { ...fc[i], activatorId: gate }; });
        const second = planLogicConditions(VENTUS, fc, previous(first));
        assert.equal(second.conditions.some((c) => isGate(c) || [4, 5, 7].includes(c.index)), false);
        apply(fc, second);
        assert.equal(fc.filter(isGate).length, 1);
        assert.deepEqual([fc[4], fc[5], fc[7]].map((c) => c.activatorId), [gate, gate, gate]);
    });

    test('a role on the user\'s own activator is left as it is', () => {
        const { fc, first } = olderSetup();
        fc[40] = lc(2, 2, 1, 0, 100);                // the user's: FLIGHT home distance > 100
        fc[7] = { ...fc[7], activatorId: 40 };
        const second = planLogicConditions(VENTUS, fc, previous(first));
        assert.equal(second.conditions.some((c) => c.index === 7), false, 'butterfly not written');
        assert.deepEqual(second.ungated, [7], 'told on Apply: not off in failsafe');
        apply(fc, second);
        assert.deepEqual([fc[4].activatorId, fc[5].activatorId, fc[7].activatorId], [12, 12, 40]);
        [4, 5].forEach((i) => { fc[i] = { ...fc[i], activatorId: 40 }; });
        fc[12] = { ...EMPTY };
        const third = planLogicConditions(VENTUS, fc, previous(second));
        assert.equal(third.conditions.some(isGate), false, 'no role left to gate: no gate');
        assert.deepEqual([third.ungated, planLogicConditions(VENTUS, empty(), null).ungated], [[4, 5, 7], []]);
    });

    test('a new gate never takes a former wizard slot something still refers to (it is true outside failsafe)', () => {
        for (const [build, slot] of [[{ ...VENTUS, butterfly: false }, 7], [{ ...VENTUS, motorLock: false }, 8]]) {
            const { fc, first } = olderSetup();
            fc[40] = lc(29, 0, 1200, 0, 0, slot);     // the user's override on the butterfly role / NOT(butterfly)
            const p = planLogicConditions(build, fc, previous(first));
            assert.deepEqual(p.problems, []);
            assert.notEqual(p.conditions.find(isGate).index, slot);
        }
    });

    test('one slot more: the gate counts towards the free slots, and never takes a slot something refers to', () => {
        const fc = empty();
        for (let i = 3; i < 64; i++) fc[i] = lc(2, 1, 9, 0, 1000 + i);   // the user's; free 0-2
        const p = planLogicConditions(CAMBER, fc, null);
        assert.deepEqual(p.problems.map((x) => [x.code, x.needed, x.free]), [['NO_FREE_LOGIC_CONDITIONS', 4, 3]]);
        const fc2 = empty();
        fc2[40] = lc(29, 0, 1200, 0, 0, 3);          // the user's override, activator: empty slot 3
        const q = planLogicConditions(CAMBER, fc2, null);
        assert.equal(q.conditions.find(isGate).index, 4);
    });

    test('the gate is never cleared; the previous roles\' gate serves other roles too', () => {
        const fc = empty();
        const first = planLogicConditions(VENTUS, fc, null);
        apply(fc, first);
        const off = planLogicConditions({ ...VENTUS, butterfly: false, camberFlaps: false }, fc, previous(first));
        assert.equal(off.clears.some((c) => c.index === 12), false, 'other readers (OSD, PIDs) are not known');
        // butterfly only (role 0, gate 1), then camber only: the gate is taken again, an almost full FC fits
        const bf = empty();
        const one = planLogicConditions(BUTTERFLY, bf, null);
        apply(bf, one);
        assert.deepEqual([one.roles, bf.findIndex(isGate)], [{ butterfly: 0 }, 1]);
        for (let i = 4; i < 64; i++) bf[i] = lc(2, 1, 9, 0, 1000 + i);   // the user's; free 2, 3 and the role's 0
        const two = planLogicConditions(CAMBER, bf, previous(one));
        assert.deepEqual(two.problems, []);
        apply(bf, two);
        assert.deepEqual([bf.filter(isGate).length, bf[two.roles.camberSpeed].activatorId, bf[two.roles.camberThermal].activatorId], [1, 1, 1]);
    });

    test('the Programming tab locks the wizard\'s gate as the failsafe gate', () => {
        const fc = empty();
        const first = planLogicConditions(VENTUS, fc, null);
        apply(fc, first);
        const owners = lcOwners({ lc: first.all, lcRoles: first.roles, lcRules: first.ruleConditions }, (i) => fc[i]);
        assert.deepEqual(owners.get(12), { kind: 'modes', role: 'failsafeGate' });
    });
});
