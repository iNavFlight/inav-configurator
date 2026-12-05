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
 * Leaving while the FC holds the wizard's RAM state (tab change, disconnect,
 * reboot by another tab, "back to the mixer") first restores it and reads it
 * back: cleanup() holds the tab change, and the disconnect waits for it
 * (mixerTab.holdsConnection, js/serial_backend.js).
 */

import MSP from './../js/msp';
import MSPCodes from './../js/msp/MSPCodes';
import mspHelper from './../js/msp/MSPHelper';
import FC from './../js/fc';
import GUI from './../js/gui';
import jBox from 'jbox';
import i18n from './../js/localization';
import store from './../js/store';
import interval from './../js/intervals';
import ServoMixRule from './../js/servoMixRule';
import BitHelper from './../js/bitHelper';
import { PLATFORM } from './../js/model';
import {
    generate, buildMixer, checkAssignment, controlChecks, provisionalMixer, planLogicConditions, endpointMemory,
    radioChannelPlan, rcChannelsInRules,
    normalizeBuild, DIFFERENTIAL, TAIL, isFlyingWing, SPOILER, DRIVE, GIMBAL_SOURCE, SW_LIMITS,
    presetFor, presetAirframe, startBuild, planMotorRules, usedMotorRules, motorOutputCount, drivesFor, isTwin, isMast,
} from './../js/servoWizardGenerator';
import { renderAvatar } from './../js/servoWizardAvatar';
import {
    ServoWizardSession, makeBackup, resumePlan, preflight, restoreMismatches,
    mspResult, safetyNote, driveTarget, isProvisionalMixer, bootedSince, continuePage, DRIVE_OFFSETS_US, DRIVE_OFFSET_US,
    provisionalNeeded, motorRestoreWrites, motorRulePayload, ControlPose, holdRecoveryPlan,
} from './../js/servoWizardSession';
import {
    stepStates, smixLines, servoLines, logicLines, mixerSetLines, drivingServos, surfaceLabels,
    checkDeflections, problemSurfaces, leavePlan, leaveSequence, wizardPreview, mmixLines, directionsFor, usedRules,
} from './../js/servoWizardUi';
import { createServoWizardViewer } from './../js/servoWizardViewer';
import { applyFixedWingTuning, fixedWingKind, formatTuningChanges } from './../js/fixedWingTuning.js';

// Mixer preset recorded on the FC (presetFor, js/servoWizardGenerator.js). It only selects
// image and 3D model; the wizard writes its own rules.
const STORE_RUN = 'servoWizardRun';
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
// On time of the FC in seconds as first value (inav msp_protocol_v2_inav.h:92, fc_msp.c:1004-1006);
// not in js/msp/MSPCodes.js, MSPHelper only logs it as unknown and hands the data on
const MSP2_INAV_MISC2 = 0x203A;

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
    gen: null,
    assignment: [],
    pos: 0,
    selected: null,
    session: null,
    watchdog: null,
    checks: {},
    ctrl: null,
    mixer: null,
    lc: null,
    lcTouched: [],       // logic condition slots written in RAM since the backup
    motorPlan: null,     // planMotorRules() of the build against the FC's motor rules
    motorSlots: 0,       // motor rule slots written since the backup (restored on abort)
    otherMotorRules: [], // motor rules of the other mixer profile
    backup: null,
    otherRules: [],      // servo rules of the other mixer profile
    sbus: false,
    servoProtocol: null,
    modeRanges: [],
    throttleIdle: undefined,
    provisionalSaved: false,
    provisionalBoot: null, // { uptime, at } right after saving the provisional mixer (bootedSince)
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
    centredModal: null,  // confirmation dialog of "every servo is centered"
    recovery: Promise.resolve(true), // servoHoldRecovery() of this tab load
};

function t(key, params) {
    const m = i18n.getMessage(key, params);
    return m === false ? key : m;
}

function esc(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fcKey() {
    const uid = FC.CONFIG && FC.CONFIG.uid ? FC.CONFIG.uid.join('-') : 'unknown';
    return `${FC.CONFIG.boardIdentifier || 'fc'}-${uid}`;
}

function loadSavedBuild() {
    const e = savedEntry();
    return e ? e.build : null;
}

function saveBuild(build, result) {
    const all = store.get(STORE_BUILDS, {}) || {};
    const prev = all[fcKey()] || {};
    all[fcKey()] = { build, result: result || prev.result || null };
    store.set(STORE_BUILDS, all);
}

function savedEntry() {
    const all = store.get(STORE_BUILDS, {}) || {};
    const e = all[fcKey()];
    // older entries held only the build
    return e && e.build ? e : (e ? { build: e, result: null } : null);
}

/*
 * Recovery record of this FC (js/servoWizardSession.js holdRecoveryPlan): written before the
 * MANUAL slot is set or a servo is first held, cleared once that is undone. What is left
 * after a lost connection is undone on the next connection (servoHoldRecovery).
 */
function recoveryRecord() {
    const all = store.get(STORE_RECOVERY, {}) || {};
    return all[fcKey()] || null;
}

function updateRecovery(change) {
    const all = store.get(STORE_RECOVERY, {}) || {};
    const prev = all[fcKey()] || {};
    const rec = change({ slot: prev.slot ?? null, slotBefore: prev.slotBefore ?? null, servos: { ...(prev.servos || {}) } });
    if (rec.slot === null && !Object.keys(rec.servos).length) delete all[fcKey()];
    else all[fcKey()] = rec;
    store.set(STORE_RECOVERY, all);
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
async function mspCall(code, data) {
    const name = MSP.getCodeName(code);
    return mspResult(await withTimeout(MSP.promise(code, data), MSP_TIMEOUT_MS, name), name);
}

async function loadLogicConditions() {
    await withTimeout(new Promise((resolve) => mspHelper.loadLogicConditions(resolve)), LOAD_TIMEOUT_MS, 'logic conditions');
}

const saveMixerConfig = () => mspCall(MSPCodes.MSP2_INAV_SET_MIXER, mspHelper.crunch(MSPCodes.MSP2_INAV_SET_MIXER));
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
const manualMode = {
    owners: new Set(),
    slot: null,                // { index, before: [permanentId, aux, start, end] } while set
    chain: Promise.resolve(),
    // a new tab load; a recovery still under way (started on connecting) stays first in the chain
    reset() {
        this.owners.clear();
        this.slot = null;
        this.chain = recoveryRun ? recoveryRun.then(() => {}) : Promise.resolve();
    },
    // owner: 'servoWizard' | 'deflections'; resolves once the FC has the wanted state
    want(owner, on) {
        if (on) this.owners.add(owner);
        else this.owners.delete(owner);
        return this.sync();
    },
    sync() {
        this.chain = this.chain.catch(() => {}).then(() => this.set(this.owners.size > 0));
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
            GUI.log(t('servoWizardRecoveryFailed', [e && e.message ? e.message : String(e)]));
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
    return manualMode.without(() => mspCall(MSPCodes.MSP_EEPROM_WRITE));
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
        recoveryError = e && e.message ? e.message : String(e);
        console.error('servo wizard', e);
        GUI.log(t('servoWizardRecoveryFailed', [recoveryError]));
        return false;
    }).finally(() => { recoveryRun = null; });
    return recoveryRun;
}

// As mspHelper.sendServoMixer, but every rule must be answered
async function sendServoRules() {
    const rules = FC.SERVO_RULES.get();
    for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        await mspCall(MSPCodes.MSP2_INAV_SET_SERVO_MIXER, [i, r.getTarget(), r.getInput(),
            BitHelper.lowByte(r.getRate()), BitHelper.highByte(r.getRate()), r.getSpeed(), r.getConditionId()]);
    }
}

const plainMotorRule = (r) => ({ throttle: r.getThrottle(), roll: r.getRoll(), pitch: r.getPitch(), yaw: r.getYaw() });

// Used motor rules of the current mixer profile, as last read from the FC
function readMotorRulesPlain() {
    return usedMotorRules(FC.MOTOR_RULES.get().map(plainMotorRule));
}

// One motor rule slot (MSP2_COMMON_SET_MOTOR_MIXER, motorRulePayload); must be answered
function writeMotorRule(r) {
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
    writeServoConfig: (index, cfg) => mspCall(MSPCodes.MSP2_INAV_SET_SERVO_CONFIG, servoConfigPayload(index, cfg)),
    isArmed: async () => {
        await mspCall(MSPCodes.MSPV2_INAV_STATUS);
        return BitHelper.bit_check(FC.CONFIG.armingFlags, ARMED_BIT);
    },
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
    store.set(STORE_RUN, { fc: fcKey(), phase, build: W.build, backup: W.backup, provisionalSaved: W.provisionalSaved,
        provisionalBoot: W.provisionalBoot, lcTouched: W.lcTouched, motorSlots: W.motorSlots, date: new Date().toISOString() });
}

