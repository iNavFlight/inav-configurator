'use strict';

/*
 * Camber and Butterfly in the Modes tab: the trigger logic conditions the Servo Wizard built, shown as mode-like rows and
 * written back with the tab's Save.
 *
 * Roles (index of a logic condition on the FC, fixed by the Servo Wizard):
 *   camberThermal  RC channel LOWER_THAN x
 *   camberSpeed    RC channel GREATER_THAN y
 *   camberMid      NOR of the two, never read or written here
 *   butterfly      RC channel GREATER_THAN / LOWER_THAN when the range touches an end of the slider, otherwise AND of two
 *                  helper conditions in free slots
 * Failsafe gate: camberThermal, camberSpeed and butterfly have NOT(IS_FAILSAFE) as activator. With a false activator a
 * condition is 0 (INAV logic_condition.c:569-571, 597-598), so in RC failsafe butterfly is off, camberMid is 1 and the flaps
 * go to neutral.
 * Comparisons are strict (logic_condition.c:122-128). A butterfly end at 900 or 2100 means no bound on that side.
 */

import { LOGIC_OPERATORS } from './logicConditionOperators.js';
import { FIRST_AUX_CHANNEL } from './radioSetup/ranges.js';
import { OPERATION, OPERAND_TYPE, FLIGHT_PARAM } from './transpiler/transpiler/inav_constants.js';

// logic_condition.h:29
export const MAX_LOGIC_CONDITIONS = 64;
// The RC operand is the 1-based channel number, 1..34 (logic_condition.c:1117-1121, rx.h:88)
const MAX_RC_CHANNEL = 34;

// Same scale and step as the mode ranges
export const TRIGGER_MIN = 900;
export const TRIGGER_MAX = 2100;
export const TRIGGER_STEP = 25;
// Smallest neutral zone: a switch centre has to land in it despite jitter and the coarse steps of some links (ELRS Hybrid).
export const CAMBER_MIN_GAP = 100;
// As the mode ranges' slider margin
export const BUTTERFLY_MIN_WIDTH = 50;
// ARM, stabilisation and RTH in the Modes & Radio Wizard
const CORE_CHANNELS = Object.freeze([5, 6, 7]);
export const SERVO_WIZARD_BUILDS_KEY = 'servoWizardBuilds';
// Reset values of a slot, logic_condition.c:71-88
const EMPTY_LOGIC_CONDITION = Object.freeze({
    enabled: 0, activatorId: -1, operation: 0, operandAType: OPERAND_TYPE.VALUE, operandAValue: 0,
    operandBType: OPERAND_TYPE.VALUE, operandBValue: 0, flags: 0,
});

const ROLE_NAMES = ['camberSpeed', 'camberThermal', 'camberMid', 'butterfly'];

// build: the servoWizardBuilds entry of the connected FC or null. Values are kept as they are, readTriggers() judges them.
export function rolesFromBuild(build) {
    const roles = build && build.result ? build.result.lcRoles : null;
    if (!roles || typeof roles !== 'object') {
        return null;
    }
    const out = {};
    ROLE_NAMES.forEach((name) => {
        if (roles[name] !== undefined && roles[name] !== null) {
            out[name] = roles[name];
        }
    });
    return Object.keys(out).length > 0 ? out : null;
}

// INPUT_FEATURE_FLAPS (INAV servos.h:41), the servo mixer input of a flap or flaperon
export const SERVO_INPUT_FLAPS = 14;

// rules: [{ used, input }] of both mixer profiles, null = not read
export function hasFlapRules(rules) {
    return Array.isArray(rules) && rules.some((r) => Boolean(r) && r.used && Number(r.input) === SERVO_INPUT_FLAPS);
}

// 'hint': the aircraft has flaps but no roles, camber and butterfly come with the Servo Wizard.
export function camberDisplay(roles, rules) {
    if (roles) return 'boxes';
    return hasFlapRules(rules) ? 'hint' : 'none';
}

