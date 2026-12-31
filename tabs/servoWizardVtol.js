'use strict';

/*
 * VTOL pages of the servo wizard (tabs/servoWizard.js), for the presets of js/vtolMixer.js:
 * motors and control surfaces on the build page, positions of the tilt servos, checks of both
 * mixer profiles and the VTOL switch.
 *
 * Flow: build -> provisional mixer in both profiles, save, reboot -> safety -> identify -> review
 *       -> [tilt] -> control -> apply (both profiles, settings, VTOL switch, save, reboot).
 * Between those two writes only servo configs change, in RAM: tilt positions and checks are shown
 * with rate 0 and a moved middle, as while identifying. Both writes have the backup of both
 * profiles behind them (js/vtolWrite.js), in the run record of this FC.
 */

import MSPCodes from './../js/msp/MSPCodes';
import FC from './../js/fc';
import GUI from './../js/gui';
import dialog from './../js/dialog';
import { holdSaves, releaseSaves } from './../js/heldSaves';
import i18n from './../js/localization';
import { PLATFORM } from './../js/model';
import { endStopServos, isTailsitter, planLogicConditions, provisionalMixer, motorOutputCount, TAIL, PRIMARY_ROLES, SW_LIMITS } from './../js/servoWizardGenerator';
import { ControlPose, preflight, sameConfig, motorSlotGap } from './../js/servoWizardSession';
import { profileLines, servoLines, logicLines } from './../js/servoWizardUi';
import { sliderRange } from './../js/servoDeflections';
import { fixedWingKind, tuningLog } from './../js/fixedWingTuning.js';
import { PROP, SPIN, TILT, LAYOUTS, MIN_MOTORS_TO_DROP } from './../js/vtolMixer.js';
import { isTilt, isTiltOrdered, TILT_POSITIONS, tiltRear, limitTilt, tiltStart, vtolProfiles } from './../js/vtolBuild.js';
import { writeProvisionalVtol, writeFinalVtol, restoreVtol, latestSwitch, hadAutotransition, hasTransitionMotor, vtolSwitchProblems, mixerIo, fitTransition, FULL_POWER, TRANSITION_RAMP, TRANSITION_TIMER_SETTING } from './../js/vtolWrite.js';
import { differs, helperChannel, readVtolSwitch, hasAutotransition, transitionTimer, shortestTimer, VTOL_SWITCH_DEFAULTS } from './../js/vtolSwitch.js';
import { hasHoverProfile, vtolSwitchIo, problemTexts, reasonText } from './vtolSwitch.js';
import { newHolder, positionRow } from './servoDeflections';
import { motorOrderOf } from './../js/servoWizardMotors.js';
import { hasMotorStep, toMotors } from './servoWizardMotors.js';
import {
    W, t, plain, esc, logError, fcIo, manualMode, mspCall, readLogicConditionsPlain, putServoRules, sendServoRules, writeMotorRule, writeServoConfigs, savedEntry,
    render, box, button, redoButton, abortButton, spoilerWarnings, compensationNotes, selectRow, toggleRow, options, noteP, warningP, errorHtml, cliBlock, rebootHtml, isPosed, problemText,
    checkTable, checkRows, surfaceName, surfaceById, dirsFor, pickSurface,
    runGen, runChecks, lastLogic, startBuildRun, motorsToApply, refusePlanErrors, saveRun, markBoot, endSession, startWatchdog, takeFinal, runServoConfigs, showCheck,
    releasePose, freeServosDisarmed, identifyAgain, runApplied, endRun, hideView, rebootFc, withPollPaused,
    toReboot, provisionalReady, motorsFreed, motorCount, freedText, abortAsks, writing, refuseMixedThrows, readUptime,
} from './servoWizard.js';

// Part of W for a VTOL, new for every run
const freshVtol = () => ({
    fc: null,         // loadVtolState()
    motor: null,      // motor picked on the build page
    tilt: {},         // { surface id: positions } (js/vtolBuild.js)
    unlocked: null,   // { id, field }: the one value whose slider moves its servo
    shown: null,      // position all tilt servos are at
    confirmed: {},    // positions the user has confirmed
    configs: [],      // servo configs on the FC while the tilt servos are held
    hover: null,      // mixer of the hover profile, W.mixer is the airplane's
    accepted: {},     // confirmations before applying
    holder: newHolder((e) => tiltError(esc(reasonText(e)))),
});

const isVtol = () => !!W.build?.vtol;
const hasTilt = () => isVtol() && W.gen.surfaces.some(isTilt);
const layoutMotors = () => LAYOUTS[W.build.vtol.layout].motors;

/* ---------------- texts ---------------- */

// Numbered by output: as the layout, or as the motor step found the wiring (build.vtol.order)
const motorName = (id) => t('servoWizardVtolMotorName', [motorOrderOf(W.build).indexOf(id) + 1, t(`servoWizardVtolPos_${id}`)]);
const profileName = (index) => t(`servoWizardVtolProfile_${index}`);

// Name of a surface only a VTOL has, undefined for any other
function vtolSurfaceName({ role, motor, avatar }) {
    if (motor) return t('servoWizardRole_motorTilt', [motorName(motor)]);
    return avatar?.panel && `${t(`servoWizardRole_${role}`)} ${t(`servoWizardVtolPos_${avatar.panel}`)}`;
}

// What a problem of planVtol() is about
function problemSubject({ motor, axis, surface }) {
    if (motor) return motorName(motor);
    if (axis) return t(`servoWizardVtolAxis_${axis}`);
    const control = surface && W.gen.vtol?.controls.find((s) => s.id === surface);
    return control && surfaceName(control);
}

/* ---------------- FC ---------------- */

