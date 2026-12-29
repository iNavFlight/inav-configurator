'use strict';

/*
 * Logic conditions that belong to the servo wizard (the Programming tab must not offer them):
 * the motor lock, the triggers with fixed roles the Modes tab sets (camber
 * speed / thermal / neutral, butterfly) and the wizard's helpers. They come from the
 * configurator store of this FC (servoWizardBuilds[fc].result: lc, lcRoles, lcRules, written
 * on Apply, tabs/servoWizard.js) and count only while the FC still holds them: a role in a
 * role form (logicRoleMatches), every other one exactly as stored. A store older than the FC
 * (FC reset, slots reused by the user) thus never claims the user's conditions.
 *
 * The Programming tab shows them locked and labelled; the JavaScript Programming tab leaves
 * them out of the script and puts its own conditions only into the other slots
 * (remapLogicLines).
 */

import { logicRoleMatches, sameLogicCondition } from './servoWizardGenerator.js';
import { readPerFc } from './fcIdentity.js';
import { readVtolSwitch } from './vtolSwitch.js';

const STORE_BUILDS = 'servoWizardBuilds';
const LC_COUNT = 64; // MAX_LOGIC_CONDITIONS, src/main/programming/logic_condition.h:29

// { role: slot } -> { slot: role }
const roleBySlot = (slots) => Object.fromEntries(Object.entries(slots || {}).map(([role, i]) => [i, role]));

// Owner of the stored condition c while the FC still holds it, else null
function storedOwner(c, lcAt, roles, roleAt, ruleAt) {
    const role = roleAt[c.index];
    if (role) return logicRoleMatches(role, lcAt(c.index), roles) ? { kind: 'role', role } : null;
    if (!sameLogicCondition(lcAt(c.index), c)) return null;
    if (ruleAt[c.index]) return { kind: 'helper', role: ruleAt[c.index] };
    // NOT(butterfly) (operation 12 on the butterfly role) feeds the camber helpers
    if (c.operation === 12 && c.operandAType === 4 && roleAt[c.operandAValue] === 'butterfly') {
        return { kind: 'helper', role: 'notButterfly' };
    }
    return { kind: 'motorLock' };
}

/*
 * RC failsafe (AUX channels hold their last value, rx.c:504-510): butterfly
 * off and camber neutral. The Modes tab activates the butterfly, camberSpeed and
 * camberThermal roles by one gate NOT(FLIGHT IS_FAILSAFE), operation 12 on operand type
 * FLIGHT (2) value 24; a false activator gives 0 (logic_condition.c:568-597), so the NOR
 * role camberMid turns true. The gate is the Modes tab's, also on a FC with camber only.
 * roleOnFc(name): the owned role condition on the FC, or null.
 */
function addFailsafeGates(owners, roleOnFc, lcAt) {
    for (const name of ['butterfly', 'camberSpeed', 'camberThermal']) {
        const r = roleOnFc(name);
        if (!r || !(r.activatorId >= 0) || owners.has(r.activatorId)) continue;
        const g = lcAt(r.activatorId);
        if (g && g.enabled && g.operation === 12 && g.operandAType === 2 && g.operandAValue === 24) {
            owners.set(r.activatorId, { kind: 'modes', role: 'failsafeGate' });
        }
    }
}

// A butterfly role that is AND(7) of two conditions (operand type 4) has a range in the
// middle: those two are the Modes tab's, the one testing GREATER_THAN (2) the low end
function addButterflyRange(owners, butterfly, lcAt) {
    if (!butterfly || butterfly.operation !== 7 || butterfly.operandAType !== 4 || butterfly.operandBType !== 4) return;
    for (const i of [butterfly.operandAValue, butterfly.operandBValue]) {
        const h = lcAt(i);
        if (!h || !h.enabled || owners.has(i)) continue;
        owners.set(i, { kind: 'modes', role: h.operation === 2 ? 'butterflyLow' : 'butterflyHigh' });
    }
}

