'use strict';

/*
 * Control surface deflections (Mixer tab, Throws Wizard):
 * per surface of a servo wizard build the output at full deflection of each of its
 * functions in us (the page shows them in %, below), and the mixer that reaches them.
 *
 * The firmware mixes (servos.c:840-874), in integers:
 *   servo = sum(input x rule rate / 100)            per rule, truncated (:840)
 *   servo = servo x servo rate / 100                truncated (:848)
 *   servo = servo x scaleMax (servo > 0) or x scaleMin (else), float, truncated (:855-859)
 *   output = servo + middle, clamped to min / max   (:864-871)
 * with scaleMax = (max - middle) / 500 and scaleMin = (middle - min) / 500 as floats
 * (servos.c:155-156): the endpoints scale every rule on their side of the middle. A rule
 * whose logic condition is false gets input 0 (servos.c:821-823). Full inputs
 * (servos.c:677-694): stick axes +-500, their _PLUS / _MINUS halves 0..500 / -500..0,
 * RC channels +-500 (1000 / 2000 us), MAX 500, FEATURE FLAPS = flaperon_throw_offset while
 * the FLAPERON mode is on.
 *
 * Generator convention (js/servoWizardGenerator.js): a surface's positive direction is
 * flap / elevon / aileron trailing edge up, rudder trailing edge right, ext extended;
 * the servo rate (+-100) maps that to the output side above middle. Functions:
 *   up / down        trailing edge up / down at full stick (ailerons, elevator, elevons
 *                    and V-tail panels for pitch; rollUp / rollDown for elevon roll)
 *   left / right     rudder (and yawLeft / yawRight of a V-tail panel)
 *   fullSpan, snap   flaps: roll and elevator share, the output at full stick in % of
 *                    500 us (both stick directions alike; the rule weight where the
 *                    endpoints are 500 us off the middle)
 *   speed, thermal   flaps: camber positions (rules MAX with condition HIGH / LOW)
 *   brake            butterfly: flaps down, ailerons up (rule FEATURE FLAPS)
 *   retracted, extended   spoilers, gear, mast (rule on their RC channel)
 * Values in us are the servo output, 1000..2000. One rule weight step is
 * 5 us x |servo rate| / 100 x scale of that side on a stick, RC or MAX input
 * (flaperon_throw_offset / 100 us instead of 5 us on FEATURE FLAPS).
 */

import { SW_INPUT, LC, rcChannelInput } from './servoWizardGenerator.js';

const US_PER_WEIGHT = 5;     // 500 us full input / 100 %
const RATE_LIMIT = 1000;     // smix rate range (cli.c, servo mixer rule rate -1000..1000)
const MAX_RULES = 36;        // MAX_SERVO_RULES (servos.h:150)
const PWM_MIN = 1000;
const PWM_MAX = 2000;
// Reach check: half a weight step (rounding of the weight) plus the truncations of the
// firmware mix (per rule, servo rate, scale: each less than 1 us, servos.c:840-859)
const TRUNCATION_US = 3;
const reachTolerance = (stepUs) => stepUs / 2 + TRUNCATION_US;

const IN = SW_INPUT;
// Single axis input -> its plus and minus halves (servos.c:677-682)
const AXIS = {
    [IN.STABILIZED_ROLL]: { plus: IN.STABILIZED_ROLL_PLUS, minus: IN.STABILIZED_ROLL_MINUS, axis: 'roll' },
    [IN.STABILIZED_PITCH]: { plus: IN.STABILIZED_PITCH_PLUS, minus: IN.STABILIZED_PITCH_MINUS, axis: 'pitch' },
    [IN.STABILIZED_YAW]: { plus: IN.STABILIZED_YAW_PLUS, minus: IN.STABILIZED_YAW_MINUS, axis: 'yaw' },
};
const HALF = {};
Object.entries(AXIS).forEach(([single, a]) => {
    HALF[a.plus] = { single: +single, sign: 1, axis: a.axis };
    HALF[a.minus] = { single: +single, sign: -1, axis: a.axis };
});
const isRcInput = (i) => (i >= IN.RC_CH5 && i < IN.RC_CH5 + 4) || (i >= IN.RC_CH9 && i < IN.RC_CH9 + 8) || (i >= IN.RC_CH17 && i < IN.RC_CH17 + 8);

/*
 * Functions of a surface, in the order of the table, from its role and the generator's
 * rules. Each: { id, unit: 'us' | 'percent', sign (surface direction, us only), group }
 * group 'surface' = the surface's own row, 'butterfly' = the butterfly box.
 */
function surfaceFunctions(surface) {
    const has = (input) => surface.rules.some((r) => r.input === input || (HALF[r.input] && HALF[r.input].single === input));
    const hasButterfly = () => surface.rules.some((r) => r.when === 'butterfly' || r.input === IN.FEATURE_FLAPS);
    const out = [];
    const us = (id, sign, group = 'surface') => out.push({ id, unit: 'us', sign, group });
    switch (surface.role) {
        case 'aileron':
            us('up', 1); us('down', -1);
            // flaperons: the camber positions on the ailerons too
            if (surface.rules.some((r) => r.when === 'camberSpeed')) us('speed', 1);
            if (surface.rules.some((r) => r.when === 'camberThermal')) us('thermal', -1);
            if (hasButterfly()) us('brake', 1, 'butterfly');
            break;
        case 'elevon':
            us('up', 1); us('down', -1); us('rollUp', 1); us('rollDown', -1);
            break;
        case 'flap':
            if (has(IN.STABILIZED_ROLL)) out.push({ id: 'fullSpan', unit: 'percent', group: 'surface' });
            if (has(IN.STABILIZED_PITCH)) out.push({ id: 'snap', unit: 'percent', group: 'surface' });
            if (surface.rules.some((r) => r.when === 'camberSpeed')) us('speed', 1);
            if (surface.rules.some((r) => r.when === 'camberThermal')) us('thermal', -1);
            if (hasButterfly()) us('brake', -1, 'butterfly');
            break;
        case 'elevator':
            us('up', 1); us('down', -1);
            break;
        case 'vtail':
            us('up', 1); us('down', -1); us('yawLeft', 0); us('yawRight', 0);
            break;
        case 'rudder':
            us('left', -1); us('right', 1);
            break;
        case 'spoiler': case 'gear': case 'motorMast': case 'edfMast':
            us('retracted', -1); us('extended', 1);
            break;
        default:
            break;
    }
    return out;
}