// FC on time in seconds, null if the FC did not answer
async function readUptime() {
    try {
        const r = await mspCall(MSP2_INAV_MISC2);
        return r && r.data && r.data.byteLength >= 4 ? r.data.getUint32(0, true) : null;
    } catch (e) {
        return null;
    }
}

// "Continue" after an interruption: identification only after the boot with the provisional mixer
async function continueTarget() {
    const booted = bootedSince(W.provisionalBoot, { uptime: await readUptime(), at: Date.now() });
    return continuePage({ provisionalSaved: W.provisionalSaved, provisionalOnFc: isProvisionalMixer(readServoRulesPlain()), booted });
}

function clearRun() {
    store.delete(STORE_RUN);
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
function problemText(p) {
    const key = 'servoWizardProblem_' + p.code;
    const list = p.positions || p.servos || (p.functions || []).map(functionName);
    const params = [p.count ?? p.missing ?? p.channel ?? p.needed ?? '', p.limit ?? p.free ?? p.mode ?? '', list.join(', ')];
    return t(key, params);
}

function surfaceName(s) {
    if (s.role === 'free') return s.name || t('servoWizardRole_free');
    if (s.role === 'aileron' && s.both) return t('servoWizardRole_aileronBoth');
    let name = t('servoWizardRole_' + (s.role === 'gimbal' ? 'gimbal_' + s.kind : s.role));
    if (s.segment && (s.role === 'aileron' || s.role === 'flap' || s.role === 'elevon')) name += ` ${s.segment}`;
    if (s.side) name += ` ${t(s.side === 'L' ? 'servoWizardLeft' : 'servoWizardRight')}`;
    return name;
}

function opt(value, current, label) {
    return `<option value="${value}" ${String(value) === String(current) ? 'selected' : ''}>${esc(label)}</option>`;
}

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
    return preflight({
        platformType: FC.MIXER_CONFIG.platformType,
        rules: readServoRulesPlain(),
        otherRules: W.otherRules,
        servoConfig: FC.SERVO_CONFIG,
        pwmOutput: W.pwmOutput,
        sitl: isSitl(),
    });
}

// SITL: no servo pins and no airplane to look at; the model plays the airplane while identifying
const isSitl = () => FC.CONFIG && FC.CONFIG.boardIdentifier === 'SITL';

// Motor plan of a build against the FC's current motor rules, and the motor outputs at boot after it
function motorPlanFor(build) {
    const plan = planMotorRules(build, readMotorRulesPlain());
    return { ...plan, outputs: motorOutputCount(plan.rules, W.otherMotorRules) };
}

function generateForFc(build) {
    // Servo capacity with the build's motors: two wing motors take one output more
    const motors = motorPlanFor(build).outputs;
    return generate(build, { servoOutputs: servoOutputs(0, motors).available, sbus: W.sbus, modeRanges: W.modeRanges, throttleIdle: W.throttleIdle });
}

const buildIndexes = () => Array.from({ length: W.gen.servoCount }, (_, p) => FIRST_SERVO + p);

/* ---------------- box contents ---------------- */

function contentBuild(step) {
    const b = W.build;
    const g = W.gen;
    const nonEmpty = FC.SERVO_RULES.get().some((r) => r.isUsed());
    // The airframe comes from the preset picked in the mixer tab; without one the wizard cannot start
    const noAirframe = !presetAirframe(W.buildPreset);
    const errors = [...(noAirframe ? [{ code: 'NO_AIRFRAME_PRESET' }] : []), ...preflightProblems(), ...g.problems.filter((p) => p.severity === 'error')];
    const warnings = g.problems.filter((p) => p.severity !== 'error');
    const factors = b.aileronFactors.map((f, i) => `<input type="number" class="servo-wizard-factor" id="servo-wizard-factor-${i}" data-factor="${i}" value="${f}" min="10" max="100">`).join('');
    const channelRows = Object.entries(g.build.channels).map(([k, ch]) =>
        inputRow(`<input type="number" id="servo-wizard-ch-${k}" data-channel="${k}" value="${ch}" min="5" max="24">`, `servo-wizard-ch-${k}`, t('servoWizardChannel_' + k))).join('')
        + g.build.free.map((f, i) =>
        inputRow(`<input type="number" id="servo-wizard-free-${i}" data-free-channel="${i}" value="${f.channel}" min="5" max="24">`, `servo-wizard-free-${i}`, esc(f.name || t('servoWizardRole_free')))).join('');
    const wing = isFlyingWing(b.tail);
    // Ailerons: 0..4 segments per wing, or one servo for both; a flying wing has 1..4 elevons per wing.
    // On a V-tail the single servo is its own preset (29): only there, and there only that.
    const aileronValue = b.singleAileron ? 'single' : b.ailerons;
    const singleOption = opt('single', aileronValue, t('servoWizardAileronSingle'));
    let aileronOptions;
    if (wing) aileronOptions = [1, 2, 3, 4].map((v) => opt(v, b.ailerons, v)).join('');
    else if (b.tail === TAIL.VTAIL && b.singleAileron) aileronOptions = singleOption;
    else aileronOptions = [opt(0, aileronValue, 0), b.tail === TAIL.VTAIL ? '' : singleOption,
        ...[1, 2, 3, 4].map((v) => opt(v, aileronValue, v))].join('');
    const plan = motorPlanFor(b);
    const mast = isMast(b.drive);
    const driveNames = { [DRIVE.NONE]: 'servoWizardDriveNone', [DRIVE.NOSE]: 'servoWizardDriveNose', [DRIVE.PUSHER]: 'servoWizardDrivePusher',
        [DRIVE.TWIN]: 'servoWizardDriveTwin', [DRIVE.TWIN_TRACTOR]: 'servoWizardDriveTwinTractor', [DRIVE.MAST]: 'servoWizardDriveMast',
        [DRIVE.EDF]: 'servoWizardDriveEdf' };
    const motorsNow = readMotorRulesPlain().length;

    const airframe = [
        selectRow('ailerons', aileronOptions, t(wing ? 'servoWizardElevons' : 'servoWizardAilerons'), wing ? t('servoWizardWingNote') : ''),
        b.ailerons && !b.singleAileron
            ? inputRow(`<span class="servo-wizard-factors">${factors}</span>`, 'servo-wizard-factor-0', t('servoWizardAileronFactors')) : '',
        wing || b.singleAileron ? '' : selectRow('differential', opt(DIFFERENTIAL.RULES, b.differential, t('servoWizardDiffRules'))
            + opt(DIFFERENTIAL.ENDPOINTS, b.differential, t('servoWizardDiffEndpoints')) + opt(DIFFERENTIAL.NONE, b.differential, t('servoWizardDiffNone')),
            t('servoWizardDifferential')),
        wing ? '' : selectRow('flaps', [0, 1, 2].map((v) => opt(v, b.flaps, v)).join(''), t('servoWizardFlaps')),
        b.flaps ? toggleRow('data-field', 'butterfly', b.butterfly, t('servoWizardButterfly'), t('servoWizardButterflyHelp')) : '',
        b.flaps ? toggleRow('data-field', 'camberFlaps', b.camberFlaps, t('servoWizardCamberFlaps'), t('servoWizardCamberFlapsHelp')) : '',
        b.flaps ? toggleRow('data-field', 'snapFlaps', b.snapFlaps, t('servoWizardSnapFlaps'), t('servoWizardSnapFlapsHelp')) : '',
        b.snapFlaps ? `<p class="servo-wizard-warning note note_spacer">${t('servoWizardSnapFlapsWarning')}</p>` : '',
        b.flaps ? toggleRow('data-field', 'fullSpanAilerons', b.fullSpanAilerons, t('servoWizardFullSpanAilerons'),
            t(b.camberFlaps ? 'servoWizardFullSpanAileronsHelp' : 'servoWizardFullSpanAileronsHelpNoCamber')) : '',
        // flaperons: the ailerons also as flaps; with or without flaps, not with one aileron servo
        b.ailerons && !wing && !b.singleAileron ? toggleRow('data-field', 'flaperons', b.flaperons, t('servoWizardFlaperons'),
            t('servoWizardFlaperonsHelp')) : '',
        selectRow('spoilers', opt(SPOILER.NONE, b.spoilers, t('servoWizardSpoilerNone')) + opt(SPOILER.WING, b.spoilers, t('servoWizardSpoilerWing'))
            + opt(SPOILER.CENTER, b.spoilers, t('servoWizardSpoilerCenter')), t('servoWizardSpoilers')),
    ].join('');

    const drive = [
        // only the drives that keep the mixer tab's preset (one motor or two)
        selectRow('drive', drivesFor(b).map((d) => opt(d, b.drive, t(driveNames[d]))).join(''),
            t('servoWizardDrive'), isTwin(b.drive) ? t('servoWizardTwinNote') : ''),
        mast ? toggleRow('data-field', 'motorLock', b.motorLock, t('servoWizardMotorLock'), t('servoWizardMotorLockNote')) : '',
        plan.write && plan.rules.length !== motorsNow ? `<p class="servo-wizard-warning note note_spacer">${t('servoWizardMotorRulesChange', [motorsNow, plan.rules.length])}</p>` : '',
        plan.write && plan.rules.length === motorsNow ? `<p class="servo-wizard-note">${t('servoWizardMotorRulesRewrite')}</p>` : '',
    ].join('');

    // goggle control: no servo for the gimbal (axes 0, source GOGGLES)
    const gimbalValue = !b.gimbal.axes && b.gimbal.source === GIMBAL_SOURCE.GOGGLES ? GIMBAL_SOURCE.GOGGLES : b.gimbal.axes;
    const options = [
        toggleRow('data-field', 'gear', b.gear, t('servoWizardGear')),
        selectRow('gimbalAxes', opt(0, gimbalValue, t('servoWizardGimbalNone')) + opt(2, gimbalValue, t('servoWizardGimbal2'))
            + opt(3, gimbalValue, t('servoWizardGimbal3')) + opt(GIMBAL_SOURCE.GOGGLES, gimbalValue, t('servoWizardGimbalGoggles')),
            t('servoWizardGimbal'), gimbalValue === GIMBAL_SOURCE.GOGGLES ? t('servoWizardGimbalGogglesNote') : ''),
        b.gimbal.axes ? selectRow('gimbalSource', opt(GIMBAL_SOURCE.HEADTRACKER, b.gimbal.source, t('servoWizardGimbalHeadtracker'))
            + opt(GIMBAL_SOURCE.STABILIZE, b.gimbal.source, t('servoWizardGimbalStabilize')) + opt(GIMBAL_SOURCE.RC, b.gimbal.source, t('servoWizardGimbalRc')),
            t('servoWizardGimbalSource')) : '',
        inputRow(`<input type="text" id="servo-wizard-free" data-field="free" value="${esc(b.free.map((f) => f.name).join(', '))}">`,
            'servo-wizard-free', t('servoWizardFree'), t('servoWizardFreeHelp'), 'number servo-wizard-text'),
    ].join('');

    // used / available servo outputs of this board after the build's motors (unknown on SITL: used only)
    const capacity = servoOutputs(0, plan.outputs);
    const outputs = `${g.outputs.pwm}${capacity.known ? ` / ${capacity.available}` : ''} PWM${g.outputs.sbus ? ` + ${g.outputs.sbus} SBUS` : ''}${g.outputs.missing ? ` (${t('servoWizardMissing', [g.outputs.missing])})` : ''}`;
    const result = [
        valueRow(`${g.servoCount} / ${SW_LIMITS.MAX_SERVOS}`, t('servoWizardBudgetServos'), g.servoCount <= SW_LIMITS.MAX_SERVOS ? 'is-ok' : 'is-bad'),
        valueRow(`${g.ruleCount} / ${SW_LIMITS.MAX_RULES}`, t('servoWizardBudgetRules'), g.ruleCount <= SW_LIMITS.MAX_RULES ? 'is-ok' : 'is-bad'),
        valueRow(outputs, t('servoWizardBudgetOutputs'), g.outputs.missing ? 'is-bad' : 'is-ok', t('servoWizardSbusState', [W.servoProtocol || '?'])),
        servoOutputs(0).known ? '' : `<p class="servo-wizard-warning note note_spacer">${t('servoWizardOutputsUnknown')}</p>`,
        ...errors.map((p) => `<p class="servo-wizard-error">${problemText(p)}${(p.suggestions || []).map((s) => `<br>→ ${esc(t('servoWizardSuggest_' + s.code))}`).join('')}</p>`),
        ...warnings.map((p) => `<p class="servo-wizard-warning note note_spacer">${problemText(p)}</p>`),
        nonEmpty ? `<p class="servo-wizard-warning note note_spacer">${t('servoWizardReplacesMixer')}</p>` : '',
        `<div class="servo-wizard-buttons">${button('build-next', t('servoWizardNext'), 'modal__button--main', errors.length > 0)}</div>`,
    ].join('');

    // One box per group, as the Configuration tab; the first carries the step number
    return [
        box(step, errorHtml() + airframe, `${step.number}. ${t('servoWizardPage_build')}: ${t('servoWizardAirframe')}`),
        box(step, drive, t('servoWizardDriveLegend')),
        box(step, options, t('servoWizardOptions')),
        channelRows ? box(step, channelRows, t('servoWizardChannels')) : '',
        box(step, result, t('servoWizardResult')),
    ].join('');
}

