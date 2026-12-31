'use strict';

import mspHelper from './../js/msp/MSPHelper';
import MSPCodes from './../js/msp/MSPCodes';
import MSP from './../js/msp';
import GUI from './../js/gui';
import FC from './../js/fc';
import interval from './../js/intervals';
import i18n from './../js/localization';
import jBox from 'jbox';

// Guided compass calibration (firmware with MSP_BOARD_INFO capability bit 3): the aircraft rests on each
// chosen side and turns about the vertical while the firmware collects samples, then fits an ellipsoid.

const SIDES = 6;
const SIDES_ALL = (1 << SIDES) - 1;
const POLL_MS = 250;
const START_POLLS = 12;     // the firmware takes the request on its next compass update
const OPEN_WAIT_MS = 3000;  // without replies the dialog opens anyway

const PHASE_COLLECTING = 1;
const PHASE_SUCCESS = 2;
const PHASE_FAILED = 3;

const FAILURE_MESSAGES = {
    1: 'magGuidedFailCancelled',
    2: 'magGuidedFailTimeout',
    3: 'magGuidedFailSides',
    4: 'magGuidedFailFit',
    5: 'magGuidedFailRange',
    6: 'magGuidedFailResidual',
    7: 'magGuidedFailUnconstrained',
};

const magGuided = {};

let modal = null;
let content = null;
let state = 'closed';       // opening, choose, starting, collect, done
let run = 0;                // changed by open and close: a late reply for an earlier dialog finds another number
let sidesRequired = SIDES_ALL;
let sideBins = [];
let seenCollecting = false;
let startPolls = 0;
let saved = false;
let onSaved = null;

function sides() {
    return content.find('.mag-guided__side');
}

function setText(key, params) {
    content.find('.mag-guided__text').text(i18n.getMessage(key, params));
}

function setState(newState) {
    state = newState;
    content.find('.mag-guided__start').toggleClass('is-hidden', state !== 'choose');
    content.find('.mag-guided__cancel').toggleClass('is-hidden', state === 'done');
    content.find('.mag-guided__close').toggleClass('is-hidden', state !== 'done');
    content.find('.mag-guided__sides').toggleClass('is-choosing', state === 'choose');
}

function countSides(mask) {
    let count = 0;
    for (let side = 0; side < SIDES; side++) {
        if (mask & (1 << side)) {
            count++;
        }
    }
    return count;
}

function renderChoice() {
    sides().each(function () {
        const side = Number($(this).data('side'));
        $(this).toggleClass('is-excluded', !(sidesRequired & (1 << side)));
    });
    const enough = countSides(sidesRequired) >= 2;
    content.find('.mag-guided__start').toggleClass('modal__button--disabled', !enough);
    setText(enough ? 'magGuidedChoose' : 'magGuidedTooFewSides');
}

function renderStatus(status) {
    if (status.side >= 0) {
        sideBins[status.side] = status.sideBins;
    }
    sides().each(function () {
        const side = Number($(this).data('side'));
        const done = !!(status.sidesDone & (1 << side));
        const bins = done ? status.binsForSide : (sideBins[side] || 0);
        // The sides of the run the firmware reports: one already going (from the sticks) keeps its own
        $(this).toggleClass('is-excluded', !(status.sidesRequired & (1 << side)))
            .toggleClass('is-done', done)
            .toggleClass('is-current', side === status.side)
            .find('.mag-guided__fill').css('width', Math.min(100, 100 * bins / status.binsForSide) + '%');
    });
    setText(status.side >= 0 ? 'magGuidedTurn' : 'magGuidedRest');
}

function finish(key, params) {
    interval.remove('mag_guided_calibration');
    sides().removeClass('is-current');
    setText(key, params);
    setState('done');
}

function beginCollect(joining) {
    seenCollecting = joining;
    startPolls = 0;
    sideBins = [];
    renderStatus(joining ? FC.MAG_CALIBRATION_STATUS : { side: -1, sidesRequired: sidesRequired, sidesDone: 0, binsForSide: 1 });
    setState('collect');
    interval.add('mag_guided_calibration', poll, POLL_MS);
}

