'use strict';

/*
 * Camber and Butterfly in the Modes tab: the trigger logic conditions the Servo Wizard built
 * (configurator store servoWizardBuilds[<board>-<uid>].result.lcRoles), shown as mode-like rows
 * and written back with the tab's Save. Pure logic without FC, MSP or DOM; tabs/auxiliary.js
 * does the reading, writing and drawing.
 *
 * Roles (index of a logic condition on the FC, fixed by the Servo Wizard):
 *   camberThermal  RC channel LOWER_THAN x     thermal while the channel is below x
 *   camberSpeed    RC channel GREATER_THAN y   speed while the channel is above y
 *   camberMid      NOR of the two              the Servo Wizard's; never read or written here
 *   butterfly      RC channel GREATER_THAN / LOWER_THAN a threshold when the range touches an
 *                  end of the slider, otherwise AND of two helper conditions of this tab
 *                  (GREATER_THAN low, LOWER_THAN high) in free slots. The role index never moves.
 * Failsafe gate: camberThermal, camberSpeed and butterfly all have this tab's one gate
 * NOT(flight operand IS_FAILSAFE) as activator. With a false activator a condition is 0
 * (logic_condition.c:569-571, :597-598), activator -1 is always on (logic_condition.c:1164-1169).
 * So in RC failsafe butterfly is off, both camber comparisons are 0, the Servo Wizard's NOR
 * camberMid (activator -1, never touched here) is 1, and the flaps go to neutral. The gate gets a
 * free slot once and is never freed; the butterfly helpers have no activator.
 * The flap positions hang on these conditions in the servo mixer (conditionId) and come from
 * the Deflection Wizard; here only the triggers are set.
 *
 * Firmware: inav maintenance-10.x. Comparisons are strict (logic_condition.c:122-128), so the
 * zones are thermal: ch < x, neutral: x <= ch <= y, speed: ch > y; butterfly is on for
 * low < ch < high, an end at 900 or 2100 meaning no bound on that side.
 */

import { LOGIC_OPERATORS } from './logicConditionOperators.js';
import { FIRST_AUX_CHANNEL } from './radioSetup/ranges.js';

// Operations, src/main/programming/logic_condition.h:34-35, :39 and :44
export const LC_OP = Object.freeze({ GREATER_THAN: 2, LOWER_THAN: 3, AND: 7, NOT: 12 });
// Operand A is the number of the channel it takes over, :70 and logic_condition.c:438-443
export const RC_CHANNEL_OVERRIDE = 38;
// Operand types, logic_condition.h:100-104
export const LC_OPERAND = Object.freeze({ VALUE: 0, RC_CHANNEL: 1, FLIGHT: 2, LC: 4 });
// Flight operand "is failsafe": logic_condition.h:136 (ARM_TIMER = 0 at :112), 1 while the
// failsafe phase is not idle (logic_condition.c:916-917)
export const FLIGHT_IS_FAILSAFE = 24;
// logic_condition.h:29
export const MAX_LOGIC_CONDITIONS = 64;
// The RC operand is the 1-based channel number, 1..34 (logic_condition.c:1117-1121, rx.h:88)
const MAX_RC_CHANNEL = 34;

// Same scale and step as the mode ranges (tabs/auxiliary.js addRangeToMode)
export const TRIGGER_MIN = 900;
export const TRIGGER_MAX = 2100;
export const TRIGGER_STEP = 25;
// Smallest neutral zone: four slider steps. A switch centre has to land in it with receiver
// jitter and the coarse steps of some links (ELRS hybrid AUX channels) to spare.
export const CAMBER_MIN_GAP = 100;
// As the mode ranges' slider margin
export const BUTTERFLY_MIN_WIDTH = 50;
// CH5 ARM, CH6 stabilisation, CH7 RTH stay reserved for the core of the radio wizard
export const CORE_CHANNELS = Object.freeze([5, 6, 7]);
export const SERVO_WIZARD_BUILDS_KEY = 'servoWizardBuilds';
// Reset values of a slot, logic_condition.c:71-88
export const EMPTY_LOGIC_CONDITION = Object.freeze({
    enabled: 0, activatorId: -1, operation: 0, operandAType: LC_OPERAND.VALUE, operandAValue: 0,
    operandBType: LC_OPERAND.VALUE, operandBValue: 0, flags: 0,
});

const ROLE_NAMES = ['camberSpeed', 'camberThermal', 'camberMid', 'butterfly'];

// lcRoles of the connected FC, or null. build: its servoWizardBuilds entry (readPerFc() in
// js/fcIdentity.js; null without a unique ID). Values are kept as they are; readTriggers() judges them.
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

