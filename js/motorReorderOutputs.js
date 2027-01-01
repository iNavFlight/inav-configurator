'use strict';

// The Outputs tab's use of the motor reorder dialog (js/motorReorderDialog.js): the button with the reason why it
// is not available, picture and click targets of the applied multirotor preset, and saving. A VTOL (motors in
// both mixer profiles) gets its picture and its save from tabs/vtolReorder.js.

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
import { getReorderAvailability, reorderMotorRules, motorRuleWireValues, motorSpinDirection, REORDER_REASON } from './motorReorder';
import motorReorderDialog from './motorReorderDialog';
import { holdSaves, mustWaitForSaves, releaseSaves } from './heldSaves';
import { vtolReorderAvailability, vtolReorderSource } from './../tabs/vtolReorder';

// The MSP queue calls nobody back after its last retry. This leaves every request
// time for a second try (js/serial_queue.js: 3 to 6 s each).
const REPLY_TIMEOUT_MS = 8000;

let hooks;      // from the Outputs tab, see init()
let saving = null;     // settles when a save under way is through or taken back

const currentPreset = () => mixer.getById(FC.MIXER_CONFIG.appliedMixerPreset);

// Motors in both mixer profiles: a VTOL, whose order must change in both together
const hasTwoProfiles = () => FC.MOTOR_RULES.getInactive().length > 0;

function availability() {
    if (hasTwoProfiles()) {
        return vtolReorderAvailability({ firmwareSupport: motorReorderDialog.firmwareSupport(), armed: hooks.isArmed() });
    }
    const preset = currentPreset();
    return getReorderAvailability({
        firmwareSupport: motorReorderDialog.firmwareSupport(),
        isMultirotor: [PLATFORM.MULTIROTOR, PLATFORM.TRICOPTER].includes(FC.MIXER_CONFIG.platformType),
        preset,
        positions: getMotorPositions(preset.image),
        motorRules: FC.MOTOR_RULES.get(),
        armed: hooks.isArmed(),
    });
}

function refresh() {
    const { available, reason } = availability();
    $('#motor-reorder-open').toggleClass('disabled', !available);
    $('#motor-reorder-reason').text(available ? '' : i18n.getMessage(reason)).toggleClass('is-hidden', available);
}

function snapshotFc() {
    return {
        profile: FC.CONFIG.mixer_profile,
        presetId: FC.MIXER_CONFIG.appliedMixerPreset,
        platformType: FC.MIXER_CONFIG.platformType,
        rules: FC.MOTOR_RULES.get().map(motorRuleWireValues),
    };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// An error the dialog shows as the message `key`
const failure = (key, cause) => Object.assign(new Error(key, cause && { cause }), { key });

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
        throw failure('motorReorderFcChanged');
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
function powerOff(error) {
    dialog.alert(i18n.getMessage('motorReorderPowerOff'));
    GUI.connect_lock = false;
    CONFIGURATOR.connection.abort();
    throw error;
}

function requireDisarmed() {
    if (BitHelper.bit_check(FC.CONFIG.armingFlags, 2)) {
        throw failure(REORDER_REASON.ARMED);
    }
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
        throw failure('motorReorderFcChanged');
    }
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
        await writeSlots(profile, before, count).catch(powerOff);
        GUI.connect_lock = false;
        throw failure('motorReorderRestored', error);
    }
    // No reply: saved or not. A reply may come from an FC that reset meanwhile and saved the old order.
    await request(MSPCodes.MSP_EEPROM_WRITE).then(() => checkSlots(profile, slots)).catch(powerOff);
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

function openDialog() {
    const { available, positionToCurrent } = availability();
    if (!available || saving) {
        refresh();
        return;
    }
    if (mustWaitForSaves()) { // what another connection left written in part
        return;
    }
    if (hasTwoProfiles()) {
        open(vtolReorderSource());
        return;
    }
    const snapshot = snapshotFc();
    const rules = FC.MOTOR_RULES.get();
    open({
        positions: getMotorPositions(currentPreset().image),
        image: $('#motor-mixer-preview-img').attr('src'),
        saveStepKey: 'motorReorderStep4',
        explanationKey: 'motorReorderExplanation',
        directions: positionToCurrent.map(current => motorSpinDirection(rules[current].getYaw(), hooks.motorDirectionInverted())),
        save: (assignment, stillSaving) => saveReordered(snapshot, positionToCurrent, assignment, stillSaving),
    });
}

// The dialog with the tab's hooks; the tab waits with leaving until a save is through (cleanup)
function open({ save, ...source }) {
    motorReorderDialog.open({ ...source, rerunNoteKey: 'motorReorderRerunNote', afterSave: reboot, onOpen: hooks.onOpen, onClose: hooks.onClose,
        save(...args) {
            const done = save(...args);
            saving = done.catch(() => {}).then(() => { saving = null; });
            return done;
        } });
}

// tabHooks.isArmed()                 FC armed state as the tab knows it
// tabHooks.motorDirectionInverted()  motor_direction_inverted as the tab read it
// tabHooks.onOpen(), onClose()       lock and release the motor test sliders
function init(tabHooks) {
    hooks = tabHooks;
    $('#motor-reorder-open').on('click', function (event) {
        event.preventDefault();
        if (!$(this).hasClass('disabled')) {
            openDialog();
        }
    });
    refresh();
}

// Returns a promise while a save is under way
function cleanup() {
    motorReorderDialog.cleanup();
    return saving;
}

const { probeFirmware, isOpen } = motorReorderDialog;

export default { probeFirmware, init, refresh, isOpen, isSaving: () => !!saving, cleanup };
