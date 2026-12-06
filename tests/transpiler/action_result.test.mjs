#!/usr/bin/env node
// An action's logic-condition result can be named in JS and used as an operand.
//   const c = inav.override.vtx.setPower(3);          // method form (result differs from the argument)
//   const t = (inav.override.throttle = 1500);        // assignment form (result == assigned value)
//   const c = cond && inav.override.vtx.setPower(3);  // && is the activator
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';

const OP = { GVAR_SET: 18, GVAR_INC: 19, SET_VTX_POWER_LEVEL: 25, OVERRIDE_THROTTLE: 29, INVERT_ROLL: 26, GREATER_THAN: 2 };
const T = { VALUE: 0, RC: 1, FLIGHT: 2, LC: 4, GVAR: 5 };

function transpile(code) {
    return new Transpiler().transpile(code);
}

function compile(code) {
    const result = transpile(code);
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

function lc(index, activatorId, operation, aT, aV, bT = 0, bV = 0) {
    return { index, enabled: 1, activatorId, operation, operandAType: aT, operandAValue: aV,
             operandBType: bT, operandBValue: bV, flags: 0 };
}

function decompile(lcs) {
    const r = new Decompiler().decompile(lcs);
    return { code: r.code, warnings: r.warnings || [] };
}

describe('compile: action result as an operand', () => {
    test('method form: setPower() result is usable as a gvar write index', () => {
        const lcs = toLcs(compile('const c = inav.override.vtx.setPower(3);\ninav.gvar[c] = 7;'));
        assert.equal(lcs[0].operation, OP.SET_VTX_POWER_LEVEL);
        assert.equal(lcs[0].operandAType, T.VALUE);
        assert.equal(lcs[0].operandAValue, 3);
        assert.equal(lcs[0].activatorId, -1);
        assert.equal(lcs[1].operation, OP.GVAR_SET);
        assert.equal(lcs[1].operandAType, T.LC);
        assert.equal(lcs[1].operandAValue, 0);
        assert.equal(lcs[1].operandBValue, 7);
    });

    test('method form is the same as the property form for the action itself', () => {
        const a = toLcs(compile('inav.override.vtx.setPower(3);'));
        const b = toLcs(compile('inav.override.vtx.power = 3;'));
        assert.deepEqual(a, b);
    });

    test('cond && action: the condition becomes the action activator', () => {
        const lcs = toLcs(compile('const c = inav.rc[5].high && inav.override.vtx.setPower(3);\ninav.gvar[c] = 7;'));
        const action = lcs.find(l => l.operation === OP.SET_VTX_POWER_LEVEL);
        assert.ok(action, 'VTX action emitted');
        assert.notEqual(action.activatorId, -1, 'action has an activator');
        const set = lcs.find(l => l.operation === OP.GVAR_SET);
        assert.equal(set.operandAType, T.LC);
        assert.equal(set.operandAValue, action.index, 'index reads the action LC, not the condition LC');
    });

    test('assignment form: throttle result equals the assigned value', () => {
        const lcs = toLcs(compile('const t = (inav.override.throttle = 1500);\nif (t > 1000) { inav.gvar[0] = 1; }'));
        const action = lcs.find(l => l.operation === OP.OVERRIDE_THROTTLE);
        assert.ok(action);
        const cmp = lcs.find(l => l.operation === OP.GREATER_THAN);
        assert.equal(cmp.operandAType, T.LC);
        assert.equal(cmp.operandAValue, action.index);
    });

    test('assignment form: gvar += n result is the new gvar value', () => {
        const lcs = toLcs(compile('const g = (inav.gvar[1] += 2);\ninav.gvar[g] = 0;'));
        const inc = lcs.find(l => l.operation === OP.GVAR_INC);
        assert.ok(inc);
        const set = lcs.find(l => l.operation === OP.GVAR_SET);
        assert.equal(set.operandAType, T.LC);
        assert.equal(set.operandAValue, inc.index);
    });

    test('existing statement forms are unchanged', () => {
        const lcs = toLcs(compile('if (inav.rc[5].high) {\n  inav.override.vtx.power = 3;\n}'));
        assert.equal(lcs.length, 2);
        assert.equal(lcs[1].operation, OP.SET_VTX_POWER_LEVEL);
        assert.equal(lcs[1].activatorId, 0);
    });
});

describe('analyzer: action result misuse', () => {
    test('property assignment whose firmware result differs is rejected with a pointer to the method', () => {
        const r = transpile('const p = (inav.override.vtx.power = 3);');
        assert.equal(r.success, false);
        assert.match(JSON.stringify(r.errors || r.error), /setPower/);
    });

    test('let/var result declarations are rejected', () => {
        const r = transpile('let c = inav.override.vtx.setPower(3);');
        assert.equal(r.success, false);
    });

    test('result declaration inside an if block is rejected', () => {
        const r = transpile('if (inav.rc[5].high) {\n  const c = inav.override.vtx.setPower(3);\n}');
        assert.equal(r.success, false);
    });
});

describe('decompile: referenced action results', () => {
    const vtxThenGvar = [
        lc(0, -1, OP.SET_VTX_POWER_LEVEL, T.VALUE, 3),
        lc(1, -1, OP.GVAR_SET, T.LC, 0, T.VALUE, 7),
    ];

    test('VTX power result used as a gvar index decompiles without logicCondition[N]', () => {
        const { code, warnings } = decompile(vtxThenGvar);
        assert.doesNotMatch(code, /logicCondition\[/);
        assert.match(code, /const (\w+) = inav\.override\.vtx\.setPower\(3\);/);
        const name = code.match(/const (\w+) = inav\.override\.vtx\.setPower\(3\);/)[1];
        assert.ok(code.includes(`inav.gvar[${name}] = 7;`), code);
        assert.ok(!warnings.some(w => /will not compile/.test(w)), warnings.join('\n'));
    });

    test('the hoisted action is not emitted a second time', () => {
        const { code } = decompile(vtxThenGvar);
        assert.equal((code.match(/setPower\(3\)/g) || []).length, 1, code);
        assert.doesNotMatch(code, /override\.vtx\.power = 3/);
    });

    test('activator is folded in with &&', () => {
        const { code } = decompile([
            lc(0, -1, 6 /* HIGH */, T.RC, 5),
            lc(1, 0, OP.SET_VTX_POWER_LEVEL, T.VALUE, 3),
            lc(2, -1, OP.GVAR_SET, T.LC, 1, T.VALUE, 7),
        ]);
        assert.match(code, /const \w+ = .*&& inav\.override\.vtx\.setPower\(3\);/, code);
    });

    test('constant-true action referenced as an operand is replaced by its condition', () => {
        const { code, warnings } = decompile([
            lc(0, -1, 6 /* HIGH */, T.RC, 5),
            lc(1, 0, OP.INVERT_ROLL, T.VALUE, 0),
            lc(2, -1, OP.GVAR_SET, T.VALUE, 1, T.LC, 1),
        ]);
        assert.doesNotMatch(code, /logicCondition\[/);
        assert.ok(!warnings.some(w => /will not compile/.test(w)), warnings.join('\n'));
    });
});

describe('round trip', () => {
    const sources = [
        'const c = inav.override.vtx.setPower(3);\ninav.gvar[c] = 7;',
        'const c = inav.rc[5].high && inav.override.vtx.setPower(3);\ninav.gvar[c] = 7;',
        'const t = (inav.override.throttle = 1500);\nif (t > 1000) {\n  inav.gvar[0] = 1;\n}',
        'const g = (inav.gvar[1] += 2);\ninav.gvar[g] = 0;',
    ];
    for (const src of sources) {
        test(`decompile(compile(x)) recompiles to the same logic conditions: ${src.split('\n')[0]}`, () => {
            const first = toLcs(compile(src));
            const { code, warnings } = decompile(first);
            assert.ok(!warnings.some(w => /will not compile/.test(w)), warnings.join('\n'));
            const second = toLcs(compile(code));
            assert.deepEqual(second, first, `decompiled:\n${code}`);
        });
    }
});

describe('side effects on existing behaviour', () => {
    test('compound assignment honours its operator (x += 2 used to compile as x = 2)', () => {
        const inc = toLcs(compile('inav.gvar[1] += 2;'));
        assert.equal(inc.length, 1);
        assert.equal(inc[0].operation, OP.GVAR_INC);
        assert.equal(inc[0].operandAValue, 1);
        assert.equal(inc[0].operandBValue, 2);
        const dec = toLcs(compile('inav.gvar[1] -= 2;'));
        assert.equal(dec[0].operation, 20);
        const mul = toLcs(compile('inav.gvar[1] *= 2;'));
        assert.equal(mul.length, 2, 'MUL then GVAR_SET');
        assert.equal(mul[0].operation, 16);
        assert.equal(mul[1].operation, OP.GVAR_SET);
    });

    test('unsupported compound operators are reported instead of silently miscompiled', () => {
        const r = transpile('inav.gvar[1] **= 2;');
        assert.equal(r.success, false);
    });

    test('CSE: a result declaration that mutates a gvar invalidates cached conditions', () => {
        const src = 'if (inav.gvar[1] < 2) { inav.gvar[2] = 1; }\n' +
                    'const g = (inav.gvar[1] += 5);\n' +
                    'if (inav.gvar[1] < 2) { inav.gvar[3] = 1; }';
        const lcs = toLcs(compile(src));
        const compares = lcs.filter(l => l.operation === 3 && l.operandAType === T.GVAR && l.operandAValue === 1);
        assert.equal(compares.length, 2, 'second comparison must be re-evaluated after the gvar changed');
    });

    test('the same condition can gate a result and a normal block', () => {
        const lcs = toLcs(compile('const c = inav.rc[5].high && inav.override.vtx.setPower(3);\nif (inav.rc[5].high) {\n  inav.gvar[0] = 1;\n}'));
        const conds = lcs.filter(l => l.operation === 6 && l.operandAType === T.RC && l.operandAValue === 5);
        assert.equal(conds.length, 1, 'condition LC is shared');
    });

    test('a user-chosen result name survives compile -> decompile through the variable map', () => {
        const res = compile('const changed = inav.override.vtx.setPower(3);\ninav.gvar[changed] = 7;');
        assert.ok(res.variableMap, 'transpile returns a variable map');
        const out = new Decompiler().decompile(toLcs(res), res.variableMap).code;
        assert.match(out, /const changed = inav\.override\.vtx\.setPower\(3\);/);
        assert.ok(out.includes('inav.gvar[changed] = 7;'), out);
    });

    test('a result read by two LCs is declared once', () => {
        const { code } = decompile([
            lc(0, -1, OP.SET_VTX_POWER_LEVEL, T.VALUE, 3),
            lc(1, -1, OP.GVAR_SET, T.LC, 0, T.VALUE, 7),
            lc(2, -1, OP.GVAR_SET, T.VALUE, 2, T.LC, 0),
        ]);
        assert.equal((code.match(/setPower\(3\)/g) || []).length, 1, code);
        assert.doesNotMatch(code, /logicCondition\[/);
    });

    test('an action used as an activator keeps its if block and gets no const', () => {
        const { code } = decompile([
            lc(0, -1, OP.SET_VTX_POWER_LEVEL, T.VALUE, 3),
            lc(1, 0, OP.GVAR_SET, T.VALUE, 1, T.VALUE, 1),
            lc(2, -1, OP.GVAR_SET, T.VALUE, 2, T.LC, 0),
        ]);
        assert.doesNotMatch(code, /const \w+ = .*setPower/, code);
    });

    test('result nested two activators deep is gated by the whole chain', () => {
        const { code } = decompile([
            lc(0, -1, 6, T.RC, 5),
            lc(1, 0, 6, T.RC, 6),
            lc(2, 1, OP.SET_VTX_POWER_LEVEL, T.VALUE, 3),
            lc(3, -1, OP.GVAR_SET, T.VALUE, 0, T.LC, 2),
        ]);
        assert.match(code, /const \w+ = inav\.rc\[5\]\.high && inav\.rc\[6\]\.high && inav\.override\.vtx\.setPower\(3\);/, code);
        assert.doesNotMatch(code, /if \(/, 'gating if blocks are not emitted separately');
    });
});

describe('review fixes: silent miscompiles and ordering', () => {
    test('if (a && b) with two action results keeps both conditions', () => {
        const lcs = toLcs(compile(
            'const a = inav.override.vtx.setPower(3);\nconst b = inav.override.vtx.setBand(3);\nif (a && b) { inav.gvar[0] = 1; }'));
        // b is gated by a: AND(b, 1) under a
        const and = lcs.find(l => l.operation === 7); // AND
        assert.ok(and, JSON.stringify(lcs));
        assert.deepEqual([and.activatorId, and.operandAType, and.operandAValue], [0, T.LC, 1]);
        const write = lcs.find(l => l.operation === OP.GVAR_SET);
        assert.equal(write.activatorId, and.index);
    });

    test('compound assignment on an override target is an error, not a silent drop', () => {
        const r = transpile('inav.override.throttle += 5;');
        assert.ok(!r.success, 'must not compile');
        // `x += 5` reads x, and an override cannot be read
        assert.match(JSON.stringify(r.errors || r.error), /cannot be read as a value/);
    });

    test('naming a constant-true action is rejected', () => {
        const r = transpile('const x = (inav.rc[1] = 1500);');
        assert.ok(!r.success);
    });

    test('hoisting does not move an action before an earlier write to the same gvar', () => {
        const { code } = decompile([
            lc(0, -1, OP.GVAR_SET, T.VALUE, 1, T.VALUE, 0),
            lc(1, -1, OP.GVAR_INC, T.VALUE, 1, T.VALUE, 2),
            lc(2, -1, OP.GREATER_THAN, T.LC, 1, T.VALUE, 1),
            lc(3, 2, OP.GVAR_SET, T.VALUE, 0, T.VALUE, 1),
        ]);
        assert.doesNotMatch(code, /const \w+ = .*\+=/, code);
    });

    test('hoisting does not turn a one-cycle-stale read into a fresh read', () => {
        const { code } = decompile([
            lc(0, -1, OP.GREATER_THAN, T.LC, 1, T.VALUE, 1),
            lc(1, -1, OP.GVAR_INC, T.VALUE, 1, T.VALUE, 2),
            lc(2, 0, OP.GVAR_SET, T.VALUE, 0, T.VALUE, 1),
        ]);
        assert.doesNotMatch(code, /const \w+ = .*\+=/, code);
    });

    test('two results sharing an activator round-trip', () => {
        const lcs = [
            lc(0, -1, 6, T.RC, 5),
            lc(1, 0, OP.SET_VTX_POWER_LEVEL, T.VALUE, 3),
            lc(2, 0, 30, T.VALUE, 2),
            lc(3, -1, OP.GVAR_SET, T.VALUE, 0, T.LC, 1),
            lc(4, -1, OP.GVAR_SET, T.VALUE, 1, T.LC, 2),
        ];
        const { code } = decompile(lcs);
        const back = toLcs(compile(code));
        assert.deepEqual(back.map(l => l.operation).sort((x, y) => x - y), lcs.map(l => l.operation).sort((x, y) => x - y), code);
    });

    test('hoisting does not move the activator chain before an earlier write to a gvar it reads', () => {
        const { code } = decompile([
            lc(0, -1, 6, T.RC, 5),
            lc(1, 0, OP.GVAR_SET, T.VALUE, 0, T.FLIGHT, 12),
            lc(2, 0, OP.GREATER_THAN, T.GVAR, 0, T.VALUE, 3),
            lc(3, 2, OP.SET_VTX_POWER_LEVEL, T.VALUE, 1),
            lc(4, 0, OP.GVAR_SET, T.VALUE, 1, T.LC, 3),
        ]);
        assert.doesNotMatch(code, /const \w+ = .*setPower/, code);
    });

    test('hoisting does not move a non-gvar action before an earlier write to a gvar it reads', () => {
        const { code } = decompile([
            lc(0, -1, OP.GVAR_SET, T.VALUE, 0, T.FLIGHT, 12),
            lc(1, -1, OP.SET_VTX_POWER_LEVEL, T.GVAR, 0),
            lc(2, -1, OP.GVAR_SET, T.VALUE, 1, T.LC, 1),
        ]);
        assert.doesNotMatch(code, /const \w+ = .*setPower/, code);
    });

    test('hoisting does not move an action before an earlier dynamic-slot gvar write', () => {
        const { code } = decompile([
            lc(0, -1, OP.GVAR_SET, T.RC, 3, T.VALUE, 7),
            lc(1, -1, OP.SET_VTX_POWER_LEVEL, T.GVAR, 0),
            lc(2, -1, OP.GVAR_SET, T.VALUE, 1, T.LC, 1),
        ]);
        assert.doesNotMatch(code, /const \w+ = .*setPower/, code);
    });

    test('an earlier write to an unrelated gvar still allows the result to be named', () => {
        const lcs = [
            lc(0, -1, OP.GVAR_SET, T.VALUE, 5, T.FLIGHT, 12),
            lc(1, -1, OP.SET_VTX_POWER_LEVEL, T.GVAR, 0),
            lc(2, -1, OP.GVAR_SET, T.VALUE, 1, T.LC, 1),
        ];
        const { code } = decompile(lcs);
        assert.match(code, /const vtxPowerResult = inav\.override\.vtx\.setPower\(inav\.gvar\[0\]\)/, code);
        compile(code);
    });

    test('a latch inside || under an activator costs no extra LC and keeps the activator', () => {
        const lcs = toLcs(compile(
            'let l = sticky({on: () => inav.flight.altitude > 100, off: () => inav.flight.altitude < 50});\n' +
            'if (inav.rc[1].high) { if (inav.flight.homeDistance > 5 || l) { inav.gvar[0] = 1; } }'));
        assert.ok(!lcs.some(l => l.operation === 7), `no AND expected: ${JSON.stringify(lcs)}`);
        const sticky = lcs.find(l => l.operation === 13);
        const outer = lcs.find(l => l.operation === 6);
        const or = lcs.find(l => l.operation === 8);
        assert.equal(or.activatorId, outer.index);
        assert.equal(or.operandBType, T.LC);
        assert.equal(or.operandBValue, sticky.index);
        assert.equal(lcs.find(l => l.operation === OP.GVAR_SET).activatorId, or.index);
    });

    test('a latch on the right of && under an activator is still gated', () => {
        const lcs = toLcs(compile(
            'let l = sticky({on: () => inav.flight.altitude > 100, off: () => inav.flight.altitude < 50});\n' +
            'if (inav.rc[1].high) { if (l) { inav.gvar[0] = 1; } }'));
        const outer = lcs.find(l => l.operation === 6);
        const sticky = lcs.find(l => l.operation === 13);
        const and = lcs.find(l => l.operation === 7);
        assert.ok(and, JSON.stringify(lcs));
        assert.deepEqual([and.activatorId, and.operandAType, and.operandAValue], [outer.index, T.LC, sticky.index]);
        assert.equal(lcs.find(l => l.operation === OP.GVAR_SET).activatorId, and.index);
    });

    test('compound assignment to a named result is rejected', () => {
        const r = transpile('const t = (inav.gvar[1] += 2);\nt += 1;');
        assert.ok(!r.success, 'must not compile');
    });

    test('gvar -= a + b subtracts the whole sum', () => {
        const lcs = toLcs(compile('inav.gvar[1] -= inav.flight.altitude + 3;'));
        assert.equal(lcs[lcs.length - 1].operation, 20); // GVAR_DEC with LC operand
        assert.equal(lcs[lcs.length - 1].operandBType, T.LC);
    });

    test('a guard before && that is not a condition is an error, not dropped', () => {
        for (const code of ['const r = ({a: inav.gvar[0] = 2}) && (inav.gvar[1] = 5);',
                            'const r = (inav.gvar[0] = 2) && (inav.gvar[1] = 5);']) {
            assert.ok(!transpile(`${code}\ninav.gvar[2] = r;`).success, code);
        }
    });

    // Each was hoisted to the top, ahead of the earlier LC whose result it changes
    for (const [name, lcs] of [
        ['an RC override of the channel the action reads', [
            lc(0, -1, 38, T.VALUE, 1, T.VALUE, 1500), lc(1, -1, OP.GVAR_SET, T.VALUE, 0, T.RC, 1),
            lc(2, -1, OP.GVAR_SET, T.VALUE, 1, T.LC, 1)]],
        ['a read of the active profile that the action changes', [
            lc(0, -1, OP.GVAR_SET, T.VALUE, 0, T.FLIGHT, 33), lc(1, -1, 42, T.VALUE, 2),
            lc(2, -1, OP.GVAR_SET, T.VALUE, 1, T.LC, 1)]],
        ['an earlier action of the same kind', [
            lc(0, -1, OP.SET_VTX_POWER_LEVEL, T.VALUE, 1), lc(1, -1, OP.SET_VTX_POWER_LEVEL, T.VALUE, 3),
            lc(2, -1, OP.GVAR_SET, T.VALUE, 1, T.LC, 1)]],
    ]) {
        test(`hoisting does not move an action ahead of ${name}`, () => {
            const { code } = decompile(lcs);
            assert.doesNotMatch(code, /^const /m, code);
        });
    }

    test('an action under a stateful activator is not hoisted, which would duplicate the activator', () => {
        for (const activator of [lc(0, -1, 47, T.GVAR, 2, T.VALUE, 0), lc(0, -1, 50, T.GVAR, 2, T.VALUE, 5),
                                 lc(0, -1, 49, T.VALUE, 100, T.VALUE, 200), lc(0, -1, 48, T.GVAR, 2, T.VALUE, 100)]) {
            const { code } = decompile([activator, lc(1, 0, OP.SET_VTX_POWER_LEVEL, T.VALUE, 3),
                lc(2, -1, OP.GVAR_SET, T.VALUE, 0, T.LC, 1), lc(3, 0, 42, T.VALUE, 2)]);
            assert.doesNotMatch(code, /^const /m, code);
        }
    });

    test('mag calibration is not assumed true: builds without a magnetometer return 0', () => {
        const { code, warnings } = decompile([lc(0, -1, 54, T.VALUE, 0), lc(1, -1, OP.GVAR_SET, T.VALUE, 0, T.LC, 0)]);
        assert.match(warnings.join('\n'), /logicCondition\[0\]/, code);
    });

    test('an action with no nameable result is not described as always true', () => {
        const r = transpile('const h = (inav.override.headingTarget = 90);');
        assert.ok(!r.success);
        assert.doesNotMatch(r.error, /always true/);
    });
});