// CLI lines of the motor rules the run writes (none if the FC's already fit the build)
function motorLines() {
    const plan = motorPlanFor(W.build);
    return plan.write ? mmixLines(motorPlanWrites(plan)) : [];
}

function contentReboot() {
    const lines = [...smixLines(provisionalMixer(W.gen.servoCount, FIRST_SERVO)), ...motorLines(),
        ...mixerSetLines(presetFor(W.build), WIZARD_HAS_FLAPS), 'save'];
    // After an interruption the backup is the run's: no way back to the build (a new backup
    // would be taken from the provisional mixer), only write again and reboot, or restore
    const back = W.resumed ? button('abort', t('servoWizardAbortRestore'), 'modal__button--warning') : button('back-build', t('servoWizardBack'));
    return `${W.resumed ? `<p class="servo-wizard-warning note note_spacer">${t('servoWizardRebootMissing')}</p>` : ''}
    <p>${t('servoWizardRebootIntro', [W.gen.servoCount])}</p>
    <div class="servo-wizard-buttons">
      ${back}
      ${button('write-provisional', t('servoWizardWriteProvisional'), 'modal__button--main')}
    </div>
    ${cliBlock(lines, 'servoWizardCliSaved')}`;
}

// Functions with an end stop near their middle, or that switch at the middle (electronic retracts)
function endStopFunctions(build) {
    return build.spoilers !== SPOILER.NONE || build.gear || isMast(build.drive) || build.free.length > 0;
}

// All safety switches on (the end stop switch only when the build has such a function)
function safetyComplete() {
    const keys = ['prop', 'bench', 'centred', ...(endStopFunctions(W.gen.build) ? ['endstops'] : [])];
    return keys.every((k) => W.safety[k]);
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
    return `<p>${t('servoWizardSafetyIntro')}</p>
    ${selectRow('driveOffset', offsets, t('servoWizardDriveOffset'), t('servoWizardDriveOffsetHelp'), 'data-offset')}
    ${toggleRow('data-safety', 'prop', !!W.safety.prop, t('servoWizardSafetyProp'))}
    ${toggleRow('data-safety', 'bench', !!W.safety.bench, t('servoWizardSafetyBench'), t('servoWizardSafetyBenchHelp'))}
    ${toggleRow('data-safety', 'centred', !!W.safety.centred, t('servoWizardSafetyCentred'), t('servoWizardSafetyCentredHelp'))}
    ${endStopFunctions(W.gen.build) ? toggleRow('data-safety', 'endstops', !!W.safety.endstops, t('servoWizardSafetyEndStops', [W.driveOffset])) : ''}
    <p>${t('servoWizardSafetyOutputs')}</p>
    <p class="servo-wizard-outputs">${out.positions.map((p) => `<span>Servo ${p.servo}: ${esc(p.label)}</span>`).join('')}</p>
    <p class="${W.provisionalSaved ? 'servo-wizard-warning' : 'servo-wizard-note'}">${t(safetyNote(W.provisionalSaved))}</p>
    <div class="servo-wizard-buttons">
      ${button('abort', t('servoWizardAbortRestore'))}
      ${button('start', t('servoWizardStart'), 'modal__button--main', !safetyComplete())}
    </div>
    ${cliBlock(servoLines(drivingServos(FC.SERVO_CONFIG, buildIndexes(), null)), 'servoWizardCliRam')}`;
}

