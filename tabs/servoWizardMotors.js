'use strict';

/*
 * Motor step of the servo wizard (tabs/servoWizard.js), for every build with motors: after the
 * servos (and on a VTOL the tilt positions), before the checks. As the motor reorder dialog
 * (js/motorReorderDialog.js) and with its twitch engine (js/motorTwitch.js): the firmware twitches
 * one motor output after the other, the user clicks the motor on the model (without WebGL its button) and
 * says which way it turns. The build then holds which output drives which motor and the spins
 * (js/servoWizardMotors.js), and the mixers follow both: VTOL in both profiles, two wing motors by
 * their side.
 *
 * Phases: probe -> none (firmware cannot twitch: one line, order and spins stay)
 *               -> warning (props off, Start) -> locating -> done; error: the FC refused a start.
 * Nothing twitches before "props are off" is ticked and Start clicked; never while armed (the FC
 * refuses it); never with MSP_SET_MOTOR. Leaving the step, a key press, closing the wizard or
 * the tab stops it; the firmware ends a sequence by itself 3 s after the last start anyway.
 * A VTOL's tilt servos hold the airplane position meanwhile (holdAirplane).
 */

import { createMotorTwitch, probeMotorWizard } from './../js/motorTwitch';
import { motorTwitchIo, sendMotorStopDirect } from './../js/motorTwitchMsp';
import { isVtol, hasTilt, holdAirplane, motorName } from './servoWizardVtol.js';
import {
    wizardMotors, motorOrderOf, motorPartId, motorOfPart, spinFromSeen, motorViewDirection, withMotorResult,
    spinProblems, spinReversals, twinSameSpin,
} from './../js/servoWizardMotors.js';
import { SPIN } from './../js/vtolMixer.js';
import { isTailsitter } from './../js/servoWizardGenerator.js';
import {
    W, t, fcIo, render, button, helpButton, redoButton, toggleRow, noteP, warningP, errorP, problemText, saveBuild, saveRun, generateForFc, motorPlanFor, endSession, startWatchdog,
} from './servoWizard.js';

const S = {
    phase: null,       // null: not in the step this run
    propsOff: false,
    found: [],         // found[output] = { id, seen, view, spin }
    picked: null,      // motor clicked for the next output, waiting for its direction
    result: null,      // 'measured' | 'kept', for the summary
    cancelProbe: null,
    list: [],          // wizardMotors() of the build, taken when the step begins
    before: [],        // problems of the plan before the step (problemKey)
    buildBefore: null, // the build as the step found it: cancelling goes back to it
};

const motors = () => S.list;
const viewOf = (id) => motors().find((m) => m.id === id)?.view;
const SPINS = [[SPIN.CW, 'servoWizardVtolCw'], [SPIN.CCW, 'servoWizardVtolCcw']];
// The direction question: a tail sitter stands on its tail on the bench, from behind is from below there
const questionOf = (id) => (viewOf(id) === 'behind' && isTailsitter(W.build) ? 'tailsitter' : viewOf(id));

// Where a motor sits: VTOL by its place, an airplane by its side or drive
function placeOf(id) {
    if (isVtol()) return t(`servoWizardVtolPos_${id}`);
    return t({ L: 'servoWizardVtolPos_left', R: 'servoWizardVtolPos_right' }[id] ?? (W.build.drive === 'nose' ? 'servoWizardDriveNose' : 'servoWizardDrivePusher'));
}

// Name of a motor with its output number; while the outputs are being found, the place only
function nameOf(id) {
    if (S.phase === 'locating') return placeOf(id);
    if (isVtol()) return motorName(id);
    return t('servoWizardVtolMotorName', [motorOrderOf(W.build).indexOf(id) + 1, placeOf(id)]);
}

// An airplane only with a motor rule per motor to find: three or more twin rules keep their order
function hasMotorStep() {
    const motors = W.build ? wizardMotors(W.build) : [];
    return motors.length > 0 && (!!W.build.vtol || motorPlanFor(W.build).rules.length === motors.length);
}

/* ---------------- twitch ---------------- */

const wanted = () => (S.phase === 'locating' && S.found.length < motors().length ? S.found.length : -1);

