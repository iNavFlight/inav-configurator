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
import i18n from './../js/localization';
import store from './../js/store';
import ServoMixRule from './../js/servoMixRule';
import BitHelper from './../js/bitHelper';
import { PLATFORM } from './../js/model';
import {
    generate, buildMixer, checkAssignment, controlChecks, provisionalMixer, planMotorLock, endpointMemory,
    normalizeBuild, DIFFERENTIAL, TAIL, isFlyingWing, SPOILER, DRIVE, GIMBAL_SOURCE, SW_LIMITS,
    presetFor, startBuild, planMotorRules, usedMotorRules, motorOutputCount,
} from './../js/servoWizardGenerator';
import { renderAvatar } from './../js/servoWizardAvatar';
import {
    ServoWizardSession, makeBackup, resumePlan, preflight, restoreMismatches,
    mspResult, safetyNote, driveTarget, isProvisionalMixer, bootedSince, continuePage,
    provisionalNeeded, motorRestoreWrites, motorRulePayload,
} from './../js/servoWizardSession';
import {
    stepStates, smixLines, servoLines, logicLines, mixerSetLines, drivingServos, surfaceLabels,
    checkDeflections, problemSurfaces, leavePlan, leaveSequence, wizardPreview, mmixLines, directionsFor,
} from './../js/servoWizardUi';
import { createServoWizardViewer } from './../js/servoWizardViewer';

// Mixer preset recorded on the FC (presetFor, js/servoWizardGenerator.js). It only selects
// image and 3D model; the wizard writes its own rules.
const STORE_RUN = 'servoWizardRun';
const STORE_BUILDS = 'servoWizardBuilds';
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
const MARK_PROBLEM = 0xff2a2a;       // review: surfaces with a problem
const CHECK_VIEW = [0.45, 0.42, 1.35]; // camera direction of the control page (model frame, +Z aft)
const FIRST_SERVO = 1;               // as ServoWizardSession and buildMixer default
// On time of the FC in seconds as first value (inav msp_protocol_v2_inav.h:92, fc_msp.c:1004-1006);
// not in js/msp/MSPCodes.js, MSPHelper only logs it as unknown and hands the data on
const MSP2_INAV_MISC2 = 0x203A;

const W = {
    ctx: null,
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
    busy: false,         // an action or the watchdog talks to the FC
    working: false,      // an action the user started is running (buttons disabled)
    queued: false,       // a click waits for the watchdog's status read (userAction)
    error: null,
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
const saveToEeprom = () => mspCall(MSPCodes.MSP_EEPROM_WRITE);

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
    });
}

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

