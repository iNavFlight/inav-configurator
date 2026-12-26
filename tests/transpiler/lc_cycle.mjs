// One firmware cycle of logic conditions (logicConditionProcess, in index order), for the
// operations the transpiler tests use. An LC whose activator is false has value 0.
import assert from 'node:assert/strict';
import { OPERATION, FLIGHT_PARAM } from '../../js/transpiler/transpiler/inav_constants.js';

export const toLcs = (commands) => commands.map(c => {
    const f = c.trim().split(/\s+/).slice(1).map(Number);
    return { index: f[0], enabled: f[1], activatorId: f[2], operation: f[3], operandAType: f[4],
        operandAValue: f[5], operandBType: f[6], operandBValue: f[7], flags: f[8] };
});

/**
 * @param {string[]} commands - `logic ...` CLI lines
 * @param {number[]} gvars - gvar values at the start of the cycle
 * @param {{rc?: Object, flight?: Object}} inputs - rc channel and flight operand values at the
 *   start of the cycle (not modified). Writes by RC override, profile, loiter radius and minimum
 *   ground speed operations are seen by later reads in the same cycle.
 * @returns {number[]} gvar values at the end of the cycle
 */
export function runCycle(commands, gvars, inputs = {}) {
    const g = [...gvars];
    const rc = { ...inputs.rc };
    const flight = { ...inputs.flight };
    const { ACTIVE_PROFILE, LOITER_RADIUS, MIN_GROUND_SPEED } = FLIGHT_PARAM;
    const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
    const value = [];
    const operand = (type, v) => {
        switch (type) {
            case 0: return v;
            case 1: return rc[v] ?? 1500;
            case 2: return flight[v] ?? 0;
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
        [OPERATION.DIV]: (a, b) => (b === 0 ? a : clamp(Math.trunc(a / b), -2147483648, 2147483647)),
        [OPERATION.MODULUS]: (a, b) => (b === 0 ? a : a % b),
        [OPERATION.RC_CHANNEL_OVERRIDE]: (a, b) => { rc[a] = clamp(b, 1000, 2000); return 1; },
        [OPERATION.SET_PROFILE]: (a) => {
            if (a < 1 || a > 3 || a === flight[ACTIVE_PROFILE]) return 0;
            flight[ACTIVE_PROFILE] = a;
            return 1;
        },
        // The firmware never reads back less than the configured value (the value at cycle start)
        [OPERATION.LOITER_OVERRIDE]: (a) => {
            flight[LOITER_RADIUS] = clamp(a, inputs.flight?.[LOITER_RADIUS] ?? 0, 100000);
            return 1;
        },
        [OPERATION.OVERRIDE_MIN_GROUND_SPEED]: (a) => {
            flight[MIN_GROUND_SPEED] = clamp(a, inputs.flight?.[MIN_GROUND_SPEED] ?? 0, 150);
            return 1;
        },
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
