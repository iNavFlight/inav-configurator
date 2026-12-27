#!/usr/bin/env node
// Programs that must either compile to LCs with the JavaScript meaning or fail to compile.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Transpiler } from '../../js/transpiler/transpiler/index.js';
import { Decompiler } from '../../js/transpiler/transpiler/decompiler.js';
import { OPERATION, OPERAND_TYPE, FLIGHT_PARAM } from '../../js/transpiler/transpiler/inav_constants.js';
import { toLcs, runCycle } from './lc_cycle.mjs';

const { EQUAL, APPROX_EQUAL, GVAR_SET } = OPERATION;
const { VALUE, FLIGHT, FLIGHT_MODE, GVAR } = OPERAND_TYPE;
const { ALTITUDE, IS_ARMED, ACTIVE_PROFILE, LOITER_RADIUS, MIN_GROUND_SPEED } = FLIGHT_PARAM;
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

const transpile = (code) => new Transpiler().transpile(code);
const errorsOf = (r) => r.error || JSON.stringify(r.errors);

// Every emitted field is an int32, whatever the program
function assertIntegerFields(commands) {
    for (const command of commands) {
        for (const field of command.trim().split(/\s+/).slice(1)) {
            const n = Number(field);
            assert.ok(/^-?\d+$/.test(field) && n >= INT32_MIN && n <= INT32_MAX, `'${field}' in: ${command}`);
        }
    }
}

function compile(code) {
    const result = transpile(code);
    assert.ok(result.success, `transpile failed: ${errorsOf(result)}`);
    assertIntegerFields(result.commands);
    return result.commands;
}

function assertCompileError(code) {
    const r = transpile(code);
    assert.ok(!r.success, `should not compile: ${code}\n  -> ${(r.commands || []).join(' | ')}`);
}

const gvars = (set = {}) => Array.from({ length: 8 }, (_, i) => set[i] ?? 0);

function run(code, start = {}, inputs = {}) {
    const commands = compile(code);
    return { g: runCycle(commands, gvars(start), inputs), dump: `${code}\n${commands.join('\n')}` };
}

function check(code, expected, start, inputs) {
    const { g, dump } = run(code, start, inputs);
    for (const [i, v] of Object.entries(expected)) assert.equal(g[i], v, `gvar[${i}]\n${dump}`);
}

describe('A. approxEqual takes two arguments', () => {
    test('a third argument is a compile error', () => {
        assertCompileError('if (approxEqual(inav.gvar[1], 100, 5)) { inav.gvar[0] = 1; }');
    });

    test('two arguments compile with flags 0', () => {
        const lc = toLcs(compile('if (approxEqual(inav.gvar[1], 100)) { inav.gvar[0] = 1; }'))
            .find(l => l.operation === APPROX_EQUAL);
        assert.equal(lc.flags, 0);
    });

    test('decompiling flags 5 gives two arguments, a warning, and code that compiles', () => {
        const base = { enabled: 1, flags: 0 };
        const result = new Decompiler().decompile([
            { ...base, index: 0, activatorId: -1, operation: APPROX_EQUAL, operandAType: GVAR, operandAValue: 1,
              operandBType: VALUE, operandBValue: 100, flags: 5 },
            { ...base, index: 1, activatorId: 0, operation: GVAR_SET, operandAType: VALUE, operandAValue: 0,
              operandBType: VALUE, operandBValue: 1 },
        ]);
        const call = result.code.match(/approxEqual\(([^()]*)\)/);
        assert.ok(call, result.code);
        assert.equal(call[1].split(',').length, 2, call[0]);
        assert.ok(result.warnings.some(w => /approx|toler|flag/i.test(String(w.message ?? w))),
            `warnings: ${JSON.stringify(result.warnings)}`);
        const lc = toLcs(compile(result.code)).find(l => l.operation === APPROX_EQUAL);
        assert.equal(lc.flags, 0);
    });
});

