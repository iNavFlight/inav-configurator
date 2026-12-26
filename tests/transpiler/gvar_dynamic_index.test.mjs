#!/usr/bin/env node
// Write index of a gvar assignment may be any operand; read index must be a literal.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';

const LOWER_THAN = 3, ADD = 14, GVAR_SET = 18, GVAR_INC = 19, GVAR_DEC = 20;
const VALUE = 0, RC = 1, LC = 4, GVAR = 5;

function compile(code) {
    const result = new Transpiler().transpile(code);
    assert.ok(result.success, `transpile failed: ${result.error || JSON.stringify(result.errors)}`);
    return result;
}

function toLcs(result) {
    // transpile() returns "logic i en act op aT aV bT bV flags" command strings
    return result.commands.map(c => {
        const f = c.trim().split(/\s+/).slice(1).map(Number);
        return { index: f[0], enabled: f[1], activatorId: f[2], operation: f[3],
                 operandAType: f[4], operandAValue: f[5], operandBType: f[6], operandBValue: f[7], flags: f[8] };
    });
}

const lc = (index, operation, aT, aV, bT, bV) => ({ index, enabled: 1, activatorId: -1, operation,
    operandAType: aT, operandAValue: aV, operandBType: bT, operandBValue: bV, flags: 0 });

describe('dynamic gvar write index', () => {
    test('gvar[rc[1]] = 0 compiles to GVAR_SET with an RC operand A', () => {
        const lcs = toLcs(compile('inav.gvar[inav.rc[1]] = 0;'));
        assert.equal(lcs[0].operation, GVAR_SET);
        assert.equal(lcs[0].operandAType, RC);
        assert.equal(lcs[0].operandAValue, 1);
        assert.equal(lcs[0].operandBType, VALUE);
        assert.equal(lcs[0].operandBValue, 0);
    });

    test('gvar[gvar[2]] = 50 uses a GVAR operand as the index', () => {
        const lcs = toLcs(compile('inav.gvar[2] = 5;\ninav.gvar[inav.gvar[2]] = 50;'));
        assert.equal(lcs[1].operation, GVAR_SET);
        assert.equal(lcs[1].operandAType, GVAR);
        assert.equal(lcs[1].operandAValue, 2);
    });

    test('a dynamic write is not collapsed into GVAR_INC', () => {
        const lcs = toLcs(compile('inav.gvar[inav.rc[1]] = inav.gvar[0] + 1;'));
        assert.ok(lcs.every(lc => lc.operation !== GVAR_INC));
    });

    test('round trip: decompile output matches the source', () => {
        const lcs = toLcs(compile('inav.gvar[2] = 5;\ninav.gvar[inav.gvar[2]] = 50;'));
        const out = new Decompiler().decompile(lcs).code;
        assert.match(out, /inav\.gvar\[inav\.gvar\[2\]\] = 50;/);
    });

    test('round trip: logic conditions from the issue decompile with the RC index and read gvar[4] literally', () => {
        const lcs = [
            { index: 0, enabled: 1, activatorId: -1, operation: 18, operandAType: 1, operandAValue: 1, operandBType: 0, operandBValue: 0, flags: 0 },
            { index: 1, enabled: 1, activatorId: -1, operation: 1, operandAType: 5, operandAValue: 4, operandBType: 0, operandBValue: 0, flags: 0 },
        ];
        const out = new Decompiler().decompile(lcs).code;
        assert.match(out, /inav\.gvar\[inav\.rc\[1\]\] = 0;/);
        const recompiled = toLcs(compile(out));
        assert.equal(recompiled[0].operation, 18);
        assert.equal(recompiled[0].operandAType, 1);
        assert.equal(recompiled[0].operandAValue, 1);
    });

    test('a read still needs a literal gvar index', () => {
        const result = new Transpiler().transpile('inav.gvar[0] = inav.gvar[inav.rc[1]];');
        assert.ok(!result.success, 'dynamic read index should be rejected');
    });
});

