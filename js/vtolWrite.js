'use strict';

/*
 * Writing a VTOL: both mixer profiles, their settings, the servo configs, the logic conditions
 * and the VTOL switch, with a backup of all of it and a way back from every point.
 *
 * Pure module: no DOM, no i18n; the FC is behind io.
 *
 * MSP reads and writes the active mixer profile only. Selecting the other one makes the FC save
 * and load its EEPROM (config.c setConfigMixerProfileAndWriteEEPROM), no reboot needed. So a state
 * between two profiles is saved in any case, and:
 *  - the backup goes to the configurator store before the first write. It exists until the run is
 *    finished or restored; after a lost connection the next one offers to continue or restore.
 *  - the mode ranges of MIXER PROFILE 2 and MIXER TRANSITION go first and come back last: with them
 *    the radio could change the profile that is being written, and nobody can fly the hover
 *    profile before it is complete.
 *  - every profile is read back twice: after writing it, and after the FC has loaded it again.
 * The motor count and the servo outputs only change at boot: the caller reboots.
 *
 * io: isArmed(), selectProfile(i), selectControlProfile(i), readProfiles() -> { mixer, control }
 *     (active ones from 0), getSetting(name) -> number or undefined, setSetting(name, value),
 *     readMotorRules() -> every slot, writeMotorRule({ index, ... }), readServoRules() -> used rules,
 *     writeServoRules(rules) -> all slots, readServoConfig(), writeServoConfig(i, cfg),
 *     readConditions(), writeConditions(list), readRanges() -> every slot, save(),
 *     writeRanges(used) -> all slots, rejects if they differ afterwards
 */

import MSPCodes from './msp/MSPCodes.js';
import { FIXED_WING_TUNING, tuningChanges } from './fixedWingTuning.js';
import { PLATFORM, SW_INPUT, sameMotorRule } from './servoWizardGenerator.js';
import { MOTOR_ROUNDING, sameConfig, sameLogicCondition, sameRule, usedRules } from './servoWizardSession.js';
import { isTiltOrdered } from './vtolBuild.js';
import { reorderMotorRulesByIndex } from './motorReorder.js';
import { VTOL_BOX, applyVtolSwitch, changesProfile, differs, isHoverPlatform, isUsedRange, planVtolSwitch, readVtolSwitch, refuse, sameSwitch, selectProfile,
    writeConditions, transitionTimer, RAMP_PER_TIMER, hasAutotransition } from './vtolSwitch.js';

const AIRPLANE = 0;
const HOVER = 1;

// Settings per mixer profile this module, the profiles of js/vtolBuild.js or the VTOL switch write,
// and the airspeed timeout, only read for the apply page
const PROFILE_SETTINGS = ['platform_type', 'model_preview_type', 'has_flaps', 'motor_direction_inverted', 'motorstop_on_low',
    'mixer_control_profile_linking', 'tailsitter_orientation_offset', 'mixer_automated_switch', 'mixer_switch_trans_timer',
    'mixer_vtol_transition_dynamic_mixer', 'mixer_vtol_transition_scale_ramp_time_ms', 'mixer_vtol_manualswitch_autotransition_controller',
    'mixer_vtol_transition_airspeed_timeout_ms',
    'transition_pid_mmix_multiplier_roll', 'transition_pid_mmix_multiplier_pitch', 'transition_pid_mmix_multiplier_yaw'];
// Lift and control the dynamic mixer keeps at the least in the transition, both directions: all of it,
// as without the dynamic mixer. A lower value of an earlier setup would come to life with it: less
// lift on the way to the airplane, before the wing carries.
const FULL_POWER = { vtol_transition_lift_min_percent: 100, vtol_transition_mc_authority_min_percent: 100, vtol_transition_fw_authority_min_percent: 100 };
const SHARED_SETTINGS = ['vtol_autotransition_always', 'airmode_type', ...Object.keys(FULL_POWER)];
// A forward motor that runs only in the transition (throttle -1.05 to -2) wants airmode_type
// STICK_CENTER, never THROTTLE_THRESHOLD (docs/VTOL.md, motor transition mixing)
const AIRMODE = { STICK_CENTER: 0, THROTTLE_THRESHOLD: 1 };
const hasTransitionMotor = (profiles) => profiles[HOVER].motorRules.some((m) => m.throttle <= -1.05);
// Always on in the control profile of hover: less yaw gain at high throttle too (docs/VTOL.md:113)
const HOVER_CONTROL = { tpa_on_yaw: 1 };
// Settings of the two control profiles, by profile; a few of them are not per profile
const CONTROL_SETTINGS = [Object.keys(FIXED_WING_TUNING.tail), Object.keys({ ...HOVER_CONTROL, ...FIXED_WING_TUNING.hover })];

