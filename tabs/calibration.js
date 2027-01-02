'use strict';

import MSPChainerClass from './../js/msp/MSPchainer';
import mspHelper from './../js/msp/MSPHelper';
import MSPCodes from './../js/msp/MSPCodes';
import MSP from './../js/msp';
import GUI from './../js/gui';
import FC from './../js/fc';
import { MAG_LEARN_FLAG, magLearnStatusText, magLearnedZero, magLearnedYawTrim } from './../js/magLearnStatus';
import timeout from './../js/timeouts';
import { refusedByFc } from './../js/mspWriteOutcome';
import interval from './../js/intervals';
import i18n from './../js/localization';
import Settings from './../js/settings';
import jBox from 'jbox';

const calibrationTab = {};

// Module-scoped (not local to initialize()) so cleanup() below can close it too.
let modalMagAlign;

// Pure functions of their arguments -- module-scoped rather than redeclared on
// every calibrationTab.initialize() call.
function magAlignmentSettingsEqual(a, b) {
    return a.every(function (setting, i) { return setting.value === b[i].value; });
}

// mag_yaw_trim as the board holds it, in decidegrees: the input can show an edit not saved yet, or a value the board
// has replaced since (a learned save, a compass calibration)
let storedYawTrim = null;
let yawTrimEdited = false;

function refreshYawTrim() {
    return mspHelper.getSetting('mag_yaw_trim').then(function (result) {
        if (!result) {
            return;
        }
        storedYawTrim = result.value;
        if (!yawTrimEdited) {
            $('#MagYawTrim').val((storedYawTrim / 10).toFixed(1));
        }
        updateMagLearnStatus();
    });
}

// A refresh nothing waits for: a failed read leaves the input as it was
function refreshYawTrimInBackground() {
    refreshYawTrim().catch(function (err) {
        console.error('mag_yaw_trim did not load', err);
    });
}

function updateMagLearnStatus() {
    const text = magLearnStatusText(FC.MAG_LEARN, FC.getMagnetometerCalibrated(), i18n.getMessage);
    // The column says what the flight learned; why it was or was not written shows on its title
    $('#mag-learned-title').attr('title', text);

    const learned = magLearnedZero(FC.MAG_LEARN, FC.CALIBRATION_DATA.magZero);
    $('#mag-calibrated-data').toggleClass('with-learned', learned !== null);
    if (learned) {
        ['X', 'Y', 'Z'].forEach(function (item) {
            $('[name=MagLearned' + item + ']').val(learned[item]);
        });
    }
    const trim = storedYawTrim === null ? null : magLearnedYawTrim(FC.MAG_LEARN, storedYawTrim);
    $('[name=MagLearnedYawTrim]').val(trim === null ? '' : (trim / 10).toFixed(1));
}

// Only the offsets the board wrote: an unsaved edit elsewhere in the tab stays
function updateMagZero() {
    ['X', 'Y', 'Z'].forEach(function (item) {
        $('[name=Mag' + item + ']').val(FC.CALIBRATION_DATA.magZero[item]);
    });
    updateMagLearnStatus();
}

// Progress while armed and the outcome after the disarm change with the tab open; a save shows the new offsets
function pollMagLearn() {
    const savedBefore = FC.MAG_LEARN.flags & MAG_LEARN_FLAG.SAVED;
    MSP.send_message(MSPCodes.MSP2_INAV_MAG_LEARN, false, false, function () {
        updateMagLearnStatus();
        if (!savedBefore && (FC.MAG_LEARN.flags & MAG_LEARN_FLAG.SAVED)) {
            MSP.send_message(MSPCodes.MSP_CALIBRATION_DATA, false, false, updateMagZero);
            refreshYawTrimInBackground();
        }
    });
}

