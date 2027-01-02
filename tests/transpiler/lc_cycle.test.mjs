// Compares the logic condition simulator (lc_cycle.mjs) with results recorded from INAV 9.1.1 SITL (c5c593d7).
// Each program ran on SITL from boot for `ms`; `values` holds the logic condition values by index.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LogicConditionSimulator } from './lc_cycle.mjs';

const CYCLE_MS = 100;
const cases = JSON.parse(readFileSync(new URL('./test-data/lc_sitl_results.json', import.meta.url)));

function simulate({ commands, rc, flight, flightMode, ms = 0 }) {
    const fc = new LogicConditionSimulator(commands, Array(8).fill(0), { rc, flight, flightMode });
    for (let t = 0; t <= ms; t += CYCLE_MS) fc.cycle(1000 + t);
    return fc;
}

describe('the simulator gives the results of the firmware', () => {
    for (const c of cases) {
        test(c.name, () => {
            if (c.crashes) {
                assert.throws(() => simulate(c), /no defined result/);
                return;
            }
            const fc = simulate(c);
            assert.deepEqual(fc.gvars, c.gvars);
            for (const [index, value] of Object.entries(c.values)) assert.equal(fc.values[index], value, `LC ${index}`);
        });
    }
});

test('what is not simulated throws', () => {
    assert.throws(() => simulate({ commands: ['logic 0 1 -1 33 0 90 0 0 0'] }), /operation 33 is not simulated/);
    assert.throws(() => simulate({ commands: ['logic 0 1 -1 1 6 0 0 0 0'] }), /operand type 6 is not simulated/);
    assert.throws(() => simulate({ commands: ['logic 0 1 -1 1 3 0 0 0 0'] }), /needs an input value/);
    assert.throws(() => new LogicConditionSimulator(['logic 0 1 -1 47 0 1 0 500 0']).cycle(), /need the time/);
});