function poll() {
    const thisRun = run;
    MSP.send_message(MSPCodes.MSP2_INAV_MAG_CALIBRATION_STATUS, false, false, function () {
        const status = FC.MAG_CALIBRATION_STATUS;
        if (thisRun !== run || state !== 'collect' || !status.valid) {
            return;
        }

        // Until the firmware reports the new run, the end of an earlier one may still be there
        if (!seenCollecting) {
            if (status.phase !== PHASE_COLLECTING) {
                if (++startPolls > START_POLLS) {
                    finish('magGuidedFailStart');
                }
                return;
            }
            seenCollecting = true;
        }

        if (status.phase === PHASE_COLLECTING) {
            renderStatus(status);
        } else if (status.phase === PHASE_SUCCESS) {
            const residual = status.residual.toFixed(1);
            renderStatus(status);
            GUI.log(i18n.getMessage('magGuidedSuccess', [residual]));
            saved = true;
            finish('magGuidedSuccess', [residual]);
        } else {
            finish(FAILURE_MESSAGES[status.failure] || 'magGuidedFailStart', [status.residual.toFixed(1)]);
        }
    });
}

function start() {
    if (state !== 'choose' || countSides(sidesRequired) < 2) {
        return;
    }
    const thisRun = run;
    setState('starting');

    // 0 stands for all six sides, the default
    mspHelper.setSetting('mag_calibration_sides', sidesRequired === SIDES_ALL ? 0 : sidesRequired, function () {
        if (thisRun !== run || state !== 'starting') {
            return;
        }
        MSP.send_message(MSPCodes.MSP_MAG_CALIBRATION, false, false, function () {
            if (thisRun !== run || state !== 'starting') {
                // A start the queue resent after a cancel, or after the dialog closed: no run without a dialog
                MSP.send_message(MSPCodes.MSP2_INAV_MAG_CALIBRATION_CANCEL, false, false);
                return;
            }
            GUI.log(i18n.getMessage('initialSetupMagCalibStarted'));
            beginCollect(false);
        });
    });
}

function cancel() {
    if (state === 'choose') {
        close();
        return;
    }
    // Also drops a start the firmware has not taken yet, which no status would report
    MSP.send_message(MSPCodes.MSP2_INAV_MAG_CALIBRATION_CANCEL, false, false);
    if (state === 'starting' || !seenCollecting) {
        finish('magGuidedFailCancelled');
    }
}

function close() {
    interval.remove('mag_guided_calibration');
    run++;
    state = 'closed';
    if (modal) {
        modal.close();
        modal.destroy();
        modal = null;
    }
}

function openModal() {
    content = $('#modal-mag-guided').clone().removeAttr('id').removeClass('is-hidden');
    modal = new jBox('Modal', {
        width: 560,
        animation: false,
        closeButton: false,
        closeOnClick: false,
        closeOnEsc: false,
        content: content
    });

    content.find('.mag-guided__start').on('click', start);
    content.find('.mag-guided__cancel').on('click', cancel);
    content.find('.mag-guided__close').on('click', function () {
        close();
        // The caller may open a dialog of its own, so only once this one is gone
        if (saved && onSaved) {
            onSaved();
        }
    });
    sides().on('click', function () {
        if (state === 'choose') {
            sidesRequired ^= 1 << Number($(this).data('side'));
            renderChoice();
        }
    });

    setState('choose');
    renderChoice();
    modal.open();
}

/**
 * Opens the guided calibration dialog.
 * @param {Function} savedCallback called when the dialog closes after the firmware saved a new calibration
 */
magGuided.open = function (savedCallback) {
    if (state !== 'closed') {
        return;
    }
    const thisRun = ++run;
    state = 'opening';
    onSaved = savedCallback;
    saved = false;
    sidesRequired = SIDES_ALL;

    const show = function (joining) {
        if (thisRun !== run || state !== 'opening') {
            return;
        }
        openModal();
        if (joining) {
            beginCollect(true);
        }
    };
    setTimeout(show, OPEN_WAIT_MS, false);

    mspHelper.getSetting('mag_calibration_sides').catch(function () {
        return null;
    }).then(function (result) {
        // Too late once the dialog opened without it: the sides may already have been changed by hand
        if (thisRun !== run || state !== 'opening') {
            return;
        }
        sidesRequired = result?.value ? result.value & SIDES_ALL : SIDES_ALL;
        // A run already going, started from the sticks, is followed rather than offering a new one
        MSP.send_message(MSPCodes.MSP2_INAV_MAG_CALIBRATION_STATUS, false, false, function () {
            const status = FC.MAG_CALIBRATION_STATUS;
            show(status.valid && status.phase === PHASE_COLLECTING);
        });
    });
};

// Leaving the tab stops the collection: the firmware would otherwise refuse to arm until its timeout
magGuided.cleanup = function () {
    if (state === 'starting' || state === 'collect') {
        MSP.send_message(MSPCodes.MSP2_INAV_MAG_CALIBRATION_CANCEL, false, false);
    }
    close();
};

export default magGuided;