describe('B. operands are int32 integers', () => {
    const bad = {
        'multiply by 0.5': 'inav.gvar[0] = inav.gvar[1] * 0.5;',
        'assign 0.5': 'inav.gvar[0] = 0.5;',
        'assign 3000000000': 'inav.gvar[0] = 3000000000;',
        'assign -3000000000': 'inav.gvar[0] = -3000000000;',
        'compare with 1.5': 'if (inav.gvar[1] > 1.5) { inav.gvar[0] = 1; }',
        'compare >= 1.5': 'if (inav.gvar[1] >= 1.5) { inav.gvar[0] = 1; }',
        'compare with 3000000000': 'if (inav.gvar[1] < 3000000000) { inav.gvar[0] = 1; }',
        'const 0.5': 'const k = 0.5;\ninav.gvar[0] = inav.gvar[1] * k;',
        'call argument 0.5': 'inav.gvar[0] = Math.max(0.5, inav.gvar[1]);',
        'override value 0.5': 'inav.override.throttle = 1000.5;',
        'rc value 1500.5': 'inav.rc[6] = 1500.5;',
        '0.5 inside an if body': 'if (inav.gvar[2] > 0) { inav.gvar[0] = inav.gvar[1] * 0.5; }',
        '3000000000 inside an if body': 'if (inav.gvar[2] > 0) { inav.gvar[0] = 3000000000; }',
    };
    for (const [name, code] of Object.entries(bad)) {
        test(`${name} is a compile error`, () => assertCompileError(code));
    }

    for (const n of [INT32_MIN, INT32_MAX]) {
        // A gvar holds -32768 to 32767 by default, so compare instead of storing
        test(`${n} compiles`, () => check(`if (inav.gvar[1] - 1 !== ${n}) { inav.gvar[0] = 1; }`, { 0: 1 }));
    }

    test(`gvar <= ${INT32_MAX} compiles and is true`, () => {
        check(`if (inav.gvar[1] <= ${INT32_MAX}) { inav.gvar[0] = 1; }`, { 0: 1 }, { 1: 7 });
    });

    test(`gvar >= ${INT32_MIN} compiles and is true`, () => {
        check(`if (inav.gvar[1] >= ${INT32_MIN}) { inav.gvar[0] = 1; }`, { 0: 1 }, { 1: 7 });
    });

    test('Math.max(true, x) emits operand 1', () => {
        check('inav.gvar[0] = Math.max(true, inav.gvar[1]);', { 0: 1 }, { 1: -4 });
    });
});

// Writes that change what a later read in the same cycle returns
const WRITES = {
    'RC channel value': { read: 'inav.rc[6].value', write: 'inav.rc[6] = 1900;', inputs: { rc: { 6: 1200 } }, before: 1200 },
    'activeProfile': { read: 'inav.flight.activeProfile', write: 'inav.override.profile = 2;',
        inputs: { flight: { [ACTIVE_PROFILE]: 1 } }, before: 1 },
    'loiterRadius': { read: 'inav.flight.loiterRadius', write: 'inav.override.loiterRadius = 9000;',
        inputs: { flight: { [LOITER_RADIUS]: 5000 } }, before: 5000 },
    'minGroundSpeed': { read: 'inav.flight.minGroundSpeed', write: 'inav.override.minGroundSpeed = 20;',
        inputs: { flight: { [MIN_GROUND_SPEED]: 7 } }, before: 7 },
};