// [type, value] of the operands the operation uses
function usedOperands(c) {
    const uses = LOGIC_OPERATORS[c.operation] ? LOGIC_OPERATORS[c.operation].hasOperand : [true, true];
    return [[c.operandAType, c.operandAValue], [c.operandBType, c.operandBValue]].filter((_, i) => uses[i]);
}

const overridesChannel = (c) => c.operation === OPERATION.RC_CHANNEL_OVERRIDE && c.operandAType === OPERAND_TYPE.VALUE;

// RC channels the enabled conditions depend on or take over (override), whoever wrote them. An operand the operation does not
// use is ignored: the Programming tab does not show it, so a leftover there could not be found.
export function logicConditionChannelUses(conditions) {
    return conditions.flatMap((c, index) => (c.enabled ? usedOperands(c).filter(([type]) => type === OPERAND_TYPE.RC_CHANNEL)
        .map(([, channel]) => ({ index, channel, override: false }))
        .concat(overridesChannel(c) ? { index, channel: c.operandAValue, override: true } : []) : []));
}

export function logicConditionRcChannels(conditions) {
    return [...new Set(logicConditionChannelUses(conditions).map((use) => use.channel))].sort((a, b) => a - b);
}

// Channels of Camber and Butterfly (the role conditions and those they are made of, not their activator) and channels taken
// over by an override
export function triggerRcChannels(conditions, roles) {
    const triggers = new Set();
    const add = (i) => {
        const c = conditions[i];
        if (!c || !c.enabled || triggers.has(c)) return;
        triggers.add(c);
        usedOperands(c).filter(([type]) => type === OPERAND_TYPE.LC).forEach(([, index]) => add(index));
    };
    Object.values(roles || {}).forEach(add);
    const taken = conditions.filter((c) => c.enabled && overridesChannel(c));
    return [...new Set(logicConditionRcChannels([...triggers]).concat(taken.map((c) => c.operandAValue)))].sort((a, b) => a - b);
}

const isIndex = (i) => Number.isInteger(i) && i >= 0 && i < MAX_LOGIC_CONDITIONS;
const isAuxChannel = (ch) => Number.isInteger(ch) && ch >= FIRST_AUX_CHANNEL && ch <= MAX_RC_CHANNEL;

function sameLogicCondition(a, b) {
    return !!a && !!b && !!a.enabled === !!b.enabled && a.activatorId === b.activatorId && a.operation === b.operation
        && a.operandAType === b.operandAType && a.operandAValue === b.operandAValue
        && a.operandBType === b.operandBType && a.operandBValue === b.operandBValue && a.flags === b.flags;
}

// Free slot as the Servo Wizard counts it
function isFree(c) {
    return !!c && !c.enabled && !c.operation && !c.operandAValue && !c.operandBValue;
}

// An enabled comparison "RC channel <op> value" without flags and, unless anyActivator, without activator
function isChannelCompare(c, op, anyActivator = false) {
    return !!c && !!c.enabled && (anyActivator || c.activatorId === -1) && c.flags === 0 && c.operation === op
        && c.operandAType === OPERAND_TYPE.RC_CHANNEL && isAuxChannel(c.operandAValue)
        && c.operandBType === OPERAND_TYPE.VALUE;
}

const inScale = (v) => Number.isInteger(v) && v >= TRIGGER_MIN && v <= TRIGGER_MAX;

function compare(op, channel, value) {
    return { enabled: 1, activatorId: -1, operation: op, operandAType: OPERAND_TYPE.RC_CHANNEL, operandAValue: channel,
        operandBType: OPERAND_TYPE.VALUE, operandBValue: value, flags: 0 };
}

function and(a, b) {
    return { enabled: 1, activatorId: -1, operation: OPERATION.AND, operandAType: OPERAND_TYPE.LC, operandAValue: a,
        operandBType: OPERAND_TYPE.LC, operandBValue: b, flags: 0 };
}

