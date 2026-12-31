'use strict';

/*
 * Servo wizard (Mixer tab, fixed wing): describe the build, then every servo
 * output is moved off its middle in turn and the user clicks the surface that
 * moved and its direction on the model. From that the wizard writes the
 * servo mixer, the servo reversing and optional motor lock logic conditions.
 *
 * Works with the existing MSP commands, no firmware change:
 *   rate 0 + middle per MSP2_INAV_SET_SERVO_CONFIG (RAM only), see js/servoWizardSession.js.
 *
 * Flow: build -> [provisional mixer, save, reboot] -> safety -> identify ->
 *       review -> control (final mixer in RAM, user checks with the radio) ->
 *       apply (save, reboot).
 * A backup of mixer, servo config and logic conditions is kept in the
 * configurator store until the run has finished or was restored. The
 * provisional mixer is saved on the FC; the texts say so, and the next
 * connection offers to continue or restore.
 *
 * Page: a view inside the mixer tab (#servo-wizard-view), laid out like the
 * alignment tool: the build as a 3D model on the left (js/servoWizardViewer.js,
 * 2D avatar without WebGL), the steps as numbered boxes on the right, each with
 * the CLI lines of what it writes (js/servoWizardUi.js).
 * A VTOL preset has its own pages and writes both mixer profiles: tabs/servoWizardVtol.js.
 * Leaving while the FC holds the wizard's RAM state (tab change, disconnect,
 * reboot by another tab, "back to the mixer") first restores it and reads it
 * back: cleanup() holds the tab change, and the disconnect waits for it
 * (mixerTab.holdsConnection, js/serial_backend.js).
 */

import MSP from './../js/msp';
import MSPCodes from './../js/msp/MSPCodes';
import mspHelper from './../js/msp/MSPHelper';
import { holdSaves, releaseSaves } from './../js/heldSaves';
import mspQueue from './../js/serial_queue';
import FC from './../js/fc';
import GUI from './../js/gui';
import dialog from './../js/dialog';
import jBox from 'jbox';
import i18n from './../js/localization';
import store from './../js/store';
import interval from './../js/intervals';
import ServoMixRule from './../js/servoMixRule';
import ServoMixerRuleCollection from './../js/servoMixerRuleCollection';
import MotorMixerRuleCollection from './../js/motorMixerRuleCollection';
import BitHelper from './../js/bitHelper';
import { PLATFORM, mixer } from './../js/model';
import {
    buildMixer, checkAssignment, controlChecks, endStopServos, isEndStop, provisionalMixer, planLogicConditions, endpointMemory,
    radioChannelPlan, rcChannelsInRules, skipElements, skipChoices, gimbalAxisChoices, throwsMemory, differentialOf,
    normalizeBuild, DIFFERENTIAL, TAIL, isFlyingWing, SPOILER, DRIVE, GIMBAL_SOURCE, SW_LIMITS,
    presetFor, presetAirframe, startBuild, planMotorRules, diffThrustFor, lostMotorRules, keptMotorRules, motorRuleProblems, usedMotorRules, motorOutputCount, drivesFor, isTwin, isMast, isTailsitter,
} from './../js/servoWizardGenerator';
import { renderAvatar } from './../js/servoWizardAvatar';
import {
    ServoWizardSession, makeBackup, resumePlan, preflight, restoreMismatches,
    mspResult, safetyNote, driveTarget, isProvisionalMixer, bootedSince, continuePage, freesMotorOutputs, motorMixerSlots, hasMotorSlots, DRIVE_OFFSETS_US, DRIVE_OFFSET_US,
    provisionalNeeded, motorRestoreWrites, motorRulePayload, ControlPose, holdRecoveryPlan, sameServoConfig,
    usedRules, lostServoRules, logicBeforeRun, logicRestoreWrites, finalServoConfigs, nextOpenPosition, reopenEmpty,
    servoMixerSlots, mixerFields, sameMixerFields, profileMismatches, profileChanges, bootedAfter, sameRule,
} from './../js/servoWizardSession';
import {
    stepStates, smixLines, servoLines, logicLines, mixerSetLines, drivingServos, surfaceLabels, withFreeNames,
    checkDeflections, problemSurfaces, leavePlan, leaveSequence, wizardPreview, mmixLines, directionsFor,
} from './../js/servoWizardUi';
import { LAYOUTS } from './../js/vtolMixer.js';
import { generateBuild, vtolMixers, vtolChecks, tiltPositions } from './../js/vtolBuild.js';
import { createServoWizardViewer } from './../js/servoWizardViewer';
import { applyFixedWingTuning, fixedWingKind, tuningLog } from './../js/fixedWingTuning.js';
import { fcKey as fcIdentityKey, readPerFc, writePerFc } from './../js/fcIdentity.js';
import {
    freshVtol, isVtol, hasTilt, switchStays, loadVtolState, vtolPreflight, vtolSurfaceName, profileName, problemSubject, canSkip,
    tailRow, surfaceRows, motorRows, tiltSafetyRow, pickButtons, steadyAnswer, contentTilt, updateTilt, tiltModelDeflections, tiltWatchdog, restoreServos,
    bindVtol, VTOL_ACTIONS, VTOL_CONTENT, vtolRebootFrees, vtolAbortFrees,
} from './servoWizardVtol.js';
import {
    hasMotorStep, toMotors, enterMotors, contentMotors, summaryMotors, motorLabels, motorModelState, motorDirection, pickMotor,
    stopMotorStep, cleanupMotorStep, bindMotors, MOTOR_ACTIONS,
} from './servoWizardMotors.js';
import { withFcWiring } from './../js/servoWizardMotors.js';

// Store entries by physical FC (js/fcIdentity.js, board and MCU unique ID): an interrupted
// run with its backup, the builds, the recovery records. The run was one record for all
// FCs before (STORE_RUN_SINGLE, with its FC in .fc); readRun moves it over.
const STORE_RUN = 'servoWizardRuns';
const STORE_RUN_SINGLE = 'servoWizardRun';
// Butterfly and the camber positions (also of flaperons) have their own triggers (logic
// conditions, wizardLogicConditions); the FLAPERON mode (has_flaps) is not needed and stays
// off, so the Modes tab offers no FLAPERON box for them (butterfly is not flaperon)
const WIZARD_HAS_FLAPS = false;
const STORE_BUILDS = 'servoWizardBuilds';
// Recovery records by FC of the MANUAL slot and held servos (holdRecoveryPlan)
const STORE_RECOVERY = 'servoWizardRecovery';
const ARMED_BIT = 2;                 // js/gui.js:183
// Calls that are not awaited handle their own errors; anything that still escapes is logged.
const logError = (e) => console.error('servo wizard', e);
const errorText = (e) => (e && e.message ? e.message : String(e));
const SERVO_PROTOCOL_SBUS = ['SBUS', 'SBUS_PWM'];
// A request the queue gave up on never calls back (js/serial_queue.js:145-166)
const MSP_TIMEOUT_MS = 5000;
const LOAD_TIMEOUT_MS = 15000;
// Upper bounds on leaving. Every MSP call has its own timeout; these only keep a
// tab change or disconnect from waiting forever.
const IDLE_TIMEOUT_MS = 30000;
const LEAVE_TIMEOUT_MS = 60000;
// Deflection shown on the model (fraction of the full throw); the model's throws are already generous
const SHOW_DEFLECTION = 1;
// SITL: the simulated servo movement on the model (off centre, one way, held)
const SIM_DEFLECTION = 1;
const MARK_PROBLEM = 0xff2a2a;       // review: surfaces with a problem
const CHECK_VIEW = [0.45, 0.42, 1.35]; // camera direction of the control page (model frame, +Z aft)
const FIRST_SERVO = 1;               // as ServoWizardSession and buildMixer default

const W = {
    ctx: null,
    driveOffset: DRIVE_OFFSET_US, // us off middle while identifying (safety page)
    shown: false,        // the wizard view is on screen instead of the mixer
    viewer: null,        // 3D view; null without WebGL (2D avatar instead)
    no3d: false,
    loading: false,
    leaving: false,      // cleanup() restores the FC before a tab change or disconnect
    rebootDue: false,    // an action asked for a reboot; it follows once the action is over
    page: 'build',
    build: null,
    buildPreset: undefined, // mixer preset the build was started for (open)
    gen: null,
    assignment: [],
    pos: 0,
    selected: null,
    session: null,
    watchdog: null,
    pollPaused: false,   // the status poll is paused while a session drives servos (startWatchdog)
    pollHolds: 0,        // status reads and tasks under way that keep it paused (withPollPaused)
    checks: {},
    ctrl: null,
    reached: null,       // the check the servos were driven to (showCheck); null while driving and after a failed drive
    notice: null,        // the "Saving settings" dialog (saving)
    pose: null,          // ControlPose of the check page
    pwmOutput: undefined, // feature PWM_OUTPUT_ENABLE, undefined = not known (preflight)
    enableOutput: false, // switched on on the build page, written with the provisional mixer
    outputEnabled: false, // the run switched PWM_OUTPUT_ENABLE on ("abort" switches it off again)
    mixer: null,
    lostRules: [],       // the pilot's own servo rules that Apply deletes (takeFinal)
    lc: null,
    lcWrites: [],        // logic condition slots of the final mixer to write (planFinal)
    lcTouched: [],       // logic condition slots written in RAM since the backup
    motorPlan: null,     // planMotorRules() of the build against the FC's motor rules
    motorSlots: 0,       // motor rule slots written since the backup (restored on abort)
    ownMotorRules: [], // every motor slot of the current mixer profile, unused ones too; null: not known
    otherMotorRules: [], // the same of the other mixer profile
    outputsReported: false, // the FC told which output drives what since its last boot
    backup: null,
    otherRules: [],      // servo rules of the other mixer profile
    sbus: false,
    servoProtocol: null,
    modeRanges: null,    // used mode ranges, null = not read (loadState)
    throttleIdle: undefined,
    provisionalSaved: false,
    mixerProfile: null,  // mixer profile the build and the backup are from, 0-based; null: a run of an earlier version (requireRunProfile)
    provisionalBoot: null, // { uptime, at } right after saving the provisional mixer (bootedSince)
    lastWrite: null,     // { uptime, at, mixerOpen, mixed } before the run's last mixer write; mixerOpen: the mixer settings sent while it is not known which profile took them, else null (saveMixerConfig); mixed: the profiles were found mixed (runMixed)
    finalMotors: [],     // motor rule slots written with the final mixer (writeFinalToRam)
    resumed: false,      // the run was continued after an interruption
    ramDirty: false,     // mixer, servo config or logic conditions written to RAM since the backup
    applied: false,
    buildFc: null,
    tips: null,          // jBox tooltips of the help icons in the boxes
    busy: false,         // an action or the watchdog talks to the FC
    working: false,      // an action the user started is running (buttons disabled)
    queued: false,       // a click waits for the watchdog's status read (userAction)
    error: null,
    safety: {},          // switches of the safety page { prop, bench, centred, endstops }
    skipped: [],         // surface ids left out of this run (not installed yet), skipElements()
    skipPick: '',        // element picked in the skip list (kept here: every action redraws the page)
    centredModal: null,  // confirmation dialog of "every servo is centered"
    recovery: Promise.resolve(true), // servoHoldRecovery() of this tab load
    vtol: null,          // freshVtol() of tabs/servoWizardVtol.js, new with every run
};

function t(key, params) {
    const m = i18n.getMessage(key, params);
    return m === false ? key : m;
}

// For the text of an Error: the inserted values as they are, the page and the log escape them
const plain = (key, params) => t(key, { ...['', ...params], interpolation: { escapeValue: false } });

function esc(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// null without the FC's unique ID: the wizard does not start then (open)
const fcKey = () => fcIdentityKey(FC);

function loadSavedBuild() {
    const e = savedEntry();
    return e ? e.build : null;
}

// Stored build that gives this preset: the one started last, else the one applied last
function storedBuild(preset) {
    const e = savedEntry();
    return [e?.build, e?.result?.build].find((b) => b && presetFor(b) === preset);
}

function saveBuild(build, result) {
    const prev = readPerFc(store, STORE_BUILDS, FC) || {};
    // a run that is only started keeps the last result, with the build that was applied
    const kept = prev.result ? { build: prev.build, ...prev.result } : null;
    writePerFc(store, STORE_BUILDS, FC, { build, result: result || kept });
}

function savedEntry() {
    const e = readPerFc(store, STORE_BUILDS, FC);
    if (!e) return null;
    // older entries held only the build
    return e.build ? e : { build: e, result: null };
}

/*
 * Recovery record of this FC (js/servoWizardSession.js holdRecoveryPlan): written before the
 * MANUAL slot is set or a servo is first held, cleared once that is undone. What is left
 * after a lost connection is undone on the next connection (servoHoldRecovery).
 */
function recoveryRecord() {
    return readPerFc(store, STORE_RECOVERY, FC);
}

function updateRecovery(change) {
    const prev = recoveryRecord() || {};
    const rec = change({ slot: prev.slot ?? null, slotBefore: prev.slotBefore ?? null, servos: { ...(prev.servos || {}) } });
    writePerFc(store, STORE_RECOVERY, FC, rec.slot === null && !Object.keys(rec.servos).length ? null : rec);
}

const recordedSlot = () => {
    const rec = recoveryRecord();
    return rec && Number.isInteger(rec.slot) ? rec.slot : null;
};
const recordedServos = () => Object.keys((recoveryRecord() || {}).servos || {});

/* ---------------- FC access ---------------- */

const plainRule = (r) => ({
    target: r.getTarget(), input: r.getInput(), rate: r.getRate(), speed: r.getSpeed(), condition: r.getConditionId(),
});

function readServoRulesPlain() {
    return FC.SERVO_RULES.get().map(plainRule);
}

function withTimeout(promise, ms, name) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`No answer to ${name}`)), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// MSP request that fails if the FC did not answer (refused, given up or timed out)
async function mspCall(code, data, ownSave) {
    const name = MSP.getCodeName(code);
    return mspResult(await withTimeout(MSP.promise(code, data, undefined, ownSave), MSP_TIMEOUT_MS, name), name);
}

async function loadLogicConditions() {
    const complete = await withTimeout(new Promise((resolve) => mspHelper.loadLogicConditions(resolve)), LOAD_TIMEOUT_MS, 'logic conditions');
    if (!complete) throw new Error(t('logicConditionsIncomplete'));
}

// The build page stays usable after a failed load: with a gap in the list every later condition
// stands in the wrong slot, so it gives no backup and no free slots
function requireLogicConditions() {
    if (!mspHelper.logicConditionsComplete()) throw new Error(t('logicConditionsIncomplete'));
}

/*
 * Mixer settings of FC.MIXER_CONFIG to the active profile, in RAM. Always the first mixer write of a step.
 * MSP does not read those of the other profile (fc_msp.c:1765), and reading them by a profile switch over
 * MSP would save (setConfigMixerProfileAndWriteEEPROM). So nothing is written that the profile has already,
 * and anything else has to show up there: a write that landed in the other profile leaves this one as it
 * was. Until that is clear lastWrite.mixerOpen holds them (also if the answer was lost), and nothing is
 * saved before the run's own profile shows them or a power cycle (requireOtherProfile). Returns the
 * settings the profile has now.
 */
async function saveMixerConfig() {
    const target = mixerFields(FC.MIXER_CONFIG);
    const uptime = await readUptime();
    if (uptime === null) throw new Error(`No answer to ${MSP.getCodeName(MSPCodes.MSP2_INAV_MISC2)}`);
    W.lastWrite = { uptime, at: Date.now(), mixerOpen: W.lastWrite?.mixerOpen || null };
    updateRun();
    const found = await readOwnMixer();
    if (!found) throw new Error(t('servoWizardOtherMixerProfile', [W.mixerProfile + 1]));
    if (!sameMixerFields(found, target)) {
        Object.assign(FC.MIXER_CONFIG, target);
        W.lastWrite.mixerOpen = target;
        updateRun();
        holdSaves();
        await mspCall(MSPCodes.MSP2_INAV_SET_MIXER, mspHelper.crunch(MSPCodes.MSP2_INAV_SET_MIXER));
        const written = await readOwnMixer();
        if (!written || !sameMixerFields(written, target)) throw runMixed([{ part: 'mixer', other: false }]);
        W.lastWrite.mixerOpen = null;
        updateRun();
    }
    return target;
}

// Mixer settings of the run's profile, null if another one was active meanwhile
async function readOwnMixer() {
    const before = await fcIo.mixerProfile();
    await mspCall(MSPCodes.MSP2_INAV_MIXER);
    const mixer = mixerFields(FC.MIXER_CONFIG);
    return before === W.mixerProfile && await fcIo.mixerProfile() === before ? mixer : null;
}
/*
 * MANUAL while the servo wizard or the Throws Wizard is open: without a
 * mode on the radio the FC flies its default ACRO, the stick inputs are then PID outputs and
 * the surfaces do not go to their full throws. A free mode slot gets MANUAL over the whole
 * channel range of CH5 (900..2100 us, rc_modes.c:239-251), RAM only: the firmware switches
 * to MANUAL when a MANUAL range is active (fc_core.c:812, ranges of one mode OR-ed by default,
 * mode_range_logic_operator). The slot is taken out before every EEPROM write and when the
 * last wizard closes (and before a disconnect: holdsConnection), so it never stays; the
 * recovery record covers a lost connection. EEPROM writes run through without(): never
 * with the slot, a held servo or a pose on the FC.
 */
const BOX_MANUAL = 12;         // permanent id, fc_msp_box.c:70
const MODE_STEPS_FULL = 48;    // 900 + 48 x 25 us = 2100 us
const MANUAL_OFF_TICKS = 3;    // watchdog ticks without MANUAL before it is shown (setting the slot takes a moment)
const manualMode = {
    owners: new Set(),
    slot: null,                // { index, before: [permanentId, aux, start, end] } while set
    chain: Promise.resolve(),
    offTicks: 0,               // watchdog ticks of the open page without MANUAL on the FC
    armed: false,              // as last seen by watchArmed()
    timer: null,               // runs watchArmed() while a wizard wants MANUAL
    watching: false,
    // a new tab load; a recovery still under way (started on connecting) stays first in the chain
    reset() {
        this.owners.clear();
        this.watch();
        this.slot = null;
        this.offTicks = 0;
        this.chain = recoveryRun ? recoveryRun.then(() => {}) : Promise.resolve();
    },
    // owner: 'servoWizard' | 'deflections'; resolves once the FC has the wanted state
    want(owner, on) {
        if (on && !this.owners.has(owner)) this.offTicks = 0;
        if (on) this.owners.add(owner);
        else this.owners.delete(owner);
        this.watch();
        return this.sync();
    },
    watch() {
        clearInterval(this.timer);
        this.timer = this.owners.size ? setInterval(() => this.watchArmed(), 500) : null;
        if (!this.timer) this.armed = false;
    },
    // Armed with a wizard open: MANUAL off at once (again until the FC answered), back after disarming
    async watchArmed() {
        const armed = BitHelper.bit_check(FC.CONFIG.armingFlags, ARMED_BIT); // status poll
        const ours = this.slot || recordedSlot() !== null; // recorded only: the answer to setting it was lost
        if (this.watching || (armed === this.armed && !(armed && ours))) return;
        if (armed && !this.armed) GUI.log(t('servoWizardArmed'));
        this.armed = armed;
        this.watching = true;
        await this.sync().catch(logError);
        this.watching = false;
    },
    /*
     * Watchdog tick of a page that wants MANUAL: is it really on (the FC's flight mode,
     * fc_msp_box.c:441, from the status poll)? Not with no free mode slot, another MANUAL range
     * AND-ed (rc_modes.c:278-283), CH5 outside 900..2100 us or a navigation mode that needs
     * ANGLE (fc_core.c:812). Returns whether to show that it is off.
     */
    tick() {
        // a multirotor, the hover profile of a VTOL, has no MANUAL
        this.offTicks = FC.isModeEnabled('MANUAL') || FC.MIXER_CONFIG.platformType !== PLATFORM.AIRPLANE ? 0 : this.offTicks + 1;
        return this.isOff();
    },
    isOff() {
        return this.offTicks >= MANUAL_OFF_TICKS;
    },
    sync() {
        this.chain = this.chain.catch(() => {}).then(() => this.set(this.owners.size > 0 && !this.armed));
        return this.chain;
    },
    async set(on) {
        if (!GUI.connected_to) {
            this.slot = null;
            return;
        }
        // a recorded slot without this.slot: the answer to setting it was lost, or a leftover
        // the recovery could not undo. Still the MANUAL range on the FC: ours again.
        if (!this.slot && recordedSlot() !== null) await this.adopt();
        if (on && !this.slot) {
            // never set while armed; "start" and unlocking a value ask again
            if (await fcIo.isArmed()) {
                this.armed = true;
                GUI.log(t('servoWizardArmed'));
                return;
            }
            await mspCall(MSPCodes.MSP_MODE_RANGES);
            const ranges = FC.MODE_RANGES || [];
            const index = ranges.findIndex((m) => !(m.range.start < m.range.end)); // unused: start == end
            if (index < 0) {
                GUI.log(t('servoWizardManualNoSlot'));
                return;
            }
            const m = ranges[index];
            const before = [m.id, m.auxChannelIndex, (m.range.start - 900) / 25, (m.range.end - 900) / 25];
            // recorded before the write: the connection may end before its answer
            updateRecovery((r) => ({ ...r, slot: index, slotBefore: before }));
            await mspCall(MSPCodes.MSP_SET_MODE_RANGE, [index, BOX_MANUAL, 0, 0, MODE_STEPS_FULL]);
            this.slot = { index, before };
        } else if (!on && this.slot) {
            const { index, before } = this.slot;
            // an unused slot as it was; its box must exist (fc_msp.c:2300), ARM (0) always does.
            // Ours until the FC answered: a failed write keeps it known (and recorded).
            await mspCall(MSPCodes.MSP_SET_MODE_RANGE, [index, before[2] < before[3] ? before[0] : 0, before[1], before[2], before[3]]);
            this.slot = null;
            updateRecovery((r) => ({ ...r, slot: null, slotBefore: null }));
        }
    },
    /*
     * A recorded slot is read back: if the FC still has the wizards' MANUAL range there it is
     * ours (this.slot), else the record of it is cleared. A failed read is logged and thrown.
     */
    async adopt() {
        try {
            await mspCall(MSPCodes.MSP_MODE_RANGES);
        } catch (e) {
            GUI.log(t('servoWizardRecoveryFailed', [errorText(e)]));
            throw e;
        }
        const rec = recoveryRecord();
        if (!rec || !Number.isInteger(rec.slot)) return;
        const plan = holdRecoveryPlan({ record: { ...rec, servos: {} }, modeRanges: FC.MODE_RANGES || [] });
        if (plan.slotWrite) this.slot = { index: rec.slot, before: rec.slotBefore };
        else updateRecovery((r) => ({ ...r, slot: null, slotBefore: null }));
    },
    /*
     * fn (an EEPROM write, or a profile switch, which writes the EEPROM too: fc_msp.c:2236-2238,
     * :3843-3848, :3877-3882) in the chain, with the slot out and nothing held: refuses while
     * a servo is held (Throws Wizard), a pose stands (check page) or a slot of ours may still
     * be on the FC. The slot comes back afterwards while a wizard still wants it.
     */
    without(fn) {
        const run = async () => {
            if ((W.pose && W.pose.posed) || recordedServos().length) throw new Error(t('servoWizardHeldNoSave'));
            const had = !!this.slot;
            if (had) await this.set(false);
            else if (recordedSlot() !== null) await recoverNow({ servos: false });
            if (recordedSlot() !== null) throw new Error(t('servoWizardHeldNoSave'));
            try {
                return await fn();
            } finally {
                if (had && this.owners.size) await this.set(true).catch(logError);
            }
        };
        const p = this.chain.catch(() => {}).then(run);
        this.chain = p;
        return p;
    },
};