// Inputs of a function, full = 1 (FEATURE FLAPS as its share of 500 us), and the switch
// positions: camber neutral unless the function is a camber position
function functionInputs(surface, fnId, ctx) {
    // butterfly on: its switch high (and the older FEATURE FLAPS input as the FLAPERON box gave it)
    const flaps = { [ctx.butterflyInput]: 1, [IN.FEATURE_FLAPS]: ctx.flaperonOffset / 500 };
    const roll = (s) => ({ [IN.STABILIZED_ROLL]: s, [s > 0 ? IN.STABILIZED_ROLL_PLUS : IN.STABILIZED_ROLL_MINUS]: s });
    const pitch = (s) => ({ [IN.STABILIZED_PITCH]: s, [s > 0 ? IN.STABILIZED_PITCH_PLUS : IN.STABILIZED_PITCH_MINUS]: s });
    const yaw = (s) => ({ [IN.STABILIZED_YAW]: s, [s > 0 ? IN.STABILIZED_YAW_PLUS : IN.STABILIZED_YAW_MINUS]: s });
    const sideOf = (axisInputs, fnSign) => {
        // the stick direction that moves this surface the function's way
        for (const s of [1, -1]) if (surfaceSign(surface, axisInputs(s), ctx) === fnSign) return axisInputs(s);
        return null;
    };
    switch (fnId) {
        case 'up': case 'down': {
            const sign = fnId === 'up' ? 1 : -1;
            if (surface.role === 'aileron') return sideOf(roll, sign);
            return sideOf(pitch, sign);
        }
        case 'rollUp': return sideOf(roll, 1);
        case 'rollDown': return sideOf(roll, -1);
        // yaw right = STABILIZED_YAW negative (fc_core.c:451, controlChecks yawRight)
        case 'left': case 'yawLeft': return yaw(1);
        case 'right': case 'yawRight': return yaw(-1);
        case 'speed': return { [ctx.camberInput]: 1 };
        case 'thermal': return { [ctx.camberInput]: -1 };
        case 'brake': return flaps;
        case 'retracted': case 'extended': {
            const rc = surface.rules.find((r) => isRcInput(r.input));
            return rc ? { [rc.input]: fnId === 'extended' ? 1 : -1 } : null;
        }
        default: return null;
    }
}

// Sign of a surface's mix for given inputs, from its generator rules (surface convention)
function surfaceSign(surface, inputs, ctx) {
    const v = surface.rules.reduce((sum, r) => {
        if (r.unlessInput !== undefined && (inputs[r.unlessInput] || 0) > 0) return sum;
        if (r.whenInput !== undefined && Math.sign(inputs[r.whenInput] || 0) !== (r.whenSign || 0)) return sum;
        const x = r.input === IN.MAX ? 1 : inputs[r.input] || 0;
        return sum + r.weight * x;
    }, 0);
    return Math.sign(v);
}

/*
 * Whether a rule's condition holds for the inputs. The wizard's conditions go by their role
 * (store lcRules, ctx.roleOf), not by their content, since the Modes tab sets channel and
 * thresholds of the triggers: the inputs give the switch positions (camber input +1 speed,
 * -1 thermal, 0 neutral; butterfly input +1 on), butterfly before camber. Other conditions
 * (older runs: LOW / MID / HIGH on the camber channel, logic_condition.c:130-140) by content;
 * anything else counts as true.
 */
function conditionTrue(index, logicConditions, inputs, ctx) {
    const role = ctx && ctx.roleOf ? ctx.roleOf[index] : undefined;
    if (role) {
        const butterfly = ctx.butterflyInput !== null && (inputs[ctx.butterflyInput] || 0) > 0;
        const camber = Math.sign(inputs[ctx.camberInput] || 0);
        if (role === 'butterfly') return butterfly;
        if (butterfly) return false;
        return role === 'camberSpeed' ? camber > 0 : role === 'camberThermal' ? camber < 0 : camber === 0;
    }
    const lc = logicConditions[index];
    if (!lc || !lc.enabled) return false;
    if (lc.operandAType !== LC.OPERAND_RC_CHANNEL) return true;
    const us = 1500 + 500 * (inputs[rcChannelInput(lc.operandAValue)] || 0);
    if (lc.operation === LC.OP_LOW) return us < 1333;
    if (lc.operation === LC.OP_MID) return us >= 1333 && us <= 1666;
    if (lc.operation === LC.OP_HIGH) return us > 1666;
    return true;
}

/*
 * Scale of a servo's output side (side > 0: above the middle), a float as in the firmware
 * (servos.c:155-156: (max - middle) / 500.0f, (middle - min) / 500.0f)
 */
