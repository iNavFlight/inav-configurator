'use strict';

// Betaflight-style "Reorder motors" dialog: finds out which motor output drives
// which motor on the frame. The Outputs tab offers it for multirotor presets
// (js/motorReorderOutputs.js), as an alternative to the Mixer Wizard in the Mixer
// tab, which stays as it is. Any other caller can open it with its own positions
// and its own way of saving, e.g. a VTOL setup that writes both mixer profiles.
//
// The flow and the wording of two safety texts (motorReorderRiskNotice and
// motorReorderPropsOff in locale/en/messages.json) are adapted from the "Reorder
// motors" dialog of Betaflight Configurator, GPL-3.0-or-later, commit 95db6d4,
// src/components/dialogs/MotorOutputReorderingDialog.vue. Changed for INAV in
// December 2026, the code is written new. Flow:
//   1. safety screen; nothing moves until "props are off" is ticked and Start clicked
//   2. one motor output twitches at a time, the user clicks where it sits on the frame
//   3. when every output has its place: Save, or Start over without closing the dialog
//   4. if the caller knows the direction of each motor: one motor after the other
//      twitches again and the dialog says which way it has to turn; a note says how
//      to fix one that turns the other way (swap two motor wires or reverse it in
//      the ESC firmware). Save comes after the last motor.
//
// Unlike Betaflight nothing spins continuously and MSP_SET_MOTOR is never used: the
// firmware twitches the motor for MSP2_INAV_MOTOR_WIZARD_START (iNavFlight/inav#12247)
// and ends the sequence by itself 2.2 to 3 s after the last start, so a lost link or
// a crashed Configurator cannot leave a motor running. While the user is still
// looking, the start is repeated well inside that limit.
//
// The dialog only collects the assignment (output -> position, js/motorReorder.js)
// and hands it to the caller's save().

import MSP from './msp';
import MSPCodes from './msp/MSPCodes';
import GUI from './gui';
import i18n from './localization';
import CONFIGURATOR from './data_storage';
import {
    assignPosition, nextUnassignedOutput, isCompleteAssignment, isValidMotorPositions,
} from './motorReorder';
import jBox from 'jbox';
import dialogHtml from './motorReorderDialog.html?raw';

// Repeat interval for the start while the user looks for the motor. The firmware
// ends a sequence 2.2 s after the start at the earliest (cycle 800 ms, limit 3000 ms
// counted from the cycle the last start fell into: mixer.h MOTOR_WIZARD_*), so this
// leaves a full second of margin for MSP latency.
const RESTART_MS = 1000;

// Longest a single start keeps a motor twitching (MOTOR_WIZARD_DURATION_MS).
const TEST_SEQUENCE_MS = 3000;

// No reply to the probe within this time counts as "firmware cannot do it".
const PROBE_TIMEOUT_MS = 3000;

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
    firmwareSupport: null,    // probe result: null = unknown, true, false
    probeTimer: null,
    modal: null,
    $content: null,
    source: null,             // what the caller passed to open()
    phase: PHASE.CLOSED,
    assignment: [],           // output -> position
    testOutput: -1,           // output started by a click on the finished image
    rotationOutput: -1,       // output whose direction is being checked
    rotationSeenAll: false,   // the last motor was shown once, so Save may come
    repeatTimer: null,
    startSentAt: 0,           // a start is waiting for its reply since then, 0 = none
};

function motorCount() {
    return state.source ? state.source.positions.length : 0;
}

// The caller gave a direction (or null for "any") for every position.
function hasRotationCheck() {
    return Boolean(state.source) && Array.isArray(state.source.directions) &&
        state.source.directions.length === motorCount();
}

function isLastRotationOutput() {
    return state.rotationOutput === motorCount() - 1;
}

// Save appears with the last motor and stays when the user goes back to recheck one.
function canSaveAfterRotation() {
    return state.phase === PHASE.ROTATION && state.rotationSeenAll;
}