// Never with the MANUAL slot, a held servo or a pose in it (manualMode.without)
function saveToEeprom() {
    return manualMode.without(async () => {
        // the FC refuses it while armed (mspResult): said in the wizard's words first
        if (await fcIo.isArmed()) throw new Error(t('servoWizardArmed'));
        await mspCall(MSPCodes.MSP_EEPROM_WRITE);
    });
}

/*
 * Undo what the recovery record of this FC still finds on it (RAM only), then clear the
 * record. opts.servos false: the slot only. Throws if the FC did not answer; the record stays.
 */
async function recoverNow(opts = {}) {
    const rec = recoveryRecord();
    if (!rec) return;
    if (!GUI.connected_to) throw new Error(t('servoWizardPoseLost'));
    const record = opts.servos === false ? { ...rec, servos: {} } : rec;
    await mspCall(MSPCodes.MSP_MODE_RANGES);
    const servoConfig = Object.keys(record.servos).length ? await fcIo.readServoConfig() : [];
    const plan = holdRecoveryPlan({ record, modeRanges: FC.MODE_RANGES || [], servoConfig });
    if (plan.slotWrite) await mspCall(MSPCodes.MSP_SET_MODE_RANGE, plan.slotWrite);
    for (const w of plan.servoWrites) await fcIo.writeServoConfig(w.index, w.cfg);
    updateRecovery((r) => ({ slot: null, slotBefore: null, servos: opts.servos === false ? r.servos : {} }));
    const undone = [...(plan.slotWrite ? [`MANUAL #${plan.slotWrite[0] + 1}`] : []), ...plan.servoWrites.map((w) => `S${w.index}`)];
    if (undone.length) GUI.log(t('servoWizardRecovered', [undone.join(', ')]));
}

let recoveryRun = null;
let recoveryError = '';

/*
 * On connecting and on every mixer tab load: leftovers of an interrupted session on this FC
 * (USB pulled while the MANUAL slot or a held servo was in RAM) are undone before anything
 * reads or saves. In the MANUAL chain, so no slot is set meanwhile. Resolves true when
 * nothing is left, false (and logs) if the FC did not answer; never rejects.
 */
export function servoHoldRecovery() {
    if (recoveryRun) return recoveryRun;
    if (!recoveryRecord()) return Promise.resolve(true);
    const p = manualMode.chain.catch(() => {}).then(() => recoverNow());
    manualMode.chain = p;
    recoveryRun = p.then(() => {
        recoveryError = '';
        return true;
    }, (e) => {
        recoveryError = errorText(e);
        logError(e);
        GUI.log(t('servoWizardRecoveryFailed', [recoveryError]));
        return false;
    }).finally(() => { recoveryRun = null; });
    return recoveryRun;
}

// One servo rule slot, r: { target, input, rate, speed, condition }; must be answered
function writeServoRule(slot, r) {
    holdSaves();
    return mspCall(MSPCodes.MSP2_INAV_SET_SERVO_MIXER, [slot, r.target, r.input,
        BitHelper.lowByte(r.rate), BitHelper.highByte(r.rate), r.speed, r.condition]);
}

// As mspHelper.sendServoMixer, but every rule must be answered
async function sendServoRules() {
    const rules = FC.SERVO_RULES.get();
    for (let i = 0; i < rules.length; i++) await writeServoRule(i, plainRule(rules[i]));
}

const plainMotorRule = (r) => ({ throttle: r.getThrottle(), roll: r.getRoll(), pitch: r.getPitch(), yaw: r.getYaw() });

// Used motor rules of the current mixer profile, as last read from the FC
function readMotorRulesPlain() {
    return usedMotorRules(FC.MOTOR_RULES.get().map(plainMotorRule));
}

// Every motor slot of both mixer profiles, from the answer to MSP2_COMMON_MOTOR_MIXER
function takeMotorMixer(answer) {
    const { own, other } = motorMixerSlots(answer.data, FC.MOTOR_RULES.getMotorCount());
    W.ownMotorRules = own;
    W.otherMotorRules = other;
}

// One motor rule slot (MSP2_COMMON_SET_MOTOR_MIXER, motorRulePayload); must be answered
function writeMotorRule(r) {
    holdSaves();
    return mspCall(MSPCodes.MSP2_COMMON_SET_MOTOR_MIXER, motorRulePayload(r));
}

async function writeMotorRules(rules) {
    for (const r of rules) await writeMotorRule(r);
}

// The build's motor rules as slot writes: the plan's rules, further slots it writes unused
function motorPlanWrites(plan) {
    return Array.from({ length: plan.slots }, (_, i) => ({ index: i, ...(plan.rules[i] || { throttle: 0, roll: 0, pitch: 0, yaw: 0 }) }));
}

function readLogicConditionsPlain() {
    return FC.LOGIC_CONDITIONS.get().map((c) => ({
        enabled: c.getEnabled(), activatorId: c.getActivatorId(), operation: c.getOperation(),
        operandAType: c.getOperandAType(), operandAValue: c.getOperandAValue(),
        operandBType: c.getOperandBType(), operandBValue: c.getOperandBValue(), flags: c.getFlags(),
    }));
}

function servoConfigPayload(index, cfg) {
    return [
        index,
        BitHelper.lowByte(cfg.min), BitHelper.highByte(cfg.min),
        BitHelper.lowByte(cfg.max), BitHelper.highByte(cfg.max),
        BitHelper.lowByte(cfg.middle), BitHelper.highByte(cfg.middle),
        BitHelper.lowByte(cfg.rate),
    ];
}

// Every call fails without an answer from the FC, so no stale FC.* value is taken as read
const fcIo = {
    readServoConfig: async () => {
        await mspCall(MSPCodes.MSP2_INAV_SERVO_CONFIG);
        return FC.SERVO_CONFIG.map((c) => ({ min: c.min, max: c.max, middle: c.middle, rate: c.rate }));
    },
    // the used servo rules of the current mixer profile, in slot order. A rate-0 rule in the middle
    // (possible only via CLI) is dropped by FC.SERVO_RULES.cleanup(), the slots after it would shift
    readServoRules: async () => {
        await mspCall(MSPCodes.MSP2_INAV_SERVO_MIXER);
        return readServoRulesPlain();
    },
    writeServoConfig: (index, cfg) => mspCall(MSPCodes.MSP2_INAV_SET_SERVO_CONFIG, servoConfigPayload(index, cfg)),
    // without the status poll, whose own request can keep this one out of the MSP queue
    isArmed: () => withPollPaused(async () => {
        await mspCall(MSPCodes.MSPV2_INAV_STATUS);
        return BitHelper.bit_check(FC.CONFIG.armingFlags, ARMED_BIT);
    }),
    // the active one, 0-based; a switch can change it at any time
    mixerProfile: () => withPollPaused(async () => {
        await mspCall(MSPCodes.MSPV2_INAV_STATUS);
        return FC.CONFIG.mixer_profile;
    }),
};

function logicConditionPayload(c) {
    const b = [c.index, c.enabled ? 1 : 0, c.activatorId & 0xff, c.operation, c.operandAType];
    for (let i = 0; i < 4; i++) b.push(BitHelper.specificByte(c.operandAValue, i));
    b.push(c.operandBType);
    for (let i = 0; i < 4; i++) b.push(BitHelper.specificByte(c.operandBValue, i));
    b.push(c.flags);
    return b;
}

function putServoRules(rules) {
    FC.SERVO_RULES.flush();
    rules.forEach((r) => FC.SERVO_RULES.put(new ServoMixRule(r.target, r.input, r.rate, r.speed || 0, r.condition ?? -1)));
    FC.SERVO_RULES.cleanup();
    FC.SERVO_RULES.inflate(); // trailing rate-0 rules end the list on the FC (servos.c:170)
}

// Pad of every servo output from an output table ('Servo n' = n-th servo output), by output number
function servoPads(table) {
    const pads = [];
    table.forEach((label, i) => {
        const m = /^Servo (\d+)$/.exec(label);
        if (m) pads[+m[1]] = i + 1;
    });
    return pads;
}

/*
 * Servo outputs the FC offers next to the motors, and the pad of each servo position.
 * Output n carries servo number lo + n - 1, lo being the lowest servo of all mixer
 * profiles (servos.c:161-183, :618-622); during identification and after the final
 * reboot that is min(1, lowest servo of the other profile). The pads come from the
 * firmware's own assignment of the current boot if it reported one (the outputs of
 * the identification boot from the safety page on), else from the prediction.
 * motorOutputs: motor outputs to predict the capacity with (the build's, on the build
 * page); default the FC's current ones. Motor pads are never listed: only 'Servo n' entries.
 */
function servoOutputs(count, motorOutputs) {
    const isMR = false;
    const motors = FC.motorsUseTimers() ? (motorOutputs ?? FC.MOTOR_RULES.getNumberOfConfiguredMotors()) : 0;
    const ordinals = Array.from({ length: SW_LIMITS.MAX_SERVOS }, (_, i) => i + 1);
    const predicted = servoPads(FC.OUTPUT_MAPPING.getOutputTable(isMR, motors, ordinals));
    const pads = FC.OUTPUT_MAPPING.hasDirectAssignment() ? servoPads(FC.OUTPUT_MAPPING.getOutputTableDirect()) : predicted;
    const lo = Math.min(1, ...W.otherRules.filter((r) => r.rate).map((r) => r.target));
    // No output information (e.g. SITL): unknown, not zero
    const known = FC.OUTPUT_MAPPING.getOutputCount() > 0;
    // Capacity, not the current use: how many servo outputs the board can have
    const available = known ? predicted.filter(Boolean).length : undefined;
    const positions = Array.from({ length: count }, (_, p) => {
        const servo = p + 1;
        const pad = pads[servo - lo + 1];
        if (pad) return { servo, label: `S${pad}` };
        if (!known) return { servo, label: '?' };
        return { servo, label: W.sbus ? `SBUS ${servo}` : '–' };
    });
    return { available, known, positions };
}

/* ---------------- run state (survives reboot and restart) ---------------- */

function saveRun(phase) {
    const ok = writePerFc(store, STORE_RUN, FC, { fc: fcKey(), phase, build: W.build, backup: W.backup, mixerProfile: W.mixerProfile, provisionalSaved: W.provisionalSaved,
        provisionalBoot: W.provisionalBoot, lastWrite: W.lastWrite, lcTouched: W.lcTouched, motorSlots: W.motorSlots, outputEnabled: W.outputEnabled, date: new Date().toISOString() });
    // without the run record there is no way back after a reboot: never go on without it
    if (!ok) throw new Error(t('servoWizardNoFcId'));
}

// What the check of the other mixer profile needs after a reconnect, in the record as it is
// (its phase stays). There is none before the first saveRun, and a store that cannot write must not
// hold up an abort: the page itself goes on with W
function updateRun() {
    const run = readRun();
    if (!run) return;
    const { backup, mixerProfile, lastWrite } = W;
    if (!writePerFc(store, STORE_RUN, FC, { ...run, backup, mixerProfile, lastWrite })) logError(new Error('run record not updated'));
}

// The interrupted run of this FC, or null. A record of the former single form moves into
// the entries by FC under its own FC (another FC's run is never shown here).
function readRun() {
    const single = store.get(STORE_RUN_SINGLE, null);
    if (single) {
        if (single.fc) {
            const all = { ...(store.get(STORE_RUN, {}) || {}) };
            if (!all[single.fc]) all[single.fc] = single;
            store.set(STORE_RUN, all);
        }
        store.delete(STORE_RUN_SINGLE);
    }
    const run = readPerFc(store, STORE_RUN, FC);
    return run && run.fc === fcKey() ? run : null;
}

// FC on time in seconds (first value of MSP2_INAV_MISC2, fc_msp.c:1004-1006), null if the FC did not answer
async function readUptime() {
    try {
        const r = await mspCall(MSPCodes.MSP2_INAV_MISC2);
        return r && r.data && r.data.byteLength >= 4 ? r.data.getUint32(0, true) : null;
    } catch (e) {
        return null;
    }
}

// Marks the boot that must follow: "continue" checks the on time against it
async function markBoot() {
    W.provisionalBoot = { uptime: await readUptime(), at: Date.now() };
    saveRun('safety');
}

// "Continue" after an interruption: identification only after the boot with the provisional mixer
async function continueTarget() {
    // the clock first: a slow answer never looks like a boot
    const booted = bootedSince(W.provisionalBoot, { at: Date.now(), uptime: await readUptime() });
    return continuePage({ provisionalSaved: W.provisionalSaved, provisionalOnFc: hasProvisional(W.build), booted });
}

// The FC has the provisional mixer of the build; without servos that has no rule
function hasProvisional(build) {
    const rules = readServoRulesPlain();
    return generateBuild(build).servoCount ? isProvisionalMixer(rules) : !usedRules(rules).length;
}

// Without servos there is nothing to identify and to check: after the reboot straight to apply
function skipServoPages() {
    if (W.page !== 'safety' || W.gen.servoCount) return;
    // the motors are found all the same (tabs/servoWizardMotors.js); apply follows from there
    if (hasMotorStep()) {
        enterMotors();
        return;
    }
    takeFinal();
    W.page = 'apply';
}

function clearRun() {
    writePerFc(store, STORE_RUN, FC, null);
}

/* ---------------- texts ---------------- */

function avatar(stateFn) {
    const state = {};
    if (stateFn) W.gen.surfaces.forEach((s) => { state[s.id] = stateFn(s) || {}; });
    return renderAvatar(W.gen.surfaces, { state, title: t('servoWizardAvatarTitle') });
}

// Display name of an option channel function from the generator ('gear', 'free2', ...)
function functionName(f) {
    const free = /^free(\d+)$/.exec(f);
    if (free) {
        const entry = W.build && W.build.free[+free[1] - 1];
        return (entry && entry.name) || t('servoWizardRole_free');
    }
    return t('servoWizardChannel_' + f);
}

// HTML: i18next escapes the inserted values (escapeValue is on), so the result is not escaped again
function problemText(p, text = t) {
    if (p.text) return text === t ? esc(p.text) : p.text;
    const key = 'servoWizardProblem_' + p.code;
    const list = p.positions || p.servos || (p.functions || []).map(functionName);
    const params = [p.count ?? p.missing ?? p.channel ?? p.needed ?? problemSubject(p) ?? '',
        p.limit ?? p.free ?? p.mode ?? (p.profile === undefined ? '' : profileName(p.profile)), list.join(', ')];
    return text(key, params);
}

function surfaceName(s) {
    const vtolName = vtolSurfaceName(s);
    if (vtolName) return vtolName;
    if (s.role === 'free') return s.name || t('servoWizardRole_free');
    if (s.role === 'aileron' && s.both) return t('servoWizardRole_aileronBoth');
    let name = t('servoWizardRole_' + (s.role === 'gimbal' ? 'gimbal_' + s.kind : s.role));
    if (s.segment && (s.role === 'aileron' || s.role === 'flap' || s.role === 'elevon')) name += ` ${s.segment}`;
    if (s.side) name += ` ${t(s.side === 'L' ? 'servoWizardLeft' : 'servoWizardRight')}`;
    return name;
}

// Gimbal answers in camera words (roll seen from behind, as the pilot sees it); values in the
// generator's convention, +1 = up / right / right. Other surfaces: directionsFor.
const GIMBAL_DIRECTIONS = {
    tilt: [[1, 'servoWizardDirCameraUp'], [-1, 'servoWizardDirCameraDown']],
    pan: [[-1, 'servoWizardDirCameraLeft'], [1, 'servoWizardDirCameraRight']],
    roll: [[-1, 'servoWizardDirCameraRollLeft'], [1, 'servoWizardDirCameraRollRight']],
};
const dirsFor = (s) => (s.role === 'gimbal' && GIMBAL_DIRECTIONS[s.kind]) || directionsFor(s);

// The run without its skipped elements (review, check page, apply)
const runGen = () => skipElements(W.gen, W.skipped);
// The control checks of the mixer the FC has now, the pilot's butterfly compensation included
const runChecks = () => (isVtol() ? vtolChecks({ ...runGen(), surfaces: W.mixer.surfaces }) : controlChecks(W.mixer));
// Elements that can still be skipped, and the one the skip list shows: picked there, else the
// clicked one, else none
function skipPicked() {
    const skippable = skipChoices(W.gen.surfaces, W.assignment, W.pos, W.skipped).filter((id) => canSkip(surfaceById(id)));
    return { skippable, id: [W.skipPick, W.selected].find((id) => skippable.includes(id)) || '' };
}
const surfaceById = (id) => W.gen.surfaces.find((s) => s.id === id);

function opt(value, current, label) {
    return `<option value="${value}" ${String(value) === String(current) ? 'selected' : ''}>${esc(label)}</option>`;
}

// entries: [[value, label]]
const options = (current, entries) => entries.map(([value, label]) => opt(value, current, label)).join('');

// Paragraphs of the boxes: a warning (the configurator's .note box), a note, an error
const warningP = (html) => `<p class="servo-wizard-warning note note_spacer">${html}</p>`;
const noteP = (html) => `<p class="servo-wizard-note">${html}</p>`;
const errorP = (html) => `<p class="servo-wizard-error">${html}</p>`;

function button(action, label, cls = '', disabled = false) {
    return `<a class="modal__button ${cls} ${disabled ? 'is-disabled' : ''}" data-action="${action}">${label}</a>`;
}

/*
 * Rows in the format of the Configuration tab (.config-section, tabs/configuration.html):
 * control on the left, its label, a help icon with the explanation on the right.
 * Checkboxes become switches (GUI.switchery() after render).
 */
function helpIcon(text) {
    return text ? `<div class="helpicon cf_tip" title="${esc(text)}"></div>` : '';
}

// A button with its help icon right next to it, also where the row of buttons wraps
function helpButton(action, label, help, cls, disabled = false) {
    return `<div class="servo-wizard-buttons">${button(action, label, cls, disabled)}${helpIcon(help)}</div>`;
}

const redoButton = () => helpButton('redo', t('servoWizardRedo'), t('servoWizardRedoHelp'));
const abortButton = (cls = 'modal__button--warning', disabled = false) => helpButton('abort', t('servoWizardAbortRestore'), t('servoWizardAbortRestoreHelp'), cls, disabled);

function selectRow(field, options, label, help, attr = 'data-field') {
    const id = `servo-wizard-${field}`;
    return `<div class="select"><select id="${id}" ${attr}="${field}">${options}</select>`
        + `<label for="${id}"><span>${label}</span></label>${helpIcon(help)}</div>`;
}

function toggleRow(attr, key, checked, label, help) {
    const id = `servo-wizard-${attr}-${key}`;
    return `<div class="checkbox"><input type="checkbox" class="toggle" id="${id}" ${attr}="${key}" ${checked ? 'checked' : ''}>`
        + `<label for="${id}"><span>${label}</span></label>${helpIcon(help)}</div>`;
}

// control: the input element(s); id: the input the label belongs to
function inputRow(control, id, label, help, cls = 'number') {
    return `<div class="${cls}">${control}<label for="${id}"><span>${label}</span></label>${helpIcon(help)}</div>`;
}

// Read-only value, as "Battery voltage" in the Configuration tab
function valueRow(value, label, state, help) {
    return `<div class="number"><input type="text" readonly class="disabled ${state}" value="${esc(value)}">`
        + `<label><span>${label}</span></label>${helpIcon(help)}</div>`;
}

/*
 * "CLI:" line under a box, as in the alignment tool: what the step writes, in the
 * format of the INAV CLI (js/servoWizardUi.js). note: planned, RAM only or saved.
 */
function cliBlock(lines, noteKey) {
    if (!lines || !lines.length) return '';
    return `<div class="servo-wizard-cli"><span class="servo-wizard-cli-title">CLI:</span>`
        + `<span class="servo-wizard-cli-note">${t(noteKey)}</span>`
        + `<code>${lines.map(esc).join('<br>')}</code></div>`;
}

// FC state checks before the backup (platform, throttle on a servo, leftover driving state)
function preflightProblems() {
    // without the slots neither a gap nor the motors of the other profile would show
    if (!motorSlotsKnown()) return motorProblems();
    const state = {
        platformType: FC.MIXER_CONFIG.platformType,
        rules: readServoRulesPlain(),
        otherRules: W.otherRules,
        servoConfig: FC.SERVO_CONFIG,
        motorSlots: W.ownMotorRules,
        // switched on in the wizard: saved with the provisional mixer
        pwmOutput: outputWanted() || W.pwmOutput,
        sitl: isSitl(),
    };
    if (!isVtol()) return [...preflight(state), ...motorProblems()];
    return vtolPreflight(state).map((p) => (p.code === 'PWM_OUTPUT_DISABLED' ? { ...p, text: t('servoWizardVtolOutputDisabled') } : p));
}

// The motor mixer of both profiles was read (null: the read failed)
const motorSlotsKnown = () => Array.isArray(W.ownMotorRules) && Array.isArray(W.otherMotorRules);

function motorProblems() {
    if (!motorSlotsKnown()) return [{ code: 'MOTOR_RULES_UNKNOWN', severity: 'error' }];
    if (isVtol()) return []; // its motors are js/vtolWrite.js's, in both profiles (vtolPreflight)
    return motorRuleProblems(motorBuild(W.build), motorRulesBefore(), motorSign(), onAirplane(), W.otherMotorRules);
}

// Right before the run writes: MSP writes the active mixer profile, and after a change the run's rules
// would replace those of the other one. A run record of an earlier version does not name its profile:
// one that is no airplane's cannot be the run's
async function requireRunProfile() {
    if (isVtol()) return; // its steps switch between the profiles (js/vtolWrite.js)
    const active = await fcIo.mixerProfile();
    if (Number.isInteger(W.mixerProfile)) {
        if (active !== W.mixerProfile) throw new Error(t('servoWizardOtherMixerProfile', [W.mixerProfile + 1]));
    } else {
        await mspCall(MSPCodes.MSP2_INAV_MIXER);
        if (!onAirplane()) throw new Error(t('servoWizardNoAirplaneProfile'));
    }
    if (W.backup) await requireOtherProfile();
}

