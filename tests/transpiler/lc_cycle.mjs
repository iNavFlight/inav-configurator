// Simulates the firmware's logic conditions for the transpiler tests: logicConditionUpdateTask() in
// src/main/programming/logic_condition.c and gvSet()/gvGet() in global_variables.c.
// lc_cycle.test.mjs compares it with results recorded from the real firmware (SITL). An operation or
// input that is not simulated throws instead of giving a guessed value.
import { OPERATION as OP, FLIGHT_PARAM } from '../../js/transpiler/transpiler/inav_constants.js';

const MAX_LOGIC_CONDITIONS = 64;
const MAX_GVARS = 8;
const MAX_RC_CHANNELS = 34;
const MAX_PROFILES = 3;
const FLAG_LATCH = 1;
const INT32_MIN = -(2 ** 31);
const { ACTIVE_PROFILE, LOITER_RADIUS, MIN_GROUND_SPEED } = FLIGHT_PARAM;

const constrain = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

export const toLcs = (commands) => commands.map(c => {
    const f = c.trim().split(/\s+/).slice(1).map(Number);
    return { index: f[0], enabled: f[1], activatorId: f[2], operation: f[3], operandAType: f[4],
        operandAValue: f[5], operandBType: f[6], operandBValue: f[7], flags: f[8] };
});

/** A flight controller running one logic condition program. State is kept from cycle to cycle. */
export class LogicConditionSimulator {
    /**
     * @param {string[]} commands - `logic ...` CLI lines
     * @param {number[]} gvars - gvar values before the first cycle
     * @param {{rc?: Object, flight?: Object, flightMode?: Object}} inputs - operand values by channel
     *   or operand id (not modified). Defaults: RC 1500, flight 0. Loiter radius and minimum ground
     *   speed are the configured values. Gvars have the default limits.
     */
    constructor(commands, gvars = [], inputs = {}) {
        this.lcs = [...new Map(toLcs(commands).map(lc => [lc.index, lc])).values()]
            .sort((a, b) => a.index - b.index);
        this.gvars = [...gvars];
        this.inputs = inputs;
        this.profile = inputs.flight?.[ACTIVE_PROFILE] ?? 0;
        this.values = Array(MAX_LOGIC_CONDITIONS).fill(0);
        this.states = this.values.map(() => ({ timeout: 0, lastValue: 0, satisfied: false, latched: false }));
        this.overflowed = false; // whether a result has wrapped around the int32 range
        this.startCycle();
    }

    /** RC values and flight operands as the last cycle left them */
    get rc() { return { ...this.inputs.rc, ...this.rcOverrides }; }
    get flight() { return { ...this.inputs.flight, [ACTIVE_PROFILE]: this.profile, ...this.flightOverrides }; }

    startCycle() {
        this.rcOverrides = {};
        this.flightOverrides = {};
    }

    /** @param {number} [now] - millis(); needed by edge, delay and timer. The firmware runs a cycle every 100 ms */
    cycle(now) {
        this.now = now;
        this.startCycle();
        for (const lc of this.lcs) {
            const state = this.states[lc.index];
            if (!lc.enabled || !(lc.activatorId < 0 || this.values[lc.activatorId])) {
                this.values[lc.index] = 0;
            } else if (!state.latched) {
                const a = this.operand(lc.operandAType, lc.operandAValue);
                const b = this.operand(lc.operandBType, lc.operandBValue);
                const value = this.compute(lc.operation, a, b, state, this.values[lc.index]);
                this.values[lc.index] = Number(value) + 0; // not -0
                state.latched = Boolean(lc.flags & FLAG_LATCH && value);
            }
        }
        return this;
    }

    operand(type, id) {
        const { rc, flight, flightMode } = this.inputs;
        switch (type) {
            case 0: return id;
            case 1: return id >= 1 && id <= MAX_RC_CHANNELS ? this.rcOverrides[id] ?? rc?.[id] ?? 1500 : 0;
            case 2: return id === ACTIVE_PROFILE ? this.profile : this.flightOverrides[id] ?? flight?.[id] ?? 0;
            case 3:
                if (flightMode?.[id] === undefined) throw new Error(`flight mode ${id} needs an input value`);
                return flightMode[id];
            case 4: return this.values[id] ?? 0;
            case 5: return this.gvars[id] ?? 0;
            default: throw new Error(`operand type ${type} is not simulated`);
        }
    }

    int32(exact, wrapped = exact | 0) {
        if (exact !== wrapped) this.overflowed = true;
        return wrapped;
    }

    setGvar(operand, value) {
        const index = operand & 0xff; // uint8_t parameter
        if (index < MAX_GVARS) this.gvars[index] = constrain(value, -32768, 32767);
        return value;
    }

    millis() {
        if (this.now === undefined) throw new Error('edge, delay and timer need the time: cycle(now)');
        return this.now;
    }

