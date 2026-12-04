#!/usr/bin/env node
// The JS Programming tab keeps one Transpiler and calls transpile() for "Transpile" and
// again for "Save". A compile must not depend on what that instance compiled before:
// a const cached from an earlier compile used to point at that program's LC indices.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import examples from '../../js/transpiler/examples/index.js';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';

const fresh = (code) => new Transpiler().transpile(code);

describe('a reused Transpiler gives the same result as a fresh one', () => {
    test('the same program compiled twice', () => {
        const code = 'const k = inav.gvar[2] + 1;\ninav.gvar[1] = k;';
        const t = new Transpiler();
        const first = t.transpile(code);
        assert.deepEqual(t.transpile(code).commands, first.commands);
    });

    test('a const after an earlier, different program (used to read a GVAR_SET LC)', () => {
        const t = new Transpiler();
        t.transpile('const k = inav.gvar[2] + 1;\ninav.gvar[1] = k;');
        const code = 'inav.gvar[5] = 1;\nconst k = inav.gvar[2] + 1;\ninav.gvar[1] = k;';
        assert.deepEqual(t.transpile(code).commands, fresh(code).commands);
    });

    test('decompiled ternary consts from the SITL round trip', () => {
        const code = [
            'const cond1 = inav.gvar[2] < 3 ? (10) : 0;',
            'const cond2 = inav.gvar[2] >= 3 ? (20) : 0;',
            'const cond3 = (cond1 + cond2);',
            'inav.gvar[2] = 2;',
            'inav.gvar[1] = cond3;',
        ].join('\n');
        const t = new Transpiler();
        t.transpile(code);
        assert.deepEqual(t.transpile(code).commands, fresh(code).commands);
    });

    test('lint before transpile does not change the result', () => {
        const code = 'const k = inav.gvar[2] + 1;\ninav.gvar[1] = k;';
        const t = new Transpiler();
        t.lint(code);
        assert.deepEqual(t.transpile(code).commands, fresh(code).commands);
    });

    test('every example, compiled after every other example on one instance', () => {
        const t = new Transpiler();
        const codes = Object.values(examples).map(e => e.code);
        for (const code of [...codes, ...codes]) {
            const expected = fresh(code);
            const got = t.transpile(code);
            assert.equal(got.success, expected.success);
            assert.deepEqual(got.commands, expected.commands);
        }
    });
});
