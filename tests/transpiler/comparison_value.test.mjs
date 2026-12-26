#!/usr/bin/env node
// A comparison used as a value (gvar[0] = a < b) is a condition LC whose value is 1 or 0.
// It used to compile as ADD(a, b) without an error.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';

const TRUE = 0, GREATER_THAN = 2, LOWER_THAN = 3, EQUAL = 1, NOT = 12, ADD = 14, GVAR_SET = 18;
const OVERRIDE_THROTTLE = 29, DISABLE_GPS_FIX = 53;
const VALUE = 0, RC = 1, LC = 4, GVAR = 5;

function compile(code) {
    const result = new Transpiler().transpile(code);
    assert.ok(result.success, `transpile failed: ${result.error || JSON.stringify(result.errors)}`);
    return result;
}

function toLcs(result) {
    return result.commands.map(c => {
        const f = c.trim().split(/\s+/).slice(1).map(Number);
        return { index: f[0], enabled: f[1], activatorId: f[2], operation: f[3],
                 operandAType: f[4], operandAValue: f[5], operandBType: f[6], operandBValue: f[7], flags: f[8] };
    });
}

const lc = (index, operation, aT, aV, bT = VALUE, bV = 0, activatorId = -1) => ({ index, enabled: 1, activatorId,
    operation, operandAType: aT, operandAValue: aV, operandBType: bT, operandBValue: bV, flags: 0 });

const fields = (l) => [l.activatorId, l.operation, l.operandAType, l.operandAValue, l.operandBType, l.operandBValue];

describe('comparison as a value', () => {
    for (const [op, code] of [[LOWER_THAN, '<'], [GREATER_THAN, '>'], [EQUAL, '===']]) {
        test(`gvar[0] = gvar[2] ${code} 3 stores the comparison result`, () => {
            const lcs = toLcs(compile(`inav.gvar[0] = inav.gvar[2] ${code} 3;`));
            assert.ok(!lcs.some(l => l.operation === ADD), JSON.stringify(lcs));
            assert.deepEqual(fields(lcs[0]), [-1, op, GVAR, 2, VALUE, 3]);
            assert.deepEqual(fields(lcs[1]), [-1, GVAR_SET, VALUE, 0, LC, 0]);
        });
    }

    test('a synthesised comparison (>=) is still a comparison, not arithmetic', () => {
        const lcs = toLcs(compile('inav.gvar[0] = inav.gvar[2] >= 3;'));
        assert.ok(!lcs.some(l => l.operation === ADD), JSON.stringify(lcs));
        const set = lcs.find(l => l.operation === GVAR_SET);
        assert.equal(set.operandBType, LC);
        assert.ok([GREATER_THAN, NOT, LOWER_THAN].includes(lcs[set.operandBValue].operation));
    });

    test('an override value can be a comparison', () => {
        const lcs = toLcs(compile('inav.override.throttle = inav.gvar[2] > 5;'));
        assert.deepEqual(fields(lcs[0]), [-1, GREATER_THAN, GVAR, 2, VALUE, 5]);
        assert.deepEqual(fields(lcs[1]), [-1, OVERRIDE_THROTTLE, LC, 0, VALUE, 0]);
    });

    test('inside an if, the action keeps its activator', () => {
        const lcs = toLcs(compile('if (inav.rc[1].high) { inav.gvar[0] = inav.gvar[2] < 3; }'));
        const set = lcs.find(l => l.operation === GVAR_SET);
        assert.equal(lcs[set.activatorId].operandAType, RC);
        assert.equal(lcs[set.operandBValue].operation, LOWER_THAN);
    });

    test('arithmetic is unchanged', () => {
        const lcs = toLcs(compile('inav.gvar[0] = inav.gvar[2] * 3;'));
        assert.equal(lcs[0].operation, 16); // MUL
    });

    for (const op of ['&', '|', '<<', '>>', '^']) {
        test(`unsupported operator ${op} is an error, not ADD`, () => {
            const r = new Transpiler().transpile(`inav.gvar[0] = inav.gvar[2] ${op} 3;`);
            assert.ok(!r.success, `should not compile: ${(r.commands || []).join(' | ')}`);
            assert.match(r.error || JSON.stringify(r.errors), /Unsupported operator/);
        });
    }
});