// Asks the firmware whether it knows the motor wizard commands. A stop is harmless
// either way: firmware with #12247 answers it normally, older firmware answers
// "unsupported". Firmware version numbers cannot tell: next-10.1 with and without
// #12247 both report 10.0.0.
// The Outputs tab runs it in its load chain before it reads the motor values, so a
// sequence still running from an earlier visit is over by then and cannot be
// mistaken for a motor test that the tab would pick up and keep running.
function probeFirmware(done) {
    let settled = false;
    const finish = function (supported) {
        if (settled) {
            return;
        }
        settled = true;
        clearTimeout(state.probeTimer);
        state.firmwareSupport = supported;
        if (done) {
            done();
        }
    };
    state.firmwareSupport = null;
    clearTimeout(state.probeTimer);
    // No answer counts as "cannot", and the caller goes on
    state.probeTimer = setTimeout(function () {
        finish(false);
    }, PROBE_TIMEOUT_MS);

    MSP.send_message(MSPCodes.MSP2_INAV_MOTOR_WIZARD_STOP, false, false, function (resp) {
        finish(Boolean(resp) && !resp.error);
    });
}

/*
 * Talking to the firmware
 */

function sendStop() {
    MSP.send_message(MSPCodes.MSP2_INAV_MOTOR_WIZARD_STOP, false, false);
}

// The output that should be twitching right now, -1 for none.
function wantedOutput() {
    if (state.phase === PHASE.LOCATING) {
        return nextUnassignedOutput(state.assignment, motorCount());
    }
    if (state.phase === PHASE.DONE) {
        return state.testOutput;
    }
    if (state.phase === PHASE.ROTATION) {
        return state.rotationOutput;
    }
    return -1;
}

// Phases in which the wanted motor keeps twitching until the user moves on.
function isRepeatingPhase() {
    return state.phase === PHASE.LOCATING || state.phase === PHASE.ROTATION;
}

// A start is lost for good after the MSP queue's last retry; until then a second
// one would collide with it in the queue's deduplication and arrive late.
function startLostAfterMs() {
    const perTry = CONFIGURATOR.connection ? CONFIGURATOR.connection.getTimeout() : 6000;
    return perTry * 6;
}

function sendStart(output) {
    // Only one start in flight. The reply handler sends the next one if the
    // wanted motor changed meanwhile, so nothing is lost by waiting.
    if (state.startSentAt && Date.now() - state.startSentAt < startLostAfterMs()) {
        return;
    }
    state.startSentAt = Date.now();
    MSP.send_message(MSPCodes.MSP2_INAV_MOTOR_WIZARD_START, [output], false, function (resp) {
        onStartReply(output, resp);
    });
}

function onStartReply(output, resp) {
    state.startSentAt = 0;
    if (!resp) {
        return;     // the queue gave up; the repeat timer tries again
    }
    const wanted = wantedOutput();
    if (resp.error) {
        // Armed, invalid index or no firmware support: say so and stand still.
        if (wanted !== -1) {
            showError('motorReorderRefused');
        }
        return;
    }
    // The queue can deliver a start after the dialog moved on. Correct the FC
    // as soon as the reply shows it.
    if (wanted === -1) {
        sendStop();
    } else if (wanted !== output) {
        sendStart(wanted);
    }
}

function startRepeating() {
    stopRepeating();
    state.repeatTimer = setInterval(function () {
        if (isRepeatingPhase()) {
            const output = wantedOutput();
            if (output !== -1) {
                sendStart(output);
            }
        }
    }, RESTART_MS);
}

function stopRepeating() {
    if (state.repeatTimer) {
        clearInterval(state.repeatTimer);
        state.repeatTimer = null;
    }
}

// Stops everything the dialog may have started. Safe to call in any state.
function stopMotors() {
    stopRepeating();
    state.testOutput = -1;
    sendStop();
}