/*
 * result: the stored wizard result; lcAt(index): that slot on the FC as { enabled, activatorId, operation,
 * operandAType, operandAValue, operandBType, operandBValue } or null.
 * Returns Map index -> { kind: 'role' | 'helper' | 'motorLock' | 'modes', role? } (role for
 * 'role', for a helper the role whose rules it carries, for 'modes' butterflyLow / High /
 * failsafeGate / vtolSwitch).
 * The Modes tab's own helpers come from the FC, not the store (as agreed with the radio
 * wizard): addFailsafeGates, addButterflyRange.
 */
function lcOwners(result, lcAt) {
    const owners = new Map();
    if (!result || !Array.isArray(result.lc)) return owners;
    const roles = result.lcRoles || {};
    const roleAt = roleBySlot(roles);
    const ruleAt = roleBySlot(result.lcRules);
    for (const c of result.lc) {
        const owner = c && Number.isInteger(c.index) ? storedOwner(c, lcAt, roles, roleAt, ruleAt) : null;
        if (owner) owners.set(c.index, owner);
    }
    const roleOnFc = (name) => (roles[name] !== undefined && owners.has(roles[name]) ? lcAt(roles[name]) : null);
    // read before the gates are added
    const butterfly = roleOnFc('butterfly');
    addFailsafeGates(owners, roleOnFc, lcAt);
    addButterflyRange(owners, butterfly, lcAt);
    return owners;
}

// Slot i of FC.LOGIC_CONDITIONS (js/fc.js) as a plain object, or null
function fcLogicConditionAt(FC) {
    const list = FC.LOGIC_CONDITIONS && FC.LOGIC_CONDITIONS.get ? FC.LOGIC_CONDITIONS.get() : [];
    return (i) => {
        const c = list[i];
        return c ? { enabled: c.getEnabled(), activatorId: c.getActivatorId(), operation: c.getOperation(), operandAType: c.getOperandAType(),
            operandAValue: c.getOperandAValue(), operandBType: c.getOperandBType(), operandBValue: c.getOperandBValue() } : null;
    };
}

// The owners for the connected FC (by its unique ID, js/fcIdentity.js; none without it), from
// the configurator store and FC.LOGIC_CONDITIONS (both passed in: js/store.js, js/fc.js), and
// those of the VTOL switch, known by what the FC holds (FC.MODE_RANGES)
function wizardLcOwners(store, FC) {
    const entry = readPerFc(store, STORE_BUILDS, FC);
    const at = fcLogicConditionAt(FC);
    const owners = lcOwners(entry && entry.result, at);
    const conditions = Array.from({ length: LC_COUNT }, (_, i) => at(i));
    if (!conditions.includes(null)) readVtolSwitch(conditions, FC.MODE_RANGES || [])?.slots.forEach((i) => owners.set(i, { kind: 'modes', role: 'vtolSwitch' }));
    return owners;
}

/*
 * Slots outside owned that are linked to an owned one: enabled ones whose activator or LC
 * operand (type 4) is an owned slot, and any slot an owned one has as activator or LC operand
 * (the script may move its own conditions into a slot it does not show). The
 * JavaScript Programming tab leaves the owned slots out of the script and moves the script's
 * conditions, so such a link breaks: a condition activated by an owned slot decompiles as an
 * "Orphaned action" (js/transpiler/transpiler/decompiler.js) and is saved without activator,
 * i.e. always active; an owned slot's activator or operand would point at whatever the
 * script puts into the moved slot. Returns the sorted slots outside owned.
 */
