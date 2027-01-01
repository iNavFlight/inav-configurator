'use strict';

/*
 * Logic conditions that belong to the servo wizard (the Programming tab must not offer them):
 * the motor lock, the triggers with fixed roles the Modes tab sets (camber
 * speed / thermal / neutral, butterfly), the wizard's helpers and the two that retract the
 * spoilers in failsafe. They come from the configurator store of this FC
 * (servoWizardBuilds[fc].result, written on Apply) and count only while the FC still holds
 * them: a role in a role form (logicRoleMatches), every other one exactly as stored. So after
 * an FC reset the store never claims the user's conditions.
 */

import { LC, LC_COUNT, logicRoleMatches, sameLogicCondition, isFailsafeGate, isSpoilerCondition, lcLinks } from './servoWizardGenerator.js';
import { readPerFc } from './fcIdentity.js';
import { readVtolSwitch } from './vtolSwitch.js';

export const STORE_BUILDS = 'servoWizardBuilds';

// { role: slot } -> { slot: role }
const roleBySlot = (slots) => Object.fromEntries(Object.entries(slots || {}).map(([role, i]) => [i, role]));

// Owner of the stored condition c while the FC still holds it, else null
function storedOwner(c, lcAt, roles, roleAt, ruleAt) {
    const role = roleAt[c.index];
    if (role) return logicRoleMatches(role, lcAt(c.index), roles) ? { kind: 'role', role } : null;
    if (!sameLogicCondition(lcAt(c.index), c)) return null;
    if (ruleAt[c.index]) return { kind: 'helper', role: ruleAt[c.index] };
    // feeds the camber helpers
    if (c.operation === LC.OP_NOT && c.operandAType === LC.OPERAND_LC && roleAt[c.operandAValue] === 'butterfly') {
        return { kind: 'helper', role: 'notButterfly' };
    }
    if (isSpoilerCondition(c)) return { kind: 'spoilerFailsafe' };
    return { kind: 'motorLock' };
}

/*
 * The gate NOT(FLIGHT IS_FAILSAFE) of the roles (wizardLogicConditions) is not stored: it is
 * known by their activator. roleOnFc(name): the owned role condition on the FC, or null.
 */
function addFailsafeGates(owners, roleOnFc, lcAt) {
    for (const name of ['butterfly', 'camberSpeed', 'camberThermal']) {
        const gate = roleOnFc(name)?.activatorId;
        if (gate >= 0 && !owners.has(gate) && isFailsafeGate(lcAt(gate))) owners.set(gate, { kind: 'modes', role: 'failsafeGate' });
    }
}

// A butterfly role that is an AND has a range in the middle: its two operands are the Modes
// tab's, the one testing GREATER_THAN the low end
function addButterflyRange(owners, butterfly, lcAt) {
    if (butterfly?.operation !== LC.OP_AND) return;
    for (const i of [butterfly.operandAValue, butterfly.operandBValue]) {
        const h = lcAt(i);
        if (!h?.enabled || owners.has(i)) continue;
        owners.set(i, { kind: 'modes', role: h.operation === LC.OP_GREATER_THAN ? 'butterflyLow' : 'butterflyHigh' });
    }
}

/*
 * result: the stored wizard result; lcAt(index): that slot on the FC as { enabled, activatorId, operation,
 * operandAType, operandAValue, operandBType, operandBValue, flags } or null.
 * Returns Map index -> { kind: 'role' | 'helper' | 'motorLock' | 'spoilerFailsafe' | 'modes', role? } (role for
 * 'role', for a helper the role whose rules it carries, for 'modes' butterflyLow / High /
 * failsafeGate / vtolSwitch). Those of kind 'modes' come from the FC, not the store.
 */
