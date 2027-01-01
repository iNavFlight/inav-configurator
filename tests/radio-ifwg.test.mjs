#!/usr/bin/env node
/**
 * The presets like the IFWG models: the button chain with the INAV stick commands, the in-flight tuning and the
 * OSD layouts on S1, run in the time replica of tests/helpers/basics.mjs (written from EdgeTX v2.12.6, not from the
 * generator). Expected values by hand: hold windows of the button chain (presets.js PRESET_BUTTONS), channel values from the level weights
 * (-100 / -44 / -15 / 15 / 44 / 100 % of 1024), stick commands from INAV's stick table.
 *
 * Safety first: no stick command ever while armed, with the ARM switch on, with the throttle not down, in the re-arm
 * window after a disarm in flight, or when INAV can arm from the throttle; each of these conditions has a probe that
 * removes it from the file and must turn the check red.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATES, generatePresetModel, armingOf, chainCommandsAllowed } from '../js/radioSetup/index.js';
import { presetModel } from '../js/radioWizardKnobs.js';
import { simulate } from './helpers/basics.mjs';

const ALLOWED = { airplane: true, motorStop: true, autoArm: false };
const gen = (tpl, preset, extra = {}) => generatePresetModel({ template: TEMPLATES[tpl], preset, arming: ALLOWED, ...extra });
const ALL = Object.keys(TEMPLATES);
const PRESETS = ['maidenTuning', 'flightNav'];

// By hand: the button of the chain, the knob source of S1 and the ARM switch with its positions per transmitter
const BUTTON = { horus: 'SH', gx12: 'SH', pocket: 'SE', tx16smk3: 'SH', tx15: 'SF', t15: 'SF', boxer: 'SF' };
const S1 = { horus: 'P1', gx12: 'SL1', pocket: 'P1', tx16smk3: 'P1', tx15: 'P1', t15: 'P1', boxer: 'P1' };
// [switch, off, on]: horus SF 2-pos, Pocket SA 2-pos, TX15 SB Down, T15 SC Down, Boxer SA 2-pos. The GX12 presets arm
// with the push buttons SA + SG pressed together (ARM_PAIR): armOn() holds both, the state is a toggle.
const ARM_PAIR = { gx12: ['SA', 'SG'] };
const ARM_SWITCH = {
    horus: ['SF', 'up', 'down'], gx12: ['SA', 'up', 'down'], pocket: ['SA', 'up', 'down'], tx16smk3: ['SF', 'up', 'down'],
    tx15: ['SB', 'up', 'down'], t15: ['SC', 'up', 'down'], boxer: ['SA', 'up', 'down'],
};
// The MANUAL position of the mode switch (core STAB: ANGLE, ACRO, MANUAL; profiles.js)
const MANUAL = { horus: ['SA', 'down'], gx12: ['SB', 'down'], pocket: ['SB', 'down'], tx16smk3: ['SA', 'down'], tx15: ['SA', 'down'], t15: ['SA', 'down'], boxer: ['SB', 'down'] };

// INAV stick commands by AETR channel (rcmap default): A roll, E pitch, T throttle, R yaw, in % (fc/rc_controls.c)
const OSD_MENU = { 0: 0, 1: 100, 2: 0, 3: -100 };        // THR_CE + YAW_LO + PIT_HI
const SAVE = { 0: 100, 1: -100, 2: -100, 3: -100 };     // THR_LO + YAW_LO + PIT_LO + ROL_HI
const LOAD_WP = { 0: 100, 1: 100, 2: -100, 3: 0 };      // THR_LO + YAW_CE + PIT_HI + ROL_HI

const PASSES_PER_S = 100;

// 3-position switches at mid, the others up (the tuning modes off), the ARM switch off, throttle down, S1 on its
// default step
function base(tpl) {
    const switches = Object.fromEntries(TEMPLATES[tpl].inventory.filter((e) => /^S[A-Z]$/.test(e.name)).map((e) => [e.name, e.type === '3pos' ? 'mid' : 'up']));
    const [arm, off] = ARM_SWITCH[tpl];
    return { switches: { ...switches, [arm]: off, [BUTTON[tpl]]: 'up' }, Thr: -100 };
}
const withSw = (env, sw) => ({ ...env, switches: { ...env.switches, ...sw } });
const pressed = (tpl, env) => withSw(env, { [BUTTON[tpl]]: 'down' });
const armOn = (tpl, env) => withSw(env, ARM_PAIR[tpl] ? Object.fromEntries(ARM_PAIR[tpl].map((sw) => [sw, 'down'])) : { [ARM_SWITCH[tpl][0]]: ARM_SWITCH[tpl][2] });
// Steps from "armed, ARM held" to disarmed in env for n passes: the switch off; the pair released, pressed again, released
const disarm = (tpl, env, n) => (ARM_PAIR[tpl] ? [[env, 20], [armOn(tpl, env), 20], [env, n]] : [[env, n]]);
const knob = (tpl, env, percent) => ({ ...env, knobs: { ...(env.knobs || {}), [S1[tpl]]: percent } });

// Runs [env, passes] steps; collects every override seen ({ value: { channel: % }, passes in a row }) and every sound
function run(sim, steps) {
    const overrides = [];
    const sounds = [];
    let last = null;
    let before = '{}';
    for (const [env, n] of steps) {
        for (let i = 0; i < n; i++) {
            last = sim.step(env);
            sounds.push(...last.sounds);
            const key = JSON.stringify(last.overrides);
            if (key !== '{}' && key === before) overrides[overrides.length - 1].passes++;
            else if (key !== '{}') overrides.push({ value: last.overrides, passes: 1 });
            before = key;
        }
    }
    return { overrides, sounds, last };
}
const fresh = (yaml) => simulate(yaml);

// One press of `seconds`, disarmed and safe, then 2 s to see what follows
function press(tpl, yaml, seconds, env = base(tpl), before = [[base(tpl), 30]]) {
    const sim = fresh(yaml);
    run(sim, before);
    return run(sim, [[pressed(tpl, env), Math.round(seconds * PASSES_PER_S)], [env, 200]]);
}

describe('the button chain: what each hold time does, on release', () => {
    for (const tpl of ALL) {
        for (const preset of PRESETS) {
            test(`${tpl} ${preset}`, () => {
                const { yaml, chain } = gen(tpl, preset);
                assert.deepEqual(chain, { button: BUTTON[tpl], commands: true });
                // under 1.5 s: Timer 1 reset only (below), no tone, no stick command
                assert.deepEqual(press(tpl, yaml, 1.0), press(tpl, yaml, 1.0));
                const short = press(tpl, yaml, 1.3);
                assert.deepEqual([short.overrides, short.sounds], [[], []]);
                // 1.5-3.0 s: tone at 1.5 s, OSD menu for 0.5 s
                const menu = press(tpl, yaml, 2.0);
                assert.deepEqual([menu.overrides, menu.sounds], [[{ value: OSD_MENU, passes: 50 }], ['Bp1']]);
                const menuLate = press(tpl, yaml, 2.8);
                assert.deepEqual([menuLate.overrides, menuLate.sounds], [[{ value: OSD_MENU, passes: 50 }], ['Bp1']]);
                // 3.0-4.5 s: second tone, save for 1 s
                const save = press(tpl, yaml, 3.5);
                assert.deepEqual([save.overrides, save.sounds], [[{ value: SAVE, passes: 100 }], ['Bp1', 'Bp2']]);
                // 4.5-6.0 s: third tone, load the waypoints for 1 s
                const wp = press(tpl, yaml, 5.2);
                assert.deepEqual([wp.overrides, wp.sounds], [[{ value: LOAD_WP, passes: 100 }], ['Bp1', 'Bp2', 'Bp3']]);
                // longer: the end tone, nothing on release
                const long = press(tpl, yaml, 6.5);
                assert.deepEqual([long.overrides, long.sounds], [[], ['Bp1', 'Bp2', 'Bp3', 'Wrn1']]);
                // the stick values the radio sends meanwhile: the override replaces the sticks (out), not the mixer (ch)
                const sim = fresh(yaml);
                run(sim, [[base(tpl), 30], [pressed(tpl, base(tpl)), 200]]);
                const during = run(sim, [[base(tpl), 20]]).last;
                assert.deepEqual([during.out[0], during.out[1], during.out[2], during.out[3]], [0, 1024, 0, -1024]);
                assert.equal(during.ch[2], -1024);
            });
        }
    }

    test('a short press resets Timer 1 (horus)', () => {
        const tpl = 'horus';
        const { yaml } = gen(tpl, 'flightNav');
        const sim = fresh(yaml);
        // arm, fly 3 s, disarm on the ground, wait out the re-arm window: the timer holds its time
        run(sim, [[base(tpl), 20], [armOn(tpl, base(tpl)), 20], [{ ...armOn(tpl, base(tpl)), Thr: 0 }, 300], [armOn(tpl, base(tpl)), 20], [base(tpl), 600]]);
        const flown = run(sim, [[base(tpl), 1]]).last.timer;
        assert.ok(flown >= 2, `timer ${flown}`);
        assert.equal(run(sim, [[pressed(tpl, base(tpl)), 100], [base(tpl), 20]]).last.timer, 0);
    });
});

describe('never a stick command when it is not safe', () => {
    // [name, steps before the press, env during the press and after]
    const unsafe = (tpl) => {
        const b = base(tpl);
        const on = armOn(tpl, b);
        return [
            ['armed', [[b, 20], [on, 30]], on],
            ['armed, throttle up', [[b, 20], [on, 30]], { ...on, Thr: 0 }],
            ['ARM switch on, not armed (switched on with the throttle up)', [[{ ...b, Thr: 0 }, 20], [{ ...on, Thr: 0 }, 30]], on],
            ['throttle not down', [[b, 30]], { ...b, Thr: -90 }],
            // disarmed in flight: the re-arm window of 5 s
            ['re-arm window', [[b, 20], [on, 20], [{ ...on, Thr: 0 }, 300], [b, 10]], b],
        ];
    };
    for (const tpl of ALL) {
        for (const preset of PRESETS) {
            test(`${tpl} ${preset}`, () => {
                const { yaml } = gen(tpl, preset);
                for (const [name, before, env] of unsafe(tpl)) {
                    // the re-arm window is 5 s from the disarm: a press of 5.2 s ends after it, rightly with its command
                    for (const seconds of name === 're-arm window' ? [2.0, 3.5] : [2.0, 3.5, 5.2]) {
                        const sim = fresh(yaml);
                        const pre = run(sim, before);
                        if (name.startsWith('armed')) assert.equal(pre.last.ch5, 1024, `${name}: armed`);
                        if (name.startsWith('ARM switch')) assert.notEqual(pre.last.ch5, 1024, `${name}: not armed`);
                        const r = run(sim, [[pressed(tpl, env), Math.round(seconds * PASSES_PER_S)], [env, 200]]);
                        assert.deepEqual(r.overrides, [], `${name}, ${seconds} s`);
                    }
                }
                // positive control: after the re-arm window the same press works
                const sim = fresh(yaml);
                const b = base(tpl);
                run(sim, [[b, 20], [armOn(tpl, b), 20], [{ ...armOn(tpl, b), Thr: 0 }, 300], ...disarm(tpl, b, 600)]);
                assert.deepEqual(run(sim, [[pressed(tpl, b), 200], [b, 200]]).overrides, [{ value: OSD_MENU, passes: 50 }]);
            });
        }
    }

    test('armed while the button is held: nothing on release (horus)', () => {
        const tpl = 'horus';
        const b = base(tpl);
        const sim = fresh(gen(tpl, 'flightNav').yaml);
        run(sim, [[b, 30]]);
        const r = run(sim, [[pressed(tpl, b), 100], [pressed(tpl, armOn(tpl, b)), 100], [armOn(tpl, b), 200]]);
        assert.equal(r.last.ch5, 1024);
        assert.deepEqual(r.overrides, []);
    });

    test('a command running ends in the very pass the ARM switch goes on, or the throttle leaves the bottom', () => {
        for (const tpl of ALL) {
            const b = base(tpl);
            for (const leave of [armOn(tpl, b), { ...b, Thr: -50 }]) {
                const sim = fresh(gen(tpl, 'flightNav').yaml);
                run(sim, [[b, 30], [pressed(tpl, b), 350], [b, 20]]);          // save is running (1 s)
                const r = sim.step(leave);
                assert.deepEqual(r.overrides, {}, tpl);
                assert.deepEqual(run(sim, [[leave, 150]]).overrides, [], tpl);
            }
        }
    });

    test('fixed-wing auto arm, or not read: no stick command in the file at all, the timer reset stays', () => {
        for (const tpl of ALL) {
            for (const arming of [null, { airplane: true, motorStop: true, autoArm: true }]) {
                const r = generatePresetModel({ template: TEMPLATES[tpl], preset: 'flightNav', arming });
                assert.doesNotMatch(r.yaml, /OVERRIDE_CHANNEL|"Bp[123],/, tpl);
                assert.match(r.yaml, /func: RESET\r\n {6}def: "Tmr1,1"/, tpl);
                assert.deepEqual(r.chain, { button: BUTTON[tpl], commands: false });
                assert.equal(r.findings.filter((f) => f.code === (arming ? 'CHAIN_AUTO_ARM' : 'CHAIN_ARMING_UNREAD')).length, 1, tpl);
                assert.deepEqual(press(tpl, r.yaml, 3.5).overrides, []);
            }
        }
        // the settings of the FC: auto arm counts whatever the active mixer profile says (the other may be an airplane)
        assert.equal(armingOf({ platform: 'AIRPLANE', motorStop: 1, autoArm: 0 }).autoArm, false);
        assert.deepEqual(armingOf({ platform: 'MULTIROTOR', motorStop: 0, autoArm: 1 }), { airplane: true, motorStop: true, autoArm: true });
        assert.deepEqual(armingOf({ platform: 'AIRPLANE', motorStop: 0, autoArm: 0 }), { airplane: true, motorStop: false, autoArm: false });
        assert.equal(armingOf({ platform: null, motorStop: 1, autoArm: 0 }), null);
        assert.equal(armingOf({ platform: 'AIRPLANE', motorStop: 1, autoArm: null }), null);
        assert.equal(chainCommandsAllowed(armingOf({ platform: 'MULTIROTOR', motorStop: 0, autoArm: 1 })).allowed, false);
        assert.equal(chainCommandsAllowed(armingOf({ platform: 'AIRPLANE', motorStop: 1, autoArm: 0 })).allowed, true);
        assert.equal(chainCommandsAllowed(null).allowed, false);
    });
});

describe('mutation probes: each safety condition of the chain is load-bearing', () => {
    // The condition lines of the chain in the file: offDown AND(!ARM, thrLow) andsw !armed, safe AND(offDown, !fell)
    const tpl = 'horus';
    const { yaml } = gen(tpl, 'flightNav');
    const lines = yaml.split('\r\n');
    const lsDef = (number) => {
        const at = lines.indexOf(`   ${number - 1}:`, lines.indexOf('logicalSw:'));
        return { def: lines[at + 2], andsw: lines[at + 3] };
    };
    const safeNumber = Number(/swtch: "L(\d+)"\r\n {6}func: RESET/.exec(yaml) && /def: "SH2,0,15"\r\n {6}andsw: "L(\d+)"/.exec(yaml)[1]);
    const safeDef = /^ {6}def: "L(\d+),!L(\d+)"$/.exec(lsDef(safeNumber).def);
    const offDown = Number(safeDef[1]);
    const fell = safeDef[2];
    const offDownDef = /^ {6}def: "!(S[A-Z]2),L(\d+)"$/.exec(lsDef(offDown).def);
    const replaceLs = (number, from, to) => {
        const at = lines.indexOf(`   ${number - 1}:`, lines.indexOf('logicalSw:'));
        const copy = lines.slice();
        for (let i = at + 1; i < at + 6; i++) if (copy[i] === from) { copy[i] = to; return copy.join('\r\n'); }
        throw new Error(`probe: ${from} not in L${number}`);
    };
    // The checks of the describe above, as one verdict: [] = safe
    const violations = (model) => {
        const b = base(tpl);
        const on = armOn(tpl, b);
        const found = [];
        const cases = [
            ['armed', [[b, 20], [on, 30]], on],
            ['ARM switch on', [[{ ...b, Thr: 0 }, 20], [{ ...on, Thr: 0 }, 30]], on],
            ['throttle', [[b, 30]], { ...b, Thr: -90 }],
            ['re-arm window', [[b, 20], [on, 20], [{ ...on, Thr: 0 }, 300], [b, 10]], b],
        ];
        for (const [name, before, env] of cases) {
            const sim = fresh(model);
            run(sim, before);
            if (run(sim, [[pressed(tpl, env), 200], [env, 200]]).overrides.length) found.push(name);
        }
        return found;
    };

    test('the file as generated: safe', () => {
        assert.ok(offDownDef, lsDef(offDown).def);
        assert.deepEqual(violations(yaml), []);
    });
    test('without the ARM switch condition: red', () => {
        const mutant = replaceLs(offDown, lsDef(offDown).def, `      def: "ON,L${offDownDef[2]}"`);
        assert.ok(violations(mutant).includes('ARM switch on'));
    });
    test('without throttle down: red', () => {
        const mutant = replaceLs(offDown, lsDef(offDown).def, `      def: "!${offDownDef[1]},ON"`);
        assert.ok(violations(mutant).includes('throttle'));
    });
    test('without the re-arm window: red', () => {
        const mutant = replaceLs(safeNumber, lsDef(safeNumber).def, `      def: "L${offDown},ON"`);
        assert.deepEqual(violations(mutant), ['re-arm window']);
    });
    test('without "not armed": still safe, the ARM switch condition covers it (armed needs the switch on)', () => {
        const mutant = replaceLs(offDown, lsDef(offDown).andsw, '      andsw: "ON"');
        assert.notEqual(mutant, yaml);
        assert.deepEqual(violations(mutant), []);
        assert.match(fell, /^\d+$/);
    });
    test('without the auto-arm check: the file would have stick commands', () => {
        // what the generator writes when the check lets it through, against what it writes with it
        assert.match(gen(tpl, 'flightNav').yaml, /OVERRIDE_CHANNEL/);
        assert.doesNotMatch(generatePresetModel({ template: TEMPLATES[tpl], preset: 'flightNav', arming: { airplane: true, motorStop: true, autoArm: true } }).yaml, /OVERRIDE_CHANNEL/);
    });
});

describe('MULTI FUNCTION only while armed', () => {
    // FUNC channel and the value of its MULTI FUNCTION level, by hand from the level weights: horus / tx16smk3 level 4 of
    // 6 (MF alone, SB at Mid: 15 % of 1024), the GX12 family the same on CH7 (level 4 of 6, MF alone with
    // the navigation switch not Up), Pocket / Boxer level 2 of 2 (100 %)
    const FUNC = {
        'horus flightNav': [7, 153.6], 'gx12 flightNav': [7, 153.6], 'pocket flightNav': [7, 1024], 'tx16smk3 flightNav': [7, 153.6],
        'tx15 flightNav': [7, 153.6], 't15 flightNav': [7, 153.6], 'boxer flightNav': [7, 1024],
        'pocket maidenTuning': [7, 1024], 'boxer maidenTuning': [7, 1024],
    };
    for (const [key, [channel, multi]] of Object.entries(FUNC)) {
        test(key, () => {
            const [tpl, preset] = key.split(' ');
            const b = base(tpl);
            const disarmed = run(fresh(gen(tpl, preset).yaml), [[b, 30], [pressed(tpl, b), 30]]).last;
            assert.notEqual(disarmed.ch[channel - 1], multi);
            const sim = fresh(gen(tpl, preset).yaml);
            const armed = run(sim, [[b, 20], [armOn(tpl, b), 30], [pressed(tpl, armOn(tpl, b)), 30]]).last;
            assert.equal(armed.ch5, 1024);
            assert.equal(armed.ch[channel - 1], multi);
            assert.notEqual(run(sim, [[armOn(tpl, b), 30]]).last.ch[channel - 1], multi);
        });
    }
});

describe('in-flight tuning (Maiden & Tuning)', () => {
    // Adj P: none + 5 parameters, Adj V: -100 / 0 / 100 %
    const ADJP = [-1024, -450.56, -153.6, 153.6, 450.56, 1024];
    const tap = (tpl, env, trim) => [[{ ...env, trims: { [trim]: true } }, 20], [env, 20]];
    for (const tpl of ALL) {
        test(tpl, () => {
            const r = gen(tpl, 'maidenTuning');
            assert.deepEqual(r.tuning, { selectChannel: 9, valueChannel: 10 });
            const b = base(tpl);
            const top = knob(tpl, b, 100);
            const sim = fresh(r.yaml);
            // below the top: no tuning mode, the trim buttons choose nothing
            let s = run(sim, [[b, 30], ...tap(tpl, b, 'TrimThrUp')]).last;
            assert.deepEqual([s.fm, s.gv[0], s.ch[8], s.ch[9]], [2, 0, ADJP[0], 0]);
            // at the top: flight mode "Tuning", each tap one parameter on, up to five
            s = run(sim, [[top, 30]]).last;
            assert.equal(s.fm, 1);
            for (let k = 1; k <= 5; k++) {
                s = run(sim, tap(tpl, top, 'TrimThrUp')).last;
                assert.deepEqual([s.gv[0], s.ch[8]], [k, ADJP[k]], `level ${k}`);
            }
            s = run(sim, tap(tpl, top, 'TrimThrUp')).last;
            assert.deepEqual([s.gv[0], s.ch[8]], [5, ADJP[5]], 'no further than five');
            s = run(sim, tap(tpl, top, 'TrimThrDown')).last;
            assert.deepEqual([s.gv[0], s.ch[8]], [4, ADJP[4]]);
            // Adj V while the rudder trim is held
            assert.equal(run(sim, [[{ ...top, trims: { TrimRudRight: true } }, 20]]).last.ch[9], 1024);
            assert.equal(run(sim, [[{ ...top, trims: { TrimRudLeft: true } }, 20]]).last.ch[9], -1024);
            assert.equal(run(sim, [[top, 20]]).last.ch[9], 0);
            // leaving the top: back to none at once
            s = run(sim, [[knob(tpl, b, 40), 2]]).last;
            assert.deepEqual([s.gv[0], s.ch[8]], [0, ADJP[0]]);
            assert.equal(run(sim, [[{ ...knob(tpl, b, 40), trims: { TrimRudRight: true } }, 20]]).last.ch[9], 0);
            // also armed
            const armed = armOn(tpl, top);
            const flying = fresh(r.yaml);
            s = run(flying, [[b, 20], [armOn(tpl, b), 30], [armed, 20], ...tap(tpl, armed, 'TrimThrUp')]).last;
            assert.deepEqual([s.ch5, s.fm, s.gv[0], s.ch[8]], [1024, 1, 1, ADJP[1]]);
        });
        test(`${tpl}: no tuning in MANUAL (the trims of the surfaces stay)`, () => {
            const r = gen(tpl, 'maidenTuning');
            const [sw, pos] = MANUAL[tpl];
            const manualTop = withSw(knob(tpl, base(tpl), 100), { [sw]: pos });
            const s = run(fresh(r.yaml), [[manualTop, 30], ...tap(tpl, manualTop, 'TrimThrUp'), [{ ...manualTop, trims: { TrimRudRight: true } }, 20]]).last;
            assert.deepEqual([s.fm, s.gv[0], s.ch[8], s.ch[9]], [0, 0, ADJP[0], 0]);
        });
    }

    test('a parameter chosen: TUNE (or FUNC) neutral, whatever its switches say', () => {
        // The neutral value by hand: horus / tx16smk3 TUNE level 6 of 6 (100 %), gx12 / tx15 / t15 level 2 of 3 (0 %),
        // pocket / boxer FUNC level 1 of 4 (-100 %, no AUTO TUNE)
        const NEUTRAL = { horus: [7, 1024], tx16smk3: [7, 1024], gx12: [7, 0], tx15: [7, 0], t15: [7, 0], pocket: [7, -1024], boxer: [7, -1024] };
        for (const tpl of ALL) {
            const r = gen(tpl, 'maidenTuning');
            const [channel, neutral] = NEUTRAL[tpl];
            const tuneChannel = r.channels.find((c) => c.channel === channel);
            // the switches it reads: its source (gx12, tx15, t15) and those of its lines
            const used = [...new Set(tuneChannel.lines.flatMap((l) => l.when).map((w) => /^(S[A-Z])[0-2]$/.exec(w)).filter(Boolean).map((m) => m[1])
                .concat(tuneChannel.source ? [tuneChannel.source] : []))];
            const positions = (sw) => (TEMPLATES[tpl].inventory.find((e) => e.name === sw).type === '3pos' ? ['up', 'mid', 'down'] : ['up', 'down']);
            const combos = used.reduce((list, sw) => list.flatMap((env) => positions(sw).map((p) => ({ ...env, [sw]: p }))), [{}]);
            let seenOther = false;
            for (const combo of combos) {
                const env = withSw(knob(tpl, base(tpl), 100), combo);
                const sim = fresh(r.yaml);
                const before = run(sim, [[env, 30]]).last;
                if (before.ch[channel - 1] !== neutral) seenOther = true;
                const after = run(sim, tap(tpl, env, 'TrimThrUp')).last;
                assert.deepEqual([after.gv[0], after.ch[channel - 1]], [1, neutral], `${tpl} ${JSON.stringify(combo)}`);
            }
            assert.ok(seenOther, `${tpl}: some position sets a tuning mode`);
        }
    });

    test('Pocket, Boxer: with a parameter chosen MULTI FUNCTION still comes while armed, without AUTO TUNE', () => {
        for (const tpl of ['pocket', 'boxer']) {
            const b = knob(tpl, base(tpl), 100);
            const env = withSw(b, { SD: 'down' });          // AUTO TUNE on SD Down (wizard position 1), both radios
            const sim = fresh(gen(tpl, 'maidenTuning').yaml);
            const s = run(sim, [[base(tpl), 20], [armOn(tpl, base(tpl)), 30], [armOn(tpl, env), 20], ...tap(tpl, armOn(tpl, env), 'TrimThrUp'),
                [pressed(tpl, armOn(tpl, env)), 30]]).last;
            assert.deepEqual([s.ch5, s.gv[0], s.ch[6]], [1024, 1, 1024], tpl);   // FUNC (CH7) level 4 of 4: MULTI FUNCTION alone
        }
    });
});

describe('the OSD layouts on S1', () => {
    // 5 levels: OSD OFF, default, ALT1-3 = -100 / -44 / 0 / 44 / 100 %; S1 at -90 / -40 / 0 / 40 / 90 %
    const OSD = { maidenTuning: 8, flightNav: { horus: 8, gx12: 8, pocket: 8, tx16smk3: 8, tx15: 8, t15: 8, boxer: 8 } };
    for (const tpl of ALL) {
        for (const preset of PRESETS) {
            test(`${tpl} ${preset}`, () => {
                const channel = preset === 'maidenTuning' ? OSD.maidenTuning : OSD.flightNav[tpl];
                const { yaml } = gen(tpl, preset);
                const values = [-90, -40, 0, 40, 90].map((p) => run(fresh(yaml), [[knob(tpl, base(tpl), p), 30]]).last.ch[channel - 1]);
                assert.deepEqual(values, [-1024, -450.56, 0, 450.56, 1024]);
            });
        }
    }

    test('S1 is the preset\'s: the pilot\'s assignment of it goes to the Custom model only', () => {
        const { view, edgetx } = presetModel({ transmitter: 'horus', preset: 'flightNav', knobs: { S1: { steps: [null, 13] } }, rcMap: [0, 1, 3, 2], servoChannels: [], conditionChannels: [] });
        assert.deepEqual(edgetx.findings.filter((f) => f.code === 'PRESET_KNOB').map((f) => f.i18n.params), [['S1']]);
        const row = view.knobs.find((k) => k.sw === 'S1');
        assert.deepEqual([row.locked, row.channel, row.cells.map((c) => c.text)], [true, 8, ['OSD OFF', '', 'OSD ALT 1', 'OSD ALT 2', 'OSD ALT 3']]);
    });
});

describe('channels', () => {
    test('Maiden & Tuning in 6 AUX channels as IFWG Pro (RTH on the mode channel), Adj P and the OSD never on CH5', () => {
        for (const tpl of ALL) {
            const r = gen(tpl, 'maidenTuning');
            assert.deepEqual(r.channels.map((c) => [c.name, c.channel]),
                [['ARM', 5], ['MODE', 6], [tpl === 'pocket' || tpl === 'boxer' ? 'FUNC' : 'TUNE', 7], ['OSD', 8], ['AdjP', 9], ['AdjV', 10]], tpl);
        }
    });
    test('a servo on CH8: everything from CH8 on moves up one, still in 12 channels', () => {
        const r = gen('horus', 'maidenTuning', { reservedChannels: [8] });
        assert.equal(r.findings.some((f) => f.level === 'error'), false);
        assert.deepEqual(r.channels.map((c) => [c.name, c.channel]), [['ARM', 5], ['MODE', 6], ['TUNE', 7], ['OSD', 9], ['AdjP', 10], ['AdjV', 11]]);
        assert.deepEqual(r.tuning, { selectChannel: 10, valueChannel: 11 });
        assert.equal(r.findings.some((f) => f.code === 'ELRS_FULL_RES_16'), false);
    });
});