function wizardLinkedSlots(lcAt, owned, total = LC_COUNT) {
    const links = (c) => [c.activatorId, ...[[c.operandAType, c.operandAValue], [c.operandBType, c.operandBValue]]
        .filter(([type]) => type === 4).map(([, value]) => value)].filter((i) => Number.isInteger(i) && i >= 0);
    const out = new Set();
    for (let i = 0; i < total; i++) {
        const c = lcAt(i);
        if (!c || !c.enabled) continue;
        if (owned.has(i)) {
            links(c).forEach((j) => { if (!owned.has(j) && j < total) out.add(j); });
        } else if (links(c).some((j) => owned.has(j))) {
            out.add(i);
        }
    }
    return [...out].sort((a, b) => a - b);
}

/*
 * The slots to write when the JavaScript Programming tab saves around owned slots. MSP writes
 * by position (MSPHelper.sendLogicConditions), so every slot up to the last used one is given:
 * the script's condition (conditionMap: slot -> condition) where it has one and the slot is
 * not owned, otherwise the slot as it was (before[slot]), or empty() when there was none.
 */
function placeAroundOwners(conditionMap, owned, before, empty) {
    const last = Math.max(-1, ...conditionMap.keys(), ...owned);
    const out = [];
    for (let i = 0; i <= last; i++) {
        out.push(conditionMap.has(i) && !owned.has(i) ? conditionMap.get(i) : (before[i] || empty()));
    }
    return out;
}

/*
 * Transpiler output ("logic <slot> <enabled> <activator> <op> <aType> <aValue> <bType>
 * <bValue> <flags>", slots from 0) moved to the slots that are not reserved, in order:
 * slot, activator and operands of type LC (4) follow. Other lines stay.
 * Returns { lines, map (old slot -> new slot) }; throws when the free slots do not suffice.
 */
function remapLogicLines(lines, reserved, total = LC_COUNT) {
    const used = [];
    lines.forEach((l) => {
        if (!l.startsWith('logic ')) return;
        const slot = Number.parseInt(l.split(' ')[1], 10);
        if (!used.includes(slot)) used.push(slot);
    });
    used.sort((a, b) => a - b);
    const free = [];
    for (let i = 0; i < total && free.length < used.length; i++) if (!reserved.has(i)) free.push(i);
    if (free.length < used.length) throw new Error(`NO_FREE_SLOTS ${used.length} ${free.length}`);
    const map = new Map(used.map((s, k) => [s, free[k]]));
    const out = lines.map((l) => {
        if (!l.startsWith('logic ')) return l;
        const p = l.split(' ');
        p[1] = String(map.get(Number.parseInt(p[1], 10)));
        const act = Number.parseInt(p[3], 10);
        if (act >= 0 && map.has(act)) p[3] = String(map.get(act));
        for (const [t, v] of [[5, 6], [7, 8]]) {
            if (Number.parseInt(p[t], 10) === 4 && map.has(Number.parseInt(p[v], 10))) p[v] = String(map.get(Number.parseInt(p[v], 10)));
        }
        return p.join(' ');
    });
    return { lines: out, map };
}

// Hand the owners to a logic conditions collection (js/logicConditionsCollection.js) with
// labels and the line of free slots; used by the Programming tab and the Mixer tab's overlay
// i18n key of an owner's label, after 'logicWizardOwner_'
function ownerLabelKey(o) {
    if (o.kind === 'motorLock') return 'motorLock';
    if (o.kind === 'modes') return `modes_${o.role}`;
    return o.kind === 'helper' && o.role !== 'notButterfly' ? `${o.role}Helper` : o.role;
}

function applyWizardLcOwners(collection, store, FC, i18n) {
    const owners = wizardLcOwners(store, FC);
    const labels = new Map([...owners].map(([i, o]) => [i, i18n.getMessage('logicWizardOwner_' + ownerLabelKey(o))]));
    collection.setOwners(labels, (free, count, owned) => i18n.getMessage('logicFreeSlots', [free, count, owned]));
}

export { LC_COUNT, lcOwners, wizardLcOwners, fcLogicConditionAt, wizardLinkedSlots, placeAroundOwners,
    remapLogicLines, applyWizardLcOwners };
