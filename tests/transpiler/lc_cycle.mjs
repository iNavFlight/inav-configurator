// One firmware cycle of logic conditions (logicConditionProcess, in index order), for the
// operations the transpiler tests use. An LC whose activator is false has value 0.
import assert from 'node:assert/strict';

export const toLcs = (commands) => commands.map(c => {
    const f = c.trim().split(/\s+/).slice(1).map(Number);
    return { index: f[0], enabled: f[1], activatorId: f[2], operation: f[3], operandAType: f[4],
        operandAValue: f[5], operandBType: f[6], operandBValue: f[7], flags: f[8] };
});

/**
 * @param {string[]} commands - `logic ...` CLI lines
 * @param {number[]} gvars - gvar values at the start of the cycle
 * @param {{rc?: Object, flight?: Object}} inputs - rc channel and flight operand values
 * @returns {number[]} gvar values at the end of the cycle
 */
export function runCycle(commands, gvars, inputs = {}) {
    const g = [...gvars];
    const value = [];
    const operand = (type, v) => {
        switch (type) {
            case 0: return v;
            case 1: return inputs.rc?.[v] ?? 1500;
            case 2: return inputs.flight?.[v] ?? 0;
            case 4: return value[v] ?? 0;
            case 5: return g[v];
            default: throw new Error(`operand type ${type} not modelled`);
        }
    };
    const ops = {
        0: () => 1, 1: (a, b) => +(a === b), 2: (a, b) => +(a > b), 3: (a, b) => +(a < b),
        4: (a) => +(a < 1333), 5: (a) => +(a >= 1333 && a <= 1666), 6: (a) => +(a > 1666),
        7: (a, b) => +(a && b), 8: (a, b) => +(a || b), 9: (a, b) => +(a !== b),
        10: (a, b) => +!(a && b), 11: (a, b) => +!(a || b), 12: (a) => +!a,
        14: (a, b) => a + b, 15: (a, b) => a - b, 16: (a, b) => a * b,
        43: (a, b) => Math.min(a, b), 44: (a, b) => Math.max(a, b),
        18: (a, b) => { g[a] = b; return b; },
        19: (a, b) => { g[a] += b; return g[a]; },
        20: (a, b) => { g[a] -= b; return g[a]; },
    };
    for (const lc of toLcs(commands)) {
        const active = lc.enabled && (lc.activatorId === -1 || value[lc.activatorId]);
        if (!active) { value[lc.index] = 0; continue; }
        assert.ok(ops[lc.operation], `operation ${lc.operation} not modelled`);
        value[lc.index] = ops[lc.operation](operand(lc.operandAType, lc.operandAValue), operand(lc.operandBType, lc.operandBValue));
    }
    return g;
}
