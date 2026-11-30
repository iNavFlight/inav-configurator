#!/usr/bin/env node
// Decompiling the LCs and compiling the result again must not change what one cycle does.
// The decompiler used to inline a value after a write to a gvar it reads, and to move an if body
// that shares an earlier condition ahead of the statements between them.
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

const RC_LOW = { rc: { 1: 1000, 2: 1000 } };
const RC_HIGH = { rc: { 1: 2000, 2: 2000 } };
const GVARS = [[0, 0, 0, 0], [5, 0, 1, 0], [2, 3, 0, 7]];

/** Run both programs on every gvar/rc combination and compare */
function assertSameBehaviour(lcs) {
    const decompiled = new Decompiler().decompile(toLcs(lcs), null);
    assert.deepEqual(decompiled.warnings, []);
    const recompiled = transpile(decompiled.code);
    for (const gvars of GVARS) {
        for (const inputs of [RC_LOW, RC_HIGH]) {
            assert.deepEqual(runCycle(recompiled, gvars, inputs), runCycle(lcs, gvars, inputs),
                `gvars ${gvars}, rc ${inputs.rc[1]}\n--- decompiled ---\n${decompiled.code}`);
        }
    }
}

describe('decompile -> compile does the same thing', () => {
    for (const [name, code] of [
        ['const read after a write to its gvar', 'const b = inav.gvar[0] + 1; inav.gvar[0] = 0; inav.gvar[1] = b;'],
        ['const read before and after a write', 'const a = inav.gvar[0] * 2; inav.gvar[1] = a; inav.gvar[0] = 1; inav.gvar[2] = a;'],
        ['const through another const', 'const a = inav.gvar[0]; const b = a + 1; inav.gvar[0] = 0; inav.gvar[1] = b;'],
        ['comparison const as a value', 'const a = inav.gvar[0] > 3; inav.gvar[0] = 0; inav.gvar[1] = a;'],
        ['comparison const as a condition', 'const a = inav.gvar[0] > 3; inav.gvar[0] = 0; if (a) { inav.gvar[1] = 1; }'],
        ['number const as a condition', 'const a = inav.gvar[0]; inav.gvar[0] = 0; if (a) { inav.gvar[1] = 1; }'],
        ['write in an if body', 'const k = inav.gvar[0] + 1; if (inav.gvar[2] > 0) { inav.gvar[0] = 5; } inav.gvar[1] = k;'],
        ['shared condition with a write between its bodies',
            'if (inav.rc[1].high) { inav.gvar[1] = inav.gvar[2]; }\ninav.gvar[2] = 5;\nif (inav.rc[1].high) { inav.gvar[3] = inav.gvar[2]; }'],
        ['shared condition whose gvar is written between its bodies',
            'if (inav.gvar[0] > 3) { inav.gvar[1] = 1; }\ninav.gvar[3] = 9;\nif (inav.gvar[0] > 3) { inav.gvar[2] = inav.gvar[3]; }'],
        ['shared condition, nothing written between', 'if (inav.rc[1].high) { inav.gvar[1] = 1; }\ninav.gvar[2] = 5;\nif (inav.rc[1].high) { inav.gvar[3] = 2; }'],
        ['else if (const)', 'const a = inav.gvar[0] > 3;\nif (inav.rc[1].high) { inav.gvar[1] = 1; } else if (a) { inav.gvar[2] = 1; }'],
        ['nested if (const)', 'const a = inav.gvar[0] > 3;\nif (inav.rc[2].high) { if (a) { inav.gvar[2] = 1; } }'],
        ['if/else whose then-branch writes the condition gvar', 'if (inav.gvar[0] > 3) { inav.gvar[0] = 0; } else { inav.gvar[1] = 1; }'],
        ['nested if/else', 'if (inav.rc[1].high) { if (inav.gvar[0] > 3) { inav.gvar[0] = 0; } else { inav.gvar[1] = 1; } }'],
        ['arithmetic condition', 'if (inav.gvar[0] - 2) { inav.gvar[1] = 1; }'],
    ]) {
        test(name, () => assertSameBehaviour(transpile(code)));
    }

    test('a value read after a write to its gvar is declared where it is computed', () => {
        const decompiled = new Decompiler().decompile(toLcs(transpile('const b = inav.gvar[0] + 1; inav.gvar[0] = 0; inav.gvar[1] = b;')), null).code;
        assert.ok(decompiled.indexOf('const cond1 = ') < decompiled.indexOf('inav.gvar[0] = 0'), decompiled);
        assert.match(decompiled, /inav\.gvar\[1\] = cond1;/);
    });

    test('a shared condition body runs after the statements between', () => {
        const decompiled = new Decompiler().decompile(toLcs(transpile(
            'if (inav.rc[1].high) { inav.gvar[1] = inav.gvar[2]; }\ninav.gvar[2] = 5;\nif (inav.rc[1].high) { inav.gvar[3] = inav.gvar[2]; }')), null).code;
        assert.ok(decompiled.indexOf('inav.gvar[2] = 5') < decompiled.indexOf('inav.gvar[3] = '), decompiled);
    });
});