function formatMagAlignment(alignment) {
    var roll = alignment[0].value / 10;
    var pitch = alignment[1].value / 10;
    var yaw = alignment[2].value / 10;

    if (roll === 0 && pitch === 0 && yaw === 0) {
        var alignSetting = alignment[3];
        var names = alignSetting.setting?.table?.values || [];
        return names[alignSetting.value] || alignSetting.value;
    }
    return roll + ", " + pitch + ", " + yaw;
}

// The FC answers a calibration request with '!' while armed and does not start
// it (fc_msp.c, MSP_ACC_CALIBRATION and siblings) - say so instead of "started".
function logCalibrationStart(startedKey) {
    return function (response) {
        GUI.log(i18n.getMessage(refusedByFc(response) ? 'calibrationRefusedByFc' : startedKey));
    };
}

calibrationTab.model = (function () {
    var publicScope = {},
        privateScope = {};

    privateScope.step = null;

    publicScope.next = function () {

        if (privateScope.step === null) {
            privateScope.step = 1;
        } else {
            var count = 0;
            for (var i = 0; i < 6; i++) {
                if (FC.CALIBRATION_DATA.acc['Pos' + i] === 1) {
                    count++;
                }
            }

            privateScope.step = count;
        }

        console.log(privateScope.step);

        if (privateScope.step > 5) {
            privateScope.step = null;
        }

        return privateScope.step;
    };

    publicScope.getStep = function () {
        return privateScope.step;
    };

    return publicScope;
})();

