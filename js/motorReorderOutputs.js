'use strict';

// The Outputs tab's use of the motor reorder dialog (js/motorReorderDialog.js):
// the button with its refusal reason, the frame picture and click targets of the
// applied multirotor preset, and saving like the Mixer Wizard's Apply (reorder the
// FC's motor mix rules of the active mixer profile, save, reboot).

import MSP from './msp';
import MSPCodes from './msp/MSPCodes';
import GUI from './gui';
import FC from './fc';
import i18n from './localization';
import { mixer, PLATFORM } from './model';
import { getMotorPositions } from './motorPositions';
import {
    getReorderAvailability, reorderMotorRules, motorSpinDirection, REORDER_REASON,
} from './motorReorder';
import motorReorderDialog from './motorReorderDialog';
import { mustWaitForSaves, releaseSaves } from './heldSaves';
import { profileChanges, sameMixerFields } from './servoWizardSession';
import { vtolReorderAvailability, vtolReorderSource } from './../tabs/vtolReorder';
import { fcIo, motorPlanWrites, mspCall, readBesidePage, readMotorRulesPlain, writeMotorRules, writing } from './../tabs/servoWizard';

let hooks = null;      // callbacks from the Outputs tab
let saving = null;     // settles when a save under way is through or taken back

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

function snapshotFc(positionToCurrent) {
    return {
        profile: FC.CONFIG.mixer_profile,
        mixer: { ...FC.MIXER_CONFIG },
        rules: readMotorRulesPlain(),
        positionToCurrent,
    };
}

// found: both mixer profiles as read now, null if another one is active than at the snapshot.
// Motors in the other profile are none of the pilot's: the button is not offered with them.
function fcUnchangedSince(snapshot, found) {
    return found !== null && sameMixerFields(found.own.mixer, snapshot.mixer) &&
        JSON.stringify(found.own.motorRules.filter(r => r.throttle)) === JSON.stringify(snapshot.rules) &&
        !found.other.motorRules.some(r => r.throttle);
}

// key: of the message for the dialog
const failure = (key, more) => Object.assign(new Error(i18n.getMessage(key)), { key, ...more });
// Not known what the FC has. mixed: writing() says it in a message box too, for the dialog may be gone
const powerOff = () => failure('motorReorderPowerOff', { mixed: true });

/*
 * The new order into the RAM of the FC, saved only once both mixer profiles read back as they
 * have to be, disarmed. Else the old rules go back and are read back too; if that fails, or the
 * save gets no answer (a late one still finds the complete new order), only a power cycle helps.
 */
async function writeReordered(snapshot, assignment, stillSaving) {
    const connection = FC.CONFIG; // a new one makes a new object
    const before = await readBesidePage(snapshot.profile);
    const reordered = fcUnchangedSince(snapshot, before) ?
        reorderMotorRules(snapshot.rules, snapshot.positionToCurrent, assignment) : null;
    if (reordered === null) throw failure('motorReorderFcChanged');
    if (await fcIo.isArmed()) throw failure(REORDER_REASON.ARMED);
    if (!stillSaving()) return;

    const slots = before.own.motorRules.length;
    const write = async (rules) => {
        const writes = motorPlanWrites({ rules, slots });
        await writeMotorRules(writes);
        const now = await readBesidePage(snapshot.profile);
        if (!now || profileChanges(now, { ...before, own: { ...before.own, motorRules: writes } }).length) throw new Error('motor rules read back differently');
        releaseSaves();
    };
    try {
        await write(reordered);
        if (await fcIo.isArmed()) throw failure(REORDER_REASON.ARMED);
        if (!stillSaving()) throw new Error('dialog closed');
    } catch (error) {
        try {
            if (FC.CONFIG !== connection || await fcIo.mixerProfile() !== snapshot.profile) throw error;
            await write(before.own.motorRules);
        } catch {
            throw powerOff();
        }
        throw error.key ? error : failure('motorReorderVtolRestored');
    }
    await mspCall(MSPCodes.MSP_EEPROM_WRITE).catch(() => { throw powerOff(); });
    GUI.log(i18n.getMessage('configurationEepromSaved'));
}

// As the dialog wants it: rejects with a message key
function saveReordered(snapshot, assignment, stillSaving) {
    return writing(() => writeReordered(snapshot, assignment, stillSaving)).catch((error) => {
        throw error.key ?? (error.mixed ? 'motorReorderPowerOff' : 'motorReorderSaveFailed');
    });
}

// Opens the dialog; save: as motorReorderDialog.open() takes it
function open({ save, ...source }) {
    motorReorderDialog.open({ ...source, rerunNoteKey: 'motorReorderRerunNote', afterSave: reboot, onOpen: hooks.onOpen, onClose: hooks.onClose,
        save(...args) {
            const done = save(...args);
            saving = done.catch(() => {}).then(() => { saving = null; });
            return done;
        } });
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
    if (!result.available || saving) {
        refreshButton();
        return;
    }
    if (mustWaitForSaves()) { // a part of other rules: releaseSaves() here would let them be saved
        return;
    }
    if (hasTwoProfiles()) {
        open(vtolReorderSource());
        return;
    }
    const preset = currentPreset();
    const snapshot = snapshotFc(result.positionToCurrent);
    open({
        positions: getMotorPositions(preset.image),
        image: $('#motor-mixer-preview-img').attr('src'),
        saveStepKey: 'motorReorderStep4',
        explanationKey: 'motorReorderExplanation',
        // The picture is the one the tab shows, with the propeller arrows for
        // motor_direction_inverted (props-out pictures end in _reverse).
        directions: directionsFor(result.positionToCurrent),
        save: (assignment, stillSaving) => saveReordered(snapshot, assignment, stillSaving),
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
motorReorderOutputs.isSaving = () => !!saving;

// Returns a promise while a save is under way: the tab waits with leaving until it is through
motorReorderOutputs.cleanup = function () {
    hooks = null;
    motorReorderDialog.cleanup();
    return saving;
};

export default motorReorderOutputs;