// fn(io) changes profiles and saves: without the wizard's MANUAL slot, no servo held, no status poll.
// Every profile change saves what is written so far, so only its own go through until fn has read back
// everything (releaseSaves), as written or as it was before
function vtolTask(fn) {
    const own = (code, bytes) => mspCall(code, bytes, true);
    return manualMode.without(() => withPollPaused(async () => {
        try {
            const result = await fn({ ...fcIo, ...vtolSwitchIo, ...mixerIo((code, bytes) => own(code, bytes).then((r) => r.data)), writeMotorRule,
                selectProfile: (index) => own(MSPCodes.MSP2_INAV_SELECT_MIXER_PROFILE, [index]),
                setSetting: (name, value) => {
                    holdSaves(); // the platform type goes out before the first motor rule
                    return vtolSwitchIo.setSetting(name, value);
                },
                writeServoRules: (rules) => {
                    putServoRules(rules);
                    return sendServoRules();
                },
                save: async () => {
                    // the FC refuses it while armed: said in plain words
                    if (await vtolSwitchIo.isArmed()) throw new Error(t('servoWizardArmed'));
                    await own(MSPCodes.MSP_EEPROM_WRITE);
                } });
            releaseSaves();
            return result;
        } catch (e) {
            if (e.restored) releaseSaves();
            throw e;
        } finally {
            await vtolSwitchIo.readProfiles().catch(() => {});
        }
    }));
}

// What the VTOL switch depends on, for the checks before the run and the notes on it. The logic
// conditions are loaded (loadState)
async function loadVtolState() {
    await mspCall(MSPCodes.MSP_RC);
    await mspCall(MSPCodes.MSPV2_INAV_MISC);
    await mspCall(MSPCodes.MSP_ADJUSTMENT_RANGES);
    const modesAnd = await vtolSwitchIo.getSetting('mode_range_logic_operator');
    await manualMode.sync();
    const ranges = await vtolSwitchIo.readRanges();
    const { slot } = manualMode;
    if (slot) ranges[slot.index].range.end = ranges[slot.index].range.start; // only while the wizard is open
    // by the profile the transition starts in; not there on a board without the controller
    const airspeeds = [await vtolSwitchIo.getSetting('vtol_transition_to_mc_max_airspeed_cm_s'), await vtolSwitchIo.getSetting('vtol_transition_to_fw_min_airspeed_cm_s')];
    // of the active profile only, the other one would need a profile change
    const timers = { [(await vtolSwitchIo.readProfiles()).mixer]: await vtolSwitchIo.getSetting(TRANSITION_TIMER_SETTING) };
    W.vtol.fc = { modesAnd, autotransition: await hasAutotransition(vtolSwitchIo), airspeeds, timers, logicConditions: readLogicConditionsPlain(), ranges, radio: { channelCount: FC.RC.active_channels, adjustments: FC.ADJUSTMENT_RANGES, rssi: FC.MISC.rssi_channel } };
}

// The profile switch apply leaves on the FC (js/vtolWrite.js writeFinalVtol)
const switchAfter = () => latestSwitch(W.vtol.fc, W.backup);

/*
 * What keeps our VTOL switch from being written next to what stays on the FC and what the build
 * adds: [{ code, ... }]. Without one of ours nothing is written, so there is nothing to check; the
 * channel of the switch may serve other modes too, only the helper needs one of its own.
 */
function switchProblems() {
    const { modesAnd, ranges: { length: maxRanges }, radio } = W.vtol.fc;
    const { current, conditions, ranges } = switchAfter();
    if (!current) return [];
    const lc = planLogicConditions(runGen().lcBuild, conditions, lastLogic(), W.otherRules);
    [...lc.conditions, ...lc.clears].forEach((c) => { conditions[c.index] = c; });
    const rules = W.gen.vtol.profiles.flatMap((p) => p.surfaces).flatMap((s) => s.rules).map((r) => ({ input: r.input, rate: r.weight, condition: -1 }));
    return [
        ...(modesAnd ? [{ code: 'MODES_AND' }] : []),
        ...(helperChannel(current.channel, { conditions, ranges, rules, current: null, ...radio }) === null ? [{ code: 'NO_FREE_CHANNEL' }] : []),
        ...vtolSwitchProblems({ conditions, ranges, maxRanges, current }),
    ];
}

// The VTOL switch on the FC as loaded (readVtolSwitch), or null
const fcVtolSwitch = () => readVtolSwitch(readLogicConditionsPlain(), FC.MODE_RANGES || []);
const hasVtolSwitch = () => !!fcVtolSwitch();

// An airplane on an FC that was a VTOL: this wizard leaves the switch and the hover profile alone
const switchStays = () => (hasVtolSwitch() ? warningP(t('servoWizardVtolSwitchStays')) : '');

// The platform is written with both profiles, so any will do before the run
function vtolPreflight(state) {
    if (!hasHoverProfile()) return [{ code: 'ONE_MIXER_PROFILE' }];
    if (!W.vtol.fc) return [{ code: 'NOT_LOADED' }];
    const texts = problemTexts(switchProblems());
    return [...preflight({ ...state, platformType: PLATFORM.AIRPLANE, motorSlots: [] }), ...slotGaps(), ...texts.map((text) => ({ code: 'VTOL_SWITCH', text }))];
}

// A gap in the motor slots of either profile, from the answer as read (takeMotorMixer): refused as for
// an airplane (preflight), so that nothing moves to another slot; -1 placeholders are used slots
function slotGaps() {
    const active = FC.CONFIG.mixer_profile === 1 ? 1 : 0;
    return [W.ownMotorRules, W.otherMotorRules].flatMap((slots, i) => {
        const gap = motorSlotGap(slots);
        const profile = i ? 1 - active : active;
        return gap ? [{ code: 'MOTOR_SLOT_GAP', text: `${profileName(profile)}: ${t('servoWizardProblem_MOTOR_SLOT_GAP', [gap.empty, gap.used])}` }] : [];
    });
}

/*
 * Motor outputs at boot (mixer.c computeMotorCount over both profiles), null without the slots.
 * The reboot with the provisional mixer asks in any case (contentReboot); here only which outputs
 * lose their motor (motorsFreed), named from the outputs since the last boot.
 */
