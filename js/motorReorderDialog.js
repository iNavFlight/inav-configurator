'use strict';

// "Reorder motors" dialog: finds out which motor output drives which motor on the frame, and which way each motor
// has to turn. It only collects the assignment (output -> position, js/motorReorder.js); the caller passes the
// positions and saves the result. The Outputs tab opens it for multirotor presets (js/motorReorderOutputs.js).
//
// The firmware twitches a motor for MSP2_INAV_MOTOR_WIZARD_START and ends the sequence by itself 2.2 to 3 s after
// the last start, so a lost link or a crashed Configurator cannot leave a motor running. MSP_SET_MOTOR is not used.
//
// The flow and the wording of motorReorderRiskNotice and motorReorderPropsOff (locale/en/messages.json) are adapted
// from Betaflight Configurator, GPL-3.0-or-later, commit 95db6d4,
// src/components/dialogs/MotorOutputReorderingDialog.vue. Changed for INAV in December 2026.

import GUI from './gui';
import i18n from './localization';
import { TEST_SEQUENCE_MS, probeMotorWizard, createMotorTwitch } from './motorTwitch';
import { motorTwitchIo, sendMotorStopDirect } from './motorTwitchMsp';
import jBox from 'jbox';
import dialogHtml from './motorReorderDialog.html?raw';

const PHASE = {
    CLOSED: 'closed',
    WARNING: 'warning',
    LOCATING: 'locating',
    DONE: 'done',
    ROTATION: 'rotation',
    SAVING: 'saving',
    ERROR: 'error',
};

const state = {
    firmwareSupport: false,
    cancelProbe: null,
    testTimer: null,
    modal: null,
    $content: null,
    source: null,             // what the caller passed to open()
    phase: PHASE.CLOSED,
    assignment: [],           // output -> position, filled in the order of the outputs
    testOutput: -1,           // output started by a click on the finished picture
    rotationOutput: -1,       // output whose direction is being checked
    rotationSeen: -1,         // the rotation check has shown the outputs up to this one
};

// Motors twitch in these phases, or can be made to
const motorsMayMove = () => [PHASE.LOCATING, PHASE.DONE, PHASE.ROTATION].includes(state.phase);

// Save comes with the last motor of the rotation check, and stays when the user goes back to an earlier one
function canSave() {
    return state.phase === PHASE.ROTATION ? state.rotationSeen === state.source.positions.length - 1 :
        state.phase === PHASE.DONE && !state.source.directions;
}

// A click on the picture runs its motor again. The rotation check allows it for the motors it has shown, so none is skipped
const canRunAgain = output => state.phase === PHASE.DONE || (state.phase === PHASE.ROTATION && output <= state.rotationSeen);

// Finds out whether the firmware knows the motor wizard commands (js/motorTwitch.js). The Outputs tab runs this
// before it reads the motor values: a sequence still running from an earlier visit would look like a motor test
// there, and the tab would keep it running.
function probeFirmware(done) {
    state.cancelProbe = probeMotorWizard(motorTwitchIo, supported => {
        state.firmwareSupport = supported;
        done();
    });
}

// The output that should be twitching right now, -1 for none.
function wantedOutput() {
    switch (state.phase) {
        case PHASE.LOCATING: return state.assignment.length;
        case PHASE.DONE: return state.testOutput;
        case PHASE.ROTATION: return state.rotationOutput;
        default: return -1;
    }
}

// Starts, repeats while the motors twitch, corrects a late reply; a refusal (armed, invalid index or no firmware
// support) is said and everything stands still.
const twitch = createMotorTwitch(motorTwitchIo, {
    wanted: wantedOutput,
    repeating: () => state.phase === PHASE.LOCATING || state.phase === PHASE.ROTATION,
    onRefused: () => showError('motorReorderRefused'),
});

function stopMotors() {
    state.testOutput = -1;
    twitch.stop();
}

function showScreen(phase) {
    state.phase = phase;
    // Not to be closed while saving: the page behind it could save half of the rules
    state.modal[phase === PHASE.SAVING ? 'disable' : 'enable']();
    // The boxes around the buttons are hidden, because .modal__button overrides .is-hidden (main.css)
    const show = (id, visible) => $(id).toggleClass('is-hidden', !visible);
    show('#motor-reorder-warning', phase === PHASE.WARNING);
    show('#motor-reorder-main', phase !== PHASE.WARNING);
    show('#motor-reorder-save-box', canSave());
    show('#motor-reorder-rotation-box', phase === PHASE.DONE && state.source.directions);
    show('#motor-reorder-next-box', phase === PHASE.ROTATION && !canSave());
    show('#motor-reorder-rotation-note', phase === PHASE.ROTATION);
    show('#motor-reorder-rerun-note', phase === PHASE.DONE && state.source.rerunNoteKey);
    show('#motor-reorder-start-over-box', phase !== PHASE.WARNING && phase !== PHASE.SAVING);
    show('#motor-reorder-error', phase === PHASE.ERROR);
    updateTargets();
}