describe('C. a const keeps the value of its declaration', () => {
    for (const [name, { read, write, inputs, before }] of Object.entries(WRITES)) {
        test(`${name}: not used before a top-level write`, () => {
            check(`const k = ${read};\n${write}\ninav.gvar[0] = k;`, { 0: before }, {}, inputs);
        });

        test(`${name}: used before and after the write`, () => {
            check(`const k = ${read};\ninav.gvar[1] = k;\n${write}\ninav.gvar[0] = k;`,
                { 0: before, 1: before }, {}, inputs);
        });

        test(`${name}: write inside an if`, () => {
            check(`const k = ${read};\nif (inav.gvar[2] > 0) { ${write} }\ninav.gvar[0] = k;`,
                { 0: before }, { 2: 1 }, inputs);
        });

        test(`${name}: write and use inside the same if`, () => {
            check(`const k = ${read};\nif (inav.gvar[2] > 0) { ${write}\n inav.gvar[0] = k; }`,
                { 0: before }, { 2: 1 }, inputs);
        });
    }

    const high = 'const h = inav.rc[6].high;\n';
    const low = { rc: { 6: 1000 } };
    test('RC .high as a condition, write at top level', () => {
        check(`${high}inav.rc[6] = 2000;\nif (h) { inav.gvar[0] = 1; }`, { 0: 0 }, {}, low);
    });

    test('RC .high as a value, write at top level', () => {
        check(`${high}inav.rc[6] = 2000;\ninav.gvar[0] = h;`, { 0: 0 }, {}, low);
    });

    test('RC .high, write inside an if', () => {
        check(`${high}if (inav.gvar[2] > 0) { inav.rc[6] = 2000; }\nif (h) { inav.gvar[0] = 1; }`,
            { 0: 0 }, { 2: 1 }, low);
    });

    test('an expression of an RC channel, not used before the write', () => {
        check('const k = inav.rc[6].value + 10;\ninav.rc[6] = 1900;\ninav.gvar[0] = k;',
            { 0: 1210 }, {}, { rc: { 6: 1200 } });
    });
});

// cond holds before the write and not after it
const REPEATS = {
    'activeProfile': { cond: 'inav.flight.activeProfile === 1', write: 'inav.override.profile = 2;',
        inputs: WRITES.activeProfile.inputs },
    'RC value': { cond: 'inav.rc[6].value < 1500', write: 'inav.rc[6] = 1900;', inputs: { rc: { 6: 1200 } } },
    'RC .low': { cond: 'inav.rc[6].low', write: 'inav.rc[6] = 2000;', inputs: { rc: { 6: 1000 } } },
    'loiterRadius': { cond: 'inav.flight.loiterRadius < 6000', write: 'inav.override.loiterRadius = 9000;',
        inputs: WRITES.loiterRadius.inputs },
    'minGroundSpeed': { cond: 'inav.flight.minGroundSpeed < 10', write: 'inav.override.minGroundSpeed = 20;',
        inputs: WRITES.minGroundSpeed.inputs },
};

describe('D. a condition repeated after a write is evaluated again', () => {
    for (const [name, { cond, write, inputs }] of Object.entries(REPEATS)) {
        const first = `if (${cond}) { inav.gvar[0] = 1; }`;
        const second = `if (${cond}) { inav.gvar[1] = 1; }`;

        test(`${name}: write between the ifs`, () => {
            check(`${first}\n${write}\n${second}`, { 0: 1, 1: 0 }, {}, inputs);
        });

        test(`${name}: write inside the first if`, () => {
            check(`if (${cond}) { inav.gvar[0] = 1;\n ${write} }\n${second}`, { 0: 1, 1: 0 }, {}, inputs);
        });

        test(`${name}: both ifs nested in an outer if`, () => {
            check(`if (inav.gvar[2] > 0) {\n${first}\n${write}\n${second}\n}`, { 0: 1, 1: 0 }, { 2: 1 }, inputs);
        });
    }
});

