import test from 'node:test';
import assert from 'node:assert/strict';
import { cut, read } from './helpers/cut.mjs';
import { EMPTY_LOGIC_CONDITION } from '../js/servoWizardGenerator.js';
import { VTOL_BOX as BOX, readVtolSwitch, planVtolSwitch, helperChannel, applyVtolSwitch, freeChannels, sameSwitch, differs, changesProfile, isUsedRange } from '../js/vtolSwitch.js';

const emptyFc = () => ({ conditions: Array.from({ length: 64 }, () => ({ ...EMPTY_LOGIC_CONDITION })), ranges: [], maxRanges: 40 });
const write = (fc, plan) => {
    const conditions = fc.conditions.map((c) => ({ ...c }));
    plan.conditions.forEach(({ index, ...c }) => { conditions[index] = c; });
    return { ...fc, conditions, ranges: plan.ranges };
};
const SWITCH = { channel: 8, helper: 16 };
const POSITION = { fw: 1000, mc: 1500, hold: 2000 };

/*
 * The parts of the firmware that matter, in 10 ms steps: modes with every RC frame (20 ms),
 * logic conditions and the mixer profile switch at 10 Hz (programming_task.c), the reset of the
 * conditions on arming, navigation on NAV POSHOLD.
 */
function fly(fc, controller, sequence, { phase = 0, navUntil = 0, armAt = 0 } = {}) {
    const us = Array(19).fill(1500);
    const state = fc.conditions.map(() => ({ value: 0, timeout: 0, satisfied: false }));
    let override = {};
    let modes = new Set();
    let profile = 1;
    let transition = null;
    let armed = false;
    const log = [];
    const channel = (n) => override[n] ?? us[n];
    const operand = (type, v) => ({ 0: () => v, 1: () => channel(v), 2: () => ({ 17: Number(armed), 38: profile })[v], 4: () => state[v].value })[type]();
    const compute = (c, s, now) => {
        const a = operand(c.operandAType, c.operandAValue);
        const b = operand(c.operandBType, c.operandBValue);
        switch (c.operation) {
        case 1: return a === b;
        case 2: return a > b;
        case 3: return a < b;
        case 7: return a && b;
        case 12: return !a;
        case 13: return a ? true : b ? false : s.value;
        case 16: return a * b;
        case 38: override[a] = b; return true;
        case 48:
            if (!a) { s.timeout = 0; s.satisfied = false; return false; }
            if (!s.timeout) { s.timeout = now + b; return false; }
            s.satisfied ||= now > s.timeout;
            return s.satisfied;
        default: throw new Error(`operation ${c.operation}`);
        }
    };
    const end = sequence.at(-1)[0] + 12000;
    for (let t = 0; t < end; t += 10) {
        const at = sequence.filter(([from]) => from <= t).at(-1)[1];
        us[SWITCH.channel] = POSITION[at];
        if (t === armAt) {
            armed = true;
            state.forEach((s) => Object.assign(s, { value: 0, timeout: 0, satisfied: false }));
        }
        const task = t % 100 === phase;
        if (task) {
            override = {};
            fc.conditions.forEach((c, i) => {
                state[i].value = c.enabled && (c.activatorId < 0 || state[c.activatorId].value) ? Number(compute(c, state[i], t + 1)) : 0;
            });
        }
        if (t % 20 === 0) {
            modes = new Set(fc.ranges.filter((r) => channel(r.auxChannelIndex + 5) >= r.range.start && channel(r.auxChannelIndex + 5) < r.range.end).map((r) => r.id));
        }
        const navigating = modes.has(BOX.NAV_POSHOLD) || t < navUntil;
        const wanted = modes.has(BOX.MIXER_PROFILE_2) ? 2 : 1;
        if (!task) {
            // between two runs of the programming task
        } else if (!controller || !armed) {
            if (!navigating) profile = wanted;
        } else if (transition) {
            if (wanted === profile) transition = null;
            else if (t - transition >= 5000) {
                transition = null;
                if (!navigating) profile = wanted;
            }
        } else if (wanted !== profile && !navigating) transition = t;
        log.push({ t, at, profile, armed, modes, moving: controller ? !!transition : modes.has(BOX.MIXER_TRANSITION) });
    }
    return log;
}

const sequences = {
    'fw - mc - hold - mc - fw': [[0, 'fw'], [10000, 'mc'], [20000, 'hold'], [30000, 'mc'], [40000, 'fw']],
    'fw straight to hold and back': [[0, 'fw'], [10000, 'mc'], [10040, 'hold'], [30000, 'mc'], [30040, 'fw']],
    'change of mind to mc': [[0, 'fw'], [10000, 'mc'], [20000, 'fw'], [22000, 'mc']],
    'change of mind to fw': [[0, 'fw'], [10000, 'mc'], [11000, 'fw']],
};

