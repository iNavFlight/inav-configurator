#!/usr/bin/env node
// if/else must run exactly one branch per cycle, and every if inside a body must be gated by that
// body. The else branch used to re-evaluate the condition after the then-branch ran (both branches
// ran when the then-branch changed what the condition reads), a final else after else-if was gated
// only by the last condition, an if inside a delay() body ignored the delay, and an if inside an
// edge()/timer() body was dropped.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';

const transpile = (code) => {
    const r = new Transpiler().transpile(code);
    assert.ok(r.success, r.error);
    return r.commands;
};

const toLcs = (commands) => commands.map(c => {
    const f = c.trim().split(/\s+/).slice(1).map(Number);
    return { index: f[0], enabled: f[1], activatorId: f[2], operation: f[3], operandAType: f[4],
        operandAValue: f[5], operandBType: f[6], operandBValue: f[7], flags: f[8] };
});

// One firmware cycle (logicConditionProcess in index order) for the operations these programs use
function runCycle(commands, gvars, inputs = {}) {
    const g = [...gvars];
    const value = [];
    const operand = (type, v) => type === 0 ? v : type === 4 ? (value[v] ?? 0) : type === 5 ? g[v]
        : type === 1 ? (inputs.rc?.[v] ?? 1500) : type === 2 ? (inputs.flight?.[v] ?? 0) : NaN;
    for (const lc of toLcs(commands)) {
        const active = lc.enabled && (lc.activatorId === -1 || value[lc.activatorId]);
        if (!active) { value[lc.index] = 0; continue; }
        const a = operand(lc.operandAType, lc.operandAValue);
        const b = operand(lc.operandBType, lc.operandBValue);
        const ops = {
            0: () => 1, 1: () => +(a === b), 2: () => +(a > b), 3: () => +(a < b), 6: () => +(a > 1666),
            12: () => +!a, 18: () => { g[a] = b; return b; },
        };
        assert.ok(ops[lc.operation], `operation ${lc.operation} not modelled`);
        value[lc.index] = ops[lc.operation]();
    }
    return g;
}

describe('if/else runs exactly one branch', () => {
    test('then-branch changing what the condition reads does not also run the else', () => {
        const code = 'if (inav.gvar[0] > 3) { inav.gvar[0] = 0; } else { inav.gvar[1] = 1; }';
        const lcs = transpile(code);
        assert.deepEqual(runCycle(lcs, [5, 0]), [0, 0], 'gvar0 = 5: only the then-branch');
        assert.deepEqual(runCycle(lcs, [2, 0]), [2, 1], 'gvar0 = 2: only the else-branch');
        // else is NOT(the if's LC), not a second evaluation of gvar[0] > 3
        assert.deepEqual(lcs, [
            'logic 0 1 -1 2 5 0 0 3 0', 'logic 1 1 0 18 0 0 0 0 0',
            'logic 2 1 -1 12 4 0 0 0 0', 'logic 3 1 2 18 0 1 0 1 0',
        ]);
    });

    test('final else of an else-if chain runs only when every condition was false', () => {
        const code = 'if (inav.gvar[0] === 1) { inav.gvar[1] = 1; } else if (inav.gvar[2] > 100) { inav.gvar[1] = 2; } else { inav.gvar[1] = 3; }';
        const lcs = transpile(code);
        assert.equal(runCycle(lcs, [1, 0, 0])[1], 1, 'first true, second false: first branch only');
        assert.equal(runCycle(lcs, [1, 0, 200])[1], 1, 'both true: first branch only');
        assert.equal(runCycle(lcs, [0, 0, 200])[1], 2);
        assert.equal(runCycle(lcs, [0, 0, 0])[1], 3);
    });

    test('nested if/else is gated by the outer if', () => {
        const code = 'if (inav.rc[1].high) { if (inav.gvar[0] > 3) { inav.gvar[0] = 0; } else { inav.gvar[1] = 1; } }';
        const lcs = transpile(code);
        assert.deepEqual(runCycle(lcs, [5, 0], { rc: { 1: 2000 } }), [0, 0]);
        assert.deepEqual(runCycle(lcs, [2, 0], { rc: { 1: 2000 } }), [2, 1]);
        assert.deepEqual(runCycle(lcs, [2, 0], { rc: { 1: 1000 } }), [2, 0], 'outer false: neither branch');
    });

    test('a repeated top-level condition is still shared, and its else uses that if\'s LC', () => {
        const lcs = transpile('if (inav.gvar[0] > 3) { inav.gvar[1] = 1; }\nif (inav.gvar[0] > 3) { inav.gvar[2] = 1; } else { inav.gvar[3] = 1; }');
        assert.deepEqual(lcs, [
            'logic 0 1 -1 2 5 0 0 3 0', 'logic 1 1 0 18 0 1 0 1 0', 'logic 2 1 0 18 0 2 0 1 0',
            'logic 3 1 -1 12 4 0 0 0 0', 'logic 4 1 3 18 0 3 0 1 0',
        ]);
    });
});

