'use strict';

// Betaflight-style "Reorder motors" dialog for the Outputs tab: an alternative to
// the Mixer Wizard in the Mixer tab, which stays as it is.
//
// Flow, after betaflight-configurator 95db6d4 (GPL-3.0)
// src/components/dialogs/MotorOutputReorderingDialog.vue:
//   1. safety screen; nothing moves until "props are off" is ticked and Start clicked
//   2. one motor output twitches at a time, the user clicks where it sits on the frame
//   3. when every output has its arm: Save, or Start over without closing the dialog
//
// Unlike Betaflight nothing spins continuously and MSP_SET_MOTOR is never used: the
// firmware twitches the motor for MSP2_INAV_MOTOR_WIZARD_START (iNavFlight/inav#12247)
// and ends the sequence by itself 2.2 to 3 s after the last start, so a lost link or
// a crashed Configurator cannot leave a motor running. While the user is still
// looking, the start is repeated well inside that limit.
//
// Saving reorders the FC's motor mix rules like the Mixer Wizard's Apply, then saves
// and reboots. The ordering logic itself lives in js/motorReorder.js.

import MSP from './msp';
import MSPCodes from './msp/MSPCodes';
import mspHelper from './msp/MSPHelper';
import GUI from './gui';
import FC from './fc';
import i18n from './localization';
import CONFIGURATOR from './data_storage';
import { mixer, PLATFORM } from './model';
import { getReorderMotorPositions } from './motorPositions';
import {
    getReorderAvailability, assignPosition, nextUnassignedOutput, isCompleteAssignment,
    reorderMotorRules, matchRulesToPositions, motorRuleWireValues,
} from './motorReorder';
import jBox from 'jbox';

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
    SAVING: 'saving',
    ERROR: 'error',
};

const state = {
    firmwareSupport: null,    // probe result: null = unknown, true, false
    probeTimer: null,
    modal: null,
    hooks: null,              // callbacks from the Outputs tab
    phase: PHASE.CLOSED,
    positions: null,          // click targets, index = preset position
    positionToCurrent: null,  // preset position -> FC rule index, see matchRulesToPositions
    snapshot: null,           // what the FC held when the dialog opened
    assignment: [],           // output -> position
    testOutput: -1,           // output started by a click on the finished image
    repeatTimer: null,
    startSentAt: 0,           // a start is waiting for its reply since then, 0 = none
};

function motorRules() {
    return FC.MOTOR_RULES.get();
}

function motorCount() {
    return state.positions ? state.positions.length : 0;
}

function currentPreset() {
    return mixer.getById(FC.MIXER_CONFIG.appliedMixerPreset);
}

function availability() {
    const preset = currentPreset();
    return getReorderAvailability({
        firmwareSupport: state.firmwareSupport,
        isMultirotor: FC.MIXER_CONFIG.platformType == PLATFORM.MULTIROTOR ||
            FC.MIXER_CONFIG.platformType == PLATFORM.TRICOPTER,
        preset,
        positions: preset ? getReorderMotorPositions(preset.image) : null,
        motorRules: motorRules(),
        armed: state.hooks ? state.hooks.isArmed() : true,
    });
}

/*
 * Button in the Outputs tab
 */

function refreshButton() {
    const result = availability();
    $('#motor-reorder-open').toggleClass('disabled', !result.available);
    const $reason = $('#motor-reorder-reason');
    if (result.available) {
        $reason.text('').addClass('is-hidden');
    } else {
        $reason.text(i18n.getMessage(result.reason)).removeClass('is-hidden');
    }
}