/*
 * Dialog screens
 */

function showScreen(phase) {
    state.phase = phase;
    // Not to be closed while saving: the page behind it could save half of the rules
    state.modal[phase === PHASE.SAVING ? 'disable' : 'enable']();
    $('#motor-reorder-warning').toggleClass('is-hidden', phase !== PHASE.WARNING);
    $('#motor-reorder-main').toggleClass('is-hidden', phase === PHASE.WARNING);
    // The wrappers are hidden, not the buttons: .modal__button sets display: block
    // after .is-hidden in main.css. Same pattern as the Mixer Wizard's sections.
    const rotationCheck = hasRotationCheck();
    $('#motor-reorder-save-box').toggleClass('is-hidden', !(
        (phase === PHASE.DONE && !rotationCheck) || canSaveAfterRotation()));
    $('#motor-reorder-rotation-box').toggleClass('is-hidden', !(phase === PHASE.DONE && rotationCheck));
    $('#motor-reorder-next-box').toggleClass('is-hidden', !(phase === PHASE.ROTATION && !isLastRotationOutput()));
    $('#motor-reorder-rotation-note').toggleClass('is-hidden', phase !== PHASE.ROTATION);
    $('#motor-reorder-rerun-note').toggleClass('is-hidden', phase !== PHASE.DONE || !state.source.rerunNoteKey);
    $('#motor-reorder-start-over-box').toggleClass('is-hidden', phase === PHASE.WARNING || phase === PHASE.SAVING);
    if (phase !== PHASE.ERROR) {
        $('#motor-reorder-error').addClass('is-hidden').find('strong').text('');
    }
    updateTargets();
}

function showError(messageKey) {
    stopMotors();
    showScreen(PHASE.ERROR);
    $('#motor-reorder-error').removeClass('is-hidden').find('strong').text(i18n.getMessage(messageKey));
    $('#motor-reorder-hint').text('');
}

// The click targets are the Mixer Wizard's position buttons (tabs/mixer.js
// buildPositionButtons, src/css/tabs/mixer.css), so both dialogs look the same.
// They are 42 x 42 px (36 px plus the 3 px border); on the coaxial pictures upper
// and lower targets are at least 45 px apart, so they do not overlap.
const TARGET_HALF = 21;

function buildTargets() {
    const $frame = $('#motor-reorder-frame');
    $frame.find('.wizard-position-btn').remove();
    state.source.positions.forEach(function (pos, i) {
        $('<div class="wizard-position-btn"></div>')
            .attr('data-position', i)
            .css({ left: (pos.x - TARGET_HALF) + 'px', top: (pos.y - TARGET_HALF) + 'px' })
            .append('<span class="position-label"></span>')
            .appendTo($frame);
    });
}

function updateTargets() {
    const output = wantedOutput();
    $('#motor-reorder-frame .wizard-position-btn').each(function () {
        const position = parseInt($(this).attr('data-position'), 10);
        const assignedOutput = state.assignment.indexOf(position);
        const assigned = assignedOutput !== -1;
        // On the finished picture the motor that is checked once more shows the
        // Mixer Wizard's "waiting" look while it twitches (.assigned would win in
        // mixer.css, so it is taken off for that time).
        const clickable = state.phase === PHASE.DONE || state.phase === PHASE.ROTATION;
        const checking = clickable && assigned && assignedOutput === output;
        $(this)
            .toggleClass('assigned', assigned && !checking)
            .toggleClass('waiting', (state.phase === PHASE.LOCATING && !assigned) || checking)
            .toggleClass('testable', clickable)
            .find('.position-label').text(assigned ? assignedOutput + 1 : '');
    });

    if (state.phase === PHASE.LOCATING) {
        $('#motor-reorder-hint').text(i18n.getMessage('motorReorderClickSpinning', [output + 1]));
    } else if (state.phase === PHASE.DONE) {
        $('#motor-reorder-hint').text(i18n.getMessage(hasRotationCheck() ? 'motorReorderDoneRotation' : 'motorReorderDone'));
    } else if (state.phase === PHASE.ROTATION) {
        $('#motor-reorder-hint').text(rotationHint(output));
    } else if (state.phase === PHASE.SAVING) {
        $('#motor-reorder-hint').text(i18n.getMessage('motorReorderSaving'));
    }
}