// Both mixer profiles in RAM, every slot (profileMismatches); null if the switch moved meanwhile, or if
// another profile than run is active (null: any)
async function readProfiles(run = W.mixerProfile) {
    const read = async (code) => {
        const answer = await mspCall(code);
        if (!answer?.data?.byteLength) throw new Error(`No answer to ${MSP.getCodeName(code)}`);
        return answer;
    };
    const profile = await fcIo.mixerProfile();
    await read(MSPCodes.MSP2_INAV_MIXER);
    const mixer = mixerFields(FC.MIXER_CONFIG);
    const servos = servoMixerSlots((await read(MSPCodes.MSP2_INAV_SERVO_MIXER)).data, FC.SERVO_RULES.getServoRulesCount());
    const motorAnswer = await read(MSPCodes.MSP2_COMMON_MOTOR_MIXER);
    const motors = motorMixerSlots(motorAnswer.data, FC.MOTOR_RULES.getMotorCount());
    // once more: the settings go back to the FC from here, and no other read would show them from the other profile
    await read(MSPCodes.MSP2_INAV_MIXER);
    if (!sameMixerFields(mixer, mixerFields(FC.MIXER_CONFIG))) return null;
    if (await fcIo.mixerProfile() !== profile || profile !== (run ?? profile)) return null;
    if (!servos.own || !motors.own) throw new Error(t('servoWizardProblem_MOTOR_RULES_UNKNOWN'));
    // with the other profile active (mixedLeft) the page keeps the motor rules of its own
    if (profile === (W.mixerProfile ?? profile)) takeMotorMixer(motorAnswer);
    return { profile, own: { mixer, servoRules: servos.own, motorRules: motors.own }, other: { servoRules: servos.other, motorRules: motors.other } };
}

// A new run: the page may be older than the last flip of the switch, so everything the backup takes from
// the mixer is read once more, and twice: nothing tells yet which rules belong to which profile. Returns
// the other profile, for the backup
async function readBeforeRun() {
    await refuseMixedThrows({ at: Date.now(), uptime: await readUptime() });
    const first = await readProfiles();
    const found = first && await readProfiles();
    if (!found || profileMismatches(found, null, first.other).length) throw new Error(t('servoWizardOtherMixerProfile', [W.mixerProfile + 1]));
    if (!onAirplane()) throw new Error(t('servoWizardNoAirplaneProfile'));
    W.otherRules = found.other.servoRules.filter((r) => r.rate);
    return found.other;
}

/*
 * The other mixer profile is as before the run, before anything is written: else an earlier write of the
 * run landed there, or may have (lastWrite.mixerOpen). It is never written back, that takes the switch;
 * nothing was saved, so a power cycle brings it back.
 * If the FC has booted since the last write of the run, what it has is what it has saved, and the run
 * saves nothing mixed (requirePlanned): then the pilot changed it, e.g. in the Mixer tab. Told once, and
 * it stays as it is.
 * Assumed: if the profiles were mixed before that boot (lastWrite.mixed), something else may have saved the
 * mix, e.g. "Save" in another tab. The wizard cannot tell, nor put it right: it says so once, with what to
 * check, also for mixer settings that MSP does not show. Then the pilot decides.
 * Without a second profile in the firmware nothing can land there, and its lists are empty.
 * Assumed: a run record of an earlier version does not have the other profile and does not tell when it
 * wrote, so it is taken only after a power cycle, as the FC has it saved then. What an earlier version may
 * have saved into it by a flip of the switch cannot be told from there.
 */
async function requireOtherProfile() {
    const found = await readProfiles();
    if (!found) throw new Error(Number.isInteger(W.mixerProfile) ? t('servoWizardOtherMixerProfile', [W.mixerProfile + 1]) : t('servoWizardNoAirplaneProfile'));
    const single = !found.other.servoRules.length && !found.other.motorRules.length;
    const known = W.backup.other ?? (single ? found.other : undefined);
    const changed = known ? profileMismatches(found, null, known) : [];
    // the run's own profile shows what was sent: it did not land in the other one. No proof once they were mixed
    const open = !!W.lastWrite?.mixerOpen && !single && (W.lastWrite.mixed || !sameMixerFields(found.own.mixer, W.lastWrite.mixerOpen));
    if (known && !changed.length && !open) {
        W.mixerProfile ??= found.profile;
        W.backup.other = known;
        if (W.lastWrite?.mixerOpen || W.lastWrite?.mixed) {
            Object.assign(W.lastWrite, { mixerOpen: null, mixed: false });
            updateRun();
        }
        return;
    }
    // the clock first: a slow answer never looks like a boot
    const clock = { at: Date.now(), uptime: await readUptime() };
    const parts = changed.length || !known ? changed : [{ part: 'mixer', other: true }];
    // without a write of the run yet it was the pilot all the same
    if (!(known && !W.lastWrite) && !bootedAfter(W.lastWrite, clock)) {
        if (known) throw runMixed(parts);
        // the first time: from here on a boot can be told
        if (!Number.isFinite(W.lastWrite?.uptime)) W.lastWrite = { uptime: clock.uptime, at: Date.now(), mixerOpen: null };
        updateRun();
        throw new Error(t('servoWizardOtherProfileUnknown'));
    }
    // both may be airplanes: the provisional mixer tells which one is the run's
    if (!known && !isProvisionalMixer(found.own.servoRules) && isProvisionalMixer(found.other.servoRules)) throw new Error(t('servoWizardNoAirplaneProfile'));
    W.mixerProfile = found.profile;
    let warning = null;
    if (W.lastWrite?.mixed && parts.length) warning = mixedProfiles(parts, W.mixerProfile, 'servoWizardOtherProfileMaybeMixed');
    else if (changed.length) warning = new Error(t('servoWizardOtherProfileChanged', [otherProfile() + 1]));
    // while leaving it is only in the log: not told yet, the next step on the page says it
    if (warning && W.leaving) throw warning;
    W.backup.other = found.other;
    if (W.lastWrite) Object.assign(W.lastWrite, { mixerOpen: null, mixed: false });
    updateRun();
    if (warning) throw warning;
}

const otherProfile = (run = W.mixerProfile) => (run === 0 ? 1 : 0);

// The switch moved while the run wrote, or the Throws Wizard (its own text). parts: profileMismatches
function mixedProfiles(parts, run = W.mixerProfile, text = 'servoWizardProfilesMixed') {
    const names = parts.map(({ part, other }) => (part === 'profile' ? t('servoWizardPart_profile')
        : t('servoWizardPartOfProfile', [t('servoWizardPart_' + part), (other ? otherProfile(run) : run) + 1])));
    return Object.assign(new Error(t(text, [names.join(', '), run + 1])), { mixed: true });
}

// Of a run: kept in its record, a boot later does not make it the pilot's change (requireOtherProfile)
function runMixed(parts) {
    if (W.lastWrite) W.lastWrite.mixed = true;
    updateRun();
    return mixedProfiles(parts);
}

/*
 * Right before every save, and after every other write of the mixer: both profiles read back, the run's
 * as planned (profileMismatches), the other one as before the run. Nothing that writes a mixer may stand
 * between this and the save.
 */
async function requirePlanned(planned) {
    const found = await readProfiles();
    if (!found) throw runMixed([{ part: 'profile', other: false }]);
    const parts = profileMismatches(found, planned, W.backup.other);
    if (parts.length) throw runMixed(parts);
    releaseSaves();
}

// Before a run goes on: one of an earlier version may have started with rules that are refused now
function requireMotorRules() {
    const [problem] = motorProblems();
    if (problem) throw new Error(problemText(problem, plain));
}

// Motors in the other mixer profile too: the motor rules of this one stay as they are, a differential
// thrust set for the build does not count
const otherMotors = () => (W.otherMotorRules || []).some((r) => r.throttle);
const motorBuild = (build) => (otherMotors() ? { ...build, diffThrust: null } : build);

// Output off on a real FC: the switch of the Outputs tab, same label and tip
const outputOff = () => W.pwmOutput === false && !isSitl();
// Not for a VTOL: both its profiles are written and restored without features (js/vtolWrite.js)
const outputWanted = () => W.enableOutput && !isVtol();
const outputRow = () => (outputOff() && !isVtol()
    ? toggleRow('data-output', 'pwm', W.enableOutput, t('featurePWM_OUTPUT_ENABLE'), t('featurePWM_OUTPUT_ENABLETip')) : '');

/*
 * PWM_OUTPUT_ENABLE in RAM on a freshly read mask (no other feature changes), read back.
 * Takes effect at boot only (pwm_mapping.c:478, :529), so it is saved with the next EEPROM write.
 */
async function writePwmOutput(on) {
    await mspCall(MSPCodes.MSP_FEATURE);
    const bit = FC.getFeatures().find((f) => f.name === 'PWM_OUTPUT_ENABLE').bit;
    FC.FEATURES = on ? BitHelper.bit_set(FC.FEATURES, bit) : BitHelper.bit_clear(FC.FEATURES, bit);
    await mspCall(MSPCodes.MSP_SET_FEATURE, mspHelper.crunch(MSPCodes.MSP_SET_FEATURE));
    await mspCall(MSPCodes.MSP_FEATURE);
    if (FC.isMotorOutputEnabled() !== on) throw new Error(t('servoWizardOutputRefused'));
}

// SITL: no servo pins and no airplane to look at; the model plays the airplane while identifying
const isSitl = () => FC.CONFIG && FC.CONFIG.boardIdentifier === 'SITL';

// The motor rules before the run (backup), else as on the FC: sides and ratio of twin motors
const motorRulesBefore = () => (W.backup && W.backup.motorRules) || readMotorRulesPlain();

// -1 with motor_direction_inverted, which turns the yaw mix round (mixer.c motorYawMultiplier;
// MSP2_INAV_MIXER, read with the FC's state)
function motorSign() {
    return FC.MIXER_CONFIG.yawMotorDirection ? -1 : 1;
}

// The active mixer profile is an airplane's (the wizard opens on no other): only there a motor rule
// with a roll or pitch weight is a leftover
const onAirplane = () => FC.MIXER_CONFIG.platformType == PLATFORM.AIRPLANE;

// Motor plan of a build against the FC's current motor rules, and the motor outputs at boot after it
function motorPlanFor(build) {
    // a VTOL has its motors in both profiles, written by js/vtolWrite.js
    if (build.vtol) return { rules: [], slots: 0, write: false, outputs: LAYOUTS[build.vtol.layout].motors.length };
    const plan = planMotorRules(motorBuild(build), readMotorRulesPlain(), motorSign(), motorRulesBefore(), onAirplane());
    // every slot is written, so that nothing is left behind the rules
    return { ...plan, slots: plan.write ? Math.max(plan.slots, FC.MOTOR_RULES.getMotorCount()) : 0, outputs: motorOutputCount(plan.rules, W.otherMotorRules || []) };
}

function generateForFc(build) {
    // Servo capacity with the build's motors: two wing motors take one output more
    const motors = motorPlanFor(build).outputs;
    return generateBuild(build, { servoOutputs: servoOutputs(0, motors).available, maxRules: FC.SERVO_RULES.getServoRulesCount(), sbus: W.sbus, modeRanges: W.modeRanges, throttleIdle: W.throttleIdle });
}

const buildIndexes = () => Array.from({ length: W.gen.servoCount }, (_, p) => FIRST_SERVO + p);

/* ---------------- box contents ---------------- */

// Ailerons: 0..4 segments per wing, or one servo for both; a flying wing has 1..4 elevons per wing.
// On a V-tail the single servo is its own preset (29): only there, and there only that.
function aileronOptions(b) {
    const segments = (current) => [1, 2, 3, 4].map((v) => opt(v, current, v)).join('');
    if (isFlyingWing(b.tail)) return segments(b.ailerons);
    const value = b.singleAileron ? 'single' : b.ailerons;
    const single = isTailsitter(b) ? '' : opt('single', value, t('servoWizardAileronSingle'));
    if (b.tail === TAIL.VTAIL) return b.singleAileron ? single : opt(0, value, 0) + segments(value);
    return opt(0, value, 0) + single + segments(value);
}

function airframeRows(b) {
    const wing = isFlyingWing(b.tail);
    const xwing = b.vtol?.layout === 'xwing'; // its four elevons are fixed
    // Throw per segment, outboard first; an aileron's outboard segment is fixed at 100 (normalizeBuild),
    // then the flaps' roll throw with full span ailerons
    const segments = b.ailerons && !b.singleAileron && !xwing && (wing || b.ailerons > 1);
    const fixed = (i) => (!wing && i === b.ailerons - 1 ? ' readonly class="disabled servo-wizard-factor"' : ' class="servo-wizard-factor"');
    const factors = (segments ? b.aileronFactors.map((f, i) => `<input type="number"${fixed(i)} id="servo-wizard-factor-${i}" data-factor="${i}" value="${f}" min="10" max="100">`).reverse() : [])
        .concat(b.fullSpanAilerons ? [`<input type="number" class="servo-wizard-factor" id="servo-wizard-factor-flap" data-field="fullSpanFactor" value="${b.fullSpanFactor}" min="10" max="100">`] : []);
    const factorsLabel = !b.fullSpanAilerons ? 'servoWizardAileronFactors' : segments ? 'servoWizardAileronFlapFactors' : 'servoWizardFullSpanFactor';
    const factorsHelp = [segments && 'servoWizardAileronFactorsHelp', b.fullSpanAilerons && 'servoWizardFullSpanFactorHelp'].filter(Boolean);
    // only with flaps
    const flapToggle = (key, label, help) => (b.flaps ? toggleRow('data-field', key, b[key], t(label), t(help)) : '');
    return [
        b.vtol && !xwing ? tailRow() : '',
        xwing ? '' : selectRow('ailerons', aileronOptions(b), t(wing ? 'servoWizardElevons' : 'servoWizardAilerons'), t(wing ? 'servoWizardWingNote' : 'servoWizardAileronsHelp')),
        factors.length ? inputRow(`<span class="servo-wizard-factors">${factors.join('')}</span>`,
            segments ? `servo-wizard-factor-${b.ailerons - 1}` : 'servo-wizard-factor-flap', t(factorsLabel), factorsHelp.map((key) => t(key)).join(' ')) : '',
        wing || b.singleAileron || isTailsitter(b) ? '' : selectRow('differential', options(b.differential, [[DIFFERENTIAL.RULES, t('servoWizardDiffRules')],
            [DIFFERENTIAL.ENDPOINTS, t('servoWizardDiffEndpoints')], [DIFFERENTIAL.NONE, t('servoWizardDiffNone')]]), t('servoWizardDifferential'), t('servoWizardDifferentialHelp')),
        wing ? '' : selectRow('flaps', options(b.flaps, [[0, 0], [1, 1], [2, 2]]), t('servoWizardFlaps'), t('servoWizardFlapsHelp')),
        flapToggle('butterfly', 'servoWizardButterfly', 'servoWizardButterflyHelp'),
        flapToggle('camberFlaps', 'servoWizardCamberFlaps', 'servoWizardCamberFlapsHelp'),
        flapToggle('snapFlaps', 'servoWizardSnapFlaps', 'servoWizardSnapFlapsHelp'),
        b.snapFlaps ? warningP(t('servoWizardSnapFlapsWarning')) : '',
        flapToggle('fullSpanAilerons', 'servoWizardFullSpanAilerons',
            b.camberFlaps ? 'servoWizardFullSpanAileronsHelp' : 'servoWizardFullSpanAileronsHelpNoCamber'),
        // flaperons: the ailerons also as flaps; with or without flaps, not with one aileron servo
        b.ailerons && !wing && !b.singleAileron ? toggleRow('data-field', 'flaperons', b.flaperons, t('servoWizardFlaperons'),
            t('servoWizardFlaperonsHelp')) : '',
        selectRow('spoilers', options(b.spoilers, [[SPOILER.NONE, t('servoWizardSpoilerNone')], [SPOILER.WING, t('servoWizardSpoilerWing')],
            [SPOILER.CENTER, t('servoWizardSpoilerCenter')]]), t('servoWizardSpoilers'), t('servoWizardSpoilersHelp')),
        b.vtol ? surfaceRows() : '',
    ].join('');
}

const DRIVE_NAMES = {
    [DRIVE.NONE]: 'servoWizardDriveNone', [DRIVE.NOSE]: 'servoWizardDriveNose', [DRIVE.PUSHER]: 'servoWizardDrivePusher',
    [DRIVE.TWIN]: 'servoWizardDriveTwin', [DRIVE.TWIN_TRACTOR]: 'servoWizardDriveTwinTractor', [DRIVE.MAST]: 'servoWizardDriveMast',
    [DRIVE.EDF]: 'servoWizardDriveEdf',
};

// Differential thrust of two wing motors, 0..100 %; the label shows the value while dragging.
// state: diffThrustFor(); locked: motors whose sides the mixer does not give. other: motors in the other
// mixer profile, the rules stay as they are.
function diffThrustRow({ percent, locked, other = false }) {
    const id = 'servo-wizard-diffThrust';
    const slider = inputRow(`<input type="range" id="${id}" data-field="diffThrust" value="${percent}" min="0" max="100" step="1" ${locked || other ? 'disabled' : ''}>`,
        // as wide as the text field of the free channels; the value and % stay on one line
        id, `${t('servoWizardDiffThrust')}: <span class="servo-wizard-diffThrust">${percent}</span>&nbsp;%`, t('servoWizardDiffThrustHelp'), 'number servo-wizard-text');
    const why = other ? 'servoWizardDiffThrustOtherProfile' : 'servoWizardDiffThrustLocked';
    return slider + (locked || other ? noteP(t(why)) : '');
}

// The motor rules that change or go away as they were before the run, named as on the Mixer tab, and what
// becomes of the sides of two wing motors: kept, or motor 1 on the left in new rules. The check without
// propellers is with it (twinWarning)
function lostMotorsNote(build) {
    const lost = lostMotorRules(build, motorRulesBefore(), onAirplane());
    const fresh = freshTwins(build);
    const sides = fresh ? noteP(t('servoWizardTwinNote')) : '';
    if (!lost.length) return sides;
    const axes = [['controlAxisThrottle', 'throttle'], ['controlAxisRoll', 'roll'], ['controlAxisPitch', 'pitch'], ['controlAxisYaw', 'yaw']];
    const list = lost.map((r) => `M${r.motor}: ${axes.map(([key, field]) => `${t(key)} ${r[field]}`).join(', ')}`).join('; ');
    return warningP(t('servoWizardMotorRulesLost', [list])) + (isTwin(build.drive) && !fresh ? noteP(t('servoWizardMotorSidesKept')) : sides);
}

// Two wing motors with new rules, motor 1 on the left: the rules before do not stay for them
const freshTwins = (build) => isTwin(build.drive) && !keptMotorRules(build, motorRulesBefore(), onAirplane());

// Motor outputs that run in both mixer profiles, 1-based
const sharedMotors = () => (W.ownMotorRules || []).flatMap((r, i) => (r.throttle > 0 && W.otherMotorRules?.[i]?.throttle > 0 ? [i + 1] : []));

// plan: motorPlanFor(b)
function driveRows(b, plan) {
    const now = readMotorRulesPlain();
    const motorsNow = now.length;
    const thrust = isTwin(b.drive) ? { ...diffThrustFor(motorBuild(b), motorRulesBefore(), onAirplane()), other: otherMotors() } : null;
    const sameCount = plan.rules.length === motorsNow;
    const driven = plan.rules.filter((r) => r.throttle > 0);
    const shared = sharedMotors();
    return [
        // only the drives that keep the mixer tab's preset (one motor or two)
        selectRow('drive', options(b.drive, drivesFor(b).map((d) => [d, t(DRIVE_NAMES[d])])),
            t('servoWizardDrive'), [t('servoWizardDriveHelp'), isTwin(b.drive) ? t('servoWizardTwinNote') : ''].filter(Boolean).join(' ')),
        isMast(b.drive) ? toggleRow('data-field', 'motorLock', b.motorLock, t('servoWizardMotorLock'), t('servoWizardMotorLockNote')) : '',
        thrust ? diffThrustRow(thrust) : '',
        plan.write && !sameCount ? warningP(t('servoWizardMotorRulesChange', [motorsNow, plan.rules.length])) : '',
        plan.write && sameCount && isTwin(b.drive) && plan.rules.some((r, i) => r.yaw !== now[i].yaw) ? noteP(t('servoWizardMotorRulesRewrite')) : '',
        shared.length ? noteP(t('servoWizardMotorShared', [shared.join(', ')])) : '',
        lostMotorsNote(b),
        b.drive === DRIVE.NONE && driven.length ? noteP(t(driven.some((r) => r.yaw) ? 'servoWizardMotorRulesLeftYaw' : 'servoWizardMotorRulesLeft')) : '',
        freshTwins(b) ? twinWarning(b) : '',
    ].join('');
}

function optionRows(b) {
    // goggle control: no servo for the gimbal (axes 0, source GOGGLES)
    const goggles = !b.gimbal.axes && b.gimbal.source === GIMBAL_SOURCE.GOGGLES;
    const gimbalValue = goggles ? GIMBAL_SOURCE.GOGGLES : b.gimbal.axes;
    return [
        toggleRow('data-field', 'gear', b.gear, t('servoWizardGear'), t('servoWizardGearHelp')),
        selectRow('gimbalAxes', options(gimbalValue, [[0, t('servoWizardGimbalNone')], [1, t('servoWizardGimbal1')],
            [2, t('servoWizardGimbal2')], [3, t('servoWizardGimbal3')], [GIMBAL_SOURCE.GOGGLES, t('servoWizardGimbalGoggles')]]),
            t('servoWizardGimbal'), t('servoWizardGimbalHelp')),
        b.gimbal.axes ? selectRow('gimbalSource', options(b.gimbal.source, [[GIMBAL_SOURCE.HEADTRACKER, t('servoWizardGimbalHeadtracker')],
            [GIMBAL_SOURCE.STABILIZE, t('servoWizardGimbalStabilize')], [GIMBAL_SOURCE.RC, t('servoWizardGimbalRc')]]),
            t('servoWizardGimbalSource'), t('servoWizardGimbalSourceHelp')) : '',
        inputRow(`<input type="text" id="servo-wizard-free" data-field="free" value="${esc(b.free.map((f) => f.name).join(', '))}">`,
            'servo-wizard-free', t('servoWizardFree'), t('servoWizardFreeHelp'), 'number servo-wizard-text'),
    ].join('');
}

// RC channel (5..24) of an option function or a free channel
function channelRow(id, attr, channel, label) {
    return inputRow(`<input type="number" id="${id}" ${attr} value="${channel}" min="5" max="24">`, id, label, t('servoWizardChannelHelp'));
}