calibrationTab.initialize = function (callback) {

    var loadChainer = new MSPChainerClass(),
        saveChainer = new MSPChainerClass(),
        modalStart,
        modalStop,
        modalProcessing,
        settingsLoaded = Promise.resolve();

    modalMagAlign = undefined; // reset the module-scoped modal handle for this tab session

    if (GUI.active_tab !== this) {
        GUI.active_tab = this;
    }
    loadChainer.setChain([
        mspHelper.queryFcStatus,
        mspHelper.loadSensorConfig,
        mspHelper.loadCalibrationData
    ]);
    loadChainer.setExitPoint(loadHtml);
    loadChainer.execute();

    saveChainer.setChain([
        mspHelper.saveCalibrationData,
        Settings.saveInputs,
        mspHelper.saveToEeprom
    ]);
    saveChainer.setExitPoint(reboot);

    function reboot() {
        //noinspection JSUnresolvedVariable
        GUI.log(i18n.getMessage('configurationEepromSaved'));

        GUI.tab_switch_cleanup(function() {
            MSP.send_message(MSPCodes.MSP_SET_REBOOT, false, false, reinitialize);
        });
    }

    function reinitialize() {
        //noinspection JSUnresolvedVariable
        GUI.log(i18n.getMessage('deviceRebooting'));
        GUI.handleReconnect($('.tab_calibration a'));
    }

    function loadHtml() {
        import('./calibration.html?raw').then(({default: html}) => GUI.load(html, Settings.processHtml(processHtml))).catch(function (err) {
            console.error('Calibration tab failed to load', err);
        });
    }

    function updateCalibrationSteps() {
        for (var i = 0; i < 6; i++) {
            var $element = $('[data-step="' + (i + 1) + '"]');

            if (FC.CALIBRATION_DATA.acc['Pos' + i] === 0) {
                $element.removeClass('finished').removeClass('active');
            } else {
                $element.addClass("finished").removeClass('active');
            }
        }
    }

    function updateSensorData() {
        var pos = ['X', 'Y', 'Z'];
        pos.forEach(function (item) {
            $('[name=accGain' + item + ']').val(FC.CALIBRATION_DATA.accGain[item]);
            $('[name=accZero' + item + ']').val(FC.CALIBRATION_DATA.accZero[item]);
            $('[name=Mag' + item + ']').val(FC.CALIBRATION_DATA.magZero[item]);
            $('[name=MagGain' + item + ']').val(FC.CALIBRATION_DATA.magGain[item]);
        });
        $('[name=OpflowScale]').val(FC.CALIBRATION_DATA.opflow.Scale);
        updateCalibrationSteps();
        updateMagLearnStatus();
    }

    // The board may have saved learned offsets since the tab loaded: save on top of what it holds now. A save before
    // the settings have loaded would leave the learning switch out.
    function saveCalibration(change) {
        settingsLoaded.then(function () {
            // The trim too, unless edited here: Settings.saveInputs writes the input
            return yawTrimEdited ? null : refreshYawTrim();
        }).then(function () {
            MSP.send_message(MSPCodes.MSP_CALIBRATION_DATA, false, false, function () {
                change();
                saveChainer.execute();
            });
        }).catch(function (err) {
            console.error('Calibration settings did not load, nothing saved', err);
        });
    }

    // Reads the settings the firmware's compass-orientation auto-detect (run as
    // part of MSP_MAG_CALIBRATION on capable boards, see hasCalibrationOrientationDetection)
    // writes on success. Detection is confidence-gated and simply leaves these
    // untouched on failure, so the caller must diff against a before/after snapshot
    // to tell "detected" from "not confident enough".
    //
    // Known limitation: firmware doesn't expose a separate confidence/success flag over
    // MSP, so a before==after result is ambiguous -- it could mean detection genuinely
    // wasn't confident, OR it confidently redetected an orientation that was already
    // correct (e.g. a previous manual wizard run). reportMagCalibrationOrientation()'s
    // "not detected" modal wording is deliberately hedged to cover both cases; a real fix
    // would need a firmware-side confidence flag added to the MSP response.
    function getMagAlignmentSettings() {
        return Promise.all([
            mspHelper.getSetting("align_mag_roll"),
            mspHelper.getSetting("align_mag_pitch"),
            mspHelper.getSetting("align_mag_yaw"),
            mspHelper.getSetting("align_mag"),
        ]);
    }

    function reportMagCalibrationOrientation(beforePromise) {
        Promise.all([beforePromise, getMagAlignmentSettings()]).then(function (result) {
            var before = result[0], after = result[1];
            var content;
            if (magAlignmentSettingsEqual(before, after)) {
                content = $('#modal-mag-align-not-detected');
            } else {
                $('#modal-mag-align-setting').text(formatMagAlignment(after));
                content = $('#modal-mag-align-done');
            }
            modalMagAlign = new jBox('Modal', {
                width: 460,
                height: 200,
                animation: false,
                closeOnClick: true,
                content: content
            }).open();
        }).catch(function (err) {
            // MSP timeout/disconnect while reading the before/after alignment settings --
            // without this, the calibration finishes silently with no follow-up modal at all.
            console.error('Failed to read compass alignment settings after calibration:', err);
            GUI.log(i18n.getMessage('magCalibOrientationReportFailed'));
        });
    }

    function checkFinishAccCalibrate() {
        if (calibrationTab.model.next() === null) {
            modalStop = new jBox('Modal', {
                width: 400,
                height: 200,
                animation: false,
                closeOnClick: false,
                closeOnEsc: false,
                content: $('#modal-acc-calibration-stop')
            }).open();
        }
        updateSensorData();
    }

    function calibrateNew() {
        var newStep = null,
            $button = $(this);

        if (calibrationTab.model.getStep() === null) {
            for (var i = 0; i < 6; i++) {
                if (FC.CALIBRATION_DATA.acc['Pos' + i] === 1) {
                    FC.CALIBRATION_DATA.acc['Pos' + i] = 0;
                }
            }
            updateCalibrationSteps();
            modalStart = new jBox('Modal', {
                width: 400,
                height: 200,
                animation: false,
                closeOnClick: false,
                closeOnEsc: false,
                content: $('#modal-acc-calibration-start')
            }).open();
        } else {
            newStep = calibrationTab.model.next();
        }

        /*
         * Communication
         */
        if (newStep !== null) {
            $button.addClass('disabled');

            modalProcessing = new jBox('Modal', {
                width: 400,
                height: 120,
                animation: false,
                closeOnClick: false,
                closeOnEsc: false,
                content: $('#modal-acc-processing')
            }).open();

            MSP.send_message(MSPCodes.MSP_ACC_CALIBRATION, false, false, logCalibrationStart('initialSetupAccelCalibStarted'));

            timeout.add('acc_calibration_timeout', function () {
                $button.removeClass('disabled');

                modalProcessing.close();
                MSP.send_message(MSPCodes.MSP_CALIBRATION_DATA, false, false, checkFinishAccCalibrate);
                GUI.log(i18n.getMessage('initialSetupAccelCalibEnded'));
            }, 2000);
        }
    }

    function setupCalibrationButton(callback) {
        if (FC.getAccelerometerCalibrated()) {
            $('#calibrate-start-button').html(i18n.getMessage("AccResetBtn"));
            $('#calibrate-start-button').prop("title", i18n.getMessage("AccResetBtn"));
            $('#calibrate-start-button').removeClass("calibrate");
            $('#calibrate-start-button').addClass("resetCalibration");
        } else {
            $('#calibrate-start-button').html(i18n.getMessage("AccBtn"));
            $('#calibrate-start-button').prop("title", i18n.getMessage("AccBtn"));
            $('#calibrate-start-button').addClass("calibrate");
            $('#calibrate-start-button').removeClass("resetCalibration");
        }
    
        if (callback) callback();
    }
    
    function actionCalibrateButton(callback) {
        if ($('#calibrate-start-button').hasClass("resetCalibration")) {
            resetAccCalibration();
        } else {
            calibrateNew();
        }
    
        
    }

    function resetAccCalibration() {
        saveCalibration(function () {
            ['X', 'Y', 'Z'].forEach(function (item) {
                FC.CALIBRATION_DATA.accGain[item] = 4096;
                FC.CALIBRATION_DATA.accZero[item] = 0;
            });
        });
    }

    function processHtml(settingsPromise) {
        settingsLoaded = Promise.resolve(settingsPromise);
        // Module scope: nothing of the last visit, or of another board, until the settings are in
        storedYawTrim = null;
        $('#calibrateButtonSave').on('click', function () {
            const opflowScale = Number.parseFloat($('[name=OpflowScale]').val());
            saveCalibration(function () {
                FC.CALIBRATION_DATA.opflow.Scale = opflowScale;
            });
        });

        if (FC.SENSOR_CONFIG.magnetometer === 0) {
            //Comment for test
            $('#mag_btn, #mag-calibrated-data, #mag-learn-setting').css('pointer-events', 'none').css('opacity', '0.4');
        } else {
            // A click before the board's value arrives would be overwritten by it, and saved as the board had it
            $('#mag-learn-setting').css('pointer-events', 'none');
            settingsLoaded.then(function () {
                $('#mag-learn-setting').css('pointer-events', '');
            }).catch(function (err) {
                console.error('Calibration tab settings failed to load', err);
            });
        }

        if (FC.SENSOR_CONFIG.opflow === 0) {
            //Comment for test
            $('#opflow_btn, #opflow-calibrated-data').css('pointer-events', 'none').css('opacity', '0.4');
        }

        $('#mag_btn').on('click', function () {
            // Snapshot before the spin so we can tell whether the firmware's
            // auto-detect actually changed anything (see reportMagCalibrationOrientation).
            var magAlignBefore = FC.hasCalibrationOrientationDetection() ? getMagAlignmentSettings() : null;

            MSP.send_message(MSPCodes.MSP_MAG_CALIBRATION, false, false, logCalibrationStart('initialSetupMagCalibStarted'));

            var button = $(this);

            $(button).addClass('disabled');

            let modalProcessing = new jBox('Modal', {
                width: 400,
                height: 120,
                animation: false,
                closeOnClick: false,
                closeOnEsc: false,
                content: $('#modal-compass-processing').clone()
            }).open();

            var countdown = 30;
            interval.add('compass_calibration_interval', function () {
                countdown--;
                if (countdown === 0) {
                    setTimeout(function () {
                        $(button).removeClass('disabled');

                        modalProcessing.close();
                        GUI.log(i18n.getMessage('initialSetupMagCalibEnded'));

                        MSP.send_message(MSPCodes.MSP_CALIBRATION_DATA, false, false, updateSensorData);
                        interval.remove('compass_calibration_interval');
                        // The calibration sets the trim back to 0
                        refreshYawTrimInBackground();

                        //Cleanup
                       //delete modalProcessing;
                        $('.jBox-wrapper').remove();

                        if (magAlignBefore !== null) {
                            reportMagCalibrationOrientation(magAlignBefore);
                        }
                    }, 1000);
                } else {
                    modalProcessing.content.find('.modal-compass-countdown').text(countdown);
                }

            }, 1000);
        });

        $('#opflow_btn').on('click', function () {
            MSP.send_message(MSPCodes.MSP2_INAV_OPFLOW_CALIBRATION, false, false, logCalibrationStart('initialSetupOpflowCalibStarted'));

            var button = $(this);

            $(button).addClass('disabled');

            modalProcessing = new jBox('Modal', {
                width: 400,
                height: 120,
                animation: false,
                closeOnClick: false,
                closeOnEsc: false,
                content: $('#modal-opflow-processing')
            }).open();

            var countdown = 30;
            interval.add('opflow_calibration_interval', function () {
                countdown--;
                $('#modal-opflow-countdown').text(countdown);
                if (countdown === 0) {
                    $(button).removeClass('disabled');

                    modalProcessing.close();
                    GUI.log(i18n.getMessage('initialSetupOpflowCalibEnded'));
                    MSP.send_message(MSPCodes.MSP_CALIBRATION_DATA, false, false, updateSensorData);
                    interval.remove('opflow_calibration_interval');
                }
            }, 1000);
        });

        $('#modal-start-button').on('click', function () {
            modalStart.close();
            calibrationTab.model.next();
        });

        $('#modal-stop-button').on('click', function () {
            modalStop.close();
        });

        $('#modal-mag-align-done-ok, #modal-mag-align-not-detected-ok').on('click', function () {
            if (modalMagAlign) {
                modalMagAlign.close();
            }
        });

        // translate to user-selected language
       i18n.localize();

        setupCalibrationButton();
        $('#calibrate-start-button').on('click', actionCalibrateButton);
       
        MSP.send_message(MSPCodes.MSP_CALIBRATION_DATA, false, false, updateSensorData);
        MSP.send_message(MSPCodes.MSP2_INAV_MAG_LEARN, false, false, function () {
            updateMagLearnStatus();
            if (FC.MAG_LEARN.supported) {
                interval.add('mag_learn_status', pollMagLearn, 1000);
            }
        });
        settingsLoaded.then(function () {
            // Settings.processHtml() drops the switch when the firmware has no ahrs_gsf_yaw: the box goes with it
            $('#gsf-box').toggleClass('is-hidden', $('#gsfAhrs').length === 0);
            if ($('#MagYawTrim').length) {
                yawTrimEdited = false;
                storedYawTrim = Math.round(Number.parseFloat($('#MagYawTrim').val()) * 10);
                $('#MagYawTrim').on('input', function () {
                    yawTrimEdited = true;
                });
                updateMagLearnStatus();
            }
        }).catch(function (err) {
            console.error('Calibration tab settings failed to load', err);
        });

        GUI.content_ready(callback);
    }
};

calibrationTab.cleanup = function (callback) {
    // reportMagCalibrationOrientation() can leave this open if the user switches tabs
    // before dismissing it -- without this, it stays visible over whatever tab they land on.
    if (modalMagAlign) {
        modalMagAlign.close();
    }

    if (callback) callback();
};

export default calibrationTab;