for (const controller of [true, false]) {
    const name = controller ? 'firmware controller' : 'timed';
    const fc = emptyFc();
    const set = write(fc, planVtolSwitch({ ...SWITCH, controller }, fc));
    for (const [title, sequence] of Object.entries(sequences)) {
        test(`${name}: ${title}`, () => {
            for (let phase = 0; phase < 100; phase += 10) {
                const log = fly(set, controller, sequence, { phase }).filter((s) => s.t >= 9000);
                const last = log.at(-1);
                assert.equal(last.profile, last.at === 'fw' ? 1 : 2, 'ends in the profile of the switch');
                assert.ok(!last.moving, 'transition is over');
                log.forEach((s) => {
                    assert.ok(s.profile === 1 || s.modes.has(BOX.ANGLE), `hover without ANGLE at ${s.t}`);
                    assert.ok(s.profile === 2 || !s.modes.has(BOX.NAV_POSHOLD), `airplane holds position at ${s.t}`);
                });
                // every way back to the airplane takes the full transition
                log.forEach((s, i) => {
                    if (!i || s.profile !== 1 || log[i - 1].profile !== 2) return;
                    const left = sequence.filter(([from]) => from <= s.t).at(-1)[0];
                    assert.ok(s.t - left >= 4900, `airplane profile after ${s.t - left} ms`);
                });
                sequence.filter(([, at], i) => at === 'hold' && sequence[i + 1]).forEach((p) => {
                    const until = sequence[sequence.indexOf(p) + 1][0];
                    assert.ok(log.find((s) => s.t === until - 100).modes.has(BOX.NAV_POSHOLD), 'holds position');
                });
            }
        });
    }
    test(`${name}: hold waits for the profile when navigation blocks the switch`, () => {
        const log = fly(set, controller, [[0, 'fw'], [10000, 'hold']], { navUntil: 15000 });
        assert.ok(log.every((s) => s.profile === 2 || !s.modes.has(BOX.NAV_POSHOLD)));
        assert.equal(log.at(-1).profile, 2);
    });
}

for (const controller of [true, false]) {
    for (const at of ['fw', 'mc']) {
        test(`${controller ? 'firmware controller' : 'timed'}: arming on ${at} starts no transition`, () => {
            const fc = emptyFc();
            const set = write(fc, planVtolSwitch({ ...SWITCH, controller }, fc));
            for (const [before, armAt] of [[at, 20000], [at === 'fw' ? 'mc' : 'fw', 11000]]) {
                for (let phase = 0; phase < 100; phase += 10) {
                    const log = fly(set, controller, [[0, before], [10000, at]], { phase, armAt }).filter((s) => s.t >= armAt);
                    assert.ok(log.every((s) => !s.moving && s.profile === (at === 'fw' ? 1 : 2)), `switched from ${before}`);
                }
            }
        });
    }
}

test('NAV POSHOLD directly on the switch would keep the airplane circling', () => {
    const fc = emptyFc();
    const ranges = [[BOX.MIXER_PROFILE_2, 1300], [BOX.ANGLE, 1300], [BOX.NAV_POSHOLD, 1700]]
        .map(([id, start]) => ({ id, auxChannelIndex: 3, range: { start, end: 2100 } }));
    assert.equal(fly({ ...fc, ranges }, true, [[0, 'fw'], [10000, 'mc'], [10040, 'hold']]).at(-1).profile, 1);
});

test('reads back what it wrote, changes it in place and removes it without a trace', () => {
    for (const controller of [true, false]) {
        const fc = emptyFc();
        fc.conditions[1] = { ...EMPTY_LOGIC_CONDITION, enabled: 1, operation: 2 };  // the user's
        fc.ranges = [{ id: 0, auxChannelIndex: 0, range: { start: 1700, end: 2100 } }];
        const first = write(fc, planVtolSwitch({ ...SWITCH, controller, low: 1200 }, fc));
        const current = readVtolSwitch(first.conditions, first.ranges);
        assert.equal(current.controller, controller);
        assert.deepEqual([current.channel, current.helper, current.low, current.high], [8, 16, 1200, 1700]);

        const second = write(first, planVtolSwitch({ ...SWITCH, channel: 9, controller: !controller }, { ...first, current }));
        const changed = readVtolSwitch(second.conditions, second.ranges);
        assert.equal(changed.channel, 9);
        assert.equal(changed.controller, !controller);

        const removed = write(second, planVtolSwitch(null, { ...second, current: changed }));
        assert.deepEqual(removed.conditions, fc.conditions);
        assert.deepEqual(removed.ranges, fc.ranges);
    }
});

test('an empty slot something refers to is not free: a condition or servo rule of the user would act on the switch', () => {
    for (const controller of [true, false]) {
        const fc = emptyFc();
        fc.conditions[3] = { ...EMPTY_LOGIC_CONDITION, enabled: 1, operation: 1, activatorId: 0 };            // active while LC 0
        fc.conditions[4] = { ...EMPTY_LOGIC_CONDITION, enabled: 1, operation: 7, operandAType: 4, operandAValue: 1 }; // AND LC 1
        const rules = [{ input: 0, rate: 100, condition: 2 }, { input: 0, rate: 0, condition: 5 }];          // a rule without rate refers to nothing
        const plan = planVtolSwitch({ ...SWITCH, controller }, { ...fc, rules });
        const slots = plan.conditions.map((c) => c.index);
        assert.deepEqual([0, 1, 2, 3, 4].filter((i) => slots.includes(i)), [], String(controller));
        assert.equal(slots.includes(5), true);
        // the switch itself refers to its own slots: changing it keeps them
        const set = write(fc, plan);
        const current = readVtolSwitch(set.conditions, set.ranges);
        const again = planVtolSwitch({ ...SWITCH, channel: 9, controller }, { ...set, current, rules });
        assert.deepEqual(again.conditions.map((c) => c.index).sort((x, y) => x - y), [...slots].sort((x, y) => x - y));
    }
    // not enough without them
    const few = emptyFc();
    few.conditions = few.conditions.slice(0, 16);
    few.conditions[15] = { ...EMPTY_LOGIC_CONDITION, enabled: 1, operation: 1, activatorId: 0 };
    assert.deepEqual(planVtolSwitch({ ...SWITCH, controller: false }, few).problems.map((p) => p.code), ['NO_FREE_LOGIC_CONDITIONS']);
});

