#!/usr/bin/env node
// Code the transpiler cannot compile must fail with an error. It used to compile with
// success and emit a constant 0 or drop the statement, so the program loaded on the FC
// differed from the code (e.g. a shipped example set the throttle override to 0).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';

const transpile = (code) => new Transpiler().transpile(code);

function fields(result) {
    return result.commands.map(c => c.trim().split(/\s+/).slice(4, 9).map(Number));
}

describe('unsupported code is an error, not a silent 0 or a dropped statement', () => {
    const cases = {
        '&& as a value': 'inav.gvar[0] = inav.gvar[2] < 3 && inav.gvar[1] > 1;',
        '|| as a value': 'inav.gvar[0] = inav.gvar[2] < 3 || inav.gvar[1] > 1;',
        '! as a value': 'inav.gvar[0] = !inav.flight.isArmed;',
        'unary minus on a non-constant': 'inav.gvar[0] = -inav.gvar[1];',
        'for loop': 'for (let i = 0; i < 3; i++) { inav.gvar[0] = 1; }',
        'while loop in an if body': 'if (inav.rc[1].high) { while (1) {} }',
        'switch in an else body': 'if (inav.rc[1].high) { inav.gvar[0] = 1; } else { switch (1) {} }',
        'cond && action statement': 'inav.gvar[2] < 3 && (inav.gvar[0] = 1);',
        'function declaration': 'function f() {}\ninav.gvar[0] = 1;',
        'compound operator with no INAV operation': 'inav.gvar[0] <<= 2;',
        // An override has no operand to read; it used to emit `undefined` operands
        'reading an override as a value': 'inav.gvar[0] = inav.override.throttle;',
        'reading an override in a condition': 'if (inav.override.throttle > 3) { inav.gvar[0] = 1; }',
        'compound assignment to an override': 'inav.override.throttle *= 2;',
        // The assignment was dropped
        'assigning to a sticky latch': 'let l = sticky({on: () => inav.gvar[0] > 1, off: () => inav.gvar[0] < 0});\nl = 1;',
        'compound assignment to a sticky latch in an if body':
            'let l = sticky({on: () => inav.gvar[0] > 1, off: () => inav.gvar[0] < 0});\nif (inav.gvar[1] > 0) { l += 1; }',
        'loop in an event handler body':'inav.events.edge(() => inav.rc[1].high, { duration: 0 }, () => { inav.gvar[0] = 1; for (;;) {} });',
    };
    for (const [name, code] of Object.entries(cases)) {
        test(name, () => {
            const r = transpile(code);
            assert.ok(!r.success, `should not compile, got: ${(r.commands || []).join(' | ')}`);
        });
    }
});