// NOT(is failsafe): 1 while there is no failsafe
const FAILSAFE_GATE = Object.freeze({
    enabled: 1, activatorId: -1, operation: OPERATION.NOT, operandAType: OPERAND_TYPE.FLIGHT, operandAValue: FLIGHT_PARAM.IS_FAILSAFE,
    operandBType: OPERAND_TYPE.VALUE, operandBValue: 0, flags: 0,
});

function isFailsafeGate(c) {
    return sameLogicCondition(c, FAILSAFE_GATE);
}

const gated = (condition, gate) => ({ ...condition, activatorId: gate });

function distinctRoles(roles) {
    const used = ROLE_NAMES.filter((n) => roles[n] !== undefined).map((n) => roles[n]);
    return new Set(used).size === used.length;
}

// Index of the failsafe gate a role has as activator, null = no activator, undefined = not this tab's form
function roleGate(conditions, roles, c) {
    if (c.activatorId === -1) {
        return null;
    }
    const a = c.activatorId;
    const isRole = ROLE_NAMES.some((n) => roles[n] === a);
    return isIndex(a) && !isRole && isFailsafeGate(conditions[a]) ? a : undefined;
}

function readCamber(conditions, roles) {
    if (roles.camberSpeed === undefined && roles.camberThermal === undefined) {
        return null;
    }
    const s = roles.camberSpeed;
    const t = roles.camberThermal;
    if (!isIndex(s) || !isIndex(t) || !distinctRoles(roles)) {
        return { ok: false, code: 'ROLE_INVALID' };
    }
    for (const i of [t, s]) {
        if (!conditions[i] || !conditions[i].enabled) {
            return { ok: false, code: 'ROLE_EMPTY', index: i };
        }
    }
    if (!isChannelCompare(conditions[t], OPERATION.LOWER_THAN, true)) {
        return { ok: false, code: 'FORM', index: t };
    }
    if (!isChannelCompare(conditions[s], OPERATION.GREATER_THAN, true)) {
        return { ok: false, code: 'FORM', index: s };
    }
    // Both on the gate, both without (as built) or one of each (a save cut short); two different gates are not this tab's
    // form.
    const gt = roleGate(conditions, roles, conditions[t]);
    const gs = roleGate(conditions, roles, conditions[s]);
    if (gt === undefined) {
        return { ok: false, code: 'FORM', index: t };
    }
    if (gs === undefined || (gt !== null && gs !== null && gt !== gs)) {
        return { ok: false, code: 'FORM', index: s };
    }
    const gate = gs !== null ? gs : gt;
    const ungated = gs === null || gt === null;
    const channel = conditions[s].operandAValue;
    if (conditions[t].operandAValue !== channel) {
        return { ok: false, code: 'CHANNELS_DIFFER' };
    }
    const thermal = conditions[t].operandBValue;
    const speed = conditions[s].operandBValue;
    if (!inScale(thermal) || !inScale(speed) || !(thermal < speed)) {
        return { ok: false, code: 'THRESHOLDS' };
    }
    return { ok: true, channel, thermal, speed, gate, ungated };
}

