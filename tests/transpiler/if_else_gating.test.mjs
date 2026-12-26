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
import { runCycle, toLcs } from './lc_cycle.mjs';

const transpile = (code) => {
    const r = new Transpiler().transpile(code);
    assert.ok(r.success, r.error);
    return r.commands;
};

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

describe('a shared condition (let/const, sticky latch) is gated by the body it is tested in', () => {
    const sticky = 'const l = inav.events.sticky({on: () => inav.rc[2].high, off: () => inav.rc[3].high});\n';

    test('else if (const) does not run with the then-branch', () => {
        const lcs = transpile('const a = inav.gvar[0] > 3;\nif (inav.rc[1].high) { inav.gvar[1] = 1; } else if (a) { inav.gvar[2] = 1; }');
        assert.deepEqual(runCycle(lcs, [5, 0, 0], { rc: { 1: 2000 } }), [5, 1, 0]);
        assert.deepEqual(runCycle(lcs, [5, 0, 0], { rc: { 1: 1000 } }), [5, 0, 1]);
    });

    test('if (const) nested in an if is gated by the outer if', () => {
        const lcs = transpile('const a = inav.gvar[0] > 3;\nif (inav.rc[2].high) { if (a) { inav.gvar[2] = 1; } }');
        assert.deepEqual(runCycle(lcs, [5, 0, 0], { rc: { 2: 1000 } }), [5, 0, 0]);
        assert.deepEqual(runCycle(lcs, [5, 0, 0], { rc: { 2: 2000 } }), [5, 0, 1]);
    });

    test('if (numeric let) kept before a gvar write is gated by the outer if', () => {
        const lcs = transpile('const a = inav.gvar[0];\nif (inav.rc[2].high) { if (a) { inav.gvar[2] = 1; } }\ninav.gvar[0] = 0;');
        assert.deepEqual(runCycle(lcs, [5, 0, 0], { rc: { 2: 1000 } }), [0, 0, 0]);
        assert.deepEqual(runCycle(lcs, [5, 0, 0], { rc: { 2: 2000 } }), [0, 0, 1]);
    });

    test('if (const) in an edge() body is gated by the EDGE LC', () => {
        assert.deepEqual(transpile('const a = inav.gvar[0] > 3;\ninav.events.edge(() => inav.rc[1].high, { duration: 0 }, () => { if (a) { inav.gvar[2] = 1; } });'), [
            'logic 0 1 -1 6 1 1 0 0 0', 'logic 1 1 -1 47 4 0 0 0 0', 'logic 2 1 -1 2 5 0 0 3 0',
            'logic 3 1 1 7 4 2 0 1 0', 'logic 4 1 3 18 0 2 0 1 0',
        ]);
    });

    test('a sticky latch after && keeps the left side', () => {
        assert.deepEqual(transpile(sticky + 'if (inav.rc[4].high && l) { inav.gvar[2] = 1; }').slice(3), [
            'logic 3 1 -1 6 1 4 0 0 0', 'logic 4 1 3 7 4 2 0 1 0', 'logic 5 1 4 18 0 2 0 1 0',
        ]);
    });

    test('else if (sticky latch) is gated by the else', () => {
        assert.deepEqual(transpile(sticky + 'if (inav.rc[1].high) { inav.gvar[1] = 1; } else if (l) { inav.gvar[2] = 1; }').slice(3), [
            'logic 3 1 -1 6 1 1 0 0 0', 'logic 4 1 3 18 0 1 0 1 0', 'logic 5 1 -1 12 4 3 0 0 0',
            'logic 6 1 5 7 4 2 0 1 0', 'logic 7 1 6 18 0 2 0 1 0',
        ]);
    });

    test('a latch read only through a gate is declared when decompiled', () => {
        const decompiled = new Decompiler().decompile(toLcs(transpile(sticky + 'if (inav.rc[4].high && l) { inav.gvar[2] = 1; }')), null);
        assert.match(decompiled.code, /var latch1 = sticky\(/);
        assert.match(decompiled.code, /if \(latch1\) \{/);
        assert.deepEqual(transpile(decompiled.code).slice(3), ['logic 3 1 -1 6 1 4 0 0 0', 'logic 4 1 3 7 4 2 0 1 0', 'logic 5 1 4 18 0 2 0 1 0']);
    });
});

describe('an arithmetic value as a condition is true when nonzero', () => {
    // [condition, gvar0, expected gvar1] — these used to compile as `left === right`
    for (const [cond, g0, expected] of [
        ['inav.gvar[0] * 3', 2, 1], ['inav.gvar[0] * 3', 0, 0], ['inav.gvar[0] * 3', 3, 1],
        ['inav.gvar[0] - 3', 3, 0], ['inav.gvar[0] - 3', 5, 1],
        ['inav.gvar[0] + 2', 2, 1], ['inav.gvar[0] + 2', -2, 0],
        ['inav.gvar[0] > 1 && inav.gvar[0] - 4', 4, 0], ['inav.gvar[0] > 1 && inav.gvar[0] - 4', 5, 1],
    ]) {
        test(`if (${cond}) with gvar[0] = ${g0}`, () => {
            assert.equal(runCycle(transpile(`if (${cond}) { inav.gvar[1] = 1; }`), [g0, 0])[1], expected);
        });
    }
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