// The direction comes with the position the output was clicked on.
function rotationHint(output) {
    const direction = state.source.directions[state.assignment[output]];
    const key = {
        cw: 'motorReorderRotationCw',
        ccw: 'motorReorderRotationCcw',
    }[direction] || 'motorReorderRotationAny';
    return i18n.getMessage(key, [output + 1]);
}

function startRotation() {
    state.testOutput = -1;
    state.rotationSeenAll = false;
    showRotationOutput(0);
    startRepeating();
}

function showRotationOutput(output) {
    state.rotationOutput = output;
    state.rotationSeenAll = state.rotationSeenAll || isLastRotationOutput();
    showScreen(PHASE.ROTATION);
    sendStart(output);
}

function startLocating() {
    state.assignment = [];
    state.testOutput = -1;
    showScreen(PHASE.LOCATING);
    sendStart(wantedOutput());
    startRepeating();
}

function onTargetClicked(position) {
    if (state.phase === PHASE.LOCATING) {
        const next = assignPosition(state.assignment, motorCount(), position);
        if (next === state.assignment) {
            return;     // position taken or not a valid click
        }
        state.assignment = next;
        const output = wantedOutput();
        if (output === -1) {
            stopMotors();
            showScreen(PHASE.DONE);
        } else {
            // No stop in between: a start for another output replaces the running
            // sequence, so the next motor follows at once.
            sendStart(output);
            updateTargets();
        }
    } else if (state.phase === PHASE.ROTATION) {
        // Back to a motor, e.g. after its wires were swapped
        const output = state.assignment.indexOf(position);
        if (output !== -1 && output !== state.rotationOutput) {
            showRotationOutput(output);
        }
    } else if (state.phase === PHASE.DONE) {
        // As in Betaflight: a click on the finished image runs that motor once more,
        // here for one firmware-timed sequence, so the pilot can check the result.
        const output = state.assignment.indexOf(position);
        if (output !== -1) {
            state.testOutput = output;
            sendStart(output);
            updateTargets();
            // The firmware ends the sequence by itself; drop the mark with it.
            setTimeout(function () {
                if (state.phase === PHASE.DONE && state.testOutput === output) {
                    state.testOutput = -1;
                    updateTargets();
                }
            }, TEST_SEQUENCE_MS);
        }
    }
}

function save() {
    const fromDone = state.phase === PHASE.DONE && !hasRotationCheck();
    const fromRotation = canSaveAfterRotation();
    if (!(fromDone || fromRotation) || !isCompleteAssignment(state.assignment, motorCount())) {
        return;
    }
    stopMotors();
    showScreen(PHASE.SAVING);

    const source = state.source;
    const stillSaving = () => state.phase === PHASE.SAVING && state.source === source;

    let saving;
    try {
        saving = Promise.resolve(source.save(state.assignment.slice(), stillSaving));
    } catch (error) {
        saving = Promise.reject(error);
    }
    saving.then(function () {
        if (!stillSaving()) {
            return;
        }
        state.phase = PHASE.CLOSED;
        state.modal.enable().close();
        if (source.afterSave) {
            source.afterSave();
        }
    }, function (error) {
        if (!stillSaving()) {
            return;
        }
        // save() rejects with a message key; anything else is a plain failure.
        showError(typeof error === 'string' ? error : 'motorReorderSaveFailed');
    });
}

