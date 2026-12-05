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

const STORE_BUILDS = 'servoWizardBuilds';
const LC_COUNT = 64; // MAX_LOGIC_CONDITIONS, src/main/programming/logic_condition.h:29

// Store key of the connected FC, as tabs/servoWizard.js fcKey()
function fcStoreKey(FC) {
    const uid = FC.CONFIG && FC.CONFIG.uid ? FC.CONFIG.uid.join('-') : 'unknown';
    return `${(FC.CONFIG && FC.CONFIG.boardIdentifier) || 'fc'}-${uid}`;
}

/*
 * result: the stored wizard result; lcAt(index): that slot on the FC as { enabled, activatorId, operation,
 * operandAType, operandAValue, operandBType, operandBValue } or null.
 * Returns Map index -> { kind: 'role' | 'helper' | 'motorLock' | 'modes', role? } (role for
 * 'role', for a helper the role whose rules it carries, for 'modes' butterflyLow / High /
 * failsafeGate).
 * The Modes tab's own helpers come from the FC, not the store (as agreed with the radio
 * wizard): a butterfly role that is AND(7) of two conditions (operand type 4) has a range in
 * the middle; those two are the Modes tab's, the one testing GREATER_THAN the low end.
 */
function lcOwners(result, lcAt) {
    const owners = new Map();
    if (!result || !Array.isArray(result.lc)) return owners;
    const roles = result.lcRoles || {};
    const roleAt = {};
    Object.entries(roles).forEach(([role, i]) => { roleAt[i] = role; });
    const ruleAt = {};
    Object.entries(result.lcRules || {}).forEach(([role, i]) => { ruleAt[i] = role; });
    for (const c of result.lc) {
        if (!c || !Number.isInteger(c.index)) continue;
        if (roleAt[c.index]) {
            if (logicRoleMatches(roleAt[c.index], lcAt(c.index), roles)) owners.set(c.index, { kind: 'role', role: roleAt[c.index] });
            continue;
        }
        if (!sameLogicCondition(lcAt(c.index), c)) continue;
        if (ruleAt[c.index]) owners.set(c.index, { kind: 'helper', role: ruleAt[c.index] });
        // NOT(butterfly) (operation 12 on the butterfly role) feeds the camber helpers
        else if (c.operation === 12 && c.operandAType === 4 && roleAt[c.operandAValue] === 'butterfly') {
            owners.set(c.index, { kind: 'helper', role: 'notButterfly' });
        }
        else owners.set(c.index, { kind: 'motorLock' });
    }
    const bf = result.lcRoles && result.lcRoles.butterfly;
    const role = bf !== undefined && owners.has(bf) ? lcAt(bf) : null;
    // RC failsafe (AUX channels hold their last value, rx.c:504-510): butterfly
    // off and camber neutral. The Modes tab activates the butterfly, camberSpeed and
    // camberThermal roles by one gate NOT(FLIGHT IS_FAILSAFE), operation 12 on operand type
    // FLIGHT (2) value 24; a false activator gives 0 (logic_condition.c:568-597), so the NOR
    // role camberMid turns true. The gate is the Modes tab's, also on a FC with camber only.
    for (const name of ['butterfly', 'camberSpeed', 'camberThermal']) {
        const i = result.lcRoles && result.lcRoles[name];
        const r = i !== undefined && owners.has(i) ? lcAt(i) : null;
        if (!r || !(r.activatorId >= 0) || owners.has(r.activatorId)) continue;
        const g = lcAt(r.activatorId);
        if (g && g.enabled && g.operation === 12 && g.operandAType === 2 && g.operandAValue === 24) {
            owners.set(r.activatorId, { kind: 'modes', role: 'failsafeGate' });
        }
    }
    if (role && role.operation === 7 && role.operandAType === 4 && role.operandBType === 4) {
        for (const i of [role.operandAValue, role.operandBValue]) {
            const h = lcAt(i);
            if (!h || !h.enabled || owners.has(i)) continue;
            owners.set(i, { kind: 'modes', role: h.operation === 2 ? 'butterflyLow' : 'butterflyHigh' });
        }
    }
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

// The owners for the connected FC, from the configurator store and FC.LOGIC_CONDITIONS
// (both passed in: js/store.js, js/fc.js)
function wizardLcOwners(store, FC) {
    const all = store.get(STORE_BUILDS, {}) || {};
    const entry = all[fcStoreKey(FC)];
    return lcOwners(entry && entry.result, fcLogicConditionAt(FC));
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
        const slot = parseInt(l.split(' ')[1], 10);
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
        p[1] = String(map.get(parseInt(p[1], 10)));
        const act = parseInt(p[3], 10);
        if (act >= 0 && map.has(act)) p[3] = String(map.get(act));
        for (const [t, v] of [[5, 6], [7, 8]]) {
            if (parseInt(p[t], 10) === 4 && map.has(parseInt(p[v], 10))) p[v] = String(map.get(parseInt(p[v], 10)));
        }
        return p.join(' ');
    });
    return { lines: out, map };
}

// Hand the owners to a logic conditions collection (js/logicConditionsCollection.js) with
// labels and the line of free slots; used by the Programming tab and the Mixer tab's overlay
function applyWizardLcOwners(collection, store, FC, i18n) {
    const owners = wizardLcOwners(store, FC);
    const key = (o) => (o.kind === 'motorLock' ? 'motorLock' : o.kind === 'helper' && o.role !== 'notButterfly' ? `${o.role}Helper`
        : o.kind === 'modes' ? `modes_${o.role}` : o.role);
    const labels = new Map([...owners].map(([i, o]) => [i, i18n.getMessage('logicWizardOwner_' + key(o))]));
    collection.setOwners(labels, (free, count, owned) => i18n.getMessage('logicFreeSlots', [free, count, owned]));
}

export { LC_COUNT, fcStoreKey, lcOwners, wizardLcOwners, fcLogicConditionAt, wizardLinkedSlots, placeAroundOwners,
    remapLogicLines, applyWizardLcOwners };