function contentIdentify() {
    const n = W.gen.servoCount;
    const out = servoOutputs(n).positions[W.pos];
    const sel = W.selected && W.gen.surfaces.find((s) => s.id === W.selected);
    const bar = Array.from({ length: n }, (_, p) => {
        const a = W.assignment[p];
        const cls = p === W.pos ? 'is-active' : (a !== undefined ? 'is-done' : '');
        return `<span class="servo-wizard-progress-step ${cls}" data-goto="${p}">${p + 1}</span>`;
    }).join('');
    // The servo the session drives right now, as the CLI would set it (RAM only); none while it swings
    const s = W.session;
    // Directions only once the servo stands off centre (drive after the click)
    const held = !!(s && s.driven !== null && !s.oscillating && s.drivenSign);
    const drivenLine = s && s.snapshot && s.driven !== null && !s.oscillating
        ? servoLines(drivingServos(s.snapshot, [s.driven], { index: s.driven, us: driveTarget(s.snapshot[s.driven], s.offset).us }))
        : [];
    return `
    <p class="servo-wizard-prompt">${t('servoWizardIdentifyPrompt', [W.pos + 1, out ? out.label : '', n])}</p>
    ${isSitl() ? `<p class="servo-wizard-note">${t('servoWizardSitlSimulation')}</p>` : ''}
    <div class="servo-wizard-progress">${bar}</div>
    ${sel ? `<p>${t('servoWizardWhichDirection', [surfaceName(sel)])}</p>
      <div class="servo-wizard-dirs">${directionsFor(sel).map(([v, key]) => `<a class="modal__button modal__button--main${held ? '' : ' is-disabled'}" data-dir="${v}">${t(key)}</a>`).join('')}</div>`
        : `<p class="servo-wizard-hint">${t('servoWizardClickSurface')}</p>`}
    <div class="servo-wizard-buttons">
      ${button('nothing', t('servoWizardNothingMoved'))}
      ${button('again', t('servoWizardAgain'))}
      ${W.pos > 0 ? button('prev', t('servoWizardPrevious')) : ''}
    </div>
    <div class="servo-wizard-buttons">${button('abort', t('servoWizardEmergencyStop'), 'modal__button--warning')}</div>
    ${cliBlock(drivenLine, 'servoWizardCliRam')}`;
}

// Final mixer as "to control" will build it (same inputs), for the CLI preview
function plannedMixer() {
    if (!W.backup) return null;
    const prev = savedEntry();
    const result = prev && prev.result;
    const lc = planLogicConditions(W.build, readLogicConditionsPlain(), result ? { lc: result.lc, roles: result.lcRoles } : null);
    const m = buildMixer(W.gen, W.assignment.slice(0, W.gen.servoCount),
        { servoConfig: { ...W.backup.servoConfig }, previous: result && result.endpoints, conditions: lc.ruleConditions });
    return m.problems.some((p) => p.severity === 'error') ? null : m;
}

function contentReview() {
    const problems = checkAssignment(W.gen.surfaces, W.assignment);
    const errors = problems.filter((p) => p.severity === 'error');
    const byId = Object.fromEntries(W.gen.surfaces.map((s) => [s.id, s]));
    const out = servoOutputs(W.gen.servoCount).positions;
    const rows = W.assignment.map((a, p) => {
        const s = a && byId[a.surface];
        // the direction the user saw; the servo rate follows the direction above middle
        const dir = s ? t(directionsFor(s).find((d) => d[0] === a.seen)[1]) : '–';
        return `<tr><td>${p + 1}</td><td>${esc(out[p].label)}</td><td>${s ? esc(surfaceName(s)) : t('servoWizardNothingMoved')}</td><td>${dir}</td><td>${s ? t(a.measured > 0 ? 'servoWizardNormal' : 'servoWizardReversed') : ''}</td></tr>`;
    }).join('');
    const names = (p) => esc(p.surface ? surfaceName(byId[p.surface] || { role: 'free', name: p.surface }) : `#${p.position + 1}`);
    const planned = errors.length ? null : plannedMixer();
    return `
    <table class="servo-wizard-table"><tr><th>Servo</th><th>${t('servoWizardOutput')}</th><th>${t('servoWizardSurface')}</th><th>${t('servoWizardMoved')}</th><th>${t('servoWizardServoRate')}</th></tr>${rows}</table>
    ${errors.length ? `<p class="servo-wizard-error">${t('servoWizardReviewBlocked')}</p><ul>${errors.map((p) => `<li>${t('servoWizardProblem_' + p.code, [names(p)])}</li>`).join('')}</ul>`
        : `<p class="servo-wizard-ok">${t('servoWizardReviewOk')}</p>`}
    <div class="servo-wizard-buttons">
      ${button('redo', t('servoWizardRedo'))}
      ${button('abort', t('servoWizardAbortRestore'), 'modal__button--warning')}
      ${button('to-control', t('servoWizardToControl'), 'modal__button--main', errors.length > 0)}
    </div>
    ${planned ? cliBlock([...smixLines(planned.rules), ...servoLines(planned.servos)], 'servoWizardCliPlanned') : ''}`;
}

function contentControl() {
    const checks = controlChecks(W.gen);
    const allOk = checks.every((c) => W.checks[c.id]);
    const motors = W.motorPlan && W.motorPlan.write ? mmixLines(motorPlanWrites(W.motorPlan)) : [];
    const lines = W.mixer ? [...mixerSetLines(presetFor(W.build), WIZARD_HAS_FLAPS), ...motors, ...smixLines(W.mixer.rules),
        ...servoLines(W.mixer.servos), ...logicLines(W.lc ? [...W.lc.conditions, ...W.lc.clears] : [])] : [];
    return `
    <p>${t('servoWizardControlIntro', [W.driveOffset])}</p>
    <p class="servo-wizard-hint">${t('servoWizardModelHintControl')}</p>
    ${isTwin(W.gen.build.drive) ? `<p class="servo-wizard-warning note note_spacer">${t('servoWizardControlTwin')}</p>` : ''}
    <div class="servo-wizard-checks">
      ${checks.map((c) => `<div class="servo-wizard-row"><a class="modal__button ${W.ctrl === c.id && W.pose && W.pose.posed ? 'modal__button--main' : ''}" data-check="${c.id}">${t('servoWizardCheck_' + c.id)}</a>
        <label>${t('servoWizardCorrect')} <input type="checkbox" data-ok="${c.id}" ${W.checks[c.id] ? 'checked' : ''}></label></div>`).join('')}
    </div>
    ${W.lc && W.lc.conditions.length && W.gen.build.motorLock ? `<p class="servo-wizard-note">${t('servoWizardControlMotorLock')}</p>` : ''}
    <p class="servo-wizard-note">${t(W.pose && W.pose.posed ? 'servoWizardPoseHeld' : 'servoWizardPoseReleased')}</p>
    <div class="servo-wizard-buttons">
      ${button('release', t('servoWizardPoseRelease'), '', !(W.pose && W.pose.posed))}
      ${button('redo', t('servoWizardRedo'))}
      ${button('abort', t('servoWizardAbortRestore'), 'modal__button--warning')}
      ${button('to-apply', t('servoWizardNext'), 'modal__button--main', !allOk)}
    </div>
    ${cliBlock(lines, 'servoWizardCliRam')}`;
}

function contentApply() {
    const lcCount = W.lc ? W.lc.conditions.length : 0;
    const cleared = W.lc ? W.lc.clears.map((c) => c.index) : [];
    return `
    <p>${t('servoWizardApplySummary', [W.gen.servoCount, W.mixer.rules.length, lcCount])}</p>
    ${lcCount ? `<p class="servo-wizard-note">${t('servoWizardApplyLogic', [W.lc.conditions.map((c) => c.index).join(', ')])}</p>` : ''}
    ${cleared.length ? `<p class="servo-wizard-note">${t('servoWizardApplyLogicCleared', [cleared.join(', ')])}</p>` : ''}
    ${W.motorSlots > 0 ? `<p class="servo-wizard-note">${t('servoWizardApplyMotors', [motorPlanFor(W.build).rules.length])}</p>` : ''}
    ${isTwin(W.gen.build.drive) ? `<p class="servo-wizard-warning note note_spacer">${t('servoWizardControlTwin')}</p>` : ''}
    <p class="servo-wizard-note">${t('servoWizardApplyNote')}${W.gen.build.butterfly ? ` ${t('servoWizardApplyNoteButterfly')}` : ''}</p>
    <div class="servo-wizard-buttons">
      ${button('abort', t('servoWizardAbortRestore'), 'modal__button--warning')}
      ${button('apply', t('servoWizardApply'), 'modal__button--main')}
    </div>
    ${cliBlock([...mixerSetLines(presetFor(W.build), WIZARD_HAS_FLAPS), 'save'], 'servoWizardCliSaved')}`;
}

function contentInterrupted() {
    return `<p>${t('servoWizardInterrupted')}</p>
    <div class="servo-wizard-buttons">
      ${button('abort', t('servoWizardAbortRestore'), 'modal__button--warning')}
      ${button('resume', t('servoWizardResume'), 'modal__button--main')}
    </div>`;
}

const ACTIVE_CONTENT = {
    build: contentBuild,
    reboot: contentReboot,
    safety: contentSafety,
    identify: contentIdentify,
    review: contentReview,
    control: contentControl,
    apply: contentApply,
};

// One line for a finished box
function summary(step) {
    switch (step) {
        case 'build': return t('servoWizardSummaryBuild', [W.gen.servoCount, W.gen.ruleCount]);
        case 'safety': return t(W.provisionalSaved ? 'servoWizardSummarySafetyProvisional' : 'servoWizardSummarySafety');
        case 'identify': return t('servoWizardSummaryIdentify', [W.assignment.filter(Boolean).length, W.gen.servoCount]);
        case 'review': return t('servoWizardReviewOk');
        case 'control': {
            const checks = controlChecks(W.gen);
            return t('servoWizardSummaryControl', [checks.filter((c) => W.checks[c.id]).length, checks.length]);
        }
        default: return '';
    }
}

