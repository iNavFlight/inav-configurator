import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_LOGIC_CONDITION, provisionalMixer, startBuild, presetFor } from '../js/servoWizardGenerator.js';
import { VTOL_BOX, applyVtolSwitch, planVtolSwitch, readVtolSwitch } from '../js/vtolSwitch.js';
import { LAYOUTS } from '../js/vtolMixer.js';
import { generateBuild, tiltRear, tiltConfig, isTiltOrdered, limitTilt, tiltStart, vtolMixers, vtolProfiles, vtolChecks } from '../js/vtolBuild.js';
import dialogEntries from '../js/defaults_dialog_entries.js';
import { FIXED_WING_TUNING, fixedWingKind } from '../js/fixedWingTuning.js';
import { poseTargets } from '../js/servoWizardSession.js';
import { loadMixerModel } from './helpers/mixerModel.mjs';
import { firmwareServo } from './helpers/firmwareServo.mjs';
import { answeredMotorRule } from './helpers/firmwareMotor.mjs';
import { writeProvisionalVtol, writeFinalVtol, restoreVtol, reorderVtolMotors, latestSwitch, vtolSwitchProblems, mixerIo } from '../js/vtolWrite.js';

const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const RANGES = 40;
const emptyRange = () => ({ id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } });
const range = (id, aux, start, end) => ({ id, auxChannelIndex: aux, range: { start, end } });
const motor = (throttle = 0, roll = 0, pitch = 0, yaw = 0) => ({ throttle, roll, pitch, yaw });
const isUsed = (r) => r.range.start < r.range.end;

// Control profile as the first-start dialog leaves it for a fixed wing; the FC answers float32
const dialogControl = () => ({ tpa_on_yaw: 0, tpa_rate: 80, dterm_lpf_hz: 10, d_boost_min: 1, d_boost_max: 1, pitch_rate: 9, yaw_rate: 3,
    fw_p_yaw: 50, fw_turn_assist_pitch_gain: Math.fround(0.4) });

/*
 * The FC: writes go to RAM and, for mixer and control profile, into the active one. Selecting
 * another profile saves and loads the EEPROM; armed it is refused, with an answer. controller: board with the auto transition.
 */
class Fc {
    constructor(change = () => {}, { controller = true } = {}) {
        const settings = () => ({ platform_type: 0, model_preview_type: 3, has_flaps: 1, motor_direction_inverted: 1, motorstop_on_low: 0,
            mixer_control_profile_linking: 0, tailsitter_orientation_offset: 0, mixer_automated_switch: 1, mixer_switch_trans_timer: 0,
            transition_pid_mmix_multiplier_roll: 700, transition_pid_mmix_multiplier_pitch: 800, transition_pid_mmix_multiplier_yaw: 900,
            // 7000: left by an earlier setup, longer than any timer here
            ...(controller ? { mixer_vtol_transition_dynamic_mixer: 1, mixer_vtol_transition_scale_ramp_time_ms: 7000,
                mixer_vtol_manualswitch_autotransition_controller: 1 } : {}) });
        const mixer = () => ({ settings: settings(), motors: Array.from({ length: 12 }, () => motor()), servos: [] });
        this.ram = {
            mixer: 0, control: 2, mixers: [mixer(), mixer()], controls: [0, 1, 2].map(dialogControl),
            shared: { mode_range_logic_operator: 0, gyro_main_lpf_hz: 25, dynamic_gyro_notch_min_hz: 30, nav_wp_radius: 800, ...(controller ? { vtol_autotransition_always: 0,
                vtol_transition_lift_min_percent: 30, vtol_transition_mc_authority_min_percent: 20, vtol_transition_fw_authority_min_percent: 40 } : {}) },
            servoConfig: Array.from({ length: 18 }, () => ({ min: 1000, max: 2000, middle: 1500, rate: 100 })),
            conditions: Array.from({ length: 64 }, () => ({ ...EMPTY_LOGIC_CONDITION })),
            ranges: Array.from({ length: RANGES }, emptyRange),
        };
        change(this.ram);
        this.rom = clone(this.ram);
        this.calls = 0;
        this.fail = () => false; // call number -> 'before' | 'after' its effect
        this.armed = false;
    }

    powerCycle() { this.ram = clone(this.rom); }

    get io() {
        const active = () => this.ram.mixers[this.ram.mixer];
        const settingsOf = (name) => [this.ram.shared, active().settings, this.ram.controls[this.ram.control]].find((s) => name in s);
        const select = (key) => (i) => {
            if (this.armed || this.ram[key] === i) return;
            this.ram[key] = i;
            this.rom = clone(this.ram);
        };
        const calls = {
            isArmed: () => this.armed,
            selectProfile: select('mixer'),
            selectControlProfile: select('control'),
            readProfiles: () => ({ mixer: this.ram.mixer, control: this.ram.control }),
            getSetting: (name) => settingsOf(name)?.[name],
            setSetting: (name, value) => { settingsOf(name)[name] = Math.fround(value); },
            readMotorRules: () => active().motors.map(answeredMotorRule),
            writeMotorRule: ({ index, ...r }) => { active().motors[index] = r; },
            readServoRules: () => active().servos,
            writeServoRules: (rules) => { active().servos = clone(rules); },
            readServoConfig: () => this.ram.servoConfig,
            writeServoConfig: (i, { min, max, middle, rate }) => { this.ram.servoConfig[i] = { min, max, middle, rate }; },
            readConditions: () => this.ram.conditions,
            writeConditions: (list) => list.forEach(({ index, ...c }) => { this.ram.conditions[index] = c; }),
            readRanges: () => this.ram.ranges,
            writeRanges: (list) => { this.ram.ranges = Array.from({ length: RANGES }, (_, i) => clone(list[i] ?? emptyRange())); },
            save: () => { this.rom = clone(this.ram); },
        };
        return Object.fromEntries(Object.entries(calls).map(([name, fn]) => [name, async (...args) => {
            const fails = this.fail(++this.calls);
            if (fails === 'before') throw new Error(`lost at call ${this.calls} ${name}`);
            const result = clone(fn(...args));
            if (fails === 'after') throw new Error(`lost after call ${this.calls} ${name}`);
            return result;
        }]));
    }
}

// Used before: a VTOL switch, a foreign range for MIXER TRANSITION, motors with a hole, hover active
function usedFc(ram) {
    ram.mixer = 1;
    ram.mixers[0].motors[2] = motor(1, 0.5, 0, 0);
    ram.mixers[0].motors[0] = motor(1);
    ram.mixers[1].motors[1] = motor(1, -1, 0.3, -0.2);
    ram.mixers[0].servos = [{ target: 3, input: 0, rate: -70, speed: 5, condition: 4 }];
    ram.mixers[1].servos = [{ target: 4, input: 2, rate: 30, speed: 0, condition: -1 }];
    ram.controls.forEach((c, i) => { c.tpa_rate = [41, 42, 43][i]; c.fw_p_yaw = [50, 52, 53][i]; });
    ram.servoConfig[1] = { min: 900, max: 2100, middle: 1440, rate: -100 };
    const own = planVtolSwitch({ channel: 9, helper: 14, controller: true }, { conditions: ram.conditions, ranges: [], current: null, maxRanges: RANGES });
    own.conditions.forEach(({ index, role, ...c }) => { ram.conditions[index + 3] = c.activatorId >= 0 ? { ...c, activatorId: c.activatorId + 3 } : c; });
    ram.conditions[4].flags = 1; // LATCH, in a slot the new switch takes over
    ram.conditions[40] = { ...EMPTY_LOGIC_CONDITION, flags: 1, enabled: 1, operation: 2, operandAType: 1, operandAValue: 7, operandBValue: 1600 };
    [range(0, 0, 1700, 2100), ...own.ranges, range(VTOL_BOX.MIXER_TRANSITION, 5, 1200, 1500)].forEach((r, i) => { ram.ranges[i] = r; });
    assert.ok(readVtolSwitch(ram.conditions, ram.ranges), 'the fixture has a switch');
}

// A plain two position switch of the user's own on CH 7 (aux 2), as docs/VTOL.md, next to another mode
const MINE = [range(VTOL_BOX.MIXER_PROFILE_2, 2, 1700, 2100), range(VTOL_BOX.MIXER_TRANSITION, 2, 1300, 1700)];
const ARM = range(0, 0, 1700, 2100);
const setRanges = (...ranges) => (ram) => { ranges.forEach((r, i) => { ram.ranges[i] = r; }); };
const handMade = setRanges(ARM, ...MINE);
// The same with everything else of usedFc
function usedOwnFc(ram) {
    usedFc(ram);
    ram.conditions = ram.conditions.map((c, i) => (i === 40 ? c : { ...EMPTY_LOGIC_CONDITION }));
    ram.ranges = Array.from({ length: RANGES }, emptyRange);
    handMade(ram);
}
const RADIO = { channelCount: 16, adjustments: [], rssi: 0 };

// A finished run: every servo identified in order, the second one the wrong way round
function runOf(build) {
    const gen = generateBuild(build);
    assert.ok(gen.ok, JSON.stringify(gen.problems));
    const assignment = gen.surfaces.map((s, i) => ({ surface: s.id, measured: i === 1 ? -1 : 1 }));
    const tilt = Object.fromEntries(gen.surfaces.filter((s) => s.role === 'motorTilt')
        .map((s) => [s.id, { horizontal: 2000, middle: 1500, vertical: 1100 }]));
    const mixers = vtolMixers(gen, assignment, {}, tilt);
    const provisional = provisionalMixer(gen.servoCount).map((r) => ({ ...r, condition: -1 }));
    return { gen, mixers, provisional: vtolProfiles(gen, [provisional, provisional]), profiles: vtolProfiles(gen, mixers.map((m) => m.rules)) };
}

