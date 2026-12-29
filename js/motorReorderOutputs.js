'use strict';

// The Outputs tab's use of the motor reorder dialog (js/motorReorderDialog.js):
// the button with its refusal reason, the frame picture and click targets of the
// applied multirotor preset, and saving like the Mixer Wizard's Apply (reorder the
// FC's motor mix rules of the active mixer profile, save, reboot).

import MSP from './msp';
import MSPCodes from './msp/MSPCodes';
import mspHelper from './msp/MSPHelper';
import GUI from './gui';
import FC from './fc';
import i18n from './localization';
import { mixer, PLATFORM } from './model';
import { getMotorPositions } from './motorPositions';
import {
    getReorderAvailability, reorderMotorRules, matchRulesToPositions, motorRuleWireValues,
    motorSpinDirection,
} from './motorReorder';
import motorReorderDialog from './motorReorderDialog';
import { vtolReorderAvailability, vtolReorderSource } from './../tabs/vtolReorder';

let hooks = null;      // callbacks from the Outputs tab

function motorRules() {
    return FC.MOTOR_RULES.get();
}

function currentPreset() {
    return mixer.getById(FC.MIXER_CONFIG.appliedMixerPreset);
}

// Motors in both mixer profiles: a VTOL, whose order must change in both together
const hasTwoProfiles = () => FC.MOTOR_RULES.getInactive().length > 0;

function availability() {
    if (hasTwoProfiles()) {
        return vtolReorderAvailability({ firmwareSupport: motorReorderDialog.firmwareSupport(), armed: hooks ? hooks.isArmed() : true });
    }
    const preset = currentPreset();
    return getReorderAvailability({
        firmwareSupport: motorReorderDialog.firmwareSupport(),
        isMultirotor: FC.MIXER_CONFIG.platformType == PLATFORM.MULTIROTOR ||
            FC.MIXER_CONFIG.platformType == PLATFORM.TRICOPTER,
        preset,
        positions: preset ? getMotorPositions(preset.image) : null,
        motorRules: motorRules(),
        armed: hooks ? hooks.isArmed() : true,
    });
}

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

// Reads the mixer back first: if the preset or the rules changed on the FC while
// the dialog was open (CLI, another tool), the clicks no longer fit.
function saveReordered(snapshot, assignment, stillSaving) {
    return new Promise(function (resolve, reject) {
        mspHelper.loadMixerConfig(function () {
            mspHelper.loadMotorMixRules(function () {
                if (!stillSaving()) {
                    resolve();
                    return;
                }
                const current = motorRules();
                const preset = currentPreset();
                const positionToCurrent = preset ? matchRulesToPositions(preset.motorMixer, current) : null;
                const reordered = fcUnchangedSince(snapshot) && positionToCurrent !== null ?
                    reorderMotorRules(current, positionToCurrent, assignment) : null;
                if (reordered === null) {
                    reject('motorReorderFcChanged');
                    return;
                }

                FC.MOTOR_RULES.flush();
                reordered.forEach(rule => FC.MOTOR_RULES.put(rule));

                mspHelper.sendMotorMixer(function () {
                    mspHelper.saveToEeprom(function () {
                        GUI.log(i18n.getMessage('configurationEepromSaved'));
                        resolve();
                    });
                });
            });
        });
    });
}

function reboot() {
    GUI.tab_switch_cleanup(function () {
        MSP.send_message(MSPCodes.MSP_SET_REBOOT, false, false, function () {
            GUI.log(i18n.getMessage('deviceRebooting'));
            GUI.handleReconnect($('.tab_outputs a'));
        });
    });
}

// Direction each arm's motor has to turn, from the FC's own rule for that arm and
// motor_direction_inverted (the Outputs tab reads it when it loads). Unknown
// setting: no rotation check rather than a wrong one.
function directionsFor(positionToCurrent) {
    const inverted = hooks.motorDirectionInverted();
    if (typeof inverted !== 'number' && typeof inverted !== 'boolean') {
        return null;
    }
    const rules = motorRules();
    return positionToCurrent.map(current => motorSpinDirection(rules[current].getYaw(), Boolean(inverted)));
}

function openDialog() {
    const result = availability();
    if (!result.available) {
        refreshButton();
        return;
    }
    if (hasTwoProfiles()) {
        motorReorderDialog.open({ ...vtolReorderSource(), rerunNoteKey: 'motorReorderRerunNote', afterSave: reboot,
            onOpen: hooks.onOpen, onClose: hooks.onClose });
        return;
    }
    const preset = currentPreset();
    const snapshot = snapshotFc();
    motorReorderDialog.open({
        positions: getMotorPositions(preset.image),
        image: $('#motor-mixer-preview-img').attr('src'),
        saveStepKey: 'motorReorderStep4',
        explanationKey: 'motorReorderExplanation',
        rerunNoteKey: 'motorReorderRerunNote',
        // The picture is the one the tab shows, with the propeller arrows for
        // motor_direction_inverted (props-out pictures end in _reverse).
        directions: directionsFor(result.positionToCurrent),
        save: (assignment, stillSaving) => saveReordered(snapshot, assignment, stillSaving),
        afterSave: reboot,
        onOpen: hooks.onOpen,
        onClose: hooks.onClose,
    });
}

const motorReorderOutputs = {};

// Runs in the Outputs tab's load chain, see motorReorderDialog.probeFirmware.
motorReorderOutputs.probeFirmware = motorReorderDialog.probeFirmware;

// hooks.isArmed()  - FC armed state as the tab knows it
// hooks.motorDirectionInverted() - motor_direction_inverted as the tab read it
// hooks.onOpen()   - stop and lock the motor test sliders
// hooks.onClose()  - release them again
motorReorderOutputs.init = function (tabHooks) {
    hooks = tabHooks;
    $('#motor-reorder-open').on('click', function (event) {
        event.preventDefault();
        if (!$(this).hasClass('disabled')) {
            openDialog();
        }
    });
    refreshButton();
};

// Re-evaluates the button, e.g. after an arm state change.
motorReorderOutputs.refresh = function () {
    if (hooks) {
        refreshButton();
    }
};

motorReorderOutputs.isOpen = motorReorderDialog.isOpen;

motorReorderOutputs.cleanup = function () {
    hooks = null;
    motorReorderDialog.cleanup();
};

export default motorReorderOutputs;
