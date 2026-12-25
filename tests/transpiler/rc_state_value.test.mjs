#!/usr/bin/env node
// inav.rc[N].low / .mid / .high is 1 or 0, and can be used anywhere a value can.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';
import { runCycle, toLcs } from './lc_cycle.mjs';

const transpile = (code) => {
    const r = new Transpiler().transpile(code);
    assert.ok(r.success, `${r.error}\n--- code ---\n${code}`);
    return r.commands;
};

const LOW = { rc: { 1: 1000, 2: 1000 } };
const MID = { rc: { 1: 1500, 2: 1500 } };
const HIGH = { rc: { 1: 2000, 2: 2000 } };
const GVARS = [0, 0, 0, 0];

describe('rc channel state as a value', () => {
    test('assigned to a gvar', () => {
        const lcs = transpile('inav.gvar[0] = inav.rc[1].high;');
        assert.deepEqual(runCycle(lcs, GVARS, HIGH), [1, 0, 0, 0]);
        assert.deepEqual(runCycle(lcs, GVARS, LOW), [0, 0, 0, 0]);
    });

    test('in arithmetic', () => {
        const lcs = transpile('inav.gvar[0] = inav.rc[1].low + 1;');
        assert.deepEqual(runCycle(lcs, GVARS, LOW), [2, 0, 0, 0]);
        assert.deepEqual(runCycle(lcs, GVARS, HIGH), [1, 0, 0, 0]);
    });

    test('through a const', () => {
        const lcs = transpile('const a = inav.rc[1].mid;\ninav.gvar[0] = a;');
        assert.deepEqual(runCycle(lcs, GVARS, MID), [1, 0, 0, 0]);
        assert.deepEqual(runCycle(lcs, GVARS, HIGH), [0, 0, 0, 0]);
    });

    test('in a comparison', () => {
        const lcs = transpile('if (inav.rc[1].high > 0) { inav.gvar[0] = 1; }');
        assert.deepEqual(runCycle(lcs, GVARS, HIGH), [1, 0, 0, 0]);
        assert.deepEqual(runCycle(lcs, GVARS, LOW), [0, 0, 0, 0]);
    });

    test('in an if body, as a value and as the condition', () => {
        const lcs = transpile('if (inav.rc[2].high) { inav.gvar[0] = inav.rc[1].high; }');
        assert.deepEqual(runCycle(lcs, GVARS, HIGH), [1, 0, 0, 0]);
        assert.deepEqual(runCycle(lcs, GVARS, { rc: { 1: 1000, 2: 2000 } }), [0, 0, 0, 0]);
        assert.deepEqual(runCycle(lcs, [7, 0, 0, 0], { rc: { 1: 2000, 2: 1000 } }), [7, 0, 0, 0]);
    });

    test('as a ternary branch', () => {
        const lcs = transpile('inav.gvar[0] = inav.rc[2].high ? inav.rc[1].high : 4;');
        assert.deepEqual(runCycle(lcs, GVARS, HIGH), [1, 0, 0, 0]);
        assert.deepEqual(runCycle(lcs, GVARS, { rc: { 1: 1000, 2: 2000 } }), [0, 0, 0, 0]);
        assert.deepEqual(runCycle(lcs, GVARS, { rc: { 1: 2000, 2: 1000 } }), [4, 0, 0, 0]);
    });

    test('in an else body', () => {
        const lcs = transpile('if (inav.rc[2].high) { inav.gvar[0] = 9; } else { inav.gvar[1] = inav.rc[1].mid; }');
        assert.deepEqual(runCycle(lcs, GVARS, MID), [0, 1, 0, 0]);
        assert.deepEqual(runCycle(lcs, GVARS, { rc: { 1: 1500, 2: 2000 } }), [9, 0, 0, 0]);
    });

    test('read at the top level and inside an if on the same state', () => {
        const lcs = transpile('inav.gvar[0] = inav.rc[1].high;\nif (inav.rc[1].high) { inav.gvar[1] = inav.rc[1].high + 1; }');
        assert.deepEqual(runCycle(lcs, GVARS, HIGH), [1, 2, 0, 0]);
        assert.deepEqual(runCycle(lcs, GVARS, LOW), [0, 0, 0, 0]);
    });

    test('rc value is still the channel value', () => {
        const lcs = transpile('inav.gvar[0] = inav.rc[1].value;\ninav.gvar[1] = inav.rc[2];');
        assert.deepEqual(runCycle(lcs, GVARS, { rc: { 1: 1234, 2: 1876 } }), [1234, 1876, 0, 0]);
    });

    test('channel out of range is an error', () => {
        const r = new Transpiler().transpile('inav.gvar[0] = inav.rc[99].high;');
        assert.equal(r.success, false);
        assert.match(r.error, /RC channel index 99 out of range/);
    });

    test('channel out of range in a ternary is an error', () => {
        for (const code of [
            'inav.gvar[0] = inav.rc[99].high ? 1 : 0;',
            'inav.gvar[0] = inav.rc[0].low ? 1 : 0;',
            'inav.gvar[0] = inav.rc[1].high && inav.rc[99].mid ? 1 : 0;',
            'inav.gvar[0] = inav.rc[1].low ? inav.rc[99].high : 0;',
        ]) {
            const r = new Transpiler().transpile(code);
            assert.equal(r.success, false, code);
            assert.match(r.error, /Invalid rc channel (0|99)\. Must be 1-\d+/);
        }
        transpile('inav.gvar[0] = inav.rc[34].high ? 1 : 0;');
    });

    test('unknown rc property is an error naming the valid ones', () => {
        const r = new Transpiler().transpile('inav.gvar[0] = inav.rc[1].foo;');
        assert.equal(r.success, false);
        assert.match(r.error, /Unknown property 'foo' on RC channel\. Available: value, low, mid, high/);
    });
});

describe('decompiled rc state values compile and do the same thing', () => {
    for (const [name, lcs] of [
        ['gvar = rc high', ['logic 0 1 -1 6 1 1 0 0 0', 'logic 1 1 -1 18 0 0 4 0 0']],
        ['gvar = rc high, in an if body on the same channel', [
            'logic 0 1 -1 6 1 1 0 0 0', 'logic 1 1 0 18 0 0 4 0 0',
            'logic 2 1 0 2 5 0 0 0 0', 'logic 3 1 0 18 0 0 0 1 0', 'logic 4 1 -1 2 5 0 0 0 0']],
        ['rc low compared as a value under an activator', [
            'logic 0 1 -1 6 1 2 0 0 0', 'logic 1 1 0 4 1 1 0 0 0',
            'logic 2 1 0 2 4 1 0 0 0', 'logic 3 1 -1 18 0 1 4 2 0']],
    ]) {
        test(name, () => {
            const decompiled = new Decompiler().decompile(toLcs(lcs), null);
            assert.deepEqual(decompiled.warnings, []);
            const recompiled = transpile(decompiled.code);
            for (const gvars of [[0, 0, 0, 0], [5, 2, 0, 0]]) {
                for (const inputs of [LOW, MID, HIGH, { rc: { 1: 1000, 2: 2000 } }, { rc: { 1: 2000, 2: 1000 } }]) {
                    assert.deepEqual(runCycle(recompiled, gvars, inputs), runCycle(lcs, gvars, inputs),
                        `gvars ${gvars}, rc ${JSON.stringify(inputs.rc)}\n--- decompiled ---\n${decompiled.code}`);
                }
            }
        });
    }
});