// Asks the firmware whether it knows the motor wizard commands, as a step of the
// Outputs tab's load chain. A stop is harmless either way: firmware with #12247
// answers it normally, older firmware answers "unsupported". Firmware version
// numbers cannot tell: next-10.1 with and without #12247 both report 10.0.0.
// It runs before the tab reads the motor values, so a sequence still running from
// an earlier visit is over by then and cannot be mistaken for a motor test that
// the tab would pick up and keep running.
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
    // No answer counts as "cannot", and the tab loads on
    state.probeTimer = setTimeout(function () {
        finish(false);
    }, PROBE_TIMEOUT_MS);

    MSP.send_message(MSPCodes.MSP2_INAV_MOTOR_WIZARD_STOP, false, false, function (resp) {
        finish(Boolean(resp) && !resp.unsupported);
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
    return -1;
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
    if (resp.unsupported) {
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
        if (state.phase === PHASE.LOCATING) {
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
    $('#motor-reorder-warning').toggleClass('is-hidden', phase !== PHASE.WARNING);
    $('#motor-reorder-main').toggleClass('is-hidden', phase === PHASE.WARNING);
    // The wrappers are hidden, not the buttons: .modal__button sets display: block
    // after .is-hidden in main.css. Same pattern as the Mixer Wizard's sections.
    $('#motor-reorder-save-box').toggleClass('is-hidden', phase !== PHASE.DONE);
    $('#motor-reorder-rerun-note').toggleClass('is-hidden', phase !== PHASE.DONE);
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
// They are 36 x 36 px; on the coaxial pictures upper and lower targets are at
// least 45 px apart, so they do not overlap.
const TARGET_HALF = 18;

function buildTargets() {
    const $frame = $('#motor-reorder-frame');
    $frame.find('.wizard-position-btn').remove();
    state.positions.forEach(function (pos, i) {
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
        const checking = state.phase === PHASE.DONE && assigned && assignedOutput === output;
        $(this)
            .toggleClass('assigned', assigned && !checking)
            .toggleClass('waiting', (state.phase === PHASE.LOCATING && !assigned) || checking)
            .toggleClass('testable', state.phase === PHASE.DONE)
            .find('.position-label').text(assigned ? assignedOutput + 1 : '');
    });

    if (state.phase === PHASE.LOCATING) {
        $('#motor-reorder-hint').text(i18n.getMessage('motorReorderClickSpinning', [output + 1]));
    } else if (state.phase === PHASE.DONE) {
        $('#motor-reorder-hint').text(i18n.getMessage('motorReorderDone'));
    } else if (state.phase === PHASE.SAVING) {
        $('#motor-reorder-hint').text(i18n.getMessage('motorReorderSaving'));
    }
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

function snapshotFc() {
    return {
        presetId: FC.MIXER_CONFIG.appliedMixerPreset,
        platformType: FC.MIXER_CONFIG.platformType,
        rules: motorRules().map(motorRuleWireValues),
    };
}

function fcUnchangedSince(snapshot) {
    const now = snapshotFc();
    return now.presetId === snapshot.presetId && now.platformType === snapshot.platformType &&
        JSON.stringify(now.rules) === JSON.stringify(snapshot.rules);
}

function save() {
    if (state.phase !== PHASE.DONE || !isCompleteAssignment(state.assignment, motorCount())) {
        return;
    }
    stopMotors();
    showScreen(PHASE.SAVING);

    // Read the mixer back first: if the preset or the rules changed on the FC
    // while the dialog was open (CLI, another tool), the clicks no longer fit.
    mspHelper.loadMixerConfig(function () {
        mspHelper.loadMotorMixRules(function () {
            if (state.phase !== PHASE.SAVING) {
                return;
            }
            const current = motorRules();
            const preset = currentPreset();
            const positionToCurrent = preset ? matchRulesToPositions(preset.motorMixer, current) : null;
            const reordered = fcUnchangedSince(state.snapshot) && positionToCurrent !== null ?
                reorderMotorRules(current, positionToCurrent, state.assignment) : null;
            if (reordered === null) {
                showError('motorReorderFcChanged');
                return;
            }

            FC.MOTOR_RULES.flush();
            reordered.forEach(rule => FC.MOTOR_RULES.put(rule));

            mspHelper.sendMotorMixer(function () {
                mspHelper.saveToEeprom(function () {
                    GUI.log(i18n.getMessage('configurationEepromSaved'));
                    state.phase = PHASE.CLOSED;
                    state.modal.close();
                    GUI.tab_switch_cleanup(function () {
                        MSP.send_message(MSPCodes.MSP_SET_REBOOT, false, false, function () {
                            GUI.log(i18n.getMessage('deviceRebooting'));
                            GUI.handleReconnect($('.tab_outputs a'));
                        });
                    });
                });
            });
        });
    });
}

function onOpen() {
    const result = availability();
    if (!result.available) {
        state.phase = PHASE.CLOSED;
        state.modal.close();
        return;
    }
    const preset = currentPreset();
    state.positions = getReorderMotorPositions(preset.image);
    state.positionToCurrent = result.positionToCurrent;
    state.snapshot = snapshotFc();
    state.assignment = [];
    state.testOutput = -1;
    state.startSentAt = 0;

    state.hooks.onOpen();

    $('#motor-reorder-props-off').prop('checked', false);
    $('#motor-reorder-start').addClass('modal__button--disabled');
    $('#motor-reorder-img').attr('src', $('#motor-mixer-preview-img').attr('src'));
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
    if (state.hooks) {
        state.hooks.onClose();
    }
}

// As in Betaflight: any key but the arrows while motors may move is an emergency
// stop and goes back to the safety screen; Esc closes the dialog.
function onKeyDown(event) {
    if (event.key === 'Escape') {
        state.modal.close();
        return;
    }
    if (String(event.key).startsWith('Arrow')) {
        return;
    }
    if (state.phase === PHASE.LOCATING || state.phase === PHASE.DONE) {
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
        if (state.phase === PHASE.LOCATING || state.phase === PHASE.DONE || state.phase === PHASE.ERROR) {
            stopRepeating();
            startLocating();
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

const motorReorderDialog = {};

// hooks.isArmed()  - FC armed state as the tab knows it
// hooks.onOpen()   - stop and lock the motor test sliders
// hooks.onClose()  - release them again
motorReorderDialog.init = function (hooks) {
    state.hooks = hooks;
    state.phase = PHASE.CLOSED;

    state.modal = new jBox('Modal', {
        width: 500,     // same size as the Mixer Wizard
        height: 560,
        closeButton: 'title',
        closeOnEsc: true,
        closeOnClick: 'overlay',
        animation: false,
        title: i18n.getMessage('motorReorderTitle'),
        content: $('#motorReorderContent'),
        onOpen: onOpen,
        onClose: onClose,
    });
    bindDialog();

    $('#motor-reorder-open').on('click', function (event) {
        event.preventDefault();
        if (!$(this).hasClass('disabled')) {
            state.modal.open();
        }
    });

    refreshButton();
};

motorReorderDialog.probeFirmware = probeFirmware;

// Re-evaluates the button, e.g. after an arm state change.
motorReorderDialog.refresh = function () {
    if (state.hooks) {
        refreshButton();
    }
};

motorReorderDialog.isOpen = function () {
    return state.phase !== PHASE.CLOSED;
};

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

// Called from the Outputs tab's cleanup, i.e. on a tab change and on disconnect.
// GUI.tab_switch_cleanup() has flushed the MSP queue before it gets here, and on a
// disconnect it is flushed once more right after, so a queued stop could be dropped.
// The stop is therefore written to the connection directly. If even that does not
// get through, the firmware ends the sequence by itself within 3 s.
motorReorderDialog.cleanup = function () {
    const wasActive = state.phase !== PHASE.CLOSED || state.repeatTimer !== null;
    stopRepeating();
    clearTimeout(state.probeTimer);
    $(document).off('keydown.motorReorder');
    state.phase = PHASE.CLOSED;
    state.hooks = null;

    if (wasActive && CONFIGURATOR.connectionValid && CONFIGURATOR.connection) {
        CONFIGURATOR.connection.send(mspV2Frame(MSPCodes.MSP2_INAV_MOTOR_WIZARD_STOP));
    }
    if (state.modal) {
        state.modal.destroy();
        state.modal = null;
    }
};

export default motorReorderDialog;