// between: what the user does on the FC after the first write
async function wizard(fc, run, kept = {}, between = () => {}) {
    const keep = (b) => { kept.backup = clone(b); };
    await writeProvisionalVtol({ backup: kept.backup ?? null, profiles: run.provisional, keep }, fc.io);
    fc.powerCycle();
    await between(fc);
    return writeFinalVtol({ backup: clone(kept.backup), profiles: run.profiles, servoConfigs: run.mixers[0].servos,
        conditions: [], kind: fixedWingKind(run.gen.build.tail), radio: RADIO, keep }, fc.io);
}

const plane = startBuild(null, 38);
const wing = startBuild(null, 40);

test('tilt rotor: both profiles, settings and switch as docs/VTOL.md and the concept have them', async () => {
    const fc = new Fc(usedFc);
    await wizard(fc, runOf(plane));
    assert.deepEqual(fc.rom, fc.ram, 'everything is saved');
    const { mixer, control, mixers: [airplane, hover], controls, shared, conditions, ranges, servoConfig } = fc.rom;
    assert.deepEqual([mixer, control], [0, 0]);
    assert.deepEqual(airplane.settings, { platform_type: 1, model_preview_type: 38, has_flaps: 0, motor_direction_inverted: 0, motorstop_on_low: 1,
        mixer_control_profile_linking: 1, tailsitter_orientation_offset: 0, mixer_automated_switch: 0, mixer_switch_trans_timer: 30,
        mixer_vtol_transition_dynamic_mixer: 1, mixer_vtol_transition_scale_ramp_time_ms: 2000, mixer_vtol_manualswitch_autotransition_controller: 1,
        transition_pid_mmix_multiplier_roll: 1000, transition_pid_mmix_multiplier_pitch: 1000, transition_pid_mmix_multiplier_yaw: 1000 });
    assert.deepEqual(hover.settings, { ...airplane.settings, platform_type: 3, model_preview_type: 38, motorstop_on_low: 0,
        mixer_switch_trans_timer: 50, mixer_vtol_transition_scale_ramp_time_ms: 600 });
    const rows = (p) => p.motors.map((m) => [m.throttle, m.roll, m.pitch, m.yaw]).filter((m) => m.some(Boolean));
    assert.deepEqual(rows(airplane), [[1, 0, 0, 0], [1, 0, 0, 0], [-1, 0, 0, 0]]);
    assert.deepEqual(rows(hover), [[1, 1, -0.667, 0], [1, -1, -0.667, 0], [1, 0, 1.333, 0]]);
    // servos 1..6: ailerons, elevator, rudder, tilt left, tilt right
    const of = (p, target) => p.servos.filter((r) => r.target === target).map((r) => [r.input, r.rate, r.speed]);
    assert.deepEqual(of(airplane, 5), [[29, 100, 0]]);
    assert.deepEqual(of(airplane, 6), [[29, 100, 0]]);
    assert.deepEqual(of(hover, 5), [[29, -80, 0], [38, 80, 0], [2, -22, 0]]);
    assert.deepEqual(of(hover, 6), [[29, -80, 0], [38, 80, 0], [2, 22, 0]]);
    assert.deepEqual(servoConfig[5], { min: 1000, middle: 1500, max: 2000, rate: 100 });
    assert.equal(servoConfig[2].rate, -100);
    assert.deepEqual(controls.map((c) => c.tpa_on_yaw), [0, 1, 0]);
    assert.equal(shared.vtol_autotransition_always, 1);
    const own = readVtolSwitch(conditions, ranges);
    assert.deepEqual([own.channel, own.low, own.high, own.controller, own.slots.length], [9, 1300, 1700, true, 5]);
    assert.equal(conditions.filter((c) => c.enabled).length, 6, 'the old switch is gone, the condition of the user is not');
    assert.deepEqual(ranges.filter((r) => isUsed(r) && r.id === VTOL_BOX.MIXER_TRANSITION), []);
    assert.deepEqual(ranges[0], range(0, 0, 1700, 2100));
});

test('apply keeps the VTOL switch the FC had, and makes none up without one', async () => {
    // the switch of usedFc: CH 9, positions at the defaults 1300 / 1700
    const fc = new Fc(usedFc);
    await wizard(fc, runOf(plane));
    const after = readVtolSwitch(fc.rom.conditions, fc.rom.ranges);
    assert.deepEqual([after.channel, after.low, after.high, after.controller], [9, 1300, 1700, true]);

    // without a switch: no switch, no range of its modes, the range of the user stays
    const bare = new Fc(setRanges(ARM));
    await wizard(bare, runOf(plane));
    assert.equal(bare.rom.mixers[0].settings.model_preview_type, 38);
    assert.equal(readVtolSwitch(bare.rom.conditions, bare.rom.ranges), null);
    assert.deepEqual(bare.rom.ranges.filter(isUsed), [range(0, 0, 1700, 2100)]);
    assert.deepEqual(bare.rom.conditions.filter((c) => c.enabled), [], 'no logic condition of a switch');
    assert.equal(bare.rom.mixers[1].settings.platform_type, 3, 'the profiles are written all the same');
});

test('apply writes the switch anew on its channel and slots, also where another mode or a condition of the user\'s uses them', async () => {
    const slotsAfter = async (more) => {
        const fc = new Fc((ram) => { usedFc(ram); more(ram); });
        await wizard(fc, runOf(plane));
        return { fc, own: readVtolSwitch(fc.rom.conditions, fc.rom.ranges) };
    };
    const { own: plain } = await slotsAfter(() => {});
    const angle = range(1, 4, 1700, 2100);   // CH 9, the channel of the switch
    const { fc, own } = await slotsAfter((ram) => {
        ram.ranges[RANGES - 1] = angle;
        // active while a slot of the old switch is that the new one takes again
        const shared = readVtolSwitch(ram.conditions, ram.ranges).slots.find((i) => plain.slots.includes(i));
        assert.ok(shared >= 0);
        ram.conditions[41] = { ...EMPTY_LOGIC_CONDITION, enabled: 1, activatorId: shared, operation: 1, operandAType: 1, operandAValue: 7, operandBValue: 1600 };
    });
    assert.deepEqual([own.channel, own.slots], [9, plain.slots]);
    assert.ok(fc.rom.ranges.some((r) => JSON.stringify(r) === JSON.stringify(angle)), 'the other mode stays');
});

test('a profile switch of the user\'s own (Modes tab) survives apply, also when apply fails', async () => {
    const fc = new Fc(handMade);
    await wizard(fc, runOf(plane));
    assert.deepEqual(fc.rom.ranges.filter(isUsed), [ARM, ...MINE]);
    assert.equal(readVtolSwitch(fc.rom.conditions, fc.rom.ranges), null, 'none of ours made up');
    assert.deepEqual([fc.rom.mixer, fc.rom.mixers[1].settings.platform_type], [0, 3]);

    // next to a switch of ours only the foreign range counts as the user's own
    const used = new Fc(usedFc).ram;
    const found = (ranges) => latestSwitch({ logicConditions: used.conditions, ranges }, null);
    assert.equal(found(used.ranges).current.channel, 9);
    assert.deepEqual(found(used.ranges).own, [range(VTOL_BOX.MIXER_TRANSITION, 5, 1200, 1500)]);
    assert.deepEqual([found([ARM]).current, found([ARM]).own, found([ARM]).ranges], [null, [], [ARM]]);

    // the last write fails at its end: everything back, the switch of the user too
    const { count } = await (async () => { const f = new Fc(handMade); await wizard(f, runOf(plane)); return { count: f.calls }; })();
    const failing = new Fc(handMade);
    failing.fail = (i) => i === count && 'before';
    const e = await wizard(failing, runOf(plane)).then(() => null, (x) => x);
    assert.ok(e?.restored, e?.message);
    assert.deepEqual(failing.rom.ranges.filter(isUsed), [ARM, ...MINE]);
});

test('with the switch in the hover position while apply writes the modes, the airplane profile is the one saved', async () => {
    // the radio selects the hover profile as soon as a range for it is there (mixer_profile.c
    // outputProfileHotSwitch, RAM only), here at once, before the save that follows
    class HoverRadio extends Fc {
        get io() {
            const io = super.io;
            return { ...io, writeRanges: async (list) => {
                await io.writeRanges(list);
                if (this.ram.ranges.some((r) => r.id === VTOL_BOX.MIXER_PROFILE_2 && isUsed(r))) this.ram.mixer = 1;
            } };
        }
    }
    for (const [name, change] of [['our switch', usedFc], ['a switch of the user\'s own', handMade]]) {
        const fc = new HoverRadio(change);
        await wizard(fc, runOf(plane));
        assert.equal(fc.rom.ranges.some((r) => r.id === VTOL_BOX.MIXER_PROFILE_2 && isUsed(r)), true, `${name}: written`);
        assert.equal(fc.rom.mixer, 0, `${name}: saved in the airplane profile`);
    }
});

