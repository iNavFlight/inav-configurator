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
        'loop in an event handler body': 'inav.events.edge(() => inav.rc[1].high, { duration: 0 }, () => { inav.gvar[0] = 1; for (;;) {} });',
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