function box(step, body, title) {
    const head = title !== undefined ? title
        : `${step.number}. ${t('servoWizardPage_' + step.id)}${step.state === 'done' ? ' <span class="servo-wizard-box-mark">✓</span>' : ''}`;
    return `<div class="servo-wizard-box config-section gui_box grey is-${step.state}" data-step="${step.id}">
      <div class="gui_box_titlebar"><div class="spacer_box_title">${head}</div></div>
      <div class="spacer_box">${body}</div>
    </div>`;
}

const errorHtml = () => (W.error ? `<p class="servo-wizard-error">${esc(W.error)}</p>` : '');

function leaveState() {
    return { busy: W.busy, applied: W.applied, sessionActive: !!(W.session && W.session.active), ramDirty: W.ramDirty };
}

/* ---------------- page ---------------- */

function render() {
    const $view = $('#servo-wizard-view');
    if (!W.shown || !$view.length) return;
    if (W.page === 'build' && !W.loading) W.gen = generateForFc(W.build);
    const $boxes = $view.find('.servo-wizard-boxes');
    $view.toggleClass('is-working', W.working || W.leaving);
    $view.find('[data-action="leave"]').toggleClass('is-disabled', W.busy || W.leaving);
    if (W.loading || !W.gen) {
        $boxes.html(`${errorHtml()}<p class="servo-wizard-note">${t('servoWizardLoading')}</p>`);
        return;
    }
    let html = '';
    if (W.leaving) {
        html += `<p class="servo-wizard-status note note_spacer">${t('servoWizardLeaving')}</p>`;
    } else if (leavePlan(leaveState()).hold && !W.working) {
        html += `<p class="servo-wizard-status note note_spacer">${t('servoWizardLockNote')}</p>`;
    }
    if (W.page === 'interrupted') {
        html += `<div class="servo-wizard-box gui_box grey is-active"><div class="spacer_box">${errorHtml()}${contentInterrupted()}</div></div>`;
    }
    html += stepStates(W.page).map((s) => {
        if (s.state === 'active' && W.page === 'build') return contentBuild(s);
        if (s.state === 'active') return box(s, errorHtml() + ACTIVE_CONTENT[W.page]());
        if (s.state === 'done') return box(s, `<p class="servo-wizard-summary">${summary(s.id)}</p>`);
        return box(s, `<p class="servo-wizard-note">${t('servoWizardStepInfo_' + s.id)}</p>`);
    }).join('');
    disposeTips();
    $boxes.html(html);
    GUI.switchery();
    // Tooltips of the help icons, as GUI.content_ready gives the static ones (js/gui.js)
    W.tips = new jBox('Tooltip', { attach: $boxes.find('.cf_tip'), delayOpen: 100, delayClose: 100,
        position: { x: 'right', y: 'center' }, outside: 'x' });
    updateModel();
    // A surface is clicked but the servo still swings (the click came while another action
    // ran): stop it now
    if (W.page === 'identify' && W.selected && W.session && W.session.oscillating && !W.busy && !W.working && !W.queued) {
        userAction(() => W.session.drive(W.pos));
    }
}