function onOpen() {
    state.assignment = [];
    state.testOutput = -1;
    state.rotationOutput = -1;
    state.startSentAt = 0;

    if (state.source.onOpen) {
        state.source.onOpen();
    }

    $('#motor-reorder-save-step').text(i18n.getMessage(state.source.saveStepKey));
    $('#motor-reorder-explanation').text(state.source.explanationKey ? i18n.getMessage(state.source.explanationKey) : '')
        .toggleClass('is-hidden', !state.source.explanationKey);
    $('#motor-reorder-rerun-note').text(state.source.rerunNoteKey ? i18n.getMessage(state.source.rerunNoteKey) : '');
    $('#motor-reorder-props-off').prop('checked', false);
    $('#motor-reorder-start').addClass('modal__button--disabled');
    $('#motor-reorder-img').attr('src', state.source.image || '').toggleClass('is-hidden', !state.source.image);
    buildTargets();
    showScreen(PHASE.WARNING);

    $(document).on('keydown.motorReorder', onKeyDown);
}

function onClose() {
    $(document).off('keydown.motorReorder');
    if (state.phase !== PHASE.CLOSED) {
        stopMotors();
    }
    state.phase = PHASE.CLOSED;
    const source = state.source;
    state.source = null;
    if (source && source.onClose) {
        source.onClose();
    }
}

// As in Betaflight: any key but the arrows while motors may move is an emergency
// stop and goes back to the safety screen; Esc closes the dialog.
function onKeyDown(event) {
    if (state.phase === PHASE.SAVING) {
        event.preventDefault();     // no way to the page behind it with the Tab key either
        return;
    }
    if (event.key === 'Escape') {
        state.modal.close();
        return;
    }
    if (String(event.key).startsWith('Arrow')) {
        return;
    }
    if (state.phase === PHASE.LOCATING || state.phase === PHASE.DONE || state.phase === PHASE.ROTATION) {
        stopMotors();
        $('#motor-reorder-props-off').prop('checked', false);
        $('#motor-reorder-start').addClass('modal__button--disabled');
        showScreen(PHASE.WARNING);
    }
}

function bindDialog() {
    $('#motor-reorder-props-off').on('change', function () {
        $('#motor-reorder-start').toggleClass('modal__button--disabled', !$(this).is(':checked'));
    });
    $('#motor-reorder-start').on('click', function (event) {
        event.preventDefault();
        if (state.phase === PHASE.WARNING && $('#motor-reorder-props-off').is(':checked')) {
            startLocating();
        }
    });
    $('#motor-reorder-start-over').on('click', function (event) {
        event.preventDefault();
        if (state.phase === PHASE.LOCATING || state.phase === PHASE.DONE || state.phase === PHASE.ROTATION ||
            state.phase === PHASE.ERROR) {
            stopRepeating();
            startLocating();
        }
    });
    $('#motor-reorder-rotation').on('click', function (event) {
        event.preventDefault();
        if (state.phase === PHASE.DONE && hasRotationCheck()) {
            startRotation();
        }
    });
    $('#motor-reorder-next').on('click', function (event) {
        event.preventDefault();
        if (state.phase === PHASE.ROTATION && !isLastRotationOutput()) {
            showRotationOutput(state.rotationOutput + 1);
        }
    });
    $('#motor-reorder-save').on('click', function (event) {
        event.preventDefault();
        save();
    });
    $('#motor-reorder-frame').on('click', '.wizard-position-btn', function () {
        onTargetClicked(parseInt($(this).attr('data-position'), 10));
    });
}

// The dialog brings its own content (js/motorReorderDialog.html), so it does not
// depend on the tab that opens it.
function createModal() {
    state.$content = $(dialogHtml).appendTo('body');
    state.$content.find('[data-i18n]').each(function () {
        $(this).html(i18n.getMessage($(this).data('i18n')));
    });
    GUI.switchery();
    bindDialog();

    state.modal = new jBox('Modal', {
        width: 500,     // same size as the Mixer Wizard
        height: 560,
        closeButton: 'title',
        closeOnEsc: true,
        closeOnClick: 'overlay',
        animation: false,
        title: i18n.getMessage('motorReorderTitle'),
        content: state.$content,
        onOpen: onOpen,
        onClose: onClose,
    });
}

