#!/usr/bin/env node
/**
 * The four basic functions of every wizard model (js/radioSetup/edgetxBasics.js): arm lock, trims only in MANUAL,
 * flight timer, switch warning, in both generators (Custom: edgetxModel.js, presets: presets.js).
 * Time behaviour runs in tests/helpers/basics.mjs simulate(), a replica of the EdgeTX rules written from EdgeTX
 * v2.12.6 radio/src/switches.cpp (logical switches every 10 ms in number order, STICKY memory only in the 100 ms
 * tick from the results of the last pass, power on with every memory 0) and mixer.cpp, not from the generator.
 * Expected values by hand: CH5 = SF (2-pos) x 100 % -> Up -1024, Down +1024; the lock line sends -100 % = -1024.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES, BOX, generateEdgetxModel, generatePresetModel, EDGETX_BOARDS, modelBoard } from '../js/radioSetup/index.js';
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
// numbers of its STICKY switches (primed, latch, flying, rescue), read from the file
const STICKIES = (() => {
    const lines = PROVING.split('\r\n');
    const out = [];
    lines.forEach((l, i) => { if (l === '      func: FUNC_STICKY') out.push(Number(lines[i - 1].trim().replace(':', '')) + 1); });
    assert.equal(out.length, 4);
    return out;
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

    test('switch off with throttle down, then on: armed after at most two ticks, and stays', () => {
        const sim = simulate(PROVING);
        sim.hold(OFF, 20);
        assert.equal(sim.step(ON).ch5, DISARMED, 'the first pass in ARM still blocks');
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

    test('limit: off for less than one tick (100 ms) in flight is not seen by the memories', () => {
        // CH5 sends the disarm value for exactly those passes, then ARM again: the lock acts like the plain switch
        const sim = simulate(PROVING);
        sim.hold(OFF, 20);
        sim.hold(ON, 20);
        sim.hold(thr(ON, 60), 300);       // pass 340, next tick at pass 350
        assert.equal(sim.hold(thr(OFF, 60), 5).ch5, DISARMED);
        assert.equal(sim.step(thr(ON, 60)).ch5, ARMED);
    });

    test('a switch blip off-on shorter than one tick is not seen; one tick off with throttle down re-arms', () => {
        // the documented limit: the memories change only every 100 ms
        const sim = simulate(PROVING);
        sim.hold(sw(ON, {}), 50);
        sim.hold(OFF, 5);                 // 50 ms off, no tick in between (passes 51-55)
        assert.equal(sim.hold(ON, 50).ch5, DISARMED);
        sim.hold(OFF, 20);
        assert.equal(sim.hold(ON, 30).ch5, ARMED);
    });

    test('unexpected shutdown in the air: the restored memories keep the model armed; off at restart releases nothing', () => {
        // the four STICKY of the file are primed, latch, flying and rescue (in this order); after a shutdown in flight
        // the radio restores latch and flying as set (primed was reset by the throttle)
        const restore = STICKIES.slice(1, 3);
        assert.equal(run(PROVING, [[thr(ON, 40), 1]], { restore }).ch5, ARMED, 'the first pass already');
        assert.equal(run(PROVING, [[thr(ON, 40), 500]], { restore }).ch5, ARMED);
        // restarted with the switch off: flying without armed opens the re-arm window from power on
        assert.equal(run(PROVING, [[thr(OFF, 40), 20], [thr(ON, 40), 50]], { restore }).ch5, ARMED, 'inside 5 s');
        assert.equal(run(PROVING, [[thr(OFF, 40), 560], [thr(ON, 40), 50]], { restore }).ch5, DISARMED, 'after 5.6 s');
    });

    test('a restored flight memory alone never arms a switch that is in ARM at power on', () => {
        assert.equal(run(PROVING, [[thr(ON, 40), 600]], { restore: [STICKIES[2]] }).ch5, DISARMED);
    });
});

// --- re-arm window: disarmed in flight, the switch off and on again inside 5 s arms without throttle and tuning ----
// INAV allows the same for 5 s after a disarm in flight (fc_core.c:573-594). The window is 50 ticks of 0.1 s from
// the disarm; ARM again needs the switch on after the tick that saw it off.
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
        sim.hold(thr(ON, -70), 20);        // 15 %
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
                ...['maidenTuning', 'flightNav'].flatMap((name) => [false, true].map((voice) => [`${name}${voice ? ' voice' : ''}`, preset(tpl, name, { board, voice })])),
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
                // leaves SF free: RTH only
                const core = { horus: ['SF', 'SD'], tx16smk3: ['SF', 'SD'], gx12: ['SE'], pocket: ['SA', 'SC'], tx15: ['SB', 'SD'], t15: ['SC', 'SB'], boxer: ['SA', 'SC'] }[tpl];
                const warned = r.yaml.split('switchWarning:\r\n')[1].split(/\r\n(?=\S)/)[0];
                core.forEach((s) => assert.match(warned, new RegExp(`^ {3}${s}:$`, 'm'), `${where}: ${s}`));
                if (tpl === 'gx12') ['SF', 'SA', 'SG'].forEach((s) => assert.doesNotMatch(warned, new RegExp(`^ {3}${s}:$`, 'm'), `${where}: ${s}`));
            }
        });
    }));
});

// --- mutation probes on the file: every condition of the lock taken out must break one of the sequences ------------
// Logical switches of PROVING, counted by hand from the design: L1 thrLow, L2-L4 windows (SC Up, SC Down, SG Up),
// L5-L6 OR, L7 ok, L8 ready, L9 primed, L10 primed or rescue, L11 go, L12 latch, L13 armed, L14 block, L15 throttle
// above 10 %, L16 AND, L17 flying, L18 fell (duration 50), L19 quick, L20 rescue.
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
    expect('restored flight memory, switch in ARM', run(yaml, [[thr(ON, 40), 600]], { restore: [STICKIES[2]] }).ch5, DISARMED);
    // "armed" as the timer reads it: timer switch = STICKY(AND(armed, throttle), !armed)
    const def = (n) => new RegExp(`^ {3}${n - 1}:\\r\\n {6}func: \\w+\\r\\n {6}def: "([^"]*)"`, 'm').exec(yaml)[1];
    const flying = Number(/^ {6}swtch: "L(\d+)"\r\n {6}mode: ON/m.exec(yaml)[1]);
    const armed = Number(def(flying).split(',')[1].replace('!L', ''));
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
    // [mutated file, the sequences that must fail]. Without the duration the window does not close: rescue was set
    // by quick and then watches !fell, which is already on, so its shared edge bit sees no rise (switches.cpp:1059-1083).
    const [INSIDE, AFTER, GROUND, RESTORED] = ['re-arm inside the window', 're-arm after the window', 're-arm on the ground', 'restored flight memory, switch in ARM'];
    const LOCKED = ['power on in ARM', 'throttle up, then on', 'tuning on', AFTER, GROUND, RESTORED];
    const MUTANTS = {
        'ready without the switch off': [once('def: "!SF2,L7"', 'def: "ON,L7"'), ['power on in ARM']],
        'ok without throttle down': [once('def: "L1,!L6"', 'def: "ON,!L6"'), ['throttle up, then on', AFTER, GROUND]],
        'ok without the tuning modes': [once('def: "L1,!L6"', 'def: "L1,ON"'), ['tuning on']],
        'go without primed or rescue': [once('def: "SF2,L10"', 'def: "SF2,ON"'), LOCKED],
        'primed never reset': [once('def: "L8,!L7"', 'def: "L8,!ON"'), ['throttle up, then on', AFTER, GROUND]],
        'latch never reset': [once('def: "L11,!SF2"', 'def: "L11,!ON"'), [AFTER, GROUND]],
        'armed without the switch': [once('def: "L12,SF2"', 'def: "L12,ON"'), ['armed off with the switch']],
        'no block line on CH5': [once('   swtch: "L14"\r\n', '   swtch: "!ON"\r\n'), LOCKED],
        'window: no duration': [once('\r\n      duration: 50', ''), [AFTER]],
        'window: 10 s': [once('duration: 50', 'duration: 100'), [AFTER]],
        'window: fell without the disarm': [once('def: "L17,!L13"', 'def: "L17,ON"'), [INSIDE]],
        'window: quick without the switch off': [once('def: "!SF2,L18"', 'def: "ON,L18"'), [RESTORED]],
        'window: rescue never reset': [once('def: "L19,!L18"', 'def: "L19,!ON"'), [AFTER]],
        'window: not used by go': [once('def: "L9,L20"', 'def: "L9,L9"'), [INSIDE]],
    };
    for (const [name, [yaml, fails]] of Object.entries(MUTANTS)) {
        test(`mutant: ${name}`, () => assert.deepEqual(failedSequences(yaml), fails));
    }
});