function channelRows(build) {
    return Object.entries(build.channels).map(([k, ch]) =>
        channelRow(`servo-wizard-ch-${k}`, `data-channel="${k}"`, ch, t('servoWizardChannel_' + k))).join('')
        + build.free.map((f, i) =>
            channelRow(`servo-wizard-free-${i}`, `data-free-channel="${i}"`, f.channel, esc(f.name || t('servoWizardRole_free')))).join('');
}

// Used / available servo outputs of this board (available unknown on SITL: used only)
function outputsText(outputs, capacity) {
    let text = String(outputs.pwm);
    if (capacity.known) text += ` / ${capacity.available}`;
    text += ' PWM';
    if (outputs.sbus) text += ` + ${outputs.sbus} SBUS`;
    if (outputs.missing) text += ` (${t('servoWizardMissing', [outputs.missing])})`;
    return text;
}

const suggestionHtml = (s) => `<br>→ ${esc(t('servoWizardSuggest_' + s.code))}`;
const budgetState = (ok) => (ok ? 'is-ok' : 'is-bad');

// Budget of servos, rules and outputs, the problems of the build and "next"
function resultRows(g, plan, errors) {
    const nonEmpty = FC.SERVO_RULES.get().some((r) => r.isUsed());
    const warnings = g.problems.filter((p) => p.severity !== 'error');
    // servo outputs after the build's motors
    const outputs = outputsText(g.outputs, servoOutputs(0, plan.outputs));
    const maxRules = FC.SERVO_RULES.getServoRulesCount();
    return [
        valueRow(`${g.servoCount} / ${SW_LIMITS.MAX_SERVOS}`, t('servoWizardBudgetServos'), budgetState(g.servoCount <= SW_LIMITS.MAX_SERVOS)),
        valueRow(`${g.ruleCount} / ${maxRules}`, t('servoWizardBudgetRules'), budgetState(g.ruleCount <= maxRules)),
        valueRow(outputs, t('servoWizardBudgetOutputs'), budgetState(!g.outputs.missing), t('servoWizardSbusState', [W.servoProtocol || '?'])),
        servoOutputs(0).known ? '' : warningP(t('servoWizardOutputsUnknown')),
        outputRow(),
        ...errors.map((p) => errorP(problemText(p) + (p.suggestions || []).map(suggestionHtml).join(''))),
        ...warnings.map((p) => warningP(problemText(p))),
        buildLogicWarnings(g),
        isVtol() ? warningP(t('servoWizardVtolReplaces')) : switchStays(),
        nonEmpty && !isVtol() ? warningP(t('servoWizardReplacesMixer')) : '',
        `<div class="servo-wizard-buttons">${button('build-next', t('servoWizardNext'), 'modal__button--main', errors.length > 0)}</div>`,
    ].join('');
}

function contentBuild(step) {
    const b = W.build;
    const g = W.gen;
    // The airframe comes from the preset picked in the mixer tab; without one the wizard cannot start
    const noAirframe = !presetAirframe(W.buildPreset);
    const errors = [...(noAirframe ? [{ code: 'NO_AIRFRAME_PRESET' }] : []), ...preflightProblems(), ...g.problems.filter((p) => p.severity === 'error')];
    const plan = motorPlanFor(b);
    const channels = channelRows(g.build);
    // One box per group, as the Configuration tab; the first carries the step number
    return [
        box(step, errorHtml() + airframeRows(b), `${step.number}. ${t('servoWizardPage_build')}: ${t('servoWizardAirframe')}`),
        b.vtol ? box(step, motorRows(), t('motors')) : box(step, driveRows(b, plan), t('servoWizardDriveLegend')),
        box(step, optionRows(b), t('servoWizardOptions')),
        channels ? box(step, channels, t('servoWizardChannels')) : '',
        box(step, resultRows(g, plan, errors), t('servoWizardResult')),
    ].join('');
}

// CLI lines of the motor rules the run writes (none if the FC's already fit the build),
// up to the last motor slot used before or after
function motorPlanLines(plan) {
    if (!plan || !plan.write) return [];
    const slots = W.ownMotorRules || [];
    const last = Math.max(plan.rules.length, ...slots.map((r, i) => (r.throttle ? i + 1 : 0)));
    return mmixLines(motorPlanWrites(plan).slice(0, last));
}

function contentReboot() {
    const lines = [...smixLines(provisionalMixer(W.gen.servoCount, FIRST_SERVO)), ...motorPlanLines(motorPlanFor(W.build)),
        ...mixerSetLines(presetFor(W.build), WIZARD_HAS_FLAPS), ...(outputWanted() ? ['feature PWM_OUTPUT_ENABLE'] : []), 'save'];
    return rebootHtml(t('servoWizardRebootIntro', [W.gen.servoCount]), lines);
}

// lines: what "write" saves, as CLI
function rebootHtml(intro, lines) {
    // After an interruption, or once the provisional mixer may be on the FC, the backup is the run's:
    // no way back to the build (a new backup would be taken from the provisional mixer), only write again and reboot, or restore
    const back = W.resumed || W.provisionalSaved ? abortButton() : button('back-build', t('servoWizardBack'));
    // The first boot with output signals, or with servo signals where motors were, or of a VTOL: propellers off before it
    const freed = rebootFrees();
    // every servo output starts at its middle (servos.c servosInit)
    const moves = isVtol() ? 'servoWizardVtolPropsReboot' : W.gen.servoCount && 'servoWizardServosReboot';
    const output = (outputWanted() ? warningP(t('servoWizardOutputOnReboot')) : '') + (moves ? warningP(t(moves)) : '')
        + (freed ? warningP(freedText(freed)) : '') + (rebootAsks() ? propRow() : '');
    return `${W.resumed && W.provisionalBoot ? warningP(t('servoWizardRebootMissing')) : ''}
    ${W.resumed ? lostMotorsNote(W.build) : ''}
    ${W.resumed && motorPlanFor(W.build).write ? warningP(t('servoWizardContinueOverwrites')) : ''}
    <p>${intro}</p>
    ${output}
    <div class="servo-wizard-buttons">
      ${back}
      ${button('write-provisional', t('servoWizardWriteProvisional'), 'modal__button--main', !provisionalReady())}
    </div>
    ${cliBlock(lines, 'servoWizardCliSaved')}`;
}

/*
 * Fewer motor outputs after a reboot: the firmware gives the outputs of the motors that go to the
 * servos (pwm_mapping.c pwmBuildTimerOutputList), and a servo output starts at its middle (servos.c
 * servosInit), about half throttle for an ESC that is still connected there. So the propellers come
 * off before such a reboot, whatever the pads turn out to be.
 */
const motorCount = (rules) => (Array.isArray(rules) && Array.isArray(W.otherMotorRules) ? motorOutputCount(rules, W.otherMotorRules) : null);
function backupMotorCount() {
    return W.backup && hasMotorSlots(W.backup) ? motorCount(W.backup.motorRules) : null;
}

// Outputs that drive a motor since the last boot, by motor number. null: the FC has outputs, but did
// not tell. None without any (SITL) or with motors on a serial bus
function motorPads() {
    if (!FC.motorsUseTimers() || FC.OUTPUT_MAPPING.getOutputCount() <= 0) return [];
    if (!W.outputsReported) return null;
    const pads = [];
    FC.OUTPUT_MAPPING.getOutputTableDirect().forEach((label, i) => {
        const m = /^Motor (\d+)$/.exec(label);
        if (m) pads.push({ motor: +m[1], pad: `S${i + 1}` });
    });
    return pads;
}

/*
 * null, or { pads }: the outputs that lose their motor, empty if not known. All of them, also one that
 * stays unused because it shares its timer with a motor that remains: no ESC belongs there any more.
 * fewer: asked for whatever the counts say.
 */
function motorsFreed(before, after, fewer = false) {
    const booted = motorPads();
    if (!fewer && !freesMotorOutputs([...before, booted ? booted.length : null], after)) return null;
    return { pads: (Number.isInteger(after) && booted || []).filter((p) => p.motor > after).map((p) => p.pad) };
}
const freedText = ({ pads }) => (pads.length ? t('servoWizardMotorOutputsFreedPads', [pads.join(', ')]) : t('servoWizardMotorOutputsFreed'));

// By the reboot with the provisional mixer. A run continued without that reboot has the build's
// motor rules already, but still the outputs of the backup's. Fewer motors in this mixer profile
// count even if the other one keeps the outputs.
function provisionalFrees() {
    const plan = motorPlanFor(W.build);
    return motorsFreed([motorCount(W.ownMotorRules), ...(W.backup ? [backupMotorCount()] : [])], plan.outputs, fewerMotorRules(plan));
}

const fewerMotorRules = (plan) => plan.write && plan.rules.length < readMotorRulesPlain().length;

// The reboot page asks anew: a tick from before was for other motors, or for the safety page
function toReboot() {
    W.safety.prop = false;
    W.page = 'reboot';
}

// More motor outputs since the last boot than the build has: its servo outputs are not there yet
const bootedWithMore = (outputs) => (motorPads() || []).length > outputs;

// By the reboot of "Abort and restore", if the build has more motors than the mixer before it
function abortFrees() {
    if (isVtol()) return vtolAbortFrees();
    if (!W.provisionalSaved) return null;
    const now = motorCount(W.ownMotorRules);
    const plan = motorPlanFor(W.build);
    if (!(W.motorSlots > 0 && Array.isArray(W.backup?.motorRules))) return motorsFreed([now, plan.outputs], now);
    const fewer = W.backup.motorRules.length < Math.max(readMotorRulesPlain().length, plan.rules.length);
    return motorsFreed([now, plan.outputs], backupMotorCount(), fewer);
}

// "Abort and restore" writes motor rules of a backup whose slots are not known (hasMotorSlots)
const restoresOldMotors = () => W.motorSlots > 0 && Array.isArray(W.backup?.motorRules) && !hasMotorSlots(W.backup);

/*
 * Servo configs (a pose, the final ones) and logic conditions of the run out of the RAM: the backup's
 * back and compared. The servos are free again, and "continue" cannot save any of them with the
 * provisional mixer. The mixer itself stays, "continue" and "abort" write it.
 */
async function restoreRunRam() {
    // a VTOL: its servo configs (its backup has the servo rules per profile, and no run of it writes conditions to RAM)
    if (isVtol()) return restoreServos();
    const b = W.backup;
    await writeServoConfigs(b.servoConfig);
    await writeLogicConditionSlots(backupSlots(W.lcTouched));
    const servoConfig = await fcIo.readServoConfig();
    if (W.lcTouched.length) await loadLogicConditions();
    const diff = restoreMismatches(b, { ...b, servoConfig, logicConditions: readLogicConditionsPlain() }, W.lcTouched);
    if (diff.length) throw new Error(t('servoWizardRestoreMismatch', [diff.map((d) => t('servoWizardPart_' + d)).join(', ')]));
    W.pose = null;
    W.session = null;
}

/*
 * "Abort and restore" stops at once, but its reboot waits for "Propeller removed" if it frees motor
 * outputs (abortFrees). asked: the abort comes from the page that asks. confirmed: its tick.
 */
const abortAsks = (asked, confirmed = !!W.safety.prop) => (asked && confirmed ? null : abortFrees());

async function holdAbort(freed, asked) {
    W.stopped = 'servoWizardStopped';
    await restoreRunRam();
    if (asked) throw new Error(freedText(freed));
}

// A VTOL asks before every reboot with the provisional mixer: its servos move, and the pads differ by board
const rebootFrees = () => (isVtol() ? vtolRebootFrees() : provisionalFrees());
const rebootAsks = () => isVtol() || outputWanted() || !!rebootFrees();
const provisionalReady = () => !rebootAsks() || !!W.safety.prop;
// "Propellers removed": on the safety page, and before a reboot that switches the output on or frees motor outputs
const propRow = () => toggleRow('data-safety', 'prop', !!W.safety.prop, t('servoWizardSafetyProp'), t('servoWizardSafetyPropHelp'));

// Functions with an end stop near their middle, or that switch at the middle (electronic retracts)
function endStopFunctions() {
    return W.gen.surfaces.some(isEndStop);
}

// All safety switches on (the end stop switch only when the build has such a function)
function safetyComplete() {
    const keys = ['prop', 'bench', 'centred', ...(endStopFunctions() ? ['endstops'] : []), ...(hasTilt() ? ['tilt'] : [])];
    return !outputOff() && keys.every((k) => W.safety[k]);
}

/*
 * "Every servo is centered" only after a confirmation: a dialog with two checkboxes, servo
 * position neutral and mechanical throws set, then Continue; no title bar, no close button,
 * no closing by a click outside or Esc. The dialog's markup is in tabs/mixer.html
 * (#servoWizardCentredContent), in the configurator's modal style.
 */
function confirmCentred() {
    if (!W.centredModal) {
        const $content = $('#servoWizardCentredContent');
        // as the configurator's "Load and apply" dialog (tabs/mixer.js: 480 x 240, buttons at the
        // bottom right), without a title bar and without a way out but Continue
        W.centredModal = new jBox('Modal', {
            width: 480,
            height: 240,
            closeButton: false,
            closeOnClick: false,
            closeOnEsc: false,
            animation: false,
            content: $content,
        });
        const $checks = $content.find('.servo-wizard-centred-check');
        const $continue = $content.find('#servo-wizard-centred-continue');
        $checks.on('change', () => {
            $continue.toggleClass('modal__button--disabled', !$checks.toArray().every((c) => c.checked));
        });
        $continue.on('click', (e) => {
            e.preventDefault();
            if ($continue.hasClass('modal__button--disabled')) return;
            W.safety.centred = true;
            W.centredModal.close();
            render();
        });
    }
    const $content = $('#servoWizardCentredContent');
    $content.find('.servo-wizard-centred-check').prop('checked', false);
    $content.find('#servo-wizard-centred-continue').addClass('modal__button--disabled');
    W.centredModal.open();
}

function contentSafety() {
    const out = servoOutputs(W.gen.servoCount);
    const offsets = DRIVE_OFFSETS_US.map((us) => opt(us, W.driveOffset, t('servoWizardDriveOffset_' + us))).join('');
    // Still off after the boot (the FC did not keep it): nothing would move
    return `${outputOff() ? errorP(t('servoWizardOutputStillOff')) : ''}
    ${W.resumed && motorPlanFor(W.build).write ? lostMotorsNote(W.build) + warningP(t('servoWizardContinueOverwrites')) : ''}
    <p>${t('servoWizardSafetyIntro')}</p>
    ${selectRow('driveOffset', offsets, t('servoWizardDriveOffset'), t('servoWizardDriveOffsetHelp'), 'data-offset')}
    ${propRow()}
    ${toggleRow('data-safety', 'bench', !!W.safety.bench, t('servoWizardSafetyBench'), t('servoWizardSafetyBenchHelp'))}
    ${toggleRow('data-safety', 'centred', !!W.safety.centred, t('servoWizardSafetyCentred'), t('servoWizardSafetyCentredHelp'))}
    ${endStopFunctions() ? toggleRow('data-safety', 'endstops', !!W.safety.endstops, t('servoWizardSafetyEndStops', [W.driveOffset]),
        t('servoWizardSafetyEndStopsHelp')) : ''}
    ${tiltSafetyRow()}
    <p>${t('servoWizardSafetyOutputs')}</p>
    <p class="servo-wizard-outputs">${out.positions.map((p) => `<span>Servo ${p.servo}: ${esc(p.label)}</span>`).join('')}</p>
    <p class="${W.provisionalSaved ? 'servo-wizard-warning' : 'servo-wizard-note'}">${t(safetyNote(W.provisionalSaved))}</p>
    <div class="servo-wizard-buttons">
      ${abortButton('')}
      ${button('start', t('servoWizardStart'), 'modal__button--main', !safetyComplete())}
    </div>
    ${cliBlock(servoLines(drivingServos(FC.SERVO_CONFIG, buildIndexes(), null)), 'servoWizardCliRam')}`;
}

// Progress bar of the identification: the servo positions, done ones and the current one marked
function progressBar(count) {
    const state = (p) => {
        if (p === W.pos) return 'is-active';
        return W.assignment[p] === undefined ? '' : 'is-done';
    };
    return Array.from({ length: count }, (_, p) =>
        `<span class="servo-wizard-progress-step ${state(p)}" data-goto="${p}">${p + 1}</span>`).join('');
}

// Answers to "which way did it move" for a surface; data-dir-surface: the surface the answer
// is for (the gimbal answers name their axis)
function dirButtons(surface, enabled) {
    const buttons = dirsFor(surface).map(([v, key]) =>
        `<a class="modal__button modal__button--main${enabled ? '' : ' is-disabled'}" data-dir="${v}" data-dir-surface="${surface.id}">${t(key)}</a>`);
    return `<div class="servo-wizard-dirs">${buttons.join('')}</div>`;
}

// sel: the clicked surface or none; held: the servo stands off centre, so directions can be answered
function identifyAnswer(sel, held) {
    if (!sel) return `<p class="servo-wizard-hint">${t('servoWizardClickSurface')}</p>`;
    if (sel.role !== 'gimbal') return `<p>${t('servoWizardWhichDirection', [surfaceName(sel)])}</p>${dirButtons(sel, held)}`;
    // one click on the camera per servo; the answer names axis and direction, axes another
    // servo already has are locked
    return `<p>${t('servoWizardWhichGimbalAxis')}</p>`
        + gimbalAxisChoices(W.gen.surfaces, W.assignment, W.pos, W.skipped).map((c) => {
            const g = surfaceById(c.surface);
            return `<p>${esc(surfaceName(g))}</p>${dirButtons(g, held && !c.taken)}`;
        }).join('');
}

function contentIdentify() {
    const n = W.gen.servoCount;
    const out = servoOutputs(n).positions[W.pos];
    const sel = W.selected && W.gen.surfaces.find((s) => s.id === W.selected);
    // The servo the session drives right now, as the CLI would set it (RAM only); none while it swings
    const s = W.session;
    // Directions only once the servo stands off centre (drive after the click)
    const held = !!(s && s.driven !== null && !s.oscillating && s.drivenSign);
    const drivenLine = s && s.snapshot && s.driven !== null && !s.oscillating
        ? servoLines(drivingServos(s.snapshot, [s.driven], { index: s.driven, us: driveTarget(s.snapshot[s.driven], s.offset).us }))
        : [];
    // Skip an element that is not installed yet: the run goes on without it (skipElements)
    const { skippable, id: skipId } = skipPicked();
    const skipRow = skippable.length ? `${selectRow('skip', options(skipId, [['', '–'], ...skippable.map((id) => [id, surfaceName(surfaceById(id))])]),
        t('servoWizardSkipElement'), t('servoWizardSkipHelp'), 'data-skip')}
    <div class="servo-wizard-buttons">${button('skip', t('servoWizardSkip'))}</div>` : '';
    const skippedNote = W.skipped.length
        ? noteP(t('servoWizardSkippedList', [W.skipped.map((id) => surfaceName(surfaceById(id))).join(', ')])) : '';
    return `
    <p class="servo-wizard-prompt">${t('servoWizardIdentifyPrompt', [W.pos + 1, out ? out.label : '', n])}</p>
    ${isSitl() ? noteP(t('servoWizardSitlSimulation')) : ''}
    <div class="servo-wizard-progress">${progressBar(n)}</div>
    ${steadyAnswer(identifyAnswer(sel, held), identifyAnswer)}
    ${pickButtons()}
    ${skipRow}
    ${skippedNote}
    <div class="servo-wizard-buttons">
      ${helpButton('nothing', t('servoWizardNothingMoved'), t('servoWizardNothingMovedHelp'))}
      ${helpButton('again', t('servoWizardAgain'), t('servoWizardAgainHelp'))}
      ${W.pos > 0 ? button('prev', t('servoWizardPrevious')) : ''}
    </div>
    ${helpButton('abort', t('servoWizardEmergencyStop'), t('servoWizardEmergencyStopHelp'), 'modal__button--warning')}
    ${cliBlock(drivenLine, 'servoWizardCliRam')}`;
}

// Logic conditions of the last run, for planLogicConditions
function lastLogic() {
    const result = savedEntry()?.result;
    return result ? { lc: result.lc, roles: result.lcRoles } : null;
}

// Logic conditions of a build on an FC that holds `existing`, with the last run's from the store.
// spoilerServos: servo numbers of the spoilers, undefined before they are identified
function planLogic(lcBuild, existing, spoilerServos) {
    return planLogicConditions(lcBuild, existing, lastLogic(), W.otherRules, spoilerServos);
}

// Spoilers that do not (or may not) retract in failsafe, and conditions of the user's that override or read their channel
function spoilerWarnings(lc, channel) {
    const onSpoilers = lc.spoilerOverrides || [];
    const others = (lc.overrides || []).filter((i) => !onSpoilers.includes(i));
    return [
        lc.spoilerShared ? warningP(t('servoWizardApplySpoilerShared', [channel])) : '',
        onSpoilers.length ? warningP(t('servoWizardApplySpoilerOverride', [channel, onSpoilers.join(', ')])) : '',
        others.length ? warningP(t('servoWizardApplyOverrides', [others.join(', ')])) : '',
        lc.readers?.length ? warningP(t('servoWizardApplySpoilerReaders', [lc.readers.join(', '), channel])) : '',
    ].join('');
}

// The same on the build page, and too few free logic conditions: a warning there, skipping an
// element may need fewer. Nothing while the conditions are not read.
function buildLogicWarnings(g) {
    if (!mspHelper.logicConditionsComplete()) return '';
    const lc = planLogic(skipElements(g, []).lcBuild, readLogicConditionsPlain());
    return lc.problems.map((p) => warningP(problemText(p))).join('') + spoilerWarnings(lc, g.build.channels.spoiler);
}

/*
 * Logic conditions and final mixer of the run as identified, without the skipped elements
 * (their rules, channels and logic conditions are left out): { lc, lcWrites, mixer }, for a VTOL
 * with mixer of the airplane profile and hover.
 * Logic conditions first: rules of the camber middle carry their slot as condition.
 * Endpoints and logic conditions from before the run: after "identify again" on the control
 * page the FC holds those of the pass before. lcWrites: the plan's slots, and the backup in
 * every other slot an earlier pass wrote.
 */
function planFinal() {
    const result = savedEntry()?.result;
    const rg = runGen();
    const lcBackup = W.backup.logicConditions;
    const spoilerServos = endStopServos(rg.surfaces.filter((s) => s.role === 'spoiler'), W.assignment, FIRST_SERVO);
    const lcBefore = logicBeforeRun(readLogicConditionsPlain(), W.lcTouched, lcBackup);
    const lc = planLogic(rg.lcBuild, lcBefore, spoilerServos);
    const planned = [...lc.conditions, ...lc.clears];
    const opts = { servoConfig: { ...W.backup.servoConfig }, previous: result?.endpoints, throws: result?.throws,
        rules: W.backup.servoRules ?? W.backup.profiles?.[0].servoRules, maxRules: FC.SERVO_RULES.getServoRulesCount(), conditions: lc.ruleConditions,
        before: { conditions: lcBefore, trigger: lc.all.find((c) => c.role === 'butterfly'), role: result?.lcRoles?.butterfly, servos: result?.servos } };
    const assignment = W.assignment.slice(0, W.gen.servoCount);
    const [mixer, hover] = isVtol() ? vtolMixers(rg, assignment, opts, W.vtol.tilt) : [buildMixer(rg, assignment, opts)];
    return { lc, lcWrites: [...logicRestoreWrites(lcBackup, W.lcTouched, planned), ...planned], mixer, hover };
}