const NO_MOTOR = { throttle: 0, roll: 0, pitch: 0, yaw: 0 };

async function selectControlProfile(index, io) {
    await io.selectControlProfile(index);
    if ((await io.readProfiles()).control !== index) throw differs('profile');
}

async function readSettings(names, io) {
    const values = {};
    for (const name of names) {
        const value = await io.getSetting(name);
        if (value !== undefined) values[name] = value; // the board does not have it
    }
    return values;
}

// The FC holds float32 (0.8 reads 0.800000011920929); a function the board does not have is off
const sameSetting = (now, value) => Math.fround(now ?? 0) === Math.fround(value);

async function checkSettings(values, io) {
    const now = await readSettings(Object.keys(values), io);
    if (!Object.entries(values).every(([name, value]) => sameSetting(now[name], value))) throw differs('mixer');
}

async function writeSettings(values, io) {
    for (const [name, value] of Object.entries(values)) {
        if (!sameSetting(await io.getSetting(name), value)) await io.setSetting(name, value);
    }
    await checkSettings(values, io);
}

async function checkProfile({ settings, motorRules, servoRules }, io) {
    await checkSettings(settings, io);
    const motors = await io.readMotorRules();
    if (!motors.every((m, i) => sameMotorRule(m, motorRules[i] ?? NO_MOTOR, MOTOR_ROUNDING))) throw differs('motorRules');
    const servos = await io.readServoRules();
    if (servos.length !== servoRules.length || !servos.every((r, i) => sameRule(r, servoRules[i]))) throw differs('servoRules');
}

/*
 * Settings of js/vtolBuild.js vtolProfiles() for this FC.
 * supported: the board has the transition controller (USE_AUTO_TRANSITION, more than 512 KB flash);
 * without it none of its settings exist.
 * timer: mixer_switch_trans_timer of the profile. It ends the transition and stays the user's: the
 * ramp ends after 80 % of it at the latest, so the tilt servos stand before the profile changes. The
 * lift motors follow the same ramp, a shorter one keeps them together. At 0 there would be no
 * transition: it gets the time of a tilt rotor for this profile (index). Without a ramp nothing
 * tilts, and the timer is left to the VTOL switch (js/vtolSwitch.js prepareProfiles).
 */
const RAMP = 'mixer_vtol_transition_scale_ramp_time_ms';
const TIMER = 'mixer_switch_trans_timer';
function fitTransition(settings, { supported, timer, index }) {
    if (!supported) return Object.fromEntries(Object.entries(settings).filter(([name]) => !name.startsWith('mixer_vtol_')));
    if (!settings[RAMP]) return settings;
    const time = timer || transitionTimer(index, settings[RAMP]);
    return { ...settings, [TIMER]: time, [RAMP]: Math.min(settings[RAMP], time * RAMP_PER_TIMER) };
}

// index: of the active profile
const fitToFc = async (settings, io, index) => fitTransition(settings, { supported: await hasAutotransition(io), timer: await io.getSetting(TIMER), index });

// Writes and saves both profiles and ends in the profile `active`. fit(settings, io, index): what to
// write into the active profile (index) instead
async function writeProfiles(wanted, active, io, fit = (settings) => settings) {
    const profiles = [];
    const { mixer } = await io.readProfiles();
    for (const index of [mixer, 1 - mixer]) { // the active one first: a profile change saves it (fc config.c)
        await selectProfile(index, io);
        profiles[index] = { ...wanted[index], settings: await fit(wanted[index].settings, io, index) };
        const { settings, motorRules, servoRules } = profiles[index];
        await writeSettings(settings, io);
        const slots = (await io.readMotorRules()).length;
        for (let i = 0; i < slots; i++) await io.writeMotorRule({ index: i, ...(motorRules[i] ?? NO_MOTOR) });
        await io.writeServoRules(servoRules);
        await checkProfile(profiles[index], io);
    }
    await io.save();
    for (const index of [AIRPLANE, HOVER, active]) { // a change loads the profile from the EEPROM
        await selectProfile(index, io);
        await checkProfile(profiles[index], io);
    }
}