function readButterfly(conditions, roles) {
    if (roles.butterfly === undefined) {
        return null;
    }
    const r = roles.butterfly;
    if (!isIndex(r) || !distinctRoles(roles)) {
        return { ok: false, code: 'ROLE_INVALID' };
    }
    const c = conditions[r];
    if (!c || !c.enabled) {
        return { ok: false, code: 'ROLE_EMPTY', index: r };
    }
    const roleIndexes = new Set(ROLE_NAMES.filter((n) => roles[n] !== undefined).map((n) => roles[n]));
    const gate = roleGate(conditions, roles, c);
    if (gate === undefined) {
        return { ok: false, code: 'FORM', index: r };
    }
    if (isChannelCompare(c, OPERATION.GREATER_THAN, true)) {
        const low = c.operandBValue;
        return low >= TRIGGER_MIN && low < TRIGGER_MAX
            ? { ok: true, channel: c.operandAValue, low, high: TRIGGER_MAX, helpers: null, gate }
            : { ok: false, code: 'THRESHOLDS' };
    }
    if (isChannelCompare(c, OPERATION.LOWER_THAN, true)) {
        const high = c.operandBValue;
        return high > TRIGGER_MIN && high <= TRIGGER_MAX
            ? { ok: true, channel: c.operandAValue, low: TRIGGER_MIN, high, helpers: null, gate }
            : { ok: false, code: 'THRESHOLDS' };
    }
    const isHelper = (i) => isIndex(i) && !roleIndexes.has(i);
    if (c.operation === OPERATION.AND && c.flags === 0
        && c.operandAType === OPERAND_TYPE.LC && c.operandBType === OPERAND_TYPE.LC
        && isHelper(c.operandAValue) && isHelper(c.operandBValue) && c.operandAValue !== c.operandBValue) {
        const [a, b] = [c.operandAValue, c.operandBValue];
        let gt = null;
        let lt = null;
        if (isChannelCompare(conditions[a], OPERATION.GREATER_THAN) && isChannelCompare(conditions[b], OPERATION.LOWER_THAN)) {
            [gt, lt] = [a, b];
        } else if (isChannelCompare(conditions[b], OPERATION.GREATER_THAN) && isChannelCompare(conditions[a], OPERATION.LOWER_THAN)) {
            [gt, lt] = [b, a];
        }
        if (gt !== null) {
            const channel = conditions[gt].operandAValue;
            const low = conditions[gt].operandBValue;
            const high = conditions[lt].operandBValue;
            if (conditions[lt].operandAValue !== channel) {
                return { ok: false, code: 'CHANNELS_DIFFER' };
            }
            return inScale(low) && inScale(high) && low < high
                ? { ok: true, channel, low, high, helpers: { gt, lt }, gate }
                : { ok: false, code: 'THRESHOLDS' };
        }
    }
    return { ok: false, code: 'FORM', index: r };
}

// What the FC's conditions say about the roles: null = no such role, ok false = the FC does not hold the expected form, so
// nothing may be shown or written. gate: slot of the failsafe gate, null = none yet. ungated: at least one camber role has
// none yet. All roles share one gate; camber on another gate than butterfly is not this tab's form.
export function readTriggers(conditions, roles) {
    if (!roles || !Array.isArray(conditions) || conditions.length !== MAX_LOGIC_CONDITIONS) {
        return { camber: null, butterfly: null };
    }
    const camber = readCamber(conditions, roles);
    const butterfly = readButterfly(conditions, roles);
    if (camber && camber.ok && butterfly && butterfly.ok && camber.gate !== null && butterfly.gate !== null
        && camber.gate !== butterfly.gate) {
        return { camber: { ok: false, code: 'FORM', index: roles.camberSpeed }, butterfly };
    }
    return { camber, butterfly };
}

// Would a trigger stay on in failsafe? Possible until the first Save here.
export function withoutFailsafeGate({ camber, butterfly }) {
    return Boolean((camber?.ok && camber.ungated) || (butterfly?.ok && butterfly.gate === null));
}

export function butterflyForm(low, high) {
    if (low <= TRIGGER_MIN && high >= TRIGGER_MAX) {
        return 'all';
    }
    if (high >= TRIGGER_MAX) {
        return 'gt';
    }
    return low <= TRIGGER_MIN ? 'lt' : 'and';
}

export function camberZone(value, thermal, speed) {
    if (!Number.isFinite(value) || value <= 0) {
        return null;
    }
    if (value < thermal) {
        return 'thermal';
    }
    return value > speed ? 'speed' : 'neutral';
}