// The plan becomes the run's
function takeFinal() {
    requireLogicConditions();
    const { lc, lcWrites, mixer, hover } = planFinal();
    Object.assign(W, { lc, lcWrites });
    const problem = lc.problems[0] ?? mixer.problems.find((p) => p.severity === 'error');
    if (problem) throw new Error(problemText(problem, plain));
    W.mixer = mixer;
    W.vtol.hover = hover;
    // a VTOL replaces both mixer profiles, anything else the active one
    const last = savedEntry()?.result;
    const { kept, dropped, lost } = mixer.compensation;
    W.lostRules = [lostServoRules(W.backup.servoRules ?? W.backup.profiles?.[0].servoRules, mixer.rules, last, [...kept, ...dropped, ...lost]),
        ...(hover ? [lostServoRules(W.backup.profiles?.[1].servoRules, hover.rules, last && { ...last, rules: last.hoverRules })] : [])];
}

// Final mixer as "to control" will build it (same inputs), for the CLI preview
function plannedMixer() {
    if (!W.backup || isVtol()) return null;
    const m = planFinal().mixer;
    return m.problems.some((p) => p.severity === 'error') ? null : m;
}

// Review table cells of a servo: its surface, the direction the user saw, and the servo rate
// that follows from the direction above middle
function reviewCells(a, surface) {
    if (!surface) return [t('servoWizardNothingMoved'), '–', ''];
    return [esc(surfaceName(surface)), t(dirsFor(surface).find((d) => d[0] === a.seen)[1]),
        t(a.measured > 0 ? 'servoWizardNormal' : 'servoWizardReversed')];
}

function contentReview() {
    // checked without the skipped elements: they need no servo
    const rg = runGen();
    const problems = checkAssignment(rg.surfaces, W.assignment);
    const errors = problems.filter((p) => p.severity === 'error');
    const byId = Object.fromEntries(W.gen.surfaces.map((s) => [s.id, s]));
    const out = servoOutputs(W.gen.servoCount).positions;
    const rows = W.assignment.map((a, p) =>
        `<tr><td>${p + 1}</td><td>${esc(out[p].label)}</td><td>${reviewCells(a, a && byId[a.surface]).join('</td><td>')}</td></tr>`).join('')
        // skipped elements: no servo; undo while the run lasts (identified then on a servo where nothing moved)
        + rg.skipped.map((id) => `<tr><td>–</td><td>–</td><td>${esc(surfaceName(byId[id]))}</td><td>${t('servoWizardSkipped')}</td>`
            + `<td><a class="modal__button" data-unskip="${id}">${t('servoWizardUnskip')}</a></td></tr>`).join('');
    // the model cannot be controlled without a primary surface: said, not blocked
    const primaryNote = rg.primaryMissing.length
        ? warningP(t('servoWizardSkippedPrimary', [rg.primaryMissing.map((id) => surfaceName(byId[id])).join(', ')])) : '';
    const nothingLeft = !rg.surfaces.length;
    const names = (p) => (p.surface ? surfaceName(byId[p.surface] || { role: 'free', name: p.surface }) : `#${p.position + 1}`);
    const planned = errors.length ? null : plannedMixer();
    let verdict = `<p class="servo-wizard-ok">${t('servoWizardReviewOk')}</p>`;
    if (errors.length) {
        const items = errors.map((p) => `<li>${t('servoWizardProblem_' + p.code, [names(p)])}</li>`).join('');
        verdict = `${errorP(t('servoWizardReviewBlocked'))}<ul>${items}</ul>`;
    } else if (nothingLeft) {
        verdict = errorP(t('servoWizardReviewAllSkipped'));
    }
    return `
    <table class="servo-wizard-table"><tr><th>Servo</th><th>${t('servoWizardOutput')}</th><th>${t('servoWizardSurface')}</th><th>${t('servoWizardMoved')}</th><th>${t('servoWizardServoRate')}</th></tr>${rows}</table>
    ${verdict}
    ${primaryNote}
    <div class="servo-wizard-buttons">
      ${redoButton()}
      ${abortButton()}
      ${button('to-control', t(hasTilt() || hasMotorStep() ? 'servoWizardNext' : 'servoWizardToControl'), 'modal__button--main', errors.length > 0 || nothingLeft)}
    </div>
    ${planned ? cliBlock([...smixLines(planned.rules), ...servoLines(planned.servos)], 'servoWizardCliPlanned') : ''}`;
}

// Two motors on the wing: differential thrust is not part of the checks
// Differential thrust to be checked on the bench. The left motors by the rules after the run: yaw right
// speeds them up (motor 1 in new rules). Rules that steer one way only do not tell the sides, but the
// rudder still changes the motors. Without yaw there is nothing to check
function twinWarning(build = W.gen.build) {
    if (!isTwin(build.drive)) return '';
    const yaws = motorPlanFor(build).rules.map((r) => (r.throttle > 0 ? r.yaw * motorSign() : 0));
    if (yaws.every((y) => !y)) return '';
    const left = yaws.flatMap((y, i) => (y > 0 ? [i + 1] : []));
    const known = left.length > 0 && yaws.some((y) => y < 0);
    return warningP(known ? t('servoWizardControlTwin', [left.join(', ')]) : t('servoWizardControlTwinOneWay'));
}

const isPosed = () => !!W.pose && W.pose.posed;

// rows: [{ move, moving, label, ok, confirmed, text, locked }], move and ok: data attributes. The
// button moves the servos, the switch next to it confirms what they did: only once they show it
const checkTable = (rows) => `<table class="servo-wizard-table">${rows.map(({ move, moving, label, ok, confirmed, text, locked }, i) => `<tr>
      <td><a class="modal__button ${moving ? 'modal__button--main' : ''}" ${move}>${label}</a></td>
      <td class="${locked ? 'is-disabled' : ''}"><input type="checkbox" class="toggle" id="servo-wizard-ok-${i}" ${ok} ${confirmed ? 'checked' : ''} ${locked ? 'disabled' : ''}>
        <label for="servo-wizard-ok-${i}">${text}</label></td></tr>`).join('')}</table>`;

// The rows of checkTable for the checks of the check page; name(check): the label of its button
const checkRows = (checks, name) => checks.map((c) => {
    const moving = W.reached === c.id && isPosed();
    return { move: `data-check="${c.id}"`, moving, label: name(c), ok: `data-ok="${c.id}"`, confirmed: W.checks[c.id], text: t('servoWizardCorrect'),
        locked: W.working || !(moving || W.checks[c.id]) };
});

function contentControl() {
    const checks = runChecks();
    const allOk = checks.every((c) => W.checks[c.id]);
    const posed = isPosed();
    const lines = W.mixer ? [...mixerSetLines(presetFor(W.build), WIZARD_HAS_FLAPS), ...motorPlanLines(W.motorPlan), ...smixLines(W.mixer.rules),
        ...servoLines(runServoConfigs()), ...logicLines(W.lcWrites)] : [];
    return `
    <p>${t('servoWizardControlIntro', [W.driveOffset])}</p>
    <div class="servo-wizard-manual" ${manualMode.isOff() ? '' : 'style="display: none"'}>${warningP(t('servoWizardManualOff'))}</div>
    <p class="servo-wizard-hint">${t('servoWizardModelHintControl')}</p>
    ${twinWarning()}
    ${checkTable(checkRows(checks, (c) => t('servoWizardCheck_' + c.id)))}
    ${W.lc && W.lc.conditions.length && runGen().lcBuild.motorLock ? noteP(t('servoWizardControlMotorLock')) : ''}
    ${noteP(t(posed ? 'servoWizardPoseHeld' : 'servoWizardPoseReleased'))}
    <div class="servo-wizard-buttons">
      ${button('release', t('servoWizardPoseRelease'), '', !posed)}
      ${redoButton()}
      ${abortButton()}
      ${button('to-apply', t('servoWizardNext'), 'modal__button--main', !allOk)}
    </div>
    ${cliBlock(lines, 'servoWizardCliRam')}`;
}

// Both Apply pages: role conditions failsafe does not switch off, rules on elevator / V-tail from
// before the run (keepCompensation), and the pilot's other rules that Apply deletes (lostServoRules;
// a VTOL has them by mixer profile). Inputs named as on the Mixer tab
function compensationNotes() {
    const { kept, dropped, lost } = W.mixer.compensation;
    const ruleList = (rules) => rules.map((r) => `S${r.target}: ${FC.getServoMixInputName(r.input)} ${r.rate} %${r.condition >= 0 ? ` (LC ${r.condition})` : ''}`).join(', ');
    const deleted = W.lostRules.map((rules, i) => (rules.length ? `${W.lostRules.length > 1 ? `${t(`servoWizardVtolProfile_${i}`)}: ` : ''}${ruleList(rules)}` : ''))
        .filter(Boolean).join('; ');
    const butterflyLc = W.lc?.ruleConditions.butterfly;
    return [
        W.lc?.ungated?.length ? warningP(t('servoWizardApplyLogicNoFailsafe', [W.lc.ungated.join(', ')])) : '',
        dropped.length ? noteP(t('servoWizardApplyCompensationDropped')) : '',
        lost.length ? warningP(t('servoWizardApplyCompensationLost', [ruleList(lost)])) : '',
        deleted ? warningP(t('servoWizardApplyRulesLost', [deleted])) : '',
        butterflyLc !== undefined && !kept.length ? noteP(t('servoWizardApplyButterflyNeutral', [butterflyLc])) : '',
    ].join('');
}

function contentApply() {
    const lcCount = W.lc ? W.lc.conditions.length : 0;
    const cleared = W.lc ? W.lc.clears.map((c) => c.index) : [];
    const kind = tuningKind(); // js/fixedWingTuning.js: all three control profiles, only untuned values
    return `
    <p>${t('servoWizardApplySummary', [W.mixer.servos.length, W.mixer.rules.length, lcCount])}</p>
    ${lcCount ? noteP(t('servoWizardApplyLogic', [W.lc.conditions.map((c) => c.index).sort((a, b) => a - b).join(', ')])) : ''}
    ${cleared.length ? noteP(t('servoWizardApplyLogicCleared', [cleared.join(', ')])) : ''}
    ${W.lc ? spoilerWarnings(W.lc, W.gen.build.channels.spoiler) : ''}
    ${W.motorSlots > 0 ? noteP(t('servoWizardApplyMotors', [motorPlanFor(W.build).rules.length])) : ''}
    ${lostMotorsNote(W.build)}
    ${twinWarning()}
    ${compensationNotes()}
    ${kind ? noteP(t('servoWizardApplyTuning', [t('fixedWingKind_' + kind)])) : ''}
    ${noteP(t('servoWizardApplyNote'))}
    <div class="servo-wizard-buttons">
      ${abortButton()}
      ${button('apply', t('servoWizardApply'), 'modal__button--main')}
    </div>
    ${cliBlock([...mixerSetLines(presetFor(W.build), WIZARD_HAS_FLAPS), 'save'], 'servoWizardCliSaved')}`;
}

function contentInterrupted() {
    const freed = abortFrees();
    const [refused] = W.backup ? motorProblems() : [];
    return `<p>${t(W.stopped || 'servoWizardInterrupted')} ${t('servoWizardContinueOverwrites')}</p>
    ${isVtol() ? noteP(t('servoWizardVtolRestoreModes')) : ''}
    ${refused ? errorP(t('servoWizardContinueRefused', [problemText(refused, plain)])) : ''}
    ${freed ? warningP(freedText(freed)) + propRow() : ''}
    ${restoresOldMotors() ? warningP(t('servoWizardMotorSlotsCheck')) : ''}
    <div class="servo-wizard-buttons">
      ${abortButton(undefined, !!freed && !W.safety.prop)}
      ${button('resume', t('servoWizardResume'), 'modal__button--main', !!refused)}
    </div>`;
}

const ACTIVE_CONTENT = {
    build: contentBuild,
    reboot: contentReboot,
    safety: contentSafety,
    identify: contentIdentify,
    review: contentReview,
    motors: contentMotors,
    control: contentControl,
    apply: contentApply,
};
const activeContent = (page) => ((isVtol() && VTOL_CONTENT[page]) || ACTIVE_CONTENT[page])();

// One line for a finished box
function summary(step) {
    switch (step) {
        case 'build': return t('servoWizardSummaryBuild', [W.gen.servoCount, W.gen.ruleCount]);
        case 'safety': return t(W.provisionalSaved ? 'servoWizardSummarySafetyProvisional' : 'servoWizardSummarySafety');
        case 'identify': return t('servoWizardSummaryIdentify', [W.assignment.filter(Boolean).length, W.gen.servoCount]);
        case 'review': return t('servoWizardReviewOk');
        case 'tilt': return t('servoWizardSummaryTilt');
        case 'motors': return summaryMotors();
        case 'control': {
            const checks = runChecks();
            return t('servoWizardSummaryControl', [checks.filter((c) => W.checks[c.id]).length, checks.length]);
        }
        default: return '';
    }
}

// Title of a box without one of its own: number and name of the step, marked once it is done
function boxTitle(step) {
    const mark = step.state === 'done' ? ' <span class="servo-wizard-box-mark">✓</span>' : '';
    return `${step.number}. ${t('servoWizardPage_' + step.id)}${mark}`;
}

function box(step, body, title = boxTitle(step)) {
    return `<div class="servo-wizard-box config-section gui_box grey is-${step.state}" data-step="${step.id}">
      <div class="gui_box_titlebar"><div class="spacer_box_title">${title}</div></div>
      <div class="spacer_box">${body}</div>
    </div>`;
}

// W.error is HTML: t() has escaped the inserted text
const errorHtml = () => (W.error ? errorP(W.error) : '');

function leaveState() {
    return { busy: W.busy, applied: W.applied, sessionActive: !!(W.session && W.session.pending), ramDirty: W.ramDirty };
}

/* ---------------- page ---------------- */

function render() {
    const $view = $('#servo-wizard-view');
    if (!W.shown || !$view.length) return;
    if (W.page === 'build' && !W.loading) W.gen = generateForFc(W.build);
    // nothing twitches outside the motor step, whatever left it
    if (W.page !== 'motors') stopMotorStep();
    const $boxes = $view.find('.servo-wizard-boxes');
    $view.toggleClass('is-working', W.working || W.leaving);
    $view.find('[data-action="leave"]').toggleClass('is-disabled', W.busy || W.leaving);
    if (W.loading || !W.gen) {
        $boxes.html(errorHtml() + noteP(t('servoWizardLoading')));
        return;
    }
    let html = '';
    if (W.leaving) {
        html += `<p class="servo-wizard-status note note_spacer">${t('servoWizardLeaving')}</p>`;
    } else if (leavePlan({ ...leaveState(), busy: false }).hold) {
        // what the FC holds, not whether it is talking: the note stays during an action (no jump)
        html += `<p class="servo-wizard-status note note_spacer">${t('servoWizardLockNote')}</p>`;
    }
    if (W.page === 'interrupted') {
        html += `<div class="servo-wizard-box gui_box grey is-active"><div class="spacer_box">${errorHtml()}${contentInterrupted()}</div></div>`;
    }
    html += stepStates(W.page, { tilt: hasTilt(), servos: W.gen.servoCount > 0, motors: hasMotorStep() }).map((s) => {
        if (s.state === 'active' && W.page === 'build') return contentBuild(s);
        if (s.state === 'active' && W.page === 'tilt') return contentTilt(s);
        // the reboot for the servo outputs comes before the safety checks: its own title
        if (s.state === 'active' && W.page === 'reboot') {
            return box(s, errorHtml() + activeContent('reboot'), `${s.number}. ${t('servoWizardPage_safety')}: ${t('servoWizardRebootTitle')}`);
        }
        if (s.state === 'active') return box(s, errorHtml() + activeContent(W.page));
        if (s.state === 'done') return box(s, `<p class="servo-wizard-summary">${summary(s.id)}</p>`);
        return box(s, noteP(t(isVtol() && s.id === 'control' ? 'servoWizardVtolStepInfo_control' : 'servoWizardStepInfo_' + s.id)));
    }).join('');
    disposeTips();
    $boxes.html(html);
    GUI.switchery();
    W.tips = attachTips($boxes);
    if (W.page === 'tilt') updateTilt();
    updateModel();
    // A surface is clicked but the servo still swings (the click came while another action
    // ran): stop it now
    if (W.page === 'identify' && W.selected && W.session && W.session.oscillating && !W.busy && !W.working && !W.queued) {
        userAction(() => W.session.drive(W.pos));
    }
}

/*
 * Identification: the chosen surface with a pulsing mark and the number of the servo being
 * identified. The gimbal is one camera for all its axes: the whole of it is marked, the
 * answer names the axis (so no number on one axis before that).
 * labels: the servo numbers of the identified surfaces (changed in place).
 */
function identifyModel(labels) {
    const selected = W.selected && surfaceById(W.selected);
    const gimbal = !!selected && selected.role === 'gimbal';
    let marked = [];
    if (gimbal) marked = gimbalAxisChoices(W.gen.surfaces, W.assignment, W.pos, W.skipped).map((c) => c.surface);
    else if (selected) marked = [W.selected];
    if (selected && !gimbal && W.selected in labels) labels[W.selected] = String(FIRST_SERVO + W.pos);
    // SITL: the surface the driven servo would move on an airplane wired in build order,
    // as the servo does: swinging while searching, off centre once a surface is clicked
    const sim = simulatedSurface();
    const deflections = sim ? { [sim]: SIM_DEFLECTION * (W.session.drivenSign || 1) } : {};
    return { labels, marked, deflections, animate: true, oscillate: sim && W.session.oscillating ? [sim] : [], pick: true };
}

// What the model shows on the current page
function modelState() {
    const surfaces = W.gen.surfaces;
    const labels = surfaceLabels(surfaces, W.assignment.slice(0, W.gen.servoCount), FIRST_SERVO);
    const plain = { labels: surfaceLabels(surfaces, []), marked: [], deflections: {}, pick: false };
    switch (W.page) {
        case 'identify':
            return identifyModel(labels);
        case 'review': {
            const errors = checkAssignment(runGen().surfaces, W.assignment).filter((p) => p.severity === 'error');
            return { labels, marked: problemSurfaces(errors), markColor: MARK_PROBLEM, deflections: {}, pick: false };
        }
        case 'control': {
            // the surfaces of the check move to their full deflection and stay, with an arrow each;
            // tilt servos stand where the servos are driven: from the position of that profile.
            // The arrows show which way each surface moves in this check (a tilt that does not move
            // in it gets none), not where it stands.
            const cur = runChecks().find((c) => c.id === W.ctrl);
            const moves = cur ? checkDeflections(surfaces, cur.expected, SHOW_DEFLECTION) : {};
            return { labels, marked: [], deflections: cur ? { ...moves, ...tiltPositions(runGen(), cur) } : {},
                animate: true, arrows: moves, pick: false };
        }
        case 'motors':
            return motorModelState(labels);
        case 'tilt':
            // the tilt servos move to the position they are held in
            return { ...plain, labels, deflections: tiltModelDeflections(), animate: true };
        case 'apply':
            return { ...plain, labels };
        default:
            return plain;
    }
}

// SITL only: id of the surface servo W.pos moves on a virtual airplane wired in build order
// (provisional servo n = n-th surface), while the session drives it
function simulatedSurface() {
    if (!isSitl() || W.page !== 'identify' || !W.session || W.session.driven === null || W.session.driven === undefined) return null;
    const s = W.gen && W.gen.surfaces[W.pos];
    // a skipped element is not installed: nothing moves there
    return s && !W.skipped.includes(s.id) ? s.id : null;
}

function modelHint() {
    if (W.no3d) return t('servoWizardNo3d');
    return W.page === 'identify' ? `${t('servoWizardClickSurface')} ${t('servoWizardViewHint')}` : t('servoWizardViewHint');
}

function updateModel() {
    const $view = $('#servo-wizard-view');
    $view.find('.servo-wizard-model-hint').text(modelHint());
    const st = modelState();
    if (W.viewer) {
        // skipped: of this run, so not yet on the pages before it
        const skipped = ['build', 'reboot', 'safety'].includes(W.page) ? [] : W.skipped;
        const named = withFreeNames(W.gen.surfaces.filter((s) => !skipped.includes(s.id)), st.labels);
        // the motor numbers as the outputs drive them, the free channels by name on every page;
        // only surfaces are clicked, unless the page says otherwise
        W.viewer.show(W.build, { ...st, labels: { ...motorLabels(), ...named }, pickable: st.pickable ?? Object.keys(st.labels) });
        // Control: lower and from behind, so up / down and left / right movements and their arrows show.
        // Motor step: along the thrust of the motor whose direction is asked.
        W.viewer.setDefaultDirection(W.page === 'control' ? CHECK_VIEW : (W.page === 'motors' && motorDirection()) || null);
        return;
    }
    // No WebGL: the top view avatar, clickable while identifying
    const identify = W.page === 'identify';
    // the motor step without WebGL: its buttons only (the avatar names surfaces, no motors)
    $view.find('.servo-wizard-stage').toggleClass('is-clickable', st.pick && W.page !== 'motors').html(avatar((s) => ({
        selected: identify && st.marked.includes(s.id),
        assigned: identify && st.labels[s.id] !== null && !st.marked.includes(s.id),
        error: W.page === 'review' && st.marked.includes(s.id),
        label: st.labels[s.id] || '',
        deflection: W.page === 'identify' ? 0 : Math.sign(st.deflections[s.id] || 0),
    })));
}

// A click on the surface that swings: the servo stops swinging and stands off centre in one
// clear direction (drive), so the direction can be read on the airplane
function pickSurface(id) {
    if (W.page !== 'identify' || W.leaving) return;
    const s = surfaceById(id);
    if (!s) return;
    if (s.role === 'gimbal') {
        // any part of the gimbal stands for the camera; the answer names the axis
        const axes = gimbalAxisChoices(W.gen.surfaces, W.assignment, W.pos, W.skipped);
        if (!axes.length) return;
        id = axes[0].surface;
    } else if (W.skipped.includes(id)) {
        return;  // skipped: not installed, nothing to click (undone on the review page)
    }
    W.selected = id;
    render();
    if (W.session && W.session.oscillating) userAction(() => W.session.drive(W.pos));
}

