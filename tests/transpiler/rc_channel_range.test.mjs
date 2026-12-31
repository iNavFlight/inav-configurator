#!/usr/bin/env node
// The firmware's logic conditions read and override RC channels 1-34 (MAX_SUPPORTED_RC_CHANNEL_COUNT).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';

const OP = { RC_HIGH: 6, GVAR_SET: 18, RC_OVERRIDE: 38 };
const T = { VALUE: 0, RC: 1 };

function compile(code) {
    const result = new Transpiler().transpile(code);
    assert.ok(result.success, result.error?.message ?? String(result.error));
    return result.commands;
}

function compileError(code) {
    const result = new Transpiler().transpile(code);
    assert.ok(!result.success, 'expected a compile error');
    return result.error?.message ?? String(result.error);
}

function lc(index, activatorId, operation, aT, aV, bT = 0, bV = 0) {
    return { index, enabled: 1, activatorId, operation, operandAType: aT, operandAValue: aV,
             operandBType: bT, operandBValue: bV, flags: 0 };
}

describe('RC channels 1-34', () => {
    test('reads channel 34 as a value', () => {
        assert.deepEqual(compile('inav.gvar[1] = inav.rc[34].value;'), ['logic 0 1 -1 18 0 1 1 34 0']);
    });

    test('reads channel 34 as a switch position', () => {
        assert.deepEqual(compile('if (inav.rc[34].high) { inav.gvar[0] = 1; }'),
            ['logic 0 1 -1 6 1 34 0 0 0', 'logic 1 1 0 18 0 0 0 1 0']);
    });

    test('overrides channel 20', () => {
        assert.deepEqual(compile('inav.rc[20] = inav.rc[15].value;'), ['logic 0 1 -1 38 0 20 1 15 0']);
    });

    test('overrides channel 34', () => {
        assert.deepEqual(compile('inav.rc[34] = 1500;'), ['logic 0 1 -1 38 0 34 0 1500 0']);
    });

    test('channel 35 is an error when read', () => {
        assert.match(compileError('inav.gvar[1] = inav.rc[35].value;'), /rc\[1\] through rc\[34\]/);
    });

    test('channel 35 is an error when overridden', () => {
        assert.match(compileError('inav.rc[35] = 1500;'), /rc\[1\] through rc\[34\]/);
    });

    test('decompiled channels above 18 recompile', () => {
        const lcs = [
            lc(0, -1, OP.RC_HIGH, T.RC, 25),
            lc(1, 0, OP.RC_OVERRIDE, T.VALUE, 20, T.RC, 15),
        ];
        const { code, warnings } = new Decompiler().decompile(lcs);
        assert.deepEqual(warnings ?? [], [], code);
        assert.deepEqual(compile(code), ['logic 0 1 -1 6 1 25 0 0 0', 'logic 1 1 0 38 0 20 1 15 0']);
    });
});
