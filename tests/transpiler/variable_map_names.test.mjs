#!/usr/bin/env node
// The tab saves the variable map from the last compile and passes it to the next decompile.
// The LCs on the FC can change in between (CLI, another configurator, a different program),
// so a saved name may only be reused for the LC it was saved for.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';

const OP = { RC_HIGH: 6, ADD: 14, SUB: 15, GVAR_SET: 18, GREATER_THAN: 2 };
const T = { VALUE: 0, RC: 1, FLIGHT: 2, LC: 4 };

function lc(index, activatorId, operation, aT, aV, bT = 0, bV = 0) {
    return { index, enabled: 1, activatorId, operation, operandAType: aT, operandAValue: aV,
             operandBType: bT, operandBValue: bV, flags: 0 };
}

function decompile(lcs, variableMap) {
    return new Decompiler().decompile(lcs, variableMap).code;
}

const letMap = (entry) => ({ let_variables: { boosted: { expression: 'x', type: 'let', ...entry } },
                             var_variables: {}, latch_variables: {} });

// LC1 is hoisted to a const because it is complex and read as an operand
const hoisted = (operation) => [
    lc(0, -1, OP.RC_HIGH, T.RC, 1),
    lc(1, 0, operation, T.FLIGHT, 12, T.VALUE, 5),
    lc(2, -1, OP.GVAR_SET, T.VALUE, 1, T.LC, 1),
];

describe('saved names are kept only for the LC they were saved for', () => {
    test('the variable map records the operation of a let variable\'s LC', () => {
        const result = new Transpiler().transpile('let high = inav.flight.altitude > 100;\nif (high) { inav.gvar[0] = 1; }');
        assert.ok(result.success, result.error);
        assert.deepEqual(result.variableMap.let_variables.high,
            { expression: '(inav.flight.altitude > 100)', type: 'let', lcIndex: 0, operation: OP.GREATER_THAN });
    });

    test('a let name saved for an ADD is not given to a SUB at the same index', () => {
        const code = decompile(hoisted(OP.SUB), letMap({ lcIndex: 1, operation: OP.ADD }));
        assert.doesNotMatch(code, /\bboosted\b/, code);
    });

    test('a let name is kept when the LC has the operation it was saved for', () => {
        const code = decompile(hoisted(OP.ADD), letMap({ lcIndex: 1, operation: OP.ADD }));
        assert.match(code, /const boosted = /, code);
    });

    test('a let name from a map saved before operations were recorded is still kept', () => {
        const code = decompile(hoisted(OP.ADD), letMap({ lcIndex: 1 }));
        assert.match(code, /const boosted = /, code);
    });
});