test('tail sitter on a board without the controller: timed switch, offset in hover only', async () => {
    const fc = new Fc(usedFc, { controller: false });
    await wizard(fc, runOf(wing));
    const { mixers: [airplane, hover], conditions, ranges } = fc.rom;
    assert.deepEqual([airplane, hover].map((p) => p.settings.tailsitter_orientation_offset), [0, 1]);
    assert.deepEqual([airplane, hover].map((p) => p.settings.platform_type), [1, 3]);
    assert.deepEqual(hover.servos.map((r) => [r.target, r.input, r.rate]), [[1, 2, -100], [1, 1, -100], [2, 2, 100], [2, 1, -100]]);
    const own = readVtolSwitch(conditions, ranges);
    assert.deepEqual([own.controller, own.slots.length], [false, 15]);
});

// Number of calls of an uninterrupted run
async function countCalls(build, used) {
    const fc = new Fc(used);
    await wizard(fc, runOf(build));
    return { count: fc.calls, end: fc.rom };
}

for (const [name, build, used] of [['tilt rotor', plane, usedFc], ['tail sitter', wing, usedFc],
    ['tilt rotor, a switch of the user\'s own', plane, usedOwnFc], ['tail sitter, a switch of the user\'s own', wing, usedOwnFc]]) {
    const run = runOf(build);

    test(`${name}: an error at any call brings both profiles and everything else back`, async () => {
        const { count } = await countCalls(build, used);
        assert.ok(count > 200, `${count} calls`);
        const before = new Fc(used).rom;
        for (const when of ['before', 'after']) {
            for (let n = 1; n <= count; n++) {
                const fc = new Fc(used);
                fc.fail = (i) => i === n && when;
                const kept = {};
                const e = await wizard(fc, run, kept).then(() => null, (x) => x);
                assert.ok(e, `call ${n} fails`);
                assert.ok(!e.restoreFailed, `${e.message}: ${e.restoreFailed?.message}`);
                if (e.restored) assert.deepEqual(fc.rom, before, `${when} call ${n}: ${e.message}`);
                // not restored: the final write had not begun, or nothing was written at all
                else if (fc.rom.mixers[0].settings.model_preview_type !== before.mixers[0].settings.model_preview_type) {
                    await restoreVtol(kept.backup, fc.io);
                    assert.deepEqual(fc.rom, before, `${when} call ${n}: ${e.message}`);
                } else assert.deepEqual(fc.rom, before, `${when} call ${n}: ${e.message}`);
            }
        }
    });

    test(`${name}: after a lost connection at any call the kept backup restores, or the run goes on`, async () => {
        const { count, end } = await countCalls(build, used);
        const before = new Fc(used).rom;
        for (let n = 1; n <= count; n++) {
            for (const restarted of [true, false]) {
                for (const next of ['restore', 'continue']) {
                    const fc = new Fc(used);
                    fc.fail = (i) => i >= n && 'before';
                    const kept = {};
                    await assert.rejects(wizard(fc, run, kept));
                    fc.fail = () => false;
                    if (restarted) fc.powerCycle();
                    const at = `call ${n}, ${restarted ? 'power cycle' : 'still powered'}, ${next}`;
                    if (!kept.backup) assert.deepEqual(fc.rom, before, at);
                    else if (next === 'restore') {
                        await restoreVtol(kept.backup, fc.io);
                        assert.deepEqual(fc.rom, before, at);
                    } else {
                        await wizard(fc, run, kept);
                        assert.deepEqual(fc.rom, end, at);
                    }
                }
            }
        }
    });
}

/* ---------------- whose switch, and what it means afterwards ---------------- */

// As the Modes tab of this branch sets it (tabs/vtolSwitch.js write)
const modesTab = (wanted) => async (fc) => {
    const ranges = (await fc.io.readRanges()).filter(isUsed);
    await applyVtolSwitch(wanted, { conditions: await fc.io.readConditions(), current: null, others: ranges, ranges, maxRanges: RANGES, profile: 0, rules: [], ...RADIO }, fc.io);
};
const SET_SINCE = [
    ['made by hand', async (fc) => { await fc.io.writeRanges([ARM, ...MINE]); await fc.io.save(); }, (rom) => {
        assert.deepEqual(rom.ranges.filter(isUsed), [ARM, ...MINE]);
        assert.equal(readVtolSwitch(rom.conditions, rom.ranges), null);
        assert.equal(rom.conditions.filter((c) => c.enabled && c !== rom.conditions[40]).length, 0, 'no condition of the old switch');
    }],
    ['of the Modes tab', modesTab({ channel: 10, low: 1250, high: 1650 }), (rom) => {
        const { channel, low, high, slots } = readVtolSwitch(rom.conditions, rom.ranges);
        assert.deepEqual([channel, low, high], [10, 1250, 1650]);
        assert.equal(rom.conditions.filter((c, i) => c.enabled && i !== 40).length, slots.length, 'its conditions once, none left behind');
        assert.equal(rom.ranges.filter((r) => isUsed(r) && r.id !== 0).length, 5, 'ranges of the controller variant once, none left behind');
    }],
];

for (const [name, between, check] of SET_SINCE) {
    for (const [before, used] of [['none', setRanges(ARM)], ['ours', usedFc], ['one of the user\'s own', usedOwnFc]]) {
        test(`a switch ${name}, set between the two writes, before the run ${before}: apply keeps it`, async () => {
            const fc = new Fc(used);
            await wizard(fc, runOf(plane), {}, between);
            assert.deepEqual(fc.rom, fc.ram, 'everything is saved');
            check(fc.rom);
        });
    }

    test(`a switch ${name}, set between the two writes: an apply cut off at any call goes on with it, a restore with the one before`, async () => {
        const run = runOf(plane);
        let start;
        const whole = new Fc(usedFc);
        await wizard(whole, run, {}, async (f) => { await between(f); start = f.calls; });
        const before = new Fc(usedFc).rom;
        for (let n = start + 1; n <= whole.calls; n++) {
            for (const restarted of [true, false]) {
                for (const next of ['restore', 'continue']) {
                    const fc = new Fc(usedFc);
                    const kept = {};
                    await assert.rejects(wizard(fc, run, kept, async (f) => { await between(f); f.fail = (i) => i >= n && 'before'; }));
                    fc.fail = () => false;
                    if (restarted) fc.powerCycle();
                    if (next === 'restore') {
                        await restoreVtol(kept.backup, fc.io);
                        assert.deepEqual(fc.rom, before, `call ${n}, restore`);
                    } else if (kept.backup.later) {
                        await wizard(fc, run, kept);
                        assert.deepEqual(fc.rom, whole.rom, `call ${n}, continue`);
                    } else {
                        // cut off while still reading: the page goes on without the first write
                        assert.ok(n <= start + 3, `call ${n}: the switch is in the backup before the first write`);
                        check(fc.rom);
                    }
                }
            }
        }
    });
}

test('modes and logic conditions changed between the two writes: an apply cut off at any call goes on with them', async () => {
    // ARM to CH 12, a PREARM, and a condition that drives the channel of the own switch
    const [PREARM, DRIVER] = [51, { ...EMPTY_LOGIC_CONDITION, enabled: 1, operation: 37, operandAType: 0, operandAValue: 14, operandBValue: 1900 }];
    const modes = [range(0, 7, 1700, 2100), range(PREARM, 8, 1700, 2100)];
    const own = range(VTOL_BOX.MIXER_PROFILE_2, 9, 1700, 2100);
    for (const [name, ranges] of [['with a switch', [...modes, own]], ['without', modes]]) {
        const change = async (fc) => {
            await fc.io.writeRanges(ranges);
            await fc.io.writeConditions([{ index: 50, ...DRIVER }]);
            await fc.io.save();
        };
        const run = runOf(plane);
        let start;
        const whole = new Fc(handMade);
        await wizard(whole, run, {}, async (f) => { await change(f); start = f.calls; });
        assert.deepEqual(whole.rom.ranges.filter(isUsed), name === 'without' ? [...modes, ...MINE] : ranges, name);
        for (let n = start + 4; n <= whole.calls; n++) {
            const fc = new Fc(handMade);
            const kept = {};
            await assert.rejects(wizard(fc, run, kept, async (f) => { await change(f); f.fail = (i) => i >= n && 'before'; }));
            fc.fail = () => false;
            fc.powerCycle();
            await wizard(fc, run, kept);
            assert.deepEqual(fc.rom, whole.rom, `${name}, call ${n}`);
            assert.equal(fc.rom.conditions[50].operandBValue, 1900);
        }
    }

    // kept is what the FC had, not what the last write adds
    const fc = new Fc(handMade);
    let backup = null;
    const keep = (b) => { backup = b; };
    const run = runOf(plane);
    await writeProvisionalVtol({ backup, profiles: run.provisional, keep }, fc.io);
    await writeFinalVtol({ backup, profiles: run.profiles, servoConfigs: run.mixers[0].servos, conditions: [{ index: 45, ...DRIVER }], kind: fixedWingKind(plane.tail), radio: RADIO, keep }, fc.io);
    assert.deepEqual([fc.rom.conditions[45].enabled, backup.later.conditions[45].enabled], [1, EMPTY_LOGIC_CONDITION.enabled]);
});

