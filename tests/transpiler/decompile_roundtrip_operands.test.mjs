/**
 * Decompiled code must mean what the logic conditions mean: operands keep their grouping,
 * and edge() durations and flight modes are written in a form the transpiler reads back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';
import examples from '../../js/transpiler/examples/index.js';
import { toLcs, runCycle } from './lc_cycle.mjs';

const compile = (code) => {
    const result = new Transpiler().transpile(code);
    assert.ok(result.success, `${code}\n${result.error}`);
    return result;
};

const roundTrip = (code) => {
    const first = compile(code);
    const decompiled = new Decompiler().decompile(toLcs(first.commands), first.variableMap).code;
    return { first, decompiled, second: compile(decompiled) };
};

const assertSameBehaviour = (code) => {
    const { first, decompiled, second } = roundTrip(code);
    for (const start of [[0, 1, 2, 3], [5, 4, 3, 2], [1, 0, 0, 1], [3, 3, 3, 3], [-4, 2, -1, 9]]) {
        const gvars = [...start, 0, 0, 0, 0];
        assert.deepEqual(runCycle(second.commands, gvars), runCycle(first.commands, gvars),
            `${code}\ndecompiled as:\n${decompiled}`);
    }
};

const [a, b, c, d] = [0, 1, 2, 3].map(i => `inav.gvar[${i}]`);

const grouped = [
    `(${a} > ${b}) * ${c}`,
    `${c} - (${a} === ${b})`,
    `${c} * (${a} !== ${b})`,
    `(${a} >= ${b}) + ${c}`,
    `(${a} === ${b}) > ${c}`,
    `${c} > (${a} !== ${b})`,
    `(${a} !== ${b}) !== ${c}`,
    `${c} === (${a} * ${b}) > 1`,
    `${c} <= (${a} !== ${b})`,
    `Math.abs(${a}) !== ${c}`,
    `(${a} ? ${b} : 7) >= ${c}`,
    // Long enough for sub-expressions to be hoisted into variables
    `Math.abs(${a} ? ${b} : 7)`,
    `${a} > 1 ? ${b} + (${c} !== 1) : 0`,
    `((((${a} > ${b}) + ${c}) * ${d}) - ${a}) * 2`,
];

for (const expression of grouped) {
    test(`keeps the grouping of ${expression}`, () => {
        assertSameBehaviour(`inav.gvar[4] = ${expression};`);
        assertSameBehaviour(`if (${expression}) { inav.gvar[4] = 1; }`);
        assertSameBehaviour(`inav.gvar[4] += ${expression};`);
    });
}

test('adds no parentheses that precedence does not need', () => {
    const { decompiled } = roundTrip(`if (${a} > 1 || ${b} < 2) { inav.gvar[4] = 1; }`);
    assert.ok(decompiled.includes(`(${a} > 1 || ${b} < 2)`), decompiled);
});

test('a gated double negation stays 0 or 1, not the value negated', () => {
    const commands = [
        'logic 0 1 -1 2 5 0 0 0 0',
        'logic 1 1 0 12 5 1 0 0 0',
        'logic 2 1 0 12 4 1 0 0 0',
        'logic 3 1 1 18 0 7 0 1 0',
        'logic 4 1 0 18 0 6 4 2 0',
    ];
    const decompiled = new Decompiler().decompile(toLcs(commands)).code;
    const gvars = [1, 5, 0, 0, 0, 0, 0, 0];
    assert.deepEqual(runCycle(compile(decompiled).commands, gvars), runCycle(commands, gvars), decompiled);
});

test('keeps the duration of edge()', () => {
    const { first, decompiled, second } = roundTrip(
        `edge(() => inav.flight.rssi < 30, { duration: 100 }, () => { inav.gvar[0] = 1; });`);
    assert.ok(decompiled.includes('{ duration: 100 }'), decompiled);
    assert.deepEqual(second.commands, first.commands);
});

test('reads an edge() duration given as a number, as earlier decompiled code wrote it', () => {
    const condition = '() => inav.flight.rssi < 30';
    const action = '() => { inav.gvar[0] = 1; }';
    assert.deepEqual(compile(`edge(${condition}, 100, ${action});`).commands,
        compile(`edge(${condition}, { duration: 100 }, ${action});`).commands);
});

test('reads { duration } in an edge() or delay() used inside a condition', () => {
    for (const fn of ['edge', 'delay']) {
        const code = (duration) => `if (${fn}(${a} > 2, ${duration})) { inav.gvar[4] = 1; }`;
        assert.deepEqual(compile(code('{ duration: 100 }')).commands, compile(code('100')).commands);
    }
});

for (const id of ['flight-modes', 'mode-based-vtx', 'edge-detection', 'debounce-edge']) {
    test(`the ${id} example round-trips to the same logic conditions`, () => {
        const { first, second } = roundTrip(examples[id].code);
        assert.deepEqual(second.commands, first.commands);
    });
}

for (const [id, example] of Object.entries(examples)) {
    test(`the ${id} example compiles again after decompiling`, () => {
        roundTrip(example.code);
    });
}