describe('comparison as a function argument (raw parser nodes)', () => {
    test('Math.min(gvar[2] < 3, 5)', () => {
        const lcs = toLcs(compile('inav.gvar[0] = Math.min(inav.gvar[2] < 3, 5);'));
        assert.deepEqual(fields(lcs[0]), [-1, LOWER_THAN, GVAR, 2, VALUE, 3]);
        assert.deepEqual(fields(lcs[1]), [-1, 43, LC, 0, VALUE, 5]); // MIN
        assert.deepEqual(fields(lcs[2]), [-1, GVAR_SET, VALUE, 0, LC, 1]);
    });

    test('Math.max of two comparisons, with a flight operand', () => {
        const lcs = toLcs(compile('inav.gvar[0] = Math.max(inav.flight.homeDistance > 3, inav.gvar[1] > 1);'));
        assert.deepEqual(fields(lcs[0]), [-1, GREATER_THAN, 2, 1, VALUE, 3]);
        assert.deepEqual(fields(lcs[1]), [-1, GREATER_THAN, GVAR, 1, VALUE, 1]);
        assert.deepEqual(fields(lcs[2]), [-1, 44, LC, 0, LC, 1]); // MAX
    });

    test('inside an if, the action keeps its activator', () => {
        const lcs = toLcs(compile('if (inav.rc[1].high) { inav.gvar[0] = Math.min(inav.gvar[2] < 3, 5); }'));
        const set = lcs.find(l => l.operation === GVAR_SET);
        assert.equal(lcs[set.activatorId].operandAType, RC);
        assert.equal(lcs[lcs[set.operandBValue].operandAValue].operation, LOWER_THAN);
    });
});

describe('value ternary: each branch is a value gated by its condition (inactive LC = 0)', () => {
    // [consequent gated by cond, alternate gated by NOT cond, sum, set]
    const assertTernary = (lcs, condFields, a, b) => {
        assert.deepEqual(fields(lcs[0]), condFields);
        assert.deepEqual(fields(lcs[1]), [0, ADD, VALUE, a, VALUE, 0]);
        assert.deepEqual(fields(lcs[2]), [-1, NOT, LC, 0, VALUE, 0]);
        assert.deepEqual(fields(lcs[3]), [2, ADD, VALUE, b, VALUE, 0]);
        assert.deepEqual(fields(lcs[4]), [-1, ADD, LC, 1, LC, 3]);
        assert.deepEqual(fields(lcs[5]), [-1, GVAR_SET, VALUE, 0, LC, 4]);
    };

    test('comparison test', () => {
        assertTernary(toLcs(compile('inav.gvar[0] = inav.gvar[2] < 3 ? 10 : 20;')), [-1, LOWER_THAN, GVAR, 2, VALUE, 3], 10, 20);
    });

    test('boolean flight test', () => {
        assertTernary(toLcs(compile('inav.gvar[0] = inav.flight.isArmed ? 100 : 50;')), [-1, EQUAL, 2, 17, VALUE, 1], 100, 50);
    });

    test('cond ? 1 : 0 keeps the 1 (was a constant 0)', () => {
        const lcs = toLcs(compile('inav.gvar[0] = inav.gvar[2] === 3 ? 1 : 0;'));
        assert.deepEqual(lcs.map(fields), [[-1, EQUAL, GVAR, 2, VALUE, 3], [0, ADD, VALUE, 1, VALUE, 0], [-1, GVAR_SET, VALUE, 0, LC, 1]]);
    });

    test('a shared const branch value is wrapped in an LC gated by the condition', () => {
        const lcs = toLcs(compile('const k = inav.gvar[1] + 1;\ninav.gvar[0] = inav.gvar[2] < 3 ? k : 0;'));
        assert.deepEqual(lcs.map(fields), [
            [-1, LOWER_THAN, GVAR, 2, VALUE, 3],
            [-1, ADD, GVAR, 1, VALUE, 1],      // k: not gated by the condition
            [0, ADD, LC, 1, VALUE, 0],         // k, gated by the condition
            [-1, GVAR_SET, VALUE, 0, LC, 2]]);
    });

    test('a branch LC already gated by the condition is not wrapped again', () => {
        const lcs = toLcs(compile('inav.gvar[0] = inav.gvar[2] < 3 ? inav.gvar[1] + 1 : 0;'));
        assert.deepEqual(lcs.map(fields), [
            [-1, LOWER_THAN, GVAR, 2, VALUE, 3],
            [0, ADD, GVAR, 1, VALUE, 1],
            [-1, GVAR_SET, VALUE, 0, LC, 1]]);
    });

    test('an LC branch value is gated too', () => {
        const lcs = toLcs(compile('if (inav.rc[1].high) { inav.gvar[0] = inav.gvar[2] < 3 ? inav.gvar[1] + 1 : 0; }'));
        const set = lcs.find(l => l.operation === GVAR_SET);
        assert.equal(set.activatorId, 0);
        const gated = lcs[set.operandBValue];
        assert.equal(lcs[gated.activatorId].operation, LOWER_THAN);
    });
});