describe('D. a condition repeated after a write in an event handler body', () => {
    const cases = {
        'rc channel': ['inav.rc[5].high', 'inav.rc[5] = 1000;'],
        'gvar': ['inav.gvar[2] > 3', 'inav.gvar[2] = 0;'],
        'gvar +=': ['inav.gvar[2] > 3', 'inav.gvar[2] += 1;'],
        'active profile': ['inav.flight.activeProfile === 1', 'inav.override.profile = 2;'],
    };
    for (const [name, [condition, write]] of Object.entries(cases)) {
        test(name, () => {
            const lcs = toLcs(compile(`if (${condition}) { inav.gvar[0] = 1; }
edge(() => inav.rc[1].high, { duration: 100 }, () => { ${write} });
if (${condition}) { inav.gvar[1] = 1; }`));
            const setter = (n) => lcs.find(l => l.operation === GVAR_SET && l.operandAValue === n);
            assert.notEqual(setter(0).activatorId, setter(1).activatorId);
        });
    }

    test('an unrelated write keeps the condition shared', () => {
        const lcs = toLcs(compile(`if (inav.rc[5].high) { inav.gvar[0] = 1; }
inav.rc[6] = 1000;
if (inav.rc[5].high) { inav.gvar[1] = 1; }`));
        assert.equal(lcs.length, 4);
    });

    test('a comparison computed for the write itself is not reused after it', () => {
        check('inav.gvar[0] = inav.gvar[0] > 3;\nif (inav.gvar[0] > 3) { inav.gvar[1] = 1; }', { 0: 1, 1: 0 }, { 0: 9 });
    });
});

describe('E. a var does not take a gvar the program uses', () => {
    // v is the only variable initialised to 55
    const slotOfV = (commands) => toLcs(commands).find(l =>
        l.operation === GVAR_SET && l.operandBType === VALUE && l.operandBValue === 55).operandAValue;

    test('slots are allocated from gvar[7] downwards', () => {
        const lcs = toLcs(compile('var a = 11;\nvar b = 22;'));
        assert.deepEqual(lcs.map(l => [l.operandAValue, l.operandBValue]), [[7, 11], [6, 22]]);
    });

    const uses = {
        'inside a larger expression': 'inav.gvar[0] = (inav.gvar[7] + 1) * 2;',
        'as one side of an expression': 'inav.gvar[0] = inav.gvar[7] + 1;',
        'only in a call argument': 'inav.gvar[0] = Math.max(inav.gvar[7], 1);',
        'only in a let initial value': 'let c = inav.gvar[7];\ninav.gvar[0] = c;',
        'only in a const expression': 'const c = inav.gvar[7] + 1;\ninav.gvar[0] = c;',
        'only in a ternary branch': 'inav.gvar[0] = inav.gvar[1] > 0 ? inav.gvar[7] : 2;',
        'only in a ternary test': 'inav.gvar[0] = inav.gvar[7] > 0 ? 3 : 2;',
        'only in an if condition expression': 'if (inav.gvar[7] + 1 > 2) { inav.gvar[0] = 1; }',
        'only in an edge() condition': 'inav.events.edge(() => inav.gvar[7] > 3, { duration: 0 }, () => { inav.gvar[0] = 1; });',
        'only in an edge() body': 'inav.events.edge(() => inav.flight.rssi < 30, { duration: 100 }, () => { inav.gvar[0] = inav.gvar[7]; });',
        'only in a delay() condition': 'inav.events.delay(() => inav.gvar[7] > 3, { duration: 100 }, () => { inav.gvar[0] = 1; });',
        'only in a delay() body': 'inav.events.delay(() => inav.flight.rssi < 30, { duration: 100 }, () => { inav.gvar[0] = inav.gvar[7]; });',
        'only as an override value': 'inav.override.throttle = inav.gvar[7];',
        'only inside an override expression': 'inav.override.throttle = inav.gvar[7] + 1000;',
        'only as an RC override value': 'inav.rc[6] = inav.gvar[7];',
    };
    for (const [name, code] of Object.entries(uses)) {
        test(`gvar[7] used ${name}`, () => {
            const commands = compile(`var v = 55;\n${code}`);
            assert.equal(slotOfV(commands), 6, commands.join('\n'));
        });
    }
});