function servoScale(cfg, side) {
    return Math.fround((side > 0 ? cfg.max - cfg.middle : cfg.middle - cfg.min) / 500);
}

/*
 * Output of a servo for the inputs, exactly as the firmware mixes (servos.c:840-871):
 * integer sums truncated toward zero, the scale of the side as a float product cast to
 * int16 (truncated). us, clamped to min / max unless raw.
 */
function servoOutput(index, cfg, rules, logicConditions, inputs, raw = false, ctx = null) {
    let sum = 0;
    for (const r of rules) {
        if (r.target !== index || !r.rate) continue;
        if (r.condition >= 0 && !conditionTrue(r.condition, logicConditions, inputs, ctx)) continue;
        const input = r.input === IN.MAX ? 500 : Math.round(500 * (inputs[r.input] || 0));
        sum += Math.trunc(input * r.rate / 100);                       // servos.c:840
    }
    let s = Math.trunc(cfg.rate * sum / 100);                          // servos.c:848
    s = Math.trunc(Math.fround(s * servoScale(cfg, s > 0 ? 1 : -1)));  // servos.c:855-859
    const us = s + cfg.middle;                                         // servos.c:864
    return raw ? us : Math.max(cfg.min, Math.min(cfg.max, us));
}

// Stick position of a flap's % function: full span roll right / snap stick back
// (dir 1), or the other way (dir -1)
function percentInputs(fnId, dir) {
    if (fnId === 'fullSpan') {
        return { [IN.STABILIZED_ROLL]: dir, [dir > 0 ? IN.STABILIZED_ROLL_PLUS : IN.STABILIZED_ROLL_MINUS]: dir };
    }
    return { [IN.STABILIZED_PITCH]: -dir, [dir > 0 ? IN.STABILIZED_PITCH_MINUS : IN.STABILIZED_PITCH_PLUS]: -dir };
}

// The camber channel of the build's conditions (operand of a HIGH / LOW / MID condition on a flap rule)
function camberChannelOf(rules, logicConditions, flapServos) {
    for (const r of rules) {
        if (!flapServos.includes(r.target) || r.condition < 0) continue;
        const c = logicConditions[r.condition];
        if (c && c.operandAType === LC.OPERAND_RC_CHANNEL && [LC.OP_LOW, LC.OP_MID, LC.OP_HIGH].includes(c.operation)) return c.operandAValue;
    }
    return null;
}

/*
 * Rows of the dialog with the current values on the FC.
 * fc: { generated (generate(build)), servoOf: { surfaceId: servo index },
 *       servoConfig: { index: { min, max, middle, rate } }, rules: [{ target, input, rate, condition }],
 *       logicConditions: [by index], flaperonOffset }
 * Returns [{ surface, role, side, segment, servo, functions: [{ id, unit, sign, group, value }] }]
 * (surfaces without a servo or without functions are left out). % functions: value is the
 * output change at full stick (roll right, stick back) in % of 500 us; us / usOther the
 * change in us for that and the other stick direction.
 */
function currentDeflections(fc) {
    const ctx = context(fc);
    const rows = [];
    for (const surface of fc.generated.surfaces) {
        const servo = fc.servoOf[surface.id];
        const cfg = fc.servoConfig[servo];
        if (servo === undefined || !cfg) continue;
        const rest = servoOutput(servo, cfg, fc.rules, fc.logicConditions, {}, false, ctx);
        const functions = surfaceFunctions(surface).map((f) => {
            if (f.unit === 'percent') {
                const delta = (dir) => Math.abs(servoOutput(servo, cfg, fc.rules, fc.logicConditions, percentInputs(f.id, dir), false, ctx) - rest);
                const us = delta(1);
                return { ...f, value: Math.round(us / US_PER_WEIGHT), us, usOther: delta(-1) };
            }
            const inputs = functionInputs(surface, f.id, ctx);
            return { ...f, value: inputs ? servoOutput(servo, cfg, fc.rules, fc.logicConditions, inputs, false, ctx) : cfg.middle };
        });
        if (functions.length) rows.push({ surface: surface.id, role: surface.role, side: surface.side, segment: surface.segment, servo, functions });
    }
    return rows;
}

// fc.ruleConditions: the store's lcRules (role -> condition index of its rules)
function context(fc) {
    const flapServos = fc.generated.surfaces.filter((s) => s.role === 'flap').map((s) => fc.servoOf[s.id]);
    const ch = fc.generated.build.channels;
    const roleOf = {};
    Object.entries(fc.ruleConditions || {}).forEach(([role, i]) => { roleOf[i] = role; });
    const camberChannel = ch.camber ?? camberChannelOf(fc.rules, fc.logicConditions, flapServos);
    return {
        flaperonOffset: fc.flaperonOffset || 200,
        camberInput: camberChannel ? rcChannelInput(camberChannel) : null,
        butterflyInput: ch.butterfly ? rcChannelInput(ch.butterfly) : null,
        roleOf,
    };
}

const clampRate = (w) => Math.max(-RATE_LIMIT, Math.min(RATE_LIMIT, Math.round(w)));