function showView() {
    manualMode.want('servoWizard', true).catch(logError);
    $('.tab-mixer').addClass('servo-wizard-active');
    $('#servo-wizard-view').removeClass('is-hidden');
    $('#content').scrollTop(0);
    W.shown = true;
    if (!W.viewer && !W.no3d) {
        const stage = $('#servo-wizard-view .servo-wizard-stage').empty()[0];
        W.viewer = stage ? createServoWizardViewer(stage, { onPick: (id) => (W.page === 'motors' ? pickMotor(id) : pickSurface(id)) }) : null;
        W.no3d = !W.viewer;
        $('#servo-wizard-view .servo-wizard-views').toggleClass('is-hidden', W.no3d)
            .find('[data-view]').removeClass('is-active').filter('[data-view="default"]').addClass('is-active');
    }
}

function disposeViewer() {
    if (W.viewer) W.viewer.dispose();
    W.viewer = null;
    W.no3d = false;
}

// Tooltips of the help icons, as GUI.content_ready gives the static ones (js/gui.js)
const attachTips = ($boxes) => new jBox('Tooltip', { attach: $boxes.find('.cf_tip'), delayOpen: 100, delayClose: 100,
    position: { x: 'right', y: 'center' }, outside: 'x' });

function disposeTips() {
    if (W.tips) W.tips.destroy();
    W.tips = null;
}

// Back to the mixer view (UI only; undoRun() or the actions have dealt with the FC)
function hideView() {
    stopMotorStep();
    W.shown = false;
    manualMode.want('servoWizard', false).catch(logError);
    disposeViewer();
    disposeTips();
    // render() skips a hidden view, so the working state is cleared here
    $('#servo-wizard-view').addClass('is-hidden').removeClass('is-working');
    $('#servo-wizard-view .servo-wizard-stage').empty();
    $('.tab-mixer').removeClass('servo-wizard-active');
    // The wizard replaced FC.SERVO_RULES; the mixer table must show and edit the new objects
    if (W.ctx && W.ctx.refresh) W.ctx.refresh();
}

/* ---------------- actions ---------------- */

// Inputs of the build page that set more than their own field: (build, value of the input)
const BUILD_FIELDS = {
    free(b, value) {
        const names = value.split(',').map((s) => s.trim()).filter(Boolean);
        b.free = names.map((name, i) => ({ name, channel: (b.free[i] || {}).channel }));
    },
    gimbalAxes(b, value) {
        b.gimbal = value === GIMBAL_SOURCE.GOGGLES ? { ...b.gimbal, axes: 0, source: GIMBAL_SOURCE.GOGGLES } : { ...b.gimbal, axes: +value };
    },
    gimbalSource(b, value) {
        b.gimbal = { ...b.gimbal, source: value };
    },
    ailerons(b, value) {
        b.singleAileron = value === 'single';
        b.ailerons = b.singleAileron ? 1 : +value;
    },
    flaps(b, value) {
        b.flaps = +value;
        if (b.flaps > 0) {
            b.butterfly = true;
            b.camberFlaps = true;
            b.fullSpanAilerons = true;
        }
    },
};

// Event handlers on the view, bound once per mixer tab load (the boxes are re-rendered)
function bindView() {
    const $view = $('#servo-wizard-view');
    $view.off('.servoWizard');
    $view.on('change.servoWizard', '[data-field]', function () {
        const f = $(this).data('field');
        const b = W.build;
        if (BUILD_FIELDS[f]) BUILD_FIELDS[f](b, $(this).val());
        else b[f] = this.type === 'checkbox' ? this.checked : $(this).val();
        W.build = normalizeBuild(b);
        render();
    });
    $view.on('input.servoWizard', '#servo-wizard-diffThrust', function () {
        $view.find('.servo-wizard-diffThrust').text(this.value);
    });
    $view.on('change.servoWizard', '[data-factor]', function () {
        W.build.aileronFactors[+$(this).data('factor')] = +$(this).val();
        W.build = normalizeBuild(W.build);
        render();
    });
    $view.on('change.servoWizard', '[data-channel]', function () {
        W.build.channels = { ...W.build.channels, [$(this).data('channel')]: +$(this).val() };
        W.build = normalizeBuild(W.build);
        render();
    });
    $view.on('change.servoWizard', '[data-free-channel]', function () {
        const i = +$(this).data('free-channel');
        W.build.free = W.build.free.map((f, j) => (j === i ? { ...f, channel: +$(this).val() } : f));
        W.build = normalizeBuild(W.build);
        render();
    });
    // Distance of the servo movement: the end stop confirmation names it, so the page is drawn
    // again (the confirmations start unchecked again, on purpose)
    $view.on('change.servoWizard', '[data-skip]', function () {
        W.skipPick = $(this).val();
    });
    $view.on('change.servoWizard', '[data-offset]', function () {
        W.driveOffset = +$(this).val();
        render();
    });
    $view.on('change.servoWizard', '[data-safety]', function () {
        const key = this.dataset.safety;
        if (key === 'centred' && this.checked && !W.safety.centred) {
            // only after the confirmation dialog; until then the switch stays off
            render();
            confirmCentred();
            return;
        }
        W.safety[key] = this.checked;
        $view.find('[data-action="start"]').toggleClass('is-disabled', !safetyComplete());
        $view.find('[data-action="write-provisional"]').toggleClass('is-disabled', !provisionalReady());
        if (W.page === 'interrupted') $view.find('[data-action="abort"]').toggleClass('is-disabled', !!abortFrees() && !W.safety.prop);
    });
    $view.on('change.servoWizard', '[data-output]', function () {
        W.enableOutput = this.checked;
        render();
    });
    $view.on('click.servoWizard', '.servo-wizard-stage.is-clickable [data-surface]', function () {
        pickSurface($(this).attr('data-surface'));
    });
    // The direction buttons only record what the user saw: no preview on the model and no
    // servo move on hover (passing over the wrong button must not move anything)
    $view.on('click.servoWizard', '[data-dir]', function () {
        if ($(this).hasClass('is-disabled')) return;
        const seen = +$(this).data('dir');
        userAction(async () => {
            // the gimbal answers name their axis; every other answer is for the clicked surface
            const surface = $(this).attr('data-dir-surface') || W.selected;
            W.assignment[W.pos] = { surface, seen, measured: W.session.measured(seen) };
            await nextPosition();
        });
    });
    $view.on('click.servoWizard', '[data-goto]', function () {
        const p = +$(this).data('goto');
        userAction(() => gotoPosition(p));
    });
    $view.on('click.servoWizard', '[data-unskip]', function () {
        const id = $(this).attr('data-unskip');
        userAction(() => unskip(id));
    });
    $view.on('click.servoWizard', '[data-view]', function () {
        if (!W.viewer) return;
        W.viewer.setView($(this).data('view'));
        $view.find('[data-view]').removeClass('is-active');
        $(this).addClass('is-active');
    });
    $view.on('click.servoWizard', '[data-check]', function () {
        const id = $(this).data('check');
        userAction(() => showCheck(id));
    });
    $view.on('change.servoWizard', '[data-ok]', function () {
        const id = $(this).data('ok');
        W.checks[id] = this.checked;
        // On to the next check not confirmed yet: the model and the servos show it
        if (this.checked && W.ctrl === id) {
            const next = runChecks().find((c) => !W.checks[c.id]);
            if (next) {
                userAction(() => showCheck(next.id));
                return;
            }
        }
        render();
    });
    $view.on('click.servoWizard', '[data-action]', function (e) {
        e.preventDefault();
        if ($(this).hasClass('is-disabled')) return;
        const name = $(this).data('action');
        const action = MOTOR_ACTIONS[name] || (isVtol() && VTOL_ACTIONS[name]) || ACTIONS[name];
        // every other action leaves the motor step: the motors stop at once, not after it
        if (W.page === 'motors' && !MOTOR_ACTIONS[name]) stopMotorStep();
        if (!action) return;
        const run = savesAndReboots(name) ? () => saving(action) : action;
        // a VTOL's steps and the motor step switch profiles or drive motors: their own rules
        userAction(isVtol() || MOTOR_ACTIONS[name] ? run : () => writing(run));
    });
    bindVtol($view);
    bindMotors($view);
}

// These actions save and reboot (an abort only with a provisional mixer saved, abortAndRestore):
// the note from the click on (saving)
const savesAndReboots = (name) => ['write-provisional', 'apply'].includes(name) || (name === 'abort' && W.provisionalSaved && !abortAsks(W.page === 'interrupted'));

function setBusy(busy) {
    W.busy = busy;
}

/*
 * A click while only the watchdog reads the arming status (every 500 ms, one MSP round
 * trip) waits for it instead of being lost. Ignored while an action of the user runs,
 * while leaving, or if the page changed meanwhile (e.g. the watchdog stopped the run).
 */
function userAction(fn) {
    if (W.working || W.leaving || W.queued) return;
    if (!W.busy) {
        guarded(fn).catch(logError);
        return;
    }
    const page = W.page;
    W.queued = true;
    waitIdle(MSP_TIMEOUT_MS + 500).then(() => {
        W.queued = false;
        if (!W.busy && !W.working && !W.leaving && W.page === page) guarded(fn).catch(logError);
    }).catch(logError);
}

async function guarded(fn) {
    setBusy(true);
    W.working = true;
    W.error = null;
    render();
    try {
        await fn();
    } catch (e) {
        logError(e);
        W.error = t('servoWizardErrorGeneric', [errorText(e)]);
    } finally {
        setBusy(false);
        W.working = false;
        render();
        if (W.rebootDue) {
            W.rebootDue = false;
            rebootFc();
        }
    }
}

async function loadState() {
    // unknown until read: a read that fails on the way leaves nothing of the load before
    W.modeRanges = null;
    W.otherRules = [];
    W.ownMotorRules = null;
    W.otherMotorRules = null;
    const mixerProfile = await fcIo.mixerProfile();
    if (!W.backup) W.mixerProfile = mixerProfile; // else the run's
    await mspCall(MSPCodes.MSP2_INAV_MIXER);
    // PWM_OUTPUT_ENABLE (preflight): unknown if the FC does not answer
    try {
        await mspCall(MSPCodes.MSP_FEATURE);
        W.pwmOutput = FC.isMotorOutputEnabled();
    } catch (e) {
        W.pwmOutput = undefined;
    }
    await mspCall(MSPCodes.MSP2_INAV_SERVO_MIXER);
    W.otherRules = FC.SERVO_RULES.getInactive().map(plainRule);
    // Motor rules of both profiles: the motor count sets where the servo outputs start
    takeMotorMixer(await mspCall(MSPCodes.MSP2_COMMON_MOTOR_MIXER));
    await mspCall(MSPCodes.MSP2_INAV_SERVO_CONFIG);
    await loadLogicConditions();
    // Flushes the firmware's output assignment too (MSPHelper.js:1546), so it is read again.
    // Older firmware may not answer; then the prediction is used.
    await mspCall(MSPCodes.MSPV2_INAV_OUTPUT_MAPPING_EXT2);
    W.outputsReported = false;
    try {
        await mspCall(MSPCodes.MSP2_INAV_OUTPUT_ASSIGNMENT);
        W.outputsReported = true;
    } catch (e) {
        FC.OUTPUT_MAPPING.flushDirectAssignment();
    }
    try {
        const s = await withTimeout(mspHelper.getSetting('servo_protocol'), MSP_TIMEOUT_MS, 'servo_protocol');
        W.servoProtocol = s && s.setting && s.setting.table ? s.setting.table.values[s.value] : null;
    } catch (e) {
        W.servoProtocol = null;
    }
    W.sbus = SERVO_PROTOCOL_SBUS.includes(W.servoProtocol);
    try {
        const s = await withTimeout(mspHelper.getSetting('throttle_idle'), MSP_TIMEOUT_MS, 'throttle_idle');
        W.throttleIdle = s ? Number(s.value) : undefined;
    } catch (e) {
        W.throttleIdle = undefined;
    }
    // Mode ranges, to warn about option channels that also switch a mode
    try {
        await mspCall(MSPCodes.MSP_MODE_RANGES);
        await mspCall(MSPCodes.MSP_BOXIDS);
        FC.generateAuxConfig();
        W.modeRanges = (FC.MODE_RANGES || [])
            // unused slots have start == end; the wizard's own MANUAL slot is no option channel
            .filter((m, i) => m.range.start < m.range.end && !(manualMode.slot && manualMode.slot.index === i))
            .map((m) => ({
                channel: m.auxChannelIndex + 5,
                permanentId: m.id,
                name: FC.AUX_CONFIG[FC.AUX_CONFIG_IDS.indexOf(m.id)] || `#${m.id}`,
            }));
    } catch (e) {
        // stay unknown (null), not "none": the build page says so
    }
    if (isVtol()) await loadVtolState();
}

function currentFcPlain() {
    requireLogicConditions();
    return {
        mixer: { ...FC.MIXER_CONFIG },
        servoRules: readServoRulesPlain(),
        servoConfig: FC.SERVO_CONFIG.map((c) => ({ ...c })),
        logicConditions: readLogicConditionsPlain(),
        motorRules: readMotorRulesPlain(),
    };
}

// The servo config from before the session is back, read back
async function endSession() {
    stopWatchdog();
    if (!W.session) return;
    const identical = await W.session.restore();
    if (!identical) throw new Error(t('servoWizardRestoreMismatch', [t('servoWizardPart_servoConfig')]));
    W.session = null;
}

async function beginSession() {
    // the watchdog of the session replaced here, with its poll pause (not the check page's)
    if (W.pollPaused) stopWatchdog();
    // a restore that did not get through: first, or the driving state is taken for a leftover
    if (W.session && W.session.pending && !(await W.session.restore())) {
        throw new Error(t('servoWizardRestoreMismatch', [t('servoWizardPart_servoConfig')]));
    }
    W.session = new ServoWizardSession(fcIo, { count: W.gen.servoCount, offset: W.driveOffset });
    try {
        await W.session.begin();
    } catch (e) {
        if (e.message === 'ARMED') throw new Error(t('servoWizardArmed'));
        if (e.message === 'LEFTOVER') throw new Error(t('servoWizardProblem_LEFTOVER'));
        throw e;
    }
}

// Back to identifying (again, or a skipped element taken back): a new session unless one runs
// under its watchdog
async function ensureSession() {
    if (W.session && W.session.active && W.watchdog) return;
    await beginSession();
    startWatchdog();
}

// Servo configs by servo index, each write answered
async function writeServoConfigs(configs) {
    for (let i = 0; i < configs.length; i++) {
        await fcIo.writeServoConfig(i, configs[i]);
    }
}

// Preset and FLAPERON flag of the build. The platform is never changed: preflight
// requires an airplane, so the motor mixer stays valid.
function setMixerConfigForBuild() {
    FC.MIXER_CONFIG.appliedMixerPreset = presetFor(W.build);
    FC.MIXER_CONFIG.hasFlaps = WIZARD_HAS_FLAPS;
}

// Reboot through the mixer tab. Not while cleanup() is leaving the tab: then the
// tab change or disconnect goes on and the user is told the reboot is still due.
// Inside an action it waits for the action's end (guarded): the reboot runs the tab's
// cleanup(), which would otherwise see the action as busy and announce a restore.
// The MANUAL slot (RAM only) goes first, while the FC still answers; showView sets it again
// after the reconnect.
function rebootFc() {
    if (W.leaving) {
        closeNotice();
        GUI.log(t('servoWizardRebootPending'));
        return;
    }
    if (W.working) {
        W.rebootDue = true;
        return;
    }
    manualMode.want('servoWizard', false).catch(logError).finally(() => W.ctx.reboot());
}

async function identifyAgain() {
    await releasePose();
    await ensureSession(); // refused while armed: the page, its pose and assignment stay
    W.pose = null;
    W.assignment = [];
    W.checks = {};
    W.page = 'identify';
    await gotoPosition(0, true);
}

// The FC's motor wiring as last read (loadState). Both profiles of a VTOL report its preset; the
// hover profile is the second one (js/vtolWrite.js, js/vtolSwitch.js prepareProfiles), active or not.
function fcWiring() {
    // the other profile as answered has every slot (takeMotorMixer): its used rules, as of the active one
    const hover = FC.CONFIG.mixer_profile === 1 ? readMotorRulesPlain() : usedMotorRules(W.otherMotorRules);
    return { vtolLayout: mixer.getById(FC.MIXER_CONFIG.appliedMixerPreset)?.vtol ?? null, hover, rules: readMotorRulesPlain(), sign: motorSign() };
}

// Nothing goes on with an error in the plan: the motor step can bring one (measured spins)
function refusePlanErrors() {
    const error = W.gen.problems.find((p) => p.severity === 'error');
    if (error) throw new Error(problemText(error, plain));
}

// Without servos nothing to check: from the motors to apply, the motor rules as found
function motorsToApply() {
    takeFinal();
    W.page = 'apply';
}

function startBuildRun() {
    const problems = preflightProblems();
    if (problems.length) throw new Error(problemText(problems[0], plain));
    // a new run starts from the motors as the FC drives them, not as an earlier run found them;
    // the plan follows (the provisional mixer is written from it)
    W.build = withFcWiring(W.build, fcWiring());
    W.gen = generateForFc(W.build);
    saveBuild(W.build);
}

/*
 * An action that saves and reboots: on screen from the click to the reboot, it takes seconds.
 * The dialog of GUI.handleReconnect shows its own from the reboot on. With a reboot due this one
 * stays until the tab's cleanup right before the reboot (cleanup), else it goes at once.
 */
async function saving(action) {
    W.notice = new jBox('Modal', { width: 400, height: 120, animation: false, closeOnClick: false, closeOnEsc: false, closeButton: false,
        content: `<div id="modal-reconnect"><div>${t('servoWizardSaving')}</div></div>` });
    W.notice.open();
    try {
        await action();
    } finally {
        if (!W.rebootDue) closeNotice();
    }
}

// Closed by hand: the mixer tab's cleanup leaves an open dialog with #modal-reconnect (tabs/mixer.js)
function closeNotice() {
    W.notice?.destroy();
    W.notice = null;
}

const ACTIONS = {
    'build-next': async () => {
        await requireRunProfile();
        const other = await readBeforeRun();
        // after the read: the checks see what the backup takes
        startBuildRun();
        W.backup = makeBackup({ ...currentFcPlain(), other });
        const saved = readServoRulesPlain();
        W.motorPlan = motorPlanFor(W.build);
        // Servo outputs, the FLAPERON mode (hasFlaps) and the motor outputs only change at boot:
        // MSP2_INAV_SET_MIXER writes mixerConfig, but the state flags read currentMixerConfig,
        // copied at boot (fc_msp.c:3732-3744, mixer.c:206-209, mixer_profile.c:130); the motor
        // count is computed once at boot (mixer.c:125-146).
        // Switching the output on needs a boot too
        const reboot = outputWanted() || provisionalNeeded({ rules: saved, count: W.gen.servoCount, otherRules: W.otherRules,
            flapsNow: FC.MIXER_CONFIG.hasFlaps, flapsAfter: WIZARD_HAS_FLAPS,
            motorsNow: motorCount(W.ownMotorRules), motorsAfter: W.motorPlan.outputs }) || bootedWithMore(W.motorPlan.outputs);
        if (reboot) {
            toReboot();
        } else {
            saveRun('safety');
            W.page = 'safety';
        }
    },
    'back-build': async () => { W.page = 'build'; },
    'write-provisional': async () => {
        // the FC takes the rules while armed and refuses only the EEPROM write: no surface would follow the sticks
        if (await fcIo.isArmed()) throw new Error(t('servoWizardArmed'));
        await requireRunProfile();
        requireMotorRules();
        if (!provisionalReady()) throw new Error(W.enableOutput ? t('servoWizardOutputOnReboot') : freedText(provisionalFrees()));
        W.provisionalSaved = true;
        // The build's motor rules are saved with the provisional mixer, so identification
        // runs on the final outputs. The slots go into the run record before they are written.
        const plan = motorPlanFor(W.build);
        if (plan.write) W.motorSlots = Math.max(W.motorSlots, plan.slots);
        // The output goes on with the build's motor and servo outputs, never with the old mixer's
        if (outputWanted()) W.outputEnabled = true;
        saveRun('safety');
        W.ramDirty = true;
        try {
            if (outputWanted()) await writePwmOutput(true);
            setMixerConfigForBuild();
            const rules = provisionalMixer(W.gen.servoCount);
            putServoRules(rules);
            const mixerSettings = await saveMixerConfig();
            const motorWrites = plan.write ? motorPlanWrites(plan) : [];
            await writeMotorRules(motorWrites);
            await sendServoRules();
            // the mixer profile switch may have been flipped during the writes, also back again
            await requirePlanned({ mixer: mixerSettings, servoRules: rules, motorWrites });
            await saveToEeprom();
            await markBoot();
        } catch (e) {
            // Nothing half written may stay in RAM (and become the next backup). Whether the
            // EEPROM was written is unknown, so the run stays marked as saved. What stays all the
            // same is told: after a flip of the switch only a power cycle takes it out (mixedProfiles).
            const left = await restoreBackupToFc().then(() => null, (r) => r);
            throw left && !e.mixed && errorText(left) !== errorText(e) ? Object.assign(new Error(`${errorText(e)} ${errorText(left)}`), { mixed: left.mixed }) : e;
        }
        W.ramDirty = false; // RAM equals the saved provisional mixer, the reboot follows
        rebootFc();
    },
    start: async () => {
        if (outputOff()) throw new Error(t('servoWizardOutputStillOff'));
        await requireRunProfile();
        requireMotorRules();
        // Motor outputs only change at boot. If the build has another number of them than the mixer the
        // FC runs (a run continued after an update), the reboot page comes first: the servo outputs
        // move, and "Apply" never changes the number of motor outputs. Once the provisional mixer is
        // saved the FC has booted with these rules (continuePage)
        const { outputs } = motorPlanFor(W.build);
        if (motorCount(W.ownMotorRules) !== outputs || (!W.provisionalSaved && bootedWithMore(outputs))) {
            toReboot();
            return;
        }
        await manualMode.sync().catch(logError);
        await beginSession();
        try {
            saveRun('identify');
        } catch (e) {
            await endSession(); // no session stays on the safety page
            throw e;
        }
        W.assignment = [];
        W.skipped = [];
        W.skipPick = '';
        W.selected = null;
        W.page = 'identify';
        startWatchdog();
        await gotoPosition(0, true);
    },
    nothing: async () => { W.assignment[W.pos] = null; await nextPosition(); },
    // The element picked in the skip list is left out of this run (not installed yet)
    skip: async () => {
        const { id } = skipPicked();
        if (!id) return;
        W.skipPick = '';
        W.skipped = [...W.skipped, id];
        if (W.assignment[W.pos] && W.assignment[W.pos].surface === id) W.assignment[W.pos] = undefined;
        if (!W.selected) return;
        const sel = surfaceById(W.selected);
        if (sel.role === 'gimbal') {
            // the camera stays clicked while one of its axes is left to answer
            const axes = gimbalAxisChoices(W.gen.surfaces, W.assignment, W.pos, W.skipped);
            if (axes.length) {
                W.selected = axes[0].surface;
                return;
            }
        } else if (W.selected !== id) {
            return;
        }
        // the clicked element was skipped: the servo swings again until its surface is clicked
        W.selected = null;
        await W.session.oscillate(W.pos);
    },
    // Back to centre, then swinging again (no surface clicked yet) or off centre again (clicked)
    again: async () => {
        await W.session.center();
        // the model too (SITL simulation): back to centre, then out again with the servo
        updateModel();
        await new Promise((r) => setTimeout(r, 500));
        if (W.selected) await W.session.drive(W.pos);
        else await W.session.oscillate(W.pos);
    },
    prev: async () => { await gotoPosition(W.pos - 1); },
    redo: identifyAgain,
    'to-control': async () => {
        // before the watchdog stops: a session still running keeps it
        if (await fcIo.isArmed()) throw new Error(t('servoWizardArmed'));
        if (W.page === 'motors') refusePlanErrors();
        requireLogicConditions();
        await requireRunProfile();
        // The motors first (tabs/servoWizardMotors.js), if the build has any
        if (W.page !== 'motors' && hasMotorStep()) {
            await toMotors();
            return;
        }
        // Back to the saved servo config first, then the final mixer in RAM
        await endSession();
        takeFinal();
        // Slots go into the run record before they are written (restored on resume and abort)
        W.lcTouched = [...new Set([...W.lcTouched, ...W.lcWrites.map((c) => c.index)])];
        // Motor rules: normally already as planned (saved with the provisional mixer); if not,
        // they are written now. The count cannot change here: that took the reboot page.
        W.motorPlan = motorPlanFor(W.build);
        if (W.motorPlan.write) W.motorSlots = Math.max(W.motorSlots, W.motorPlan.slots);
        saveRun('control');
        await writeFinalToRam();
        W.checks = {};
        manualMode.offTicks = 0;
        W.page = 'control';
        // the servos show the first check right away, as the model does (no radio needed)
        W.pose = new ControlPose(fcIo, W.mixer.servos, { offset: W.driveOffset, scaled: endStopServos(W.gen.surfaces, W.assignment, FIRST_SERVO) });
        startWatchdog();
        const first = runChecks()[0];
        W.ctrl = first ? first.id : null;
        if (first) await showCheck(first.id);
    },
    release: async () => { await releasePose(); },
    'to-apply': async () => {
        await releasePose();
        W.page = 'apply';
    },
    apply: async () => {
        refusePlanErrors();
        // the final servo config, never a pose, goes to the EEPROM: release (throws while a
        // servo could not be released), then the final configs once more over whatever is in RAM
        await requireRunProfile();
        await freeServosDisarmed();
        stopWatchdog();
        await writeRunServoConfigs();
        await requireRunProfile();
        setMixerConfigForBuild();
        const mixerSettings = await saveMixerConfig();
        await requirePlanned({ mixer: mixerSettings, servoRules: W.mixer.rules, motorWrites: W.finalMotors });
        // the checked mixer is saved first; from here on the run is applied, never undone
        await saveToEeprom();
        runApplied();
        // Then the flight values of a tail or a flying wing with the preset (only untuned ones,
        // js/fixedWingTuning.js), in all three control profiles. Every profile switch writes the
        // EEPROM (fc_msp.c:2236-2238, config.c setConfigProfileAndWriteEEPROM), so it runs
        // without the MANUAL slot and with nothing held (manualMode.without); the status poll
        // pauses meanwhile, else it would see the temporary profile and reload the tab. A
        // failure only logs: the mixer stays applied.
        const kind = tuningKind();
        try {
            await applyTuning(kind);
        } catch (e) {
            logError(e);
            GUI.log(t('fixedWingTuningFailed', [errorText(e)]));
        }
        rebootFc();
    },
    abort: async () => { await abortAndRestore(); },
    resume: async () => {
        W.safety.prop = false; // ticked for the abort, the pages after it ask anew
        if (W.backup) {
            await freeServosDisarmed();
            await requireRunProfile();
            requireMotorRules();
            await restoreRunRam();
        }
        // the backup is the run's: no way back to the build, which would take a new one
        W.resumed = true;
        W.stopped = false;
        const page = await continueTarget();
        if (page === 'reboot') toReboot();
        else W.page = page;
        skipServoPages();
    },
    // Back to the mixer: undo what the run holds in RAM first; on an error the page stays
    leave: async () => {
        await undoRun();
        hideView();
    },
};