const twitch = createMotorTwitch(motorTwitchIo, {
    wanted,
    repeating: () => S.phase === 'locating',
    onRefused: () => {
        stopTwitch();
        S.phase = 'error';
        render();
    },
});

function onKey(e) {
    // as the reorder dialog: any key but the arrows is an emergency stop
    if (String(e.key).startsWith('Arrow')) return;
    emergencyStop();
}

function stopTwitch() {
    $(document).off('keydown.servoWizardMotors');
    twitch.stop();
}

// Back to the safety question, nothing twitches
function emergencyStop() {
    if (S.phase !== 'locating') return;
    stopMotorStep();
    render();
}

// Leaving the step in any way: nothing may go on twitching. Safe in any state.
function stopMotorStep() {
    if (S.cancelProbe) S.cancelProbe();
    S.cancelProbe = null;
    if (S.phase === 'locating' || twitch.repeatingNow) stopTwitch();
    // back to the safety question: a new start needs the props confirmed again
    if (S.phase === 'locating' || S.phase === 'probe') Object.assign(S, { phase: 'warning', propsOff: false, found: [], picked: null });
}

// Tab change, disconnect: the stop goes to the connection directly (sendMotorStopDirect)
function cleanupMotorStep() {
    const active = S.phase === 'locating' || twitch.repeatingNow;
    stopMotorStep();
    if (active) sendMotorStopDirect();
}

/* ---------------- flow ---------------- */

// From the review (or the tilt positions): the servos back as before, the tilt servos held
// horizontal, then the probe whether the firmware can twitch at all
async function toMotors() {
    // the watchdog on again first: a step that fails leaves the tilt page with servos it may hold
    try {
        await endSession();
    } finally {
        if (hasTilt()) startWatchdog();
    }
    await holdAirplane();
    enterMotors();
}

// Also straight here without servos, after the boot with the provisional mixer
function enterMotors() {
    Object.assign(S, { phase: 'probe', propsOff: false, found: [], picked: null, result: null, list: wizardMotors(W.build),
        before: W.gen.problems.map(problemKey), buildBefore: W.build });
    W.page = 'motors';
    probe();
}

function probe() {
    if (S.cancelProbe) S.cancelProbe();
    S.cancelProbe = probeMotorWizard(motorTwitchIo, (supported) => {
        S.cancelProbe = null;
        if (W.page !== 'motors' || S.phase !== 'probe') return;
        S.phase = supported ? 'warning' : 'none';
        if (!supported) S.result = 'kept';
        render();
    });
}

const canStart = () => W.page === 'motors' && S.propsOff && (S.phase === 'warning' || S.phase === 'error');

async function start() {
    if (!canStart()) return;
    if (await fcIo.isArmed()) throw new Error(t('servoWizardArmed'));
    // arming releases the tilt servos: hold them again
    if (hasTilt()) {
        await holdAirplane();
        startWatchdog();
    }
    // the page may have changed while the FC was asked
    if (!canStart()) return;
    Object.assign(S, { phase: 'locating', found: [], picked: null });
    twitch.reset();
    $(document).off('keydown.servoWizardMotors').on('keydown.servoWizardMotors', onKey);
    twitch.run();
}

function pickMotor(partOrId) {
    if (W.page !== 'motors' || S.phase !== 'locating') return;
    const id = motors().some((m) => m.id === partOrId) ? partOrId : motorOfPart(W.build, partOrId);
    if (!id || S.found.some((f) => f.id === id)) return;
    S.picked = id;
    render();
}

function answer(seen) {
    if (S.phase !== 'locating' || !S.picked) return;
    const view = viewOf(S.picked);
    S.found = [...S.found, { id: S.picked, seen, view, spin: spinFromSeen(seen, view) }];
    S.picked = null;
    if (S.found.length < motors().length) {
        // no stop in between: a start for another output replaces the running sequence
        twitch.start(S.found.length);
        render();
        return;
    }
    stopTwitch();
    try {
        finish();
    } catch (e) {
        resetMotorStep();
        W.error = t('servoWizardErrorGeneric', [e.message]);
    }
    render();
}

// The step as it was entered: nothing twitches, the build from before it, the props to be confirmed again
function resetMotorStep() {
    stopTwitch();
    Object.assign(S, { phase: 'warning', propsOff: false, found: [], picked: null, result: null, list: wizardMotors(S.buildBefore) });
    W.build = S.buildBefore;
    W.gen = generateForFc(W.build);
}