function contentBuild() {
    const b = W.build;
    const g = W.gen;
    const nonEmpty = FC.SERVO_RULES.get().some((r) => r.isUsed());
    const errors = [...preflightProblems(), ...g.problems.filter((p) => p.severity === 'error')];
    const warnings = g.problems.filter((p) => p.severity !== 'error');
    const factors = b.aileronFactors.map((f, i) => `<input type="number" class="servo-wizard-factor" data-factor="${i}" value="${f}" min="10" max="100">`).join(' ');
    const channelRows = Object.entries(g.build.channels).map(([k, ch]) =>
        `<label class="servo-wizard-row">${t('servoWizardChannel_' + k)} <input type="number" data-channel="${k}" value="${ch}" min="5" max="24"></label>`).join('')
        + g.build.free.map((f, i) =>
        `<label class="servo-wizard-row">${esc(f.name || t('servoWizardRole_free'))} <input type="number" data-free-channel="${i}" value="${f.channel}" min="5" max="24"></label>`).join('');
    const wing = isFlyingWing(b.tail);
    // Ailerons: 0..4 segments per wing, or one servo for both; a flying wing has 1..4 elevons per wing
    const aileronOptions = wing
        ? [1, 2, 3, 4].map((v) => opt(v, b.ailerons, v)).join('')
        : [opt(0, b.ailerons, 0), opt('single', b.singleAileron ? 'single' : b.ailerons, t('servoWizardAileronSingle')),
            ...[1, 2, 3, 4].map((v) => opt(v, b.singleAileron ? 'single' : b.ailerons, v))].join('');
    const plan = motorPlanFor(b);
    return `
    <div class="servo-wizard-form">
      <fieldset><legend>${t('servoWizardAirframe')}</legend>
        <label class="servo-wizard-row">${t('servoWizardTail')} <select data-field="tail">${opt(TAIL.CONVENTIONAL, b.tail, t('servoWizardTailConventional'))}${opt(TAIL.NO_RUDDER, b.tail, t('servoWizardTailNoRudder'))}${opt(TAIL.VTAIL, b.tail, t('servoWizardTailV'))}${opt(TAIL.NONE, b.tail, t('servoWizardTailNone'))}${opt(TAIL.WING_RUDDER, b.tail, t('servoWizardTailWingRudder'))}</select></label>
        <label class="servo-wizard-row">${t(wing ? 'servoWizardElevons' : 'servoWizardAilerons')} <select data-field="ailerons">${aileronOptions}</select></label>
        ${b.ailerons && !b.singleAileron ? `<label class="servo-wizard-row">${t('servoWizardAileronFactors')} <span>${factors}</span></label>` : ''}
        ${wing || b.singleAileron ? '' : `<label class="servo-wizard-row">${t('servoWizardDifferential')} <select data-field="differential">${opt(DIFFERENTIAL.RULES, b.differential, t('servoWizardDiffRules'))}${opt(DIFFERENTIAL.ENDPOINTS, b.differential, t('servoWizardDiffEndpoints'))}${opt(DIFFERENTIAL.NONE, b.differential, t('servoWizardDiffNone'))}</select></label>`}
        ${wing ? `<p class="servo-wizard-note">${t('servoWizardWingNote')}</p>` : `<label class="servo-wizard-row">${t('servoWizardFlaps')} <select data-field="flaps">${[0, 1, 2].map((v) => opt(v, b.flaps, v)).join('')}</select></label>`}
        ${b.flaps ? `<label class="servo-wizard-row">${t('servoWizardButterfly')} <input type="checkbox" data-field="butterfly" ${b.butterfly ? 'checked' : ''}></label>
        <label class="servo-wizard-row">${t('servoWizardCamberFlaps')} <input type="checkbox" data-field="camberFlaps" ${b.camberFlaps ? 'checked' : ''}></label>` : ''}
        ${b.ailerons && !wing && !b.singleAileron ? `<label class="servo-wizard-row">${t('servoWizardCamberAilerons')} <input type="checkbox" data-field="camberAilerons" ${b.camberAilerons ? 'checked' : ''}></label>` : ''}
        <label class="servo-wizard-row">${t('servoWizardSpoilers')} <select data-field="spoilers">${opt(SPOILER.NONE, b.spoilers, t('servoWizardSpoilerNone'))}${opt(SPOILER.WING, b.spoilers, t('servoWizardSpoilerWing'))}${opt(SPOILER.CENTER, b.spoilers, t('servoWizardSpoilerCenter'))}</select></label>
      </fieldset>
      <fieldset><legend>${t('servoWizardDriveLegend')}</legend>
        <label class="servo-wizard-row">${t('servoWizardDrive')} <select data-field="drive">${opt(DRIVE.NONE, b.drive, t('servoWizardDriveNone'))}${opt(DRIVE.NOSE, b.drive, t('servoWizardDriveNose'))}${opt(DRIVE.PUSHER, b.drive, t('servoWizardDrivePusher'))}${opt(DRIVE.TWIN, b.drive, t('servoWizardDriveTwin'))}${opt(DRIVE.MAST, b.drive, t('servoWizardDriveMast'))}${opt(DRIVE.EDF, b.drive, t('servoWizardDriveEdf'))}</select></label>
        ${(b.drive === DRIVE.MAST || b.drive === DRIVE.EDF) ? `<label class="servo-wizard-row">${t('servoWizardMotorLock')} <input type="checkbox" data-field="motorLock" ${b.motorLock ? 'checked' : ''}></label><p class="servo-wizard-note">${t('servoWizardMotorLockNote')}</p>` : ''}
        ${b.drive === DRIVE.TWIN ? `<p class="servo-wizard-note">${t('servoWizardTwinNote')}</p>` : ''}
        ${plan.write && plan.rules.length !== readMotorRulesPlain().length ? `<p class="servo-wizard-warning">${t('servoWizardMotorRulesChange', [readMotorRulesPlain().length, plan.rules.length])}</p>` : ''}
        ${plan.write && plan.rules.length === readMotorRulesPlain().length ? `<p class="servo-wizard-note">${t('servoWizardMotorRulesRewrite')}</p>` : ''}
      </fieldset>
      <fieldset><legend>${t('servoWizardOptions')}</legend>
        <label class="servo-wizard-row">${t('servoWizardGear')} <input type="checkbox" data-field="gear" ${b.gear ? 'checked' : ''}></label>
        <label class="servo-wizard-row">${t('servoWizardGimbal')} <select data-field="gimbalAxes">${opt(0, b.gimbal.axes, t('servoWizardGimbalNone'))}${opt(2, b.gimbal.axes, t('servoWizardGimbal2'))}${opt(3, b.gimbal.axes, t('servoWizardGimbal3'))}</select></label>
        ${b.gimbal.axes ? `<label class="servo-wizard-row">${t('servoWizardGimbalSource')} <select data-field="gimbalSource">${opt(GIMBAL_SOURCE.HEADTRACKER, b.gimbal.source, t('servoWizardGimbalHeadtracker'))}${opt(GIMBAL_SOURCE.STABILIZE, b.gimbal.source, t('servoWizardGimbalStabilize'))}${opt(GIMBAL_SOURCE.RC, b.gimbal.source, t('servoWizardGimbalRc'))}</select></label>` : ''}
        <label class="servo-wizard-row">${t('servoWizardFree')} <input type="text" data-field="free" value="${esc(b.free.map((f) => f.name).join(', '))}"></label>
      </fieldset>
      ${channelRows ? `<fieldset><legend>${t('servoWizardChannels')}</legend>${channelRows}</fieldset>` : ''}
    </div>
    <div class="servo-wizard-budget">
      <span>${t('servoWizardBudgetServos')}</span><span class="${g.servoCount <= SW_LIMITS.MAX_SERVOS ? 'is-ok' : 'is-bad'}">${g.servoCount} / ${SW_LIMITS.MAX_SERVOS}</span>
      <span>${t('servoWizardBudgetRules')}</span><span class="${g.ruleCount <= SW_LIMITS.MAX_RULES ? 'is-ok' : 'is-bad'}">${g.ruleCount} / ${SW_LIMITS.MAX_RULES}</span>
      <span>${t('servoWizardBudgetOutputs')}</span><span class="${g.outputs.missing ? 'is-bad' : 'is-ok'}">${g.outputs.pwm} PWM${g.outputs.sbus ? ` + ${g.outputs.sbus} SBUS` : ''}${g.outputs.missing ? ` (${t('servoWizardMissing', [g.outputs.missing])})` : ''}</span>
    </div>
    <p class="servo-wizard-note">${t('servoWizardSbusState', [W.servoProtocol || '?'])}</p>
    ${servoOutputs(0).known ? '' : `<p class="servo-wizard-warning">${t('servoWizardOutputsUnknown')}</p>`}
    ${errors.map((p) => `<p class="servo-wizard-error">${problemText(p)}${(p.suggestions || []).map((s) => `<br>→ ${esc(t('servoWizardSuggest_' + s.code))}`).join('')}</p>`).join('')}
    ${warnings.map((p) => `<p class="servo-wizard-warning">${problemText(p)}</p>`).join('')}
    ${nonEmpty ? `<p class="servo-wizard-warning">${t('servoWizardReplacesMixer')}</p>` : ''}
    <div class="servo-wizard-buttons">${button('build-next', t('servoWizardNext'), 'modal__button--main', errors.length > 0)}</div>`;
}

