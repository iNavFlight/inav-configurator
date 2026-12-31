#!/usr/bin/env node
// A let/const has the value of its declaration, even when a gvar it reads is written before it
// is used. It used to be compiled at its use and read the new value.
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

describe('let/const keeps its declaration-time value across a gvar write', () => {
    // [name, program, gvars before, gvars after one cycle]
    for (const [name, code, before, after] of [
        ['arithmetic const', 'const k = inav.gvar[0] + 1; inav.gvar[0] = 5; inav.gvar[1] = k;', [2, 0], [5, 3]],
        ['plain gvar let', 'let k = inav.gvar[0]; inav.gvar[0] = 5; inav.gvar[1] = k;', [2, 0], [5, 2]],
        ['const through another const', 'const a = inav.gvar[0]; const b = a * 2; inav.gvar[0] = 5; inav.gvar[1] = b;', [3, 0], [5, 6]],
        ['used before and after the write', 'const k = inav.gvar[0]; inav.gvar[1] = k; inav.gvar[0] = 5; inav.gvar[2] = k;', [2, 0, 0], [5, 2, 2]],
        ['write in an if body', 'const k = inav.gvar[0] + 1; if (inav.gvar[2] > 0) { inav.gvar[0] = 5; } inav.gvar[1] = k;', [2, 0, 1], [5, 3, 1]],
        ['increment', 'const k = inav.gvar[0]; inav.gvar[0] += 4; inav.gvar[1] = k;', [2, 0], [6, 2]],
        ['comparison used as a condition', 'const k = inav.gvar[0] > 3; inav.gvar[0] = 0; if (k) { inav.gvar[1] = 1; }', [5, 0], [0, 1]],
        ['&& used as a condition', 'const k = inav.gvar[0] > 3 && inav.gvar[2] > 0; inav.gvar[0] = 0; if (k) { inav.gvar[1] = 1; }', [5, 0, 1], [0, 1, 1]],
        ['number used as a condition', 'const k = inav.gvar[0]; inav.gvar[0] = 0; if (k) { inav.gvar[1] = 1; }', [5, 0], [0, 1]],
        ['comparison used as a condition and as a value', 'const k = inav.gvar[0] > 3; if (k) { inav.gvar[1] = 1; } inav.gvar[0] = 0; inav.gvar[2] = k;', [5, 0, 0], [0, 1, 1]],
    ]) {
        test(name, () => assert.deepEqual(runCycle(transpile(code), before), after));
    }
});

describe('var', () => {
    // var is backed by the first free gvar from the top (gvar[7] here)
    for (const [name, code, before, after] of [
        ['initialized where it is declared', 'inav.gvar[0] = 5; var x = inav.gvar[0]; inav.gvar[1] = x;', [2, 0, 0, 0, 0, 0, 0, 0], [5, 5, 0, 0, 0, 0, 0, 5]],
        ['declared in an if body: initialized only when the if runs', 'if (inav.gvar[2] > 0) { var x = 7; } inav.gvar[1] = x;', [0, 0, 0, 0, 0, 0, 0, 4], [0, 4, 0, 0, 0, 0, 0, 4]],
        ['reassigned', 'var x = 3; if (inav.gvar[2] > 0) { x = x * 2; } inav.gvar[1] = x;', [0, 0, 1, 0, 0, 0, 0, 0], [0, 6, 1, 0, 0, 0, 0, 6]],
        ['const read of a var keeps its value', 'var x = 3; const k = x; x = 9; inav.gvar[1] = k;', [0, 0, 0, 0, 0, 0, 0, 0], [0, 3, 0, 0, 0, 0, 0, 9]],
    ]) {
        test(name, () => assert.deepEqual(runCycle(transpile(code), before), after));
    }
});

describe('decompiling a var does not add a write to it', () => {
    for (const [name, code] of [
        ['initialized', 'var x = 5; inav.gvar[1] = x;'],
        ['initialized and reassigned', 'var x = 5; x = inav.gvar[1];'],
        ['initialized in an if body', 'if (inav.gvar[2] > 0) { var x = 7; } inav.gvar[1] = x;'],
        ['not initialized', 'var x; inav.gvar[1] = x;'],
        ['two vars', 'var x = 1; var y = x + 1; inav.gvar[1] = y;'],
    ]) {
        test(name, () => {
            const compiled = new Transpiler().transpile(code);
            assert.ok(compiled.success, compiled.error);
            const decompiled = new Decompiler().decompile(toLcs(compiled.commands), compiled.variableMap).code;
            assert.match(decompiled, /^var x;$/m);
            assert.deepEqual(transpile(decompiled), compiled.commands, decompiled);
        });
    }
});

describe('no extra LC when nothing the binding reads is written', () => {
    test('a different gvar is written', () => {
        assert.deepEqual(transpile('const k = inav.gvar[0] + 1; inav.gvar[2] = 5; inav.gvar[1] = k;'), [
            'logic 0 1 -1 18 0 2 0 5 0', 'logic 1 1 -1 14 5 0 0 1 0', 'logic 2 1 -1 18 0 1 4 1 0',
        ]);
    });
    test('the binding reads only flight values', () => {
        assert.deepEqual(transpile('const k = inav.flight.altitude + 1; inav.gvar[0] = 5; inav.gvar[1] = k;'), [
            'logic 0 1 -1 18 0 0 0 5 0', 'logic 1 1 -1 14 2 12 0 1 0', 'logic 2 1 -1 18 0 1 4 1 0',
        ]);
    });
    test('the binding is declared after the write', () => {
        assert.deepEqual(transpile('inav.gvar[0] = 5; const k = inav.gvar[0] + 1; inav.gvar[1] = k;'), [
            'logic 0 1 -1 18 0 0 0 5 0', 'logic 1 1 -1 14 5 0 0 1 0', 'logic 2 1 -1 18 0 1 4 1 0',
        ]);
    });
});