// The mixer is saved: the run ends, its result stays for the next one and the other wizards
function runApplied(more) { // more: kept with the result
    W.applied = true;
    W.ramDirty = false;
    // Pad labels as on the identification page; the final mixer keeps the same outputs
    const out = servoOutputs(W.gen.servoCount).positions;
    const labels = {};
    const servos = {};   // servo number by surface, for the mixer tab's 3D preview
    W.assignment.forEach((a, p) => {
        if (!a) return;
        labels[a.surface] = out[p].label;
        servos[a.surface] = FIRST_SERVO + p;
    });
    // radio: what the radio wizard needs to lay out the radio around the servo functions
    const checked = runChecks().filter((c) => W.checks[c.id] && !c.profile).map((c) => c.id);
    // logic conditions: all of the wizard (lc), the role indexes the Modes tab writes the
    // triggers into (lcRoles) and the condition of each role's rules (lcRules, helpers where
    // butterfly comes before camber)
    // endpoints and throws: what the next run starts from; servos this run did not write keep theirs
    const before = savedEntry()?.result;
    saveBuild(W.build, { ...more, labels, servos, rules: W.mixer.rules.map((r) => [r.target, r.input, r.rate]), lc: W.lc.all,
        lcRoles: W.lc.roles, lcRules: W.lc.ruleConditions,
        endpoints: endpointMemory(W.mixer.servos, before?.endpoints), throws: W.mixer.throws,
        differential: differentialOf(W.build), radio: { channels: radioChannelPlan(W.build, runGen().functions), checked },
        // elements left out of this run: the build keeps them, the next run offers them again
        skipped: runGen().skipped });
    clearRun();
    W.provisionalSaved = false;
    W.outputEnabled = false; // the output stays on with the applied mixer
}

// 'tail', 'wing' or null: whose flight values "Apply" sets with the build's preset
function tuningKind() {
    const airframe = presetAirframe(presetFor(W.build));
    return fixedWingKind(airframe && airframe.tail);
}

// Flight values of the preset in all control profiles, then saved (apply, after the mixer)
function applyTuning(kind) {
    return manualMode.without(() => withPollPaused(async () => {
        // fresh status: armed flag and the active control profile (MSPV2_INAV_STATUS)
        if (await fcIo.isArmed()) throw new Error(t('servoWizardArmed'));
        const tuning = await applyFixedWingTuning({
            getSetting: (n) => servoWizard.fc.getSetting(n).then((value) => ({ value })),
            setSetting: (n, v) => withTimeout(mspHelper.setSetting(n, v), MSP_TIMEOUT_MS, n),
            selectProfile: (i) => mspCall(MSPCodes.MSP_SELECT_SETTING, [i]).then(() => true),
            currentProfile: FC.CONFIG.profile,
        }, kind);
        tuningLog(kind, tuning, t).forEach((line) => GUI.log(line));
        await mspCall(MSPCodes.MSP_EEPROM_WRITE);
    }));
}

async function writeLogicConditionSlots(conditions) {
    for (const c of conditions) {
        await mspCall(MSPCodes.MSP2_INAV_SET_LOGIC_CONDITIONS, logicConditionPayload(c));
    }
}

// Check page: the servos stand where the final mixer moves them for check `id` (ControlPose)
async function showCheck(id) {
    W.ctrl = id;
    W.reached = null;
    const check = runChecks().find((c) => c.id === id);
    if (!W.pose || !check) return;
    try {
        await W.pose.show(check.profile ? W.vtol.hover : W.mixer, check.inputs);
        W.reached = id;
    } catch (e) {
        if (e.message === 'ARMED') throw new Error(t('servoWizardPoseArmed'));
        throw e;
    }
}

// Final servo config back: a radio moves the surfaces again
async function releasePose() {
    W.reached = null;
    if (W.pose) await W.pose.release();
}

async function writeFinalToRam() {
    await requireRunProfile();
    W.ramDirty = true;
    // hasFlaps takes effect after the next boot only (see build-next); set here so the saved value matches
    setMixerConfigForBuild();
    const mixerSettings = await saveMixerConfig();
    putServoRules(W.mixer.rules);
    W.finalMotors = W.motorPlan && W.motorPlan.write ? motorPlanWrites(W.motorPlan) : [];
    await writeMotorRules(W.finalMotors);
    await sendServoRules();
    // nothing is checked on servos whose rules are in the other profile; "Apply" compares once more. Reads
    // the motor rules too: a second identification plans from these
    await requirePlanned({ mixer: mixerSettings, servoRules: W.mixer.rules, motorWrites: W.finalMotors });
    await writeRunServoConfigs();
    await writeLogicConditionSlots(W.lcWrites);
}

// Every servo of the build: identified ones as planned, the others as before the run
const runServoConfigs = () => finalServoConfigs(buildIndexes(), W.mixer.servos, W.backup.servoConfig);

async function writeRunServoConfigs() {
    for (const { index, ...cfg } of runServoConfigs()) {
        FC.SERVO_CONFIG[index] = { ...FC.SERVO_CONFIG[index], ...cfg };
        await fcIo.writeServoConfig(index, cfg);
    }
}

const backupSlots = (indexes) => logicRestoreWrites(W.backup.logicConditions, indexes);

// Write the backup to RAM, read everything back and compare; throws if anything differs
async function restoreBackupToFc() {
    const b = W.backup;
    if (!b) throw new Error(t('servoWizardNoBackup'));
    if (isVtol()) {
        await restoreServos();
        return;
    }
    await requireRunProfile();
    // until all of it is read back: leaving the page now restores once more and keeps the run record
    W.ramDirty = true;
    Object.assign(FC.MIXER_CONFIG, b.mixer);
    putServoRules(b.servoRules.filter((r) => r.rate !== 0));
    const mixerSettings = await saveMixerConfig();
    // Motor rules only if the run wrote some; a backup from before motor rules were part
    // of the run has none and is never written back
    const motorWrites = W.motorSlots > 0 && Array.isArray(b.motorRules) ? motorRestoreWrites(b.motorRules, W.motorSlots) : [];
    await writeMotorRules(motorWrites);
    await sendServoRules();
    // the same for both profiles, right in any case
    await writeServoConfigs(b.servoConfig);
    await writeLogicConditionSlots(backupSlots(W.lcTouched));
    // Off again as before the run: the old mixer's outputs never get a signal
    if (W.outputEnabled) await writePwmOutput(false);

    const servoConfig = await fcIo.readServoConfig();
    if (W.lcTouched.length) await loadLogicConditions();
    // last, "Abort and restore" saves next. Reads the mixer that is compared below
    await requirePlanned({ mixer: mixerSettings, servoRules: b.servoRules.filter((r) => r.rate !== 0), motorWrites });
    const readBack = { mixer: FC.MIXER_CONFIG, servoRules: readServoRulesPlain(), servoConfig, logicConditions: readLogicConditionsPlain(),
        motorRules: readMotorRulesPlain() };
    const diff = restoreMismatches(b, readBack, W.lcTouched, W.motorSlots > 0);
    if (diff.length) throw new Error(t('servoWizardRestoreMismatch', [diff.map((d) => t('servoWizardPart_' + d)).join(', ')]));
    W.ramDirty = false;
    // every servo config is the backup's again, read back: no pose or session stands any more
    W.pose = null;
    W.session = null;
}

// The FC is as before the run
function endRun() {
    clearRun();
    Object.assign(W, { provisionalSaved: false, ramDirty: false, lcTouched: [], motorSlots: 0, outputEnabled: false });
}

/*
 * Before "Apply", "Abort and restore", "Continue" and leaving write anything: a session, a pose or held tilt servos
 * let go, always and first, so the surfaces follow the mixer again. Armed, nothing else is written: the FC
 * takes a mixer in flight too, and refuses only the save.
 */
async function freeServosDisarmed() {
    const free = W.session && W.session.pending ? await W.session.restore() : true;
    if (isVtol()) await W.vtol.holder.release();
    await releasePose();
    if (!(await fcIo.isArmed())) return;
    const held = free ? '' : ` ${t('servoWizardRestoreMismatch', [t('servoWizardPart_servoConfig')])}`;
    throw new Error(t('servoWizardArmed') + held);
}

// On any error nothing is saved and the run stays, the user sees the error and can try again
async function abortAndRestore() {
    stopWatchdog();
    // "Propeller removed" counts for this try only, and only from the page that asks for it
    const asked = W.page === 'interrupted';
    const confirmed = !!W.safety.prop;
    W.safety.prop = false;
    // First of all: cut off anywhere from here, the next connection offers to restore (resumePlan;
    // as 'safety' it would open the run as if it went on), and "continue" reboots first. A store
    // that cannot write must not hold up the stop: the run record of the earlier phase stays then.
    W.provisionalBoot = null;
    try { saveRun('restore'); } catch (e) { logError(e); }
    // a step below that fails leaves only "abort" and "continue", never the old page with its "apply"
    W.page = 'interrupted';
    await freeServosDisarmed();
    // in another mixer profile, or with the other one changed, the servos are free again (their settings are
    // the same for both), the mixer stays. The page then does not say that it waits for "Propeller removed"
    try {
        await requireRunProfile();
    } catch (e) {
        if (W.backup) await holdAbort(null, false).finally(() => { W.stopped = false; });
        throw e;
    }
    const asks = abortAsks(asked, confirmed);
    if (asks) {
        await holdAbort(asks, asked);
        return;
    }
    await restoreBackupToFc();
    const checkSlots = restoresOldMotors();
    const reboot = W.provisionalSaved;
    if (reboot) await saveToEeprom();
    endRun();
    hideView();
    GUI.log(t('servoWizardRestored'));
    if (checkSlots) GUI.log(t('servoWizardMotorSlotsCheck'));
    if (reboot) rebootFc();
}

/*
 * Undo what the run holds in RAM before the page is left (back to the mixer, tab
 * change, disconnect): the driving state of a running session and anything written
 * since the backup, each read back. Throws if that did not get through; the run
 * record stays then, so the next connection offers to restore. Nothing else may
 * talk to the FC meanwhile (guarded action, or cleanup after waitIdle()).
 */
async function undoRun() {
    stopWatchdog();
    const plan = leavePlan({ ...leaveState(), busy: false });
    if (plan.restoreSession) {
        const identical = await W.session.restore();
        // the backup below writes and checks the whole servo config again
        if (!identical && !plan.restoreBackup) throw new Error(t('servoWizardRestoreMismatch', [t('servoWizardPart_servoConfig')]));
    }
    if (plan.restoreBackup) await restoreBackupToFc();
    if (plan.restoreBackup && !isVtol()) GUI.log(t('servoWizardClosedRestored'));
    else if (plan.restoreBackup || plan.restoreSession) GUI.log(t('servoWizardRamRestored'));
    // Nothing was saved on the FC: no interrupted run to offer next time
    if (!W.provisionalSaved) clearRun();
    else if (!W.applied && W.page !== 'reboot' && W.stopped !== 'servoWizardStoppedSaved') GUI.log(t('servoWizardProvisionalStillSaved'));
}

// Resolves once no action and no watchdog tick talks to the FC (or after timeoutMs)
function waitIdle(timeoutMs) {
    const start = Date.now();
    return new Promise((resolve) => {
        const tick = () => {
            if (!W.busy || Date.now() - start > timeoutMs) resolve();
            else setTimeout(tick, 50);
        };
        tick();
    });
}

// The servo at p swings to both sides until its surface is clicked (pickSurface)
async function gotoPosition(p, force) {
    if (p < 0 || p >= W.gen.servoCount) return;
    W.pos = p;
    W.selected = null;
    await W.session.oscillate(p);
    if (!force) render();
}

/*
 * Review: a skipped element is taken back into the run. It needs a servo: every servo where
 * nothing moved is asked again, the others keep their answer; without such a servo the review
 * shows the element as missing ("identify again").
 */
async function unskip(id) {
    if (W.page !== 'review' || !W.skipped.includes(id)) return;
    const assignment = reopenEmpty(W.assignment);
    const p = nextOpenPosition(assignment, W.gen.servoCount, -1);
    // first: without a session (FC armed) the review stays as it is
    if (p !== undefined) await ensureSession();
    W.skipped = W.skipped.filter((x) => x !== id);
    if (p === undefined) return;
    W.assignment = assignment;
    W.page = 'identify';
    await gotoPosition(p, true);
}

// On to the next servo without an answer (in a fresh run the next one); review when all have one
async function nextPosition() {
    const next = nextOpenPosition(W.assignment, W.gen.servoCount, W.pos);
    if (next !== undefined) {
        await gotoPosition(next, true);
    } else {
        await W.session.center();
        W.page = 'review';
    }
    render();
}

// One watchdog read of the session or the pose (target.watchdog()); 'failed' if it threw:
// the restore or release after a missing status did not get through either
async function watchdogState(target) {
    setBusy(true);
    try {
        return await target.watchdog();
    } catch (e) {
        return 'failed';
    } finally {
        setBusy(false);
    }
}

const POSE_WATCHDOG_ERROR = { released: 'servoWizardPoseArmedReleased', lost: 'servoWizardPoseLost', failed: 'servoWizardWatchdogFailed' };
const SESSION_WATCHDOG_ERROR = { aborted: 'servoWizardArmedAbort', lost: 'servoWizardStatusLost', failed: 'servoWizardWatchdogFailed' };

async function watchdogTick() {
    // in place, every tick: a render could be skipped while busy
    if (W.page === 'control') $('#servo-wizard-view .servo-wizard-manual').toggle(manualMode.tick());
    if (W.busy) return;
    // tilt servos held: on their page, and in the airplane position during the motor step
    if (W.page === 'tilt' || (W.page === 'motors' && hasTilt())) {
        // the tilt servos no longer held: nothing twitches on in the motor step
        await tiltWatchdog(() => { if (W.page === 'motors') stopMotorStep(); });
        return;
    }
    // check page: a pose freezes the surfaces, released as soon as the FC is armed
    if (W.page === 'control' && W.pose) {
        if (!W.pose.posed) return;
        const state = await watchdogState(W.pose);
        if (state === 'ok' || state === 'idle') return;
        W.error = t(POSE_WATCHDOG_ERROR[state]);
        render();
        return;
    }
    if (!W.session || !W.session.active) return;
    const state = await watchdogState(W.session);
    if (state === 'ok' || state === 'idle') return;
    stopWatchdog();
    W.error = t(SESSION_WATCHDOG_ERROR[state]) + (W.provisionalSaved ? ` ${t('servoWizardProvisionalStillSaved')}` : '');
    W.page = 'review';
    render();
}

/*
 * While a session drives servos the status poll pauses, exactly as long as its watchdog runs:
 * the MSP queue takes one request per code, so on a slow link the poll's MSPV2_INAV_STATUS can
 * keep the watchdog's own one out until that gives up, though the FC answers. The watchdog's
 * read keeps the arming flags fresh meanwhile. Not on the check page: manualMode.tick() needs
 * the active modes of the poll there.
 */
function startWatchdog() {
    stopWatchdog();
    if (W.session && W.session.active) W.pollPaused = interval.pause('global_data_refresh');
    W.watchdog = setInterval(() => watchdogTick().catch(logError), 500);
}

// Every end of a session comes through here: the status poll goes on (only if paused by
// startWatchdog and not held by withPollPaused)
function stopWatchdog() {
    if (W.watchdog) clearInterval(W.watchdog);
    W.watchdog = null;
    if (W.pollPaused && !W.pollHolds) interval.resume('global_data_refresh');
    W.pollPaused = false;
}

/*
 * fn without the status poll: every arming status read (startWatchdog says why), and tasks that
 * switch profiles, which the poll would see and reload the tab. interval.pause does not nest, so
 * the calls under way are counted: the poll goes on, also after an error, once the last one is
 * through and no watchdog keeps it paused. Going on starts its interval anew, so with a status
 * read every 500 ms it might never come due: it then runs at once.
 */
const pollRun = { fired: -1, at: 0 }; // the poll's run counter, and when a run was last seen or made
async function withPollPaused(fn) {
    W.pollHolds++;
    interval.pause('global_data_refresh');
    try {
        return await fn();
    } finally {
        W.pollHolds--;
        if (!W.pollHolds && !W.pollPaused && interval.resume('global_data_refresh')) {
            const poll = interval.list().find((i) => i.name === 'global_data_refresh');
            const due = poll.fired === pollRun.fired && Date.now() - pollRun.at >= poll.interval;
            if (due) poll.code();
            if (due || poll.fired !== pollRun.fired) Object.assign(pollRun, { fired: poll.fired, at: Date.now() });
        }
    }
}

// After another error of a write: the one to show if the switch moved as well and something landed in the
// other mixer profile, whichever is active now, else null. After a boot a difference is the pilot's change
async function mixedLeft() {
    const mark = W.backup?.other && W.lastWrite;
    // a session writes no mixer, and its watchdog waits for this
    if (W.session?.active || (!throwsBefore && !mark)) return null;
    const clock = { at: Date.now(), uptime: await readUptime() };
    const mixed = await throwsLeft(clock);
    if (mixed && !mixed.ownOnly) return mixed;
    const now = mark && !bootedAfter(mark, clock) && await readBesidePage(null);
    if (!now) return null;
    const switched = now.profile === otherProfile();
    const parts = profileMismatches(switched ? { other: now.own } : now, null, W.backup.other);
    // MSP shows the mixer settings of the active profile only: not in the run's own, or seen in the other one
    if (mark.mixerOpen && now.other.servoRules.length && switched === sameMixerFields(now.own.mixer, mark.mixerOpen)) parts.unshift({ part: 'mixer', other: true });
    return parts.length ? runMixed(parts) : null;
}

/*
 * fn writes the mixer or takes it back: no reload of the tab before it is through, neither by the
 * status poll nor by its own status reads (GUI.updateProfileChange). Mixed profiles, also those that
 * another error left behind (mixedLeft), are told in a dialog before that, for the Mixer tab loaded
 * then could save them. At the end the profiles are again those the tab was loaded with, so the next
 * status sees the change and reloads it.
 */
function writing(fn) {
    return withPollPaused(async () => {
        const config = FC.CONFIG; // a new connection makes a new one
        const { profile, battery_profile, mixer_profile } = config;
        GUI.profile_change_held = true;
        try {
            return await fn();
        } catch (e) {
            const left = e.mixed ? null : await mixedLeft().catch(() => null);
            if (left) left.message += ` ${errorText(e)}`;
            const error = left ?? e;
            if (error.mixed) await dialog.alert(errorText(error));
            throw error;
        } finally {
            GUI.profile_change_held = false;
            Object.assign(config, { profile, battery_profile, mixer_profile });
        }
    });
}

