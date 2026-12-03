// Decompiled flight modes must carry the inav. prefix, otherwise the output does not recompile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';

const FLIGHT_MODE_OPERAND = 3;
const MODES = { failsafe: 0, manual: 1, rth: 2, poshold: 3, cruise: 4, althold: 5, angle: 6, horizon: 7, air: 8 };

test('flight mode operands decompile with the inav. prefix and recompile', () => {
    for (const [name, value] of Object.entries(MODES)) {
        const lcs = [
            { index: 0, enabled: 1, activatorId: -1, operation: 1, operandAType: FLIGHT_MODE_OPERAND, operandAValue: value, operandBType: 0, operandBValue: 1, flags: 0 },
            { index: 1, enabled: 1, activatorId: 0, operation: 18, operandAType: 0, operandAValue: 0, operandBType: 0, operandBValue: 1, flags: 0 },
        ];
        const { code } = new Decompiler().decompile(lcs);
        assert.match(code, /inav\.flight\.mode\./, `mode ${name}: ${code}`);
        assert.doesNotMatch(code, /(^|[^.\w])flight\.mode/m, `unprefixed flight.mode for ${name}: ${code}`);
        const r = new Transpiler().transpile(code);
        assert.ok(r.success, `mode ${name} does not recompile: ${r.error || JSON.stringify(r.errors)}\n${code}`);
    }
});