test('a switch changed elsewhere is not taken for ours', () => {
    const fc = emptyFc();
    const set = write(fc, planVtolSwitch({ ...SWITCH, controller: false }, fc));
    set.conditions.slice(0, 15).forEach((c, i) => {
        const conditions = set.conditions.map((o) => ({ ...o }));
        conditions[i].enabled = 0;
        assert.equal(readVtolSwitch(conditions, set.ranges), null);
    });
    set.ranges.forEach((r) => assert.equal(readVtolSwitch(set.conditions, set.ranges.filter((o) => o !== r)), null));
});

test('refuses what would collide', () => {
    const plan = (wanted, fc) => planVtolSwitch({ ...SWITCH, controller: false, ...wanted }, { ...emptyFc(), ...fc }).problems.map((p) => p.code);
    const range = (id, auxChannelIndex) => [{ id, auxChannelIndex, range: { start: 1700, end: 2100 } }];
    assert.deepEqual(plan({}, { ranges: range(BOX.MIXER_PROFILE_2, 2) }), ['MODE_ALREADY_USED']);
    assert.deepEqual(plan({}, { maxRanges: 3 }), ['NO_FREE_MODE_RANGES']);
    assert.deepEqual(plan({}, { conditions: emptyFc().conditions.slice(0, 14) }), ['NO_FREE_LOGIC_CONDITIONS']);
    // another mode on the channel of the switch (8: aux 3) would switch with it; the profile modes say so already
    assert.deepEqual(plan({}, { ranges: [...range(BOX.ANGLE, 3), ...range(0, 3)] }), ['CHANNEL_USED_BY_MODE', 'CHANNEL_USED_BY_MODE']);
    assert.deepEqual(plan({}, { ranges: range(BOX.MIXER_TRANSITION, 3) }), ['MODE_ALREADY_USED']);
    assert.deepEqual(plan({}, { ranges: range(BOX.ANGLE, 2) }), []);
    assert.deepEqual(plan({}, { ranges: [{ id: BOX.ANGLE, auxChannelIndex: 3, range: { start: 900, end: 900 } }] }), [], 'an empty range');
});

test('a switch written anew keeps a channel it shares and its slots, a new one gets neither (js/vtolWrite.js writeFinalVtol)', () => {
    const angle = { id: BOX.ANGLE, auxChannelIndex: SWITCH.channel - 5, range: { start: 1700, end: 2100 } };
    const plan = (kept) => planVtolSwitch({ ...SWITCH, controller: true }, { ...emptyFc(), ranges: [angle], current: null, kept }).problems.map((p) => p.code);
    assert.deepEqual(plan({ channel: SWITCH.channel, slots: [] }), []);
    assert.deepEqual(plan({ channel: 9, slots: [] }), ['CHANNEL_USED_BY_MODE']);
    assert.deepEqual(plan(undefined), ['CHANNEL_USED_BY_MODE']);
    // the old switch is cleared before; a condition of the user's still refers to its slot 2
    const conditions = emptyFc().conditions;
    conditions[40] = { ...EMPTY_LOGIC_CONDITION, enabled: 1, activatorId: 2, operation: 1, operandAType: 1, operandAValue: 7, operandBValue: 1600 };
    const slots = (kept) => planVtolSwitch({ ...SWITCH, controller: true }, { ...emptyFc(), conditions, current: null, kept }).conditions.map((c) => c.index);
    assert.ok(slots({ channel: SWITCH.channel, slots: [0, 1, 2, 3, 4] }).includes(2), 'its own slot');
    assert.ok(!slots(undefined).includes(2), 'a new switch: not a slot something refers to');
});

// FC for applyVtolSwitch: profiles with their settings, a global setting only with the controller
function fakeFc({ platforms = [1, 3], timers = [0, 30], ramps = [0, 0], dynamic = Number(ramps[0] > 0), tailsitter = 0, controller = true, before = null, manual = [], failAt = null } = {}) {
    const empty = emptyFc();
    const fc = before ? write(empty, planVtolSwitch(before, empty)) : { ...empty, ranges: manual };
    const profile = (i) => ({ platform_type: platforms[i], tailsitter_orientation_offset: i ? tailsitter : 0, mixer_switch_trans_timer: timers[i],
        ...(controller ? { mixer_vtol_manualswitch_autotransition_controller: 1, mixer_vtol_transition_dynamic_mixer: dynamic,
            mixer_vtol_transition_scale_ramp_time_ms: ramps[i] } : {}) });
    const now = { conditions: fc.conditions, ranges: fc.ranges, armed: false, profiles: [profile(0), profile(1)], global: { mode_range_logic_operator: 0, ...(controller ? { vtol_autotransition_always: Number(!!before?.controller) } : {}) },
        active: 0, selected: 0, saved: null };
    let calls = 0;
    const call = (f) => async (...a) => {
        if (calls++ === failAt) throw new Error('No answer');
        return f(...a);
    };
    const at = (name) => (name in now.profiles[now.active] ? now.profiles[now.active] : now.global);
    const io = {
        isArmed: async () => false,
        readProfiles: call(() => ({ mixer: now.active, control: now.active })),
        selectProfile: call((i) => {
            if (now.armed) return; // answered all the same (js/msp.js calls back on an error too)
            assert.ok(!now.ranges.some((r) => r.id === BOX.MIXER_PROFILE_2) || i === now.active, 'the radio would switch back');
            now.active = i;
            now.selected++;
        }),
        getSetting: call((name) => at(name)[name]),
        setSetting: call((name, value) => {
            assert.ok(name in at(name), name);
            at(name)[name] = value;
        }),
        readConditions: call(() => now.conditions.map((c) => ({ ...c }))),
        writeConditions: call((list) => { now.conditions = write({ ...now }, { conditions: list, ranges: [] }).conditions; }),
        writeRanges: call((ranges) => { now.ranges = ranges; }),
        save: call(() => { now.saved = structuredClone({ conditions: now.conditions, ranges: now.ranges }); }),
    };
    const state = { ...fc, others: [], current: readVtolSwitch(fc.conditions, fc.ranges), profile: 0, channelCount: 16, rules: [], adjustments: [], rssi: 0 };
    return { now, io, state, calls: () => calls };
}