async function writeServoConfigs(configs, io) {
    for (const { index, ...cfg } of configs) await io.writeServoConfig(index, cfg);
    const now = await io.readServoConfig();
    if (!configs.every((c) => sameConfig([now[c.index]], [c]))) throw differs('servoConfig');
}

// list: the wanted conditions by slot
async function writeAllConditions(list, io) {
    const now = await io.readConditions();
    await writeConditions(list.map((c, index) => ({ ...c, index })).filter((c) => !sameLogicCondition(now[c.index], c)), io);
}

/*
 * The FC without any switch for the mixer profile: logic conditions and mode ranges without those
 * of the VTOL switch (current, readVtolSwitch) and without own: other ranges of MIXER PROFILE 2 and
 * MIXER TRANSITION, a switch of the user's own from the Modes tab (e.g. a plain two position
 * switch, docs/VTOL.md).
 */
function withoutSwitch({ logicConditions, ranges }) {
    const used = ranges.filter(isUsedRange);
    const current = readVtolSwitch(logicConditions, used);
    const off = planVtolSwitch(null, { conditions: logicConditions, ranges: used, current });
    const conditions = logicConditions.map((c) => ({ ...c }));
    off.conditions.forEach(({ index, ...c }) => { conditions[index] = c; });
    return { current, own: off.ranges.filter(changesProfile), conditions, ranges: off.ranges.filter((r) => !changesProfile(r)) };
}

// MIXER TRANSITION alone never changes the profile (mixer_transition_logic.h)
const hasSwitch = ({ current, own }) => !!current || own.some((r) => r.id === VTOL_BOX.MIXER_PROFILE_2);

/*
 * The profile switch the last write leaves on the FC, as withoutSwitch(): what the FC holds now
 * ({ logicConditions, ranges }) wins, the user has set it since the first write took the old one
 * off; then what the last write before had found (backup.later), then the backup. Ranges of
 * MIXER TRANSITION alone do not replace a switch, they only replace its own ranges of that mode.
 * backup: null before the run. conditions, ranges: of the FC now.
 * found: there is a switch. swapped: it is from before the run, when profile 1 was the multirotor
 * and profile 2 the airplane (docs/MixerProfile.md): its positions mean the opposite now.
 */
function latestSwitch(now, backup) {
    const fc = withoutSwitch(now);
    const found = hasSwitch(fc);
    if (found || !backup) return { ...fc, found, swapped: false };
    const old = backup.later ?? withoutSwitch(backup);
    const [first, second] = (backup.profiles ?? []).map((p) => p.settings.platform_type);
    const swapped = backup.later ? backup.later.swapped : hasSwitch(old) && isHoverPlatform(first) && second === PLATFORM.AIRPLANE;
    const own = fc.own.length ? [...old.own.filter((r) => r.id === VTOL_BOX.MIXER_PROFILE_2), ...fc.own] : old.own;
    return { ...fc, current: old.current, own, found: hasSwitch(old), swapped };
}

// The firmware ran the transition before the run: always, or with MIXER TRANSITION in one of the profiles
const hadAutotransition = ({ settings, profiles }) => !!settings.vtol_autotransition_always
    || profiles.some((p) => p.settings.mixer_vtol_manualswitch_autotransition_controller);

// What can be read without a profile change; profiles and controls follow in readProfiles()
async function readShared(io) {
    const active = await io.readProfiles();
    return {
        mixerProfile: active.mixer,
        controlProfile: active.control,
        ranges: await io.readRanges(),
        logicConditions: await io.readConditions(),
        servoConfig: await io.readServoConfig(),
        settings: await readSettings(SHARED_SETTINGS, io),
    };
}

async function readProfiles(io) {
    const profiles = [];
    const controls = [];
    for (const index of [AIRPLANE, HOVER]) {
        await selectProfile(index, io);
        profiles[index] = { settings: await readSettings(PROFILE_SETTINGS, io), motorRules: await io.readMotorRules(), servoRules: await io.readServoRules() };
        await selectControlProfile(index, io);
        controls[index] = await readSettings(CONTROL_SETTINGS[index], io);
    }
    return { profiles, controls };
}