// Cancels the step, not the run: the page stays. What the step had found leaves the run record too,
// or "continue" after an interruption would bring it back.
function cancelMotorStep() {
    resetMotorStep();
    saveBuild(W.build);
    saveRun('identify');
}

// The build takes the wiring and the spins; the plan follows them (VTOL: motor rules and problems)
function finish() {
    // spins and order never change the surfaces: the identification stays valid
    W.build = withMotorResult(W.build, S.found.map(({ id, spin }) => ({ id, spin })));
    W.gen = generateForFc(W.build);
    saveBuild(W.build);
    saveRun('identify');
    Object.assign(S, { phase: 'done', result: 'measured', list: wizardMotors(W.build) });
}

/* ---------------- page ---------------- */

const problemKey = (p) => [p.code, p.axis, p.motor, p.surface].join('|');

// What the measured spins mean for the plan: errors block, warnings come again on apply
function resultProblems() {
    const errors = W.gen.problems.filter((p) => p.severity === 'error');
    const warnings = W.gen.problems.filter((p) => p.severity !== 'error' && (spinProblems([p]).length || !S.before.includes(problemKey(p))));
    const reverse = spinReversals(W.build);
    return [
        ...errors.map((p) => errorP(problemText(p))),
        ...warnings.map((p) => warningP(problemText(p))),
        reverse.length ? (errors.length ? errorP : warningP)(t('servoWizardMotorsReverse', [reverse.map(nameOf).join(', ')])) : '',
        twinSameSpin(W.build) ? warningP(t('servoWizardMotorsSameSpin')) : '',
    ].join('');
}

const seenText = ({ seen, view }) => t(`servoWizardMotorsSeen_${view}`, [t(SPINS.find(([v]) => v === seen)[1])]);

function foundTable() {
    return `<table class="servo-wizard-table"><tr><th>${t('servoWizardOutput')}</th><th>${t('controlAxisMotor')}</th><th>${t('servoWizardMotorsSpin')}</th></tr>
      ${S.found.map((f, i) => `<tr><td>${i + 1}</td><td>${nameOf(f.id)}</td><td>${seenText(f)}</td></tr>`).join('')}</table>`;
}

function locatingHtml() {
    const output = S.found.length + 1;
    const open = motors().filter((m) => !S.found.some((f) => f.id === m.id));
    // the motor is clicked on the 3D model; buttons only where there is none (no WebGL)
    const buttons = W.viewer ? '' : `<div class="servo-wizard-dirs">${open.map((m) =>
        `<a class="modal__button ${S.picked === m.id ? 'modal__button--main' : ''}" data-motor-id="${m.id}">${nameOf(m.id)}</a>`).join('')}</div>`;
    const pick = `<p class="servo-wizard-prompt">${t('motorReorderClickSpinning', [output])}</p>${buttons}`;
    const dir = S.picked ? `<p>${t(`servoWizardMotorsDirection_${questionOf(S.picked)}`, [nameOf(S.picked)])}</p>
      <div class="servo-wizard-dirs">${SPINS.map(([v, key]) => `<a class="modal__button modal__button--main" data-motor-spin="${v}">${t(key)}</a>`).join('')}</div>` : '';
    return `${pick}${dir}${S.found.length ? foundTable() : ''}
      <div class="servo-wizard-buttons">
        ${cancelButton()}
        ${button('motors-stop', t('servoWizardEmergencyStop'), 'modal__button--warning')}
      </div>`;
}

const cancelButton = () => helpButton('motors-cancel', t('servoWizardMotorsCancel'), t('servoWizardMotorsCancelHelp'));

const planError = () => W.gen.problems.some((p) => p.severity === 'error');

// Next: never on while the plan has an error, in any phase (the action refuses it too: refusePlanErrors).
// The abort of the whole run says so here, next to the button that only cancels the step.
const nextButtons = (next, help) => `<div class="servo-wizard-buttons">
      ${W.gen.servoCount ? redoButton() : ''}
      ${button('abort', t('servoWizardMotorsAbortRun'), 'modal__button--warning')}
      ${helpButton('to-control', next, help, 'modal__button--main', planError())}
    </div>`;