const WANTED = { channel: 8, low: 1300, high: 1700 };
const TILTS = { ramps: [2000, 600] }; // a tilt rotor as the servo wizard writes it (js/vtolBuild.js)

for (const [title, options, controller, settings] of [
    ['tilt rotor', TILTS, true, [[30, 1], [30, 1]]],
    ['quadplane, nothing tilts', {}, true, [[50, 1], [30, 1]]],
    ['tail sitter', { tailsitter: 1 }, false, [[0, 0], [30, 0]]],
    ['board without the controller', { controller: false }, false, [[0, undefined], [30, undefined]]],
]) {
    test(`apply, ${title}: variant and settings`, async () => {
        const { now, io, state } = fakeFc(options);
        await applyVtolSwitch(WANTED, state, io);
        const found = readVtolSwitch(now.saved.conditions, now.saved.ranges);
        assert.deepEqual([found.channel, found.helper, found.controller, now.active], [8, 16, controller, 0]);
        assert.deepEqual([found.toFixedWing, found.toHover], controller ? [5000, 2000] : [3000, 2000]);
        assert.deepEqual(now.profiles.map((p) => [p.mixer_switch_trans_timer, p.mixer_vtol_manualswitch_autotransition_controller]), settings);
        assert.equal(now.global.vtol_autotransition_always, options.controller === false ? undefined : Number(controller));
    });
}

// The timers of a new switch, 0.1 s, and the times of a timed one, ms
for (const [title, options, before, after, times] of [
    ['tilt rotor, no timer yet: 3 s to hover, 5 s to airplane', TILTS, [0, 0], [30, 50], null],
    ['tilt rotor, 5 s of an earlier setup stay', TILTS, [50, 50], [50, 50], null],
    ['tilt rotor, only the empty one is set', TILTS, [0, 70], [30, 70], null],
    ['tilt rotor, only the empty one is set, hover', TILTS, [20, 0], [20, 50], null],
    ['quadplane, no timer yet: 5 s both ways', {}, [0, 0], [50, 50], null],
    ['quadplane, only the empty one is set', {}, [0, 70], [50, 70], null],
    ['ramp without the dynamic mixer: the firmware does not use it, 5 s', { ...TILTS, dynamic: 0 }, [0, 0], [50, 50], null],
    // a timer has to be ramp / 80 or more: 2400 / 80 = 30, 4000 / 80 = 50, 4001 / 80 = 50.01, 6000 / 80 = 75
    ['the longest ramp 3 s have room for', { ramps: [2400, 600] }, [0, 0], [30, 50], null],
    ['a ramp of the user\'s own, just too long for 3 s: 5 s', { ramps: [2401, 600] }, [0, 0], [50, 50], null],
    ['a ramp of the user\'s own, 5 s are just enough', { ramps: [4000, 600] }, [0, 0], [50, 50], null],
    ['a ramp of the user\'s own, too long for 5 s as well', { ramps: [4001, 600] }, [0, 0], [51, 50], null],
    ['a ramp of the user\'s own, 6 s', { ramps: [6000, 600] }, [0, 0], [75, 50], null],
    ['a ramp longer than any timer: the highest one, else the FC refuses it', { ramps: [60000, 600] }, [0, 0], [200, 50], null],
    ['a ramp of the user\'s own, but a timer too', { ramps: [6000, 600] }, [30, 0], [30, 50], null],
    ['in hover a ramp 5 s have room for: 5 s', { ramps: [2000, 4000] }, [0, 0], [30, 50], null],
    ['in hover a ramp of the user\'s own, 6 s: the hover profile must not change before it has ended', { ramps: [2000, 6000] }, [0, 0], [30, 75], null],
    ['in hover a ramp longer than any timer: the highest one', { ramps: [2000, 60000] }, [0, 0], [30, 200], null],
    ['dynamic mixer without a ramp: 5 s', { dynamic: 1 }, [0, 0], [50, 50], null],
    ['tail sitter, no timer: none is set', { tailsitter: 1 }, [0, 0], [0, 0], [5000, 2000]],
    ['tail sitter: the timer a tilt rotor has left is not its time to hover', { tailsitter: 1 }, [30, 50], [30, 50], [5000, 2000]],
    ['tail sitter: nor is that of an earlier setup, but its own to airplane counts', { tailsitter: 1 }, [50, 80], [50, 80], [8000, 2000]],
    ['board without the controller: both are the user\'s', { controller: false }, [40, 80], [40, 80], [8000, 4000]],
    ['board without the controller, no timer', { controller: false }, [0, 0], [0, 0], [5000, 2000]],
]) {
    test(`apply, timers, ${title}`, async () => {
        const { now, io, state } = fakeFc({ ...options, timers: before });
        await applyVtolSwitch(WANTED, state, io);
        const found = readVtolSwitch(now.saved.conditions, now.saved.ranges);
        assert.deepEqual(now.profiles.map((p) => p.mixer_switch_trans_timer), after);
        assert.deepEqual(found.controller ? null : [found.toFixedWing, found.toHover], times);
    });
}