/*
 * A run begun with an older version of this module: its backup lacks the settings only this one
 * writes. The older one never wrote them, so the FC still has the user's values. Needs the ranges
 * that change the profile gone, as every profile change here.
 */
async function completeBackup(b, keep, io) {
    const missing = (names, saved) => readSettings(names.filter((name) => !(name in saved)), io);
    const shared = await missing(SHARED_SETTINGS, b.settings);
    const perProfile = Object.keys(await missing(PROFILE_SETTINGS, b.profiles[AIRPLANE].settings)); // none on a board without them
    if (!perProfile.length && !Object.keys(shared).length) return;
    Object.assign(b.settings, shared);
    for (const index of perProfile.length ? [AIRPLANE, HOVER] : []) {
        await selectProfile(index, io);
        Object.assign(b.profiles[index].settings, await readSettings(perProfile, io));
    }
    keep(b);
}

// Everything as in the backup, read back, saved. The caller reboots.
async function restoreVtol(backup, io) {
    if (await io.isArmed()) throw refuse([{ code: 'ARMED' }]);
    await io.writeRanges(withoutSwitch(backup).ranges);
    if (backup.profiles) {
        await writeProfiles(backup.profiles, backup.mixerProfile, io);
        for (const index of [AIRPLANE, HOVER]) {
            await selectControlProfile(index, io);
            await writeSettings(backup.controls[index], io);
        }
    } else await selectProfile(backup.mixerProfile, io);
    await selectControlProfile(backup.controlProfile, io);
    await writeSettings(backup.settings, io);
    await writeServoConfigs(backup.servoConfig.map((c, index) => ({ ...c, index })), io);
    await writeAllConditions(backup.logicConditions, io);
    await io.writeRanges(backup.ranges.filter(isUsedRange));
    await io.save();
}

// fn, and on any failure back to the backup; restored / restoreFailed on the error tell which
async function orRestore(backup, io, fn) {
    try {
        await fn();
    } catch (e) {
        try {
            await restoreVtol(backup, io);
            e.restored = true;
        } catch (failed) {
            e.restoreFailed = failed;
        }
        throw e;
    }
}

/*
 * First write of a run: backup, then both profiles with their motors and settings and the
 * provisional servo rules, without a VTOL switch. After the reboot the outputs are the final ones.
 * backup: of this run if it is being continued, else null; keep(backup): puts it into the
 * configurator store, throws if it cannot.
 * Continued, the modes and logic conditions are those from before the last writeFinalVtol()
 * (backup.later), else from before the run, not those on the FC: they may be written in part. The
 * page says so.
 */
async function writeProvisionalVtol({ backup, profiles, keep }, io) {
    if (await io.isArmed()) throw refuse([{ code: 'ARMED' }]);
    const b = backup ?? await readShared(io);
    keep(b);
    await orRestore(b, io, async () => {
        const start = b.later ?? withoutSwitch(b);
        await io.writeRanges(start.ranges);
        if (!b.profiles) {
            Object.assign(b, await readProfiles(io));
            keep(b);
        }
        if (backup) await completeBackup(b, keep, io);
        await writeAllConditions(start.conditions, io);
        // those of a last write that was cut off
        if (backup) await writeServoConfigs(b.servoConfig.map((c, index) => ({ ...c, index })), io);
        await writeProfiles(profiles, AIRPLANE, io, fitToFc);
        await selectControlProfile(AIRPLANE, io);
        await io.save();
    });
}

/*
 * Last write: both profiles as checked, servo configs [{ index, ... }], logic conditions
 * [{ index, ... }], flight values in the control profiles of airplane and hover that are still at
 * the other kind's default (js/fixedWingTuning.js; kind: of the airplane), and the profile switch
 * of latestSwitch(): a VTOL switch is written anew, the ranges of the user's own come back as they
 * were, once both profiles are written. Without one none is made up.
 * The firmware's transition controller does not bring a tail sitter back to hover without an
 * airspeed sensor (mixer_profile.c mixerATReadyForHotSwitch), whatever switch it has or gets later:
 * off, its setting per profile in vtolProfiles().
 * radio: { channelCount, adjustments, rssi } for the helper channel of the switch. keep(backup): as
 * for writeProvisionalVtol, right before the first write, with backup.later: the switch, the modes
 * and the logic conditions as they are now, with what the user has changed since the first write.
 * Ends saved in the airplane profile. Returns { tuning: the changed flight values [[kind, changes]],
 * airmode: true if airmode_type was changed to STICK_CENTER, autotransition: true if the controller
 * of a tail sitter was on, fullPower: true if one of FULL_POWER was changed, tpaOnYaw: true if
 * tpa_on_yaw was off in the hover control profile }.
 */