// INPUT_FEATURE_FLAPS (inav maintenance-10.x src/main/flight/servos.h:41): the input of a servo mixer rule that moves a
// flap or a flaperon; the FC feeds it flaperon_throw_offset while the FLAPERON mode is on (servos.c:692).
export const SERVO_INPUT_FLAPS = 14;

// Whether the aircraft has flaps: a used servo rule of either mixer profile reads the flap input. rules: [{ used, input }]
// (the shape of radioWizardPreset.js servoRuleRcChannels()), null = not read.
export function hasFlapRules(rules) {
    return Array.isArray(rules) && rules.some((r) => Boolean(r) && r.used && Number(r.input) === SERVO_INPUT_FLAPS);
}

// What the Modes tab shows for camber: 'boxes' with the Servo Wizard's roles (readTriggers()),
// 'hint' for an aircraft with flaps but no roles (camber and butterfly come with the Servo Wizard), 'none' otherwise,
// also while the servo rules are not read.
export function camberDisplay(roles, rules) {
    if (roles) return 'boxes';
    return hasFlapRules(rules) ? 'hint' : 'none';
}

// [type, value] of the operands the operation uses
function usedOperands(c) {
    const uses = LOGIC_OPERATORS[c.operation] ? LOGIC_OPERATORS[c.operation].hasOperand : [true, true];
    return [[c.operandAType, c.operandAValue], [c.operandBType, c.operandBValue]].filter((_, i) => uses[i]);
}

const overridesChannel = (c) => c.operation === RC_CHANNEL_OVERRIDE && c.operandAType === LC_OPERAND.VALUE;

// RC channels the enabled conditions depend on or take over (override), whoever wrote them: [{ index, channel, override }].
// conditions: all slots as for readTriggers(). An operand the operation does not use is ignored: the
// Programming tab does not show it, so a leftover there could not be found.
export function logicConditionChannelUses(conditions) {
    return conditions.flatMap((c, index) => (c.enabled ? usedOperands(c).filter(([type]) => type === LC_OPERAND.RC_CHANNEL)
        .map(([, channel]) => ({ index, channel, override: false }))
        .concat(overridesChannel(c) ? { index, channel: c.operandAValue, override: true } : []) : []));
}

// Those channels, ascending
export function logicConditionRcChannels(conditions) {
    return [...new Set(logicConditionChannelUses(conditions).map((use) => use.channel))].sort((a, b) => a - b);
}

// Those of them that belong to Camber and Butterfly (the role conditions and those they are made of, also when
// changed in the Programming tab; not their activator, which only switches them on) or are taken over by an override.
export function triggerRcChannels(conditions, roles) {
    const triggers = new Set();
    const add = (i) => {
        const c = conditions[i];
        if (!c || !c.enabled || triggers.has(c)) return;
        triggers.add(c);
        usedOperands(c).filter(([type]) => type === LC_OPERAND.LC).forEach(([, index]) => add(index));
    };
    Object.values(roles || {}).forEach(add);
    const taken = conditions.filter((c) => c.enabled && overridesChannel(c));
    return [...new Set(logicConditionRcChannels([...triggers]).concat(taken.map((c) => c.operandAValue)))].sort((a, b) => a - b);
}

const isIndex = (i) => Number.isInteger(i) && i >= 0 && i < MAX_LOGIC_CONDITIONS;
const isAuxChannel = (ch) => Number.isInteger(ch) && ch >= FIRST_AUX_CHANNEL && ch <= MAX_RC_CHANNEL;

export function sameLogicCondition(a, b) {
    return !!a && !!b && !!a.enabled === !!b.enabled && a.activatorId === b.activatorId && a.operation === b.operation
        && a.operandAType === b.operandAType && a.operandAValue === b.operandAValue
        && a.operandBType === b.operandBType && a.operandBValue === b.operandBValue && a.flags === b.flags;
}

// Free slot as the Servo Wizard counts it (isFreeLogicCondition, js/servoWizardGenerator.js:817)
function isFree(c) {
    return !!c && !c.enabled && !c.operation && !c.operandAValue && !c.operandBValue;
}

// An enabled comparison "RC channel <op> value" without flags and (unless anyActivator, for the
// butterfly role, whose activator readButterfly judges) without activator
function isChannelCompare(c, op, anyActivator = false) {
    return !!c && !!c.enabled && (anyActivator || c.activatorId === -1) && c.flags === 0 && c.operation === op
        && c.operandAType === LC_OPERAND.RC_CHANNEL && isAuxChannel(c.operandAValue)
        && c.operandBType === LC_OPERAND.VALUE;
}