/*
 * Mixer for the targets. targets: { surfaceId: { fnId: value } } (us or %, as the rows);
 * missing values keep the current ones. The FC's rules are kept in their order; only the
 * rules of the build's servos that belong to a function change their rate, a stick rule
 * whose two sides differ is split into its _PLUS / _MINUS halves, a rule that would get
 * rate 0 is dropped (rate 0 ends the rule list on the FC, servos.c:170).
 * Spoilers, gear and mast: middle between retracted and extended, so the RC channel moves
 * them linearly.
 * Endpoints per output side: the outermost target on that side, the % functions at their
 * full stick output included (the mechanical limit: several functions mixed at once are
 * cut there, servos.c:871); a side without any target keeps its endpoint. The firmware
 * scales every rule by the endpoint of its side (servos.c:155-156, :855-859), so a weight
 * is deflection / (5 us x |servo rate| / 100 x scale of that side): the outermost
 * function of a side gets 100 x 100 / |servo rate|. Other rules of the build's servos
 * keep their output in us under the new endpoints.
 * Returns { rules, servos: [{ index, min, max, middle, rate }], achieved (as targets, after
 * rounding), problems: [{ code, surface?, fn? }] }.
 */
function planDeflections(fc, targets) {
    const ctx = context(fc);
    const rows = currentDeflections(fc);
    const want = {};
    rows.forEach((row) => {
        want[row.surface] = {};
        row.functions.forEach((f) => { want[row.surface][f.id] = (targets[row.surface] || {})[f.id] ?? f.value; });
    });
    const problems = [];
    const surfaceById = Object.fromEntries(fc.generated.surfaces.map((s) => [s.id, s]));
    const rowByServo = Object.fromEntries(rows.map((r) => [r.servo, r]));
    const servos = [];
    const clampUs = (v) => Math.max(PWM_MIN, Math.min(PWM_MAX, Math.round(v)));

    // per servo: middle, endpoints, and the weight of each function
    rows.forEach((row) => {
        const cfg = fc.servoConfig[row.servo];
        const measured = Math.sign(cfg.rate) || 1;
        const w = want[row.surface];
        let middle = cfg.middle;
        if (['spoiler', 'gear', 'motorMast', 'edfMast'].includes(row.role)) middle = Math.round((w.retracted + w.extended) / 2);
        let hi = null;
        let lo = null;
        const point = (v) => {
            if (v > middle) hi = Math.max(hi ?? v, v);
            else if (v < middle) lo = Math.min(lo ?? v, v);
        };
        row.defl = {};   // surface-unit deflection of each us function: measured x (T - M)
        row.functions.forEach((f) => {
            if (f.unit !== 'us') {
                point(clampUs(middle + US_PER_WEIGHT * w[f.id]));
                point(clampUs(middle - US_PER_WEIGHT * w[f.id]));
                return;
            }
            const v = clampUs(w[f.id]);
            const a = measured * (v - middle);
            if (f.sign && a && Math.sign(a) !== f.sign) problems.push({ code: 'WRONG_SIDE', surface: row.surface, fn: f.id });
            row.defl[f.id] = a;
            point(v);
        });
        row.cfg = { min: lo ?? Math.min(middle, cfg.min), max: hi ?? Math.max(middle, cfg.max), middle, rate: cfg.rate };
        servos.push({ index: row.servo, ...row.cfg });
        // weight at full input (500) that moves the output by us (signed: output side)
        const weightFor = (us) => {
            const scale = us ? servoScale(row.cfg, us) : 0;
            return scale && cfg.rate ? us / (US_PER_WEIGHT * Math.abs(cfg.rate) / 100 * scale) : 0;
        };
        // us functions in surface units (sign of the deflection)
        row.w = {};
        Object.entries(row.defl).forEach(([fn, a]) => { row.w[fn] = measured * weightFor(measured * a); });
        // % functions: the size of the weight for the output side outSide
        row.pctWeight = (pct, outSide) => Math.abs(weightFor(clampUs(middle + outSide * US_PER_WEIGHT * pct) - middle));
        row.measured = measured;
    });

    // weight (surface units) for the side of an axis whose surface direction is dirSign
    const sideWeight = (row, surface, single, dirSign) => {
        const fnFor = {
            roll: surface.role === 'elevon' ? { 1: 'rollUp', [-1]: 'rollDown' } : { 1: 'up', [-1]: 'down' },
            pitch: { 1: 'up', [-1]: 'down' },
            yaw: surface.role === 'rudder' ? { 1: 'right', [-1]: 'left' } : null,
        }[AXIS[single].axis];
        if (AXIS[single].axis === 'yaw' && surface.role === 'vtail') return null; // by input side below
        if (!fnFor) return null;
        const a = row.w[fnFor[dirSign]];
        return a === undefined ? null : Math.abs(a);
    };
    // flap rules of the % functions: roll (full span) and pitch (snap), also as halves
    const percentFn = (row, input) => {
        if (row.role !== 'flap') return null;
        const single = AXIS[input] ? input : HALF[input] ? HALF[input].single : null;
        const fn = single === IN.STABILIZED_ROLL ? 'fullSpan' : single === IN.STABILIZED_PITCH ? 'snap' : null;
        return fn && want[row.surface][fn] !== undefined ? fn : null;
    };

    const rules = [];
    const push = (r, input, rate) => {
        const q = clampRate(rate);
        if (q) rules.push({ ...r, input, rate: q });
    };
    // A rule of a build servo that belongs to no function keeps its output in us:
    // rate x old scale / new scale of the side it moves the output to
    const keep = (r, row) => {
        const old = fc.servoConfig[row.servo];
        const ratio = (side) => {
            const now = servoScale(row.cfg, side);
            return now ? servoScale(old, side) / now : null;
        };
        const out = Math.sign(r.rate) * row.measured;   // output side of a positive input
        const oneSide = r.input === IN.MAX || r.input === IN.FEATURE_FLAPS ? out : HALF[r.input] ? out * HALF[r.input].sign : 0;
        const kPlus = ratio(oneSide || out);
        const kMinus = oneSide ? kPlus : ratio(-out);
        if (kPlus === null || kMinus === null) rules.push({ ...r });
        else if (Math.abs(kPlus - kMinus) < 1e-6) push(r, r.input, r.rate * kPlus);
        else if (AXIS[r.input]) { push(r, AXIS[r.input].plus, r.rate * kPlus); push(r, AXIS[r.input].minus, r.rate * kMinus); }
        else rules.push({ ...r }); // two-sided input with unevenly moved endpoints: as it is
    };

    for (const r of fc.rules) {
        const row = rowByServo[r.target];
        if (!row || !r.rate) {
            rules.push({ ...r });
            continue;
        }
        const surface = surfaceById[row.surface];
        const sg = Math.sign(r.rate);
        const has = (fnId) => row.w[fnId] !== undefined;
        const pctFn = percentFn(row, r.input);

        if (pctFn) {
            // the same output both ways: per stick side the weight for its output side
            const pct = want[row.surface][pctFn];
            const wFor = (stickSide) => row.pctWeight(pct, sg * stickSide * row.measured);
            if (HALF[r.input]) { push(r, r.input, sg * wFor(HALF[r.input].sign)); continue; }
            const wPlus = wFor(1);
            const wMinus = wFor(-1);
            if (Math.round(wPlus) === Math.round(wMinus)) push(r, r.input, sg * wPlus);
            else { push(r, AXIS[r.input].plus, sg * wPlus); push(r, AXIS[r.input].minus, sg * wMinus); }
            continue;
        }
        if (r.input === IN.MAX && r.condition >= 0) {
            // by the role of its condition (store lcRules); older runs by HIGH / LOW
            const role = ctx.roleOf[r.condition];
            const c = fc.logicConditions[r.condition];
            const fn = role ? { camberSpeed: 'speed', camberThermal: 'thermal', butterfly: 'brake' }[role] || null
                : c && c.operation === LC.OP_HIGH ? 'speed' : c && c.operation === LC.OP_LOW ? 'thermal' : null;
            if (fn && has(fn)) { push(r, r.input, row.w[fn]); continue; }
            keep(r, row);
            continue;
        }
        // FEATURE FLAPS gives flaperon_throw_offset instead of 500 (servos.c:690-694)
        if (r.input === IN.FEATURE_FLAPS && has('brake')) { push(r, r.input, row.w.brake * 500 / ctx.flaperonOffset); continue; }
        if (isRcInput(r.input) && has('extended')) {
            // linear between retracted (-500) and extended (+500) around the new middle
            push(r, r.input, sg * (row.w.extended - row.w.retracted) / 2);
            continue;
        }
        if (AXIS[r.input] && surface.role === 'vtail' && AXIS[r.input].axis === 'yaw') {
            // V-tail yaw: plus side (yaw left) and minus side (yaw right) from the panel's travel
            const wl = Math.abs(row.w.yawLeft);
            const wr = Math.abs(row.w.yawRight);
            if (Math.round(wl) === Math.round(wr)) push(r, r.input, sg * wl);
            else { push(r, AXIS[r.input].plus, sg * wl); push(r, AXIS[r.input].minus, sg * wr); }
            continue;
        }
        if (AXIS[r.input]) {
            const wPlus = sideWeight(row, surface, r.input, sg);
            const wMinus = sideWeight(row, surface, r.input, -sg);
            if (wPlus === null || wMinus === null) { keep(r, row); continue; }
            if (Math.round(wPlus) === Math.round(wMinus)) push(r, r.input, sg * wPlus);
            else { push(r, AXIS[r.input].plus, sg * wPlus); push(r, AXIS[r.input].minus, sg * wMinus); }
            continue;
        }
        if (HALF[r.input]) {
            const h = HALF[r.input];
            const w = sideWeight(row, surface, h.single, sg * h.sign);
            if (w === null) { keep(r, row); continue; }
            push(r, r.input, sg * w);
            continue;
        }
        keep(r, row);
    }
    if (rules.filter((r) => r.rate).length > MAX_RULES) problems.push({ code: 'TOO_MANY_RULES', count: rules.length, limit: MAX_RULES });

    const newCfg = { ...fc.servoConfig };
    servos.forEach((s) => { newCfg[s.index] = { ...fc.servoConfig[s.index], ...s }; });
    const achieved = {};
    currentDeflections({ ...fc, rules, servoConfig: newCfg }).forEach((row) => {
        achieved[row.surface] = Object.fromEntries(row.functions.map((f) => [f.id, f.value]));
        // a value the mixer cannot reach (rule missing on the FC, e.g. camber of an older run),
        // within the weight step of its side and the firmware's truncations
        const cfg = newCfg[row.servo];
        const step = (fnId, side) => (fnId === 'brake' ? Math.max(US_PER_WEIGHT, ctx.flaperonOffset / 100) : US_PER_WEIGHT)
            * Math.abs(cfg.rate) / 100 * servoScale(cfg, side);
        row.functions.forEach((f) => {
            const target = want[row.surface][f.id];
            let missed;
            if (f.unit === 'us') {
                const goal = Math.max(PWM_MIN, Math.min(PWM_MAX, target));
                missed = Math.abs(f.value - goal) > reachTolerance(step(f.id, goal - cfg.middle));
            } else {
                const tol = reachTolerance(Math.max(step(f.id, 1), step(f.id, -1)));
                const goal = US_PER_WEIGHT * target;
                missed = Math.abs(f.us - goal) > tol || Math.abs(f.usOther - goal) > tol;
            }
            if (missed) problems.push({ code: 'NOT_REACHED', surface: row.surface, fn: f.id, target, value: f.value });
        });
    });
    return { rules, servos, achieved, problems };
}

