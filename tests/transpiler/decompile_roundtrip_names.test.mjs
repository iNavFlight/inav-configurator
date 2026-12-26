/**
 * A name in decompiled code must hold what the LC held: a const keeps the value from where it
 * is declared, one read outside a sticky or delay block stays in reach of its reader, and a
 * `var` keeps its gvar.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';
import { toLcs, runCycle } from './lc_cycle.mjs';

const compile = (code) => {
    const result = new Transpiler().transpile(code);
    assert.ok(result.success, `${code}\n${result.error}`);
    return result;
};

const decompile = (commands, variableMap) => new Decompiler().decompile(toLcs(commands), variableMap);

const starts = [[0, 1, 2, 3], [5, 4, 3, 2], [1, 0, 0, 1], [3, 3, 3, 3], [-4, 2, -1, 9], [2, 2, 0, 1]];

const assertSameBehaviour = (first, second, message) => {
    for (const start of starts) {
        const gvars = [...start, 0, 0, 0, 0];
        assert.deepEqual(runCycle(second, gvars), runCycle(first, gvars), message);
    }
};

const [a, b, c, d] = [0, 1, 2, 3].map(i => `inav.gvar[${i}]`);

const programs = {
    'a later if reads a const after its gvar changed':
        `const x = ${c};\n${c} += (${b} * 2);\nif (x < 4) { ${c} += (x - 2); }`,
    'a later if stays after an earlier one writing the same gvar':
        `if ((${a} * 2) < 3) { ${a} += (${d} * 3); } else { ${a} += (${b} + 1); }`,
    'an else after a write to what its condition reads':
        `${c} -= 1;\n${b} -= (${a} - 3);\nif ((${a} * 2) < 3) { ${a} += (${d} * 3); } else { ${a} += (${b} + 1); }`,
};

for (const [name, code] of Object.entries(programs)) {
    test(`two round trips keep the behaviour: ${name}`, () => {
        let previous = compile(code);
        for (let round = 0; round < 3; round++) {
            const decompiled = decompile(previous.commands, previous.variableMap).code;
            const next = compile(decompiled);
            assertSameBehaviour(previous.commands, next.commands, `round ${round + 1}:\n${decompiled}`);
            previous = next;
        }
    });
}

test('code moved out of a sticky block tests its latch', () => {
    const code = `var l1 = sticky({on: () => ${a}, off: () => 1});
var l2 = sticky({on: () => !l1, off: () => 0});
if (l1) { if (!l1) { ${a} += 1; } }`;
    const first = compile(code);
    compile(decompile(first.commands, first.variableMap).code);
});

test('a sticky inside an if is assigned even with nothing to run', () => {
    const code = `if (${a} > 0) { var l1 = sticky({on: () => ${b} > 0, off: () => ${c} > 0}); }
${d} = l1 ? ${b} : 0;`;
    const first = compile(code);
    const decompiled = decompile(first.commands, first.variableMap).code;
    assert.match(decompiled, /latch1 = sticky\(/, decompiled);
    assert.deepEqual(compile(decompiled).variableMap.var_variables, {}, decompiled);
});

test('a sticky read by another sticky inside the same if is assigned', () => {
    const code = `if (${a} > 0) { var l1 = sticky({on: () => ${b} > 0, off: () => ${c} > 0}); var l2 = sticky({on: () => !l1, off: () => l1}); }`;
    const first = compile(code);
    compile(decompile(first.commands, first.variableMap).code);
});

// gvar[1] + 1 is computed under a sticky or delay and also read by an LC outside it
const scoped = (gate) => [
    'logic 0 1 -1 2 5 0 0 0 0',
    'logic 1 1 -1 3 5 0 0 0 0',
    `logic 2 1 -1 ${gate} 0`,
    'logic 3 1 2 14 5 1 0 1 0',
    'logic 4 1 2 18 0 2 4 3 0',
    'logic 5 1 -1 18 0 3 4 3 0',
];

test('a value computed under a sticky and read outside it keeps its gate', () => {
    const { code } = decompile(scoped('13 4 0 4 1'));
    assert.match(code, /inav\.gvar\[3\] = latch1 \? /, code);
    compile(code);
});

test('a top-level value that reads a sticky is declared after it', () => {
    const { code } = decompile([
        'logic 0 1 -1 2 5 0 0 1 0',
        'logic 1 1 -1 3 5 1 0 2 0',
        'logic 2 1 -1 13 4 0 4 1 0',
        'logic 3 1 2 16 0 3 4 1 0',
        'logic 4 1 -1 44 0 2 4 3 0',
        'logic 5 1 1 2 4 0 4 4 0',
        'logic 6 1 2 18 0 4 5 3 0',
        'logic 7 1 5 18 0 7 0 3 0',
    ]);
    compile(code);
});

test('a value computed under a delay and read outside it recompiles', () => {
    const { code } = decompile(scoped('48 4 0 0 500'));
    compile(code);
});

test('a duration that is not a constant is written as what it reads, with a warning', () => {
    for (const lcs of ['48 4 0 5 4', '47 4 0 5 4', '49 5 4 0 500']) {
        const { code, warnings } = decompile([
            'logic 0 1 -1 2 5 0 0 0 0',
            `logic 1 1 -1 ${lcs} 0`,
            'logic 2 1 1 18 0 2 0 1 0',
        ]);
        assert.match(code, /inav\.gvar\[4\]/, code);
        assert.ok(warnings.some(w => w.includes('duration or threshold')), warnings.join('\n'));
    }
});

const assignsFive = ['logic 0 1 -1 18 0 6 0 5 0'];
const map = (vars) => ({ var_variables: vars, let_variables: {}, latch_variables: {} });

test('a variable map entry that would move to another gvar is dropped', () => {
    const { code, warnings } = decompile(assignsFive, map({ y: { gvar: 6 } }));
    assert.equal(compile(code).commands.join(), assignsFive.join(), code);
    assert.ok(warnings.some(w => w.includes("'y'")), warnings.join('\n'));
});

test('a variable map entry that keeps its gvar keeps its name', () => {
    const { code } = decompile(assignsFive, map({ y: { gvar: 6 }, x: { gvar: 7 } }));
    assert.match(code, /y = 5;/, code);
    assert.equal(compile(code).commands.join(), assignsFive.join(), code);
});