const inScale = (v) => Number.isInteger(v) && v >= TRIGGER_MIN && v <= TRIGGER_MAX;

function compare(op, channel, value) {
    return { enabled: 1, activatorId: -1, operation: op, operandAType: LC_OPERAND.RC_CHANNEL, operandAValue: channel,
        operandBType: LC_OPERAND.VALUE, operandBValue: value, flags: 0 };
}

function and(a, b) {
    return { enabled: 1, activatorId: -1, operation: LC_OP.AND, operandAType: LC_OPERAND.LC, operandAValue: a,
        operandBType: LC_OPERAND.LC, operandBValue: b, flags: 0 };
}

// The failsafe gate: NOT(is failsafe), 1 while there is no failsafe
export const FAILSAFE_GATE = Object.freeze({
    enabled: 1, activatorId: -1, operation: LC_OP.NOT, operandAType: LC_OPERAND.FLIGHT, operandAValue: FLIGHT_IS_FAILSAFE,
    operandBType: LC_OPERAND.VALUE, operandBValue: 0, flags: 0,
});

function isFailsafeGate(c) {
    return sameLogicCondition(c, FAILSAFE_GATE);
}

const gated = (condition, gate) => ({ ...condition, activatorId: gate });

function distinctRoles(roles) {
    const used = ROLE_NAMES.filter((n) => roles[n] !== undefined).map((n) => roles[n]);
    return new Set(used).size === used.length;
}