// CLI lines of the motor rules the run writes (none if the FC's already fit the build)
function motorLines() {
    const plan = motorPlanFor(W.build);
    return plan.write ? mmixLines(motorPlanWrites(plan)) : [];
}

function contentReboot() {
    const lines = [...smixLines(provisionalMixer(W.gen.servoCount, FIRST_SERVO)), ...motorLines(),
        ...mixerSetLines(presetFor(W.build), W.gen.build.butterfly), 'save'];
    // After an interruption the backup is the run's: no way back to the build (a new backup
    // would be taken from the provisional mixer), only write again and reboot, or restore
    const back = W.resumed ? button('abort', t('servoWizardAbortRestore'), 'modal__button--warning') : button('back-build', t('servoWizardBack'));
    return `${W.resumed ? `<p class="servo-wizard-warning">${t('servoWizardRebootMissing')}</p>` : ''}
    <p>${t('servoWizardRebootIntro', [W.gen.servoCount])}</p>
    <div class="servo-wizard-buttons">
      ${back}
      ${button('write-provisional', t('servoWizardWriteProvisional'), 'modal__button--main')}
    </div>
    ${cliBlock(lines, 'servoWizardCliSaved')}`;
}

function contentSafety() {
    const out = servoOutputs(W.gen.servoCount);
    return `<p>${t('servoWizardSafetyIntro')}</p>
    <label class="servo-wizard-row servo-wizard-check"><input type="checkbox" data-safety="prop"> ${t('servoWizardSafetyProp')}</label>
    <label class="servo-wizard-row servo-wizard-check"><input type="checkbox" data-safety="disarmed"> ${t('servoWizardSafetyDisarmed')}</label>
    <p>${t('servoWizardSafetyOutputs')}</p>
    <p class="servo-wizard-outputs">${out.positions.map((p) => `<span>Servo ${p.servo}: ${esc(p.label)}</span>`).join('')}</p>
    <p class="${W.provisionalSaved ? 'servo-wizard-warning' : 'servo-wizard-note'}">${t(safetyNote(W.provisionalSaved))}</p>
    <div class="servo-wizard-buttons">
      ${button('abort', t('servoWizardAbortRestore'))}
      ${button('start', t('servoWizardStart'), 'modal__button--main', true)}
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
    // The servo the session drives right now, as the CLI would set it (RAM only)
    const s = W.session;
    const drivenLine = s && s.snapshot && s.driven !== null
        ? servoLines(drivingServos(s.snapshot, [s.driven], { index: s.driven, us: driveTarget(s.snapshot[s.driven]).us }))
        : [];
    return `
    <p class="servo-wizard-prompt">${t('servoWizardIdentifyPrompt', [W.pos + 1, out ? out.label : '', n])}</p>
    <div class="servo-wizard-progress">${bar}</div>
    ${sel ? `<p>${t('servoWizardWhichDirection', [surfaceName(sel)])}</p>
      <div class="servo-wizard-dirs">${directionsFor(sel).map(([v, key]) => `<a class="modal__button modal__button--main" data-dir="${v}">${t(key)}</a>`).join('')}</div>`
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
    const m = buildMixer(W.gen, W.assignment.slice(0, W.gen.servoCount),
        { servoConfig: { ...W.backup.servoConfig }, previous: result && result.endpoints });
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
    const lines = W.mixer ? [...mixerSetLines(presetFor(W.build), W.gen.build.butterfly), ...motors, ...smixLines(W.mixer.rules),
        ...servoLines(W.mixer.servos), ...logicLines(W.lc ? [...W.lc.conditions, ...W.lc.clears] : [])] : [];
    return `
    <p>${t('servoWizardControlIntro')}</p>
    <p class="servo-wizard-hint">${t('servoWizardModelHintControl')}</p>
    ${W.gen.build.drive === DRIVE.TWIN ? `<p class="servo-wizard-warning">${t('servoWizardControlTwin')}</p>` : ''}
    <div class="servo-wizard-checks">
      ${checks.map((c) => `<div class="servo-wizard-row"><a class="modal__button ${W.ctrl === c.id ? 'modal__button--main' : ''}" data-check="${c.id}">${t('servoWizardCheck_' + c.id)}</a>
        <label>${t('servoWizardCorrect')} <input type="checkbox" data-ok="${c.id}" ${W.checks[c.id] ? 'checked' : ''}></label></div>`).join('')}
    </div>
    ${W.lc && W.lc.conditions.length ? `<p class="servo-wizard-note">${t('servoWizardControlMotorLock')}</p>` : ''}
    <div class="servo-wizard-buttons">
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
    ${W.gen.build.drive === DRIVE.TWIN ? `<p class="servo-wizard-warning">${t('servoWizardControlTwin')}</p>` : ''}
    <p class="servo-wizard-note">${t('servoWizardApplyNote')}${W.gen.build.butterfly ? ` ${t('servoWizardApplyNoteButterfly')}` : ''}</p>
    <div class="servo-wizard-buttons">
      ${button('abort', t('servoWizardAbortRestore'), 'modal__button--warning')}
      ${button('apply', t('servoWizardApply'), 'modal__button--main')}
    </div>
    ${cliBlock([...mixerSetLines(presetFor(W.build), W.gen.build.butterfly), 'save'], 'servoWizardCliSaved')}`;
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

function box(step, body) {
    return `<div class="servo-wizard-box gui_box grey is-${step.state}" data-step="${step.id}">
      <div class="gui_box_titlebar"><div class="spacer_box_title">${step.number}. ${t('servoWizardPage_' + step.id)}${step.state === 'done' ? ' <span class="servo-wizard-box-mark">✓</span>' : ''}</div></div>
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
        html += `<p class="servo-wizard-status is-leaving">${t('servoWizardLeaving')}</p>`;
    } else if (leavePlan(leaveState()).hold && !W.working) {
        html += `<p class="servo-wizard-status">${t('servoWizardLockNote')}</p>`;
    }
    if (W.page === 'interrupted') {
        html += `<div class="servo-wizard-box gui_box grey is-active"><div class="spacer_box">${errorHtml()}${contentInterrupted()}</div></div>`;
    }
    html += stepStates(W.page).map((s) => {
        if (s.state === 'active') return box(s, errorHtml() + ACTIVE_CONTENT[W.page]());
        if (s.state === 'done') return box(s, `<p class="servo-wizard-summary">${summary(s.id)}</p>`);
        return box(s, `<p class="servo-wizard-note">${t('servoWizardStepInfo_' + s.id)}</p>`);
    }).join('');
    $boxes.html(html);
    updateModel();
}

// What the model shows on the current page
function modelState() {
    const surfaces = W.gen.surfaces;
    const labels = surfaceLabels(surfaces, W.assignment.slice(0, W.gen.servoCount), FIRST_SERVO);
    const plain = { labels: surfaceLabels(surfaces, []), marked: [], deflections: {}, pick: false };
    switch (W.page) {
        case 'identify':
            // the chosen surface: pulsing mark and the number of the servo being identified
            if (W.selected && W.selected in labels) labels[W.selected] = String(FIRST_SERVO + W.pos);
            return { labels, marked: W.selected ? [W.selected] : [], deflections: {}, pick: true };
        case 'review': {
            const errors = checkAssignment(surfaces, W.assignment).filter((p) => p.severity === 'error');
            return { labels, marked: problemSurfaces(errors), markColor: MARK_PROBLEM, deflections: {}, pick: false };
        }
        case 'control': {
            // the surfaces of the check swing to their full deflection, with an arrow each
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
        deflection: Math.sign(st.deflections[s.id] || 0),
    })));
}

function pickSurface(id) {
    if (W.page !== 'identify' || W.leaving) return;
    W.selected = id;
    render();
}

function showView() {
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

// Back to the mixer view (UI only; undoRun() or the actions have dealt with the FC)
function hideView() {
    W.shown = false;
    disposeViewer();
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
            b.gimbal = { ...b.gimbal, axes: +$(this).val() };
        } else if (f === 'gimbalSource') {
            b.gimbal = { ...b.gimbal, source: $(this).val() };
        } else if (this.type === 'checkbox') {
            b[f] = this.checked;
        } else if (f === 'ailerons' && $(this).val() === 'single') {
            b.singleAileron = true;
            b.ailerons = 1;
        } else if (f === 'tail') {
            const toWing = isFlyingWing($(this).val()) && !isFlyingWing(b.tail);
            b.tail = $(this).val();
            // a flying wing usually pushes: the nose motor moves to the back
            if (toWing && b.drive === DRIVE.NOSE) b.drive = DRIVE.PUSHER;
        } else if (['ailerons', 'flaps'].includes(f)) {
            if (f === 'ailerons') b.singleAileron = false;
            b[f] = +$(this).val();
            if (f === 'flaps' && b.flaps > 0) { b.butterfly = true; b.camberFlaps = true; }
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
    $view.on('change.servoWizard', '[data-safety]', () => {
        const ok = $view.find('[data-safety]').toArray().every((el) => el.checked);
        $view.find('[data-action="start"]').toggleClass('is-disabled', !ok);
    });
    $view.on('click.servoWizard', '.servo-wizard-stage.is-clickable [data-surface]', function () {
        pickSurface($(this).attr('data-surface'));
    });
    // The direction under the mouse is shown on the model
    $view.on('mouseenter.servoWizard', '[data-dir]', function () {
        if (W.viewer && W.selected) W.viewer.preview(W.selected, +$(this).data('dir') * SHOW_DEFLECTION);
    });
    $view.on('mouseleave.servoWizard', '[data-dir]', () => {
        if (W.viewer && W.selected) W.viewer.preview(W.selected, 0);
    });
    $view.on('click.servoWizard', '[data-dir]', function () {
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
        W.ctrl = $(this).data('check');
        render();
    });
    $view.on('change.servoWizard', '[data-ok]', function () {
        const id = $(this).data('ok');
        W.checks[id] = this.checked;
        // On to the next check not confirmed yet, so the model shows it
        if (this.checked && W.ctrl === id) {
            const next = controlChecks(W.gen).find((c) => !W.checks[c.id]);
            W.ctrl = next ? next.id : W.ctrl;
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
            .filter((m) => m.range.start < m.range.end) // unused slots have start == end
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
    W.session = new ServoWizardSession(fcIo, { count: W.gen.servoCount });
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
    FC.MIXER_CONFIG.hasFlaps = W.gen.build.butterfly;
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
            flapsNow: FC.MIXER_CONFIG.hasFlaps, flapsAfter: W.gen.build.butterfly,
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
    again: async () => {
        await W.session.center();
        await new Promise((r) => setTimeout(r, 500));
        await W.session.drive(W.pos);
    },
    prev: async () => { await gotoPosition(W.pos - 1); },
    redo: async () => {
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
        W.mixer = buildMixer(W.gen, W.assignment.slice(0, W.gen.servoCount),
            { servoConfig: cfgByIndex, previous: result && result.endpoints });
        W.lc = planMotorLock(W.build, readLogicConditionsPlain(), result ? result.lc : null);
        if (W.lc.problems.length) throw new Error(problemText(W.lc.problems[0]));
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
        // the first check right away, so the model shows a movement
        W.ctrl = (controlChecks(W.gen)[0] || {}).id || null;
        W.page = 'control';
    },
    'to-apply': async () => { W.page = 'apply'; },
    apply: async () => {
        setMixerConfigForBuild();
        await saveMixerConfig();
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
        saveBuild(W.build, { labels, servos, rules: W.mixer.rules.map((r) => [r.target, r.input, r.rate]), lc: W.lc.conditions,
            endpoints: endpointMemory(W.mixer.servos) });
        clearRun();
        W.provisionalSaved = false;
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

async function writeLogicConditionSlots(conditions) {
    for (const c of conditions) {
        await mspCall(MSPCodes.MSP2_INAV_SET_LOGIC_CONDITIONS, logicConditionPayload(c));
    }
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

async function gotoPosition(p, force) {
    if (p < 0 || p >= W.gen.servoCount) return;
    W.pos = p;
    W.selected = null;
    await W.session.drive(p);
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
        if (W.busy || !W.session || !W.session.active) return;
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
        assignment: [], checks: {}, session: null, applied: false, provisionalBoot: null, resumed: false,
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
            await loadState();
            W.gen = generateForFc(W.build);
        } finally {
            W.loading = false;
        }
    });
}

/* ---------------- entry points for the mixer tab ---------------- */

const servoWizard = {
    // ctx: { reboot, refresh } of the mixer tab
    init(ctx) {
        W.ctx = ctx;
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
        $('#servo-wizard-gui_box').toggleClass('is-hidden', FC.MIXER_CONFIG.platformType != PLATFORM.AIRPLANE);
    },

    // After the provisional reboot, or after a configurator restart in the middle of a run
    async resume() {
        try {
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

    // The disconnect waits for cleanup() while the FC holds the wizard's RAM state (js/serial_backend.js)
    holdsConnection() {
        return !!GUI.connected_to && leavePlan(leaveState()).hold;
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
                W.shown = false;
                if (callback) callback();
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
