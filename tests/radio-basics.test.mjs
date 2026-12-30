#!/usr/bin/env node
/**
 * The four basic functions of every wizard model (js/radioSetup/edgetxBasics.js): arm lock, trims only in MANUAL,
 * flight timer, switch warning, in both generators (Custom: edgetxModel.js, presets: presets.js).
 * Time behaviour runs in tests/helpers/basics.mjs simulate(), a replica of the EdgeTX rules written from EdgeTX
 * v2.12.6 radio/src/switches.cpp (logical switches every 10 ms in number order, STICKY memory only in the 100 ms
 * tick from the results of the last pass, one set per flight mode, power on with every memory 0) and mixer.cpp, not from
 * the generator.
 * Expected values by hand: CH5 = SF (2-pos) x 100 % -> Up -1024, Down +1024; the lock line sends -100 % = -1024.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES, BOX, PROFILES, resolveAssignment, armPlace, generateEdgetxModel, generatePresetModel, EDGETX_BOARDS, modelBoard } from '../js/radioSetup/index.js';
import { assignmentModel } from '../js/radioWizardKnobs.js';
import { TEMPLATE_RADIO_BOARDS } from '../js/radioSetup/radioSd.js';
import { simulate } from './helpers/basics.mjs';

const ARMED = 1024;
const DISARMED = -1024;
const custom = (tpl, stage, extra = {}) => generateEdgetxModel({ template: TEMPLATES[tpl], stage, ...extra });
const preset = (tpl, name, extra = {}) => generatePresetModel({ template: TEMPLATES[tpl], preset: name, ...extra });

// Horus Custom, stage proving (all eight switches on CH5-12: SF SA SD SB SC SE SG SH): SF Down ARM, SA Up ANGLE /
// Mid ACRO / Down MANUAL on CH6, SD Down RTH on CH7, SC Up AUTO LEVEL TRIM / Down AUTO TUNE on CH9, SG Up SERVO
// AUTOTRIM on CH11.
const PROVING = custom('horus', 'proving').yaml;
// The one STICKY switch of it, the memory of the flight ("flown")
const FLOWN = (() => {
    const at = [...PROVING.matchAll(/^ {3}(\d+):\r\n {6}func: FUNC_STICKY/gm)];
    assert.equal(at.length, 1);
    return Number(at[0][1]) + 1;
})();
// SC and SG in the middle: no tuning mode (a switch not named is Up, SC Up and SG Up are tuning modes)
const OFF = { switches: { SF: 'up', SC: 'mid', SG: 'mid' }, Thr: -100 };
const ON = { switches: { SF: 'down', SC: 'mid', SG: 'mid' }, Thr: -100 };
const sw = (env, switches) => ({ ...env, switches: { ...env.switches, ...switches } });
const thr = (env, Thr) => ({ ...env, Thr });

// the steps of a sequence: [env, passes]; returns the result of the last pass
const run = (yaml, steps, options) => {
    const sim = simulate(yaml, options);
    let r;
    for (const [env, n] of steps) r = sim.hold(env, n);
    return r;
};

describe('arm lock: sequences', () => {
    test('power on with the switch in ARM never arms, also not after the throttle went down', () => {
        assert.equal(run(PROVING, [[ON, 300]]).ch5, DISARMED);
        assert.equal(run(PROVING, [[thr(ON, 0), 50], [ON, 300]]).ch5, DISARMED);
    });

    test('switch off with throttle down, then on: armed in the same pass, and stays', () => {
        const sim = simulate(PROVING);
        sim.hold(OFF, 20);
        assert.equal(sim.step(ON).ch5, ARMED);
        assert.equal(sim.hold(ON, 20).ch5, ARMED);
        assert.equal(sim.hold(thr(ON, 50), 500).ch5, ARMED, 'throttle up after arming keeps it');
    });

    test('switch on with throttle up: not armed; lowering the throttle later: still not', () => {
        assert.equal(run(PROVING, [[OFF, 20], [thr(OFF, -50), 20], [thr(ON, -50), 50]]).ch5, DISARMED);
        assert.equal(run(PROVING, [[OFF, 20], [thr(OFF, -50), 20], [thr(ON, -50), 50], [ON, 300]]).ch5, DISARMED);
    });

    test('off with throttle down, throttle up, then on: not armed', () => {
        assert.equal(run(PROVING, [[OFF, 20], [thr(OFF, 20), 20], [thr(ON, 20), 50]]).ch5, DISARMED);
    });

    test('only the off position releases the lock', () => {
        const locked = [[OFF, 20], [thr(OFF, -50), 20], [thr(ON, -50), 50], [ON, 50]];
        assert.equal(run(PROVING, [...locked, [OFF, 20], [ON, 30]]).ch5, ARMED);
        assert.equal(run(PROVING, [...locked, [sw(ON, { SA: 'down' }), 30]]).ch5, DISARMED, 'another switch does not');
    });

    test('a tuning mode on: locked, for each of the three; with it off again the lock is released', () => {
        for (const tune of [{ SC: 'down' }, { SC: 'up' }, { SG: 'up' }]) {
            assert.equal(run(PROVING, [[sw(OFF, tune), 30], [sw(ON, tune), 50]]).ch5, DISARMED, JSON.stringify(tune));
        }
        assert.equal(run(PROVING, [[OFF, 30], [ON, 50]]).ch5, ARMED, 'SC and SG in the middle');
        assert.equal(run(PROVING, [[sw(OFF, { SC: 'down' }), 30], [OFF, 30], [ON, 50]]).ch5, ARMED, 'tuning off before the switch');
    });

    test('disarm in flight: CH5 leaves ARM in the same pass', () => {
        const sim = simulate(PROVING);
        sim.hold(OFF, 20);
        sim.hold(ON, 20);
        assert.equal(sim.hold(thr(ON, 60), 300).ch5, ARMED);
        assert.equal(sim.step(thr(OFF, 60)).ch5, DISARMED);
        assert.equal(sim.hold(thr(OFF, 60), 20).ch5, DISARMED, 'stays disarmed while the switch is off');
    });

    test('off for 50 ms in flight: disarmed for those passes, then armed again', () => {
        const sim = simulate(PROVING);
        sim.hold(OFF, 20);
        sim.hold(ON, 20);
        sim.hold(thr(ON, 60), 300);
        assert.equal(sim.hold(thr(OFF, 60), 5).ch5, DISARMED);
        assert.equal(sim.step(thr(ON, 60)).ch5, ARMED);
    });

    test('unexpected shutdown in the air: the restored flight keeps the model armed; off at restart releases nothing', () => {
        const restore = [FLOWN];
        assert.equal(run(PROVING, [[thr(ON, 40), 1]], { restore }).ch5, ARMED, 'the first pass already');
        assert.equal(run(PROVING, [[thr(ON, 40), 500]], { restore }).ch5, ARMED);
        // restarted with the switch off: the re-arm window runs from power on
        assert.equal(run(PROVING, [[thr(OFF, 40), 20], [thr(ON, 40), 50]], { restore }).ch5, ARMED, 'inside 5 s');
        assert.equal(run(PROVING, [[thr(OFF, 40), 560], [thr(ON, 40), 50]], { restore }).ch5, DISARMED, 'after 5.6 s');
    });

    test('limit: a flight without throttle leaves nothing to restore, the switch has to go off and on', () => {
        const sim = simulate(PROVING);
        sim.hold(OFF, 20);
        assert.equal(sim.hold(ON, 600).ls[FLOWN - 1], false);
        assert.equal(run(PROVING, [[ON, 500]]).ch5, DISARMED);
        assert.equal(run(PROVING, [[ON, 500], [OFF, 1], [ON, 1]]).ch5, ARMED);
    });

    test('"Reset session" on the radio clears every logical switch: disarmed, in flight as well, and no window', () => {
        // as after a power on (logicalSwitchesReset, edgetx.cpp:1085-1119), the switch still in ARM, throttle up
        const sim = simulate(PROVING);
        assert.equal(sim.step(thr(ON, 60)).ch5, DISARMED);
        assert.equal(sim.hold(thr(OFF, 60), 20).ch5, DISARMED);
        assert.equal(sim.hold(thr(ON, 60), 20).ch5, DISARMED, 'throttle up');
        sim.hold(OFF, 2);
        assert.equal(sim.step(ON).ch5, ARMED);
    });
});

// --- restart in flight, flight modes ---------------------------------------------------------------------------------
// The generated default models of the seven radios with presets, with their ARM control: { yaml, control, env(on, Thr, others) }
const DEFAULTS = Object.keys(TEMPLATE_RADIO_BOARDS).flatMap((tpl) => {
    const template = TEMPLATES[tpl];
    const cells = resolveAssignment(template, PROFILES[tpl], 'none').cells;
    const { sw: armSwitch, pair } = armPlace(template, cells);
    const threePos = template.inventory.filter((e) => e.type === '3pos').map((e) => e.name);
    const env = (knob) => (on, Thr, others) => ({
        Thr, knobs: knob ? { [knob]: on ? 90 : 0 } : {},
        switches: {
            ...Object.fromEntries(threePos.map((name) => [name, others])),
            ...(knob ? {} : Object.fromEntries((pair || [armSwitch]).map((name) => [name, on ? 'down' : threePos.includes(name) ? 'mid' : 'up']))),
        },
    });
    const free = Object.fromEntries((pair || [armSwitch]).map((name) => [name, Object.fromEntries(cells[name].map((_, i) => [i, null]))]));
    const knob = template.inventory.find((e) => ['knob', 'slider', 'pot'].includes(e.type));
    const onStep = assignmentModel({
        servoChannels: [], conditionChannels: [], rcMap: [0, 1, 3, 2], linkChannels: 12, transmitter: tpl, overrides: free,
        knobs: { [knob.name]: { steps: [null, null, BOX.ARM] } },
    }).edgetx.yaml;
    return [
        ...['none', 'proving', 'mission'].map((stage) => [stage, custom(tpl, stage).yaml]),
        ...['maidenTuning', 'flightNav'].flatMap((name) => [null, 'en'].map((voice) => [name, preset(tpl, name, { voice }).yaml])),
    ].map(([name, yaml]) => ({ name: `${tpl} ${name}`, yaml, control: pair ? 'pair' : 'switch', env: env(null) }))
        .concat({ name: `${tpl} step`, yaml: onStep, control: 'step', env: env(/def: "((?:P|SL|EXT)\d),/.exec(onStep)[1]) });
});
const stickies = (yaml) => [...yaml.matchAll(/^ {3}(\d+):\r\n {6}func: FUNC_STICKY/gm)].map((m) => Number(m[1]) + 1);

describe('restart in flight and flight modes, every default model', () => {
    test('a flight mode never comes on in the first run: its switch is a logical switch, not negated', () => {
        const noManual = generatePresetModel({ template: TEMPLATES.horus, preset: 'maidenTuning', changes: { SB: { 2: null } } });
        for (const { name, yaml } of [...DEFAULTS, { name: 'preset without MANUAL', yaml: noManual.yaml }]) {
            const block = yaml.split('flightModeData:\r\n')[1].split(/\r\n(?=\S)/)[0];
            const switches = [...block.matchAll(/swtch: "([^"]*)"/g)].map((m) => m[1]);
            assert.ok(switches.length > 0 && switches.every((s) => /^L\d+$/.test(s)), `${name}: ${switches}`);
        }
    });

    test('armed again from the first run on, whatever the other switches do', () => {
        const count = { switch: 0, pair: 0, step: 0 };
        for (const { name, yaml, control, env } of DEFAULTS) {
            for (const others of ['up', 'mid', 'down']) {
                const sim = simulate(yaml);
                sim.hold(env(false, -100, 'mid'), 60);
                sim.hold(env(true, -100, 'mid'), 100);
                const on = control !== 'pair';              // the pair is released in flight
                sim.hold(env(on, 60, 'mid'), 100);
                const flying = sim.hold(env(on, 60, others), 100);
                assert.equal(flying.ch5, ARMED, `${name}, ${others}: in flight`);
                const back = simulate(yaml, { restore: stickies(yaml).filter((n) => flying.ls[n - 1]) });
                for (let k = 0; k < 30; k++) assert.equal(back.step(env(on, 60, others)).ch5, ARMED, `${name}, ${others}: run ${k + 1}`);
                count[control]++;
            }
        }
        // 6 radios with a switch x 7 files, the GX12 x 7 with the pair, 7 with a step; three each
        assert.deepEqual(count, { switch: 126, pair: 21, step: 21 });
    });

    test('a change of the flight mode touches no logical switch', () => {
        let changes = 0;
        for (const { name, yaml, control, env } of DEFAULTS.filter((m) => / (mission|step)$/.test(m.name))) {
            const plain = yaml.replace(/flightModeData:\r\n(?: .*\r\n)+/, '');
            const [a, b] = [simulate(yaml), simulate(plain)];
            let fm = null;
            for (let k = 0; k < 1400; k++) {
                const phase = k % 700;
                const on = control === 'pair' ? phase >= 60 && phase < 80 : phase >= 60 && !(phase >= 400 && phase < 430);
                // MANUAL on and off every 0.37 s, every 3-position switch but RTH's (Mid) through its positions
                const e = env(on, phase >= 150 ? 60 : -100, 'mid');
                const manual = Math.floor(k / 37) % 2 === 1;
                Object.keys(e.switches).filter((s) => e.switches[s] === 'mid' && phase >= 100).slice(0, 2).forEach((s, i) => { e.switches[s] = manual === (i === 0) ? 'down' : 'mid'; });
                const [x, y] = [a.step(e), b.step(e)];
                assert.deepEqual([x.ch5, x.ls], [y.ch5, y.ls], `${name}, pass ${k}`);
                if (fm !== null && x.fm !== fm) changes++;
                fm = x.fm;
            }
        }
        assert.ok(changes > 100, String(changes));
    });
});

// --- pulses shorter than the 100 ms tick, at the rate of the mixer ---------------------------------------------------
// [env, ms] steps with a mixer run every 4 ms (no RF module, mixer_scheduler.h:28) and 10 ms; the tick at every phase
describe('arm lock: short pulses', () => {
    const UP = thr(OFF, 60);
    const ON_UP = thr(ON, 60);
    const FLIGHT = [[ON, 1000], [ON_UP, 6000]];
    const outcomes = (steps) => {
        const seen = new Set();
        for (const period of [4, 10]) for (let phase = 200; phase < 300; phase += 20) for (const pulse of [12, 40, 90, 140, 190]) {
            const sim = simulate(PROVING, { period });
            let ch5;
            for (const [env, ms] of steps(phase, pulse)) ch5 = sim.hold(env, Math.round(ms / period)).ch5;
            seen.add(ch5);
        }
        return [...seen];
    };
    test('an ARM pulse leaves nothing behind: ARM later with the throttle up does not arm', () => {
        assert.deepEqual(outcomes((phase, pulse) => [[OFF, phase], [ON, pulse], [OFF, 100], [UP, 400], [ON_UP, 1000]]), [DISARMED]);
    });
    test('neither does a pulse of the throttle down', () => {
        assert.deepEqual(outcomes((phase, pulse) => [[UP, phase], [OFF, pulse], [UP, 60], [ON_UP, 1000]]), [DISARMED]);
    });
    test('a throttle twitch before ARM, or the switch off only for a moment: armed', () => {
        assert.deepEqual(outcomes((phase, pulse) => [[OFF, phase], [UP, pulse], [OFF, 40], [ON, 20]]), [ARMED]);
        assert.deepEqual(outcomes((phase, pulse) => [[OFF, phase], [ON, 1000], [OFF, pulse], [ON, 20]]), [ARMED]);
    });
    test('slipped off in flight: armed again with the throttle up, a second time 5.5 s later as well', () => {
        assert.deepEqual(outcomes((phase, pulse) => [[OFF, phase], ...FLIGHT, [UP, pulse], [ON_UP, 20]]), [ARMED]);
        assert.deepEqual(outcomes((phase, pulse) => [[OFF, phase], ...FLIGHT, [UP, pulse], [ON_UP, 5000], [UP, 500], [ON_UP, 20]]), [ARMED]);
    });
    test('throttle closed, slipped off, on for a moment, off, throttle up, on: armed inside the 5 s after the first slip', () => {
        // as INAV: 5 s from the last moment armed in flight; a short arming with the throttle down does not end them
        const slips = (rest) => outcomes((phase, pulse) => [[OFF, phase], ...FLIGHT, [ON, 1000], [OFF, 300], [ON, pulse], [OFF, 300], [UP, rest], [ON_UP, 20]]);
        assert.deepEqual(slips(300), [ARMED]);
        assert.deepEqual(slips(4000), [ARMED]);       // 4.61-4.79 s
        // ... nor start them anew
        assert.deepEqual(slips(4600), [DISARMED]);    // 5.21-5.39 s
    });
    test('the window ends with the tick 5.0-5.1 s after the slip', () => {
        // the first pass without ARM starts the delay; the 50th tick after it is 490 + j passes later (j = 0..9 passes to the
        // first tick), the tick behind that clears flown, the pass after it no longer arms: 501 + j
        for (let j = 0; j < 10; j++) {
            const at = (off) => run(PROVING, [[OFF, 20], [ON, 20], [ON_UP, 709 - j], [UP, off], [ON_UP, 1]]).ch5;
            assert.deepEqual([at(500 + j), at(501 + j)], [ARMED, DISARMED], `${j} passes to the tick`);
        }
    });
    test('throttle right after arming inside the window: a new flight, with a window of its own', () => {
        assert.deepEqual(outcomes((phase, pulse) => [[OFF, phase], ...FLIGHT, [OFF, 200], [ON, pulse], [ON_UP, 400], [UP, 300], [ON_UP, 20]]), [ARMED]);
    });
    test('never one mixer run of ARM ahead of the lock', () => {
        // the switch is read in every run, the logical switches every 10 ms only
        for (const period of [2, 4, 10, 20]) for (let lead = 0; lead < 10; lead++) {
            const sim = simulate(PROVING, { period });
            sim.hold(UP, 40 + lead);
            for (let k = 0; k < 20; k++) assert.equal(sim.step(ON_UP).ch5, DISARMED, `${period} ms, run ${k + 1}`);
            assert.equal(simulate(PROVING, { period }).step(ON_UP).ch5, DISARMED, 'power on');
        }
    });

    test('random sequences: armed at the flip exactly with the switch off and the throttle down before it', () => {
        // Rule from the inputs alone, 10 ms passes: ARM comes on at the flip when the throttle was down in the pass before
        // (switch off) and in this one, and then lasts while the switch is on. Otherwise only within 5 s of a disarm.
        let seed = 20261;
        const random = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x80000000; };
        const count = { armed: 0, held: 0 };
        for (let n = 0; n < 40; n++) {
            const sim = simulate(PROVING);
            let [on, up, before, rule, disarmed, armedBefore] = [random() < 0.3, random() < 0.3, null, false, -Infinity, false];
            for (let pass = 0, left = 0; pass < 3000; pass++, left--) {
                if (left <= 0) {
                    if (pass) { if (random() < 0.6) on = !on; else up = !up; }
                    left = 1 + Math.floor(random() * (random() < 0.5 ? 18 : 150));
                }
                const armed = sim.step(thr(on ? ON : OFF, up ? 60 : -100)).ch5 === ARMED;
                const flip = on && !(before && before.on);
                if (flip) rule = Boolean(before) && !before.up && !up;
                if (!on) assert.equal(armed, false);
                else if (rule) assert.equal(armed, true, `sequence ${n}, pass ${pass}`);
                else if (pass - disarmed > 510) assert.equal(armed, false, `sequence ${n}, pass ${pass}`);
                if (flip) count[rule ? 'armed' : 'held']++;
                if (armedBefore && !armed) disarmed = pass;
                armedBefore = armed;
                before = { on, up };
            }
        }
        assert.ok(count.armed > 200 && count.held > 200, JSON.stringify(count));
    });
});

// --- tuning modes beside ARM ----------------------------------------------------------------------------------------
describe('arm lock: tuning modes on the ARM switch', () => {
    const model = (tpl, overrides) => generateEdgetxModel({ template: TEMPLATES[tpl], stage: 'none', overrides });
    test('AUTO TUNE, AUTO LEVEL TRIM or SERVO AUTOTRIM on the other position of a 2-position switch: it arms, and says what is on until then', () => {
        for (const mode of [BOX.AUTO_TUNE, BOX.AUTO_LEVEL_TRIM, BOX.SERVO_AUTOTRIM]) {
            const r = model('horus', { SF: { 0: mode } });
            assert.deepEqual(r.findings.map((f) => [f.level, f.code]), [['warn', 'ARM_LOCK_DISARM_MODE'], ['warn', 'MODULE_NOT_SET']]);
            assert.equal(run(r.yaml, [[OFF, 20], [ON, 2]]).ch5, ARMED);
            assert.equal(run(r.yaml, [[OFF, 20], [thr(ON, 60), 50]]).ch5, DISARMED);
        }
    });
    test('on the middle of a 3-position switch, passed on the way to ARM: it arms', () => {
        // TX15: SB Down ARM
        const at = (SB) => ({ switches: { SB, SC: 'mid' }, Thr: -100 });
        const r = model('tx15', { SB: { 1: BOX.AUTO_TUNE } });
        assert.equal(run(r.yaml, [[at('up'), 20], [at('mid'), 5], [at('down'), 2]]).ch5, ARMED);
    });
    test('on another switch they still hold ARM back', () => {
        const r = model('horus', { SF: { 0: BOX.AUTO_TUNE }, SG: { 2: BOX.AUTO_TUNE } });
        assert.equal(run(r.yaml, [[sw(OFF, { SG: 'down' }), 20], [sw(ON, { SG: 'down' }), 50]]).ch5, DISARMED);
        assert.equal(run(r.yaml, [[OFF, 20], [ON, 50]]).ch5, ARMED);
    });
    test('a tuning mode in every position of a control: ARM would never pass, an error, no file', () => {
        const r = model('horus', { SG: { 0: BOX.AUTO_TUNE, 1: BOX.AUTO_LEVEL_TRIM, 2: BOX.SERVO_AUTOTRIM } });
        assert.deepEqual(r.findings.filter((f) => f.level === 'error').map((f) => f.code), ['ARM_LOCK_TUNING']);
        assert.deepEqual(model('horus', { SG: { 0: BOX.AUTO_TUNE, 1: BOX.AUTO_LEVEL_TRIM } }).findings.filter((f) => f.level === 'error'), []);
    });
});

// --- re-arm window: disarmed in flight, the switch off and on again inside 5 s arms without throttle and tuning ----
// INAV allows the same for 5 s after a disarm in flight (fc_core.c:573-594). The window is 50 ticks of 0.1 s from
// the disarm.
describe('arm lock: re-arm window after a disarm in flight', () => {
    // armed, throttle given (the timer runs), then the switch off at pass 341
    const flying = (sim) => {
        sim.hold(OFF, 20);
        sim.hold(ON, 20);
        assert.equal(sim.hold(thr(ON, 60), 300).ch5, ARMED);
        assert.equal(sim.step(thr(OFF, 60)).ch5, DISARMED);
        return sim;
    };
    test('off and on again inside 5 s with throttle up: armed', () => {
        for (const offPasses of [20, 100, 440]) {           // 0.2 s, 1 s, 4.4 s after the disarm
            const sim = flying(simulate(PROVING));
            sim.hold(thr(OFF, 60), offPasses);
            assert.equal(sim.hold(thr(ON, 60), 30).ch5, ARMED, `${offPasses} passes off`);
        }
    });

    test('also with a tuning mode on', () => {
        const sim = flying(simulate(PROVING));
        sim.hold(sw(thr(OFF, 60), { SC: 'down' }), 50);
        assert.equal(sim.hold(sw(thr(ON, 60), { SC: 'down' }), 30).ch5, ARMED);
    });

    test('after 5.5 s: the full lock again', () => {
        const sim = flying(simulate(PROVING));
        sim.hold(thr(OFF, 60), 550);
        assert.equal(sim.hold(thr(ON, 60), 50).ch5, DISARMED, 'throttle up');
        sim.hold(OFF, 20);
        assert.equal(sim.hold(ON, 30).ch5, ARMED, 'throttle down: as on the ground');
    });

    test('on the ground (no throttle given while armed): off, throttle up, on: locked', () => {
        const sim = simulate(PROVING);
        sim.hold(OFF, 20);
        sim.hold(ON, 300);                                   // armed, throttle stays down
        sim.hold(OFF, 20);
        sim.hold(thr(OFF, 60), 20);
        assert.equal(sim.hold(thr(ON, 60), 50).ch5, DISARMED);
    });

    test('power on with the switch in ARM and throttle up: never armed', () => {
        assert.equal(run(PROVING, [[thr(ON, 60), 1000]]).ch5, DISARMED);
    });

    test('the window counts from the disarm, not from the switch off a second time', () => {
        const sim = flying(simulate(PROVING));
        sim.hold(thr(OFF, 60), 20);
        sim.hold(thr(ON, 60), 30);                           // re-armed, throttle up: flying again
        sim.hold(thr(ON, 60), 600);
        assert.equal(sim.step(thr(OFF, 60)).ch5, DISARMED);  // a new disarm in flight: a new window
        sim.hold(thr(OFF, 60), 300);
        assert.equal(sim.hold(thr(ON, 60), 30).ch5, ARMED);
    });
});

describe('arm lock: the disarm position', () => {
    test('a mode on the only position without ARM: a warning, the file is still written', () => {
        // Horus SF (2-pos): Down ARM, Up BEEPER -> the lock sends SF Up while it holds ARM back, BEEPER is on then
        const r = custom('horus', 'mission', { overrides: { SF: { 0: BOX.BEEPER } } });
        const found = r.findings.filter((f) => f.code === 'ARM_LOCK_DISARM_MODE');
        assert.deepEqual(found.map((f) => f.level), ['warn']);
        assert.match(found[0].text, /SF sends its up position: BEEPER is on then/);
        assert.ok(!r.findings.some((f) => f.level === 'error'));
        assert.match(r.yaml, / {3}srcRaw: "MAX"\r\n {3}mltpx: REPL\r\n {3}weight: -100\r\n/);
    });

    test('a free position: no warning, for every template and stage', () => {
        Object.keys(TEMPLATE_RADIO_BOARDS).forEach((tpl) => ['none', 'proving', 'mission'].forEach((stage) => {
            assert.ok(!custom(tpl, stage).findings.some((f) => f.code === 'ARM_LOCK_DISARM_MODE'), `${tpl}/${stage}`);
        }));
    });
});

describe('flight timer', () => {
    test('starts with the first throttle above 10 % while armed, keeps running at idle, stops at disarm', () => {
        const sim = simulate(PROVING);
        sim.hold(OFF, 20);
        assert.equal(sim.hold(ON, 500).timer, 0, 'armed, throttle down: not counting');
        assert.equal(sim.hold(thr(ON, -85), 300).timer, 0, '7.5 % throttle: not yet');
        sim.hold(thr(ON, -70), 30);        // 15 %, 0.3 s
        const t0 = sim.hold(thr(ON, -100), 1000).timer;
        assert.ok(t0 >= 9 && t0 <= 11, `counts on at idle, ${t0}`);
        const t1 = sim.hold(OFF, 1000).timer;
        assert.ok(t1 - t0 <= 1, 'stops at disarm');
        sim.hold(ON, 500);
        assert.equal(sim.hold(ON, 500).timer, t1, 'armed again without throttle: still stopped, the time stays');
    });

    test('no throttle without the lock released: a timer that never starts', () => {
        assert.equal(run(PROVING, [[thr(ON, 50), 2000]]).timer, 0);
    });
});

describe('trims only in MANUAL', () => {
    test('Custom: flight mode 0 in MANUAL, 1 in every other mode and when RTH beats MANUAL', () => {
        const at = (switches) => run(PROVING, [[{ switches, Thr: -100 }, 3]]).fm;
        assert.equal(at({ SA: 'down' }), 0);
        assert.equal(at({ SA: 'mid' }), 1);
        assert.equal(at({ SA: 'up' }), 1);
        assert.equal(at({ SA: 'down', SD: 'down' }), 1);
        assert.equal(at({ SA: 'down', SD: 'mid' }), 0);
    });

    test('preset Pocket Flight & Navigation: MANUAL is the CH6 level of SB Down, the RTH level of CH6 beats it', () => {
        // RTH (SC Down) and LAUNCH (SD Down) are levels of CH6: RTH beats MANUAL, MANUAL beats LAUNCH
        const yaml = preset('pocket', 'flightNav').yaml;
        const at = (switches) => run(yaml, [[{ switches, Thr: -100 }, 3]]).fm;
        assert.equal(at({ SB: 'down', SC: 'mid' }), 0);
        assert.equal(at({ SB: 'down', SC: 'up' }), 0);
        assert.equal(at({ SB: 'mid', SC: 'mid' }), 1);
        assert.equal(at({ SB: 'up', SC: 'mid' }), 1);
        assert.equal(at({ SB: 'down', SC: 'down' }), 1);
        assert.equal(at({ SB: 'down', SC: 'mid', SD: 'down' }), 0);      // MANUAL beats LAUNCH: the trims stay
        assert.equal(at({ SB: 'up', SC: 'mid', SD: 'down' }), 1);        // LAUNCH (with ANGLE)
        assert.equal(at({ SB: 'down', SC: 'down', SD: 'down' }), 1);     // RTH beats both
        // the windows of the flight mode switch: MANUAL and RTH both on CH6 (source ch(5)), RTH from 1875 us = 73 %
        const ls = [...yaml.matchAll(/func: (FUNC_V\w+)\r\n {6}def: "ch\((\d+)\),(-?\d+)"/g)].map((m) => [m[1], Number(m[2]), Number(m[3])]);
        assert.deepEqual(ls, [['FUNC_VNEG', 5, -68], ['FUNC_VPOS', 5, 73]]);
    });

    test('no MANUAL in the model: no flight modes', () => {
        const noManual = generateEdgetxModel({ template: TEMPLATES.horus, stage: 'none', overrides: { SA: { 2: null } } });
        assert.ok(!/^flightModeData:/m.test(noManual.yaml), JSON.stringify(noManual.findings));
    });
});

// Hand-derived from profiles.js, stage mission: a 3-pos switch prefers Mid, a 2-pos the free end; full switches,
// push buttons (TOGGLE) and button groups none.
const MISSION_WARNINGS = {
    horus: { SB: 'mid', SC: 'mid', SD: 'mid', SE: 'mid', SF: 'up' },         // SA full, SG no mode, SH push
    tx16smk3: { SB: 'mid', SC: 'mid', SD: 'mid', SE: 'mid', SF: 'up' },      // as the Horus
    gx12: { SE: 'mid' },                                    // SE RTH Down; SC full, SF free without a mode (ARM on SA + SG), SA/SD/SG/SH push
    pocket: { SA: 'up', SC: 'mid', SD: 'up' },                              // SD LAUNCH Down; SB full, SE push
    tx15: { SB: 'mid', SD: 'mid', SE: 'up' },                               // SB ARM Down, SE MISSION CHANGE Down; SC full, SF push
    t15: { SB: 'mid', SC: 'mid', SE: 'up' },                                // SC ARM Down, SB RTH Down; SD full
    boxer: { SA: 'up', SC: 'mid', SD: 'up' },                               // as the Pocket, SF push
};

describe('switch warning', () => {
    for (const [tpl, want] of Object.entries(MISSION_WARNINGS)) {
        test(`${tpl} Custom mission: hand table`, () => {
            const text = custom(tpl, 'mission').yaml;
            const block = text.split('switchWarning:\r\n')[1].split(/\r\n(?=\S)/)[0];
            const got = {};
            for (const m of block.matchAll(/^ {3}(\S+):\r\n {6}pos: (\w+)/gm)) got[m[1]] = m[2];
            assert.deepEqual(got, want);
        });
    }
});

// --- per board (every board of TEMPLATE_RADIO_BOARDS) --------------------------------------------------------------
// Hand table from the schema files, EdgeTX v2.12.6 radio/src/storage/yaml/yaml_datastructs_<file>.cpp:
// struct_TimerData name, struct_FlightModeData trim count and name. x10 :482 / :585 / :587, gx12 :437 / :540 / :542,
// 128x64 :413 / :516 / :518, t15 6 trims, t15pro / t15h7 / tx15 / tx16smk3 8 trims, timer 8, name 10.
const LIMITS = {
    x10: [8, 6, 10], x10express: [8, 6, 10], tx16s: [8, 6, 10], gx12: [3, 6, 6], pocket: [3, 6, 6], boxer: [3, 6, 6],
    tx16smk3: [8, 8, 10], tx15: [8, 8, 10], t15: [8, 6, 10], t15pro: [8, 8, 10], t15h7: [8, 8, 10],
};
const ORDER = ['header', 'timers', 'mixData', 'limitData', 'logicalSw', 'customFn', 'flightModeData', 'switchWarning', 'gvars', 'customSwitches', 'cfsGroupOn'];
// trims of the transmitter (templates.js inventory T1..): the flight mode "Tuning" of Maiden & Tuning sets them all
const RADIO_TRIMS = { horus: 6, tx16smk3: 6, gx12: 4, pocket: 4, tx15: 4, t15: 4, boxer: 4 };

describe('basic functions per board', () => {
    test('the board table carries the hand values', () => {
        Object.entries(TEMPLATE_RADIO_BOARDS).forEach(([tpl, boards]) => boards.forEach((b) => {
            const e = EDGETX_BOARDS[modelBoard(TEMPLATES[tpl], b)];
            assert.deepEqual([e.timerNameMax, e.trimsPerFlightMode, e.flightModeNameMax], LIMITS[b], `${tpl}/${b}`);
        }));
    });

    Object.entries(TEMPLATE_RADIO_BOARDS).forEach(([tpl, boards]) => boards.forEach((board) => {
        test(`${tpl} / ${board}: every model has the four, in schema order, within the board's limits`, () => {
            const [timerMax, trims, fmMax] = LIMITS[board];
            const models = [
                ...['none', 'proving', 'mission'].map((stage) => [stage, custom(tpl, stage, { board })]),
                ...['maidenTuning', 'flightNav'].flatMap((name) => [false, 'en'].map((voice) => [`${name}${voice ? ' voice' : ''}`, preset(tpl, name, { board, voice })])),
            ];
            for (const [what, r] of models) {
                const where = `${tpl}/${board}/${what}`;
                assert.ok(!r.findings.some((f) => f.level === 'error'), `${where}: ${JSON.stringify(r.findings.filter((f) => f.level === 'error'))}`);
                const top = r.yaml.split('\r\n').filter((l) => /^\S/.test(l)).map((l) => l.replace(/:.*$/, ''));
                const at = top.map((k) => ORDER.indexOf(k));
                assert.ok(at.every((i) => i >= 0) && at.every((i, k) => k === 0 || i > at[k - 1]), `${where}: ${top}`);
                ['timers', 'logicalSw', 'flightModeData', 'switchWarning'].forEach((k) => assert.ok(top.includes(k), `${where}: ${k}`));
                // trims: the four stick trims 0-3 (Maiden & Tuning: first every trim of the radio in "Tuning"), all below
                // the board's count; names within the limits
                const tuning = what.startsWith('maidenTuning');
                const trimIdx = [...r.yaml.matchAll(/^ {9}(\d+):$/gm)].map((m) => Number(m[1]));
                const radioTrims = Array.from({ length: RADIO_TRIMS[tpl] }, (_, i) => i);
                assert.deepEqual(trimIdx, [...(tuning ? radioTrims : []), 0, 1, 2, 3], where);
                assert.ok(trimIdx.every((i) => i < trims));
                const timerName = /^timers:\r\n {3}0:\r\n(?: {6}.*\r\n)*? {6}name: "([^"]*)"/m.exec(r.yaml)[1];
                assert.ok(timerName.length <= timerMax, `${where}: timer ${timerName}`);
                const fmNames = [...r.yaml.split('flightModeData:')[1].split('switchWarning:')[0].matchAll(/ {6}name: "([^"]*)"/g)].map((m) => m[1]);
                assert.deepEqual(fmNames.slice(0, 1).concat(fmNames.length === 3 ? [fmNames[1]] : []), tuning ? ['Manual', 'Tuning'] : ['Manual']);
                assert.equal(fmNames.length, tuning ? 3 : 2);
                assert.ok(fmNames.every((n) => n.length <= fmMax), `${where}: ${fmNames}`);
                // 64 logical switches at most (x10:923 and the same on every schema)
                const ls = r.yaml.split('logicalSw:\r\n')[1].split(/\r\n(?=\S)/)[0];
                assert.ok((ls.match(/^ {3}\d+:$/gm) || []).length <= 64, where);
                // the ARM and the RTH switch always get a warning; the GX12 arms with the push buttons SA + SG
                // (Custom and presets: no position to warn of, the lock needs the pair released first) and
                // SF only where it has a mode: AUTO LEVEL TRIM Down in proving / Maiden & Tuning
                const core = { horus: ['SF', 'SD'], tx16smk3: ['SF', 'SD'], gx12: ['SE'], pocket: ['SA', 'SC'], tx15: ['SB', 'SD'], t15: ['SC', 'SB'], boxer: ['SA', 'SC'] }[tpl];
                const warned = r.yaml.split('switchWarning:\r\n')[1].split(/\r\n(?=\S)/)[0];
                core.forEach((s) => assert.match(warned, new RegExp(`^ {3}${s}:$`, 'm'), `${where}: ${s}`));
                if (tpl === 'gx12') {
                    ['SA', 'SG'].forEach((s) => assert.doesNotMatch(warned, new RegExp(`^ {3}${s}:$`, 'm'), `${where}: ${s}`));
                    assert.equal(/^ {3}SF:$/m.test(warned), what === 'proving' || what.startsWith('maidenTuning'), `${where}: SF`);
                }
            }
        });
    }));
});

// --- mutation probes on the file: every condition of the lock taken out must break one of the sequences ------------
// Logical switches of PROVING, counted by hand from the design: L1 thrLow, L2-L4 windows (SC Up, SC Down, SG Up),
// L5-L6 OR, L7 ok, L8 flown, L9 seen, L10 primed, L11 may, L12 hold, L13 armed, L14 throttle above 10 %, L15 airborne
// (delay 2), L16 ended (delay 50), L17 flying, L18-L19 MANUAL and RTH windows, L20 MANUAL does not fly.
function failedSequences(yaml) {
    const failed = [];
    const expect = (name, got, want) => { if (got !== want) failed.push(name); };
    expect('power on in ARM', run(yaml, [[ON, 300]]).ch5, DISARMED);
    expect('throttle up, then on', run(yaml, [[OFF, 20], [thr(OFF, 20), 20], [thr(ON, 20), 50]]).ch5, DISARMED);
    expect('tuning on', run(yaml, [[sw(OFF, { SC: 'down' }), 30], [sw(ON, { SC: 'down' }), 50]]).ch5, DISARMED);
    expect('normal arming', run(yaml, [[OFF, 20], [ON, 30]]).ch5, ARMED);
    const inFlight = [[OFF, 20], [ON, 20], [thr(ON, 60), 700]];     // 7 s of flight: longer than the window
    expect('re-arm inside the window', run(yaml, [...inFlight, [thr(OFF, 60), 100], [thr(ON, 60), 30]]).ch5, ARMED);
    expect('re-arm after the window', run(yaml, [...inFlight, [thr(OFF, 60), 550], [thr(ON, 60), 50]]).ch5, DISARMED);
    expect('re-arm on the ground', run(yaml, [[OFF, 20], [ON, 300], [OFF, 20], [thr(OFF, 60), 20], [thr(ON, 60), 50]]).ch5, DISARMED);
    expect('restart in flight', run(yaml, [[thr(ON, 40), 1]], { restore: [FLOWN] }).ch5, ARMED);
    expect('throttle twitch', run(yaml, [[OFF, 20], [thr(OFF, 60), 5], [OFF, 2], [ON, 2]]).ch5, ARMED);
    // landed, then armed by the lock for 6 s on the ground: off, throttle up, on
    expect('armed on the ground after a flight', run(yaml, [...inFlight, [OFF, 47], [ON, 600], [thr(OFF, 60), 30], [thr(ON, 60), 50]]).ch5, DISARMED);
    // throttle closed, off, on by the lock, off, throttle up, on
    expect('second slip', run(yaml, [...inFlight, [ON, 50], [OFF, 30], [ON, 30], [OFF, 30], [thr(OFF, 60), 30], [thr(ON, 60), 2]]).ch5, ARMED);
    // the throttle around the end of the window, a slip 0.4 s later
    const phases = Array.from({ length: 30 }, (_, k) => run(yaml, [...inFlight, [OFF, 20], [ON, 465 + k], [thr(ON, 60), 40], [thr(OFF, 60), 30], [thr(ON, 60), 2]]).ch5);
    expect('slip in the flight after', phases.every((v) => v === ARMED), true);
    // "armed" as the timer reads it: timer switch = AND(flown, armed)
    const def = (n) => new RegExp(`^ {3}${n - 1}:\\r\\n {6}func: \\w+\\r\\n {6}def: "([^"]*)"`, 'm').exec(yaml)[1];
    const flying = Number(/^ {6}swtch: "L(\d+)"\r\n {6}mode: ON/m.exec(yaml)[1]);
    const armed = Number(def(flying).split(',')[1].replace('L', ''));
    const sim = simulate(yaml);
    sim.hold(OFF, 20);
    expect('armed on with the switch', sim.hold(ON, 20).ls[armed - 1], true);
    expect('armed off with the switch', sim.step(OFF).ls[armed - 1], false);
    return failed;
}

describe('arm lock: mutation probes', () => {
    test('the generated lock passes every sequence', () => assert.deepEqual(failedSequences(PROVING), []));
    const once = (from, to) => {
        assert.equal(PROVING.split(from).length, 2, from);
        return PROVING.replace(from, to);
    };
    // [mutated file, the sequences that must fail]
    const [INSIDE, AFTER, GROUND, RESTART, TWITCH, LANDED, SECOND, NEXT] = ['re-arm inside the window', 're-arm after the window', 're-arm on the ground',
        'restart in flight', 'throttle twitch', 'armed on the ground after a flight', 'second slip', 'slip in the flight after'];
    const LOCKED = ['power on in ARM', 'throttle up, then on', 'tuning on', AFTER, GROUND, LANDED];
    const MUTANTS = {
        'primed without the switch off': [once('def: "!SF2,L10"', 'def: "ON,L10"'), ['power on in ARM']],
        'primed without its memory': [once('def: "!SF2,L10"', 'def: "!SF2,!ON"'), ['normal arming', INSIDE, TWITCH, SECOND, NEXT, 'armed on with the switch']],
        'ok without throttle down': [once('def: "L1,!L6"', 'def: "ON,!L6"'), ['throttle up, then on', AFTER, GROUND, LANDED]],
        'ok without the tuning modes': [once('def: "L1,!L6"', 'def: "L1,ON"'), ['tuning on']],
        'primed never reset': [once('def: "L9,L7"', 'def: "L9,ON"'), ['throttle up, then on', 'tuning on', AFTER, GROUND, LANDED]],
        'armed without primed or the window': [once('def: "L11,L13"', 'def: "ON,L13"'), LOCKED],
        'armed without the switch': [once('def: "L12,SF2"', 'def: "L12,ON"'), ['throttle up, then on', 'tuning on', AFTER, GROUND, LANDED, 'armed off with the switch']],
        'no disarm line on CH5': [once('   swtch: "SF2"\r\n', '   swtch: "!ON"\r\n'), LOCKED],
        'window: never closes': [once('delay: 50', 'delay: 250'), [AFTER, LANDED]],
        'window: 6 s': [once('delay: 50', 'delay: 60'), [AFTER]],
        'window: runs on while armed on the ground': [once('def: "!L13,L10"', 'def: "!L13,!L13"'), [LANDED]],
        'window: only from primed': [once('def: "!L13,L10"', 'def: "L10,L10"'), [AFTER]],
        'window: no delay of the throttle': [once('\r\n      delay: 2', ''), [NEXT]],
        'window: not used by armed': [once('def: "L10,L8"', 'def: "L10,L10"'), [INSIDE, RESTART, SECOND, NEXT]],
        'flight mode on a negated switch': [once('swtch: "L20"', 'swtch: "!L18"'), [RESTART]],
    };
    for (const [name, [yaml, fails]] of Object.entries(MUTANTS)) {
        test(`mutant: ${name}`, () => assert.deepEqual(failedSequences(yaml), fails));
    }
});
