#!/usr/bin/env node
/**
 * Control surface deflections (js/servoDeflections.js): current values of every function
 * from the FC's mixer, and the mixer that reaches set values.
 *
 * Expected values by hand from the firmware mix (inav maintenance-10.x servos.c:840-871):
 *   s = sum over the rules of trunc(input x rate / 100), s = trunc(servo rate x s / 100),
 *   s = trunc(float(s x scale)) with scale = (max - middle) / 500 for s > 0, else
 *   (middle - min) / 500, as floats (servos.c:155-156); output = s + middle, clamped to
 *   min / max. Full inputs 500 (stick, RC, MAX), a rule with a false condition gets input 0;
 *   the logic conditions evaluated as the firmware does (logic_condition.c:122-164).
 * The planner puts each endpoint on the outermost target of its side, so the outermost
 * function of a side gets weight 100 (servo rate +-100) and the others
 * deflection / (5 us x scale), rounded.
 * Build: 1 aileron and 1 flap per wing (differential by rules, ratio 0.6), butterfly,
 * camber flaps, full span ailerons 30, snap flaps 30, conventional tail, wing spoilers.
 * Generator weights: aileron up 100 / down 60 / butterfly MAX 32, flap roll 30, snap 30,
 * camber speed MAX 10, thermal MAX -20, flap butterfly MAX -40, elevator -100 (butterfly
 * MAX -4), rudder -100, spoiler RC 100. Triggers: camber channel > 1666 speed, < 1333
 * thermal, NOR neutral; butterfly channel > 1666; butterfly before camber.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { generate, buildMixer, wizardLogicConditions, rcChannelInput, SW_INPUT, LC } from '../js/servoWizardGenerator.js';
import { currentDeflections, planDeflections, deflectionGroups, planGroups, holdTargets, rampToward, RAMP_MS, RAMP_STEP_US } from '../js/servoDeflections.js';

const BUILD = { ailerons: 1, differential: 'rules', differentialRatio: 0.6, flaps: 1, butterfly: true, camberFlaps: true,
    fullSpanAilerons: true, snapFlaps: true, tail: 'conventional', spoilers: 'wing', drive: 'nose' };
const OFFSET = 200;

// The FC after a wizard run: right side servos measured +1, left side -1
function fcAfterWizard(build = BUILD) {
    const g = generate(build);
    const empty = Array.from({ length: 64 }, () => ({ enabled: 0, activatorId: -1, operation: 0, operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 }));
    const lc = wizardLogicConditions(build, empty);
    const logicConditions = empty.map((c, i) => lc.conditions.find((x) => x.index === i) || c);
    const assignment = g.surfaces.map((s) => ({ surface: s.id, measured: s.side === 'L' ? -1 : 1 }));
    const m = buildMixer(g, assignment, { conditions: lc.ruleConditions });
    const servoOf = Object.fromEntries(assignment.map((a, p) => [a.surface, m.servos[p].index]));
    const servoConfig = Object.fromEntries(m.servos.map((s) => [s.index, { min: s.min, max: s.max, middle: s.middle, rate: s.rate }]));
    const rules = m.rules.map((r) => ({ target: r.target, input: r.input, rate: r.rate, speed: 0, condition: r.condition }));
    return { generated: g, servoOf, servoConfig, rules, logicConditions, flaperonOffset: OFFSET, ruleConditions: lc.ruleConditions };
}

// Firmware value of a logic condition (logic_condition.c:122-164, operands :1117-1134),
// RC channel n at 1500 + 500 x its input
function lcValue(lcs, i, inputs) {
    const c = lcs[i];
    if (!c || !c.enabled) return false;
    const operand = (type, value) => (type === LC.OPERAND_RC_CHANNEL ? 1500 + 500 * (inputs[rcChannelInput(value)] || 0)
        : type === LC.OPERAND_LC ? (lcValue(lcs, value, inputs) ? 1 : 0) : value);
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

// Independent firmware mix for the check (not the module's), line by line after servos.c:
// the rule list ends at the first rate 0 (:170), int32 / 100 truncates (:840, :848), the
// scale factors are floats (:155-156), the float product is cast to int16 (:855-859)
function firmware(fc, servo, inputs) {
    const cfg = fc.servoConfig[servo];
    const f32 = Math.fround;
    let s = 0;
    for (const r of fc.rules) {
        if (!r.rate) break;
        if (r.target !== servo) continue;
        let raw = r.input === SW_INPUT.MAX ? 500 : r.input === SW_INPUT.FEATURE_FLAPS ? OFFSET * (inputs[r.input] || 0) : 500 * (inputs[r.input] || 0);
        if (r.condition >= 0 && !lcValue(fc.logicConditions, r.condition, inputs)) raw = 0;
        s += Math.trunc(raw * r.rate / 100);
    }
    s = Math.trunc(cfg.rate * s / 100);
    const scaleMax = f32((cfg.max - cfg.middle) / 500);
    const scaleMin = f32((cfg.middle - cfg.min) / 500);
    s = Math.trunc(f32(s * (s > 0 ? scaleMax : scaleMin)));
    return Math.max(cfg.min, Math.min(cfg.max, s + cfg.middle));
}

// Channels and rule conditions of the build (channels: spoiler 8, camber 9, butterfly 10)
const CH = generate(BUILD).build.channels;
const CAMBER = rcChannelInput(CH.camber);
const BF = rcChannelInput(CH.butterfly);
const RC = fcAfterWizard().ruleConditions;

const values = (rows) => Object.fromEntries(rows.map((r) => [r.surface, Object.fromEntries(r.functions.map((f) => [f.id, f.value]))]));
const ROLL_R = { [SW_INPUT.STABILIZED_ROLL]: 1, [SW_INPUT.STABILIZED_ROLL_PLUS]: 1 };
const ROLL_L = { [SW_INPUT.STABILIZED_ROLL]: -1, [SW_INPUT.STABILIZED_ROLL_MINUS]: -1 };
const PITCH_BACK = { [SW_INPUT.STABILIZED_PITCH]: -1, [SW_INPUT.STABILIZED_PITCH_MINUS]: -1 };
const PITCH_FWD = { [SW_INPUT.STABILIZED_PITCH]: 1, [SW_INPUT.STABILIZED_PITCH_PLUS]: 1 };

describe('current deflections from the wizard mixer', () => {
    const fc = fcAfterWizard();
    const v = values(currentDeflections(fc));

    test('rows and functions per surface, in table order', () => {
        const rows = currentDeflections(fc);
        assert.deepEqual(rows.map((r) => [r.surface, r.functions.map((f) => f.id)]), [
            ['flap1L', ['fullSpan', 'snap', 'speed', 'thermal', 'brake']],
            ['aileron1L', ['up', 'down', 'brake']],
            ['spoilerL', ['retracted', 'extended']],
            ['flap1R', ['fullSpan', 'snap', 'speed', 'thermal', 'brake']],
            ['aileron1R', ['up', 'down', 'brake']],
            ['spoilerR', ['retracted', 'extended']],
            ['elevator', ['up', 'down']],
            ['rudder', ['left', 'right']],
        ]);
        assert.deepEqual(rows.find((r) => r.surface === 'aileron1R').functions.map((f) => f.group), ['surface', 'surface', 'butterfly']);
    });

    test('right aileron (+1): up 1500 + 500 = 2000, down 1500 - 300 = 1200, butterfly up 1500 + 200 x 0.8 = 1660', () => {
        assert.deepEqual(v.aileron1R, { up: 2000, down: 1200, brake: 1660 });
    });

    test('left aileron (-1): mirrored outputs 1000, 1800, 1340', () => {
        assert.deepEqual(v.aileron1L, { up: 1000, down: 1800, brake: 1340 });
    });

    test('right flap: full span 30 %, snap 30 %, speed +50 us, thermal -100 us, braking -200 us', () => {
        assert.deepEqual(v.flap1R, { fullSpan: 30, snap: 30, speed: 1550, thermal: 1400, brake: 1300 });
    });

    test('elevator up 2000 (stick back), down 1000; rudder left 1000, right 2000; spoiler 1000 / 2000', () => {
        assert.deepEqual(v.elevator, { up: 2000, down: 1000 });
        assert.deepEqual(v.rudder, { left: 1000, right: 2000 });
        assert.deepEqual(v.spoilerR, { retracted: 1000, extended: 2000 });
    });
});

describe('plan for set deflections', () => {
    const fc = fcAfterWizard();
    const targets = {
        aileron1R: { up: 1650, down: 1400, brake: 1600 },
        aileron1L: { up: 1350, down: 1600, brake: 1400 },
        flap1R: { fullSpan: 25, snap: 10, speed: 1530, thermal: 1420, brake: 1250 },
        elevator: { up: 1700, down: 1350 },
        rudder: { left: 1300, right: 1700 },
        spoilerR: { retracted: 1100, extended: 1800 },
    };
    const plan = planDeflections(fc, targets);
    const after = { ...fc, rules: plan.rules, servoConfig: { ...fc.servoConfig, ...Object.fromEntries(plan.servos.map((s) => [s.index, s])) } };
    const s = (id) => fc.servoOf[id];
    const rulesOf = (id) => plan.rules.filter((r) => r.target === s(id)).map((r) => [r.input, r.rate, r.condition]);

    test('no problems; every target reached exactly (all multiples of the weight step)', () => {
        assert.deepEqual(plan.problems, []);
        for (const [surface, fns] of Object.entries(targets)) {
            for (const [fn, value] of Object.entries(fns)) assert.equal(plan.achieved[surface][fn], value, `${surface} ${fn}`);
        }
    });

    // endpoints 1400 / 1650: scaleMax 150 / 500 = 0.3, scaleMin 100 / 500 = 0.2
    test('right aileron: up and down are the endpoints (weight 100 each), butterfly 100 / (5 x 0.3) = 66.7 -> 67 on the butterfly trigger', () => {
        assert.deepEqual(rulesOf('aileron1R'), [[SW_INPUT.STABILIZED_ROLL_PLUS, 100, -1], [SW_INPUT.STABILIZED_ROLL_MINUS, 100, -1], [SW_INPUT.MAX, 67, RC.butterfly]]);
        // 500 x 67 / 100 = 335, x 0.3 = 100.5 -> 100: 1600; roll right 500 x 0.3 = 150: 1650; roll left -500 x 0.2 = -100: 1400
        assert.equal(firmware(after, s('aileron1R'), { [BF]: 1 }), 1600);
        assert.equal(firmware(after, s('aileron1R'), ROLL_R), 1650);
        assert.equal(firmware(after, s('aileron1R'), ROLL_L), 1400);
    });

    test('left aileron (servo reversed, endpoints 1350 / 1600): same weights, the generator signs kept', () => {
        assert.deepEqual(rulesOf('aileron1L'), [[SW_INPUT.STABILIZED_ROLL_MINUS, -100, -1], [SW_INPUT.STABILIZED_ROLL_PLUS, -100, -1], [SW_INPUT.MAX, 67, RC.butterfly]]);
        // butterfly: 335 x -1 = -335, x 0.3 = -100.5 -> -100 (truncated toward zero): 1400
        assert.equal(firmware(after, s('aileron1L'), { [BF]: 1 }), 1400);
        assert.equal(firmware(after, s('aileron1L'), ROLL_L), 1350);
        assert.equal(firmware(after, s('aileron1L'), ROLL_R), 1600);
    });

    test('elevator up 200 us and down 150 us: the endpoints 1700 / 1350 give both, one rule -100; butterfly compensation keeps its us', () => {
        // compensation -4 at scaleMin 1 was -20 us; at scaleMin 0.3: -4 x 1 / 0.3 = -13.3 -> -13
        assert.deepEqual(rulesOf('elevator'), [[SW_INPUT.STABILIZED_PITCH, -100, -1], [SW_INPUT.MAX, -13, RC.butterfly]]);
        // 500 x -13 / 100 = -65, x 0.3 = -19.5 -> -19: 1481 (before 1480)
        assert.equal(firmware(after, s('elevator'), { [BF]: 1 }), 1481);
        assert.equal(firmware(after, s('elevator'), PITCH_BACK), 1700);
        assert.equal(firmware(after, s('elevator'), PITCH_FWD), 1350);
    });

    test('rudder 200 us both ways: endpoints 1300 / 1700, one rule -100', () => {
        assert.deepEqual(rulesOf('rudder'), [[SW_INPUT.STABILIZED_YAW, -100, -1]]);
        assert.equal(firmware(after, s('rudder'), { [SW_INPUT.STABILIZED_YAW]: -1, [SW_INPUT.STABILIZED_YAW_MINUS]: -1 }), 1700);
    });

    // endpoints 1625 (full span 25 % = 125 us up) / 1250 (butterfly): scaleMax 0.25, scaleMin 0.5
    test('right flap: full span 125 / (5 x 0.25) = 100 up, 125 / 2.5 = 50 down; snap 50 / 1.25 = 40, 50 / 2.5 = 20; speed 30 / 1.25 = 24, thermal -80 / 2.5 = -32, butterfly -250 / 2.5 = -100', () => {
        assert.deepEqual(rulesOf('flap1R'), [
            [SW_INPUT.STABILIZED_ROLL_PLUS, 100, RC.camberMid], [SW_INPUT.STABILIZED_ROLL_MINUS, 50, RC.camberMid],
            [SW_INPUT.STABILIZED_PITCH_PLUS, 40, RC.camberMid], [SW_INPUT.STABILIZED_PITCH_MINUS, 20, RC.camberMid],
            [SW_INPUT.MAX, -100, RC.butterfly], [SW_INPUT.MAX, 24, RC.camberSpeed], [SW_INPUT.MAX, -32, RC.camberThermal]]);
        // full span both ways 125 us, snap both ways 50 us
        assert.equal(firmware(after, s('flap1R'), ROLL_L), 1375);
        assert.equal(firmware(after, s('flap1R'), PITCH_BACK), 1450);
        assert.equal(firmware(after, s('flap1R'), PITCH_FWD), 1550);
        const camber = CAMBER;
        assert.equal(firmware(after, s('flap1R'), { [camber]: 1 }), 1530);
        assert.equal(firmware(after, s('flap1R'), { [camber]: -1 }), 1420);
        assert.equal(firmware(after, s('flap1R'), { [BF]: 1 }), 1250);
        // butterfly before camber: on speed and with butterfly on only the butterfly position
        assert.equal(firmware(after, s('flap1R'), { [camber]: 1, [BF]: 1 }), 1250);
        // roll in neutral: 25 % of 500 = 125 us; with the switch on speed no roll, only the camber
        assert.equal(firmware(after, s('flap1R'), ROLL_R), 1625);
        assert.equal(firmware(after, s('flap1R'), { ...ROLL_R, [camber]: 1 }), 1530);
    });

    test('right spoiler: middle (1100 + 1800) / 2 = 1450, endpoints 1100 / 1800 (scale 0.7 both), RC rule 100', () => {
        const sp = plan.servos.find((x) => x.index === s('spoilerR'));
        assert.deepEqual([sp.middle, sp.min, sp.max], [1450, 1100, 1800]);
        assert.deepEqual(rulesOf('spoilerR').map((r) => r[1]), [100]);
        // 500 x 0.7 in float is 350 (not 349): 1800
        const ch = rcChannelInput(generate(BUILD).build.channels.spoiler);
        assert.equal(firmware(after, s('spoilerR'), { [ch]: 1 }), 1800);
        assert.equal(firmware(after, s('spoilerR'), { [ch]: -1 }), 1100);
    });

    test('endpoints are the extremes of the targets: right aileron 1400..1650, right flap 1250..1625, elevator 1350..1700', () => {
        const ep = (id) => { const x = plan.servos.find((y) => y.index === s(id)); return [x.min, x.max]; };
        assert.deepEqual(ep('aileron1R'), [1400, 1650]);
        assert.deepEqual(ep('flap1R'), [1250, 1625]);
        assert.deepEqual(ep('elevator'), [1350, 1700]);
    });

    test('rules of other servos and their order stay; untouched values stay as they were (within one weight step)', () => {
        const untouched = values(currentDeflections(fc));
        // left flap: its endpoints move to 1700 (butterfly) / 1350 (full span 30 % = 150 us), so speed
        // 50 us at scaleMin 0.3 needs 33.3 -> 33: -165 x 0.3 = -49.5 -> -49, 1451 instead of 1450
        assert.deepEqual(plan.achieved.flap1L, { ...untouched.flap1L, speed: 1451 });
        assert.deepEqual(plan.achieved.spoilerL, untouched.spoilerL);
    });
});

describe('what goes wrong', () => {
    const fc = fcAfterWizard();

    test('a value on the wrong side of the middle is reported', () => {
        const p = planDeflections(fc, { aileron1R: { up: 1400 } });
        assert.deepEqual(p.problems.filter((x) => x.code === 'WRONG_SIDE').map((x) => [x.surface, x.fn]), [['aileron1R', 'up']]);
    });

    test('0 % snap drops the rule (rate 0 would end the list on the FC)', () => {
        const p = planDeflections(fc, { flap1R: { snap: 0 } });
        assert.equal(p.rules.some((r) => r.target === fc.servoOf.flap1R && r.input === SW_INPUT.STABILIZED_PITCH), false);
        assert.ok(p.rules.every((r) => r.rate !== 0));
    });

    test('camber of an older run (rule on the RC channel, no MAX rules): the new position is not reached', () => {
        const old = { ...fc, rules: fc.rules.filter((r) => !(r.input === SW_INPUT.MAX)).concat([{ target: fc.servoOf.flap1R, input: rcChannelInput(generate(BUILD).build.channels.camber), rate: 50, speed: 0, condition: -1 }]) };
        const p = planDeflections(old, { flap1R: { speed: 1530 } });
        assert.ok(p.problems.some((x) => x.code === 'NOT_REACHED' && x.surface === 'flap1R' && x.fn === 'speed'), JSON.stringify(p.problems));
    });

    test('the outermost value of a side is its endpoint, reached exactly; a value between weight steps is rounded, within the tolerance', () => {
        const p = planDeflections(fc, { aileron1R: { up: 1652 } });
        assert.equal(p.achieved.aileron1R.up, 1652);
        assert.deepEqual(p.problems, []);
        // butterfly 101 us at scaleMax 0.3: 101 / 1.5 = 67.3 -> 67, 335 x 0.3 = 100.5 -> 100: 1600
        const q = planDeflections(fc, { aileron1R: { up: 1650, down: 1400, brake: 1601 } });
        assert.equal(q.achieved.aileron1R.brake, 1600);
        assert.deepEqual(q.problems, []);
    });
});

// Two axes on one surface. V-tail panel: pitch -50, yaw +50 right / -50 left (generator);
// elevon: roll +-50, pitch -50 (js/model.js presets 8 and 27).
describe('V-tail and elevons', () => {
    test('V-tail right panel (+1): up 1750, down 1250, yaw left 1750, yaw right 1250; endpoints 1700 / 1350, yaw split', () => {
        const fc = fcAfterWizard({ ailerons: 1, tail: 'vtail', drive: 'nose' });
        assert.deepEqual(values(currentDeflections(fc)).vtailR, { up: 1750, down: 1250, yawLeft: 1750, yawRight: 1250 });
        const p = planDeflections(fc, { vtailR: { up: 1700, down: 1350, yawLeft: 1600, yawRight: 1450 } });
        assert.deepEqual(p.problems, []);
        const rules = p.rules.filter((r) => r.target === fc.servoOf.vtailR).map((r) => [r.input, r.rate]);
        // scaleMax 0.4, scaleMin 0.3: pitch up and down are the endpoints, -100; yaw left 100 / 2 = 50 on
        // YAW_PLUS, right 50 / 1.5 = 33.3 -> 33 on YAW_MINUS
        assert.deepEqual(rules, [[SW_INPUT.STABILIZED_PITCH, -100], [SW_INPUT.STABILIZED_YAW_PLUS, 50], [SW_INPUT.STABILIZED_YAW_MINUS, 33]]);
        const after = { ...fc, rules: p.rules, servoConfig: { ...fc.servoConfig, ...Object.fromEntries(p.servos.map((s) => [s.index, s])) } };
        // -500 x 33 / 100 = -165, x 0.3 = -49.5 -> -49: 1451 (1 us off, the rounding of the weight)
        assert.equal(firmware(after, fc.servoOf.vtailR, { [SW_INPUT.STABILIZED_YAW]: -1, [SW_INPUT.STABILIZED_YAW_MINUS]: -1 }), 1451);
        assert.equal(firmware(after, fc.servoOf.vtailR, PITCH_BACK), 1700);
    });

    test('elevon right (+1): endpoints 1350 / 1650 (0.3 both), one rule per axis, pitch -100, roll 100 / 1.5 = 66.7 -> 67', () => {
        const fc = fcAfterWizard({ ailerons: 1, tail: 'none', drive: 'pusher' });
        assert.deepEqual(values(currentDeflections(fc)).elevon1R, { up: 1750, down: 1250, rollUp: 1750, rollDown: 1250 });
        const p = planDeflections(fc, { elevon1R: { up: 1650, down: 1350, rollUp: 1600, rollDown: 1400 } });
        assert.deepEqual(p.problems, []);
        assert.deepEqual(p.rules.filter((r) => r.target === fc.servoOf.elevon1R).map((r) => [r.input, r.rate]),
            [[SW_INPUT.STABILIZED_ROLL, 67], [SW_INPUT.STABILIZED_PITCH, -100]]);
        const sv = p.servos.find((s) => s.index === fc.servoOf.elevon1R);
        assert.deepEqual([sv.min, sv.max], [1350, 1650]);
    });
});

// Throws Wizard page: one box per surface, both sides alike, values in % of 500 us
describe('boxes per surface in %', () => {
    const fc = fcAfterWizard();
    const groups = deflectionGroups(fc);
    const vals = Object.fromEntries(groups.map((g) => [g.key, Object.fromEntries(g.functions.map((f) => [f.id, f.value]))]));

    test('one box per surface, left and right together, in build order', () => {
        assert.deepEqual(groups.map((g) => [g.key, g.surfaces]), [
            ['flap1', ['flap1L', 'flap1R']], ['aileron1', ['aileron1L', 'aileron1R']], ['spoiler', ['spoilerL', 'spoilerR']],
            ['elevator', ['elevator']], ['rudder', ['rudder']]]);
        assert.ok(groups.every((g) => g.functions.every((f) => !f.differs)));
    });

    test('generator values in %: aileron up 500 / 5 = 100, down 300 / 5 = 60, butterfly 160 / 5 = 32', () => {
        assert.deepEqual(vals.aileron1, { up: 100, down: 60, brake: 32 });
    });

    test('flap: full span 30, snap 30, speed 50 / 5 = 10, thermal 100 / 5 = 20, butterfly 200 / 5 = 40', () => {
        assert.deepEqual(vals.flap1, { fullSpan: 30, snap: 30, speed: 10, thermal: 20, brake: 40 });
    });

    test('30 % up, 20 % down, 20 % butterfly: right 1650 / 1400 / 1600, left mirrored 1350 / 1600 / 1400, same rules as in us', () => {
        const p = planGroups(fc, { aileron1: { up: 30, down: 20, brake: 20 } });
        assert.deepEqual(p.problems, []);
        assert.deepEqual(p.achieved.aileron1R, { up: 1650, down: 1400, brake: 1600 });
        assert.deepEqual(p.achieved.aileron1L, { up: 1350, down: 1600, brake: 1400 });
        assert.deepEqual(p.rules.filter((r) => r.target === fc.servoOf.aileron1R).map((r) => [r.input, r.rate]),
            [[SW_INPUT.STABILIZED_ROLL_PLUS, 100], [SW_INPUT.STABILIZED_ROLL_MINUS, 100], [SW_INPUT.MAX, 67]]);
    });

    test('spoiler 80 % retracted, 60 % extended: middle moves to 1450 (right) / 1550 (left), reopened with the old middle as reference it shows 80 / 60 again', () => {
        const p = planGroups(fc, { spoiler: { retracted: 80, extended: 60 } });
        assert.deepEqual(p.problems, []);
        const mid = (id) => p.servos.find((x) => x.index === fc.servoOf[id]).middle;
        assert.deepEqual([mid('spoilerR'), mid('spoilerL')], [1450, 1550]);
        assert.deepEqual(p.ref, { [fc.servoOf.spoilerL]: 1500, [fc.servoOf.spoilerR]: 1500 });
        const after = { ...fc, rules: p.rules, servoConfig: { ...fc.servoConfig, ...Object.fromEntries(p.servos.map((x) => [x.index, x])) } };
        const again = deflectionGroups(after, p.ref).find((g) => g.key === 'spoiler');
        assert.deepEqual(again.functions.map((f) => [f.id, f.value]), [['retracted', 80], ['extended', 60]]);
        assert.equal(firmware(after, fc.servoOf.spoilerL, { [rcChannelInput(generate(BUILD).build.channels.spoiler)]: -1 }), 1900);
    });

    test('hold for the unlocked slider: roll functions on the right side only, the others on both, each its own way', () => {
        // roll: one side (both alike would look like camber)
        assert.deepEqual(holdTargets(fc, 'aileron1', 'up', 30), [{ index: fc.servoOf.aileron1R, us: 1650 }]);
        assert.deepEqual(holdTargets(fc, 'flap1', 'fullSpan', 30), [{ index: fc.servoOf.flap1R, us: 1650 }]);
        // butterfly and snap: both sides alike
        assert.deepEqual(holdTargets(fc, 'flap1', 'brake', 50), [{ index: fc.servoOf.flap1L, us: 1750 }, { index: fc.servoOf.flap1R, us: 1250 }]);
        assert.deepEqual(holdTargets(fc, 'flap1', 'snap', 20), [{ index: fc.servoOf.flap1L, us: 1600 }, { index: fc.servoOf.flap1R, us: 1400 }]);
    });

    test('several aileron segments: the outer box first', () => {
        const fc2 = fcAfterWizard({ ailerons: 2, aileronFactors: [80, 100], flaps: 0, tail: 'conventional', drive: 'nose' });
        assert.deepEqual(deflectionGroups(fc2).map((g) => g.key), ['aileron2', 'aileron1', 'elevator', 'rudder']);
    });

    test('sides that differ now (one side trimmed) are flagged and become equal on saving', () => {
        const trimmed = { ...fc, rules: fc.rules.map((r) => (r.target === fc.servoOf.aileron1L && r.input === SW_INPUT.STABILIZED_ROLL_MINUS ? { ...r, rate: -90 } : r)) };
        const g = deflectionGroups(trimmed).find((x) => x.key === 'aileron1');
        assert.deepEqual(g.functions.find((f) => f.id === 'up'), { id: 'up', unit: 'us', value: 95, differs: true });
        const p = planGroups(trimmed, {});
        assert.equal(p.achieved.aileron1L.up, 1500 - 5 * 95);
        assert.equal(p.achieved.aileron1R.up, 1500 + 5 * 95);
    });
});

describe('slow servo movement', () => {
    test('at most 10 us per 50 ms step (200 us/s), exactly onto the goal, both ways', () => {
        assert.equal(RAMP_STEP_US * 1000 / RAMP_MS, 200);
        assert.equal(rampToward(1500, 1650), 1510);
        assert.equal(rampToward(1645, 1650), 1650);
        assert.equal(rampToward(1500, 1350), 1490);
        assert.equal(rampToward(1500, 1500), 1500);
        // 500 us of travel take 50 steps = 2.5 s
        let pos = 1500, n = 0;
        while (pos !== 2000) { pos = rampToward(pos, 2000); n++; }
        assert.equal(n, 50);
    });
});

describe('flaperons in the Throws Wizard', () => {
    test('ailerons get speed and thermal: right outer 1500 + 50 / 1500 - 100, set speed 12 % -> MAX 12', () => {
        const fc = fcAfterWizard({ ailerons: 1, flaps: 0, tail: 'conventional', drive: 'nose', flaperons: true });
        const v = values(currentDeflections(fc));
        assert.deepEqual(v.aileron1R, { up: 2000, down: 1200, speed: 1550, thermal: 1400 });
        const p = planGroups(fc, { aileron1: { speed: 12 } });
        assert.deepEqual(p.problems, []);
        const speed = p.rules.find((r) => r.target === fc.servoOf.aileron1R && r.input === SW_INPUT.MAX && r.rate > 0);
        assert.equal(speed.rate, 12);
        assert.equal(p.achieved.aileron1R.speed, 1560);
        assert.equal(p.achieved.aileron1L.speed, 1440, 'left mirrored');
    });
});

describe('the 3D model follows the slider', () => {
    test('share of the full throw: roll on the right side only, butterfly on both', async () => {
        const { surfaceDeflections } = await import('../js/servoDeflections.js');
        const fc = fcAfterWizard();
        assert.deepEqual(surfaceDeflections(fc, 'aileron1', 'up', 30), { aileron1R: 0.3 });
        assert.deepEqual(surfaceDeflections(fc, 'aileron1', 'down', 50), { aileron1R: -0.5 });
        // butterfly: flaps down on both sides; ailerons up on both
        assert.deepEqual(surfaceDeflections(fc, 'flap1', 'brake', 40), { flap1L: -0.4, flap1R: -0.4 });
        assert.deepEqual(surfaceDeflections(fc, 'aileron1', 'brake', 40), { aileron1L: 0.4, aileron1R: 0.4 });
        // full span ailerons: roll right, the right flap up
        assert.deepEqual(surfaceDeflections(fc, 'flap1', 'fullSpan', 30), { flap1R: 0.3 });
        assert.deepEqual(surfaceDeflections(fc, 'rudder', 'right', 100), { rudder: 1 });
        assert.deepEqual(surfaceDeflections(fc, 'nope', 'up', 10), {});
    });
});

// The firmware scales every rule by the endpoint of its side (servos.c:155-156, :855-859)
describe('endpoints scale the mix (firmware model)', () => {
    const fc = fcAfterWizard();
    const R = fc.servoOf.aileron1R;
    const withServo = (patch, rules = fc.rules) => ({ ...fc, rules, servoConfig: { ...fc.servoConfig, [R]: { ...fc.servoConfig[R], ...patch } } });

    test('ROLL_PLUS 30 with endpoints 1400 / 1650: 150 x 0.3 = 45, so 1545 and not 1650 (the unscaled sum)', () => {
        const rules = [{ target: R, input: SW_INPUT.STABILIZED_ROLL_PLUS, rate: 30, speed: 0, condition: -1 }];
        assert.equal(firmware(withServo({ min: 1400, max: 1650 }, rules), R, ROLL_R), 1545);
    });

    test('current values read through the endpoints: 1200 / 1900 gives up 1900, down 1500 - 300 x 0.6 = 1320, butterfly 1500 + 160 x 0.8 = 1628', () => {
        const v = values(currentDeflections(withServo({ min: 1200, max: 1900 })));
        assert.deepEqual(v.aileron1R, { up: 1900, down: 1320, brake: 1628 });
    });

    // servo rate 50 (and 125): every weight x 100 / |rate|; before, the targets were never reached
    for (const [rate, roll, brake, brakeOut] of [
        // 50: 150 / (5 x 0.5 x 0.3) = 200; butterfly 100 / 0.75 = 133.3 -> 133: 665 x 50 / 100 = 332, x 0.3 = 99.6 -> 99
        [50, 200, 133, 1599],
        // 125: 150 / (6.25 x 0.3) = 80; butterfly 53.3 -> 53: 265 x 125 / 100 = 331, x 0.3 = 99.3 -> 99
        [125, 80, 53, 1599],
    ]) {
        test(`servo rate ${rate}: weights ${roll} / ${brake}, the targets reached, no NOT_REACHED`, () => {
            const f = withServo({ rate });
            const p = planDeflections(f, { aileron1R: { up: 1650, down: 1400, brake: 1600 } });
            assert.deepEqual(p.problems, []);
            assert.deepEqual(p.rules.filter((r) => r.target === R).map((r) => [r.input, r.rate]),
                [[SW_INPUT.STABILIZED_ROLL_PLUS, roll], [SW_INPUT.STABILIZED_ROLL_MINUS, roll], [SW_INPUT.MAX, brake]]);
            const after = { ...f, rules: p.rules, servoConfig: { ...f.servoConfig, ...Object.fromEntries(p.servos.map((x) => [x.index, x])) } };
            assert.equal(firmware(after, R, ROLL_R), 1650);
            assert.equal(firmware(after, R, ROLL_L), 1400);
            assert.equal(firmware(after, R, { [BF]: 1 }), brakeOut);
        });
    }

    test('round trip: plan, then the firmware output of every function is the target within half a weight step + 3 us', () => {
        const T = { aileron1R: { up: 1650, down: 1400, brake: 1600 }, elevator: { up: 1700, down: 1350 }, rudder: { left: 1300, right: 1750 } };
        const E = fc.servoOf.elevator;
        const D = fc.servoOf.rudder;
        const inputsOf = {
            aileron1R: { up: ROLL_R, down: ROLL_L, brake: { [BF]: 1 } },
            elevator: { up: PITCH_BACK, down: PITCH_FWD },
            rudder: { left: { [SW_INPUT.STABILIZED_YAW]: 1, [SW_INPUT.STABILIZED_YAW_PLUS]: 1 }, right: { [SW_INPUT.STABILIZED_YAW]: -1, [SW_INPUT.STABILIZED_YAW_MINUS]: -1 } },
        };
        for (const rate of [100, 80, 50, 125]) {
            for (const [min, max] of [[1000, 2000], [1100, 1900], [1250, 1800]]) {
                const cfg = (i) => ({ ...fc.servoConfig[i], min, max, rate: Math.sign(fc.servoConfig[i].rate) * rate });
                const f = { ...fc, servoConfig: { ...fc.servoConfig, [R]: cfg(R), [E]: cfg(E), [D]: cfg(D) } };
                const p = planDeflections(f, T);
                assert.deepEqual(p.problems, [], `rate ${rate} ${min}..${max}`);
                const after = { ...f, rules: p.rules, servoConfig: { ...f.servoConfig, ...Object.fromEntries(p.servos.map((x) => [x.index, x])) } };
                for (const [surface, fns] of Object.entries(T)) {
                    const sv = after.servoConfig[fc.servoOf[surface]];
                    for (const [fn, target] of Object.entries(fns)) {
                        const side = target > sv.middle ? sv.max - sv.middle : sv.middle - sv.min;
                        const tol = 2.5 * rate / 100 * side / 500 + 3;
                        const out = firmware(after, fc.servoOf[surface], inputsOf[surface][fn]);
                        assert.ok(Math.abs(out - target) <= tol, `rate ${rate} ${min}..${max} ${surface} ${fn}: ${out} vs ${target}`);
                    }
                }
            }
        }
    });

    test('full span and snap count in output: endpoints from the camber positions alone would cut them, the % points widen them', () => {
        // right flap: speed 1520 is the only us target above the middle, full span 40 % = 200 us
        const p = planDeflections(fc, { flap1R: { fullSpan: 40, snap: 0, speed: 1520, thermal: 1450, brake: 1300 } });
        assert.deepEqual(p.problems, []);
        const sv = p.servos.find((x) => x.index === fc.servoOf.flap1R);
        assert.deepEqual([sv.min, sv.max], [1300, 1700]);
        const after = { ...fc, rules: p.rules, servoConfig: { ...fc.servoConfig, [sv.index]: sv } };
        // scaleMax 0.4, scaleMin 0.4: roll 200 / 2 = 100 both ways; speed 20 / 2 = 10
        assert.equal(firmware(after, sv.index, ROLL_R), 1700);
        assert.equal(firmware(after, sv.index, ROLL_L), 1300);
        assert.equal(firmware(after, sv.index, { [CAMBER]: 1 }), 1520);
        assert.equal(p.achieved.flap1R.fullSpan, 40);
    });
});