const MANUAL = [{ id: BOX.MIXER_PROFILE_2, auxChannelIndex: 1, range: { start: 1300, end: 2100 } }];

for (const [title, wanted, options] of [
    ['new switch', WANTED, {}],
    ['new switch, tail sitter', WANTED, { tailsitter: 1 }],
    ['new switch instead of a range for MIXER PROFILE 2', WANTED, { manual: MANUAL }],
    ['other limits', { ...WANTED, low: 1200 }, { before: { ...SWITCH, controller: true } }],
    ['removed', null, { before: { ...SWITCH, controller: true } }],
    ['unchanged', WANTED, { before: { ...SWITCH, controller: true } }],
]) {
    test(`apply, ${title}: a failure at any step leaves the FC as it was`, async () => {
        const ok = fakeFc(options);
        await applyVtolSwitch(wanted, ok.state, ok.io);
        for (let failAt = 0; failAt < ok.calls(); failAt++) {
            const { now, io, state } = fakeFc({ ...options, failAt });
            const before = structuredClone({ ...now, selected: 0, saved: null });
            await assert.rejects(applyVtolSwitch(wanted, state, io), (e) => !e.restoreFailed);
            assert.deepEqual({ ...now, selected: 0, saved: null }, before, `call ${failAt}`);
        }
    });
}

test('apply: the switch unchanged, but a range of the user for a profile mode beside it: refused, nothing written', async () => {
    const { now, io, state } = fakeFc({ before: { ...SWITCH, controller: true } });
    const before = structuredClone(now);
    await assert.rejects(applyVtolSwitch(WANTED, { ...state, others: MANUAL }, io), (e) => e.problems?.[0].code === 'MODE_ALREADY_USED');
    assert.deepEqual(now, before);
});

test('apply: a changed switch keeps variant and times and never selects a profile', async () => {
    const { now, io, state } = fakeFc({ before: { ...SWITCH, controller: false, toFixedWing: 8000, toHover: 1500 } });
    await applyVtolSwitch({ ...WANTED, channel: 9 }, state, io);
    const found = readVtolSwitch(now.saved.conditions, now.saved.ranges);
    assert.deepEqual([found.channel, found.controller, found.toFixedWing, found.toHover, now.selected], [9, false, 8000, 1500, 0]);
});

test('apply: a profile change the FC refuses is noticed, the switch is not written', async () => {
    const { now, io, state } = fakeFc();
    now.armed = true; // since isArmed()
    await assert.rejects(applyVtolSwitch(WANTED, state, io), (e) => e.part === 'profile');
    assert.deepEqual([now.conditions, now.ranges, now.saved], [state.conditions, state.ranges, null]);
    const late = fakeFc();
    const armAfter = { ...late.io, getSetting: async (name) => { if (name === 'platform_type') late.now.armed = true; return late.io.getSetting(name); } };
    await assert.rejects(applyVtolSwitch(WANTED, late.state, armAfter), (e) => e.part === 'profile');
    assert.deepEqual([late.now.conditions, late.now.ranges], [late.state.conditions, late.state.ranges]);
});

test('apply: the flags of a condition (LATCH) come back after a failure', async () => {
    const options = { before: { ...SWITCH, controller: true } };
    const ok = fakeFc(options);
    await applyVtolSwitch({ ...WANTED, low: 1200 }, ok.state, ok.io);
    const { now, io, state } = fakeFc(options);
    const slot = state.current.slots[0];
    state.conditions[slot].flags = 1;
    let saves = 0;
    const failing = { ...io, save: async () => { if (!saves++) throw new Error('No answer'); await io.save(); } };
    await assert.rejects(applyVtolSwitch({ ...WANTED, low: 1200 }, state, failing), (e) => !e.restoreFailed);
    assert.equal(now.conditions[slot].flags, 1);
    // an FC that drops the flag is not taken for restored
    const lossy = fakeFc(options);
    lossy.state.conditions[slot].flags = 1;
    const drops = { ...lossy.io, save: async () => { throw new Error('No answer'); },
        writeConditions: (list) => lossy.io.writeConditions(list.map((c) => ({ ...c, flags: 0 }))) };
    await assert.rejects(applyVtolSwitch({ ...WANTED, low: 1200 }, lossy.state, drops), (e) => e.restoreFailed);
});

test('apply: refused without a change', async () => {
    const refused = async (options, change, code) => {
        const { now, io, state } = fakeFc(options);
        await assert.rejects(applyVtolSwitch(WANTED, { ...state, ...change }, { ...io, ...change.io }), (e) => e.problems[0].code === code);
        assert.deepEqual([now.conditions, now.ranges], [state.conditions, state.ranges]);
    };
    await refused({}, { io: { isArmed: async () => true } }, 'ARMED');
    await refused({ platforms: [3, 1] }, {}, 'PROFILES');
    await refused({}, { io: { getSetting: async () => 1 } }, 'MODES_AND');
    await refused({}, { channelCount: 4 }, 'NO_FREE_CHANNEL');
    await refused({}, { others: [{ id: BOX.MIXER_PROFILE_2, auxChannelIndex: 0, range: { start: 900, end: 1300 } }] }, 'MODE_ALREADY_USED');
});