describe('valid code that used to hit a fallback compiles correctly', () => {
    test('shipped PID throttle example (used to be throttle override = 0)', () => {
        const r = transpile([
            'let throttleBase = 1500;',
            'let pidContribution = Math.min(300, Math.max(-300, inav.pid[3].output));',
            'inav.override.throttle = throttleBase + pidContribution;',
        ].join('\n'));
        assert.ok(r.success, r.error);
        assert.deepEqual(fields(r), [
            [44, 0, -300, 6, 3],   // MAX(-300, pid[3])
            [43, 0, 300, 4, 0],    // MIN(300, LC0)
            [14, 0, 1500, 4, 1],   // ADD(1500, LC1)
            [29, 4, 2, 0, 0],      // OVERRIDE_THROTTLE = LC2
        ]);
    });

    test('rc channel = arithmetic (used to be 0)', () => {
        const r = transpile('inav.rc[10] = inav.rc[2] + 100;');
        assert.deepEqual(fields(r), [[14, 1, 2, 0, 100], [38, 0, 10, 4, 0]]);
    });

    test('override = arithmetic (used to be 0)', () => {
        const r = transpile('inav.override.throttle = inav.rc[2] * 2;');
        assert.deepEqual(fields(r), [[16, 1, 2, 0, 2], [29, 4, 0, 0, 0]]);
    });

    test('flight axis override = arithmetic keeps the axis in operand A', () => {
        const r = transpile('inav.override.flightAxis.roll.angle = inav.gvar[1] - 5;');
        assert.deepEqual(fields(r), [[15, 5, 1, 0, 5], [45, 0, 0, 4, 0]]);
    });

    // The left side of `target = a op b` used to lose a nested expression ("Unknown operand ''")
    for (const [name, code, expected] of [
        ['nested arithmetic on the left', 'inav.gvar[3] = inav.gvar[2] * 3 - 5;',
            [[16, 5, 2, 0, 3], [15, 4, 0, 0, 5], [18, 0, 3, 4, 1]]],
        ['nested arithmetic on the right', 'inav.gvar[3] = 5 + inav.gvar[2] * 3;',
            [[16, 5, 2, 0, 3], [14, 0, 5, 4, 0], [18, 0, 3, 4, 1]]],
        ['a + b + c', 'inav.gvar[3] = inav.gvar[2] + inav.gvar[1] + 1;',
            [[14, 5, 2, 5, 1], [14, 4, 0, 0, 1], [18, 0, 3, 4, 1]]],
        ['x + 1 + 2 on the same gvar is not an increment by 1', 'inav.gvar[1] = inav.gvar[1] + 1 + 2;',
            [[14, 5, 1, 0, 1], [14, 4, 0, 0, 2], [18, 0, 1, 4, 1]]],
        ['comparison on the left', 'inav.gvar[3] = (inav.gvar[2] < 3) + 1;',
            [[3, 5, 2, 0, 3], [14, 4, 0, 0, 1], [18, 0, 3, 4, 1]]],
        ['Math call on the left', 'inav.gvar[3] = Math.min(inav.gvar[1], 5) + 2;',
            [[43, 5, 1, 0, 5], [14, 4, 0, 0, 2], [18, 0, 3, 4, 1]]],
        ['override = nested arithmetic', 'inav.override.throttle = inav.gvar[2] * 3 - 5;',
            [[16, 5, 2, 0, 3], [15, 4, 0, 0, 5], [29, 4, 1, 0, 0]]],
    ]) {
        test(name, () => {
            const r = transpile(code);
            assert.ok(r.success, r.error);
            assert.deepEqual(fields(r), expected);
        });
    }

    // `a op= b` used to compile to `a = b`
    const edge = (body, cond = 'inav.rc[1].high') =>
        `inav.events.edge(() => ${cond}, { duration: 0 }, () => { ${body} });`;
    for (const [name, code, expected] of [
        ['gvar +=', 'inav.gvar[0] += 2;', [[19, 0, 0, 0, 2]]],
        ['gvar -= in an if body', 'if (inav.rc[1].high) { inav.gvar[0] -= 2; }', [[6, 1, 1, 0, 0], [20, 0, 0, 0, 2]]],
        ['gvar *=', 'inav.gvar[0] *= 3;', [[16, 5, 0, 0, 3], [18, 0, 0, 4, 0]]],
        ['gvar /=', 'inav.gvar[0] /= 2;', [[17, 5, 0, 0, 2], [18, 0, 0, 4, 0]]],
        ['gvar %=', 'inav.gvar[0] %= 3;', [[40, 5, 0, 0, 3], [18, 0, 0, 4, 0]]],
        ['gvar += expression', 'inav.gvar[0] += inav.gvar[1] * 2;', [[16, 5, 1, 0, 2], [19, 0, 0, 4, 0]]],
        ['rc +=', 'inav.rc[5] += 100;', [[14, 1, 5, 0, 100], [38, 0, 5, 4, 0]]],
        // Event handler bodies and conditions used their own transforms, which lost
        // nested arithmetic and Math calls, and also ignored the compound operator
        ['+= in an event handler body', edge('inav.gvar[3] += 2;'),
            [[6, 1, 1, 0, 0], [47, 4, 0, 0, 0], [19, 0, 3, 0, 2]]],
        ['nested arithmetic in an event handler body', edge('inav.gvar[3] = inav.gvar[2] * 3 - 5;'),
            [[6, 1, 1, 0, 0], [47, 4, 0, 0, 0], [16, 5, 2, 0, 3], [15, 4, 2, 0, 5], [18, 0, 3, 4, 3]]],
        ['Math call in an event handler body', edge('inav.gvar[3] = Math.min(inav.gvar[2], 5) + 1;'),
            [[6, 1, 1, 0, 0], [47, 4, 0, 0, 0], [43, 5, 2, 0, 5], [14, 4, 2, 0, 1], [18, 0, 3, 4, 3]]],
        ['arithmetic in an event condition', edge('inav.gvar[3] = 1;', 'inav.gvar[1] * 2 > 5'),
            [[16, 5, 1, 0, 2], [2, 4, 0, 0, 5], [47, 4, 1, 0, 0], [18, 0, 3, 0, 1]]],
    ]) {
        test(name, () => {
            const r = transpile(code);
            assert.ok(r.success, r.error);
            assert.deepEqual(fields(r), expected);
        });
    }

    test('negative constant as a Math argument', () => {
        const r = transpile('inav.gvar[0] = Math.max(-300, inav.gvar[1]);');
        assert.deepEqual(fields(r), [[44, 0, -300, 5, 1], [18, 0, 0, 4, 0]]);
    });

    for (const [name, code] of Object.entries({
        'import': 'import * as inav from "inav";\ninav.gvar[0] = 1;',
        'destructuring inav': 'const { flight } = inav;\ninav.gvar[0] = 1;',
        'empty statement': 'inav.gvar[0] = 1;;',
    })) {
        test(`${name} is a no-op, not an error`, () => {
            const r = transpile(code);
            assert.ok(r.success, r.error);
            assert.deepEqual(fields(r), [[18, 0, 0, 0, 1]]);
        });
    }
});