// What the model shows on the current page
function modelState() {
    const surfaces = W.gen.surfaces;
    const labels = surfaceLabels(surfaces, W.assignment.slice(0, W.gen.servoCount), FIRST_SERVO);
    const plain = { labels: surfaceLabels(surfaces, []), marked: [], deflections: {}, pick: false };
    switch (W.page) {
        case 'identify':
            // the chosen surface: pulsing mark and the number of the servo being identified; a
            // direction button under the mouse moves it that way and it stays there (preview)
            if (W.selected && W.selected in labels) labels[W.selected] = String(FIRST_SERVO + W.pos);
            const deflections = {};
            // SITL: the surface the driven servo would move on an airplane wired in build order,
            // as the servo does: swinging while searching, off centre once a surface is clicked
            const sim = simulatedSurface();
            if (sim) deflections[sim] = SIM_DEFLECTION * (W.session.drivenSign || 1);
            return { labels, marked: W.selected ? [W.selected] : [], deflections, animate: true,
                oscillate: sim && W.session.oscillating ? [sim] : [], pick: true };
        case 'review': {
            const errors = checkAssignment(surfaces, W.assignment).filter((p) => p.severity === 'error');
            return { labels, marked: problemSurfaces(errors), markColor: MARK_PROBLEM, deflections: {}, pick: false };
        }
        case 'control': {
            // the surfaces of the check move to their full deflection and stay, with an arrow each
            const cur = controlChecks(W.gen).find((c) => c.id === W.ctrl);
            return { labels, marked: [], deflections: cur ? checkDeflections(surfaces, cur.expected, SHOW_DEFLECTION) : {},
                animate: true, arrows: true, pick: false };
        }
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
    return s ? s.id : null;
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
        W.viewer.show(W.build, st);
        // Control: lower and from behind, so up / down and left / right movements and their arrows show
        W.viewer.setDefaultDirection(W.page === 'control' ? CHECK_VIEW : null);
        return;
    }
    // No WebGL: the top view avatar, clickable while identifying
    const identify = W.page === 'identify';
    $view.find('.servo-wizard-stage').toggleClass('is-clickable', st.pick).html(avatar((s) => ({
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
        W.viewer = stage ? createServoWizardViewer(stage, { onPick: pickSurface }) : null;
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

function disposeTips() {
    if (W.tips) W.tips.destroy();
    W.tips = null;
}

// Back to the mixer view (UI only; undoRun() or the actions have dealt with the FC)
function hideView() {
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

// Event handlers on the view, bound once per mixer tab load (the boxes are re-rendered)
function bindView() {
    const $view = $('#servo-wizard-view');
    $view.off('.servoWizard');
    $view.on('change.servoWizard', '[data-field]', function () {
        const f = $(this).data('field');
        const b = W.build;
        if (f === 'free') {
            const names = $(this).val().split(',').map((s) => s.trim()).filter(Boolean);
            b.free = names.map((name, i) => ({ name, channel: (b.free[i] || {}).channel }));
        } else if (f === 'gimbalAxes') {
            const v = $(this).val();
            b.gimbal = v === GIMBAL_SOURCE.GOGGLES ? { ...b.gimbal, axes: 0, source: GIMBAL_SOURCE.GOGGLES } : { ...b.gimbal, axes: +v };
        } else if (f === 'gimbalSource') {
            b.gimbal = { ...b.gimbal, source: $(this).val() };
        } else if (this.type === 'checkbox') {
            b[f] = this.checked;
        } else if (f === 'ailerons' && $(this).val() === 'single') {
            b.singleAileron = true;
            b.ailerons = 1;
        } else if (['ailerons', 'flaps'].includes(f)) {
            if (f === 'ailerons') b.singleAileron = false;
            b[f] = +$(this).val();
            if (f === 'flaps' && b.flaps > 0) { b.butterfly = true; b.camberFlaps = true; b.fullSpanAilerons = true; }
        } else {
            b[f] = $(this).val();
        }
        W.build = normalizeBuild(b);
        render();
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
            W.assignment[W.pos] = { surface: W.selected, seen, measured: W.session.measured(seen) };
            await nextPosition();
        });
    });
    $view.on('click.servoWizard', '[data-goto]', function () {
        const p = +$(this).data('goto');
        userAction(() => gotoPosition(p));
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
            const next = controlChecks(W.gen).find((c) => !W.checks[c.id]);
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
        const action = ACTIONS[$(this).data('action')];
        if (action) userAction(action);
    });
}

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
        console.error('servo wizard', e);
        W.error = t('servoWizardErrorGeneric', [e && e.message ? e.message : String(e)]);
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
    await mspCall(MSPCodes.MSP2_COMMON_MOTOR_MIXER);
    W.otherMotorRules = usedMotorRules(FC.MOTOR_RULES.getInactive().map(plainMotorRule));
    await mspCall(MSPCodes.MSP2_INAV_SERVO_CONFIG);
    await loadLogicConditions();
    // Flushes the firmware's output assignment too (MSPHelper.js:1546), so it is read again.
    // Older firmware may not answer; then the prediction is used.
    await mspCall(MSPCodes.MSPV2_INAV_OUTPUT_MAPPING_EXT2);
    try {
        await mspCall(MSPCodes.MSP2_INAV_OUTPUT_ASSIGNMENT);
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
    // Mode ranges, to warn about option channels that also switch a mode (S7)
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
        W.modeRanges = [];
    }
}

function currentFcPlain() {
    return {
        mixer: { ...FC.MIXER_CONFIG },
        servoRules: readServoRulesPlain(),
        servoConfig: FC.SERVO_CONFIG.map((c) => ({ ...c })),
        logicConditions: readLogicConditionsPlain(),
        motorRules: readMotorRulesPlain(),
    };
}

async function beginSession() {
    W.session = new ServoWizardSession(fcIo, { count: W.gen.servoCount, offset: W.driveOffset });
    try {
        await W.session.begin();
    } catch (e) {
        if (e.message === 'ARMED') throw new Error(t('servoWizardArmed'));
        if (e.message === 'LEFTOVER') throw new Error(t('servoWizardProblem_LEFTOVER'));
        throw e;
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
function rebootFc() {
    if (W.leaving) {
        GUI.log(t('servoWizardRebootPending'));
        return;
    }
    if (W.working) {
        W.rebootDue = true;
        return;
    }
    W.ctx.reboot();
}

const ACTIONS = {
    'build-next': async () => {
        const problems = preflightProblems();
        if (problems.length) throw new Error(problemText(problems[0]));
        saveBuild(W.build);
        W.backup = makeBackup(currentFcPlain());
        const saved = readServoRulesPlain();
        W.motorPlan = motorPlanFor(W.build);
        // Servo outputs, the FLAPERON mode (hasFlaps) and the motor outputs only change at boot:
        // MSP2_INAV_SET_MIXER writes mixerConfig, but the state flags read currentMixerConfig,
        // copied at boot (fc_msp.c:3732-3744, mixer.c:206-209, mixer_profile.c:130); the motor
        // count is computed once at boot (mixer.c:125-146).
        const reboot = provisionalNeeded({ rules: saved, count: W.gen.servoCount, otherRules: W.otherRules,
            flapsNow: FC.MIXER_CONFIG.hasFlaps, flapsAfter: WIZARD_HAS_FLAPS,
            motorsNow: motorOutputCount(readMotorRulesPlain(), W.otherMotorRules), motorsAfter: W.motorPlan.outputs });
        if (reboot) {
            W.page = 'reboot';
        } else {
            saveRun('safety');
            W.page = 'safety';
        }
    },
    'back-build': async () => { W.page = 'build'; },
    'write-provisional': async () => {
        W.provisionalSaved = true;
        // The build's motor rules are saved with the provisional mixer, so identification
        // runs on the final outputs. The slots go into the run record before they are written.
        const plan = motorPlanFor(W.build);
        if (plan.write) W.motorSlots = Math.max(W.motorSlots, plan.slots);
        saveRun('safety');
        W.ramDirty = true;
        try {
            setMixerConfigForBuild();
            putServoRules(provisionalMixer(W.gen.servoCount));
            await saveMixerConfig();
            if (plan.write) await writeMotorRules(motorPlanWrites(plan));
            await sendServoRules();
            await saveToEeprom();
            // Marks the boot that must follow: "continue" checks the on time against it
            W.provisionalBoot = { uptime: await readUptime(), at: Date.now() };
            saveRun('safety');
        } catch (e) {
            // Nothing half written may stay in RAM (and become the next backup). Whether the
            // EEPROM was written is unknown, so the run stays marked as saved.
            await restoreBackupToFc().catch(() => {});
            throw e;
        }
        W.ramDirty = false; // RAM equals the saved provisional mixer, the reboot follows
        rebootFc();
    },
    start: async () => {
        await beginSession();
        saveRun('identify');
        W.assignment = [];
        W.selected = null;
        W.page = 'identify';
        startWatchdog();
        await gotoPosition(0, true);
    },
    nothing: async () => { W.assignment[W.pos] = null; await nextPosition(); },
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
    redo: async () => {
        await releasePose();
        W.pose = null;
        W.assignment = [];
        W.checks = {};
        if (!W.session || !W.session.active) {
            await beginSession();
            startWatchdog();
        }
        W.page = 'identify';
        await gotoPosition(0, true);
    },
    'to-control': async () => {
        // Back to the saved servo config first, then the final mixer in RAM
        stopWatchdog();
        const identical = await W.session.restore();
        if (!identical) throw new Error(t('servoWizardRestoreMismatch', [t('servoWizardPart_servoConfig')]));
        // Endpoints from the config before the run: after "identify again" on the control
        // page the FC holds the wizard's own endpoints of this run.
        const cfgByIndex = { ...W.backup.servoConfig };
        const prev = savedEntry();
        const result = prev && prev.result;
        // Logic conditions first: rules of the camber middle carry their slot as condition
        W.lc = planLogicConditions(W.build, readLogicConditionsPlain(), result ? { lc: result.lc, roles: result.lcRoles } : null);
        if (W.lc.problems.length) throw new Error(problemText(W.lc.problems[0]));
        W.mixer = buildMixer(W.gen, W.assignment.slice(0, W.gen.servoCount),
            { servoConfig: cfgByIndex, previous: result && result.endpoints, conditions: W.lc.ruleConditions });
        // Slots go into the run record before they are written (restored on resume and abort)
        const slots = [...W.lc.conditions, ...W.lc.clears].map((c) => c.index);
        W.lcTouched = [...new Set([...W.lcTouched, ...slots])];
        // Motor rules: normally already as planned (saved with the provisional mixer); if not,
        // they are written now. The count cannot change here: that took the reboot page.
        W.motorPlan = motorPlanFor(W.build);
        if (W.motorPlan.write) W.motorSlots = Math.max(W.motorSlots, W.motorPlan.slots);
        saveRun('control');
        await writeFinalToRam();
        W.checks = {};
        W.page = 'control';
        // the servos show the first check right away, as the model does (no radio needed)
        W.pose = new ControlPose(fcIo, W.mixer.servos, { offset: W.driveOffset });
        startWatchdog();
        const first = controlChecks(W.gen)[0];
        W.ctrl = first ? first.id : null;
        if (first) await showCheck(first.id);
    },
    release: async () => { await releasePose(); },
    'to-apply': async () => {
        await releasePose();
        W.page = 'apply';
    },
    apply: async () => {
        // the final servo config, never a pose, goes to the EEPROM: release (throws while a
        // servo could not be released), then the final configs once more over whatever is in RAM
        await releasePose();
        stopWatchdog();
        for (const sv of W.mixer.servos) {
            await fcIo.writeServoConfig(sv.index, { ...FC.SERVO_CONFIG[sv.index], min: sv.min, max: sv.max, middle: sv.middle, rate: sv.rate });
        }
        setMixerConfigForBuild();
        await saveMixerConfig();
        // the checked mixer is saved first; from here on the run is applied, never undone
        await saveToEeprom();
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
        const checked = controlChecks(W.gen).filter((c) => W.checks[c.id]).map((c) => c.id);
        // logic conditions: all of the wizard (lc), the role indexes the Modes tab writes the
        // triggers into (lcRoles) and the condition of each role's rules (lcRules, helpers where
        // butterfly comes before camber)
        saveBuild(W.build, { labels, servos, rules: W.mixer.rules.map((r) => [r.target, r.input, r.rate]), lc: W.lc.all,
            lcRoles: W.lc.roles, lcRules: W.lc.ruleConditions,
            endpoints: endpointMemory(W.mixer.servos), radio: { channels: radioChannelPlan(W.build), checked } });
        clearRun();
        W.provisionalSaved = false;
        // Then the flight values of a tail or a flying wing with the preset (only untuned ones,
        // js/fixedWingTuning.js), in all three control profiles. Every profile switch writes the
        // EEPROM (fc_msp.c:2236-2238, config.c setConfigProfileAndWriteEEPROM), so it runs
        // without the MANUAL slot and with nothing held (manualMode.without); the status poll
        // pauses meanwhile, else it would see the temporary profile and reload the tab. A
        // failure only logs: the mixer stays applied.
        const airframe = presetAirframe(presetFor(W.build));
        const kind = fixedWingKind(airframe && airframe.tail);
        try {
            await applyTuning(kind);
        } catch (e) {
            console.error('servo wizard', e);
            GUI.log(t('fixedWingTuningFailed', [e && e.message ? e.message : String(e)]));
        }
        rebootFc();
    },
    abort: async () => { await abortAndRestore(); },
    resume: async () => { W.page = await continueTarget(); },
    // Back to the mixer: undo what the run holds in RAM first; on an error the page stays
    leave: async () => {
        await undoRun();
        hideView();
    },
};

// Flight values of the preset in all control profiles, then saved (apply, after the mixer)
function applyTuning(kind) {
    return manualMode.without(async () => {
        // fresh status: armed flag and the active control profile (MSPV2_INAV_STATUS)
        if (await fcIo.isArmed()) throw new Error(t('servoWizardArmed'));
        const currentProfile = FC.CONFIG.profile;
        const paused = interval.pause('global_data_refresh');
        let tuning;
        try {
            tuning = await applyFixedWingTuning({
                getSetting: (n) => servoWizard.fc.getSetting(n).then((value) => ({ value })),
                setSetting: (n, v) => mspHelper.setSetting(n, v),
                selectProfile: (i) => mspCall(MSPCodes.MSP_SELECT_SETTING, [i]).then(() => true),
                currentProfile,
            }, kind);
        } finally {
            if (paused) interval.resume('global_data_refresh');
        }
        const profileName = (i) => t('sensorProfile' + (i + 1));
        if (tuning.length) GUI.log(t('fixedWingTuningApplied', [t('fixedWingKind_' + kind), formatTuningChanges(tuning, profileName)]));
        if (tuning.rejected.length) GUI.log(t('fixedWingTuningRejected', [formatTuningChanges(tuning.rejected, profileName)]));
        await mspCall(MSPCodes.MSP_EEPROM_WRITE);
    });
}

async function writeLogicConditionSlots(conditions) {
    for (const c of conditions) {
        await mspCall(MSPCodes.MSP2_INAV_SET_LOGIC_CONDITIONS, logicConditionPayload(c));
    }
}

// Check page: the servos stand where the final mixer moves them for check `id` (ControlPose)
async function showCheck(id) {
    W.ctrl = id;
    const check = controlChecks(W.gen).find((c) => c.id === id);
    if (!W.pose || !check) return;
    try {
        await W.pose.show(W.mixer, check.inputs);
    } catch (e) {
        if (e.message === 'ARMED') throw new Error(t('servoWizardPoseArmed'));
        throw e;
    }
}

// Final servo config back: a radio moves the surfaces again
async function releasePose() {
    if (W.pose) await W.pose.release();
}

async function writeFinalToRam() {
    W.ramDirty = true;
    // hasFlaps takes effect after the next boot only (see build-next); set here so the saved value matches
    setMixerConfigForBuild();
    await saveMixerConfig();
    putServoRules(W.mixer.rules);
    W.mixer.servos.forEach((s) => {
        FC.SERVO_CONFIG[s.index] = { ...FC.SERVO_CONFIG[s.index], min: s.min, max: s.max, middle: s.middle, rate: s.rate };
    });
    if (W.motorPlan && W.motorPlan.write) await writeMotorRules(motorPlanWrites(W.motorPlan));
    await sendServoRules();
    for (const s of W.mixer.servos) {
        await fcIo.writeServoConfig(s.index, FC.SERVO_CONFIG[s.index]);
    }
    await writeLogicConditionSlots([...W.lc.conditions, ...W.lc.clears]);
}

const backupSlots = (indexes) => indexes.map((i) => ({ index: i, ...W.backup.logicConditions[i] }));

// Write the backup to RAM, read everything back and compare; throws if anything differs
async function restoreBackupToFc() {
    const b = W.backup;
    if (!b) throw new Error(t('servoWizardNoBackup'));
    Object.assign(FC.MIXER_CONFIG, b.mixer);
    putServoRules(b.servoRules.filter((r) => r.rate !== 0));
    await saveMixerConfig();
    // Motor rules only if the run wrote some; a backup from before motor rules were part
    // of the run has none and is never written back
    const motorsTouched = W.motorSlots > 0 && Array.isArray(b.motorRules);
    if (motorsTouched) await writeMotorRules(motorRestoreWrites(b.motorRules, W.motorSlots));
    await sendServoRules();
    for (let i = 0; i < b.servoConfig.length; i++) {
        await fcIo.writeServoConfig(i, b.servoConfig[i]);
    }
    await writeLogicConditionSlots(backupSlots(W.lcTouched));

    await mspCall(MSPCodes.MSP2_INAV_MIXER);
    await mspCall(MSPCodes.MSP2_INAV_SERVO_MIXER);
    if (motorsTouched) await mspCall(MSPCodes.MSP2_COMMON_MOTOR_MIXER);
    const servoConfig = await fcIo.readServoConfig();
    if (W.lcTouched.length) await loadLogicConditions();
    const readBack = { mixer: FC.MIXER_CONFIG, servoRules: readServoRulesPlain(), servoConfig, logicConditions: readLogicConditionsPlain(),
        motorRules: readMotorRulesPlain() };
    const diff = restoreMismatches(b, readBack, W.lcTouched, W.motorSlots > 0);
    if (diff.length) throw new Error(t('servoWizardRestoreMismatch', [diff.map((d) => t('servoWizardPart_' + d)).join(', ')]));
    W.ramDirty = false;
    // every servo config is the backup's again, read back: no pose stands any more
    W.pose = null;
}

// On any error nothing is saved and the run stays, the user sees the error and can try again
async function abortAndRestore() {
    stopWatchdog();
    if (W.session && W.session.active) await W.session.restore();
    await restoreBackupToFc();
    const reboot = W.provisionalSaved;
    if (reboot) await saveToEeprom();
    clearRun();
    W.provisionalSaved = false;
    W.lcTouched = [];
    W.motorSlots = 0;
    hideView();
    GUI.log(t('servoWizardRestored'));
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
    if (plan.restoreBackup) GUI.log(t('servoWizardClosedRestored'));
    else if (plan.restoreSession) GUI.log(t('servoWizardRamRestored'));
    // Nothing was saved on the FC: no interrupted run to offer next time
    if (!W.provisionalSaved) clearRun();
    else if (!W.applied && W.page !== 'reboot') GUI.log(t('servoWizardProvisionalStillSaved'));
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

async function nextPosition() {
    if (W.pos + 1 < W.gen.servoCount) {
        await gotoPosition(W.pos + 1, true);
    } else {
        await W.session.center();
        W.page = 'review';
    }
    render();
}

function startWatchdog() {
    stopWatchdog();
    W.watchdog = setInterval(async () => {
        if (W.busy) return;
        // check page: a pose freezes the surfaces, released as soon as the FC is armed
        if (W.page === 'control' && W.pose) {
            if (!W.pose.posed) return;
            setBusy(true);
            let state;
            try {
                state = await W.pose.watchdog();
            } catch (e) {
                state = 'failed';
            } finally {
                setBusy(false);
            }
            if (state === 'ok' || state === 'idle') return;
            W.error = t({ released: 'servoWizardPoseArmedReleased', lost: 'servoWizardPoseLost', failed: 'servoWizardWatchdogFailed' }[state]);
            render();
            return;
        }
        if (!W.session || !W.session.active) return;
        setBusy(true);
        let state;
        try {
            state = await W.session.watchdog();
        } catch (e) {
            state = 'failed'; // the restore after a missing status did not get through either
        } finally {
            setBusy(false);
        }
        if (state === 'ok' || state === 'idle') return;
        stopWatchdog();
        const key = { aborted: 'servoWizardArmedAbort', lost: 'servoWizardStatusLost', failed: 'servoWizardWatchdogFailed' }[state];
        W.error = t(key) + (W.provisionalSaved ? ` ${t('servoWizardProvisionalStillSaved')}` : '');
        W.page = 'review';
        render();
    }, 500);
}

function stopWatchdog() {
    if (W.watchdog) clearInterval(W.watchdog);
    W.watchdog = null;
}

// Per-run state; a new run starts from the FC as it is, never from a previous run or FC
function resetRun() {
    Object.assign(W, {
        provisionalSaved: false, backup: null, lc: null, lcTouched: [], motorSlots: 0, motorPlan: null, ramDirty: false, mixer: null,
        assignment: [], checks: {}, session: null, applied: false, provisionalBoot: null, resumed: false, pose: null,
        safety: {},
    });
}

async function open(page) {
    W.error = null;
    W.page = page || 'build';
    if (W.page === 'build') resetRun();
    // The preset picked in the mixer tab (dropdown, also before Save) sets the airframe the
    // build starts with; a build that already gives this preset, or one edited since the
    // preset was last picked, stays (startBuild, js/servoWizardGenerator.js)
    const preset = Number(FC.MIXER_CONFIG.appliedMixerPreset);
    if (!W.build || W.buildFc !== fcKey()) {
        W.build = W.page === 'build' ? startBuild(loadSavedBuild(), preset) : normalizeBuild(loadSavedBuild() || {});
        W.buildFc = fcKey();
    } else if (W.page === 'build' && W.buildPreset !== preset) {
        W.build = startBuild(W.build, preset, loadSavedBuild());
    }
    W.buildPreset = preset;
    W.applied = false;
    W.gen = null;
    showView();
    await guarded(async () => {
        W.loading = true;
        try {
            // leftovers of an interrupted session first, so no held config becomes the backup
            if (!(await W.recovery)) throw new Error(t('servoWizardRecoveryFailed', [recoveryError]));
            await loadState();
            W.gen = generateForFc(W.build);
        } finally {
            W.loading = false;
        }
    });
}

// Throws Wizard save failed: rules and servo configs as the page loaded them, back to RAM
async function restoreDeflectionBackup(backup, indexes) {
    try {
        putServoRules(backup.rules.filter((r) => r.rate !== 0));
        await sendServoRules();
        for (const i of indexes) {
            if (backup.servoConfig[i]) await fcIo.writeServoConfig(i, backup.servoConfig[i]);
        }
        await mspCall(MSPCodes.MSP2_INAV_SERVO_MIXER);
        await fcIo.readServoConfig();
        GUI.log(t('servoDeflectionsRestored'));
    } catch (e) {
        console.error('throws wizard', e);
        GUI.log(t('servoDeflectionsRestoreFailed', [e && e.message ? e.message : String(e)]));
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
            const run = store.get(STORE_RUN, null);
            const rules = readServoRulesPlain();
            const forThisFc = run && run.fc === fcKey();
            const servoConfig = forThisFc ? await fcIo.readServoConfig() : [];
            const plan = resumePlan({ run, fcKey: fcKey(), rules, servoConfig });
            if (plan.warnProvisional) GUI.log(t('servoWizardProvisionalNoBackup'));
            if (!plan.page) return;
            resetRun();
            W.backup = run.backup;
            W.lcTouched = plan.restoreLogicConditions;
            // Motor rule slots the run wrote (saved with the provisional mixer or in RAM):
            // "abort" writes the backup's back and compares, "continue" plans them anew
            W.motorSlots = plan.motorSlots;
            if (plan.restoreServoConfig) {
                // FC still powered since the interruption: the driving state out first (RAM only)
                for (let i = 0; i < run.backup.servoConfig.length; i++) {
                    await fcIo.writeServoConfig(i, run.backup.servoConfig[i]);
                }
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
            W.resumed = true;
            // Straight to the safety page only after the boot with the provisional mixer
            const page = plan.page === 'safety' ? await continueTarget() : plan.page;
            // The final mixer may still be in RAM (control page). After an interruption the
            // mixer in RAM is not known either (connection lost while it was written), so
            // leaving restores the backup there too.
            W.ramDirty = run.phase === 'control' || (plan.page === 'interrupted' && !!W.backup);
            open(page).catch(logError);
        } catch (e) {
            console.error('servo wizard', e);
            GUI.log(t('servoWizardErrorGeneric', [e && e.message ? e.message : String(e)]));
        }
    },

    // The wizard build for the mixer tab's 3D preview while the FC still has exactly the
    // rules the wizard wrote: { build, labels } or null (js/servoWizardUi.js wizardPreview)
    previewBuild() {
        return wizardPreview({ entry: savedEntry(), appliedPreset: FC.MIXER_CONFIG.appliedMixerPreset,
            rules: FC.SERVO_RULES.get(), presetFor });
    },

    /*
     * For the radio wizard (Modes tab): the RC channels the servo mixer on the FC uses.
     *   { channels, checked, rcChannels }
     *   channels:   radioChannelPlan of the wizard build (function, control, high side per
     *               channel), only while the FC has exactly the rules the wizard wrote, else null
     *   checked:    the checks confirmed on the check page of that run
     *   rcChannels: channel numbers the FC's servo rules read, always (also for a mixer the
     *               wizard did not write); needs FC.SERVO_RULES loaded
     */
    radioPlan() {
        const preview = this.previewBuild();
        const entry = savedEntry();
        const radio = preview && entry && entry.result && entry.result.radio;
        return {
            channels: preview ? (radio ? radio.channels : radioChannelPlan(preview.build)) : null,
            checked: radio ? radio.checked : [],
            // with the channel the rule conditions test (camber switch); logic conditions as loaded
            rcChannels: rcChannelsInRules(FC.SERVO_RULES.get().map((r) => ({ input: r.getInput(), rate: r.getRate(), condition: r.getConditionId() })),
                readLogicConditionsPlain()),
        };
    },

    /*
     * For the Throws Wizard (tabs/servoDeflections.js): the wizard build on the FC, the
     * servo of each surface and the reference middles of servos whose middle it moved; null
     * unless the FC has exactly the rules the servo wizard (or the Throws Wizard) wrote last.
     */
    deflectionSource() {
        const preview = this.previewBuild();
        const entry = savedEntry();
        if (!preview || !entry.result.servos) return null;
        return { build: preview.build, labels: preview.labels, servos: { ...entry.result.servos },
            ref: { ...(entry.result.deflectionRef || {}) }, ruleConditions: { ...(entry.result.lcRules || {}) },
            roles: { ...(entry.result.lcRoles || {}) } };
    },

    surfaceName,

    // FC access of the deflections page: the same MSP calls with timeouts as the wizard's
    fc: {
        manual: (on) => manualMode.want('deflections', on),
        // rejects if leftovers of an interrupted session could not be undone
        async recovered() {
            if (!(await W.recovery)) throw new Error(t('servoWizardRecoveryFailed', [recoveryError]));
        },
        readServoConfig: () => fcIo.readServoConfig(),
        // servo outputs as the FC mixes them now, by servo index (MSP_SERVO, fc_msp.c:624-625)
        async readServoOutputs() {
            await mspCall(MSPCodes.MSP_SERVO);
            return (FC.SERVO_DATA || []).slice();
        },
        // recovery record of a held servo: before its first held write, cleared once released
        noteHold: (index, orig) => updateRecovery((r) => (r.servos[index] ? r : { ...r, servos: { ...r.servos, [index]: orig } })),
        clearHold: (index) => updateRecovery((r) => {
            const servos = { ...r.servos };
            delete servos[index];
            return { ...r, servos };
        }),
        writeServoConfig: (index, cfg) => fcIo.writeServoConfig(index, cfg),
        isArmed: () => fcIo.isArmed(),
        async loadMixer() {
            await mspCall(MSPCodes.MSP2_INAV_SERVO_MIXER);
            await loadLogicConditions();
            return { rules: readServoRulesPlain(), logicConditions: readLogicConditionsPlain() };
        },
        async getSetting(name) {
            const r = await withTimeout(mspHelper.getSetting(name), MSP_TIMEOUT_MS, name);
            return r ? r.value : undefined;
        },
    },

    /*
     * Write a deflection plan (js/servoDeflections.js planDeflections): servo rules and the
     * servo configs of its servos to RAM, read back and compare, then save to EEPROM.
     * The stored wizard result follows (rules, reference middles), so the build stays recognised.
     * Throws on any difference or a missing answer; nothing is saved then, and the backup
     * { rules, servoConfig: { index: config } } (the FC as the page loaded it) is written back,
     * so no half written rule list stays in RAM for the next save anywhere.
     */
    async writeDeflections(plan, ref, backup) {
        try {
            putServoRules(plan.rules);
            await sendServoRules();
            for (const sv of plan.servos) {
                const cur = FC.SERVO_CONFIG[sv.index];
                await fcIo.writeServoConfig(sv.index, { ...cur, min: sv.min, max: sv.max, middle: sv.middle, rate: sv.rate });
            }
            await mspCall(MSPCodes.MSP2_INAV_SERVO_MIXER);
            const back = await fcIo.readServoConfig();
            const rulesOk = JSON.stringify(usedRules(readServoRulesPlain()).map((r) => [r.target, r.input, r.rate, r.condition]))
                === JSON.stringify(usedRules(plan.rules).map((r) => [r.target, r.input, r.rate, r.condition]));
            const cfgOk = plan.servos.every((sv) => ['min', 'max', 'middle', 'rate'].every((k) => back[sv.index][k] === sv[k]));
            if (!rulesOk || !cfgOk) throw new Error(t('servoWizardRestoreMismatch', [t(rulesOk ? 'servoWizardPart_servoConfig' : 'servoWizardPart_servoRules')]));
            await saveToEeprom();
        } catch (e) {
            if (backup) await restoreDeflectionBackup(backup, plan.servos.map((sv) => sv.index));
            throw e;
        }
        const entry = savedEntry();
        saveBuild(entry.build, { ...entry.result, rules: usedRules(plan.rules).map((r) => [r.target, r.input, r.rate]),
            deflectionRef: ref || {} });
    },

    // The disconnect waits for cleanup() while the FC holds the wizard's RAM state (js/serial_backend.js)
    // Also while the recovery record holds a slot or servo: the FC may have it even if its
    // answer was lost (js/configurator_main.js keeps the profile selects disabled meanwhile)
    holdsConnection() {
        return !!GUI.connected_to && (leavePlan(leaveState()).hold || !!manualMode.slot
            || recordedSlot() !== null || recordedServos().length > 0);
    },

    /*
     * Tab change, disconnect, reboot. Called after GUI.tab_switch_cleanup has dropped
     * all queued MSP requests; new ones still go out. If the run holds RAM state, it is
     * restored and read back before callback, and GUI.connect_lock keeps tab clicks and
     * the connect button away meanwhile (configurator_main.js, serial_backend.js).
     */
    cleanup(callback) {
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
                    await undoRun();
                } finally {
                    setBusy(false);
                }
            },
            onError: (e) => {
                console.error('servo wizard', e);
                GUI.log(t('servoWizardCloseRestoreFailed', [e && e.message ? e.message : String(e)]));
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

// For the connect flow: an interrupted run for this FC is waiting (S2). The FC may still
// have the wizard's RAM state, so the mixer tab opens first and resumes it.
export function servoWizardRunPending() {
    const run = store.get(STORE_RUN, null);
    return !!run && run.fc === fcKey();
}

export default servoWizard;