test('tail sitter: a timed VTOL switch keeps its times', async () => {
    const timed = (ram) => {
        const plan = planVtolSwitch({ channel: 9, helper: 14, controller: false, toFixedWing: 9000, toHover: 4000 },
            { conditions: ram.conditions, ranges: [], current: null, maxRanges: RANGES });
        plan.conditions.forEach(({ index, ...c }) => { ram.conditions[index] = c; });
        plan.ranges.forEach((r, i) => { ram.ranges[i] = r; });
    };
    const times = (fc) => { const s = readVtolSwitch(fc.rom.conditions, fc.rom.ranges); return [s.controller, s.toFixedWing, s.toHover]; };
    const fc = new Fc(timed);
    assert.deepEqual(times(fc), [false, 9000, 4000]);
    await wizard(fc, runOf(wing));
    assert.deepEqual(times(fc), [false, 9000, 4000]);
    const controlled = new Fc(usedFc); // no times of its own: those of the profiles
    await wizard(controlled, runOf(wing));
    assert.equal(times(controlled)[0], false);
    assert.ok(times(controlled)[1] > 0 && times(controlled)[2] > 0);
});

test('MIXER TRANSITION alone is no switch, and takes the place of none', () => {
    const { conditions } = new Fc().ram;
    const state = (...ranges) => ({ logicConditions: conditions, ranges, profiles: [0, 1].map((platform_type) => ({ settings: { platform_type } })) });
    const [profile2, transition] = MINE;
    const moved = range(VTOL_BOX.MIXER_TRANSITION, 6, 1300, 1700);
    const seenOf = (now, backup) => { const { found, own, swapped } = latestSwitch(now, backup); return [found, own, swapped]; };
    assert.deepEqual(seenOf(state(transition), null), [false, [transition], false]);
    assert.deepEqual(seenOf(state(), state(transition)), [false, [transition], false], 'kept all the same');
    assert.deepEqual(seenOf(state(moved), state(profile2, transition)), [true, [profile2, moved], true]);
    assert.deepEqual(seenOf(state(profile2), state(...MINE)), [true, [profile2], false], 'a new switch replaces all of the old one');
});

test('profiles the other way round before the run: the switch from then means the opposite, one set since does not', () => {
    const { conditions } = new Fc().ram;
    const backupOf = (first, second, ranges = MINE, logicConditions = conditions) => ({ logicConditions, ranges, profiles: [first, second].map((platform_type) => ({ settings: { platform_type } })) });
    const swapped = (backup, now = []) => latestSwitch({ logicConditions: conditions, ranges: now }, backup).swapped;
    const [MULTIROTOR, AIRPLANE, TRICOPTER] = [0, 1, 3];
    assert.equal(swapped(backupOf(MULTIROTOR, AIRPLANE)), true);
    assert.equal(swapped(backupOf(TRICOPTER, AIRPLANE)), true);
    assert.equal(swapped(backupOf(AIRPLANE, MULTIROTOR)), false, 'the order of the wizard');
    assert.equal(swapped(backupOf(MULTIROTOR, MULTIROTOR)), false, 'defaults');
    assert.equal(swapped(backupOf(AIRPLANE, AIRPLANE)), false);
    assert.equal(swapped(backupOf(MULTIROTOR, AIRPLANE, [ARM])), false, 'no switch');
    assert.equal(swapped(backupOf(MULTIROTOR, AIRPLANE), MINE), false, 'set after the profiles were written');
    assert.equal(swapped({ ...backupOf(MULTIROTOR, AIRPLANE), later: { current: null, own: MINE, swapped: false } }), false, 'the same, continued after a cut off apply');
    const used = new Fc(usedFc).ram;
    assert.equal(swapped(backupOf(MULTIROTOR, AIRPLANE, used.ranges, used.conditions)), true, 'ours');
    assert.deepEqual([swapped(null, MINE), swapped({ logicConditions: conditions, ranges: MINE })], [false, false], 'profiles not known yet');
});

test('profiles the other way round before the run: still told after an apply that was cut off', async () => {
    const run = runOf(plane);
    for (const [name, used] of [['own', handMade], ['ours', usedFc]]) {
        const fc = new Fc((ram) => { used(ram); [0, 1].forEach((platform, i) => { ram.mixers[i].settings.platform_type = platform; }); });
        const kept = {};
        const swapped = async () => latestSwitch({ logicConditions: await fc.io.readConditions(), ranges: await fc.io.readRanges() }, kept.backup).swapped;
        const told = [];
        for (let round = 0; round < 3; round++) {
            await assert.rejects(wizard(fc, run, kept, async (f) => {
                told.push(await swapped());
                const from = f.calls + 20;
                f.fail = (i) => i >= from && 'before';
            }));
            fc.fail = () => false;
            fc.powerCycle();
        }
        assert.deepEqual(told, [true, true, true], name);
        await modesTab({ channel: 10, low: 1250, high: 1650 })(fc);
        assert.equal(await swapped(), false, `${name}: set since`);
    }
});

test('tail sitter: the transition controller of the firmware ends off whatever switch it has, and a restore brings it back', async () => {
    const ALWAYS = 'vtol_autotransition_always';
    const MANUAL = 'mixer_vtol_manualswitch_autotransition_controller';
    const on = (used) => (ram) => { used(ram); ram.shared[ALWAYS] = 1; };
    const values = ({ shared, mixers }) => [shared[ALWAYS], ...mixers.map((m) => m.settings[MANUAL])];
    for (const [name, used] of [['own switch', handMade], ['no switch', () => {}], ['ours', usedFc]]) {
        const fc = new Fc(on(used));
        const kept = {};
        const { autotransition } = await wizard(fc, runOf(wing), kept);
        assert.deepEqual([values(fc.rom), autotransition], [[0, 0, 0], true], name);
        await restoreVtol(kept.backup, fc.io);
        assert.deepEqual(fc.rom, new Fc(on(used)).rom, name);
    }
    // each of the two alone is told, none is not
    const alone = (always, manual) => new Fc((ram) => { ram.shared[ALWAYS] = always; ram.mixers[1].settings[MANUAL] = manual; ram.mixers[0].settings[MANUAL] = 0; });
    for (const [always, manual] of [[1, 0], [0, 1], [0, 0]]) {
        assert.equal((await wizard(alone(always, manual), runOf(wing))).autotransition, !!(always || manual), `${always} ${manual}`);
    }
    const old = new Fc(handMade, { controller: false });
    assert.equal((await wizard(old, runOf(wing))).autotransition, false);
    assert.ok(!(MANUAL in old.rom.mixers[0].settings) && !(ALWAYS in old.rom.shared), 'a board without them gets none');
    // told too if an apply that was cut off had already turned it off
    const cut = new Fc(on(handMade));
    const kept = {};
    await writeProvisionalVtol({ backup: null, profiles: runOf(wing).provisional, keep: (b) => { kept.backup = clone(b); } }, cut.io);
    cut.ram.shared[ALWAYS] = 0;
    cut.rom.shared[ALWAYS] = 0;
    assert.equal((await wizard(cut, runOf(wing), kept)).autotransition, true);
    const tilt = new Fc(on(handMade));
    assert.equal((await wizard(tilt, runOf(plane))).autotransition, false);
    assert.deepEqual(values(tilt.rom), [1, 1, 1], 'a tilt rotor keeps its values');
});

/* ---------------- transition ---------------- */

const DYNAMIC = 'mixer_vtol_transition_dynamic_mixer';
const RAMP = 'mixer_vtol_transition_scale_ramp_time_ms';
const TIMER = 'mixer_switch_trans_timer';
const MINIMUM = ['vtol_transition_lift_min_percent', 'vtol_transition_mc_authority_min_percent', 'vtol_transition_fw_authority_min_percent'];
const transition = (rom) => rom.mixers.map(({ settings: s }) => [s[DYNAMIC], s[RAMP], s[TIMER]]);
const timers = (used, airplane, hover) => (ram) => {
    used(ram);
    ram.mixers[0].settings[TIMER] = airplane;
    ram.mixers[1].settings[TIMER] = hover;
};

test('transition of a tilt rotor: the ramp ends before the timer of its profile, which stays the user\'s', async () => {
    // [timers in 0.1 s] -> [ramps in ms]: 80 % of the timer, 2000 and 600 at most; 0 becomes 30 and 50
    for (const [[airplane, hover], [toHover, toAirplane], kept] of [[[50, 50], [2000, 600]], [[100, 200], [2000, 600]], [[20, 10], [1600, 600]],
        [[24, 7], [1920, 560]], [[1, 1], [80, 80]], [[0, 0], [2000, 600], [30, 50]], [[0, 30], [2000, 600], [30, 30]], [[50, 0], [2000, 600], [50, 50]]]) {
        for (const [name, used] of [['ours', usedFc], ['own switch', handMade], ['no switch', () => {}]]) {
            const fc = new Fc(timers(used, airplane, hover));
            const { fullPower } = await wizard(fc, runOf(plane));
            const [a, h] = kept ?? [airplane, hover];
            assert.deepEqual(transition(fc.rom), [[1, toHover, a], [1, toAirplane, h]], `${name} ${airplane} ${hover}`);
            assert.deepEqual([MINIMUM.map((k) => fc.rom.shared[k]), fullPower], [[100, 100, 100], true], name);
        }
    }
    // the timer counts as it is at the last write
    const fc = new Fc(timers(handMade, 50, 50));
    await wizard(fc, runOf(plane), {}, (f) => { f.ram.mixers[0].settings[TIMER] = 15; f.rom.mixers[0].settings[TIMER] = 15; });
    assert.deepEqual(transition(fc.rom), [[1, 1200, 15], [1, 600, 50]]);
    assert.equal((await wizard(fc, runOf(plane))).fullPower, false, 'nothing to tell the second time');
});