const outputsOf = ([air, hover] = []) => (Array.isArray(air) && Array.isArray(hover) ? motorOutputCount(air, hover) : null);
const backupOutputs = () => outputsOf(W.backup?.profiles?.map((p) => p.motorRules));
const provisionalOutputs = () => outputsOf(provisionalProfiles().map((p) => p.motorRules));

function vtolRebootFrees() {
    return motorsFreed([motorCount(W.ownMotorRules), ...(W.backup ? [backupOutputs()] : [])], provisionalOutputs());
}

// "Abort and restore" once the provisional mixer may be saved: asked whenever an output can become a
// servo output again, also if the backup does not tell how many motors it had
function vtolAbortFrees() {
    if (!W.provisionalSaved) return null;
    const after = backupOutputs();
    if (after === null) return { pads: [] };
    return motorsFreed([motorCount(W.ownMotorRules), provisionalOutputs()], after);
}

/* ---------------- build ---------------- */

const PROP_NAMES = [[PROP.TRACTOR, 'servoWizardVtolTractor'], [PROP.PUSHER, 'servoWizardVtolPusher']];
const SPIN_NAMES = [[SPIN.CW, 'servoWizardVtolCw'], [SPIN.CCW, 'servoWizardVtolCcw']];
const TILT_NAMES = [[TILT.NONE, 'servoWizardVtolTiltNone'], [TILT.FORWARD, 'servoWizardVtolTiltForward'], [TILT.BACKWARD, 'servoWizardVtolTiltBackward']];
const TAIL_NAMES = [[TAIL.CONVENTIONAL, 'servoWizardVtolTail_conventional'], [TAIL.VTAIL, 'servoWizardRole_vtail'],
    [TAIL.NO_RUDDER, 'servoWizardVtolTail_noRudder'], [TAIL.NONE, 'servoWizardVtolTail_none'], [TAIL.WING_RUDDER, 'servoWizardVtolTail_wingRudder']];
const named = (entries) => entries.map(([value, key]) => [value, t(key)]);

const tailRow = () => selectRow('tail', options(W.build.tail, named(TAIL_NAMES)), t('servoWizardVtolTail'), t('servoWizardVtolTailHelp'));

// Control surfaces a tail sitter can do without
function surfaceRows() {
    if (!isTailsitter(W.build) || layoutMotors().length < MIN_MOTORS_TO_DROP) return '';
    return noteP(t('servoWizardVtolSurfaces')) + W.gen.vtol.controls.map((s) =>
        toggleRow('data-keep', s.id, !W.build.vtol.dropped.includes(s.id), surfaceName(s))).join('');
}

function motorTable() {
    const tilts = !isTailsitter(W.build);
    const name = (entries, value) => t(entries.find(([v]) => v === value)[1]);
    const row = (m) => [motorName(m.id), name(PROP_NAMES, m.prop), name(SPIN_NAMES, m.spin), ...(tilts ? [name(TILT_NAMES, m.tilt)] : [])];
    const head = ['controlAxisMotor', 'servoWizardVtolProp', 'servoWizardVtolSpin', ...(tilts ? ['servoWizardVtolTilt'] : [])];
    return `<table class="servo-wizard-table"><tr>${head.map((key) => `<th>${t(key)}</th>`).join('')}</tr>
      ${motorOrderOf(W.build).map((id) => W.gen.vtol.motors.find((m) => m.id === id)).map((m) => `<tr>${row(m).map((text) => `<td>${text}</td>`).join('')}</tr>`).join('')}</table>`;
}

function motorRows() {
    const { motors } = W.gen.vtol;
    const m = motors.find((x) => x.id === W.vtol.motor) ?? motors[0];
    const tailsitter = isTailsitter(W.build);
    return [
        selectRow('motor', options(m.id, motors.map((x) => [x.id, motorName(x.id)])), t('controlAxisMotor'), t('servoWizardVtolMotorHelp'), 'data-motor-pick'),
        // the forward motor of a quadplane is a pusher and does not tilt
        m.forward ? '' : selectRow('prop', options(m.prop, named(PROP_NAMES)), t('servoWizardVtolProp'), t('servoWizardVtolPropHelp'), 'data-motor'),
        selectRow('spin', options(m.spin, named(SPIN_NAMES)), t('servoWizardVtolSpin'), t('servoWizardVtolSpinHelp'), 'data-motor'),
        tailsitter || m.forward ? '' : selectRow('tilt', options(m.tilt, named(TILT_NAMES)), t('servoWizardVtolTilt'), t('servoWizardVtolTiltHelp'), 'data-motor'),
        motorTable(),
        noteP(t('servoWizardVtolCentre')),
        tailsitter ? warningP(t('servoWizardVtolExperimental')) : '',
    ].join('');
}

/* ---------------- safety, identify ---------------- */

const tiltSafetyRow = () => (hasTilt() ? toggleRow('data-safety', 'tilt', !!W.safety.tilt, t('servoWizardVtolSafetyTilt', [W.driveOffset]), t('servoWizardVtolSafetyTiltHelp')) : '');

// The model shows neither the tilting motors nor the wings of an X-wing: buttons instead
const hiddenSurfaces = () => (isVtol() ? W.gen.surfaces.filter((s) => ['motor', 'xwing'].includes(s.avatar?.zone)) : []);
function pickButtons() {
    const hidden = hiddenSurfaces();
    if (!hidden.length) return '';
    return noteP(t('servoWizardVtolPick')) + `<div class="servo-wizard-dirs">${hidden.map((s) =>
        `<a class="modal__button ${W.selected === s.id ? 'modal__button--main' : ''}" data-pick="${s.id}">${surfaceName(s)}</a>`).join('')}</div>`;
}

