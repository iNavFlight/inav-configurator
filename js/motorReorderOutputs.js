'use strict';

// The Outputs tab's use of the motor reorder dialog (js/motorReorderDialog.js):
// the button with its refusal reason, the frame picture and click targets of the
// applied multirotor preset, and saving like the Mixer Wizard's Apply (reorder the
// FC's motor mix rules of the active mixer profile, save, reboot).

import MSP from './msp';
import MSPCodes from './msp/MSPCodes';
import GUI from './gui';
import FC from './fc';
import CONFIGURATOR from './data_storage';
import BitHelper from './bitHelper';
import dialog from './dialog';
import i18n from './localization';
import { mixer, PLATFORM } from './model';
import { getMotorPositions } from './motorPositions';
import {
    getReorderAvailability, reorderMotorRules, motorRuleWireValues, motorSpinDirection, REORDER_REASON,
} from './motorReorder';
import motorReorderDialog from './motorReorderDialog';
import { holdSaves, mustWaitForSaves, releaseSaves } from './heldSaves';

// The MSP queue calls nobody back after its last retry. This leaves every request
// time for a second try (js/serial_queue.js: 3 to 6 s each).
const REPLY_TIMEOUT_MS = 8000;

let hooks = null;      // callbacks from the Outputs tab

function motorRules() {
    return FC.MOTOR_RULES.get();
}

function currentPreset() {
    return mixer.getById(FC.MIXER_CONFIG.appliedMixerPreset);
}

function availability() {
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
        profile: FC.CONFIG.mixer_profile,
        presetId: FC.MIXER_CONFIG.appliedMixerPreset,
        platformType: FC.MIXER_CONFIG.platformType,
        rules: motorRules().map(motorRuleWireValues),
    };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Resolves with the reply; rejects if the request is refused, given up or not answered.
async function request(code, data) {
    const reply = await Promise.race([
        MSP.promise(code, data),
        new Promise(resolve => setTimeout(resolve, REPLY_TIMEOUT_MS)),
    ]);
    if (!reply || reply.error) {
        throw new Error('No valid reply to ' + MSP.getCodeName(code));
    }
    return reply;
}

// Motor rules go to the active mixer profile, and it can change at any time.
async function requireProfile(profile) {
    await request(MSPCodes.MSPV2_INAV_STATUS);
    if (FC.CONFIG.mixer_profile !== profile) {
        throw 'motorReorderFcChanged';
    }
}

// Wire values of every motor rule slot, the active mixer profile first, then the other one.
async function readSlots() {
    const { data } = await request(MSPCodes.MSP2_COMMON_MOTOR_MIXER);
    return Array.from({ length: data.byteLength / 8 }, (_, slot) =>
        [0, 2, 4, 6].map(at => data.getUint16(slot * 8 + at, true)));
}

// Rejects unless both profiles read back as `slots`.
async function checkSlots(profile, slots) {
    await requireProfile(profile);
    if (!same(await readSlots(), slots)) {
        throw new Error('Motor rules read back differently');
    }
}

// Writes the first `count` slots and checks them.
async function writeSlots(profile, slots, count) {
    await requireProfile(profile);
    for (let i = 0; i < count; i++) {
        holdSaves();
        await request(MSPCodes.MSP2_COMMON_SET_MOTOR_MIXER, slots[i].reduce((buffer, value) => buffer.push16(value), [i]));
    }
    await checkSlots(profile, slots);
    releaseSaves();
}

// Nobody knows which rules the FC holds, so the user has to connect again. That
// closes the dialog too, so the message gets its own window.
function powerOff() {
    dialog.alert(i18n.getMessage('motorReorderPowerOff'));
    GUI.connect_lock = false;
    CONFIGURATOR.connection.abort();
    return 'motorReorderPowerOff';
}

// Two outputs with the same rule can flip the craft at take-off, so only a complete
// new order that was read back is saved. Otherwise the old rules go back.
async function saveReordered(snapshot, positionToCurrent, assignment, stillSaving) {
    const { profile } = snapshot;
    const count = snapshot.rules.length;
    // The clicks no longer fit if the mixer changed while the dialog was open (CLI, another tool)
    await requireProfile(profile);
    await request(MSPCodes.MSP2_INAV_MIXER);
    const before = await readSlots();
    const used = before.slice(0, count);
    const reordered = same(snapshotFc(), snapshot) && same(used, snapshot.rules) ?
        reorderMotorRules(used, positionToCurrent, assignment) : null;
    if (reordered === null) {
        throw 'motorReorderFcChanged';
    }
    const requireDisarmed = () => {
        if (BitHelper.bit_check(FC.CONFIG.armingFlags, 2)) {
            throw REORDER_REASON.ARMED;
        }
    };
    requireDisarmed();
    if (!stillSaving()) {
        return;
    }

    const slots = reordered.concat(before.slice(count));
    GUI.connect_lock = true;    // no tab change and no disconnect with half of the rules written
    try {
        await writeSlots(profile, slots, count);
        requireDisarmed();
    } catch (error) {
        await writeSlots(profile, before, count).catch(() => { throw powerOff(); });
        GUI.connect_lock = false;
        console.error(error);
        throw 'motorReorderRestored';
    }
    // No reply: saved or not. A reply may come from an FC that reset meanwhile and saved the old order.
    await request(MSPCodes.MSP_EEPROM_WRITE).then(() => checkSlots(profile, slots)).catch(() => { throw powerOff(); });
    GUI.connect_lock = false;
    GUI.log(i18n.getMessage('configurationEepromSaved'));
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
    if (mustWaitForSaves()) { // what another connection left written in part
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
        save: (assignment, stillSaving) => saveReordered(snapshot, result.positionToCurrent, assignment, stillSaving),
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