describe('F. a number used as a condition is true when non-zero', () => {
    const alt = (v) => ({ flight: { [ALTITUDE]: v } });
    const forms = {
        'if (altitude)': ['if (inav.flight.altitude) { inav.gvar[0] = 1; }', v => +(v !== 0)],
        '!altitude': ['if (!inav.flight.altitude) { inav.gvar[0] = 1; }', v => +(v === 0)],
        'altitude && x': ['if (inav.flight.altitude && inav.gvar[1] > 0) { inav.gvar[0] = 1; }', v => +(v !== 0)],
        'x && altitude': ['if (inav.gvar[1] > 0 && inav.flight.altitude) { inav.gvar[0] = 1; }', v => +(v !== 0)],
        'ternary test': ['inav.gvar[0] = inav.flight.altitude ? 1 : 0;', v => +(v !== 0)],
        'const altitude': ['const a = inav.flight.altitude;\nif (a) { inav.gvar[0] = 1; }', v => +(v !== 0)],
    };
    for (const [name, [code, expected]] of Object.entries(forms)) {
        for (const v of [500, -5, 1, 0]) {
            test(`${name}, altitude ${v}`, () => check(code, { 0: expected(v) }, { 1: 1 }, alt(v)));
        }
    }

    for (const [name, property, type, value] of [
        ['isArmed', 'inav.flight.isArmed', FLIGHT, IS_ARMED],
        ['mode.failsafe', 'inav.flight.mode.failsafe', FLIGHT_MODE, null],
    ]) {
        test(`${name} stays EQUAL 1`, () => {
            const [lc] = toLcs(compile(`if (${property}) { inav.gvar[0] = 1; }`));
            assert.deepEqual([lc.operation, lc.operandAType, lc.operandBType, lc.operandBValue], [EQUAL, type, VALUE, 1]);
            if (value !== null) assert.equal(lc.operandAValue, value);
        });
    }

    for (const [x, expected] of [[3, 1], [-1, 1], [0, 0]]) {
        test(`var x = ${x}; if (x)`, () => {
            check(`var x = ${x};\nif (x) { inav.gvar[0] = 1; }`, { 0: expected });
        });
    }
});

describe('G. several declarators in one statement', () => {
    test('var a = 1, b = 2 does not drop b', () => {
        const commands = compile('var a = 1, b = 2;');
        const sets = toLcs(commands).filter(l => l.operation === GVAR_SET).map(l => l.operandBValue);
        assert.deepEqual(sets, [1, 2], commands.join('\n'));
    });

    test('var: both readable', () => check('var a = 1, b = 2;\ninav.gvar[0] = a + b;', { 0: 3 }));

    for (const kind of ['let', 'const']) {
        test(`${kind}: both readable`, () => {
            check(`${kind} a = 1, b = inav.gvar[1];\ninav.gvar[0] = a + b;`, { 0: 5 }, { 1: 4 });
        });
    }

    test('var inside an if body does not drop b', () => {
        const commands = compile('if (inav.gvar[2] > 0) { var a = 1, b = 2; }');
        const sets = toLcs(commands).filter(l => l.operation === GVAR_SET).map(l => l.operandBValue);
        assert.deepEqual(sets, [1, 2], commands.join('\n'));
    });
});