describe('a gvar test is truthy for any non-zero value', () => {
    for (const code of ['if (inav.gvar[1]) { inav.gvar[0] = 1; }', 'inav.gvar[0] = inav.gvar[1] ? 100 : 0;']) {
        test(code, () => {
            const lcs = toLcs(compile(code));
            assert.deepEqual(fields(lcs[0]), [-1, EQUAL, GVAR, 1, VALUE, 0]);
            assert.deepEqual(fields(lcs[1]), [-1, NOT, LC, 0, VALUE, 0]);
        });
    }
});

describe('disableGpsFix with a non-constant operand', () => {
    test('(x) > 0 compiles to operand A = x, as the firmware tests > 0 itself', () => {
        const lcs = toLcs(compile('inav.override.disableGpsFix = (inav.gvar[2]) > 0;'));
        assert.equal(lcs.length, 1, JSON.stringify(lcs));
        assert.deepEqual(fields(lcs[0]), [-1, DISABLE_GPS_FIX, GVAR, 2, VALUE, 0]);
    });

    test('another comparison gets its own LC', () => {
        const lcs = toLcs(compile('inav.override.disableGpsFix = inav.gvar[2] < 3;'));
        assert.deepEqual(fields(lcs[0]), [-1, LOWER_THAN, GVAR, 2, VALUE, 3]);
        assert.deepEqual(fields(lcs[1]), [-1, DISABLE_GPS_FIX, LC, 0, VALUE, 0]);
    });
});

describe('round trip (decompile -> compile gives the same LCs)', () => {
    const cases = {
        'gvar = comparison': [lc(0, LOWER_THAN, GVAR, 2, VALUE, 3), lc(1, GVAR_SET, VALUE, 0, LC, 0)],
        'override = comparison': [lc(0, GREATER_THAN, GVAR, 2, VALUE, 5), lc(1, OVERRIDE_THROTTLE, LC, 0)],
        'disableGpsFix = gvar (SITL program LC7)': [lc(0, DISABLE_GPS_FIX, GVAR, 2)],
        'disableGpsFix = comparison': [lc(0, LOWER_THAN, GVAR, 2, VALUE, 3), lc(1, DISABLE_GPS_FIX, LC, 0)],
        'SITL program from issue #2834 + INC/DEC + disableGpsFix': [
            lc(0, GVAR_SET, VALUE, 2, VALUE, 5), lc(1, GVAR_SET, GVAR, 2, VALUE, 50),
            lc(2, GVAR_SET, VALUE, 3, VALUE, 6), lc(3, 19, GVAR, 3, VALUE, 7),
            lc(4, GVAR_SET, VALUE, 4, VALUE, 7), lc(5, 20, GVAR, 4, VALUE, 1),
            lc(6, DISABLE_GPS_FIX, VALUE, 0), lc(7, DISABLE_GPS_FIX, GVAR, 2)],
    };
    for (const [name, lcs] of Object.entries(cases)) {
        test(name, () => {
            const once = new Decompiler().decompile(lcs).code;
            const back = toLcs(compile(once));
            assert.deepEqual(back.map(fields), lcs.map(fields), once);
            const twice = toLcs(compile(new Decompiler().decompile(back).code));
            assert.deepEqual(twice.map(fields), lcs.map(fields));
        });
    }
});