test('transition: a setup of the previous version keeps 5 s in both profiles, one of this version its 3 s to hover', async () => {
    for (const [name, before, want] of [['previous', [50, 50], [50, 50]], ['this one', [30, 50], [30, 50]], ['none', [0, 0], [30, 50]]]) {
        const fc = new Fc(timers(usedFc, ...before));
        for (const run of [1, 2]) {
            await wizard(fc, runOf(plane));
            assert.deepEqual(transition(fc.rom), [[1, 2000, want[0]], [1, 600, want[1]]], `${name}, run ${run}`);
        }
    }
});

test('timers of a VTOL without tilting motors: 5 s both ways with a switch of ours, else as they were', async () => {
    const written = async (build, used, ...before) => {
        const fc = new Fc(timers(used, ...before));
        await wizard(fc, runOf(build));
        return fc.rom.mixers.map((m) => m.settings[TIMER]);
    };
    const quadplane = startBuild(null, 45);
    assert.deepEqual(await written(quadplane, usedFc, 0, 0), [50, 50], 'the 7 s ramp and the dynamic mixer of before the run are gone by then');
    assert.deepEqual(await written(quadplane, usedFc, 0, 70), [50, 70]);
    assert.deepEqual(await written(quadplane, usedFc, 40, 40), [40, 40]);
    assert.deepEqual(await written(quadplane, handMade, 0, 0), [0, 0]);
    // the front motors tilt: a tilt rotor
    const hybrid = startBuild(null, 45);
    hybrid.vtol.motors = { ...hybrid.vtol.motors, frontL: { tilt: 'forward' }, frontR: { tilt: 'forward' } };
    assert.deepEqual(await written(hybrid, usedFc, 0, 0), [30, 50]);
    for (const preset of [40, 41, 44]) assert.deepEqual(await written(startBuild(null, preset), usedFc, 0, 0), [0, 0], `tail sitter ${preset}: timed`);
});

test('a switch set later in the Modes tab: the timers the wizard gives this VTOL', async () => {
    for (const [preset, want] of [[38, [30, 50]], [39, [30, 50]], [45, [50, 50]], [40, [0, 0]], [44, [0, 0]]]) {
        const fc = new Fc();
        await wizard(fc, runOf(startBuild(null, preset)));
        // a tilt rotor has its timers from the wizard; back to the default they are set the same
        fc.ram.mixers.forEach((m) => { m.settings[TIMER] = 0; });
        fc.rom = clone(fc.ram);
        await applyVtolSwitch({ channel: 8, low: 1300, high: 1700 }, { conditions: clone(fc.ram.conditions), current: null, others: [], ranges: [], maxRanges: RANGES, profile: 0, rules: [], ...RADIO }, fc.io);
        assert.deepEqual(fc.rom.mixers.map((m) => m.settings[TIMER]), want, `preset ${preset}`);
    }
});

test('a tail sitter set up after a tilt rotor: the timed switch does not take over its time to hover', async () => {
    const fc = new Fc(timers(usedFc, 0, 0)); // with a switch of ours
    await wizard(fc, runOf(plane));
    assert.deepEqual(fc.rom.mixers.map((m) => m.settings[TIMER]), [30, 50]);
    await wizard(fc, runOf(wing));
    const own = readVtolSwitch(fc.rom.conditions, fc.rom.ranges);
    assert.deepEqual([own.controller, own.toFixedWing, own.toHover], [false, 5000, 2000]);
    assert.deepEqual(fc.rom.mixers.map((m) => m.settings[TIMER]), [30, 50], 'left as they are');
});

test('transition: every layout with a tilting motor has the ramp, the others neither it nor the dynamic mixer', async () => {
    const hybrid = startBuild(null, 45);
    hybrid.vtol.motors = { ...hybrid.vtol.motors, frontL: { tilt: 'forward' }, frontR: { tilt: 'forward' } };
    for (const [name, build, tilts] of [['tilt tricopter', plane, true], ['tilt quad', startBuild(null, 39), true], ['quadplane, front motors tilt', hybrid, true],
        ['quadplane', startBuild(null, 45), false], ['tail sitter', wing, false], ['X-wing', startBuild(null, 44), false]]) {
        const fc = new Fc(timers(handMade, 50, 50));
        const { fullPower } = await wizard(fc, runOf(build));
        assert.deepEqual(transition(fc.rom), tilts ? [[1, 2000, 50], [1, 600, 50]] : [[0, 0, 50], [0, 0, 50]], name);
        assert.deepEqual([MINIMUM.map((k) => fc.rom.shared[k]), fullPower], [tilts ? [100, 100, 100] : [30, 20, 40], tilts], name);
    }
});

test('transition: a restore after the whole run brings the values of the earlier setup back', async () => {
    const used = timers(usedFc, 20, 0);
    const fc = new Fc(used);
    const kept = {};
    await wizard(fc, runOf(plane), kept);
    assert.deepEqual(transition(fc.rom), [[1, 1600, 20], [1, 600, 50]]);
    await restoreVtol(kept.backup, fc.io);
    assert.deepEqual(transition(fc.rom), [[1, 7000, 20], [1, 7000, 0]], 'as it was, not fitted to the timer');
    assert.deepEqual(MINIMUM.map((k) => fc.rom.shared[k]), [30, 20, 40]);
    assert.deepEqual(fc.rom, new Fc(used).rom);
});

/*
 * A run begun before the wizard wrote the ramp and the minimums: its backup does not have them, and
 * its first write left them alone. The timeout is only read.
 */
const TIMEOUT = 'mixer_vtol_transition_airspeed_timeout_ms';
const NEW_SETTINGS = [RAMP, TIMEOUT, ...MINIMUM];
function oldBackup(backup) {
    const b = clone(backup);
    [b.settings, ...b.profiles.map((p) => p.settings)].forEach((s) => NEW_SETTINGS.forEach((name) => { delete s[name]; }));
    return b;
}
const differentRamps = (ram) => {
    usedFc(ram);
    ram.mixers.forEach((m, i) => Object.assign(m.settings, { [RAMP]: [7000, 3000][i], [TIMEOUT]: [0, 9000][i] }));
};
const oldProvisional = (run) => run.provisional.map((p) => {
    const { [RAMP]: ramp, ...settings } = p.settings;
    return { ...p, settings: { ...settings, [DYNAMIC]: 0 } };
});

for (const [name, again] of [['written again', true], ['going on with the checks', false]]) {
    test(`a run of an older version, ${name}: cut off at any call, a restore brings the settings back its backup did not have`, async () => {
        const run = runOf(plane);
        const before = new Fc(differentRamps).rom;
        // the FC and the backup as the older version left them; fail from call n on, counted from here
        const goOn = async (n) => {
            const fc = new Fc(differentRamps);
            const kept = {};
            const keep = (b) => { kept.backup = clone(b); };
            await writeProvisionalVtol({ backup: null, profiles: oldProvisional(run), keep }, fc.io);
            assert.deepEqual(transition(fc.rom).map((v) => v[1]), [7000, 3000]);
            kept.backup = oldBackup(kept.backup);
            const start = fc.calls;
            fc.fail = (i) => i >= start + n && 'before';
            const end = again ? wizard(fc, run, kept) : writeFinalVtol({ backup: clone(kept.backup), profiles: run.profiles, servoConfigs: run.mixers[0].servos,
                conditions: [], kind: fixedWingKind(run.gen.build.tail), radio: RADIO, keep }, fc.io);
            const error = await end.then(() => null, (e) => e);
            fc.fail = () => false;
            return { fc, kept, error, calls: fc.calls - start };
        };
        const whole = await goOn(Infinity);
        assert.equal(whole.error, null);
        assert.deepEqual(transition(whole.fc.rom), [[1, 2000, 30], [1, 600, 50]]);
        assert.deepEqual(whole.fc.rom.mixers.map((m) => m.settings[TIMEOUT]), [0, 9000]);
        assert.deepEqual(whole.kept.backup.profiles.map((p) => p.settings[TIMEOUT]), [0, 9000], 'for the note on the apply page');
        await restoreVtol(whole.kept.backup, whole.fc.io);
        assert.deepEqual(whole.fc.rom, before, 'after the whole run');
        for (let n = 1; n <= whole.calls; n++) {
            const { fc, kept, error } = await goOn(n);
            assert.ok(error, `call ${n}`);
            await restoreVtol(kept.backup, fc.io);
            assert.deepEqual(fc.rom, before, `call ${n}`);
        }
    });
}

test('transition: a tilt rotor on a board without the controller is written without its settings', async () => {
    const fc = new Fc(timers(usedFc, 0, 0), { controller: false });
    const kept = {};
    const before = clone(fc.rom);
    const { fullPower } = await wizard(fc, runOf(plane), kept);
    assert.equal(fullPower, false);
    assert.deepEqual(fc.rom.mixers.map((m) => m.settings.platform_type), [1, 3]);
    const names = Object.keys({ ...fc.rom.shared, ...fc.rom.mixers[0].settings, ...fc.rom.mixers[1].settings });
    assert.deepEqual(names.filter((n) => /^(mixer_)?vtol_/.test(n)), []);
    assert.deepEqual(fc.rom.mixers.map((m) => m.settings[TIMER]), [0, 0], 'the timer would only make the switch slower there');
    const own = readVtolSwitch(fc.rom.conditions, fc.rom.ranges);
    assert.deepEqual([own.controller, own.toHover], [false, 2000]);
    await restoreVtol(kept.backup, fc.io);
    assert.deepEqual(fc.rom, before);
});