/* ---------------- Throws Wizard: surfaces in pairs, values in % ---------------- */

/*
 * The page shows one box per control surface, both sides together (set once and mirrored:
 * the throws are the same on both sides, the rest is trim), with every value in % of the servo's half travel (500 us = 100 %), as everywhere in the
 * configurator: up / down, left / right, retracted / extended, the camber positions and
 * butterfly as a share of the travel from the middle; full span ailerons and snap flaps as
 * their output at full stick, both stick directions alike (the rule weight while the
 * endpoints are 500 us off the middle).
 * Spoilers, gear and mast move their middle when retracted and extended differ, so their %
 * count from a reference middle (ref: { servo: us }, the middle before the first save;
 * default the current middle).
 */
const groupKey = (s) => s.role + (s.segment ? s.segment : '');

// Direction (+1 / -1) of a surface for a function: which side of its middle in surface units
function functionSign(surface, f, ctx) {
    if (f.unit !== 'us') return 0;
    if (f.sign) return f.sign;
    const inputs = functionInputs(surface, f.id, ctx);
    return inputs ? surfaceSign(surface, inputs, ctx) : 0;
}

/*
 * Boxes: [{ key, role, segment, surfaces: [id], servos: [index], functions: [{ id, unit,
 * value (%), differs (the sides are not equal now) }] }] in build order.
 */