test('apply: removing the switch clears its conditions and ranges', async () => {
    const { now, io, state } = fakeFc({ before: { ...SWITCH, controller: false } });
    await applyVtolSwitch(null, state, io);
    assert.ok(now.saved.conditions.every((c) => !c.enabled));
    assert.deepEqual(now.saved.ranges, []);
});

test('helper channel: the highest one nothing else uses', () => {
    const base = { channelCount: 16, conditions: emptyFc().conditions, ranges: [], current: null, rules: [], adjustments: [], rssi: 0 };
    const override = { ...EMPTY_LOGIC_CONDITION, enabled: 1, operation: 38, operandAValue: 13, operandBValue: 1500 };
    const adjustment = { range: { start: 900, end: 2100 }, auxChannelIndex: 7, auxSwitchChannelIndex: 6 };
    assert.equal(helperChannel(8, base), 16);
    assert.equal(helperChannel(16, { ...base, rssi: 15, ranges: [{ auxChannelIndex: 9 }], conditions: [override],
        rules: [{ input: 22, rate: 100, condition: -1 }], adjustments: [adjustment] }), 10);
    assert.equal(helperChannel(8, { ...base, current: { helper: 9, slots: [] } }), 9);
});

test('channels nothing else uses', () => {
    const state = { channelCount: 10, conditions: [], ranges: [{ auxChannelIndex: 0 }], current: null, rules: [], adjustments: [], rssi: 9 };
    assert.deepEqual(freeChannels(state), [6, 7, 8, 10]);
});

test('mode ranges: read back after writing, in the Modes tab too', async () => {
    const source = read('tabs/vtolSwitch.js');
    const wanted = { id: 46, auxChannelIndex: 3, range: { start: 1300, end: 2100 } };
    const slot = () => ({ id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } });
    const write = async (range, deaf, known = [slot(), slot()]) => {
        const FC = { MODE_RANGES: known };
        const fc = [slot(), slot()];
        const mspCall = async (code, bytes) => {
            const [index, id, auxChannelIndex, start, end] = Uint8Array.from(bytes);
            if (!deaf) fc[index] = { id, auxChannelIndex, range: { start: 900 + 25 * start, end: 900 + 25 * end } };
        };
        const scope = { RANGE: { min: 900, max: 2100 }, STEP: 25 };
        const padded = cut(source, 'function padded(', scope);
        const rangeBytes = cut(source, 'const rangeBytes = ', scope, ';\n');
        const io = cut(source, 'const vtolSwitchIo = {', { ...scope, FC, mspCall, MSPCodes: {}, padded, rangeBytes, differs,
            readRanges: async () => (FC.MODE_RANGES = fc), quietStatus: null, readConditions: null }, '\n};');
        await io.writeRanges([range]);
        return fc;
    };
    assert.deepEqual(await write(wanted), [wanted, slot()]);
    await assert.rejects(write(wanted, true), (e) => e.part === 'modes');
    // right after connecting no tab has read them: how many the FC holds is asked first
    assert.deepEqual(await write(wanted, false, []), [wanted, slot()]);
    // what the slider gives for 1975, and a range still on AUTO
    const [saved] = await write({ id: 1, auxChannelIndex: -1, range: { start: 1700, end: 1975.0000000000002 } });
    assert.deepEqual(saved, { id: 1, auxChannelIndex: 255, range: { start: 1700, end: 1975 } });
});

test('Modes tab: a save that does not change the switch reads nothing more than the ranges', async () => {
    const own = { channel: 8, low: 1300, high: 1700 };
    const save = async (wanted, readConditions = async (calls) => calls.push('conditions')) => {
        const calls = [];
        const rules = { get: () => [], getInactive: () => [] };
        const done = cut(read('tabs/vtolSwitch.js'), 'async function write(', { current: own, conditions: [], sameSwitch, vtolSwitchIo: {}, readVtolSwitch: () => own,
            MSPCodes: { MSP2_INAV_SERVO_MIXER: 'rules', MSP_ADJUSTMENT_RANGES: 'adjustments' },
            FC: { MODE_RANGES: [], CONFIG: {}, RC: {}, MISC: {}, SERVO_RULES: rules }, mspCall: async (code) => calls.push(code),
            applyVtolSwitch: async () => calls.push('apply'), readConditions: () => readConditions(calls), readRanges: async () => calls.push('ranges') })(wanted, []);
        await done.catch((e) => calls.push(e.message));
        return calls;
    };
    assert.deepEqual(await save({ ...own }), ['apply']);
    // a switch to plan: against what the FC holds now
    assert.deepEqual(await save({ ...own, low: 1250 }), ['conditions', 'ranges', 'rules', 'adjustments', 'apply', 'conditions']);
    assert.deepEqual(await save(null), ['conditions', 'ranges', 'apply', 'conditions']);
    const deaf = async () => { throw new Error('no answer'); };
    assert.deepEqual(await save(null, deaf), ['no answer']);
});

