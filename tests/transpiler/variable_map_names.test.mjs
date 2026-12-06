#!/usr/bin/env node
// The tab saves the variable map from the last compile and passes it to the next decompile.
// The LCs on the FC can change in between (CLI, another configurator, a different program),
// so a saved name may only be reused for the LC it was saved for.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';

const OP = { RC_HIGH: 6, ADD: 14, SUB: 15, GVAR_SET: 18, GVAR_INC: 19, SET_VTX_POWER_LEVEL: 25, OVERRIDE_THROTTLE: 29 };
const T = { VALUE: 0, RC: 1, FLIGHT: 2, LC: 4 };

function lc(index, activatorId, operation, aT, aV, bT = 0, bV = 0) {
    return { index, enabled: 1, activatorId, operation, operandAType: aT, operandAValue: aV,
             operandBType: bT, operandBValue: bV, flags: 0 };
}

function compile(code) {
    const result = new Transpiler().transpile(code);
    assert.ok(result.success, `transpile failed: ${result.error}`);
    return result;
}

function decompile(lcs, variableMap) {
    return new Decompiler().decompile(lcs, variableMap).code;
}

// LC1 is hoisted to a const because it is complex and read as an operand
const hoistedAdd = (operation) => [
    lc(0, -1, OP.RC_HIGH, T.RC, 1),
    lc(1, 0, operation, T.FLIGHT, 12, T.VALUE, 5),
    lc(2, -1, OP.GVAR_SET, T.VALUE, 1, T.LC, 1),
];

describe('saved names are kept only for the LC they were saved for', () => {
    test('the variable map records the operation of each named LC', () => {
        const { variableMap } = compile('const changed = inav.override.vtx.setPower(3);\ninav.gvar[changed] = 7;');
        assert.deepEqual(variableMap.latch_variables.changed, { lcIndex: 0, operation: OP.SET_VTX_POWER_LEVEL });
    });

    test('a result name saved for a VTX action is not given to a throttle action at the same index', () => {
        const { variableMap } = compile('const changed = inav.override.vtx.setPower(3);\ninav.gvar[changed] = 7;');
        const code = decompile([
            lc(0, -1, OP.OVERRIDE_THROTTLE, T.VALUE, 1500),
            lc(1, -1, OP.GVAR_SET, T.VALUE, 0, T.LC, 0),
        ], variableMap);
        assert.match(code, /const throttleResult = \(inav\.override\.throttle = 1500\);/, code);
        assert.doesNotMatch(code, /\bchanged\b/, code);
    });

    test('a result name is still kept when the LC is the same action', () => {
        const { variableMap } = compile('const bumped = (inav.gvar[1] += 2);\ninav.gvar[2] = bumped;');
        const code = decompile([
            lc(0, -1, OP.GVAR_INC, T.VALUE, 1, T.VALUE, 2),
            lc(1, -1, OP.GVAR_SET, T.VALUE, 2, T.LC, 0),
        ], variableMap);
        assert.match(code, /const bumped = \(inav\.gvar\[1\] \+= 2\);/, code);
    });

    test('a let name saved for an ADD is not given to a SUB at the same index', () => {
        const variableMap = { let_variables: { boosted: { expression: 'x', type: 'let', lcIndex: 1, operation: OP.ADD } },
                              var_variables: {}, latch_variables: {} };
        const code = decompile(hoistedAdd(OP.SUB), variableMap);
        assert.doesNotMatch(code, /\bboosted\b/, code);
    });

    test('a let name is kept when the LC has the operation it was saved for', () => {
        const variableMap = { let_variables: { boosted: { expression: 'x', type: 'let', lcIndex: 1, operation: OP.ADD } },
                              var_variables: {}, latch_variables: {} };
        const code = decompile(hoistedAdd(OP.ADD), variableMap);
        assert.match(code, /const boosted = /, code);
    });

    test('a let name from a map saved before operations were recorded is still kept', () => {
        const variableMap = { let_variables: { boosted: { expression: 'x', type: 'let', lcIndex: 1 } },
                              var_variables: {}, latch_variables: {} };
        const code = decompile(hoistedAdd(OP.ADD), variableMap);
        assert.match(code, /const boosted = /, code);
    });

    test('a result name from a map with no recorded operation is not used', () => {
        const variableMap = { let_variables: {}, var_variables: {}, latch_variables: { changed: { lcIndex: 0 } } };
        const code = decompile([
            lc(0, -1, OP.OVERRIDE_THROTTLE, T.VALUE, 1500),
            lc(1, -1, OP.GVAR_SET, T.VALUE, 0, T.LC, 0),
        ], variableMap);
        assert.match(code, /const throttleResult = /, code);
    });
});