describe('H. constant division', () => {
    const truncating = {
        'assignment': 'inav.gvar[0] = -7 / 2;',
        'negative divisor': 'inav.gvar[0] = 7 / -2;',
        'negated expression operand': 'inav.gvar[0] = (0 - 7) / 2;',
        'const': 'const k = -7 / 2;\ninav.gvar[0] = k;',
        'var initial value': 'var v = -7 / 2;\ninav.gvar[0] = v;',
        'call argument': 'inav.gvar[0] = Math.min(-7 / 2, 5);',
        'inside a larger expression': 'inav.gvar[0] = inav.gvar[1] + -7 / 2;',
        'ternary branch': 'inav.gvar[0] = inav.gvar[1] === 0 ? -7 / 2 : 9;',
        'inside an if body': 'if (inav.gvar[1] === 0) { inav.gvar[0] = -7 / 2; }',
    };
    for (const [name, code] of Object.entries(truncating)) {
        test(`-3: ${name}`, () => check(code, { 0: -3 }));
    }

    test('-3: in a comparison', () => {
        check('if (inav.gvar[1] === -7 / 2) { inav.gvar[0] = 1; }', { 0: 1 }, { 1: -3 });
    });

    // The firmware gives the first operand
    const byZero = {
        '7 / 0': ['inav.gvar[0] = 7 / 0;', 7],
        '-7 / 0': ['inav.gvar[0] = -7 / 0;', -7],
        '0 / 0': ['inav.gvar[0] = 0 / 0;', 0],
        '7 % 0': ['inav.gvar[0] = 7 % 0;', 7],
        'const 7 / 0': ['const k = 7 / 0;\ninav.gvar[0] = k;', 7],
        'call argument 7 / 0': ['inav.gvar[0] = Math.max(7 / 0, 1);', 7],
        'inside an if body': ['if (inav.gvar[1] === 0) { inav.gvar[0] = 7 / 0; }', 7],
        'inside a larger expression': ['inav.gvar[0] = inav.gvar[1] + 7 / 0;', 7],
        '% 0 inside a larger expression': ['inav.gvar[0] = inav.gvar[1] + 7 % 0;', 7],
        'ternary branch': ['inav.gvar[0] = inav.gvar[1] === 0 ? 7 / 0 : 9;', 7],
        'in a comparison': ['if (inav.gvar[1] < 7 / 0) { inav.gvar[0] = 1; }', 1],
    };
    for (const [name, [code, expected]] of Object.entries(byZero)) {
        test(`division by zero: ${name}`, () => check(code, { 0: expected }));
    }
});

describe('I. conditions that call functions are shared only when they are the same', () => {
    const cases = {
        'different functions': ['Math.max(inav.gvar[0], 0) > 3', 'Math.min(inav.gvar[0], 0) > 3', '', [1, 0]],
        'different arguments': ['Math.abs(inav.gvar[0]) > 3', 'Math.abs(inav.gvar[1]) > 3', '', [1, 0]],
        'function value as the condition': ['Math.max(inav.gvar[0], 0)', 'Math.min(inav.gvar[0], 0)', '', [1, 0]],
        'helpers': ['inav.helpers.xor(inav.gvar[0] > 3, inav.gvar[1] > 3)', 'inav.helpers.nor(inav.gvar[0] > 3, inav.gvar[1] > 3)', '', [1, 0]],
        'argument written between': ['Math.abs(inav.gvar[0]) === 5', 'Math.abs(inav.gvar[0]) === 5', 'inav.gvar[0] = 0;', [1, 0]],
        'same condition': ['Math.abs(inav.gvar[0]) === 5', 'Math.abs(inav.gvar[0]) === 5', 'inav.gvar[1] = 0;', [1, 1]],
    };
    for (const [name, [first, second, between, [a, b]]] of Object.entries(cases)) {
        test(name, () => check(`if (${first}) { inav.gvar[2] = 1; }\n${between}\nif (${second}) { inav.gvar[3] = 1; }`,
            { 2: a, 3: b }, { 0: 5, 1: 1 }));
    }

    test('a ternary on two different calls is not XOR', () => {
        check('if (inav.gvar[5] > 0 ? !(Math.max(inav.gvar[0], 1) > 2) : Math.max(inav.gvar[1], 1) > 2) { inav.gvar[3] = 1; }',
            { 3: 0 }, { 0: 5, 1: 0, 5: 0 });
    });
});