// Camber as three mode boxes on one channel. The two inner limits are shared, so moving one box's limit moves its
// neighbour's.
export const CAMBER_BOXES = Object.freeze(['speed', 'neutral', 'thermal']);
// Which limit each slider handle of a box moves, by handle index
export const CAMBER_BOX_HANDLES = Object.freeze({ speed: ['speed'], neutral: ['thermal', 'speed'], thermal: ['thermal'] });

export function camberBoxRanges(thermal, speed) {
    return {
        speed: { start: speed, end: TRIGGER_MAX },
        neutral: { start: thermal, end: speed },
        thermal: { start: TRIGGER_MIN, end: thermal },
    };
}

// The moved limit stays on the scale and at least CAMBER_MIN_GAP from the other one, which keeps its exact value.
export function moveCamberLimit(camber, limit, value) {
    const v = Math.round(Number(value));
    if (limit === 'thermal') {
        return { thermal: Math.min(Math.max(v, TRIGGER_MIN), camber.speed - CAMBER_MIN_GAP), speed: camber.speed };
    }
    if (limit === 'speed') {
        return { thermal: camber.thermal, speed: Math.max(Math.min(v, TRIGGER_MAX), camber.thermal + CAMBER_MIN_GAP) };
    }
    return { ...camber };
}

export function liveState(fcActive, inRange) {
    if (fcActive === true) {
        return 'on';
    }
    return inRange === true ? 'inRange' : 'off';
}

export function butterflyActive(value, low, high) {
    if (!Number.isFinite(value) || value <= 0) {
        return null;
    }
    return (low <= TRIGGER_MIN || value > low) && (high >= TRIGGER_MAX || value < high);
}

/*
 * Checks before saving; an error blocks Save. channel null = not chosen (auto detect), modes[].channel is 1-based.
 *   ARM on a trigger channel is an error: a flap or butterfly switch must never arm or disarm.
 *   Camber and Butterfly on one channel are an error: Butterfly overrides Camber, so a zone would be lost.
 *   Another mode on the channel, a core channel or one the receiver does not deliver only warn: they can be meant (e.g.
 *   SOARING on the thermal position), and the row must stay editable so it can be moved.
 */
export function validateTriggers({ camber, butterfly, modes, auxChannelCount }) {
    const findings = [];
    const add = (level, code, trigger, params = []) => findings.push({ level, code, trigger, params });
    const checkChannel = (trigger, channel) => {
        if (!isAuxChannel(channel)) {
            add('error', 'CHANNEL_MISSING', trigger);
            return;
        }
        const names = [...new Set((modes || []).filter((m) => m.channel === channel).map((m) => m.name))];
        if (names.includes('ARM')) {
            add('error', 'ARM_CHANNEL', trigger, [channel]);
        }
        const others = names.filter((n) => n !== 'ARM');
        if (others.length > 0) {
            add('warn', 'MODE_CHANNEL', trigger, [channel, others.join(', ')]);
        }
        if (CORE_CHANNELS.includes(channel)) {
            add('warn', 'CORE_CHANNEL', trigger, [channel]);
        }
        if (Number.isInteger(auxChannelCount) && channel > FIRST_AUX_CHANNEL - 1 + auxChannelCount) {
            add('warn', 'NOT_RECEIVED', trigger, [channel]);
        }
    };
    if (camber) {
        checkChannel('camber', camber.channel);
        if (!(camber.speed - camber.thermal >= CAMBER_MIN_GAP)) {
            add('error', 'CAMBER_GAP', 'camber', [CAMBER_MIN_GAP]);
        }
        if (camber.thermal <= TRIGGER_MIN) {
            add('warn', 'ZONE_EMPTY_THERMAL', 'camber');
        }
        if (camber.speed >= TRIGGER_MAX) {
            add('warn', 'ZONE_EMPTY_SPEED', 'camber');
        }
    }
    if (butterfly) {
        checkChannel('butterfly', butterfly.channel);
        if (butterflyForm(butterfly.low, butterfly.high) === 'all') {
            add('error', 'BUTTERFLY_ALL', 'butterfly');
        } else if (!(butterfly.high - butterfly.low >= BUTTERFLY_MIN_WIDTH)) {
            add('error', 'BUTTERFLY_WIDTH', 'butterfly', [BUTTERFLY_MIN_WIDTH]);
        }
    }
    if (camber && butterfly && isAuxChannel(camber.channel) && camber.channel === butterfly.channel) {
        add('error', 'SAME_CHANNEL', null, [camber.channel]);
    }
    return findings;
}