function deflectionGroups(fc, ref = {}) {
    const ctx = context(fc);
    const rows = currentDeflections(fc);
    const groups = [];
    rows.forEach((row) => {
        const surface = fc.generated.surfaces.find((s) => s.id === row.surface);
        const key = groupKey(surface);
        let g = groups.find((x) => x.key === key);
        if (!g) {
            g = { key, role: row.role, segment: row.segment, surfaces: [], servos: [], perSurface: [] };
            groups.push(g);
        }
        const cfg = fc.servoConfig[row.servo];
        const measured = Math.sign(cfg.rate) || 1;
        const middle = ref[row.servo] ?? cfg.middle;
        g.surfaces.push(row.surface);
        g.servos.push(row.servo);
        g.perSurface.push(row.functions.map((f) => (f.unit === 'us'
            ? { ...f, value: Math.round(Math.max(0, functionSign(surface, f, ctx) * measured * (f.value - middle)) / US_PER_WEIGHT) }
            : { ...f })));
    });
    // several aileron (or elevon) segments: the outer one first
    const outerFirst = (a, b) => (a.role === b.role && ['aileron', 'elevon'].includes(a.role) ? (b.segment || 0) - (a.segment || 0) : 0);
    const ordered = groups.map((g, i) => ({ g, i })).sort((x, y) => outerFirst(x.g, y.g) || x.i - y.i).map((x) => x.g);
    return ordered.map((g) => {
        const functions = g.perSurface[0].map((f, i) => {
            const vals = g.perSurface.map((list) => list[i].value);
            return { id: f.id, unit: f.unit, value: Math.round(vals.reduce((a, b) => a + b, 0) / vals.length), differs: vals.some((v) => v !== vals[0]) };
        });
        return { key: g.key, role: g.role, segment: g.segment, surfaces: g.surfaces, servos: g.servos, functions };
    });
}

// Per surface us targets for group values in % (both sides the same share, each its own way)
function surfaceTargets(fc, targets, ref = {}) {
    const ctx = context(fc);
    const out = {};
    deflectionGroups(fc, ref).forEach((g) => {
        g.surfaces.forEach((id, i) => {
            const surface = fc.generated.surfaces.find((s) => s.id === id);
            const cfg = fc.servoConfig[g.servos[i]];
            const measured = Math.sign(cfg.rate) || 1;
            const middle = ref[g.servos[i]] ?? cfg.middle;
            const fns = surfaceFunctions(surface);
            out[id] = {};
            g.functions.forEach((gf) => {
                const pct = (targets[g.key] || {})[gf.id] ?? gf.value;
                const f = fns.find((x) => x.id === gf.id);
                out[id][gf.id] = f.unit === 'us'
                    ? middle + measured * functionSign(surface, f, ctx) * US_PER_WEIGHT * pct
                    : pct;
            });
        });
    });
    return out;
}

/*
 * Mixer for group values in %: as planDeflections, both sides of a box alike.
 * Returns { rules, servos, problems, ref } (ref: the reference middles to keep for the next
 * opening: the middle before a move, for the servos whose middle moves).
 */
function planGroups(fc, targets, ref = {}) {
    const plan = planDeflections(fc, surfaceTargets(fc, targets, ref));
    const nextRef = { ...ref };
    plan.servos.forEach((sv) => {
        const before = fc.servoConfig[sv.index].middle;
        if (sv.middle !== before && nextRef[sv.index] === undefined) nextRef[sv.index] = before;
    });
    return { ...plan, ref: nextRef };
}

/*
 * Outputs to hold for a group's function at a value in % (the unlocked box on the page):
 * every servo of the box at its position, [{ index, us }]. Full span ailerons and snap
 * flaps show the full stick position (roll right, stick back).
 */