function showError(messageKey) {
    stopMotors();
    $('#motor-reorder-error strong').text(i18n.getMessage(messageKey));
    showScreen(PHASE.ERROR);
}

function showWarning() {
    $('#motor-reorder-props-off').prop('checked', false);
    $('#motor-reorder-start').addClass('modal__button--disabled');
    showScreen(PHASE.WARNING);
}

function buildTargets() {
    const $frame = $('#motor-reorder-frame');
    $frame.find('.wizard-position-btn').remove();
    state.source.positions.forEach(function (pos, i) {
        $('<div class="wizard-position-btn"></div>')
            .attr('data-position', i)
            .css({ left: pos.x, top: pos.y })
            .append('<span class="position-label"></span>')
            .appendTo($frame);
    });
}

function updateTargets() {
    const output = wantedOutput();
    $('#motor-reorder-frame .wizard-position-btn').each(function (position) {
        const assignedOutput = state.assignment.indexOf(position);
        const assigned = assignedOutput !== -1;
        const clickable = canRunAgain(assignedOutput);
        // The rotation check leaves the motors it has not shown yet grey
        const green = state.phase === PHASE.ROTATION ? clickable : assigned;
        // The motor being checked looks like one that is waiting for its click; .assigned would win in mixer.css
        const checking = clickable && assignedOutput === output;
        $(this)
            .toggleClass('assigned', green && !checking)
            .toggleClass('waiting', (state.phase === PHASE.LOCATING && !assigned) || checking)
            .toggleClass('testable', clickable)
            .find('.position-label').text(assigned ? assignedOutput + 1 : '');
    });
    $('#motor-reorder-hint').text(hint(output));
}

function hint(output) {
    switch (state.phase) {
        case PHASE.LOCATING: return i18n.getMessage('motorReorderClickSpinning', [output + 1]);
        case PHASE.DONE: return i18n.getMessage(state.source.directions ? 'motorReorderDoneRotation' : 'motorReorderDone');
        case PHASE.ROTATION: return rotationHint(output);
        case PHASE.SAVING: return i18n.getMessage('motorReorderSaving');
        default: return '';
    }
}

function rotationHint(output) {
    const direction = state.source.directions[state.assignment[output]];
    const key = {
        cw: 'motorReorderRotationCw',
        ccw: 'motorReorderRotationCcw',
    }[direction] || 'motorReorderRotationAny';
    return i18n.getMessage(key, [output + 1]);
}

function startLocating() {
    state.assignment = [];
    state.rotationSeen = -1;
    showScreen(PHASE.LOCATING);
    twitch.run();
}

function checkRotation(output) {
    state.testOutput = -1;
    state.rotationOutput = output;
    state.rotationSeen = Math.max(state.rotationSeen, output);
    showScreen(PHASE.ROTATION);
    twitch.run();
}

function locate(position) {
    if (state.assignment.includes(position)) {
        return;
    }
    state.assignment.push(position);
    if (state.assignment.length === state.source.positions.length) {
        stopMotors();
        showScreen(PHASE.DONE);
    } else {
        // A start for another output replaces the running sequence, so no stop in between
        twitch.start(wantedOutput());
        updateTargets();
    }
}

// Runs a motor of the finished picture once more, for one sequence.
function testMotor(output) {
    state.testOutput = output;
    twitch.start(output);
    updateTargets();
    clearTimeout(state.testTimer);
    state.testTimer = setTimeout(function () {
        if (state.phase === PHASE.DONE) {
            state.testOutput = -1;
            updateTargets();
        }
    }, TEST_SEQUENCE_MS);
}

function onTargetClicked(position) {
    const output = state.assignment.indexOf(position);
    if (state.phase === PHASE.LOCATING) {
        locate(position);
    } else if (canRunAgain(output)) {
        (state.phase === PHASE.DONE ? testMotor : checkRotation)(output);
    }
}

async function save() {
    if (!canSave()) {
        return;
    }
    stopMotors();
    showScreen(PHASE.SAVING);

    const { source } = state;
    const stillSaving = () => state.phase === PHASE.SAVING && state.source === source;
    try {
        await source.save(state.assignment, stillSaving);
    } catch (error) {
        console.error(error);
        if (stillSaving()) {
            showError(error.key ?? 'motorReorderSaveFailed');
        }
        return;
    }
    if (stillSaving()) {
        state.phase = PHASE.CLOSED;
        state.modal.enable().close();
        source.afterSave();
    }
}