// The answer (identifyAnswer) above the pick buttons, in the room of the tallest one: a click must
// not move the buttons, STOP among them, away from the mouse. question(surface): its answer
function steadyAnswer(answer, question) {
    if (!hiddenSurfaces().length) return answer;
    const cell = (html, attrs = '') => `<div class="servo-wizard-answer"${attrs}>${html}</div>`;
    // the others only give the room: not seen, not clicked, not read out
    const room = W.gen.surfaces.map((s) => cell(question(s).replace(/ data-[\w-]+="[^"]*"/g, ''), ' style="visibility: hidden" aria-hidden="true"'));
    return `<div class="servo-wizard-answers">${cell(answer)}${room.join('')}</div>`;
}

// A VTOL is never written without one of its control surfaces or tilt servos
const canSkip = (surface) => !isVtol() || !(isTilt(surface) || PRIMARY_ROLES.includes(surface.role));

/* ---------------- provisional mixer ---------------- */

function provisionalProfiles() {
    const rules = provisionalMixer(W.gen.servoCount);
    return vtolProfiles(W.gen, [rules, rules]);
}

// Setting of a profile (0 airplane, 1 hover) from before the run, once the backup has it
const settingBefore = (i, name) => W.backup?.profiles?.[i].settings[name];

// The timer of a profile the writes go by: as the FC has it now, which the user or an older version of
// this wizard may have changed since the run began. Not known of the other profile: from before the run.
const timerOf = (i) => W.vtol.fc.timers[i] ?? settingBefore(i, TRANSITION_TIMER_SETTING);

// For the CLI lines on the page: as the writes fit them to this FC. Before the backup the timers are
// not known, reading them would need a profile change: without them.
const forThisFc = (profiles) => profiles.map((p, i) => {
    const settings = fitTransition(p.settings, { supported: W.vtol.fc.autotransition, timer: timerOf(i), index: i });
    if (settings[TRANSITION_RAMP] && !W.backup?.profiles) [TRANSITION_RAMP, TRANSITION_TIMER_SETTING].forEach((name) => delete settings[name]);
    return { ...p, settings };
});

// Continuing a run, modes and logic conditions on the FC are replaced (js/vtolWrite.js writeProvisionalVtol)
const contentReboot = () => (W.backup ? warningP(t('servoWizardVtolContinued')) : '') + rebootHtml(t('servoWizardVtolRebootIntro', [W.gen.servoCount, W.gen.vtol.motors.length]),
    [...profileLines(forThisFc(provisionalProfiles())), 'save']);

// A write went wrong. Restored: the run is over, the FC boots with its former outputs, after
// "Propeller removed" on the page of "Abort and restore" if motors lose theirs. Not restored:
// the run stays and offers to continue or restore, now and on the next connection.
async function writeFailed(e) {
    const text = reasonText(e);
    if (e.restored) {
        // the reboot that follows gives the backup's outputs back: an ESC on an output that drives a
        // motor since the last boot, and no more after it, says so; without its backup nothing was written
        const freed = W.backup?.profiles ? motorsFreed([], backupOutputs()) : null;
        if (freed) {
            Object.assign(W, { stopped: 'servoWizardStoppedSaved', page: 'interrupted' });
            W.safety.prop = false;
            try { saveRun('restore'); } catch (failed) { logError(failed); }
            throw new Error(text);
        }
        endRun();
        GUI.log(t('servoWizardVtolNotWritten', [text]));
        await dialog.alert(plain('servoWizardVtolNotWritten', [text]));
        hideView();
        rebootFc();
        return;
    }
    if (e.restoreFailed) {
        W.safety.prop = false; // "Abort and restore" there asks anew
        W.page = 'interrupted';
        throw new Error(plain('servoWizardVtolRestoreFailed', [text, reasonText(e.restoreFailed)]));
    }
    throw new Error(text);
}

async function writeProvisional() {
    if (!provisionalReady()) throw new Error(t('servoWizardVtolPropsReboot'));
    const keep = (backup) => {
        W.backup = backup;
        W.provisionalSaved = true;
        W.provisionalBoot = null; // until both profiles are complete, "continue" starts here
        saveRun('safety');
    };
    try {
        await vtolTask((io) => writeProvisionalVtol({ backup: W.backup, profiles: provisionalProfiles(), keep }, io));
    } catch (e) {
        await writeFailed(e);
        return;
    }
    W.ramDirty = false;
    await markBoot();
    rebootFc();
}

/* ---------------- tilt servos ---------------- */

const POSITIONS = ['horizontal', 'middle', 'vertical', 'rear'];
const FIELDS = POSITIONS.slice(0, 3);
const targetOf = (id, position) => (position === 'rear' ? tiltRear(W.vtol.tilt[id]) : W.vtol.tilt[id][position]);

// [{ id, index, rate, name }] of the identified tilt servos
function tiltServos() {
    return W.assignment.map((a, p) => ({ a, index: p + 1 })).filter(({ a }) => a && isTilt(surfaceById(a.surface)))
        .map(({ a, index }) => ({ id: a.surface, index, rate: a.measured, name: surfaceName(surfaceById(a.surface)) }));
}

// text: HTML, as W.error
function tiltError(text) {
    Object.assign(W.vtol, { unlocked: null, shown: null });
    W.error = text;
    render();
}

// The servos go slowly to targets [{ index, us }], every other one back to where it stood
async function hold(targets) {
    if (W.leaving || W.working || W.page !== 'tilt') return;
    const result = await W.vtol.holder.hold(targets, W.vtol.configs);
    const refused = { armed: 'servoWizardPoseArmed', lost: 'servoWizardPoseLost', noOutput: 'servoDeflectionsNoOutput' }[result];
    if (!refused) return;
    tiltError(t(refused));
    await W.vtol.holder.release();
}
// Without waiting: the page shows what went wrong
function holding(targets) {
    hold(targets).catch((e) => tiltError(esc(reasonText(e))));
}

async function toTilt() {
    await endSession();
    W.vtol.configs = await fcIo.readServoConfig();
    const saved = savedEntry()?.result?.tilt;
    W.vtol.tilt = Object.fromEntries(tiltServos().map((servo) =>
        [servo.id, tiltStart(servo, W.vtol.configs[servo.index].middle, W.vtol.tilt[servo.id], saved?.[servo.id])]));
    Object.assign(W.vtol, { unlocked: null, shown: null, confirmed: {} });
    W.ramDirty = true;
    W.page = 'tilt';
    startWatchdog();
}

// onLost: runs first if the servos are no longer held
async function tiltWatchdog(onLost = () => {}) {
    const state = await W.vtol.holder.watchdog();
    if (state === 'ok' || state === 'idle') return;
    onLost();
    tiltError(t({ released: 'servoWizardPoseArmedReleased', lost: 'servoWizardPoseLost', failed: 'servoWizardWatchdogFailed' }[state]));
}

const isUnlocked = (id, field) => W.vtol.unlocked?.id === id && W.vtol.unlocked.field === field;

// Every button on these pages moves servos, every switch only confirms. A position: its button
// takes the servo there and frees the slider, a second click locks it again
const tiltRow = (id, field) => positionRow({ label: t(`servoWizardVtolPosition_${field}`), open: isUnlocked(id, field), disabled: false,
    value: `data-tilt="${id}" data-tilt-field="${field}"`, set: `data-tilt-set="${id}" data-tilt-set-field="${field}"` });

function contentTilt(step) {
    const rows = POSITIONS.map((p) => ({ move: `data-tilt-show="${p}"`, moving: W.vtol.shown === p, label: t(`servoWizardVtolPosition_${p}`),
        ok: `data-tilt-ok="${p}"`, confirmed: W.vtol.confirmed[p], text: t(p === 'rear' ? 'servoWizardVtolClear' : 'servoWizardCorrect'), locked: W.vtol.shown !== p }));
    return [
        box(step, `${errorHtml()}<p>${t('servoWizardVtolTiltIntro')}</p>`),
        ...tiltServos().map(({ id, index, name }) => box(step, FIELDS.map((field) => tiltRow(id, field)).join('')
            + `<p class="servo-wizard-note" data-tilt-rear="${id}"></p>`, `${name} S${index}`)),
        box(step, `<p>${t('servoWizardVtolTiltCheck')}</p>
          ${checkTable(rows)}
          <div class="servo-wizard-buttons">
            ${redoButton()}
            ${abortButton()}
            ${button('to-control', t(hasMotorStep() ? 'servoWizardNext' : 'servoWizardToControl'), 'modal__button--main')}
          </div>`, t('servoWizardVtolTiltCheckTitle')),
    ].join('');
}

// The values as they are now, in place: a render would end a drag. dragged: range stays until let go
function updateTilt(dragged) {
    const $view = $('#servo-wizard-view');
    Object.entries(W.vtol.tilt).forEach(([id, pos]) => {
        const $inputs = $view.find(`[data-tilt="${id}"]`);
        if (!dragged) $inputs.filter('[type="range"]').attr(sliderRange({ min: pos.horizontal, middle: pos.middle, max: pos.vertical }));
        $inputs.each(function () { this.value = pos[this.dataset.tiltField]; });
        $view.find(`[data-tilt-rear="${id}"]`).text(t('servoWizardVtolRear', [tiltRear(pos)]));
    });
    $view.find('[data-tilt-ok]').each(function () {
        this.checked = !!W.vtol.confirmed[this.dataset.tiltOk];
        this.disabled = W.vtol.shown !== this.dataset.tiltOk;
        $(this).closest('td').toggleClass('is-disabled', this.disabled);
    });
    $view.find('[data-tilt-show]').each(function () { this.classList.toggle('modal__button--main', W.vtol.shown === this.dataset.tiltShow); });
    $view.find('[data-action="to-control"]').toggleClass('is-disabled', !POSITIONS.every((p) => W.vtol.confirmed[p]));
}

function setTilt(input, dragged) {
    const { tilt: id, tiltField: field } = input.dataset;
    if (!isUnlocked(id, field)) return;
    const { index, rate } = tiltServos().find((s) => s.id === id);
    const us = input.value === '' ? NaN : +input.value;
    if (Number.isFinite(us) && us !== W.vtol.tilt[id][field]) {
        W.vtol.tilt[id] = { ...W.vtol.tilt[id], [field]: limitTilt(W.vtol.tilt[id], field, us, rate) };
        W.vtol.confirmed = {}; // of other positions
    }
    updateTilt(dragged);
    holding([{ index, us: W.vtol.tilt[id][field] }]);
}

function unlockTilt(next) {
    W.vtol.holder.cancel();
    W.error = null;
    Object.assign(W.vtol, { unlocked: next, shown: null });
    render();
    if (next) holding([{ index: tiltServos().find((s) => s.id === next.id).index, us: targetOf(next.id, next.field) }]);
    else W.vtol.holder.release().catch((e) => tiltError(t('servoDeflectionsReleaseFailed', [reasonText(e)])));
}

function showTilt(position) {
    W.vtol.holder.cancel();
    W.error = null;
    Object.assign(W.vtol, { unlocked: null, shown: position });
    render();
    holding(tiltServos().map(({ id, index }) => ({ index, us: targetOf(id, position) })));
}

// What the model shows on this page: the tilt servos where they are held (all of them at a shown
// position, the one with an open slider at its position), the others at rest
function tiltModelDeflections() {
    const { shown, unlocked } = W.vtol;
    if (shown) return Object.fromEntries(Object.keys(W.vtol.tilt).map((id) => [id, TILT_POSITIONS[shown]]));
    return unlocked ? { [unlocked.id]: TILT_POSITIONS[unlocked.field] } : {};
}

// Motor step (tabs/servoWizardMotors.js): every tilt servo holds the airplane position, thrust to
// the nose, so the spin of a tilting motor is judged from behind. Throws if they cannot be held.
async function holdAirplane() {
    if (!hasTilt()) return;
    W.vtol.holder.cancel();
    Object.assign(W.vtol, { unlocked: null, shown: 'horizontal' });
    const result = await W.vtol.holder.hold(tiltServos().map(({ id, index }) => ({ index, us: targetOf(id, 'horizontal') })), W.vtol.configs);
    if (result === 'held') return;
    W.vtol.shown = null;
    await W.vtol.holder.release().catch(() => {});
    throw new Error(t({ armed: 'servoWizardPoseArmed', noOutput: 'servoDeflectionsNoOutput' }[result] ?? 'servoWizardPoseLost'));
}

/* ---------------- checks ---------------- */

async function toControl() {
    await W.vtol.holder.release();
    await endSession();
    takeFinal();
    if (!W.mixer.servos.every((s) => !s.tilt || isTiltOrdered(s))) throw new Error(reasonText(differs('servoConfig')));
    W.checks = {};
    W.ramDirty = true;
    saveRun('control');
    W.page = 'control';
    W.pose = new ControlPose(fcIo, W.mixer.servos, { offset: W.driveOffset, scaled: endStopServos(W.gen.surfaces, W.assignment) });
    startWatchdog();
    await showCheck(runChecks()[0].id);
}

const checkName = ({ id, profile }) => `${profileName(profile)}: ${t(`servoWizardCheck_${id.replace(/^hover(.)/, (_, c) => c.toLowerCase())}`)}`;

function contentControl() {
    const checks = runChecks();
    const current = isPosed() && checks.find((c) => c.id === W.reached);
    const moves = current && Object.entries(current.expected).map(([id, dir]) => {
        const s = surfaceById(id);
        return `${surfaceName(s)}: ${t(dirsFor(s).find(([v]) => v === dir)[1])}`;
    });
    return `
    <p>${t('servoWizardVtolControlIntro', [W.driveOffset])}${hasTilt() ? ` ${t('servoWizardVtolControlTilt')}` : ''}</p>
    ${checkTable(checkRows(checks, checkName))}
    ${moves ? `<p class="servo-wizard-hint">${t('servoWizardVtolExpected', [moves.join(', ')])}</p>` : ''}
    ${warningP(t('servoWizardVtolControlMotors'))}
    <div class="servo-wizard-buttons">
      ${redoButton()}
      ${abortButton()}
      ${button('to-apply', t('servoWizardNext'), 'modal__button--main', !checks.every((c) => W.checks[c.id]))}
    </div>
    ${cliBlock(servoLines(runServoConfigs()), 'servoWizardCliRam')}`;
}

/* ---------------- apply ---------------- */

// Warnings of planVtol() somebody has to accept before the profiles are written
const ACCEPT = ['AXIS_NEEDS_THROTTLE', 'SPIN_NO_YAW', 'SPIN_UNBALANCED', 'ROLL_DISTURBS'];

// Channels of mode ranges, as 'CH 7, CH 8'
const channelsOf = (ranges) => [...new Set(ranges.map((r) => r.auxChannelIndex + SW_LIMITS.RC_CHANNEL_MIN))].map((c) => `CH ${c}`).join(', ');
const channelsOfSwitch = ({ current, own }) => (current ? `CH ${current.channel}` : channelsOf(own));
// Seconds as the language writes them: 2.5 s, 2,5 s (the locales are named zh_CN, not zh-CN)
const seconds = (s) => s.toLocaleString(i18n.getCurrentLanguage().replace('_', '-'), { useGrouping: false });

/*
 * A board without the transition controller cannot move the tilt servos and the lift motors that
 * do not tilt together. Switching back to airplane takes effect once the time of the VTOL switch
 * is over (js/vtolSwitch.js timedConditions): its own if it is kept, else what the Modes tab gives it.
 */
function noController({ current }) {
    const motors = hasTilt() && !W.vtol.fc.autotransition ? W.gen.vtol.motors.filter((m) => m.tilt === TILT.NONE && !m.forward) : [];
    if (!motors.length) return [];
    const back = current?.toFixedWing || settingBefore(1, TRANSITION_TIMER_SETTING) * 100 || VTOL_SWITCH_DEFAULTS.toFixedWing;
    const args = [motors.map((m) => motorName(m.id)).join(', '), seconds(back / 1000)];
    return [{ key: 'noController', text: motors.length > 1 ? t('servoWizardVtolAccept_noControllerMotors', args) : t('servoWizardVtolAccept_noController', args) }];
}

// [{ key, text }]: everything to confirm before applying
function confirmations() {
    const sw = switchAfter();
    return [
        ...(isTailsitter(W.build) ? ['experimental'] : []).map((key) => ({ key, text: t(`servoWizardVtolAccept_${key}`) })),
        ...(sw.swapped ? [{ key: 'swapped', text: t('servoWizardVtolAccept_swapped', [channelsOfSwitch(sw)]) }] : []),
        ...noController(sw),
        ...W.gen.problems.filter((p) => ACCEPT.includes(p.code)).map((p) => ({ key: `${p.code}-${p.axis ?? ''}`, text: problemText(p) })),
    ];
}

// The notes on the switch: what stays, what goes, what means the opposite; without any switch the
// model cannot reach hover. A new one is set in the Modes tab, never here.
function switchNotes() {
    const sw = switchAfter();
    const { current, own, found, swapped } = sw;
    if (!found) return warningP(t('servoWizardVtolSwitchHint'));
    const kept = swapped ? warningP(t('servoWizardVtolSwitchSwapped', [channelsOfSwitch(sw)]))
        : noteP(current ? t('servoWizardVtolSwitchKept', [current.channel]) : t('servoWizardVtolSwitchOwn', [channelsOf(own)]));
    // one of ours runs the transition itself
    const atOnce = !current && isTailsitter(W.build) && hadAutotransition(W.backup);
    return kept + (current && own.length ? noteP(t('servoWizardVtolSwitchOwnDropped', [channelsOf(own)])) : '')
        + (atOnce ? warningP(t('servoWizardVtolSwitchAtOnce', [channelsOf(own)])) : '');
}

// Boards with the transition controller: what can still go wrong with settings the wizard leaves alone
function transitionNotes() {
    if (isTailsitter(W.build) || !W.vtol.fc.autotransition) return '';
    const waits = W.vtol.fc.airspeeds.some((v, i) => v > 0 && settingBefore(i, 'mixer_vtol_transition_airspeed_timeout_ms') === 0);
    // of the airplane profile: its timer and ramp run the way to hover
    const { [TRANSITION_RAMP]: ramp, [TRANSITION_TIMER_SETTING]: timer } = forThisFc(finalProfiles())[0].settings;
    const shortest = shortestTimer(ramp);
    return (ramp ? noteP(t('servoWizardVtolTimerLater', [shortest, seconds(shortest / 10), seconds(ramp / 1000), timer, seconds(timer / 10)])) : '') + (waits ? warningP(t('servoWizardVtolAirspeedTimeout')) : '');
}

// Nothing tilts: the timers stay as they are, and the VTOL switch that is written back sets one that
// is 0 (js/vtolSwitch.js prepareProfiles)
const withTimers = (profiles) => profiles.map((p, i) => {
    if (hasTilt() || isTailsitter(W.build) || !W.vtol.fc.autotransition) return p;
    const timer = timerOf(i) || (switchAfter().current ? transitionTimer(i, 0) : 0);
    return timer ? { ...p, settings: { ...p.settings, [TRANSITION_TIMER_SETTING]: timer } } : p;
});

// Not per profile, see js/vtolWrite.js writeFinalVtol
const sharedLines = () => (hasTilt() && W.vtol.fc.autotransition ? Object.entries(FULL_POWER).map(([name, value]) => `set ${name} = ${value}`) : []);

// The settings "Apply" changes besides the mixers, as js/vtolWrite.js writeFinalVtol does
function tuningNote() {
    const profiles = finalProfiles();
    const hover = profiles[1].settings;
    return [t('servoWizardVtolApplyTuning', [t('fixedWingKind_' + fixedWingKind(W.build.tail))]),
        hasTransitionMotor(profiles) && t('servoWizardVtolApplyAirmode'),
        hover[TRANSITION_RAMP] && W.vtol.fc.autotransition && t('servoWizardVtolApplyFullPower'),
        // a switch of ours is written anew with the variant of this build (js/vtolSwitch.js applyVtolSwitch)
        W.vtol.fc.autotransition && (hover.tailsitter_orientation_offset ? t('servoWizardVtolApplyAutotransition')
            : switchAfter().current && t('servoWizardVtolApplyAutotransitionOn'))].filter(Boolean).join(' ');
}

const canApply = () => confirmations().every(({ key }) => W.vtol.accepted[key]);
const finalProfiles = () => vtolProfiles(runGen(), [W.mixer.rules, W.vtol.hover.rules]);

function contentApply() {
    const lines = [...profileLines(withTimers(forThisFc(finalProfiles()))), ...sharedLines(), ...servoLines(runServoConfigs()), ...logicLines(W.lcWrites), 'save'];
    return `
    <p>${t('servoWizardVtolApplySummary', [W.mixer.servos.length, W.mixer.rules.length, W.vtol.hover.rules.length])}</p>
    ${motorTable()}
    ${noteP(t('servoWizardVtolCentre'))}
    ${noteP(t('servoWizardVtolProfileHint'))}
    ${switchNotes()}
    ${transitionNotes()}
    ${W.lc ? spoilerWarnings(W.lc, W.gen.build.channels.spoiler) : ''}
    ${compensationNotes()}
    ${noteP(tuningNote())}
    ${confirmations().map(({ key, text }) => toggleRow('data-accept', key, !!W.vtol.accepted[key], text)).join('')}
    ${noteP(`${W.mixer.servos.length ? `${t('servoWizardVtolApplyThrows')} ` : ''}${t('servoWizardVtolApplyNote')}`)}
    <div class="servo-wizard-buttons">
      ${abortButton()}
      ${button('apply', t('servoWizardApply'), 'modal__button--main', !canApply())}
    </div>
    ${cliBlock(lines, 'servoWizardCliSaved')}`;
}

async function apply() {
    if (!canApply()) return;
    refusePlanErrors();
    const problems = problemTexts(switchProblems()); // of a switch set since the first write
    if (problems.length) throw new Error(problems.join(' '));
    await releasePose();
    await endSession();
    const keep = (backup) => {
        W.backup = backup;
        W.provisionalBoot = null; // interrupted from here on: "continue" starts with the provisional mixer
        saveRun('control');
    };
    try {
        const { tuning, airmode, autotransition, fullPower, tpaOnYaw } = await vtolTask((io) => writeFinalVtol({ backup: W.backup, profiles: finalProfiles(), servoConfigs: runServoConfigs(), conditions: W.lcWrites,
            kind: fixedWingKind(W.build.tail), radio: W.vtol.fc.radio, keep }, io));
        tuning.flatMap(([kind, changes]) => tuningLog(kind, changes, t)).forEach((line) => GUI.log(line));
        if (tpaOnYaw) GUI.log(t('servoWizardVtolTpaOnYaw'));
        if (airmode) GUI.log(t('servoWizardVtolAirmode'));
        if (autotransition) GUI.log(t('servoWizardVtolAutotransition'));
        if (fullPower) GUI.log(t('servoWizardVtolFullPower'));
    } catch (e) {
        await writeFailed(e);
        return;
    }
    // hoverRules: as rules for the airplane, what the next run replaces (takeFinal)
    runApplied({ tilt: W.vtol.tilt, hoverRules: W.vtol.hover.rules.map((r) => [r.target, r.input, r.rate]) });
    rebootFc();
}

/* ---------------- abort ---------------- */

// Leaving or aborting: what the pages hold in RAM goes back, the saved provisional mixer stays
async function restoreServos() {
    await W.vtol.holder.release();
    await writeServoConfigs(W.backup.servoConfig);
    if (!sameConfig(await fcIo.readServoConfig(), W.backup.servoConfig)) throw new Error(t('servoWizardRestoreMismatch', [t('servoWizardPart_servoConfig')]));
    Object.assign(W, { ramDirty: false, pose: null, session: null });
}

// Only offered once the provisional mixer and its backup are saved
async function abort() {
    // "Propellers removed" counts for this try only, and only from the page that asks for it (abortAsks)
    const asked = W.page === 'interrupted';
    const confirmed = !!W.safety.prop;
    W.safety.prop = false;
    // First of all: cut off anywhere from here, the next connection asks (resumePlan; as 'safety' it
    // would open that box as if the run went on) and "continue" starts with the provisional mixer.
    // A store that cannot write must not hold up the stop: the run record of the earlier phase stays then.
    W.provisionalBoot = null;
    try { saveRun('restore'); } catch (e) { logError(e); }
    try {
        await endSession();
        await freeServosDisarmed();
        await restoreServos();
    } catch (e) {
        // tilt servos still held: the page stays with the watchdog that lets them go once armed;
        // else nothing on the old page works any more
        if (W.vtol.holder.held) startWatchdog();
        else W.page = 'interrupted';
        throw e;
    }
    // The tilt servos are free now. A reboot that gives a motor output to a servo waits for
    // "Propellers removed", ticked on that page; stopping never waits
    const asks = abortAsks(asked, confirmed);
    if (asks) {
        W.stopped ||= 'servoWizardStopped';
        W.page = 'interrupted';
        if (asked) throw new Error(freedText(asks));
        return;
    }
    W.stopped = false; // if this fails, the FC has neither mixer complete
    await vtolTask((io) => restoreVtol(W.backup, io)).catch((e) => {
        W.page = 'interrupted';
        throw new Error(plain('servoWizardVtolRestoreFailed', [t('servoWizardAbortRestore'), reasonText(e)]));
    });
    endRun();
    hideView();
    GUI.log(t('servoWizardVtolRestored'));
    rebootFc();
}

/* ---------------- for tabs/servoWizard.js ---------------- */

// Instead of the actions and contents of the same name for an airplane
const VTOL_ACTIONS = {
    'build-next': async () => {
        // the first profile change of the write saves what the Throws Wizard may have left mixed (readBeforeRun);
        // only reads, told as for an airplane
        await writing(async () => refuseMixedThrows({ at: Date.now(), uptime: await readUptime() }));
        startBuildRun();
        toReboot();
    },
    'write-provisional': writeProvisional,
    'to-control': async () => {
        // before the watchdog stops: a session still running keeps it
        if (await fcIo.isArmed()) throw new Error(t('servoWizardArmed'));
        if (W.page === 'motors') refusePlanErrors();
        // without servos (a tail sitter flown by its motors) nothing to check
        if (W.page === 'motors' && !W.gen.servoCount) return motorsToApply();
        if (W.page === 'review' && hasTilt()) return toTilt();
        return W.page !== 'motors' && hasMotorStep() ? toMotors() : toControl();
    },
    redo: async () => {
        // refused while armed before anything is written: the page and its pose stay (identifyAgain)
        if (await fcIo.isArmed()) throw new Error(t('servoWizardArmed'));
        await restoreServos();
        await identifyAgain();
    },
    apply,
    abort,
};
const VTOL_CONTENT = { reboot: contentReboot, control: contentControl, apply: contentApply };

function bindVtol($view) {
    $view.on('change.servoWizard', '[data-motor-pick]', function () {
        W.vtol.motor = this.value;
        render();
    });
    $view.on('change.servoWizard', '[data-motor]', function () {
        const { motors } = W.build.vtol;
        const id = W.vtol.motor ?? layoutMotors()[0].id;
        motors[id] = { ...motors[id], [this.dataset.motor]: this.value };
        render();
    });
    $view.on('change.servoWizard', '[data-keep]', function () {
        const { vtol } = W.build;
        const others = vtol.dropped.filter((id) => id !== this.dataset.keep);
        vtol.dropped = this.checked ? others : [...others, this.dataset.keep];
        render();
    });
    $view.on('click.servoWizard', '[data-pick]', function () { pickSurface(this.dataset.pick); });
    $view.on('input.servoWizard', '[data-tilt][type="range"]', function () { setTilt(this, true); });
    $view.on('change.servoWizard', '[data-tilt]', function () { setTilt(this, false); });
    $view.on('click.servoWizard', '[data-tilt-set]', function () {
        const { tiltSet: id, tiltSetField: field } = this.dataset;
        unlockTilt(isUnlocked(id, field) ? null : { id, field });
    });
    $view.on('click.servoWizard', '[data-tilt-show]', function () { showTilt(this.dataset.tiltShow); });
    $view.on('change.servoWizard', '[data-tilt-ok]', function () {
        W.vtol.confirmed[this.dataset.tiltOk] = this.checked;
        updateTilt();
    });
    $view.on('change.servoWizard', '[data-accept]', function () {
        W.vtol.accepted[this.dataset.accept] = this.checked;
        $view.find('[data-action="apply"]').toggleClass('is-disabled', !canApply());
    });
}

export {
    freshVtol, isVtol, hasTilt, holdAirplane, motorName, SPIN_NAMES, fcVtolSwitch, vtolTask, switchStays, loadVtolState, vtolPreflight, vtolSurfaceName, profileName, problemSubject, canSkip,
    tailRow, surfaceRows, motorRows, tiltSafetyRow, pickButtons, steadyAnswer, contentTilt, updateTilt, tiltModelDeflections, tiltWatchdog, restoreServos,
    bindVtol, VTOL_ACTIONS, VTOL_CONTENT, vtolRebootFrees, vtolAbortFrees,
};