// MSPv2 request without payload, framed like MSP.send_message() does it.
function mspV2Frame(code) {
    const frame = [0x24, 0x58, 0x3C, 0, code & 0xFF, (code >> 8) & 0xFF, 0, 0];
    let crc = 0;
    for (let i = 3; i < frame.length; i++) {
        crc = MSP._crc8_dvb_s2(crc, frame[i]);
    }
    frame.push(crc);
    return new Uint8Array(frame).buffer;
}

const motorReorderDialog = {};

motorReorderDialog.probeFirmware = probeFirmware;

// Result of the last probe: true, false, or null while unknown.
motorReorderDialog.firmwareSupport = function () {
    return state.firmwareSupport;
};

// Opens the dialog. Returns false and opens nothing if the firmware has not been
// probed with success, the positions are unusable or the dialog is already open.
// The caller checks everything else (platform, armed, rules) before.
//
//   source.positions     click targets [{x, y}], px in a 200 x 200 frame; index p is
//                        position p of the assignment; at most 8
//   source.image         picture under the targets (URL), or null for none
//   source.saveStepKey   message key for the 4th safety step: what saving does
//   source.explanationKey  optional message key shown under the steps
//   source.rerunNoteKey  optional message key shown on the finished picture
//   source.directions    optional, per position: 'cw', 'ccw' (seen from above) or
//                        null for "the mixer does not care". With it the dialog
//                        checks the direction of every motor before Save
//                        (motorSpinDirection() in js/motorReorder.js).
//   source.save(assignment, stillSaving)
//                        writes the result; assignment[output] = position.
//                        Returns a Promise (or nothing for done at once); reject
//                        with a message key to show it. stillSaving() turns false
//                        when the tab was left meanwhile: write nothing then.
//   source.afterSave()   optional, runs after a successful save closed the dialog
//   source.onOpen(), source.onClose()  optional, e.g. lock and release motor sliders
motorReorderDialog.open = function (source) {
    if (state.phase !== PHASE.CLOSED || state.firmwareSupport !== true ||
        !source || !isValidMotorPositions(source.positions) ||
        typeof source.save !== 'function' || !source.saveStepKey) {
        return false;
    }
    if (!state.modal) {
        createModal();
    }
    state.source = source;
    state.phase = PHASE.WARNING;
    state.modal.open();
    return true;
};

motorReorderDialog.isOpen = function () {
    return state.phase !== PHASE.CLOSED;
};

// To be called from the opening tab's cleanup, i.e. on a tab change and on
// disconnect. GUI.tab_switch_cleanup() has flushed the MSP queue before it gets
// here, and on a disconnect it is flushed once more right after, so a queued stop
// could be dropped. The stop is therefore written to the connection directly. If
// even that does not get through, the firmware ends the sequence by itself within 3 s.
motorReorderDialog.cleanup = function () {
    const wasActive = state.phase !== PHASE.CLOSED || state.repeatTimer !== null;
    stopRepeating();
    clearTimeout(state.probeTimer);
    $(document).off('keydown.motorReorder');
    state.phase = PHASE.CLOSED;
    state.source = null;

    if (wasActive && CONFIGURATOR.connectionValid && CONFIGURATOR.connection) {
        CONFIGURATOR.connection.send(mspV2Frame(MSPCodes.MSP2_INAV_MOTOR_WIZARD_STOP));
    }
    if (state.modal) {
        state.modal.enable().destroy();
        state.modal = null;
    }
    if (state.$content) {
        state.$content.remove();
        state.$content = null;
    }
};

export default motorReorderDialog;