async function writeFinalVtol({ backup, profiles, servoConfigs, conditions, kind, radio, keep }, io) {
    if (await io.isArmed()) throw refuse([{ code: 'ARMED' }]);
    const turnsMotor = (index) => profiles[HOVER].servoRules.some((r) => r.target === index && r.input === SW_INPUT.MIXER_TRANSITION);
    if (!servoConfigs.every((c) => isTiltOrdered(c) || !turnsMotor(c.index))) throw differs('servoConfig');
    const { current, own, swapped, conditions: all, ranges: others } = latestSwitch({ logicConditions: await io.readConditions(), ranges: await io.readRanges() }, backup);
    backup.later = { current, own, swapped, conditions: all.slice(), ranges: others };
    keep(backup);
    const tuning = [];
    let airmode = false;
    let autotransition = false;
    let fullPower = false;
    let tpaOnYaw = false;
    await orRestore(backup, io, async () => {
        await io.writeRanges(others);
        await completeBackup(backup, keep, io);
        await writeServoConfigs(servoConfigs, io);
        conditions.forEach(({ index, ...c }) => { all[index] = c; });
        await writeAllConditions(all, io);
        await writeProfiles(profiles, AIRPLANE, io, fitToFc);
        for (const [index, name, always] of [[HOVER, 'hover', HOVER_CONTROL], [AIRPLANE, kind, {}]]) {
            await selectControlProfile(index, io);
            const now = await readSettings(CONTROL_SETTINGS[index], io);
            const changes = tuningChanges(name, now);
            tpaOnYaw ||= index === HOVER && !sameSetting(now.tpa_on_yaw, HOVER_CONTROL.tpa_on_yaw);
            await writeSettings({ ...always, ...Object.fromEntries(changes.map((c) => [c.key, c.to])) }, io);
            tuning.push([name, changes]);
        }
        if (hasTransitionMotor(profiles) && await io.getSetting('airmode_type') === AIRMODE.THROTTLE_THRESHOLD) {
            await writeSettings({ airmode_type: AIRMODE.STICK_CENTER }, io);
            airmode = true;
        }
        if (profiles[HOVER].settings[RAMP] && await hasAutotransition(io)) {
            const now = await readSettings(Object.keys(FULL_POWER), io);
            fullPower = Object.entries(FULL_POWER).some(([name, value]) => now[name] !== value);
            await writeSettings(FULL_POWER, io);
        }
        if (profiles[HOVER].settings.tailsitter_orientation_offset) {
            const always = !!await io.getSetting('vtol_autotransition_always');
            if (always) await writeSettings({ vtol_autotransition_always: 0 }, io);
            autotransition = always || hadAutotransition(backup);
        }
        // without a switch of ours applyVtolSwitch only writes these ranges and saves
        const wanted = current ? others : [...others, ...own];
        await applyVtolSwitch(current, {
            conditions: await io.readConditions(), current: null, kept: current, others: wanted, ranges: wanted, maxRanges: (await io.readRanges()).length,
            profile: AIRPLANE, rules: profiles.flatMap((p) => p.servoRules), ...radio,
        }, io);
        if (!sameSwitch(readVtolSwitch(await io.readConditions(), (await io.readRanges()).filter(isUsedRange)), current)) throw differs('modes');
        // From here on the radio may have selected the hover profile, and select it again at once:
        // saved is the airplane, what is active does not matter
        if ((await io.readProfiles()).mixer !== AIRPLANE) await io.selectProfile(AIRPLANE);
    });
    return { tuning, airmode, autotransition, fullPower, tpaOnYaw };
}