// Activator of a role: -1 (built before the gate existed, null) or this tab's failsafe gate
// (its index); anything else undefined (= not this tab's form)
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
    if (!isChannelCompare(conditions[t], LC_OP.LOWER_THAN, true)) {
        return { ok: false, code: 'FORM', index: t };
    }
    if (!isChannelCompare(conditions[s], LC_OP.GREATER_THAN, true)) {
        return { ok: false, code: 'FORM', index: s };
    }
    // Both on the failsafe gate, both without (as built), or one of each (a save cut short);
    // two different gates are not this tab's form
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
    // Activator: -1 (built before the gate existed) or this tab's failsafe gate, nothing else
    const roleIndexes = new Set(ROLE_NAMES.filter((n) => roles[n] !== undefined).map((n) => roles[n]));
    const gate = roleGate(conditions, roles, c);
    if (gate === undefined) {
        return { ok: false, code: 'FORM', index: r };
    }
    if (isChannelCompare(c, LC_OP.GREATER_THAN, true)) {
        const low = c.operandBValue;
        return low >= TRIGGER_MIN && low < TRIGGER_MAX
            ? { ok: true, channel: c.operandAValue, low, high: TRIGGER_MAX, helpers: null, gate }
            : { ok: false, code: 'THRESHOLDS' };
    }
    if (isChannelCompare(c, LC_OP.LOWER_THAN, true)) {
        const high = c.operandBValue;
        return high > TRIGGER_MIN && high <= TRIGGER_MAX
            ? { ok: true, channel: c.operandAValue, low: TRIGGER_MIN, high, helpers: null, gate }
            : { ok: false, code: 'THRESHOLDS' };
    }
    // AND of two comparisons of this tab on the same channel
    const isHelper = (i) => isIndex(i) && !roleIndexes.has(i);
    if (c.operation === LC_OP.AND && c.flags === 0
        && c.operandAType === LC_OPERAND.LC && c.operandBType === LC_OPERAND.LC
        && isHelper(c.operandAValue) && isHelper(c.operandBValue) && c.operandAValue !== c.operandBValue) {
        const [a, b] = [c.operandAValue, c.operandBValue];
        let gt = null;
        let lt = null;
        if (isChannelCompare(conditions[a], LC_OP.GREATER_THAN) && isChannelCompare(conditions[b], LC_OP.LOWER_THAN)) {
            [gt, lt] = [a, b];
        } else if (isChannelCompare(conditions[b], LC_OP.GREATER_THAN) && isChannelCompare(conditions[a], LC_OP.LOWER_THAN)) {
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

/*
 * What the FC's conditions say about the roles.
 * conditions: all 64 slots by index ({ enabled, activatorId, operation, operandAType,
 * operandAValue, operandBType, operandBValue, flags }), roles from rolesFromBuild().
 * Returns { camber, butterfly }, each null (no such role), { ok: false, code, index? } (the
 * FC does not hold the expected form: show nothing, write nothing) or
 *   camber:    { ok: true, channel, thermal: x, speed: y, gate: index | null, ungated }
 *   butterfly: { ok: true, channel, low, high, helpers: null | { gt, lt }, gate: index | null }
 * gate: the failsafe gate the roles have as activator, null when none has one yet; ungated:
 * at least one camber role has none yet. Save adds what is missing. All three roles share one
 * gate: camber on another gate than butterfly is not this tab's form (camber FORM).
 */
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

// Does a trigger stay on in failsafe? Until the first Save of a build an older Servo Wizard wrote
export function withoutFailsafeGate({ camber, butterfly }) {
    return Boolean((camber?.ok && camber.ungated) || (butterfly?.ok && butterfly.gate === null));
}

// 'gt' (range up to 2100), 'lt' (range from 900), 'and' (in between) or 'all' (both ends)
export function butterflyForm(low, high) {
    if (low <= TRIGGER_MIN && high >= TRIGGER_MAX) {
        return 'all';
    }
    if (high >= TRIGGER_MAX) {
        return 'gt';
    }
    return low <= TRIGGER_MIN ? 'lt' : 'and';
}

// Live zone of the camber switch for a channel value: 'thermal', 'neutral', 'speed' or null
export function camberZone(value, thermal, speed) {
    if (!Number.isFinite(value) || value <= 0) {
        return null;
    }
    if (value < thermal) {
        return 'thermal';
    }
    return value > speed ? 'speed' : 'neutral';
}

/*
 * Camber as three mode boxes on one channel (Modes tab, category "Camber"): Speed [y .. 2100],
 * Neutral [x .. y], Thermal [900 .. x]. The ends 900 / 2100 are fixed; the two inner limits are
 * shared, so moving one box's limit moves its neighbour's.
 */
export const CAMBER_BOXES = Object.freeze(['speed', 'neutral', 'thermal']);
// Which camber limit each slider handle of a box moves, by handle index
export const CAMBER_BOX_HANDLES = Object.freeze({ speed: ['speed'], neutral: ['thermal', 'speed'], thermal: ['thermal'] });

export function camberBoxRanges(thermal, speed) {
    return {
        speed: { start: speed, end: TRIGGER_MAX },
        neutral: { start: thermal, end: speed },
        thermal: { start: TRIGGER_MIN, end: thermal },
    };
}

// Moves one limit ('thermal' = x, 'speed' = y) to value, kept on the scale and at least
// CAMBER_MIN_GAP from the other limit (the neighbour stops, as a mode slider's margin does).
// Returns the new { thermal, speed }; the other limit keeps its exact value.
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

// Live state of a box as the tab shows a mode's (update_ui): 'on' when the FC reports it true,
// else 'inRange' when the channel is inside the box's range, else 'off'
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
 * Checks of the rows before saving.
 * camber: { channel, thermal, speed } or null, butterfly: { channel, low, high } or null;
 * channel null = not chosen (auto detect). modes: [{ name, channel }] of the mode ranges in the
 * sliders (channel 1-based). auxChannelCount: AUX channels the receiver delivers.
 * Returns findings [{ level: 'error' | 'warn', code, trigger, params }]; an error blocks Save.
 *   ARM on a trigger channel blocks: a flap or butterfly switch must never arm or disarm.
 *   Camber and Butterfly on one channel block: the contract gives Butterfly its own channel and
 *   the Servo Wizard lets Butterfly override Camber, so a shared switch would lose a zone.
 *   Another mode on the channel, a core channel (CH5-7) or a channel the receiver does not
 *   deliver only warn: they can be meant (e.g. SOARING on the thermal position), and a build
 *   with a core channel must stay editable so it can be moved.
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

// Does any slot other than those in exclude refer to index (activator or LC operand)?
function referencedElsewhere(conditions, index, exclude) {
    return conditions.some((c, i) => !exclude.has(i) && !!c && !isFree(c) && (c.activatorId === index
        || (c.operandAType === LC_OPERAND.LC && c.operandAValue === index)
        || (c.operandBType === LC_OPERAND.LC && c.operandBValue === index)));
}

// The first count free slots no other condition refers to, lowest first
export function findFreeSlots(conditions, count, reserved = new Set()) {
    const out = [];
    for (let i = 0; i < MAX_LOGIC_CONDITIONS && out.length < count; i++) {
        if (!reserved.has(i) && isFree(conditions[i]) && !referencedElsewhere(conditions, i, new Set([i]))) {
            out.push(i);
        }
    }
    return out;
}

/*
 * Write list for the rows' state.
 * conditions: the FC's 64 slots, roles, read: readTriggers(conditions, roles) (only triggers
 * with ok: true are planned), wanted: { camber: { channel, thermal, speed } | null,
 * butterfly: { channel, low, high } | null }.
 * Returns { writes: [{ index, condition }], problems: [{ code, ... }], notes: [{ code, ... }] }.
 * Only slots whose content changes are written. Order matters on a live FC: the failsafe gate
 * and the helpers are written before the roles that point at them, helpers are freed only
 * after the role no longer does. camberSpeed, camberThermal and butterfly share one gate; a
 * role without it gets it even when nothing else changed.
 * With a problem nothing is written (writes empty).
 */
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
    // One failsafe gate for all three roles: the one camber or butterfly already has, else a new one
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
    // The gate goes first, so no role ever points at an empty slot; it is never freed
    if (gate === null) {
        gate = free.shift();
        put(gate, FAILSAFE_GATE);
    }
    if (doCamber) {
        // camberMid (the Servo Wizard's NOR) is never touched: with both gated to 0 in failsafe it is
        // true, and the flaps go to neutral
        const { channel, thermal, speed } = wanted.camber;
        put(roles.camberThermal, gated(compare(LC_OP.LOWER_THAN, channel, thermal), gate));
        put(roles.camberSpeed, gated(compare(LC_OP.GREATER_THAN, channel, speed), gate));
    }
    if (doButterfly) {
        const { channel, low, high } = wanted.butterfly;
        const role = roles.butterfly;
        if (form === 'gt' || form === 'lt') {
            put(role, gated(form === 'gt' ? compare(LC_OP.GREATER_THAN, channel, low) : compare(LC_OP.LOWER_THAN, channel, high), gate));
            if (helpers) {
                // freed only when nothing else uses them; the role's new content no longer does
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
            put(helpers.gt, compare(LC_OP.GREATER_THAN, channel, low));
            put(helpers.lt, compare(LC_OP.LOWER_THAN, channel, high));
            // the AND stays as it is (operand order included); only the gate may be new
            put(role, gated(conditions[role], gate));
        } else {
            const [gt, lt] = free;
            put(gt, compare(LC_OP.GREATER_THAN, channel, low));
            put(lt, compare(LC_OP.LOWER_THAN, channel, high));
            put(role, gated(and(gt, lt), gate));
        }
    }
    return { writes, problems, notes };
}

// Same reading on the FC as when the rows were drawn (channel, thresholds, helper slots)?
export function sameReading(a, b) {
    return JSON.stringify(a || null) === JSON.stringify(b || null);
}

// Payload of MSP2_INAV_SET_LOGIC_CONDITIONS: index, enabled, activatorId, operation,
// operand A type, value (u32 LE), operand B type, value (u32 LE), flags; 15 bytes
// (inav src/main/fc/fc_msp.c:2643-2653)
export function encodeLogicConditionWrite(index, c) {
    const u32 = (v) => [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];
    return [index & 0xFF, c.enabled ? 1 : 0, c.activatorId & 0xFF, c.operation & 0xFF, c.operandAType & 0xFF,
        ...u32(c.operandAValue), c.operandBType & 0xFF, ...u32(c.operandBValue), c.flags & 0xFF];
}

// Indexes of writes the read-back does not show
export function verifyWrites(writes, after) {
    return writes.filter((w) => !Array.isArray(after) || !sameLogicCondition(after[w.index], w.condition)).map((w) => w.index);
}

// Resolves with the promise's value, or with fallback after ms (an MSP request the queue gave
// up on never calls back, js/serial_queue.js:145-166). A rejection also gives the fallback.
export function withTimeout(promise, ms, fallback) {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(fallback), ms);
        Promise.resolve(promise).then(
            (value) => { clearTimeout(timer); resolve(value); },
            () => { clearTimeout(timer); resolve(fallback); },
        );
    });
}

/*
 * Save with logic conditions: fresh read -> same reading as drawn? -> write each changed slot
 * -> read back and compare -> mode ranges -> EEPROM once. Every step stops on the first
 * failure, and EEPROM is written only when everything before landed, so a failed run leaves
 * the stored configuration as it was (a reboot discards what reached RAM).
 * deps (all I/O injected, each async step resolves false/null on failure):
 *   blocker()              -> null or a reason ('armed', 'disconnected')
 *   readConditions()       -> the 64 slots or null
 *   replan(conditions)     -> { writes } or { changed: true } when the FC no longer holds what
 *                             the rows were drawn from
 *   writeCondition(write)  -> true when the FC answered
 *   sendModeRanges()       -> true when sent
 *   saveToEeprom()         -> true when the FC answered
 * Returns { status: 'saved' | 'blocked' | 'changed' | 'failed', reason?, step?, written, writes }.
 * step names the step that failed: 'read', 'write', 'readback', 'verify', 'modes', 'eeprom'.
 */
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
