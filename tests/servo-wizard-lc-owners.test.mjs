#!/usr/bin/env node
/**
 * Logic conditions of the servo wizard in the Programming tabs (js/servoWizardLcOwners.js):
 * which slots are the wizard's (from the stored result: lc, lcRoles, lcRules), and the
 * JavaScript Programming tab's conditions moved around them.
 * Expected values by hand from the wizard's layout (js/servoWizardGenerator.js
 * wizardLogicConditions): motor lock 0-3, roles 4-7, helpers 8-11 for the Ventus build.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { lcOwners, remapLogicLines, wizardLcOwners, wizardLinkedSlots, placeAroundOwners } from '../js/servoWizardLcOwners.js';
import { planLogicConditions } from '../js/servoWizardGenerator.js';
import { Decompiler } from '../js/transpiler/transpiler/decompiler.js';
import { Transpiler } from '../js/transpiler/transpiler/index.js';

const VENTUS = { ailerons: 3, flaps: 1, butterfly: true, camberFlaps: true, fullSpanAilerons: true,
    spoilers: 'wing', tail: 'conventional', drive: 'edf', gear: true };
const empty = () => Array.from({ length: 64 }, () => ({ enabled: 0, activatorId: -1, operation: 0,
    operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 0, flags: 0 }));

// The FC after Apply of storedResult(): what the wizard writes, the failsafe gate included,
// which the store leaves out (the roles' activator names it)
function onFc() {
    const fc = empty();
    planLogicConditions(VENTUS, empty(), null).conditions.forEach((c) => { fc[c.index] = { ...c }; });
    return fc;
}

function storedResult() {
    const p = planLogicConditions(VENTUS, empty(), null);
    return { lc: p.all, lcRoles: p.roles, lcRules: p.ruleConditions };
}

describe('which slots are the wizard\'s', () => {
    test('motor lock, the four roles, the helpers and the failsafe gate, each with its kind', () => {
        const result = storedResult();
        const fc = onFc();
        const o = lcOwners(result, (i) => fc[i]);
        assert.deepEqual([...o.entries()].map(([i, v]) => [i, v.kind, v.role || '']), [
            [0, 'motorLock', ''], [1, 'motorLock', ''], [2, 'motorLock', ''], [3, 'motorLock', ''],
            [4, 'role', 'camberSpeed'], [5, 'role', 'camberThermal'], [6, 'role', 'camberMid'], [7, 'role', 'butterfly'],
            [8, 'helper', 'notButterfly'], [9, 'helper', 'camberSpeed'], [10, 'helper', 'camberThermal'], [11, 'helper', 'camberMid'],
            [13, 'spoilerFailsafe', ''], [14, 'spoilerFailsafe', ''],
            [12, 'modes', 'failsafeGate'],
        ]);
    });

    test('only slots in use on the FC count; no stored result, none', () => {
        const result = storedResult();
        const fc = onFc();
        fc[7] = { ...fc[7], enabled: 0 };
        const o = lcOwners(result, (i) => fc[i]);
        assert.equal(o.has(7), false);
        assert.equal(o.size, 14, 'the gate still behind the camber roles');
        assert.equal(lcOwners(null, () => ({ enabled: 1 })).size, 0);
        assert.equal(lcOwners({ build: {} }, () => ({ enabled: 1 })).size, 0);
    });

    test('from the store of the connected FC (key as tabs/servoWizard.js: board and uid)', () => {
        const result = storedResult();
        const store = { get: () => ({ 'SITL-0-1-2': { build: VENTUS, result } }) };
        const FC = { CONFIG: { boardIdentifier: 'SITL', uid: [0, 1, 2] },
            LOGIC_CONDITIONS: { get: () => result.lc.map((c) => ({ getEnabled: () => true, getActivatorId: () => c.activatorId, getOperation: () => c.operation,
                getOperandAType: () => c.operandAType, getOperandAValue: () => c.operandAValue,
                getOperandBType: () => c.operandBType, getOperandBValue: () => c.operandBValue })) } };
        assert.equal(wizardLcOwners(store, FC).size, 12);
        assert.equal(wizardLcOwners(store, { ...FC, CONFIG: { boardIdentifier: 'SITL', uid: [9] } }).size, 0, 'another FC');
    });
});

describe('the Modes tab\'s helpers of a butterfly range in the middle (from the FC, not the store)', () => {
    test('butterfly role turned into AND(LC 20, LC 21): those two are the Modes tab\'s, low = GREATER_THAN', () => {
        const result = storedResult();
        const fc = empty();
        result.lc.forEach((c) => { fc[c.index] = { ...c }; });
        fc[20] = { ...fc[20], enabled: 1, operation: 2, operandAType: 1, operandAValue: 13, operandBValue: 1400 };
        fc[21] = { ...fc[21], enabled: 1, operation: 3, operandAType: 1, operandAValue: 13, operandBValue: 1600 };
        fc[7] = { ...fc[7], operation: 7, operandAType: 4, operandAValue: 20, operandBType: 4, operandBValue: 21 };
        const o = lcOwners(result, (i) => fc[i]);
        assert.deepEqual([o.get(20), o.get(21)], [{ kind: 'modes', role: 'butterflyLow' }, { kind: 'modes', role: 'butterflyHigh' }]);
        assert.equal(o.size, 16);
        // released again (the role back to one comparison): no longer protected
        fc[7] = { ...fc[7], operation: 2, operandAType: 1, operandAValue: 13, operandBType: 0, operandBValue: 1666 };
        assert.equal(lcOwners(result, (i) => fc[i]).has(20), false);
    });
});

describe('RC failsafe: butterfly off, camber neutral (gate of the Modes tab)', () => {
    test('the role\'s activator NOT(FLIGHT IS_FAILSAFE) is protected; another activator is not', () => {
        const result = storedResult();
        const fc = empty();
        result.lc.forEach((c) => { fc[c.index] = { ...c }; });
        // gate: NOT(12), operand A FLIGHT (2) = 24 IS_FAILSAFE (logic_condition.h:136)
        fc[30] = { ...fc[30], enabled: 1, operation: 12, operandAType: 2, operandAValue: 24 };
        fc[7] = { ...fc[7], activatorId: 30 };
        assert.deepEqual(lcOwners(result, (i) => fc[i]).get(30), { kind: 'modes', role: 'failsafeGate' });
        fc[31] = { ...fc[31], enabled: 1, operation: 12, operandAType: 2, operandAValue: 23 }; // IS_LANDING: not the gate
        fc[7] = { ...fc[7], activatorId: 31 };
        assert.equal(lcOwners(result, (i) => fc[i]).has(31), false);
    });

    test('camber only (no butterfly role): the gate on camberSpeed / camberThermal is protected', () => {
        const p = planLogicConditions({ ...VENTUS, butterfly: false, motorLock: false }, empty(), null);
        const result = { lc: p.all, lcRoles: p.roles, lcRules: p.ruleConditions };
        const fc = empty();
        result.lc.forEach((c) => { fc[c.index] = { ...c }; });
        fc[30] = { ...fc[30], enabled: 1, operation: 12, operandAType: 2, operandAValue: 24 };
        fc[p.roles.camberSpeed] = { ...fc[p.roles.camberSpeed], activatorId: 30 };
        fc[p.roles.camberThermal] = { ...fc[p.roles.camberThermal], activatorId: 30 };
        const o = lcOwners(result, (i) => fc[i]);
        assert.deepEqual(o.get(30), { kind: 'modes', role: 'failsafeGate' });
        assert.equal([...o.values()].filter((v) => v.role === 'failsafeGate').length, 1, 'one gate, once');
    });

    test('a second wizard run keeps the role\'s activator (the role is not written again)', () => {
        const fc = empty();
        const first = planLogicConditions(VENTUS, fc, null);
        first.conditions.forEach((c) => { fc[c.index] = { ...c }; });
        fc[30] = { ...fc[30], enabled: 1, operation: 12, operandAType: 2, operandAValue: 24 };
        fc[7] = { ...fc[7], activatorId: 30 };
        const second = planLogicConditions(VENTUS, fc, { lc: first.all, roles: first.roles });
        assert.equal(second.conditions.some((c) => c.index === 7), false, 'butterfly role not written');
        assert.equal(second.all.find((c) => c.index === 7).activatorId, 30, 'stored with the activator');
        assert.equal(second.clears.some((c) => c.index === 30), false);
    });
});

describe('JavaScript Programming tab around the wizard\'s slots', () => {
    test('slots, activator and LC operands follow; other lines stay', () => {
        const lines = [
            'logic 0 1 -1 2 1 9 0 1500 0',      // RC9 > 1500
            'logic 1 1 0 18 0 0 4 0 0',         // activated by 0, GVAR 0 = LC 0
            'logic 2 1 -1 7 4 0 4 1 0',         // AND(LC 0, LC 1)
            'gvar 0 0',
        ];
        const r = remapLogicLines(lines, new Set([0, 1, 2, 3, 5]));
        assert.deepEqual(r.lines, [
            'logic 4 1 -1 2 1 9 0 1500 0',
            'logic 6 1 4 18 0 0 4 4 0',
            'logic 7 1 -1 7 4 4 4 6 0',
            'gvar 0 0',
        ]);
        assert.deepEqual([...r.map.entries()], [[0, 4], [1, 6], [2, 7]]);
    });

    test('no reserved slots: unchanged', () => {
        const lines = ['logic 0 1 -1 2 1 9 0 1500 0', 'logic 1 1 0 12 4 0 0 0 0'];
        assert.deepEqual(remapLogicLines(lines, new Set()).lines, lines);
    });

    test('not enough free slots: refused', () => {
        const reserved = new Set(Array.from({ length: 63 }, (_, i) => i));
        assert.throws(() => remapLogicLines(['logic 0 1 -1 0 0 0 0 0 0', 'logic 1 1 -1 0 0 0 0 0 0'], reserved), /NO_FREE_SLOTS 2 1/);
    });
});

// Store older than the FC (FC reset or wiped, slots reused by the user): the wizard claims a
// slot only while the FC still holds its condition. Operations GREATER_THAN 2, LOWER_THAN 3,
// AND 7, OR 8, NOR 11, NOT 12, OVERRIDE_THROTTLE 29; operand types VALUE 0, RC 1, FLIGHT 2,
// LC 4 (logic_condition.h:34-81, :100-108).
describe('stale store: the user\'s conditions are never claimed', () => {
    const lc = (op, aType, aValue, bType = 0, bValue = 0, activatorId = -1) => ({ enabled: 1, activatorId, operation: op,
        operandAType: aType, operandAValue: aValue, operandBType: bType, operandBValue: bValue, flags: 0 });

    test('roles only (camber, no motor lock): the user\'s conditions in the role slots are not the wizard\'s', () => {
        const p = planLogicConditions({ ...VENTUS, butterfly: false, drive: 'nose' }, empty(), null);
        assert.deepEqual(p.roles, { camberSpeed: 0, camberThermal: 1, camberMid: 2 }, 'layout as assumed below');
        const result = { lc: p.all, lcRoles: p.roles, lcRules: p.ruleConditions };
        const fc = empty();
        fc[0] = lc(2, 2, 1, 0, 100);        // FLIGHT home distance > 100: no RC comparison
        fc[1] = lc(12, 4, 0);               // NOT(LC 0)
        fc[2] = lc(7, 4, 0, 4, 1);          // AND(LC 0, LC 1): not the NOR of the roles
        assert.equal(lcOwners(result, (i) => fc[i]).size, 0);
    });

    test('a motor lock condition the user changed is no longer the wizard\'s; the unchanged ones are', () => {
        const result = storedResult();
        const fc = onFc();
        fc[1] = { ...fc[1], operandBValue: 3000 };   // delay changed
        const o = lcOwners(result, (i) => fc[i]);
        assert.deepEqual([0, 1, 2, 3].map((i) => o.has(i)), [true, false, true, true]);
    });

    test('camberMid: NOR of the two camber roles in either order; NOR of anything else is not the role', () => {
        const result = storedResult();
        const fc = onFc();
        fc[6] = lc(11, 4, 5, 4, 4);
        assert.deepEqual(lcOwners(result, (i) => fc[i]).get(6), { kind: 'role', role: 'camberMid' });
        fc[6] = lc(11, 4, 4, 4, 20);
        assert.equal(lcOwners(result, (i) => fc[i]).has(6), false);
    });

    test('the Modes tab\'s helpers and gate count only behind a role the FC still holds', () => {
        const result = storedResult();
        const fc = onFc();
        fc[20] = lc(2, 1, 13, 0, 1400);
        fc[21] = lc(3, 1, 13, 0, 1600);
        fc[30] = lc(12, 2, 24);                      // NOT(FLIGHT IS_FAILSAFE)
        fc[7] = lc(8, 4, 20, 4, 21, 30);             // OR, not a butterfly form
        const o = lcOwners(result, (i) => fc[i]);
        assert.deepEqual([o.has(7), o.has(20), o.has(21), o.has(30)], [false, false, false, false]);
        fc[7] = lc(7, 4, 20, 4, 21, 30);             // AND: the Modes tab's middle range
        const o2 = lcOwners(result, (i) => fc[i]);
        assert.deepEqual([o2.has(7), o2.has(20), o2.has(21), o2.has(30)], [true, true, true, true]);
    });

    test('every form the Modes tab writes is a role (radio-setup js/gliderTriggers.js)', () => {
        const result = storedResult();
        const fc = onFc();
        fc[30] = lc(12, 2, 24);
        fc[4] = lc(2, 1, 12, 0, 1750, 30);           // speed: RC12 > 1750, gated
        fc[5] = lc(3, 1, 12, 0, 1250, 30);           // thermal: RC12 < 1250, gated
        fc[7] = lc(3, 1, 13, 0, 1300, 30);           // butterfly: range from the bottom
        const o = lcOwners(result, (i) => fc[i]);
        assert.deepEqual([4, 5, 6, 7].map((i) => o.get(i) && o.get(i).role), ['camberSpeed', 'camberThermal', 'camberMid', 'butterfly']);
    });
});

// The JavaScript Programming tab leaves the wizard's slots out of the script. A condition linked
// to one of them cannot survive that, so saving from there is refused (tabs/javascript_programming.js).
describe('JavaScript Programming tab: conditions linked to the wizard\'s', () => {
    const lc = (op, aType, aValue, bType = 0, bValue = 0, activatorId = -1, enabled = 1) => ({ enabled, activatorId, operation: op,
        operandAType: aType, operandAValue: aValue, operandBType: bType, operandBValue: bValue, flags: 0 });

    test('activator or LC operand on a wizard slot, or a wizard slot\'s activator outside: linked', () => {
        const result = storedResult();
        const fc = onFc();
        fc[40] = lc(29, 0, 1200, 0, 0, 7);           // OVERRIDE_THROTTLE while butterfly
        fc[41] = lc(2, 4, 6, 0, 0);                  // LC 6 (camberMid) > 0
        fc[42] = lc(2, 1, 9, 0, 1500);               // unrelated
        fc[43] = lc(29, 0, 1200, 0, 0, 7, 0);        // disabled: not in the script
        fc[50] = lc(12, 2, 23);                      // NOT(FLIGHT IS_LANDING): not the Modes tab's gate
        fc[4] = { ...fc[4], activatorId: 50 };       // camberSpeed activated by the user's condition
        const owners = lcOwners(result, (i) => fc[i]);
        assert.equal(owners.has(4) && !owners.has(50), true);
        assert.deepEqual(wizardLinkedSlots((i) => fc[i], new Set(owners.keys())), [40, 41, 50]);
    });

    test('the wizard\'s and the Modes tab\'s own links are not; no owners, nothing linked', () => {
        const result = storedResult();
        const fc = onFc();
        fc[20] = lc(2, 1, 13, 0, 1400);
        fc[21] = lc(3, 1, 13, 0, 1600);
        fc[30] = lc(12, 2, 24);
        fc[7] = lc(7, 4, 20, 4, 21, 30);
        const owners = lcOwners(result, (i) => fc[i]);
        assert.deepEqual(wizardLinkedSlots((i) => fc[i], new Set(owners.keys())), []);
        fc[40] = lc(29, 0, 1200, 0, 0, 7);
        assert.deepEqual(wizardLinkedSlots((i) => fc[i], new Set()), []);
    });

    test('why: without the activator slot the decompiler gives an orphaned action, saved always active', () => {
        const fc = onFc();
        fc[40] = lc(29, 0, 1200, 0, 0, 7);
        const owned = new Set(lcOwners(storedResult(), (i) => fc[i]).keys());
        const script = fc.map((c, index) => ({ ...c, index })).filter((c) => !owned.has(c.index));
        const d = new Decompiler().decompile(script, { let_variables: {}, var_variables: {} });
        assert.match(d.code, /Orphaned action/);
        const t = new Transpiler().transpile(d.code);
        assert.equal(t.success, true);
        const line = t.commands.find((l) => l.startsWith('logic ') && l.split(' ')[4] === '29');
        assert.equal(line.split(' ')[3], '-1', 'activator lost');
    });

    test('save around the owners: every slot by position, the script\'s where free, the rest as it was', () => {
        const before = ['b0', 'b1', 'b2', 'b3'];
        const map = new Map([[0, 's0'], [1, 'sX'], [5, 's5']]);
        assert.deepEqual(placeAroundOwners(map, new Set([1, 2]), before, () => 'E'), ['s0', 'b1', 'b2', 'b3', 'E', 's5']);
        assert.deepEqual(placeAroundOwners(new Map(), new Set([2]), [], () => 'E'), ['E', 'E', 'E']);
    });
});