function referencedElsewhere(conditions, index, exclude) {
    return conditions.some((c, i) => !exclude.has(i) && !!c && !isFree(c) && (c.activatorId === index
        || (c.operandAType === OPERAND_TYPE.LC && c.operandAValue === index)
        || (c.operandBType === OPERAND_TYPE.LC && c.operandBValue === index)));
}

// Free slots no other condition refers to
export function findFreeSlots(conditions, count, reserved = new Set()) {
    const out = [];
    for (let i = 0; i < MAX_LOGIC_CONDITIONS && out.length < count; i++) {
        if (!reserved.has(i) && isFree(conditions[i]) && !referencedElsewhere(conditions, i, new Set([i]))) {
            out.push(i);
        }
    }
    return out;
}

// Only slots whose content changes are written, and with a problem none. The order matters on a live FC: the failsafe gate
// and the helpers come before the roles that point at them, helpers are freed only after the role no longer does. A role
// without the gate gets it even when nothing else changed.
export function planTriggerWrites(conditions, roles, read, wanted) {
    const writes = [];
    const problems = [];
    const notes = [];
    const put = (index, condition) => {
        if (!sameLogicCondition(conditions[index], condition)) {
            writes.push({ index, condition: { ...condition } });
        }
    };
    const doCamber = !!(read.camber && read.camber.ok && wanted.camber);
    const doButterfly = !!(read.butterfly && read.butterfly.ok && wanted.butterfly);
    if (!doCamber && !doButterfly) {
        return { writes, problems, notes };
    }
    const form = doButterfly ? butterflyForm(wanted.butterfly.low, wanted.butterfly.high) : null;
    const helpers = doButterfly ? read.butterfly.helpers : null;
    if (form === 'all') {
        return { writes: [], problems: [{ code: 'BUTTERFLY_ALL' }], notes };
    }
    let gate = [doCamber ? read.camber.gate : null, doButterfly ? read.butterfly.gate : null]
        .find((g) => g !== null && g !== undefined);
    if (gate === undefined) {
        gate = null;
    }
    // Slots needed: the gate when no role has one yet, two helpers for a new middle range
    const needed = (gate === null ? 1 : 0) + (form === 'and' && !helpers ? 2 : 0);
    const reserved = new Set(ROLE_NAMES.filter((n) => roles[n] !== undefined).map((n) => roles[n]));
    const free = needed > 0 ? findFreeSlots(conditions, needed, reserved) : [];
    if (free.length < needed) {
        return { writes: [], problems: [{ code: 'NO_FREE_SLOTS', needed, free: free.length }], notes };
    }
    // The gate is never freed.
    if (gate === null) {
        gate = free.shift();
        put(gate, FAILSAFE_GATE);
    }
    if (doCamber) {
        const { channel, thermal, speed } = wanted.camber;
        put(roles.camberThermal, gated(compare(OPERATION.LOWER_THAN, channel, thermal), gate));
        put(roles.camberSpeed, gated(compare(OPERATION.GREATER_THAN, channel, speed), gate));
    }
    if (doButterfly) {
        const { channel, low, high } = wanted.butterfly;
        const role = roles.butterfly;
        if (form === 'gt' || form === 'lt') {
            put(role, gated(form === 'gt' ? compare(OPERATION.GREATER_THAN, channel, low) : compare(OPERATION.LOWER_THAN, channel, high), gate));
            if (helpers) {
                const mine = new Set([role, helpers.gt, helpers.lt]);
                for (const h of [helpers.gt, helpers.lt]) {
                    if (referencedElsewhere(conditions, h, mine)) {
                        notes.push({ code: 'HELPER_KEPT', index: h });
                    } else {
                        put(h, EMPTY_LOGIC_CONDITION);
                    }
                }
            }
        } else if (helpers) {
            put(helpers.gt, compare(OPERATION.GREATER_THAN, channel, low));
            put(helpers.lt, compare(OPERATION.LOWER_THAN, channel, high));
            // The AND stays as it is, only the gate may be new.
            put(role, gated(conditions[role], gate));
        } else {
            const [gt, lt] = free;
            put(gt, compare(OPERATION.GREATER_THAN, channel, low));
            put(lt, compare(OPERATION.LOWER_THAN, channel, high));
            put(role, gated(and(gt, lt), gate));
        }
    }
    return { writes, problems, notes };
}