function holdTargets(fc, groupKeyValue, fnId, pct, ref = {}) {
    const ctx = context(fc);
    const g = deflectionGroups(fc, ref).find((x) => x.key === groupKeyValue);
    if (!g) return [];
    return shownSurfaces(fc, g, fnId).map((i) => {
        const id = g.surfaces[i];
        const surface = fc.generated.surfaces.find((s) => s.id === id);
        const cfg = fc.servoConfig[g.servos[i]];
        const measured = Math.sign(cfg.rate) || 1;
        const middle = ref[g.servos[i]] ?? cfg.middle;
        const sign = holdSign(surface, fnId, ctx);
        const us = Math.round(middle + measured * sign * US_PER_WEIGHT * pct);
        return { index: g.servos[i], us: Math.max(PWM_MIN, Math.min(PWM_MAX, us)) };
    });
}

/*
 * Roll and yaw functions move the two sides against each other: shown on one side only, the
 * right (both sides running alike would look like camber and mislead); the value
 * still goes to both sides, mirrored, on saving. Functions that really move both sides alike
 * (butterfly, camber, elevon pitch) show both.
 */
const ONE_SIDE = {
    aileron: ['up', 'down'],
    elevon: ['rollUp', 'rollDown'],
    flap: ['fullSpan'],
    vtail: ['yawLeft', 'yawRight'],
};
function shownSurfaces(fc, g, fnId) {
    if (!(ONE_SIDE[g.role] || []).includes(fnId) || g.surfaces.length < 2) return g.surfaces.map((id, i) => i);
    const right = g.surfaces.findIndex((id) => (fc.generated.surfaces.find((s) => s.id === id) || {}).side === 'R');
    return [right >= 0 ? right : g.surfaces.length - 1];
}

// Surface direction (+1 / -1, generator convention) of a function's position; full span
// ailerons: roll right, snap flaps: stick back
function holdSign(surface, fnId, ctx) {
    const f = surfaceFunctions(surface).find((x) => x.id === fnId);
    if (!f) return 0;
    if (f.unit === 'us') return functionSign(surface, f, ctx);
    const input = fnId === 'fullSpan' ? IN.STABILIZED_ROLL : IN.STABILIZED_PITCH;
    const r = surface.rules.find((x) => x.input === input);
    return r ? Math.sign(r.weight) * (fnId === 'fullSpan' ? 1 : -1) : 0;
}

/*
 * The 3D model of the page (SITL has no servos to look at): each surface of the box at the
 * slider's share of its full throw, its own way: { surfaceId: -1..+1 } (generator convention,
 * as js/servoWizardViewer.js deflections).
 */
function surfaceDeflections(fc, groupKeyValue, fnId, pct, ref = {}) {
    const ctx = context(fc);
    const g = deflectionGroups(fc, ref).find((x) => x.key === groupKeyValue);
    if (!g) return {};
    const share = Math.max(0, Math.min(100, pct)) / 100;
    return Object.fromEntries(shownSurfaces(fc, g, fnId).map((i) => {
        const id = g.surfaces[i];
        const surface = fc.generated.surfaces.find((s) => s.id === id);
        return [id, holdSign(surface, fnId, ctx) * share];
    }));
}

/*
 * Slow servo movement on the Throws Wizard (the surfaces follow the slider, but slowly, to
 * avoid damage): every RAMP_MS the held output moves at most RAMP_STEP_US
 * towards its goal, 200 us/s, half the travel (500 us) in 2.5 s. Also back to where it
 * stood before (its rest) when a servo is released.
 */
const RAMP_MS = 50;
const RAMP_STEP_US = 10;

function rampToward(pos, goal, step = RAMP_STEP_US) {
    const d = goal - pos;
    return Math.abs(d) <= step ? goal : pos + Math.sign(d) * step;
}

// Held output: rate 0, middle = position, endpoints widened to it (RAM only)
function heldConfig(orig, us) {
    return { ...orig, min: Math.min(orig.min, us), max: Math.max(orig.max, us), middle: us, rate: 0 };
}

// A servo output the FC reported (MSP_SERVO, fc_msp.c:624-625): SERVO_OUTPUT_MIN..MAX
const isServoUs = (us) => Number.isInteger(us) && us >= 500 && us <= 2500;

/*
 * Holding servos on the Throws Wizard. io (every call rejects without an answer):
 *   isArmed()                  -> Promise<boolean>
 *   readOutputs()              -> Promise<[us by servo index]> (MSP_SERVO)
 *   writeServoConfig(i, cfg)   -> Promise (MSP2_INAV_SET_SERVO_CONFIG, RAM only)
 *   noteHold(i, orig), clearHold(i)   the recovery record (optional, synchronous)
 * Per held servo: { orig, rest, pos, goal, release, now, fresh }. rest is where the servo
 * stood when it was first held (read from the FC, never assumed to be the middle: gear,
 * spoilers or a camber switch can have it far off); holding ramps from there and releasing
 * ramps back there before the original config is written, so nothing jumps.
 * A servo counts as held until the write of its original config was answered.
 * hold() is void once cancel(), release() or releaseNow() ran after it started (the lock
 * was closed, the page left), even if its status read was still under way. A hold that does
 * take servos (taken counts them) ends a release() still under way: that release neither
 * waits for them nor writes their original configs at once.
 */
class ServoHolder {
    constructor(io, opts = {}) {
        this.io = io;
        this.servos = {};
        this.gen = 0;
        this.taken = 0;
        this.running = false;
        this.loop = Promise.resolve();
        this.armCheck = null;
        this.sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
        this.onError = opts.onError || (() => {});
    }

    get held() {
        return Object.keys(this.servos).length > 0;
    }

    cancel() {
        this.gen++;
    }