describe('an if inside an event handler body is gated by the handler', () => {
    test('delay() body: the if and its else are gated by the DELAY LC', () => {
        const lcs = transpile('inav.events.delay(() => inav.rc[1].high, 500, () => { if (inav.gvar[0] > 3) { inav.gvar[1] = 1; } else { inav.gvar[1] = 2; } });');
        assert.deepEqual(lcs, [
            'logic 0 1 -1 6 1 1 0 0 0', 'logic 1 1 -1 48 4 0 0 500 0',
            'logic 2 1 1 2 5 0 0 3 0', 'logic 3 1 2 18 0 1 0 1 0',
            'logic 4 1 1 12 4 2 0 0 0', 'logic 5 1 4 18 0 1 0 2 0',
        ]);
    });

    test('edge() body: the if is compiled (it used to be dropped)', () => {
        const lcs = transpile('inav.events.edge(() => inav.rc[1].high, { duration: 0 }, () => { if (inav.gvar[0] > 3) { inav.gvar[1] = 1; } else if (inav.gvar[0] > 1) { inav.gvar[1] = 2; } });');
        assert.deepEqual(lcs, [
            'logic 0 1 -1 6 1 1 0 0 0', 'logic 1 1 -1 47 4 0 0 0 0',
            'logic 2 1 1 2 5 0 0 3 0', 'logic 3 1 2 18 0 1 0 1 0',
            'logic 4 1 1 12 4 2 0 0 0', 'logic 5 1 4 2 5 0 0 1 0', 'logic 6 1 5 18 0 1 0 2 0',
        ]);
    });

    test('timer() body: the if is compiled (it used to be dropped)', () => {
        assert.deepEqual(transpile('inav.events.timer(100, 200, () => { if (inav.gvar[0] > 3) { inav.gvar[1] = 1; } });'), [
            'logic 0 1 -1 49 0 100 0 200 0', 'logic 1 1 0 2 5 0 0 3 0', 'logic 2 1 1 18 0 1 0 1 0',
        ]);
    });
});

describe('constant if conditions', () => {
    for (const [cond, expected] of [['true', [1, 0]], ['1', [1, 0]], ['5', [1, 0]], ['false', [2, 0]], ['0', [2, 0]]]) {
        test(`if (${cond}) runs the ${expected[0] === 1 ? 'then' : 'else'} branch`, () => {
            const lcs = transpile(`if (${cond}) { inav.gvar[0] = 1; } else { inav.gvar[0] = 2; }`);
            assert.deepEqual(runCycle(lcs, [0, 0]), expected);
        });
    }
});

describe('decompile -> compile keeps if/else', () => {
    const roundTrip = (code) => {
        const original = transpile(code);
        const decompiled = new Decompiler().decompile(toLcs(original), null);
        assert.deepEqual(decompiled.warnings, []);
        return { original, decompiled: decompiled.code, recompiled: transpile(decompiled.code) };
    };

    for (const [name, code] of [
        ['if/else', 'if (inav.gvar[0] > 3) { inav.gvar[0] = 0; } else { inav.gvar[1] = 1; }'],
        ['else-if chain', 'if (inav.gvar[0] === 1) { inav.gvar[1] = 1; } else if (inav.gvar[2] > 100) { inav.gvar[1] = 2; } else { inav.gvar[1] = 3; }'],
        ['nested if/else', 'if (inav.rc[1].high) { if (inav.gvar[0] > 3) { inav.gvar[0] = 0; } else { inav.gvar[1] = 1; } }'],
        ['if/else in a delay() body', 'inav.events.delay(() => inav.rc[1].high, 500, () => { if (inav.gvar[0] > 3) { inav.gvar[1] = 1; } else { inav.gvar[1] = 2; } });'],
    ]) {
        test(name, () => {
            const r = roundTrip(code);
            assert.match(r.decompiled, /\} else \{/);
            assert.deepEqual(r.recompiled, r.original);
        });
    }

    test('statements in an if body keep their order (actions used to be printed first)', () => {
        const r = roundTrip('if (inav.rc[1].high) { if (inav.gvar[0] > 1) { inav.gvar[1] = 1; } inav.gvar[0] = 5; }');
        assert.ok(r.decompiled.indexOf('inav.gvar[0] > 1') < r.decompiled.indexOf('inav.gvar[0] = 5'), r.decompiled);
        assert.deepEqual(r.recompiled, r.original);
    });
});
