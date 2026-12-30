'use strict';

/*
 * The motor reorder dialog (js/motorReorderDialog.js) for a VTOL preset, opened from the Outputs
 * tab (js/motorReorderOutputs.js) whenever the FC has motors in both mixer profiles. The order is
 * found once and written to both profiles (js/vtolWrite.js reorderVtolMotors): with only one of
 * them reordered, an output would drive another motor after the transition. Its backup stays in
 * the configurator store until the reorder is through; after a lost connection the next one
 * asks to restore it (vtolReorderRecovery).
 */

import MSP from './../js/msp';
import MSPCodes from './../js/msp/MSPCodes';
import FC from './../js/fc';
import GUI from './../js/gui';
import dialog from './../js/dialog';
import i18n from './../js/localization';
import store from './../js/store';
import { readPerFc, writePerFc } from './../js/fcIdentity';
import { mixer } from './../js/model';
import { REORDER_REASON } from './../js/motorReorder';
import { LAYOUTS, vtolMotorPositions, wiredMotors } from './../js/vtolMixer.js';
import { isTiltLayout } from './../js/servoWizardGenerator.js';
import { reorderVtolMotors, restoreVtol } from './../js/vtolWrite.js';
import { plainMotorRule } from './servoWizard.js';
import { vtolTask } from './servoWizardVtol.js';

const STORE_BACKUPS = 'vtolReorderBackups';
// Throws without the FC's unique ID: nothing is written then
const keep = (backup) => {
    if (!writePerFc(store, STORE_BACKUPS, FC, backup)) throw Object.assign(new Error('no FC ID'), { key: 'motorReorderVtolNoId' });
};
const forget = () => writePerFc(store, STORE_BACKUPS, FC, null);

// The layout of the VTOL preset in the active profile. The hover profile reports it too (older
// builds: a multirotor preset), so only the profile tells which one is active.
const layoutId = () => mixer.getById(FC.MIXER_CONFIG.appliedMixerPreset)?.vtol;
// Layout motor of each FC motor rule (the airplane profile is active, hover is the other one):
// after the wizard's motor step rule p is not layout motor p
const wired = (id) => wiredMotors(id, FC.MOTOR_RULES.getInactive().map(plainMotorRule));

// The motors on the frame, drawn like resources/motor_order/*.svg: arms, propellers, the direction
// of flight for a tilt rotor
function picture(id) {
    const positions = vtolMotorPositions(id);
    const arms = positions.map(({ x, y }) => `M100,100L${x},${y}`).join('');
    const props = positions.map(({ x, y }) => `<circle cx="${x}" cy="${y}" r="28" style="fill:none;stroke:rgb(55,168,219);stroke-width:3px"/>`).join('');
    const arrow = isTiltLayout(id) ? '<path d="M100,70L100,110" style="stroke:rgb(250,6,0);stroke-width:12px"/><path d="M100,65L85,80L115,80Z" style="fill:rgb(250,6,0)"/>' : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><path d="${arms}" style="stroke:rgb(185,185,185);stroke-width:28px"/>${props}${arrow}</svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/*
 * { available, reason } as getReorderAvailability() of js/motorReorder.js. Only in the airplane
 * profile (the first, js/vtolWrite.js): the source maps get() to airplane, getInactive() to hover.
 */
function vtolReorderAvailability({ firmwareSupport, armed }) {
    const refuse = (reason) => ({ available: false, reason });
    if (firmwareSupport === null || firmwareSupport === undefined) return refuse(REORDER_REASON.CHECKING_FIRMWARE);
    if (firmwareSupport !== true) return refuse(REORDER_REASON.FIRMWARE);
    // its backup is the state before; a new one would replace it with what the cut left
    if (readPerFc(store, STORE_BACKUPS, FC)) return refuse('motorReorderVtolPending');
    const id = layoutId();
    if (!id || FC.CONFIG.mixer_profile !== 0) return refuse('motorReorderReasonVtolProfile');
    const count = LAYOUTS[id].motors.length;
    if (FC.MOTOR_RULES.get().length !== count || FC.MOTOR_RULES.getInactive().length !== count) return refuse(REORDER_REASON.MOTOR_COUNT);
    if (!wired(id)) return refuse('motorReorderVtolUnknown');
    if (armed) return refuse(REORDER_REASON.ARMED);
    return { available: true, reason: null };
}

// Message key of a failed save, for the dialog
function failure(e) {
    if (e.key) return e.key;
    if (e.restoreFailed) return 'motorReorderVtolRestoreFailed';
    if (e.problems?.some((p) => p.code === 'ARMED')) return REORDER_REASON.ARMED;
    if (e.part === 'expected') return 'motorReorderFcChanged';
    return e.restored ? 'motorReorderVtolRestored' : 'motorReorderSaveFailed';
}

// The fields of motorReorderDialog.open() that belong to the VTOL; the caller adds its hooks
function vtolReorderSource() {
    const id = layoutId();
    // The airplane profile is active (vtolReorderAvailability)
    const expected = [FC.MOTOR_RULES.get(), FC.MOTOR_RULES.getInactive()].map((rules) => rules.map(plainMotorRule));
    return {
        positions: wired(id).map((i) => vtolMotorPositions(id)[i]),
        image: picture(id),
        saveStepKey: 'motorReorderVtolStep4',
        explanationKey: isTiltLayout(id) ? 'motorReorderVtolTiltView' : 'motorReorderVtolTailView',
        save: (assignment, stillSaving) => (stillSaving()
            ? vtolTask((io) => reorderVtolMotors({ assignment, expected, keep }, io)).then(forget, (e) => {
                if (!e.restoreFailed) forget();
                return Promise.reject(failure(e));
            })
            : Promise.resolve()),
    };
}

/*
 * On connect: what a reorder cut off left on this FC goes back to its backup, then the FC reboots,
 * because it takes the motor rules into its mixer only at boot (fc_init.c mixerConfigInit). Servos
 * move, so the pilot confirms first; else the backup stays and the next connection asks again.
 * Resolves true while it reboots, or if the connection asked about is gone; never rejects.
 */
async function vtolReorderRecovery() {
    const backup = readPerFc(store, STORE_BACKUPS, FC);
    if (!backup) return false;
    const connection = FC.CONFIG; // a new one makes a new object
    const confirmed = await dialog.confirm(i18n.getMessage('motorReorderVtolRecoveryConfirm'));
    if (FC.CONFIG !== connection) return true;
    if (!confirmed) {
        GUI.log(i18n.getMessage('motorReorderVtolPending'));
        return false;
    }
    try {
        await vtolTask((io) => restoreVtol(backup, io));
    } catch (e) {
        GUI.log(i18n.getMessage('motorReorderVtolRecoveryFailed', [e.message]));
        return false;
    }
    forget();
    GUI.log(i18n.getMessage('motorReorderVtolRecovered'));
    MSP.send_message(MSPCodes.MSP_SET_REBOOT, false, false, () => {
        GUI.log(i18n.getMessage('deviceRebooting'));
        GUI.handleReconnect(false);
    });
    return true;
}

export { vtolReorderAvailability, vtolReorderSource, vtolReorderRecovery };