describe('condition cache after a dynamic write', () => {
    test('second identical if re-emits its comparison', () => {
        const cmp = toLcs(compile(
`if (inav.gvar[0] < 2) { inav.gvar[1] = 1; }
inav.gvar[inav.rc[1]] = 0;
if (inav.gvar[0] < 2) { inav.gvar[2] = 1; }`)).filter(l => l.operation === LOWER_THAN);
        assert.equal(cmp.length, 2, `expected 2 LOWER_THAN LCs, got ${cmp.length}`);
    });
});

describe('arithmetic write index', () => {
    test('rc[1]+1 index compiles to GVAR_SET with LC operand A, or errors cleanly', () => {
        const r = new Transpiler().transpile('inav.gvar[inav.rc[1] + 1] = 0;');
        if (!r.success) {
            const msg = r.error || JSON.stringify(r.errors);
            assert.ok(!msg.includes('[object Object]'), msg);
            return;
        }
        const lcs = toLcs(r);
        const set = lcs.find(l => l.operation === GVAR_SET);
        assert.ok(set, 'no GVAR_SET');
        assert.equal(set.operandAType, LC);
        assert.equal(lcs[set.operandAValue].operation, ADD);
    });
    test('hand-built ADD + GVAR_SET(LC index) decompiles and recompiles', () => {
        const lcs = [lc(0, ADD, RC, 1, VALUE, 1), lc(1, GVAR_SET, LC, 0, VALUE, 0)];
        const out = new Decompiler().decompile(lcs).code;
        const r = new Transpiler().transpile(out);
        assert.ok(r.success, `recompile failed: ${r.error || JSON.stringify(r.errors)}\n${out}`);
    });
});

describe('dynamic INC/DEC round trip', () => {
    for (const [name, op] of [['INC', GVAR_INC], ['DEC', GVAR_DEC]]) {
        test(`GVAR_${name} with RC index round trips`, () => {
            const out = new Decompiler().decompile([lc(0, op, RC, 1, VALUE, 3)]).code;
            const r = new Transpiler().transpile(out);
            assert.ok(r.success, `recompile failed: ${r.error || JSON.stringify(r.errors)}\n${out}`);
            const l = toLcs(r).find(x => x.operation === op);
            assert.ok(l, `no recompiled op ${op}: ${r.commands.join(' | ')}`);
            assert.equal(l.operandAType, RC);
            assert.equal(l.operandAValue, 1);
            assert.equal(l.operandBType, VALUE);
            assert.equal(l.operandBValue, 3);
        });
    }
});

describe('value validation after a dynamic index', () => {
    test('unknown property in the value is rejected', () => {
        const r = new Transpiler().transpile('inav.gvar[inav.rc[1]] = inav.flight.bogus;');
        assert.ok(!r.success, 'should fail transpile');
    });
});

describe('related regressions', () => {
    test('a literal top-level gvar write between identical ifs re-emits the comparison', () => {
        const lcs = toLcs(compile('if (inav.gvar[0] < 2) { inav.gvar[1] = 1; }\ninav.gvar[0] = 5;\nif (inav.gvar[0] < 2) { inav.gvar[2] = 1; }\n'));
        assert.equal(lcs.filter(l => l.operation === 3).length, 2);
    });

    test('dynamic gvar[i] = gvar[i] * 2 is rejected with a clear message', () => {
        const r = new Transpiler().transpile('inav.gvar[inav.rc[1]] = inav.gvar[inav.rc[1]] * 2;');
        assert.ok(!r.success);
        assert.doesNotMatch(r.error || '', /\[object Object\]/);
    });

    test('dynamic gvar[i] = gvar[i] + x compiles to GVAR_INC with the dynamic index', () => {
        const lcs = toLcs(compile('inav.gvar[inav.rc[1]] = inav.gvar[inav.rc[1]] + 3;'));
        assert.equal(lcs[0].operation, GVAR_INC);
        assert.equal(lcs[0].operandAType, RC);
        assert.equal(lcs[0].operandBValue, 3);
    });
});