/* ---------------- motor reorder of a finished VTOL ---------------- */

async function builtFc(build, hoverActive = false) {
    const fc = new Fc(usedFc);
    await wizard(fc, runOf(build));
    if (hoverActive) await fc.io.selectProfile(1);
    fc.calls = 0;
    return fc;
}
// Every state the FC saved from now on (a profile change saves too)
function savedStates(fc) {
    const states = [];
    let rom = fc.rom;
    Object.defineProperty(fc, 'rom', { get: () => rom, set: (value) => { rom = value; states.push(clone(value)); } });
    return states;
}
// What the dialog saw: the used rules of airplane and hover
const seen = (fc) => fc.rom.mixers.map((m) => m.motors.filter((r) => r.throttle !== 0));
const reorderOf = (fc, assignment, expected = seen(fc), kept = {}) => reorderVtolMotors({ assignment, expected, keep: (b) => { kept.backup = clone(b); } }, fc.io);

for (const [name, id, assignment] of [['tilt rotor, 3 motors', 38, [2, 0, 1]], ['tail sitter X-wing', 44, [3, 2, 0, 1]]]) {
    for (const hoverActive of [false, true]) {
        test(`reorder ${name}${hoverActive ? ', hover active' : ''}: one order for both profiles, nothing else changes`, async () => {
            const fc = await builtFc(startBuild(null, id), hoverActive);
            const before = clone(fc.rom);
            await reorderOf(fc, assignment);
            assert.deepEqual(fc.rom, fc.ram, 'everything is saved');
            const expected = clone(before);
            expected.mixers.forEach((m, i) => assignment.forEach((position, output) => { m.motors[output] = before.mixers[i].motors[position]; }));
            assert.deepEqual(fc.rom, expected);
            assert.notDeepEqual(fc.rom.mixers[0].motors, before.mixers[0].motors, 'the airplane profile has changed too');
        });
    }

    test(`reorder ${name}: an error at any call brings everything back, and no profile is saved half written meanwhile`, async () => {
        const counter = await builtFc(startBuild(null, id));
        await reorderOf(counter, assignment);
        const count = counter.calls;
        const before = (await builtFc(startBuild(null, id))).rom;
        const complete = (motors, i) => [before, counter.rom].some((rom) => JSON.stringify(rom.mixers[i].motors) === JSON.stringify(motors));
        for (const when of ['before', 'after']) {
            for (let n = 1; n <= count; n++) {
                const fc = await builtFc(startBuild(null, id));
                const saved = savedStates(fc);
                fc.fail = (i) => i === n && when;
                const e = await reorderOf(fc, assignment).then(() => null, (x) => x);
                assert.ok(e, `${when} call ${n} fails`);
                assert.ok(!e.restoreFailed, `${e.message}: ${e.restoreFailed?.message}`);
                assert.deepEqual(fc.rom, before, `${when} call ${n}: ${e.message}`);
                saved.forEach((rom) => rom.mixers.forEach((m, i) => assert.ok(complete(m.motors, i), `${when} call ${n}: profile ${i} saved half written`)));
            }
        }
    });

    test(`reorder ${name}: after a lost connection at any call the kept backup restores`, async () => {
        const counter = await builtFc(startBuild(null, id));
        await reorderOf(counter, assignment);
        const before = (await builtFc(startBuild(null, id))).rom;
        let mixedUp = 0;
        for (let n = 1; n <= counter.calls; n++) {
            for (const restarted of [true, false]) {
                const fc = await builtFc(startBuild(null, id));
                fc.fail = (i) => i >= n && 'before';
                const kept = {};
                await assert.rejects(reorderOf(fc, assignment, seen(fc), kept));
                fc.fail = () => false;
                if (restarted) fc.powerCycle();
                if (JSON.stringify(fc.rom) !== JSON.stringify(before)) mixedUp++;
                if (kept.backup) await restoreVtol(kept.backup, fc.io); // none: cut before the first write
                assert.deepEqual(fc.rom, before, `call ${n}, ${restarted ? 'power cycle' : 'still powered'}`);
            }
        }
        assert.ok(mixedUp > 0, 'without the backup some cuts would leave the FC changed');
    });
}

test('reorder: the FC holds other motors than the dialog saw, or is armed: nothing changes', async () => {
    const fc = await builtFc(plane);
    const before = clone(fc.rom);
    const other = seen(fc).map((rules) => rules.map((r, i) => (i ? r : { ...r, roll: r.roll + 0.1 })));
    const kept = {};
    await assert.rejects(reorderOf(fc, [1, 0, 2], other, kept), { part: 'expected' });
    assert.deepEqual(fc.rom, before);
    assert.ok(!kept.backup, 'a change in the active profile is found before anything is kept or written');
    const otherHover = seen(fc).map((rules, p) => rules.map((r, i) => (p && !i ? { ...r, yaw: r.yaw + 0.1 } : r)));
    await assert.rejects(reorderOf(fc, [1, 0, 2], otherHover), { part: 'expected' });
    assert.deepEqual(fc.rom, before);
    await assert.rejects(reorderOf(fc, [1, 0], seen(fc).map((rules) => rules.slice(0, 2))), { part: 'expected' });
    assert.deepEqual(fc.rom, before);
    fc.armed = true;
    await assert.rejects(reorderOf(fc, [1, 0, 2]), { problems: [{ code: 'ARMED' }] });
    assert.deepEqual(fc.rom, before);
});

test('hover: the values of the airplane dialog leave control profile 2, and only that one', async () => {
    const fc = new Fc();
    const { tuning, tpaOnYaw } = await wizard(fc, runOf(plane));
    assert.equal(tpaOnYaw, true, 'tpa_on_yaw was off: told in the log');
    const f = Math.fround;
    const [airplane, hover, third] = fc.rom.controls;
    assert.deepEqual(hover, { tpa_on_yaw: 1, tpa_rate: 20, dterm_lpf_hz: 60, d_boost_min: f(0.8), d_boost_max: f(1.2), pitch_rate: 18, yaw_rate: 9,
        fw_p_yaw: 50, fw_turn_assist_pitch_gain: f(0.4) });
    assert.deepEqual([airplane, third], [dialogControl(), dialogControl()]);
    assert.deepEqual([fc.rom.shared.gyro_main_lpf_hz, fc.rom.shared.dynamic_gyro_notch_min_hz, fc.rom.shared.nav_wp_radius], [80, 50, 800]);
    assert.deepEqual(tuning.map(([kind, changes]) => [kind, changes.length]), [['hover', 8], ['tail', 0]]);
});

test('hover: values the user has set stay, a second run changes nothing', async () => {
    const own = { tpa_on_yaw: 1, tpa_rate: 35, dterm_lpf_hz: 55, d_boost_min: Math.fround(0.7), d_boost_max: Math.fround(1.4), pitch_rate: 20, yaw_rate: 12 };
    const fc = new Fc((ram) => {
        Object.assign(ram.controls[1], own);
        Object.assign(ram.shared, { gyro_main_lpf_hz: 60, dynamic_gyro_notch_min_hz: 70 });
    });
    await wizard(fc, runOf(plane));
    assert.deepEqual(fc.rom.controls[1], { ...dialogControl(), ...own });
    assert.deepEqual([fc.rom.shared.gyro_main_lpf_hz, fc.rom.shared.dynamic_gyro_notch_min_hz], [60, 70]);
    const again = new Fc();
    await wizard(again, runOf(plane));
    const after = clone(again.rom);
    const { tuning, tpaOnYaw } = await wizard(again, runOf(plane));
    assert.deepEqual(again.rom.controls, after.controls);
    assert.deepEqual([tuning, tpaOnYaw], [[['hover', []], ['tail', []]], false]);
});

test('airplane of a tail sitter: the values of a flying wing, in control profile 1 only', async () => {
    const fc = new Fc();
    await wizard(fc, runOf(wing));
    assert.deepEqual(fc.rom.controls.map((c) => [c.fw_p_yaw, c.fw_turn_assist_pitch_gain, c.tpa_rate]),
        [[20, Math.fround(0.3), 80], [50, Math.fround(0.4), 20], [50, Math.fround(0.4), 80]]);
    assert.equal(fc.rom.shared.nav_wp_radius, 1000);
});

test('the airplane values are those of the first-start dialog', () => {
    const { settings } = dialogEntries.find((e) => e.id === 3);
    for (const [key, value] of Object.entries(FIXED_WING_TUNING.airplane)) assert.equal(Number(settings.find((s) => s.key === key)?.value), value, key);
    assert.deepEqual(Object.keys(FIXED_WING_TUNING.hover), Object.keys(FIXED_WING_TUNING.airplane));
});

test('flags of the logic conditions are in the backup and come back', async () => {
    const fc = new Fc(usedFc);
    const kept = {};
    await wizard(fc, runOf(plane), kept);
    assert.equal(fc.rom.conditions[40].flags, 1);
    assert.equal(fc.rom.conditions[4].flags, 0, 'a condition of the old switch is gone with its flag');
    await restoreVtol(kept.backup, fc.io);
    assert.deepEqual(fc.rom, new Fc(usedFc).rom);
    const { io } = fc;
    fc.ram.conditions[40].flags = 0;
    const lossy = { ...io, writeConditions: (list) => io.writeConditions(list.map((c) => ({ ...c, flags: 0 }))) };
    await assert.rejects(restoreVtol(kept.backup, lossy), (e) => e.part === 'logicConditions');
});