// Per-run state; a new run starts from the FC as it is, never from a previous run or FC
function resetRun() {
    Object.assign(W, {
        provisionalSaved: false, backup: null, lc: null, lcWrites: [], lcTouched: [], motorSlots: 0, motorPlan: null, ramDirty: false, mixer: null, lostRules: [],
        assignment: [], skipped: [], skipPick: '', checks: {}, session: null, applied: false, provisionalBoot: null, lastWrite: null, finalMotors: [], resumed: false, pose: null,
        safety: {}, stopped: false, mixerProfile: null, enableOutput: false, outputEnabled: false, vtol: freshVtol(),
    });
}

/*
 * The build the build page starts with: the last one of this FC, else the stored one, for the
 * preset picked in the mixer tab. The slider always starts with the FC's motor rules: a value
 * stored with a build or left from an aborted run never overrides them (resume keeps the run's).
 */
function buildPageBuild(preset) {
    let b = W.build;
    if (!b || W.buildFc !== fcKey()) b = startBuild(loadSavedBuild(), preset, storedBuild(preset));
    else if (W.buildPreset !== preset) b = startBuild(b, preset, storedBuild(preset));
    return normalizeBuild({ ...b, diffThrust: null });
}

async function open(page) {
    // Everything the wizard keeps (run, backup, build, recovery record) is bound to this
    // physical FC: without its unique ID nothing is written, not even the MANUAL slot (showView)
    if (!fcKey()) {
        GUI.log(t('servoWizardNoFcId'));
        return;
    }
    W.error = null;
    W.page = page || 'build';
    if (W.page === 'build') resetRun();
    // The preset picked in the mixer tab (dropdown, also before Save) sets the airframe the
    // build starts with; a build that already gives this preset, or one edited since the
    // preset was last picked, stays (startBuild, js/servoWizardGenerator.js)
    const preset = Number(FC.MIXER_CONFIG.appliedMixerPreset);
    if (W.page === 'build') W.build = buildPageBuild(preset);
    else if (!W.build || W.buildFc !== fcKey()) W.build = normalizeBuild(loadSavedBuild() || {});
    W.buildFc = fcKey();
    W.buildPreset = preset;
    W.applied = false;
    W.gen = null;
    showView();
    await guarded(async () => {
        W.loading = true;
        try {
            // leftovers of an interrupted session first, so no held config becomes the backup
            if (!(await W.recovery)) throw new Error(plain('servoWizardRecoveryFailed', [recoveryError]));
            await loadState();
            if (W.page === 'build') W.build = withFcWiring(W.build, fcWiring());
            W.gen = generateForFc(W.build);
            skipServoPages();
            // a run that cannot go on: only "abort" is left
            if (W.resumed && W.backup && motorProblems().length) W.page = 'interrupted';
        } finally {
            W.loading = false;
        }
    });
}

// Endpoints as the Throws Wizard left them, kept with the result of the last run: the next run
// leaves them as they are (buildMixer). Of every servo, also the ones not changed: a pair of
// ailerons is only kept together. An older result has no differential: the build's.
// positions: the camber and butterfly positions by servo as saved (the result's rules keep
// their rates: wizardPreview compares target and input only).
function rememberThrows(servoConfig, positions = {}) {
    const { build, result } = savedEntry();
    const servos = Object.values(result.servos).map((index) => ({ index, ...servoConfig[index], positions: positions[index] }));
    const throws = throwsMemory(servos, result.servos, result.differential || differentialOf(result.build ?? build));
    saveBuild(build, { ...result, throws });
}

/*
 * Both mixer profiles around a save of the Throws Wizard. It writes to the active one, whose switch may
 * move meanwhile, and has no run: "before" is read right before its writes. What a flip put into the other
 * profile only a power cycle takes out, so that read stays here until both are found as they were or the
 * FC has booted. Else the next save would take the mix for the pilot's.
 * { fc, uptime, at, profiles: readProfiles }
 */
let throwsBefore = null;
const switchedInThrows = () => new Error(t('servoDeflectionsProfileSwitched'));

// readProfiles, but the Mixer tab keeps its copies: it may have edits that are not saved yet
async function readBesidePage(profile) {
    const page = { MIXER_CONFIG: FC.MIXER_CONFIG, SERVO_RULES: FC.SERVO_RULES, MOTOR_RULES: FC.MOTOR_RULES };
    const own = { MIXER_CONFIG: { ...FC.MIXER_CONFIG }, SERVO_RULES: new ServoMixerRuleCollection(), MOTOR_RULES: new MotorMixerRuleCollection() };
    Object.assign(FC, own);
    try {
        return await readProfiles(profile);
    } finally {
        // not over what a new connection has made anew meanwhile
        for (const key of Object.keys(own)) if (FC[key] === own[key]) FC[key] = page[key];
    }
}

// The error to show if a profile is not as before the Throws Wizard wrote, else null (throwsBefore done)
async function mixedByThrows() {
    const { profiles } = throwsBefore;
    const now = await readBesidePage(null);
    let parts = [{ part: 'profile', other: false }];
    if (now?.profile === profiles.profile) parts = profileChanges(now, profiles);
    // the other one is active: its settings were not read before, and nothing here writes them
    else if (now) parts = profileChanges({ own: { ...now.other, mixer: profiles.own.mixer }, other: now.own }, profiles);
    const ownOnly = now?.profile === profiles.profile && !parts.some((p) => p.other);
    if (parts.length) return Object.assign(mixedProfiles(parts, profiles.profile, 'servoDeflectionsProfilesMixed'), { ownOnly });
    throwsBefore = null;
    return null;
}

const throwsLeft = async (clock) => (throwsBefore?.fc === fcKey() && !bootedAfter(throwsBefore, clock) ? mixedByThrows() : null);

// Nothing mixed or written in part is left from a save before (also asked by a new run, readBeforeRun)
async function refuseMixedThrows(clock) {
    const mixed = await throwsLeft(clock);
    if (mixed && !mixed.ownOnly) throw mixed;
    throwsBefore = null;
    if (mixed || mspQueue.savesHeld) throw new Error(t('mspSaveHeld').replace(/<.*?>/g, ''));
}

// Before the first write: nothing mixed is left, and the rules are the page's
async function readBeforeThrows(rules) {
    // the clock first: a slow answer never looks like a boot
    const clock = { at: Date.now(), uptime: await readUptime() };
    await refuseMixedThrows(clock);
    // twice, as readBeforeRun
    const first = await readBesidePage(null);
    const profiles = first && await readBesidePage(first.profile);
    if (!profiles || profileChanges(profiles, first).length || !rules.every((r) => sameRule(profiles.own.servoRules[r.slot], { ...r, rate: r.loaded }))) throw switchedInThrows();
    throwsBefore = { fc: fcKey(), uptime: clock.uptime, at: Date.now(), profiles };
    return profiles;
}

// Throws Wizard save failed: the servo configs and rules as the page loaded them, back to RAM.
// Returns the error to show if that does not bring both mixer profiles back, else null
async function restoreDeflectionBackup(backup, indexes, rules, profile) {
    holdSaves(); // released before a save that failed
    try {
        for (const i of indexes) {
            await fcIo.writeServoConfig(i, backup[i]);
        }
        // never into the other profile
        if (rules.length && await fcIo.mixerProfile() === profile) {
            for (const r of rules) await writeServoRule(r.slot, { ...r, rate: r.loaded });
        }
        await fcIo.readServoConfig();
        if (rules.length) await fcIo.readServoRules();
        const mixed = await mixedByThrows();
        if (!mixed) {
            releaseSaves();
            GUI.log(t('servoDeflectionsRestored'));
        }
        return mixed;
    } catch (e) {
        console.error('throws wizard', e);
        GUI.log(t('servoDeflectionsRestoreFailed', [errorText(e)]));
        return null;
    }
}

/* ---------------- entry points for the mixer tab ---------------- */

const servoWizard = {
    // ctx: { reboot, refresh } of the mixer tab
    init(ctx) {
        W.ctx = ctx;
        // a new tab load (also after a reboot): no MANUAL slot of this tab load yet; what a lost
        // connection or a failed release left on the FC is undone first (recovery record)
        manualMode.reset();
        W.recovery = servoHoldRecovery();
        // the tab's cleanup removes every jBox (tabs/mixer.js); the dialog is built anew
        W.centredModal = null;
        W.shown = false;
        W.viewer = null;
        W.no3d = false;
        W.leaving = false;
        W.rebootDue = false;
        resetRun();
        $('#servo-wizard-button').off('click').on('click', (e) => {
            e.preventDefault();
            // A pending run of this FC is continued or restored, never replaced by a new backup
            if (servoWizardRunPending()) servoWizard.resume().catch(logError);
            else open('build').catch(logError);
        });
        bindView();
        servoWizard.updateVisibility();
    },

    updateVisibility() {
        $('#servo-wizard-open').toggleClass('is-hidden', FC.MIXER_CONFIG.platformType != PLATFORM.AIRPLANE);
    },

    // After the provisional reboot, or after a configurator restart in the middle of a run
    async resume() {
        try {
            if (!(await W.recovery)) return;
            const run = readRun();
            const rules = readServoRulesPlain();
            const forThisFc = !!run;
            const servoConfig = forThisFc ? await fcIo.readServoConfig() : [];
            const plan = resumePlan({ run, fcKey: fcKey(), rules, servoConfig, provisional: !!run && hasProvisional(run.build) });
            if (plan.warnProvisional) GUI.log(t('servoWizardProvisionalNoBackup'));
            if (!plan.page) return;
            resetRun();
            W.backup = run.backup;
            W.mixerProfile = Number.isInteger(run.mixerProfile) ? run.mixerProfile : null;
            W.lcTouched = plan.restoreLogicConditions;
            // Motor rule slots the run wrote (saved with the provisional mixer or in RAM):
            // "abort" writes the backup's back and compares, "continue" plans them anew
            W.motorSlots = plan.motorSlots;
            if (plan.restoreServoConfig) {
                // FC still powered since the interruption: the driving state out first (RAM only)
                await writeServoConfigs(run.backup.servoConfig);
                await fcIo.readServoConfig();
                GUI.log(t('servoWizardRamRestored'));
            }
            if (W.lcTouched.length && W.backup) {
                // Motor lock slots of the run back as before (RAM); "abort" may save, "continue" plans anew
                await writeLogicConditionSlots(backupSlots(W.lcTouched));
                GUI.log(t('servoWizardLogicRestored', [W.lcTouched.join(', ')]));
            }
            W.build = normalizeBuild(run.build);
            W.buildFc = fcKey();
            W.buildPreset = Number(FC.MIXER_CONFIG.appliedMixerPreset);
            W.provisionalSaved = !!run.provisionalSaved;
            W.provisionalBoot = run.provisionalBoot || null;
            W.lastWrite = run.lastWrite || null;
            // a reboot page after an interruption writes the output again with the provisional mixer
            W.enableOutput = W.outputEnabled = !!run.outputEnabled;
            W.resumed = true;
            // Straight to the safety page only after the boot with the provisional mixer
            const page = plan.page === 'safety' ? await continueTarget() : plan.page;
            // The final mixer may still be in RAM (control page). After an interruption the
            // mixer in RAM is not known either (connection lost while it was written), so
            // leaving restores the backup there too.
            W.ramDirty = run.phase === 'control' || (plan.page === 'interrupted' && !!W.backup);
            open(page).catch(logError);
        } catch (e) {
            logError(e);
            GUI.log(t('servoWizardErrorGeneric', [errorText(e)]));
        }
    },

    // The wizard build while the FC still has the rules the wizard wrote, by servo and input
    // (their weights are set on the Mixer tab): { build, labels } or null
    // (js/servoWizardUi.js wizardPreview). For the mixer tab's 3D preview, radioPlan and
    // deflectionSource.
    previewBuild() {
        // the hover profile of a VTOL reports its preset too: its rules are not the wizard's airplane
        if (FC.MIXER_CONFIG.platformType != PLATFORM.AIRPLANE) return null;
        return wizardPreview({ entry: savedEntry(), appliedPreset: FC.MIXER_CONFIG.appliedMixerPreset,
            rules: FC.SERVO_RULES.get(), presetFor });
    },

    /*
     * For the radio wizard (Modes tab): the RC channels the servo mixer on the FC uses.
     *   { channels, checked, rcChannels }
     *   channels:   radioChannelPlan of the wizard build (function, control, high side per
     *               channel), only while the FC has the rules the wizard wrote (previewBuild), else null
     *   checked:    the checks confirmed on the check page of that run
     *   rcChannels: channel numbers the FC's servo rules read, always (also for a mixer the
     *               wizard did not write); needs FC.SERVO_RULES loaded
     */
    radioPlan() {
        const preview = this.previewBuild();
        const entry = savedEntry();
        const radio = preview && entry && entry.result && entry.result.radio;
        let channels = null;
        if (preview) channels = radio ? radio.channels : radioChannelPlan(preview.build);
        return {
            channels,
            checked: radio ? radio.checked : [],
            // with the channel the rule conditions test (camber switch); logic conditions as loaded
            rcChannels: rcChannelsInRules(FC.SERVO_RULES.get().map((r) => ({ input: r.getInput(), rate: r.getRate(), condition: r.getConditionId() })),
                readLogicConditionsPlain()),
        };
    },

    /*
     * For the Throws Wizard (tabs/servoDeflections.js): the wizard build on the FC, the
     * servo of each surface and the condition of each switch role's rules:
     * { build, labels, servos, lcRules }. null unless the FC still has the rules the servo
     * wizard wrote last (previewBuild; the Throws Wizard sets endpoints and the rates of the
     * position rules only) and the result names the servo of each surface.
     */
    deflectionSource() {
        const entry = savedEntry();
        // a tail sitter may have no servo at all: nothing to set then
        const preview = Object.keys(entry?.result?.servos ?? {}).length ? this.previewBuild() : null;
        return preview ? { ...preview, servos: { ...entry.result.servos }, lcRules: { ...entry.result.lcRules } } : null;
    },

    // FC access of the deflections page: the same MSP calls with timeouts as the wizard's
    fc: {
        writing: (fn) => writing(fn),
        manual: (on) => manualMode.want('deflections', on),
        // the Throws Wizard's watchdog: whether to show that MANUAL is off
        manualTick: () => manualMode.tick(),
        manualOff: () => manualMode.isOff(),
        // rejects if leftovers of an interrupted session could not be undone
        async recovered() {
            if (!(await W.recovery)) throw new Error(plain('servoWizardRecoveryFailed', [recoveryError]));
        },
        readServoConfig: () => fcIo.readServoConfig(),
        readServoRules: () => fcIo.readServoRules(),
        // servo outputs as the FC mixes them now, by servo index (MSP_SERVO, fc_msp.c:624-625)
        async readServoOutputs() {
            await mspCall(MSPCodes.MSP_SERVO);
            return (FC.SERVO_DATA || []).slice();
        },
        // recovery record of a held servo: before its first held write, cleared once released
        noteHold: (index, orig) => updateRecovery((r) => (r.servos[index] ? r : { ...r, servos: { ...r.servos, [index]: orig } })),
        // a config left in RAM unsaved after a lock: the recovery undoes it too while unchanged
        noteUnsaved: (index, cfg) => updateRecovery((r) => (r.servos[index] ? { ...r, servos: { ...r.servos, [index]: { ...r.servos[index], unsaved: cfg } } } : r)),
        clearHold: (index) => updateRecovery((r) => {
            const servos = { ...r.servos };
            delete servos[index];
            return { ...r, servos };
        }),
        writeServoConfig: (index, cfg) => fcIo.writeServoConfig(index, cfg),
        isArmed: () => fcIo.isArmed(),
        async getSetting(name) {
            // without an answer it fails on the missing data
            const setting = mspHelper.getSetting(name).catch(() => { throw new Error(`No answer to ${name}`); });
            const r = await withTimeout(setting, MSP_TIMEOUT_MS, name);
            return r ? r.value : undefined;
        },
    },

    // Name of a surface of a build, as everywhere in the servo wizard ("Aileron 1 left")
    surfaceName,

    // Help icon and the tooltips of the icons in an element (the Throws Wizard's too)
    helpIcon,
    attachTips,

    /*
     * Write the servos changed in the Throws Wizard, [{ index, min, max, middle, rate }], and
     * the position rules with a changed rate, [{ slot, target, input, rate, speed, condition,
     * loaded }] (one slot each, the others stay), to RAM, read back and compare, then save to
     * EEPROM once (saveToEeprom: MANUAL slot out, nothing held). Throws on any difference or a
     * missing answer; nothing is saved then, and backup ({ index: config }, the FC as the page
     * loaded it) and the loaded rates are written back. positions: for the store (rememberThrows).
     * Both mixer profiles are read before the first write and right before the save: only the
     * rates written may differ (throwsBefore).
     */
    // beforeSave: called right before the EEPROM write, once everything was read back
    async writeDeflections(servos, backup, rules = [], positions = {}, beforeSave = () => {}) {
        // armed: new configs and rates would act in flight at once, before anything could check them
        if ((await fcIo.isArmed()) !== false) throw new Error(t('servoDeflectionsSaveArmed'));
        const before = await readBeforeThrows(rules);
        const planned = structuredClone(before);
        for (const r of rules) planned.own.servoRules[r.slot].rate = r.rate;
        let back;
        holdSaves();
        try {
            for (const { index, min, max, middle, rate } of servos) {
                await fcIo.writeServoConfig(index, { min, max, middle, rate });
            }
            for (const r of rules) await writeServoRule(r.slot, r);
            back = await fcIo.readServoConfig();
            const cfgOk = servos.every((sv) => sameServoConfig(back[sv.index], sv));
            if (!cfgOk) throw new Error(t('servoDeflectionsMismatch', [t('servoWizardPart_servoConfig')]));
            const backRules = rules.length ? await fcIo.readServoRules() : [];
            const rulesOk = rules.every((r) => ['target', 'input', 'rate', 'speed', 'condition'].every((k) => backRules[r.slot]?.[k] === r[k]));
            if (!rulesOk) throw new Error(t('servoDeflectionsMismatch', [t('servoWizardPart_servoRules')]));
            const found = await readBesidePage(before.profile);
            if (!found || profileChanges(found, planned).length) throw switchedInThrows();
            releaseSaves();
            beforeSave();
            await saveToEeprom();
        } catch (e) {
            const mixed = await restoreDeflectionBackup(backup, servos.map((sv) => sv.index), rules, before.profile);
            throw mixed ?? e;
        }
        throwsBefore = null;
        // after the save, outside the try: an error here must not write the old configs back
        rememberThrows(back, positions);
    },

    // The disconnect waits for cleanup() while the FC holds the wizard's RAM state (js/serial_backend.js)
    // Also while the recovery record holds a slot or servo: the FC may have it even if its
    // answer was lost (js/configurator_main.js keeps the profile selects disabled meanwhile)
    holdsConnection() {
        return !!GUI.connected_to && (leavePlan(leaveState()).hold || !!manualMode.slot
            || recordedSlot() !== null || recordedServos().length > 0);
    },

    // A twitching motor stops at once, the stop written to the connection directly; the mixer
    // tab calls it first thing in its cleanup, before anything that waits
    stopMotors() {
        cleanupMotorStep();
    },

    /*
     * Tab change, disconnect, reboot. Called after GUI.tab_switch_cleanup has dropped
     * all queued MSP requests; new ones still go out. If the run holds RAM state, it is
     * restored and read back before callback, and GUI.connect_lock keeps tab clicks and
     * the connect button away meanwhile (configurator_main.js, serial_backend.js).
     */
    cleanup(callback) {
        closeNotice(); // before the reboot is sent, or the tab is left
        cleanupMotorStep();
        const $connect = $('div.connect_controls a.connect');
        let lockBefore = false;
        leaveSequence({
            // Without a connection nothing reaches the FC (e.g. the landing tab after a disconnect
            // whose restore failed); the run record stays and the next connection offers to restore.
            connected: !!GUI.connected_to,
            hold: leavePlan(leaveState()).hold,
            begin: () => {
                lockBefore = GUI.connect_lock;
                GUI.connect_lock = true;
                W.leaving = true;
                stopWatchdog();
                GUI.log(t('servoWizardLeaveRestoring'));
                $connect.on('click.servoWizardLeave', () => GUI.log(t('servoWizardLeaveRestoring')));
                render();
            },
            waitIdle: () => waitIdle(IDLE_TIMEOUT_MS),
            undo: async () => {
                setBusy(true);
                try {
                    await (isVtol() ? undoRun() : writing(undoRun));
                } finally {
                    setBusy(false);
                }
            },
            onError: (e) => {
                logError(e);
                GUI.log(t('servoWizardCloseRestoreFailed', [errorText(e)]));
            },
            end: () => {
                $connect.off('click.servoWizardLeave');
                GUI.connect_lock = lockBefore;
                W.leaving = false;
            },
            done: () => {
                stopWatchdog();
                disposeViewer();
                disposeTips();
                W.shown = false;
                // the MANUAL slot goes before the tab changes or the connection closes
                manualMode.want('servoWizard', false).catch(logError).finally(() => { if (callback) callback(); });
            },
            timeoutMs: LEAVE_TIMEOUT_MS,
        }).catch(logError);
    },
};

// For the connect flow: an interrupted run for this FC is waiting. The FC may still
// have the wizard's RAM state, so the mixer tab opens first and resumes it.
export function servoWizardRunPending() {
    return !!readRun();
}

// For tabs/servoWizardVtol.js, tabs/servoWizardMotors.js, tabs/vtolSwitch.js, tabs/vtolReorder.js and js/motorReorderOutputs.js
export {
    W, t, plain, esc, logError, fcIo, manualMode, mspCall, loadLogicConditions, readLogicConditionsPlain, writeLogicConditionSlots, putServoRules, sendServoRules,
    plainMotorRule, readMotorRulesPlain, motorPlanWrites, writeMotorRule, writeMotorRules, readBesidePage, writeServoConfigs, savedEntry, saveBuild, generateForFc, motorPlanFor, otherMotors,
    render, box, button, helpButton, redoButton, abortButton, spoilerWarnings, compensationNotes, selectRow, toggleRow, options, noteP, warningP, errorP, errorHtml, cliBlock, rebootHtml, isPosed, problemText,
    checkTable, checkRows, surfaceName, surfaceById, dirsFor, pickSurface,
    runGen, runChecks, lastLogic, startBuildRun, motorsToApply, refusePlanErrors, saveRun, markBoot, endSession, startWatchdog, takeFinal, runServoConfigs, showCheck,
    releasePose, freeServosDisarmed, identifyAgain, runApplied, endRun, hideView, rebootFc, withPollPaused, withTimeout, MSP_TIMEOUT_MS,
    toReboot, provisionalReady, motorsFreed, motorCount, freedText, abortAsks, writing, refuseMixedThrows, readUptime,
};
export default servoWizard;