describe('J. durations and thresholds are constants', () => {
    const uses = {
        'edge handler': (v) => `edge(() => inav.rc[1].high, { duration: ${v} }, () => { inav.gvar[0] = 1; });`,
        'delay handler': (v) => `delay(() => inav.rc[1].high, ${v}, () => { inav.gvar[0] = 1; });`,
        'edge condition': (v) => `if (edge(inav.rc[1].high, ${v})) { inav.gvar[0] = 1; }`,
        'delay condition': (v) => `if (delay(inav.rc[1].high, ${v})) { inav.gvar[0] = 1; }`,
        'delta condition': (v) => `if (delta(inav.flight.altitude, ${v})) { inav.gvar[0] = 1; }`,
    };
    const { EDGE, DELAY, DELTA } = OPERATION;
    for (const [name, use] of Object.entries(uses)) {
        for (const value of ['500', '5 * 100', 'k', 'k2']) {
            test(`${name}: ${value}`, () => {
                const lcs = toLcs(compile(`const k = 500;\nconst k2 = k + 0;\n${use(value)}`));
                const lc = lcs.find(l => [EDGE, DELAY, DELTA].includes(l.operation));
                assert.deepEqual([lc.operandBType, lc.operandBValue], [VALUE, 500]);
            });
        }
        test(`${name}: a value that is not constant is a compile error`, () => assertCompileError(use('inav.gvar[4]')));
    }

    test('a missing duration is a compile error', () => {
        assertCompileError('edge(() => inav.rc[1].high, { time: 5 }, () => { inav.gvar[0] = 1; });');
    });

    test('on.arm delay', () => {
        assertCompileError('on.arm({ delay: -5 }, () => { inav.gvar[0] = 1; });');
        const lcs = toLcs(compile('on.arm({ delay: 5 * 100 }, () => { inav.gvar[0] = 1; });'));
        assert.equal(lcs.find(l => l.operation === EDGE).operandBValue, 500);
    });

    test('on.arm delay held in a const', () => {
        const lcs = toLcs(compile('const d = 500;\non.arm({ delay: d }, () => { inav.gvar[0] = 1; });'));
        assert.equal(lcs.find(l => l.operation === EDGE).operandBValue, 500);
        assertCompileError('on.arm({ delay: inav.gvar[1] }, () => { inav.gvar[0] = 1; });');
    });
});

describe('K. declarations and text', () => {
    test('an unsupported variable in a list is a compile error', () => {
        assertCompileError('const { missing } = source, x = 1;\ninav.gvar[0] = 2;');
    });

    test('const { ... } = inav is still allowed in a list', () => {
        check('const { flight } = inav, x = 1;\ninav.gvar[0] = x;', { 0: 1 });
    });

    test('text in a const is not read as a gvar', () => {
        assertCompileError('const k = "gvar[1]";\ninav.gvar[0] = k;');
        assertCompileError('const k = "gvar[1]";\nif (inav.gvar[2] > k) { inav.gvar[0] = 1; }');
    });

    const textUses = [
        'inav.gvar[0] = "inav.gvar[1]";',
        'inav.gvar[0] = "gvar[1]";',
        'inav.gvar[0] = inav.gvar[2] + "inav.gvar[1]";',
        'inav.gvar[0] += "inav.gvar[1]";',
        'if (inav.gvar[2] > "inav.gvar[1]") { inav.gvar[0] = 1; }',
        'inav.gvar[0] = inav.gvar[2] > 1 ? "inav.gvar[1]" : 0;',
        'inav.override.throttle = "inav.gvar[1]";',
        'inav.rc[5] = "inav.gvar[1]";',
        'on.arm({ delay: 1 }, () => { inav.gvar[0] = "inav.gvar[1]"; });',
        'if (approxEqual(inav.gvar[2], "inav.gvar[1]")) { inav.gvar[0] = 1; }',
        'inav.gvar[0] = Math.abs("inav.gvar[1]");',
        'const k = 5;\ninav.gvar[0] = "k";',
        'var v = 5;\ninav.gvar[0] = v + "v";',
    ];
    for (const code of textUses) {
        test(`text is not read as a value: ${code.replace('\n', ' ')}`, () => {
            assert.match(errorsOf(transpile(code)), /Cannot compile the text/);
        });
    }

    test('text does not reserve a gvar', () => {
        const vars = Array.from({ length: 8 }, (_, i) => `var v${i} = ${i};`).join('\n');
        compile(`const s = "gvar[0]";\n${vars}`);
    });
});