function contentMotors() {
    const intro = `<p>${t('servoWizardMotorsIntro')}${hasTilt() ? ` ${t('servoWizardMotorsTilt')}` : ''}</p>`;
    switch (S.phase) {
        case 'probe':
            return noteP(t('servoWizardMotorsChecking'));
        case 'none':
            return noteP(t('servoWizardMotorsNoFirmware')) + nextButtons(t('servoWizardNext'));
        case 'warning':
        case 'error':
            return `${S.phase === 'error' ? errorP(t('motorReorderRefused')) : ''}${intro}
              ${warningP(t('motorReorderRiskNotice'))}
              ${toggleRow('data-motors-props', 'off', S.propsOff, t('motorReorderPropsOff'))}
              <div class="servo-wizard-buttons">${button('motors-start', t('servoWizardStart'), 'modal__button--main', !S.propsOff)}
                ${S.phase === 'error' ? cancelButton() : ''}</div>
              ${nextButtons(t('servoWizardMotorsKeep'), t('servoWizardMotorsKeepHelp'))}`;
        case 'locating':
            return intro + locatingHtml();
        case 'done':
            return `<p>${t('servoWizardMotorsDone')}</p>${foundTable()}${resultProblems()}
              <div class="servo-wizard-buttons">${cancelButton()}</div>
              ${nextButtons(t('servoWizardNext'))}`;
        default:
            return '';
    }
}

function summaryMotors() {
    return S.result === 'measured' ? t('servoWizardSummaryMotors', [S.found.length]) : t('servoWizardSummaryMotorsKept');
}

// Labels of the motors as the model numbers them (output numbers); the step changes them as it goes
function motorLabels() {
    const order = motorOrderOf(W.build);
    const labels = Object.fromEntries(order.map((id, i) => [motorPartId(W.build, id), `M${i + 1}`]));
    if (W.page !== 'motors' || S.phase !== 'locating') return labels;
    order.forEach((id) => { labels[motorPartId(W.build, id)] = null; });
    S.found.forEach((f, i) => { labels[motorPartId(W.build, f.id)] = `M${i + 1}`; });
    if (S.picked) labels[motorPartId(W.build, S.picked)] = `M${S.found.length + 1}`;
    return labels;
}

// What the model shows in the step (the motor labels come with every page: motorLabels): motors clickable while one twitches, a tilting motor also by its
// propeller disc (the click volume of its tilt servo); the picked one marked
function motorModelState(labels) {
    const locating = S.phase === 'locating';
    const tilts = motors().filter((m) => m.tilts).map((m) => `tilt_${m.id}`);
    return { labels, marked: S.picked ? [motorPartId(W.build, S.picked)] : [], deflections: {},
        pick: locating, pickable: locating ? [...motorOrderOf(W.build).map((id) => motorPartId(W.build, id)), ...tilts] : [] };
}

// Camera of the step: along the thrust of the picked motor, from where its direction is judged
const motorDirection = () => (S.phase === 'locating' && S.picked ? motorViewDirection(W.build, viewOf(S.picked)) : null);

function bindMotors($view) {
    $view.on('change.servoWizard', '[data-motors-props]', function () {
        S.propsOff = this.checked;
        $view.find('[data-action="motors-start"]').toggleClass('is-disabled', !S.propsOff);
    });
    $view.on('click.servoWizard', '[data-motor-id]', function () { pickMotor(this.dataset.motorId); });
    $view.on('click.servoWizard', '[data-motor-spin]', function () { answer(this.dataset.motorSpin); });
}

const MOTOR_ACTIONS = {
    'motors-start': start,
    'motors-cancel': cancelMotorStep,
    'motors-stop': async () => emergencyStop(),
};

// The step of this run found the motors; an order kept from an earlier run is no measurement
const sidesFound = () => S.result === 'measured';
// A new run: the step has not been entered (resetRun)
const forgetMotorStep = () => Object.assign(S, { phase: null, result: null });

export {
    hasMotorStep, toMotors, enterMotors, contentMotors, summaryMotors, motorLabels, motorModelState, motorDirection, pickMotor, sidesFound, forgetMotorStep,
    stopMotorStep, cleanupMotorStep, bindMotors, MOTOR_ACTIONS,
};