test('armed in the middle of the backup: no profile is taken for the other', async () => {
    const run = runOf(plane);
    const calls = new Fc(usedFc);
    await writeProvisionalVtol({ backup: null, profiles: run.provisional, keep: () => {} }, calls.io);
    for (let n = 1; n <= calls.calls; n++) {
        const fc = new Fc(usedFc);
        const before = clone(fc.rom);
        let backup;
        fc.fail = (i) => { if (i === n) fc.armed = true; };
        const e = await writeProvisionalVtol({ backup: null, profiles: run.provisional, keep: (b) => { backup = clone(b); } }, fc.io).then(() => null, (x) => x);
        if (backup?.profiles) assert.deepEqual(backup.profiles.map((p) => p.motorRules), before.mixers.map((m) => m.motors), `armed at call ${n}`);
        if (backup?.controls) assert.deepEqual([backup.controls[0].fw_p_yaw, backup.controls[1].tpa_rate], [50, 42], `armed at call ${n}`);
        if (!e) continue; // after the last profile change
        fc.fail = () => false;
        fc.armed = false;
        if (backup) await restoreVtol(backup, fc.io);
        assert.deepEqual(fc.rom, before, `armed at call ${n}`);
    }
});

test('a tilt servo whose endpoints are not on both sides of its middle is never written', async () => {
    const run = runOf(plane);
    for (const wrong of [{ min: 1600, middle: 1500, max: 2000 }, { min: 1000, middle: 2000, max: 2000 }, { min: 2000, middle: 1500, max: 1000 }]) {
        assert.ok(!isTiltOrdered(wrong));
        const fc = new Fc(usedFc);
        const before = clone(fc.rom);
        const servoConfigs = run.mixers[0].servos.map(({ tilt, ...c }) => (c.index === 5 ? { ...c, ...wrong } : c));
        await assert.rejects(writeFinalVtol({ backup: null, profiles: run.profiles, servoConfigs, conditions: [], kind: 'tail', radio: RADIO }, fc.io),
            (e) => e.part === 'servoConfig');
        assert.deepEqual([fc.ram, fc.rom], [before, before]);
    }
});

test('four motors and no servo: written, switched and restored like any other', async () => {
    for (const [id, dropped] of [[43, ['elevon1L', 'elevon1R']], [44, null]]) {
        const build = startBuild(null, id);
        build.vtol.dropped = dropped ?? generateBuild(build).vtol.controls.map((s) => s.id);
        const run = runOf(build);
        assert.equal(run.gen.servoCount, 0);
        assert.deepEqual([...run.provisional, ...run.profiles].map((p) => p.servoRules), [[], [], [], []]);
        const fc = new Fc(usedFc);
        const kept = {};
        await wizard(fc, run, kept);
        assert.deepEqual(fc.rom.mixers.map((m) => [m.servos.length, m.motors.filter((x) => x.throttle).length]), [[0, 4], [0, 4]]);
        assert.ok(readVtolSwitch(fc.rom.conditions, fc.rom.ranges));
        await restoreVtol(kept.backup, fc.io);
        assert.deepEqual(fc.rom, new Fc(usedFc).rom);
    }
});

test('between the first write and the last nobody can switch to the hover profile', async () => {
    const fc = new Fc(usedFc);
    const run = runOf(plane);
    const kept = {};
    await writeProvisionalVtol({ backup: null, profiles: run.provisional, keep: (b) => { kept.backup = clone(b); } }, fc.io);
    const changing = [VTOL_BOX.MIXER_PROFILE_2, VTOL_BOX.MIXER_TRANSITION];
    assert.deepEqual(fc.rom.ranges.filter((r) => isUsed(r) && changing.includes(r.id)), []);
    assert.equal(fc.rom.mixer, 0);
    fc.rom.mixers.forEach((p) => assert.deepEqual(p.servos.map((r) => [r.target, r.input, r.rate]), [1, 2, 3, 4, 5, 6].map((i) => [i, 14, 1])));
});

test('armed: refused before anything is written', async () => {
    const fc = new Fc(usedFc);
    const before = clone(fc.rom);
    fc.armed = true;
    await assert.rejects(writeProvisionalVtol({ backup: null, profiles: runOf(plane).provisional, keep: () => assert.fail() }, fc.io), /ARMED/);
    assert.deepEqual([fc.ram, fc.rom], [before, before]);
});

test('the FC keeps something else than it was sent: found and undone', async () => {
    const fc = new Fc(usedFc);
    const before = clone(fc.rom);
    const { io } = fc;
    let stuck = true;
    const deaf = { ...io, writeMotorRule: async (r) => { if (!(stuck && r.index === 2)) await io.writeMotorRule(r); else stuck = false; } };
    const e = await writeProvisionalVtol({ backup: null, profiles: runOf(plane).provisional, keep: () => {} }, deaf).then(() => null, (x) => x);
    assert.equal(e.part, 'motorRules');
    assert.ok(e.restored);
    assert.deepEqual(fc.rom, before);
});

test('the FC loads something else than it was sent: found in both profiles and undone', async () => {
    for (const index of [0, 1]) {
        const fc = new Fc(usedFc);
        const before = clone(fc.rom);
        const { io } = fc;
        let first = true;
        const forgetful = { ...io, save: async () => {
            await io.save();
            if (first) fc.ram.mixers[index].motors[0] = motor(0.5);
            first = false;
        } };
        const e = await writeProvisionalVtol({ backup: null, profiles: runOf(plane).provisional, keep: () => {} }, forgetful).then(() => null, (x) => x);
        assert.deepEqual([e?.part, e?.restored], ['motorRules', true], `profile ${index}`);
        assert.deepEqual(fc.rom, before);
    }
});

test('motors: one thousandth less in the answer is the rounding of the firmware, two are not', async () => {
    const write = (less) => {
        const { io } = new Fc();
        const cut = (v) => (Number.isInteger(v) ? v : v - less);
        const readMotorRules = async () => (await io.readMotorRules()).map((m) => motor(m.throttle, m.roll, cut(m.pitch), m.yaw));
        return writeProvisionalVtol({ backup: null, profiles: runOf(plane).provisional, keep: () => {} }, { ...io, readMotorRules });
    };
    await write(0.001);
    await assert.rejects(write(0.002), (e) => e.part === 'motorRules');
});

test('continued after a last write that was cut off: the servos start from the backup again', async () => {
    const run = runOf(plane);
    const kept = {};
    const fc = new Fc(usedFc);
    await wizard(fc, run, kept);
    assert.notDeepEqual(fc.rom.servoConfig, kept.backup.servoConfig);
    await writeProvisionalVtol({ backup: clone(kept.backup), profiles: run.provisional, keep: () => {} }, fc.io);
    assert.deepEqual(fc.rom.servoConfig, kept.backup.servoConfig);
});

// docs/VTOL.md 4+1 example: lift motors stopped in airplane flight, the pusher at 50 % only in the transition
test('quadplane: lift motors and pusher as in the 4+1 example', () => {
    const [airplane, hover] = runOf(startBuild(null, 45)).profiles;
    const stopped = motor(-1);
    assert.deepEqual(airplane.motorRules, [stopped, stopped, stopped, stopped, motor(1)]);
    assert.deepEqual(hover.motorRules, [motor(1, 1, -1, -1), motor(1, -1, -1, 1), motor(1, 1, 1, 1), motor(1, -1, 1, -1), motor(-1.5)]);
    assert.equal(airplane.settings.model_preview_type, 45);
    assert.equal(hover.settings.platform_type, 0);
});

test('quadplane: THROTTLE_THRESHOLD airmode becomes STICK_CENTER, a restore brings it back; tilt rotors keep it', async () => {
    for (const [id, expected] of [[45, 0], [38, 1]]) {
        const fc = new Fc((ram) => { ram.shared.airmode_type = 1; });
        const kept = {};
        const { airmode } = await wizard(fc, runOf(startBuild(null, id)), kept);
        assert.equal(fc.rom.shared.airmode_type, expected, `${id}`);
        assert.equal(airmode, !expected, `${id} reported`);
        await restoreVtol(kept.backup, fc.io);
        assert.equal(fc.rom.shared.airmode_type, 1, `${id} restored`);
    }
});

// The firmware stops counting motors at the first rule without throttle (mixer.c computeMotorCount)
test('every motor of every layout has a rule with throttle in both profiles', () => {
    Object.entries(LAYOUTS).forEach(([layout, { motors }], i) => {
        const run = runOf(startBuild(null, 38 + i));
        assert.equal(run.gen.vtol.motors.length, motors.length, layout);
        run.profiles.forEach(({ motorRules }) => assert.deepEqual(motorRules.map((m) => !!m.throttle), motors.map(() => true), layout));
    });
});