    compute(operation, a, b, state, currentValue) {
        switch (operation) {
            case OP.TRUE: return 1;
            case OP.EQUAL: return a === b;
            case OP.GREATER_THAN: return a > b;
            case OP.LOWER_THAN: return a < b;
            case OP.LOW: return a < 1333;
            case OP.MID: return a >= 1333 && a <= 1666;
            case OP.HIGH: return a > 1666;
            case OP.AND: return Boolean(a && b);
            case OP.OR: return Boolean(a || b);
            case OP.XOR: return a !== b;
            case OP.NAND: return !(a && b);
            case OP.NOR: return !(a || b);
            case OP.NOT: return !a;
            case OP.APPROX_EQUAL: {
                const offset = Math.trunc(a / 100) & 0xffff; // uint16_t, so a negative A gives a large offset
                return b >= ((a - offset) | 0) && b <= ((a + offset) | 0);
            }

            case OP.ADD: return this.int32(a + b);
            case OP.SUB: return this.int32(a - b);
            case OP.MUL: return this.int32(a * b, Math.imul(a, b));
            case OP.DIV:
            case OP.MODULUS:
                if (b === 0) return a;
                // Undefined in C: SITL stops with SIGFPE
                if (a === INT32_MIN && b === -1) throw new Error('INT32_MIN / -1 has no defined result');
                return operation === OP.DIV ? Math.trunc(a / b) : a % b;
            case OP.MIN: return Math.min(a, b);
            case OP.MAX: return Math.max(a, b);

            case OP.GVAR_SET: return this.setGvar(a, b);
            case OP.GVAR_INC: return this.setGvar(a, this.int32((this.gvars[a & 0xff] ?? 0) + b));
            case OP.GVAR_DEC: return this.setGvar(a, this.int32((this.gvars[a & 0xff] ?? 0) - b));

            case OP.STICKY: return a ? 1 : b ? 0 : currentValue;
            case OP.EDGE: return this.edge(a, b, state);
            case OP.DELAY: return this.delay(a, b, state);
            case OP.TIMER: {
                const now = this.millis();
                if (state.timeout === 0 || (now > state.timeout && !currentValue)) {
                    state.timeout = now + a;
                    return 1;
                }
                if (now > state.timeout) {
                    state.timeout = now + b;
                    return 0;
                }
                return currentValue;
            }
            case OP.DELTA: {
                const difference = (state.lastValue - a) | 0;
                state.lastValue = a;
                return Math.abs(difference) >= b;
            }

            case OP.RC_CHANNEL_OVERRIDE:
                this.rcOverrides[constrain(a, 1, MAX_RC_CHANNELS)] = constrain(b, 1000, 2000);
                return 1;
            case OP.SET_PROFILE:
                if (a < 1 || a > MAX_PROFILES || a === this.profile) return 0;
                this.profile = a;
                return 1;
            // Never read back as less than the configured value. (In RTH, waypoint and failsafe modes the
            // firmware reads back the configured loiter radius; that is not simulated.)
            case OP.LOITER_OVERRIDE:
                this.flightOverrides[LOITER_RADIUS] = constrain(a, this.inputs.flight?.[LOITER_RADIUS] ?? 0, 100000);
                return 1;
            case OP.OVERRIDE_MIN_GROUND_SPEED:
                this.flightOverrides[MIN_GROUND_SPEED] = constrain(a, this.inputs.flight?.[MIN_GROUND_SPEED] ?? 0, 150);
                return 1;
            // Only the value of the logic condition is simulated, not the effect on the throttle
            case OP.OVERRIDE_THROTTLE_SCALE: return 1;
            case OP.OVERRIDE_THROTTLE: return a;

            default: throw new Error(`operation ${operation} is not simulated`);
        }
    }

    edge(a, duration, state) {
        const now = this.millis();
        if (a && state.timeout === 0 && !state.satisfied) {
            state.timeout = duration < 100 ? now : now + duration;
            state.satisfied = true;
            return 1;
        }
        if (state.timeout > 0) {
            if (state.timeout >= now) return 1;
            state.timeout = 0;
        }
        if (!a) state.satisfied = false;
        return 0;
    }

    delay(a, duration, state) {
        const now = this.millis();
        if (!a) {
            state.timeout = 0;
            state.satisfied = false;
            return 0;
        }
        if (state.timeout === 0) {
            state.timeout = now + duration;
            return 0;
        }
        if (now > state.timeout) state.satisfied = true;
        return state.satisfied;
    }
}

/**
 * The first cycle after boot, when every logic condition starts at 0.
 * @returns {number[]} gvar values at the end of the cycle
 */
export function runCycle(commands, gvars, inputs = {}) {
    return new LogicConditionSimulator(commands, gvars, inputs).cycle().gvars;
}