test('Modes tab: a wizard saves its switch, the tab the one in its boxes, nothing while saves are held back', async () => {
    const boxes = { channel: 8, low: 1300, high: 1700 };
    let held = false;
    const save = async (...given) => {
        const calls = [];
        let paused = false;
        const result = await cut(read('tabs/vtolSwitch.js'), 'async function save(', {
            wantedSwitch: () => boxes, SW_LIMITS: { RC_CHANNEL_MIN: 5 }, GUI: {}, i18n: { getMessage: (key) => key }, reasonText: () => '', saving: false, mustWaitForSaves: () => held,
            withPollPaused: async (fn) => {
                paused = true;
                await fn();
                paused = false;
            },
            write: async (wanted, others) => {
                assert.ok(paused, 'the poll would reload the tab while the profiles are read');
                calls.push(['write', wanted, others]);
            } })([], ...given);
        return { result, calls };
    };
    assert.deepEqual(await save(), { result: null, calls: [['write', boxes, []]] });
    const wizard = { channel: 6, low: 1250, high: 1750 };
    assert.deepEqual(await save(wizard), { result: null, calls: [['write', wizard, []]] });
    assert.deepEqual((await save(null)).calls.at(-1), ['write', null, []]);   // removes the switch
    assert.deepEqual(await save({ channel: NaN }), { result: 'auxiliaryVtolProblem_NO_CHANNEL', calls: [] });
    held = true;   // not "restore failed": the flight controller is unchanged, the log says why
    assert.deepEqual(await save(), { result: 'auxiliaryVtolNotSaved', calls: [] });
});

// save() and write() of the Modes tab on the module state they share, with the real applyVtolSwitch against
// fakeFc(): conditions and current as the tab read them, boxes() what its boxes say
function modesTab({ now, io }, conditions, boxes) {
    const src = read('tabs/vtolSwitch.js');
    const body = (start) => src.slice(src.indexOf(start), src.indexOf('\n}', src.indexOf(start)) + 2);
    // the FC answers with all its slots
    const padded = () => [...now.ranges, ...Array.from({ length: 40 - now.ranges.length }, () => ({ id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } }))]
        .map((r) => structuredClone(r));
    const FC = { MODE_RANGES: padded(), CONFIG: { mixer_profile: 0 }, RC: { active_channels: 16 }, MISC: { rssi_channel: 0 }, ADJUSTMENT_RANGES: [],
        SERVO_RULES: { get: () => [], getInactive: () => [] } };
    const env = { FC, padded, io, boxes, sameSwitch, readVtolSwitch, applyVtolSwitch, SW_LIMITS: { RC_CHANNEL_MIN: 5 }, GUI: {},
        i18n: { getMessage: (key) => key }, reasonText: (e) => (e.problems ? e.problems.map((p) => p.code).join(' ') : e.message), mspCall: async () => {},
        MSPCodes: {}, withPollPaused: (fn) => fn(), mustWaitForSaves: () => false, console: { error: () => {} } };
    return new Function(...Object.keys(env), 'first', `let conditions = first, current = readVtolSwitch(first, FC.MODE_RANGES), saving;
        const vtolSwitchIo = io, wantedSwitch = boxes;
        const readConditions = () => io.readConditions();
        const readRanges = async () => (FC.MODE_RANGES = padded());
        ${body('async function write(')}
        ${body('async function save(')}
        return save;`)(...Object.values(env), conditions);
}

test('Modes tab: conditions written since the tab read them are not planned over, also after a save that was refused', async () => {
    const fc = fakeFc(TILTS);
    const save = modesTab(fc, fc.now.conditions.map((c) => ({ ...c })), () => box);
    // written to the FC after the tab read its list
    const others = [0, 1].map((index) => ({ ...EMPTY_LOGIC_CONDITION, enabled: 1, operation: 38, operandAValue: 13, operandBValue: 1000 + index }));
    others.forEach((c, index) => { fc.now.conditions[index] = c; });
    let box = { channel: NaN, low: 1300, high: 1700 };   // no channel picked yet
    assert.equal(await save([]), 'auxiliaryVtolProblem_NO_CHANNEL');
    box = { ...box, channel: 9 };
    assert.equal(await save([]), null);
    assert.deepEqual(fc.now.conditions.slice(0, 2), others, 'the other conditions stay');
    const found = readVtolSwitch(fc.now.saved.conditions, fc.now.saved.ranges);
    assert.deepEqual([found.channel, found.slots.includes(0) || found.slots.includes(1)], [9, false]);
});

test('Modes tab: a switch that shares its channel with another mode, as set up before, can still change its limits', async () => {
    const fc = fakeFc({ ...TILTS, before: { ...SWITCH, controller: true } });
    const angle = { id: BOX.ANGLE, auxChannelIndex: SWITCH.channel - 5, range: { start: 1700, end: 2100 } };
    fc.now.ranges = [...fc.now.ranges, angle];
    let box = { channel: SWITCH.channel, low: 1250, high: 1700 };
    const save = modesTab(fc, fc.now.conditions.map((c) => ({ ...c })), () => box);
    assert.equal(await save([angle]), null);
    const found = readVtolSwitch(fc.now.saved.conditions, fc.now.saved.ranges);
    assert.deepEqual([found.channel, found.low, fc.now.saved.ranges.some((r) => r.id === BOX.ANGLE && r.auxChannelIndex === angle.auxChannelIndex)], [SWITCH.channel, 1250, true]);
    box = { ...box, channel: 9 };
    fc.now.ranges = [...fc.now.ranges.filter((r) => r !== angle), { ...angle, auxChannelIndex: 4 }];
    const before = structuredClone(fc.now.saved);
    assert.deepEqual(await save([{ ...angle, auxChannelIndex: 4 }]), 'auxiliaryVtolNotSaved\n\nCHANNEL_USED_BY_MODE', 'moved onto another mode');
    assert.deepEqual(fc.now.saved, before, 'nothing saved');
});