function lcOwners(result, lcAt) {
    const owners = new Map();
    if (!Array.isArray(result?.lc)) return owners;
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

// FC.LOGIC_CONDITIONS (js/fc.js) as plain objects
function plainLogicConditions(FC) {
    return (FC.LOGIC_CONDITIONS?.get?.() ?? []).map((c) => ({
        enabled: c.getEnabled(), activatorId: c.getActivatorId(), operation: c.getOperation(),
        operandAType: c.getOperandAType(), operandAValue: c.getOperandAValue(),
        operandBType: c.getOperandBType(), operandBValue: c.getOperandBValue(), flags: c.getFlags(),
    }));
}

// Slot i of them, or null
function fcLogicConditionAt(FC) {
    const list = plainLogicConditions(FC);
    return (i) => list[i] ?? null;
}

// The owners for the connected FC (by its unique ID, js/fcIdentity.js; none without it), and
// those of the VTOL switch, known by what the FC holds (FC.MODE_RANGES)
function wizardLcOwners(store, FC) {
    const at = fcLogicConditionAt(FC);
    const owners = lcOwners(readPerFc(store, STORE_BUILDS, FC)?.result, at);
    const conditions = Array.from({ length: LC_COUNT }, (_, i) => at(i));
    if (!conditions.includes(null)) readVtolSwitch(conditions, FC.MODE_RANGES || [])?.slots.forEach((i) => owners.set(i, { kind: 'modes', role: 'vtolSwitch' }));
    return owners;
}

/*
 * Slots outside owned that are linked to an owned one by activator or LC operand, either way,
 * sorted. The JavaScript Programming tab leaves the owned slots out of the script and moves the
 * script's conditions, so such a link breaks: a condition activated by an owned slot decompiles
 * as an "Orphaned action" (js/transpiler/transpiler/decompiler.js) and is saved without
 * activator, i.e. always active; an owned slot's activator or operand would point at whatever
 * the script puts into the moved slot.
 */
function wizardLinkedSlots(lcAt, owned) {
    const out = new Set();
    for (let i = 0; i < LC_COUNT; i++) {
        const c = lcAt(i);
        if (!c?.enabled) continue;
        if (owned.has(i)) {
            lcLinks(c).forEach((j) => { if (!owned.has(j) && j < LC_COUNT) out.add(j); });
        } else if (lcLinks(c).some((j) => owned.has(j))) {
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
    const isLogic = (l) => l.startsWith('logic ');
    const used = [...new Set(lines.filter(isLogic).map((l) => Number(l.split(' ')[1])))].sort((a, b) => a - b);
    const free = Array.from({ length: total }, (_, i) => i).filter((i) => !reserved.has(i));
    if (free.length < used.length) throw new Error(`NO_FREE_SLOTS ${used.length} ${free.length}`);
    const map = new Map(used.map((s, k) => [s, free[k]]));
    const moved = (slot) => map.get(Number(slot)) ?? slot;
    const out = lines.map((l) => {
        if (!isLogic(l)) return l;
        const p = l.split(' ');
        for (const i of [1, 3]) p[i] = moved(p[i]);
        for (const [t, v] of [[5, 6], [7, 8]]) {
            if (Number(p[t]) === LC.OPERAND_LC) p[v] = moved(p[v]);
        }
        return p.join(' ');
    });
    return { lines: out, map };
}

// i18n key of an owner's label, after 'logicWizardOwner_'
function ownerLabelKey(o) {
    if (o.kind === 'motorLock' || o.kind === 'spoilerFailsafe') return o.kind;
    if (o.kind === 'modes') return `modes_${o.role}`;
    return o.kind === 'helper' && o.role !== 'notButterfly' ? `${o.role}Helper` : o.role;
}

// collection: js/logicConditionsCollection.js
function applyWizardLcOwners(collection, store, FC, i18n) {
    const owners = wizardLcOwners(store, FC);
    const labels = new Map([...owners].map(([i, o]) => [i, i18n.getMessage('logicWizardOwner_' + ownerLabelKey(o))]));
    collection.setOwners(labels, (free, count, owned) => i18n.getMessage('logicFreeSlots', [free, count, owned]));
}

export { LC_COUNT, lcOwners, wizardLcOwners, plainLogicConditions, fcLogicConditionAt, wizardLinkedSlots, placeAroundOwners,
    remapLogicLines, applyWizardLcOwners };