    /*
     * targets [{ index, us }]: these servos go slowly to their targets, every other held servo
     * slowly back to its rest and is released there. configs: { index: config as on the FC }.
     * Resolves 'held', 'cancelled' (void meanwhile), 'busy' (a servo still being released at
     * once), 'armed', 'lost' (no status) or 'noOutput' (servo positions not reported).
     */
    async hold(targets, configs) {
        const gen = this.gen;
        // only one slider holds: the others' servos go back at once, also if this hold fails
        this.releaseOthers(targets);
        if (!this.held) {
            this.armCheck = this.armCheck || Promise.resolve().then(() => this.io.isArmed()).finally(() => { this.armCheck = null; });
            let armed;
            try {
                armed = await this.armCheck;
            } catch (e) {
                armed = null;
            }
            if (gen !== this.gen) return 'cancelled';
            if (armed !== false) return armed ? 'armed' : 'lost';
        }
        const fresh = targets.map((x) => x.index).filter((i) => !this.servos[i]);
        let outputs = [];
        if (fresh.length) {
            try {
                outputs = await this.io.readOutputs();
            } catch (e) {
                outputs = null;
            }
            if (gen !== this.gen) return 'cancelled';
            if (!outputs || fresh.some((i) => !isServoUs(outputs[i]))) return 'noOutput';
        }
        if (targets.some((x) => this.servos[x.index] && this.servos[x.index].now)) return 'busy';
        this.releaseOthers(targets);
        this.taken++;
        targets.forEach(({ index, us }) => {
            const sv = this.servos[index];
            if (sv) {
                Object.assign(sv, { goal: us, release: false });
                return;
            }
            const orig = { ...configs[index] };
            if (this.io.noteHold) this.io.noteHold(index, orig);
            const rest = outputs[index];
            this.servos[index] = { orig, rest, pos: rest, goal: us, release: false, now: false, fresh: true };
        });
        this.kick();
        return 'held';
    }

    // every held servo that is not among targets slowly back to its rest and released
    releaseOthers(targets) {
        const want = new Set(targets.map((x) => x.index));
        let any = false;
        Object.entries(this.servos).forEach(([i, sv]) => {
            if (want.has(+i) || sv.now || sv.release) return;
            Object.assign(sv, { goal: sv.rest, release: true });
            any = true;
        });
        if (any) this.kick();
    }

    kick() {
        if (this.running) return this.loop;
        this.running = true;
        this.loop = this.run();
        return this.loop;
    }

    async run() {
        try {
            for (;;) {
                const moving = Object.entries(this.servos).filter(([, sv]) => !sv.now && (sv.fresh || sv.pos !== sv.goal || sv.release));
                if (!moving.length) break;
                for (const [i, sv] of moving) {
                    if (this.servos[i] !== sv || sv.now) continue;
                    if (sv.fresh || sv.pos !== sv.goal) {
                        const next = rampToward(sv.pos, sv.goal);
                        await this.io.writeServoConfig(+i, heldConfig(sv.orig, next));
                        sv.pos = next;
                        sv.fresh = false;
                    } else if (sv.release) {
                        await this.io.writeServoConfig(+i, sv.orig);
                        if (this.servos[i] === sv && sv.release && !sv.now) this.drop(i);
                        else sv.fresh = true; // taken again meanwhile: the FC needs the held config again
                    }
                }
                await this.sleep(RAMP_MS);
            }
            this.running = false;
        } catch (e) {
            this.running = false;
            this.onError(e);
            await this.releaseNow().catch(() => {});
        }
    }

    drop(i) {
        delete this.servos[i];
        if (this.io.clearHold) this.io.clearHold(+i);
    }

    /*
     * Every servo slowly back to its rest and released (lock closed, page left, before a save).
     * Rejects if a servo could not be released; it then stays held (holdsConnection), and the
     * next release() or the watchdog tries again. Ends quietly when a newer hold took servos
     * meanwhile (a lock opened again during the way back): those stay held, nothing is
     * written at once.
     */
    async release() {
        this.gen++;
        const taken = this.taken;
        Object.values(this.servos).forEach((sv) => { if (!sv.now) Object.assign(sv, { goal: sv.rest, release: true }); });
        while (taken === this.taken && Object.values(this.servos).some((sv) => sv.release && !sv.now)) {
            await this.kick();
        }
        if (taken === this.taken && this.held) await this.releaseNow();
    }

    // At once (armed, no answer, an error): the original configs back without a ramp
    async releaseNow() {
        this.gen++;
        const list = Object.entries(this.servos);
        list.forEach(([, sv]) => { sv.now = true; });
        let failed = null;
        for (const [i, sv] of list) {
            try {
                await this.io.writeServoConfig(+i, sv.orig);
                if (this.servos[i] === sv) this.drop(i);
            } catch (e) {
                failed = failed || e;
            }
        }
        if (failed) throw failed;
    }

    // Timer while held: 'idle', 'ok', 'released' (armed), 'lost' (no status) or 'failed'
    // (no status and the release did not get through either; tried again next time)
    async watchdog() {
        if (!this.held) return 'idle';
        let armed;
        try {
            armed = await this.io.isArmed();
        } catch (e) {
            armed = null;
        }
        if (armed === false) return 'ok';
        try {
            await this.releaseNow();
        } catch (e) {
            return 'failed';
        }
        return armed ? 'released' : 'lost';
    }
}

export {
    ServoHolder,
    heldConfig,
    RAMP_MS,
    RAMP_STEP_US,
    rampToward,
    deflectionGroups,
    planGroups,
    holdTargets,
    surfaceDeflections,
    US_PER_WEIGHT,
    surfaceFunctions,
    functionInputs,
    servoOutput,
    servoScale,
    currentDeflections,
    planDeflections,
};