test('Modes tab: a problem names the mode, by its id where this configurator does not know it', () => {
    const FC = { AUX_CONFIG: ['ARM', 'ANGLE'], AUX_CONFIG_IDS: [0, 1] };
    const texts = cut(read('tabs/vtolSwitch.js'), 'function problemTexts(', { FC, i18n: { getMessage: (key, [mode, free]) => `${key}:${mode}:${free}` } });
    assert.deepEqual(texts([{ code: 'CHANNEL_USED_BY_MODE', id: 1 }, { code: 'CHANNEL_USED_BY_MODE', id: 77 }, { code: 'NO_FREE_LOGIC_CONDITIONS', needed: 15, free: 14 }]),
        ['auxiliaryVtolProblem_CHANNEL_USED_BY_MODE:ANGLE:', 'auxiliaryVtolProblem_CHANNEL_USED_BY_MODE:#77:', 'auxiliaryVtolProblem_NO_FREE_LOGIC_CONDITIONS:15:14']);
});

test('Modes tab: the switch only on a VTOL, the profile modes only where the FC uses them', () => {
    const src = read('tabs/vtolSwitch.js');
    const vtol = (current, mixerProfile, preset, ids = [BOX.MIXER_PROFILE_2]) => cut(src, 'const isVtolAircraft', {
        current, hasHoverProfile: () => ids.includes(BOX.MIXER_PROFILE_2), mixer: { getById: (id) => ({ 38: { vtol: 'tiltY3' }, 14: {} })[id] },
        FC: { CONFIG: { mixer_profile: mixerProfile }, MIXER_CONFIG: { appliedMixerPreset: preset } } }, ';\n')();
    assert.equal(vtol(null, 0, 14), false);                  // airplane on a board with two profiles
    assert.equal(vtol(null, 0, 38), true);                   // VTOL preset in the airplane profile
    assert.equal(vtol(null, 1, 3), true);                    // hovering at connect: the multirotor preset
    assert.equal(vtol({ channel: 8 }, 0, 14), true);         // a switch on the FC never disappears
    assert.equal(vtol({ channel: 8 }, 0, 38, []), false);    // one mixer profile: no such mode
    const own = { id: BOX.MIXER_PROFILE_2, auxChannelIndex: 4, range: { start: 1300, end: 2100 } };
    let shown = true;
    const hides = (ranges) => (id) => cut(src, 'const hidesMode', { FC: { MODE_RANGES: ranges }, shows: () => shown, owns: (r) => r === own, changesProfile, isUsedRange }, ';\n')(id);
    const empty = { id: BOX.MIXER_TRANSITION, auxChannelIndex: 0, range: { start: 900, end: 900 } };
    assert.deepEqual([BOX.MIXER_PROFILE_2, BOX.MIXER_TRANSITION, BOX.ANGLE].map(hides([own, empty])), [true, true, false]);
    const byHand = { id: BOX.MIXER_TRANSITION, auxChannelIndex: 2, range: { start: 1700, end: 2100 } };
    assert.deepEqual([BOX.MIXER_PROFILE_2, BOX.MIXER_TRANSITION].map(hides([own, byHand])), [true, false]);
    // no switch shown (no VTOL, or its logic conditions not read): the plain rows stay, else nothing could switch the profile
    shown = false;
    assert.deepEqual([BOX.MIXER_PROFILE_2, BOX.MIXER_TRANSITION].map(hides([own, empty])), [false, false]);
});

test('logic conditions are read from the FC with their flags', async () => {
    const condition = (i) => Object.fromEntries(Object.entries({ Enabled: 1, ActivatorId: -1, Operation: 2, OperandAType: 1, OperandAValue: 7,
        OperandBType: 0, OperandBValue: 1600, Flags: i === 40 ? 1 : 0 }).map(([k, v]) => [`get${k}`, () => v]));
    const FC = { LOGIC_CONDITIONS: { get: () => Array.from({ length: 64 }, (_, i) => condition(i)) } };
    const readLogicConditionsPlain = cut(read('tabs/servoWizard.js'), 'function readLogicConditionsPlain() {', { FC });
    const list = await cut(read('tabs/vtolSwitch.js'), 'async function readConditions() {', { readLogicConditionsPlain, LC_COUNT: 64, differs, loadLogicConditions: async () => {} })();
    assert.deepEqual([list[39].flags, list[40].flags], [0, 1]);
});

test('every text of the switch built from an id exists in English and German', () => {
    const codes = [...read('js/vtolSwitch.js').matchAll(/code: '([A-Z_]+)'/g)].map((m) => `auxiliaryVtolProblem_${m[1]}`);
    assert.ok(codes.includes('auxiliaryVtolProblem_MODES_AND'));
    const keys = [...codes, ...['fixedWing', 'multirotor', 'hold'].flatMap((k) => [`auxiliaryVtol_${k}`, `auxiliaryVtolHelp_${k}`]),
        'logicWizardOwner_modes_vtolSwitch', 'servoWizardPart_modes', 'servoWizardPart_profile'];
    for (const locale of ['en', 'de']) {
        const texts = JSON.parse(read(`locale/${locale}/messages.json`));
        assert.deepEqual(keys.filter((k) => !texts[k]?.message), [], locale);
    }
});