function onOpen() {
    const { source } = state;
    state.assignment = [];
    twitch.reset();
    source.onOpen();

    $('#motor-reorder-save-step').text(i18n.getMessage(source.saveStepKey));
    $('#motor-reorder-explanation').text(i18n.getMessage(source.explanationKey));
    $('#motor-reorder-rerun-note').text(source.rerunNoteKey ? i18n.getMessage(source.rerunNoteKey) : '');
    $('#motor-reorder-img').attr('src', source.image);
    buildTargets();
    showWarning();

    $(document).on('keydown.motorReorder', onKeyDown);
}

function onClose() {
    $(document).off('keydown.motorReorder');
    if (state.phase !== PHASE.CLOSED) {
        stopMotors();
        state.phase = PHASE.CLOSED;
    }
    state.source?.onClose();
    state.source = null;
}

// Any key but the arrows while motors may move is an emergency stop and goes back to the safety screen.
function onKeyDown(event) {
    if (state.phase === PHASE.SAVING) {
        event.preventDefault();     // no way to the page behind it with the Tab key either
    } else if (event.key === 'Escape') {
        state.modal.close();
    } else if (motorsMayMove() && !event.key.startsWith('Arrow')) {
        stopMotors();
        showWarning();
    }
}

// Every click checks the phase: a key pressed on a button stops the motors first, then its click arrives.
function bindDialog() {
    const onClick = (button, allowed, action) => $(button).on('click', function (event) {
        event.preventDefault();
        // The second click of a double click would hit the button that took the place of the first one: Save after "Next motor"
        if (allowed() && !(event.detail > 1)) {
            action();
        }
    });
    const $propsOff = $('#motor-reorder-props-off');
    $propsOff.on('change', function () {
        $('#motor-reorder-start').toggleClass('modal__button--disabled', !$propsOff.is(':checked'));
    });
    onClick('#motor-reorder-start', () => state.phase === PHASE.WARNING && $propsOff.is(':checked'), startLocating);
    onClick('#motor-reorder-start-over', () => motorsMayMove() || state.phase === PHASE.ERROR, startLocating);
    onClick('#motor-reorder-rotation', () => state.phase === PHASE.DONE, () => checkRotation(0));
    onClick('#motor-reorder-next', () => state.phase === PHASE.ROTATION, () => checkRotation(state.rotationOutput + 1));
    onClick('#motor-reorder-save', canSave, save);
    $('#motor-reorder-frame').on('click', '.wizard-position-btn', function () {
        onTargetClicked(Number($(this).attr('data-position')));
    });
}

function createModal() {
    state.$content = $(dialogHtml).appendTo('body');
    i18n.localize();
    GUI.switchery();
    bindDialog();

    state.modal = new jBox('Modal', {
        width: 500,
        height: 580,    // the rotation check is higher than the Mixer Wizard
        closeButton: 'title',
        closeOnEsc: true,
        closeOnClick: 'overlay',
        animation: false,
        title: i18n.getMessage('motorReorderOpen'),
        content: state.$content,
        onOpen: onOpen,
        onClose: onClose,
    });
}

// Opens the dialog.
//   source.positions     click targets [{x, y}], px in a 200 x 200 frame; index p is position p of the assignment
//   source.image         picture under the targets (URL)
//   source.saveStepKey   message key of the 4th safety step: what saving does
//   source.explanationKey  message key of the text under the steps
//   source.rerunNoteKey  optional message key of a note on the finished picture
//   source.directions    optional, per position: 'cw', 'ccw' (seen from above) or null for "either way". With it the
//                        dialog checks the direction of every motor before Save.
//   source.save(assignment, stillSaving)
//                        returns a Promise; reject with an error that has the message key as `key`. stillSaving()
//                        turns false when the tab was left meanwhile: write nothing then.
//   source.afterSave()   runs after a successful save closed the dialog
//   source.onOpen(), source.onClose()
function open(source) {
    if (isOpen()) {
        return;
    }
    if (!state.modal) {
        createModal();
    }
    state.source = source;
    state.modal.open();
}

const isOpen = () => state.phase !== PHASE.CLOSED;

// For the opening tab's cleanup, on a tab change and on disconnect (js/motorTwitchMsp.js sendMotorStopDirect)
function cleanup() {
    const wasOpen = isOpen();
    twitch.stopRepeating();
    state.cancelProbe?.();
    state.phase = PHASE.CLOSED;
    state.source = null;

    if (wasOpen) {
        sendMotorStopDirect();
    }
    if (state.modal) {
        $(document).off('keydown.motorReorder');
        state.modal.enable().destroy();
        state.modal = null;
        state.$content.remove();
    }
}

const firmwareSupport = () => state.firmwareSupport;

export default { probeFirmware, firmwareSupport, open, isOpen, cleanup };