/*
 * Motor reorder (js/motorReorderDialog.js): motor rule p is the same motor in both profiles, so
 * both get the same order; assignment[output] = position. expected: [airplane, hover] used motor
 * rules as the dialog saw them; if the FC holds others now, nothing changes (part 'expected'). Without the ranges
 * that change the profile while writing, as writeFinalVtol. Ends saved in the profiles that were
 * active. The caller reboots. keep(backup) as for writeProvisionalVtol: the first profile change
 * saves the EEPROM, so after a lost connection the next one restores from it.
 */
async function reorderVtolMotors({ assignment, expected, keep }, io) {
    if (await io.isArmed()) throw refuse([{ code: 'ARMED' }]);
    const n = assignment.length;
    const holds = (rules, wanted) => wanted.length === n && rules.every((m, slot) => sameMotorRule(m, wanted[slot] ?? NO_MOTOR, MOTOR_ROUNDING));
    const b = await readShared(io);
    // the active profile without any EEPROM write, the other one once it is read below
    if (!holds(await io.readMotorRules(), expected[b.mixerProfile])) throw differs('expected');
    keep(b);
    await orRestore(b, io, async () => {
        const used = b.ranges.filter(isUsedRange);
        await io.writeRanges(used.filter((r) => !changesProfile(r)));
        Object.assign(b, await readProfiles(io));
        keep(b);
        const profiles = b.profiles.map(({ motorRules, servoRules }, i) => {
            const rules = reorderMotorRulesByIndex(motorRules.slice(0, n), assignment);
            if (!rules || !holds(motorRules, expected[i])) throw differs('expected');
            return { settings: {}, motorRules: [...rules, ...motorRules.slice(n)], servoRules };
        });
        await writeProfiles(profiles, b.mixerProfile, io);
        await selectControlProfile(b.controlProfile, io);
        await io.writeRanges(used);
        await io.save();
    });
}

/*
 * What keeps the VTOL switch from being written, before the run starts: [{ code, ... }] as
 * applyVtolSwitch() refuses it. The variant that needs most counts.
 * conditions, ranges: as they will be, without a switch (withoutSwitch); current: the switch
 * (readVtolSwitch), written anew on its channel and slots. The run's servo rules refer only to its
 * own conditions.
 */
function vtolSwitchProblems({ conditions, ranges, maxRanges, current }) {
    return planVtolSwitch({ channel: current.channel, helper: 16, controller: false }, { conditions, ranges, current: null, kept: current, maxRanges }).problems;
}

/* ---------------------------------------------------------------- MSP */

const MOTOR_BYTES = 8;
const SERVO_BYTES = 6;

/*
 * The parts of io for the rules of the active mixer profile. Answers have those first, then the
 * ones of the other profile (fc_msp.c, MAX_MIXER_PROFILE_COUNT); a board without it has no VTOL
 * presets. The number of slots is the board's. The collections in FC close gaps: a motor would
 * move, and a servo rule behind the end of the list would come to life.
 * call(code, bytes) -> Promise<DataView>, rejects without an answer
 */
const mixerIo = (call) => ({
    selectControlProfile: (index) => call(MSPCodes.MSP_SELECT_SETTING, [index]),
    readMotorRules: async () => {
        const d = await call(MSPCodes.MSP2_COMMON_MOTOR_MIXER);
        const value = (slot, field) => d.getUint16(slot * MOTOR_BYTES + 2 * field, true) / 1000 - 2;
        return Array.from({ length: d.byteLength / MOTOR_BYTES / 2 }, (_, i) => ({ throttle: value(i, 0), roll: value(i, 1), pitch: value(i, 2), yaw: value(i, 3) }));
    },
    readServoRules: async () => {
        const d = await call(MSPCodes.MSP2_INAV_SERVO_MIXER);
        return usedRules(Array.from({ length: d.byteLength / SERVO_BYTES / 2 }, (_, i) => i * SERVO_BYTES).map((o) => (
            { target: d.getUint8(o), input: d.getUint8(o + 1), rate: d.getInt16(o + 2, true), speed: d.getUint8(o + 4), condition: d.getInt8(o + 5) })));
    },
});

export { writeProvisionalVtol, writeFinalVtol, restoreVtol, reorderVtolMotors, latestSwitch, hadAutotransition, hasTransitionMotor, vtolSwitchProblems, mixerIo, fitTransition, FULL_POWER, RAMP as TRANSITION_RAMP, TIMER as TRANSITION_TIMER_SETTING };