export function sameReading(a, b) {
    return JSON.stringify(a || null) === JSON.stringify(b || null);
}

// Payload of MSP2_INAV_SET_LOGIC_CONDITIONS (INAV fc_msp.c:2643-2653)
export function encodeLogicConditionWrite(index, c) {
    const u32 = (v) => [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];
    return [index & 0xFF, c.enabled ? 1 : 0, c.activatorId & 0xFF, c.operation & 0xFF, c.operandAType & 0xFF,
        ...u32(c.operandAValue), c.operandBType & 0xFF, ...u32(c.operandBValue), c.flags & 0xFF];
}

// Indexes of writes the read-back does not show
export function verifyWrites(writes, after) {
    return writes.filter((w) => !Array.isArray(after) || !sameLogicCondition(after[w.index], w.condition)).map((w) => w.index);
}

// An MSP request the queue gave up on never calls back (js/serial_queue.js). A rejection gives the fallback as well.
export function withTimeout(promise, ms, fallback) {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(fallback), ms);
        Promise.resolve(promise).then(
            (value) => { clearTimeout(timer); resolve(value); },
            () => { clearTimeout(timer); resolve(fallback); },
        );
    });
}

// EEPROM is written only when everything before landed, so a failed run leaves the stored configuration as it was: a reboot
// discards what reached RAM. Each async step of deps resolves false or null on failure. blocker(): null or a reason ('armed',
// 'disconnected'). replan(): changed = the FC no longer holds what the rows were drawn from.
export async function runTriggerSave(deps) {
    let written = 0;
    let writes = [];
    const failed = (step, extra = {}) => ({ status: 'failed', step, written, writes, ...extra });
    try {
        let reason = deps.blocker();
        if (reason) {
            return { status: 'blocked', reason, written, writes };
        }
        const fresh = await deps.readConditions();
        if (!fresh) {
            return failed('read');
        }
        const plan = deps.replan(fresh);
        if (!plan || plan.changed) {
            return { status: 'changed', written, writes };
        }
        writes = plan.writes;
        reason = deps.blocker();
        if (reason) {
            return { status: 'blocked', reason, written, writes };
        }
        for (const w of writes) {
            if (!(await deps.writeCondition(w))) {
                return failed('write', { index: w.index });
            }
            written++;
        }
        if (writes.length > 0) {
            const after = await deps.readConditions();
            if (!after) {
                return failed('readback');
            }
            const bad = verifyWrites(writes, after);
            if (bad.length > 0) {
                return failed('verify', { indexes: bad });
            }
        }
        if (!(await deps.sendModeRanges())) {
            return failed('modes');
        }
        if (!(await deps.saveToEeprom())) {
            return failed('eeprom');
        }
        return { status: 'saved', written, writes };
    } catch (e) {
        return failed('error', { error: String(e && e.message ? e.message : e) });
    }
}
