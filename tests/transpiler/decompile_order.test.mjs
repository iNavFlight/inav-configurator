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
const RC_MIXED = { rc: { 1: 1000, 2: 2000 } };
const GVARS = [[0, 0, 0, 0], [5, 0, 1, 0], [2, 3, 0, 7], [4, 2, 3, 3], [5, 5, 1, 3]];

/** Run both programs on every gvar/rc combination and compare */
function assertSameBehaviour(lcs) {
    const decompiled = new Decompiler().decompile(toLcs(lcs), null);
    assert.deepEqual(decompiled.warnings, []);
    const recompiled = transpile(decompiled.code);
    for (const gvars of GVARS) {
        for (const inputs of [RC_LOW, RC_HIGH, RC_MIXED]) {
            assert.deepEqual(runCycle(recompiled, gvars, inputs), runCycle(lcs, gvars, inputs),
                `gvars ${gvars}, rc ${inputs.rc[1]}\n--- decompiled ---\n${decompiled.code}`);
        }
    }
}

describe('decompile -> compile does the same thing', () => {
    for (const [name, code] of [
        ['const read after a write to its gvar', 'const b = inav.gvar[0] + 1; inav.gvar[0] = 0; inav.gvar[1] = b;'],
        ['const read before and after a write', 'const a = inav.gvar[0] * 2; inav.gvar[1] = a; inav.gvar[0] = 1; inav.gvar[2] = a;'],
        ['long const read after a write',
            'const a = Math.min(Math.max(Math.min(Math.max((inav.gvar[0] + 2) * 3, 4), 12), 6), 70); inav.gvar[0] = 1; inav.gvar[3] = a;'],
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
        ['nested if/else on an arithmetic condition whose then-branch writes its gvar',
            'if (inav.rc[2].low) { if (inav.gvar[0] - 1) { inav.gvar[0] = 1; } else { inav.gvar[1] = 1; } }'],
        ['arithmetic condition under && with nested if/else',
            'if (inav.rc[1].high && (inav.gvar[0] - 2)) {\n  inav.gvar[1] = 1;\n  if (inav.gvar[1] < 3) { inav.gvar[2] = inav.gvar[1] + 1; } else { inav.gvar[3] = inav.gvar[1] * 2; }\n  inav.gvar[2] = inav.gvar[3] * 3;\n}'],
        ['value in an if body whose enclosing condition gvar is written earlier in the body',
            'inav.gvar[2] = inav.gvar[2];\nif (inav.gvar[1] > 1) {\n  if (inav.rc[1].high) { inav.gvar[0] = 0; inav.gvar[0] = inav.gvar[0] * 3; }\n  if (inav.rc[1].high) { inav.gvar[1] = 1; inav.gvar[1] = inav.gvar[2] * 2; } else { inav.gvar[3] = 2; }\n}'],
        ['value in a nested if body after a write to the outer condition gvar',
            'inav.gvar[0] += 1;\nif (inav.gvar[0] > 3) {\n  inav.gvar[0] = 1;\n  if (inav.gvar[3] === 3) { inav.gvar[0] = inav.gvar[2] * 2; }\n}'],
        ['nested if/else on Math.min', 'if (inav.gvar[1] === 0) {\n  if (Math.min(inav.gvar[0], 1)) { inav.gvar[1] = inav.gvar[0] * 3; inav.gvar[1] = 1; } else { inav.gvar[3] += 2; }\n}'],
        ['nested if/else on ||', 'if (inav.gvar[1] === 0) {\n  if (inav.gvar[0] > 1 || inav.rc[1].high) { inav.gvar[1] = 5; } else { inav.gvar[2] = 1; }\n}'],
        ['const read in a nested if under an else, after a write to its gvar',
            'const c0 = inav.gvar[0] + 1;\nif (inav.gvar[2] > 1) { inav.gvar[1] = 2; } else {\n  inav.gvar[3] = 1;\n  if (inav.gvar[3] < 3) { inav.gvar[0] = c0; inav.gvar[0] = c0; } else { inav.gvar[1] = 5; }\n}'],
        ['else split by an unused const, after the then-branch writes the condition gvar',
            'if (inav.gvar[1] > 3) { inav.gvar[1] = 2; } else {\n  inav.gvar[3] = inav.gvar[1];\n  const n3 = (inav.gvar[3] + 2);\n  inav.gvar[3] = (inav.gvar[2] * 2);\n}'],
        ['nested body split around a const it reads, declared after a dynamic gvar write',
            'if (inav.rc[1].low) {\n  if (inav.rc[2].high) {\n    if (inav.rc[2].high) { inav.gvar[inav.gvar[2]] = (inav.gvar[1] * 3); }\n    const n0 = (inav.gvar[1] + 2);\n    if (n0 > 2) { inav.gvar[1] = 2; inav.gvar[1] = n0; }\n  }\n}'],
        ['gating condition whose gvar is written before it, in a nested if/else',
            'inav.gvar[2] = inav.gvar[1];\nif (inav.rc[1].high && inav.gvar[2] < 1) {\n  if (inav.gvar[3] * 3) { inav.gvar[1] = inav.gvar[0]; inav.gvar[1] = inav.gvar[3]; }\n  if (inav.gvar[1] >= 0 && (inav.gvar[3] - 2)) { inav.gvar[1] = (inav.gvar[2] + 2); inav.gvar[0] += 2; } else { inav.gvar[1] = (inav.gvar[3] * 2); }\n}'],
        ['else re-tested after a sibling under another root writes its gvar',
            'if (inav.gvar[2] === 0 && inav.gvar[1] >= 3) {\n  inav.gvar[0] = inav.gvar[1];\n} else {\n  if (Math.min(inav.gvar[1], 1)) { inav.gvar[1] = inav.gvar[0]; }\n  if (inav.gvar[3] === 0) { inav.gvar[2] = inav.gvar[1]; }\n}\ninav.gvar[2] += 2;'],
        ['ternary const with a boolean branch, read after a gvar write',
            'const c = inav.gvar[3] > 2 ? inav.rc[2].high : 0;\ninav.gvar[1] = 2;\nif (c) { inav.gvar[3] = 1; }'],
        ['ternary with a boolean branch assigned to a gvar', 'inav.gvar[2] = (inav.gvar[3] > 1) ? inav.rc[1].high : 0;'],
        ['dynamic gvar write reading a value, in an if/else whose body holds an unused const',
            'if (inav.rc[2].low && inav.rc[1].high && inav.gvar[3] > 3) {\n  const n0 = (inav.gvar[0] * 3);\n  inav.gvar[inav.rc[1].value] = (inav.gvar[0] + 2);\n} else {\n  inav.gvar[2] += 1;\n}'],
        ['if/else and an if on the negated else, with a write to the condition gvar between',
            'if (inav.gvar[0] !== 0) {\n  if (inav.gvar[1] === 1) { inav.gvar[1] = inav.gvar[2]; }\n  if (!(Math.min(inav.gvar[2], 2))) { inav.gvar[2] = inav.gvar[3] + 2; } else { inav.gvar[2] = inav.gvar[1] * 2; }\n}'],
        ['sibling ifs on a condition and its negation, writing the same gvar',
            'if (inav.rc[2].high) {\n  if (!(inav.rc[1].high)) { inav.gvar[1] += 2; }\n  if (inav.rc[1].high) { inav.gvar[1] = inav.gvar[3]; }\n}'],
    ]) {
        test(name, () => assertSameBehaviour(transpile(code)));
    }

    // The else condition's const used to be declared after the else body that reads it
    for (const [name, lcs] of [
        ['else body reads the else condition, which a later write makes stale', [
            'logic 0 1 -1 2 5 0 0 3 0', 'logic 1 1 0 18 0 0 0 0 0', 'logic 2 1 -1 12 4 0 0 0 0',
            'logic 3 1 2 18 0 1 4 2 0', 'logic 4 1 -1 18 0 0 0 9 0', 'logic 5 1 -1 18 0 2 4 2 0']],
        ['nested if in an else body tests the stale else condition', [
            'logic 0 1 -1 2 5 0 0 3 0', 'logic 1 1 0 18 0 0 0 0 0', 'logic 2 1 -1 12 4 0 0 0 0',
            'logic 3 1 2 3 4 2 0 5 0', 'logic 4 1 3 18 0 1 0 1 0', 'logic 5 1 -1 18 0 0 0 9 0',
            'logic 6 1 -1 18 0 2 4 2 0']],
    ]) {
        test(name, () => assertSameBehaviour(lcs));
    }

    test('a value read after a write to its gvar is declared where it is computed', () => {
        const decompiled = new Decompiler().decompile(toLcs(transpile('const b = inav.gvar[0] + 1; inav.gvar[0] = 0; inav.gvar[1] = b;')), null).code;
        assert.ok(decompiled.indexOf('const cond1 = ') < decompiled.indexOf('inav.gvar[0] = 0'), decompiled);
        assert.match(decompiled, /inav\.gvar\[1\] = cond1;/);
    });

    // The read used to be inlined after the profile change, so it saw the new profile
    test('a flight operand read is declared before an action that changes it in the same cycle', () => {
        for (const [action, operand] of [['42 0 2', 'activeProfile'], ['41 0 500', 'loiterRadius'], ['56 0 10', 'minGroundSpeed']]) {
            const param = { activeProfile: 33, loiterRadius: 32, minGroundSpeed: 46 }[operand];
            const decompiled = new Decompiler().decompile(toLcs([
                `logic 0 1 -1 2 2 ${param} 0 1 0`, `logic 1 1 -1 ${action} 0 0 0`, 'logic 2 1 -1 18 0 0 4 0 0']), null);
            const code = decompiled.code;
            assert.ok(code.indexOf(`const cond1 = inav.flight.${operand}`) !== -1 &&
                code.indexOf('const cond1') < code.search(/^\s*inav\.override/m), code);
            assert.match(code, /inav\.gvar\[0\] = cond1;/);
            transpile(code);
        }
    });

    // It used to decompile as `gvar[0]`, which is the old value while the write is inactive
    test('reading a gvar write\'s result is a warning, not a read of the gvar', () => {
        const decompiled = new Decompiler().decompile(toLcs([
            'logic 0 1 -1 6 1 1 0 0 0', 'logic 1 1 0 18 0 0 0 5 0', 'logic 2 1 -1 18 0 1 4 1 0']), null);
        assert.match(decompiled.warnings.join('\n'), /logicCondition\[1\]/);
        assert.doesNotMatch(decompiled.code, /= (inav\.)?gvar\[0\];/, decompiled.code);
    });

    test('a value tested for nonzero is one LC, and its else is an else', () => {
        const lcs = transpile('if (inav.gvar[0] - 2) { inav.gvar[1] = 1; } else { inav.gvar[2] = 1; }');
        assert.equal(lcs.length, 5, lcs.join('\n'));
        const decompiled = new Decompiler().decompile(toLcs(lcs), null).code;
        assert.match(decompiled, /inav\.gvar\[1\] = 1;\n\s*\} else \{\n\s*inav\.gvar\[2\] = 1;/, decompiled);
        assert.doesNotMatch(decompiled, /external reference/, decompiled);
    });

    test('an LC read before the LC it reads is evaluated is warned about', () => {
        const decompiled = new Decompiler().decompile(toLcs([
            'logic 0 1 -1 6 1 1 0 0 0', 'logic 1 1 2 18 0 0 0 5 0', 'logic 2 1 -1 2 5 1 0 1 0']), null);
        assert.match(decompiled.warnings.join('\n'), /LC 1 reads LC 2, which the firmware evaluates after it/);
    });

    test('LCs that end up out of firmware order are warned about', () => {
        // A sibling's body writes a gvar that a later sibling's condition (lower LC index) reads
        const decompiled = new Decompiler().decompile(toLcs(transpile("if (inav.gvar[3] >= 1) {\ninav.gvar[1] = inav.gvar[1];\nif (inav.gvar[1] > 1 || inav.gvar[1] > 3 || inav.rc[2].low) {\ninav.gvar[0] = inav.rc[1].value;\ninav.gvar[1] = (inav.gvar[2] * 3);\ninav.gvar[0] = 1;\n}\nif (inav.rc[2].low) {\ninav.gvar[3] = inav.rc[2].value;\ninav.gvar[0] = inav.gvar[2];\ninav.gvar[1] = inav.gvar[0];\n}\n} else {\nif (inav.gvar[1] >= 3) {\ninav.gvar[3] = (inav.gvar[3] + 1);\ninav.gvar[2] = inav.rc[1].value;\n} else {\ninav.gvar[2] = inav.gvar[0];\ninav.gvar[1] = (inav.gvar[2] + 2);\ninav.gvar[2] = inav.gvar[1];\n}\ninav.gvar[0] = inav.rc[2].value;\n}")), null);
        assert.match(decompiled.warnings.join('\n'), /runs after LC \d+ in the firmware but before it/, decompiled.code);
    });

    test('a const positioned after another was unhoisted gets its own name', () => {
        // LC 1 reads gvar 0 between two increments, so it is declared at its own position, not at the top
        assertSameBehaviour([
            'logic 0 1 -1 19 0 0 0 1 0', 'logic 1 1 -1 2 5 0 0 5 0', 'logic 2 1 -1 2 1 1 0 1500 0',
            'logic 3 1 -1 19 0 0 0 1 0', 'logic 4 1 -1 18 0 1 4 1 0', 'logic 5 1 -1 18 0 2 4 1 0',
            'logic 6 1 -1 18 0 3 4 2 0', 'logic 7 1 -1 18 0 1 4 2 0']);
    });

    for (const [name, code] of [
        ['consts named with each other\'s generated names',
            'const cond2 = inav.gvar[0] + 1; const cond3 = inav.gvar[1] * 2; inav.gvar[2] = cond2 + cond3; inav.gvar[3] = cond3 - cond2;'],
        ['consts whose generated names are swapped',
            'const cond2 = inav.gvar[0] + 1; const cond1 = inav.gvar[1] * 2; inav.gvar[2] = cond2; inav.gvar[3] = cond1;'],
        ['a var with a generated name, and a named const', 'var cond1 = 5; const a = inav.gvar[1] * 2; inav.gvar[2] = a; cond1 = a;'],
        ['a var with a generated name, and an unnamed value', 'var cond1 = 5; inav.gvar[2] = (inav.gvar[1] * 2) + 1; cond1 = 7;'],
        ['a const and a var with names given to parts of long expressions',
            'var max = 1; const sum = inav.gvar[1] * 2; inav.gvar[2] = sum; inav.gvar[3] = Math.min(Math.max(Math.min(Math.max((sum + 2) * 3, 4), 5), 6), 7) + max;'],
        ['a const with a generated latch name',
            'const latch1 = inav.gvar[1] * 2; const s = inav.events.sticky({ on: () => inav.rc[1].high, off: () => inav.rc[1].low }); if (s) { inav.gvar[2] = latch1; } inav.gvar[3] = latch1;'],
        ['a var with a generated latch name',
            'var latch1 = 5; const s = inav.events.sticky({ on: () => inav.rc[1].high, off: () => inav.rc[1].low }); if (s) { latch1 = 2; }'],
    ]) {
        test(`user names are kept and not repeated: ${name}`, () => {
            const compiled = new Transpiler().transpile(code);
            assert.ok(compiled.success, compiled.error);
            const decompiled = new Decompiler().decompile(toLcs(compiled.commands), compiled.variableMap).code;
            const recompiled = transpile(decompiled);
            // lc_cycle does not model sticky
            if (!code.includes('sticky')) {
                const gvars = [3, 4, 0, 0, 0, 0, 0, 0];
                assert.deepEqual(runCycle(recompiled, gvars), runCycle(compiled.commands, gvars), decompiled);
            }
            for (const [, name] of code.matchAll(/(?:const|var) (\w+) = (?!inav\.events)/g)) {
                assert.match(decompiled, new RegExp(`(?:const ${name} = |var ${name}\\b)`));
            }
        });
    }

    for (const [name, code] of [
        ['with a const for each part', 'inav.gvar[3] = Math.min(Math.max(Math.min(Math.max((inav.gvar[1] + 2) * 3, 4), 5), 6), 7);'],
        ['with a name for one part', 'inav.gvar[1] = Math.min(Math.max(Math.min(Math.max((inav.gvar[1] + 2) * 3, 4), 5), 6), 7);'],
    ]) {
        test(`a long expression decompiles to the same code after being saved again: ${name}`, () => {
            const lcs = transpile(code);
            const first = new Decompiler().decompile(toLcs(lcs), null).code;
            let map = new Transpiler().transpile(first).variableMap;
            for (let i = 0; i < 3; i++) {
                const again = new Decompiler().decompile(toLcs(lcs), map).code;
                assert.equal(again, first);
                const recompiled = new Transpiler().transpile(again);
                assert.deepEqual(recompiled.commands, lcs, again);
                map = recompiled.variableMap;
            }
        });
    }

    test('active highlighting finds a const with a user name', () => {
        const { commands, variableMap } = new Transpiler().transpile('const speed = inav.gvar[1] * 2; inav.gvar[2] = speed; inav.gvar[3] = speed;');
        const { code, lcToLineMapping } = new Decompiler().decompile(toLcs(commands), variableMap);
        assert.match(code.split('\n')[lcToLineMapping[variableMap.let_variables.speed.lcIndex] - 1], /^const speed = /);
    });

    test('an old or damaged variable map does not break decompiling', () => {
        const lcs = transpile('const s = inav.events.sticky({ on: () => inav.rc[1].high, off: () => inav.rc[1].low }); const latch1 = inav.gvar[1] * 2; if (s) { inav.gvar[2] = latch1; } inav.gvar[3] = latch1;');
        const lcIndex = toLcs(lcs).find(lc => lc.operation === 16).index;
        transpile(new Decompiler().decompile(toLcs(lcs), { let_variables: { latch1: { lcIndex } }, var_variables: {} }).code);
        transpile(new Decompiler().decompile(toLcs(lcs), { let_variables: null, var_variables: null }).code);
    });

    test('a sticky reading itself inside an if fails to compile instead of hanging', () => {
        const r = new Transpiler().transpile(
            'if (inav.gvar[1] !== 1) { const s0 = inav.events.sticky({ on: () => s0 && inav.gvar[0] !== 0, off: () => s0 || s0 }); }');
        assert.equal(r.success, false);
    });

    test('a condition declared for a stale read tests each activator once', () => {
        const lcs = transpile('const s0 = inav.events.sticky({ on: () => inav.rc[1].low, off: () => inav.gvar[3] > 0 });\nif (!(inav.rc[1].low)) {\n  if (s0 || inav.gvar[1] !== 3) {\n    if (inav.gvar[3] > 3) {\n    } else if (inav.rc[1].low && inav.gvar[0] >= 0 && inav.rc[2].low) {\n      inav.gvar[0] = inav.gvar[2];\n    } else {\n      if (s0) { inav.gvar[2] = inav.gvar[0]; }\n    }\n  }\n  inav.gvar[inav.rc[1].value] = inav.gvar[0];\n}');
        const decompiled = new Decompiler().decompile(toLcs(lcs), null);
        transpile(decompiled.code);
        assert.ok(decompiled.code.split('inav.gvar[3] > 3').length - 1 <= 2, decompiled.code);
    });

    test('a shared condition body runs after the statements between', () => {
        const decompiled = new Decompiler().decompile(toLcs(transpile(
            'if (inav.rc[1].high) { inav.gvar[1] = inav.gvar[2]; }\ninav.gvar[2] = 5;\nif (inav.rc[1].high) { inav.gvar[3] = inav.gvar[2]; }')), null).code;
        assert.ok(decompiled.indexOf('inav.gvar[2] = 5') < decompiled.indexOf('inav.gvar[3] = '), decompiled);
    });
});