test('the presets of js/model.js and the builds of the wizard fit each other', async () => {
    const { mixer, PLATFORM } = await loadMixerModel(import.meta.url, 'vtol-write.test.mjs', 'vtol-write-');
    assert.deepEqual(mixer.getByPlatform(PLATFORM.AIRPLANE).filter((p) => p.vtol).map((p) => [p.id, p.vtol]),
        [[38, 'tiltY3'], [39, 'tiltQuad'], [40, 'tail2'], [41, 'tail3Top'], [42, 'tail3Bottom'], [43, 'tail4'], [44, 'xwing'], [45, 'quadPusher']]);
    // both profiles carry the VTOL preset, the Mixer tab shows the airplane in either; hover keeps
    // its own platform (0 MULTIROTOR, 3 TRICOPTER), never AIRPLANE (1)
    for (let id = 38; id <= 45; id++) {
        const [airplane, hover] = runOf(startBuild(null, id)).profiles.map((p) => p.settings);
        assert.deepEqual([airplane.model_preview_type, hover.model_preview_type, airplane.platform_type], [id, id, 1], `${id}`);
        assert.ok([0, 3].includes(hover.platform_type), `${id} hover platform ${hover.platform_type}`);
    }
    Object.keys(LAYOUTS).forEach((layout, i) => {
        const build = startBuild(null, 38 + i);
        assert.equal(build.vtol.layout, layout);
        assert.equal(presetFor(build), 38 + i);
    });
    assert.equal(startBuild(plane, 14).drive, 'nose', 'an airplane after a VTOL gets its motor back');
    assert.equal(startBuild(plane, 14).vtol, undefined);
});

/* ---------------- tilt servos ---------------- */

const LEFT = [[29, -80], [38, 80], [2, -22]];

test('tilt: the rear endpoint is a quarter of the way to vertical behind it', () => {
    assert.equal(tiltRear({ middle: 1500, vertical: 1100 }), 1000);
    assert.equal(tiltRear({ middle: 1500, vertical: 1900 }), 2000);
    assert.equal(tiltRear({ middle: 1600, vertical: 1100 }), 975, 'another middle, the same vertical');
    assert.deepEqual(tiltConfig({ horizontal: 1980, middle: 1600, vertical: 1100 }, 100), { min: 975, middle: 1600, max: 1980, rate: 100 });
    assert.deepEqual(tiltConfig({ horizontal: 1020, middle: 1400, vertical: 1900 }, -100), { min: 1020, middle: 1400, max: 2025, rate: -100 });
});

for (const [name, positions, rate] of [['normal', { horizontal: 1980, middle: 1600, vertical: 1100 }, 100], ['reversed', { horizontal: 1020, middle: 1400, vertical: 1900 }, -100]]) {
    test(`tilt ${name}: the firmware reaches the three positions, yaw stays short of the rear endpoint`, () => {
        const cfg = tiltConfig(positions, rate);
        const at = (rules, inputs) => Math.round(firmwareServo(cfg, rules, { 29: 500, ...inputs }));
        assert.equal(at([[29, 100]], {}), positions.horizontal);
        assert.equal(at(LEFT, {}), positions.vertical);
        assert.equal(at(LEFT, { 38: 500 }), positions.middle);
        // full yaw: 400 x 22 % = 88 more of 500 on the rear half of 625 us, 110 us past vertical,
        // 15 us before the rear endpoint (975 / 2025)
        assert.equal(at(LEFT, { 2: 400 }), { normal: 990, reversed: 2010 }[name]);
        const forward = Math.abs(at(LEFT, { 2: -400 }) - positions.vertical);
        assert.equal(forward, 110, 'as far forward as back');
        const servos = [{ index: 1, ...cfg, tilt: true }];
        const rules = LEFT.map(([input, r]) => ({ target: 1, input, rate: r }));
        assert.equal(poseTargets({ rules, servos }, {}, 100)[0].us, positions.vertical, 'the check page shows the same');
    });
}

test('tilt: values stay in order and the rear endpoint within 500..2500 us', () => {
    const p = { horizontal: 2000, middle: 1500, vertical: 1100 };
    assert.equal(limitTilt(p, 'horizontal', 1400, 100), 1600);
    assert.equal(limitTilt(p, 'horizontal', 9999, 100), 2500);
    assert.equal(limitTilt(p, 'vertical', 1490, 100), 1400);
    assert.equal(limitTilt(p, 'vertical', 0, 100), 700);              // 1500 - 0.8 * 1000
    assert.equal(limitTilt(p, 'middle', 1000, 100), 1200);
    assert.equal(limitTilt(p, 'middle', 2400, 100), 1900);
    assert.equal(limitTilt({ ...p, vertical: 720 }, 'middle', 1800, 100), 1600); // 720 - (1600 - 720) / 4 = 500
    const r = { horizontal: 1000, middle: 1500, vertical: 1900 };
    assert.equal(limitTilt(r, 'horizontal', 1600, -100), 1400);
    assert.equal(limitTilt(r, 'vertical', 3000, -100), 2300);
    assert.equal(limitTilt(r, 'middle', 100, -100), 1100);
    assert.equal(limitTilt({ ...r, vertical: 2280 }, 'middle', 1200, -100), 1400);
});

test('tilt: short travel at first, earlier positions only for the same servo turning the same way', () => {
    const start = { index: 5, rate: 100, horizontal: 1700, middle: 1500, vertical: 1300 };
    const reversed = { index: 5, rate: -100, horizontal: 1300, middle: 1500, vertical: 1700 };
    assert.deepEqual(tiltStart({ index: 5, rate: 100 }, 1500), start);
    assert.deepEqual(tiltStart({ index: 5, rate: -100 }, 1500, undefined, null), reversed);
    const before = { index: 5, rate: 100, horizontal: 2000, middle: 1480, vertical: 1100 };
    const saved = { index: 5, rate: -100, horizontal: 1000, middle: 1520, vertical: 1900 };
    assert.deepEqual(tiltStart({ index: 5, rate: 1 }, 1500, before, saved), before);
    assert.deepEqual(tiltStart({ index: 5, rate: -1 }, 1500, before, saved), saved);
    assert.deepEqual(tiltStart({ index: 5, rate: -100 }, 1500, before), reversed);
    assert.deepEqual(tiltStart({ index: 6, rate: 100 }, 1500, before), { ...start, index: 6 });
});

/* ---------------- checks, MSP ---------------- */

test('checks: what each surface does in both profiles', () => {
    const tilt = Object.fromEntries(vtolChecks(generateBuild(plane)).map((c) => [c.id, c.expected]));
    assert.deepEqual(tilt.rollRight, { aileron1L: -1, aileron1R: 1 });
    assert.deepEqual(tilt.hoverYawRight, { rudder: 1, tilt_frontL: 1, tilt_frontR: -1 });  // left motor forward, right one back
    assert.deepEqual(tilt.hoverRollRight, { aileron1L: -1, aileron1R: 1 });
    const sitter = Object.fromEntries(vtolChecks(generateBuild(wing)).map((c) => [c.id, c.expected]));
    assert.deepEqual(sitter.pitchDown, { elevon1L: -1, elevon1R: -1 });
    assert.equal(sitter.yawRight, undefined);
    assert.equal(sitter.hoverRollRight, undefined, 'the motors do that');
    // nose up, turning right seen from above is the airplane rolling left
    assert.deepEqual(sitter.hoverYawRight, { elevon1L: 1, elevon1R: -1 });
    assert.deepEqual(sitter.rollLeft, sitter.hoverYawRight);
});

test('what would keep the switch from being written is known before the run', () => {
    const { conditions } = new Fc().ram;
    // its channel (CH 9: aux 4) may serve another mode too, as writeFinalVtol() keeps it
    const state = { conditions, ranges: [range(0, 4, 1700, 2100)], maxRanges: RANGES, current: { channel: 9, slots: [] } };
    assert.deepEqual(vtolSwitchProblems(state), []);
    const full = Array.from({ length: RANGES }, () => range(0, 0, 1700, 2100));
    assert.deepEqual(vtolSwitchProblems({ ...state, ranges: full }).map((p) => p.code), ['NO_FREE_MODE_RANGES']);
    for (let i = 0; i < 50; i++) conditions[i].enabled = 1;
    assert.deepEqual(vtolSwitchProblems(state).map((p) => [p.code, p.needed, p.free]), [['NO_FREE_LOGIC_CONDITIONS', 15, 14]]);
    // 15 free, one of them a slot of the switch (cleared before the run) that a condition of the user's refers to
    conditions[49].enabled = 0;
    conditions[0].activatorId = 63;
    assert.deepEqual(vtolSwitchProblems(state).map((p) => p.free), [14]);
    assert.deepEqual(vtolSwitchProblems({ ...state, current: { channel: 9, slots: [63] } }), [], 'the slot stays the switch\'s');
});

// The number of motors is the board's (TARGET_MOTOR_COUNT, mixer.h:24-28)
for (const slots of [4, 6, 8, 12]) {
    test(`MSP, ${slots} motor slots: the active profile only, slots keep their place`, async () => {
        const motors = new DataView(new ArrayBuffer(2 * slots * 8));
        for (let i = 0; i < 8 * slots; i++) motors.setUint16(2 * i, 2000, true);
        [3000, 3000, 1333, 2000].forEach((v, k) => motors.setUint16(2 * 8 + 2 * k, v, true));   // slot 2 behind two empty ones
        motors.setUint16(slots * 8, 3000, true);
        const servos = new DataView(new ArrayBuffer(72 * 6));
        [5, 29, 0xb0, 0xff, 0, 0xff].forEach((v, k) => servos.setUint8(k, v));
        [7, 1, 100, 0, 0, 0xff].forEach((v, k) => servos.setUint8(36 * 6 + k, v));
        const io = mixerIo(async (code) => (code === 0x1005 ? motors : servos));
        const rules = await io.readMotorRules();
        assert.deepEqual(rules.map((m) => m.throttle), Array.from({ length: slots }, (_, i) => Number(i === 2)));
        assert.equal(Math.round(rules[2].pitch * 1000), -667);
        assert.deepEqual(await io.readServoRules(), [{ target: 5, input: 29, rate: -80, speed: 0, condition: -1 }]);
    });
}
