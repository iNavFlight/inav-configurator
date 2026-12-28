'use strict';

import GUI from './../js/gui';
import FC from './fc';
import MSP from './msp';
import MSPCodes from './../js/msp/MSPCodes';
import mspHelper from './msp/MSPHelper';
import MSPChainerClass from './msp/MSPchainer';
import features from './feature_framework';
import periodicStatusUpdater from './periodicStatusUpdater';
import { mixer } from './model';
import jBox from 'jbox';
import i18n from './localization';
import defaultsDialogData from './defaults_dialog_entries.js';
import Settings from './settings.js';
import wizardUiBindings from './wizard_ui_bindings';
import wizardSaveFramework from './wizard_save_framework';
import { cleanCraftName, isValidCraftName, craftNameForDisplay, craftNamePayload } from './craftName';
import dialog from './dialog';

var savingDefaultsModal;

var defaultsDialog = (function () {

    let publicScope = {},
        privateScope = {};

    let $container;

    privateScope.wizardSettings = [];
    privateScope.needsShow = false;

    // Ensure we're waiting until the setting is loaded.
    publicScope.init = async function () {
        const setting = await mspHelper.getSetting("applied_defaults")
        if (setting.value > 0) {
            return; //Defaults were applied, we can just ignore
        }
        
        $container = $("#defaults-wrapper");
        privateScope.render();
        $container.show();
    };


    privateScope.setFeaturesBits = function (selectedDefaultPreset) {

        if (selectedDefaultPreset.features && selectedDefaultPreset.features.length > 0) {
            features.reset();

            for (const feature of selectedDefaultPreset.features) {
                if (feature.state) {
                    features.set(feature.bit);
                } else {
                    features.unset(feature.bit);
                }
            }

            features.execute(function () {
                privateScope.setSettings(selectedDefaultPreset);
            });
        } else {
            privateScope.setSettings(selectedDefaultPreset);
        }
    };

    privateScope.saveWizardStep = function (selectedDefaultPreset, wizardStep) {
        const steps = selectedDefaultPreset.wizardPages;
        const stepName = steps[wizardStep];

        if (stepName == "receiver") {
            let $receiverPort = $container.find('#wizard-receiver-port');
            let receiverPort = $receiverPort.val();

            if (receiverPort != "-1") {
                privateScope.wizardSettings.push({
                    name: "receiverPort",
                    value: receiverPort
                });
            }

            privateScope.wizardSettings.push({
                name: "receiverProtocol",
                value: $container.find('#wizard-receiver-protocol option:selected').text()
            });
        } else if (stepName == "gps") {
            let port = $container.find('#wizard-gps-port').val();
            let baud = $container.find('#wizard-gps-baud').val();
            let protocol = $container.find('#wizard-gps-protocol option:selected').text();

            privateScope.wizardSettings.push({
                name: "gpsPort",
                value: {
                    port: port,
                    baud: baud
                }
            });

            privateScope.wizardSettings.push({
                name: "gpsProtocol",
                value: protocol
            });
        }

        privateScope.wizard(selectedDefaultPreset, wizardStep + 1);
    };

    privateScope.wizard = function (selectedDefaultPreset, wizardStep) {

        const steps = selectedDefaultPreset.wizardPages;
        const stepsCount = selectedDefaultPreset.wizardPages.length;
        const stepName = steps[wizardStep];

        if (wizardStep >= stepsCount) {
            //This is the last step, time to finalize
            $container.hide();

            wizardSaveFramework.persist(privateScope.wizardSettings, function () {
                mspHelper.saveToEeprom(function () {
                    //noinspection JSUnresolvedVariable
                    GUI.log(i18n.getMessage('configurationEepromSaved'));
                    if (selectedDefaultPreset.reboot) {
                        privateScope.reboot();
                    }
                });
            });
        } else {
            const $content = $container.find('.defaults-dialog__wizard');

            $content.unbind();

            import(`./../wizard/step-${stepName}.html?raw`).then(({default: data}) => {
                $content.html("");
                $(data).appendTo($content);

                import('./../wizard/step-buttons.html?raw').then(({default: data}) => {
                    $(data).appendTo($content);

                    $content.on('click', '#wizard-next', function () {
                        privateScope.saveWizardStep(selectedDefaultPreset, wizardStep);
                    });

                    $content.on('click', '#wizard-skip', function () {
                        privateScope.wizard(selectedDefaultPreset, wizardStep + 1);
                    });

                    if (stepName == "receiver") {
                        /**
                         * Bindings executed when the receiver wizard tab is loaded
                         */
                        wizardUiBindings.receiver($content);
                    } else if (stepName == "gps") {
                        /**
                         * Bindings executed when the GPS wizard tab is loaded
                         * 
                         */
                        wizardUiBindings.gps($content);
                    }

                    Settings.configureInputs().then(
                        function () {
                            console.log('configure done');
                            $container.find('.defaults-dialog__content').hide();
                            $container.find('.defaults-dialog__wizard').show();

                            savingDefaultsModal.close();
                            $container.show();
                        }
                    );
                });
            });
        }

    };

    privateScope.reboot = function () {
        periodicStatusUpdater.resume();

        GUI.tab_switch_cleanup(function () {
            MSP.send_message(MSPCodes.MSP_SET_REBOOT, false, false, function () {
                //noinspection JSUnresolvedVariable
                if (typeof savingDefaultsModal !== 'undefined') {
                    savingDefaultsModal.close();
                }
                GUI.log(i18n.getMessage('deviceRebooting'));
                GUI.handleReconnect(false);
            });
        });
    };

    privateScope.finalize = function (selectedDefaultPreset) {
        if (selectedDefaultPreset.wizardPages) {
            privateScope.wizard(selectedDefaultPreset, 0);
        } else {
            mspHelper.saveToEeprom(function () {
                //noinspection JSUnresolvedVariable
                GUI.log(i18n.getMessage('configurationEepromSaved'));
                if (selectedDefaultPreset.reboot) {
                    privateScope.reboot();
                }
            });
        }
    };

    /**
     * Undoes what a preset changed before it stopped part-way: the selected profiles, and the
     * applied_defaults marker that would otherwise hide this dialog on the next connection.
     */
    privateScope.abandonPreset = function (controlProfile, batteryProfile) {
        const undoChainer = MSPChainerClass();
        undoChainer.setChain([
            function (callback) {
                MSP.send_message(MSPCodes.MSP_SELECT_SETTING, [controlProfile], false, callback);
            },
            function (callback) {
                MSP.send_message(MSPCodes.MSP2_INAV_SELECT_BATTERY_PROFILE, [batteryProfile], false, callback);
            },
            function (callback) {
                mspHelper.setSetting('applied_defaults', 0, callback);
            }
        ]);
        undoChainer.setExitPoint(function () {
            savingDefaultsModal.close();
            periodicStatusUpdater.resume();
            privateScope.applying = false;
            $container.show();
        });
        undoChainer.execute();
    };

    privateScope.setSettings = function (selectedDefaultPreset) {
        if(selectedDefaultPreset.reboot) {
            periodicStatusUpdater.stop();
        }
        
        var currentControlProfile = parseInt($("#profilechange").val());
        var currentBatteryProfile = parseInt($("#batteryprofilechange").val());

        var controlProfileSettings = [];
        var batterySettings = [];
        var miscSettings = [];

        selectedDefaultPreset.settings.forEach(input => {
            if (FC.isControlProfileParameter(input.key)) {
                controlProfileSettings.push(input);
            } else if (FC.isBatteryProfileParameter(input.key)) {
                batterySettings.push(input);
            } else {
                miscSettings.push(input);
            }
        });
        
        var settingsChainer = MSPChainerClass();
        var chain = [];

        miscSettings.forEach(input => {
            chain.push(function (callback) {
                mspHelper.setSetting(input.key, input.value, callback);
            });
        });

        // Set control and battery parameters on all 3 profiles
        for (let profileIdx = 0; profileIdx < 3; profileIdx++){
            chain.push(function (callback) {
                MSP.send_message(MSPCodes.MSP_SELECT_SETTING, [profileIdx], false, callback);
            });
            controlProfileSettings.forEach(input => {
                chain.push(function (callback) {
                    mspHelper.setSetting(input.key, input.value, callback);
                });
            });

            chain.push(function (callback) {
                MSP.send_message(MSPCodes.MSP2_INAV_SELECT_BATTERY_PROFILE, [profileIdx], false, callback);
            });
            batterySettings.forEach(input => {
                chain.push(function (callback) {
                    mspHelper.setSetting(input.key, input.value, callback);
                });
            });
        }
        
        // Set Mixers
        if (selectedDefaultPreset.mixerToApply) {
            let currentMixerPreset = mixer.getById(selectedDefaultPreset.mixerToApply);

            mixer.loadServoRules(FC, currentMixerPreset);
            mixer.loadMotorRules(FC, currentMixerPreset);
            
            FC.MIXER_CONFIG.platformType = currentMixerPreset.platform;
            FC.MIXER_CONFIG.appliedMixerPreset = selectedDefaultPreset.mixerToApply;
            FC.MIXER_CONFIG.motorStopOnLow = (currentMixerPreset.motorStopOnLow === true) ? true : false;
            FC.MIXER_CONFIG.hasFlaps = (currentMixerPreset.hasFlaps === true) ? true : false;

            FC.SERVO_RULES.cleanup();
            FC.SERVO_RULES.inflate();
            FC.MOTOR_RULES.cleanup();
            FC.MOTOR_RULES.inflate();
            
            chain = chain.concat([
                mspHelper.saveMixerConfig,
                function (callback) {
                    mspHelper.sendServoMixer(callback, function () {
                        privateScope.abandonPreset(currentControlProfile, currentBatteryProfile);
                    });
                },
                mspHelper.sendMotorMixer
            ]);
        }
            
        chain.push(function (callback) {
            MSP.send_message(MSPCodes.MSP_SELECT_SETTING, [currentControlProfile], false, callback);
        });
            
        chain.push(function (callback) {
            MSP.send_message(MSPCodes.MSP2_INAV_SELECT_BATTERY_PROFILE, [currentBatteryProfile], false, callback);
        });
        
        settingsChainer.setChain(chain);
        settingsChainer.setExitPoint(function () {
            privateScope.finalize(selectedDefaultPreset);
        });
        
        settingsChainer.execute();        
    }

    // The craft name field: cleaned while typing; the presets stay locked until it holds a name
    privateScope.craftName = function () {
        return craftNameForDisplay($container.find('#defaults-craft-name').val());
    };

    // original classes: main.css .default_btn a.disabled and .inputRequiredWarning
    privateScope.updateCraftNameLock = function () {
        const ok = isValidCraftName(privateScope.craftName());
        $container.find('.defaults_btn a').toggleClass('disabled', !ok);
        $container.find('#defaults-craft-name').toggleClass('inputRequiredWarning', !ok);
    };

    privateScope.bindCraftName = function () {
        const $input = $container.find('#defaults-craft-name');
        $input.val(cleanCraftName(FC.CONFIG.name));
        $input.off('input.craftName').on('input.craftName', function () {
            const clean = cleanCraftName(this.value);
            if (clean !== this.value) this.value = clean;
            privateScope.updateCraftNameLock();
        });
        privateScope.updateCraftNameLock();
        setTimeout(() => $input.trigger('focus'), 0);
    };

    privateScope.onPresetClick = function (event) {
        event.preventDefault();
        // one preset only: a second click during the name's MSP round trip would start the
        // whole chain again
        if (privateScope.applying) {
            return;
        }
        const name = privateScope.craftName();
        if (!isValidCraftName(name)) {
            privateScope.updateCraftNameLock();
            $container.find('#defaults-craft-name').trigger('focus');
            return;
        }
        privateScope.applying = true;
        const { currentTarget } = event;
        // the name goes to the FC first; the preset's EEPROM save keeps it. A write the FC
        // never got (refused, or dropped after the retries) or answered as error stops here;
        // the dialog stays open
        MSP.promise(MSPCodes.MSP_SET_NAME, craftNamePayload(name)).then((r) => r !== false && !r.error, () => false).then((landed) => {
            if (!landed) {
                privateScope.applying = false;
                GUI.log(i18n.getMessage('defaultsDialogCraftNameFailed'));
                dialog.alert(i18n.getMessage('defaultsDialogCraftNameFailed'));
                return;
            }
            FC.CONFIG.name = name;
            periodicStatusUpdater.updateCraftName();
            privateScope.applyPreset({ currentTarget });
        }).catch((error) => console.error('Applying the preset failed:', error));
    };

    privateScope.applyPreset = function (event) {
        savingDefaultsModal = new jBox('Modal', {
            width: 400,
            height: 120,
            animation: false,
            closeOnClick: false,
            closeOnEsc: false,
            content: $('#modal-saving-defaults')
        }).open();

        $container.hide();

        let selectedDefaultPreset = defaultsDialogData[$(event.currentTarget).data("index")];
        if (selectedDefaultPreset && selectedDefaultPreset.settings) {

            if (selectedDefaultPreset.id == 0) {
                // Close applying preset dialog if keeping current settings.
                savingDefaultsModal.close();
            }

            mspHelper.loadFeatures(function () {
                privateScope.setFeaturesBits(selectedDefaultPreset)
            });
        } else {
            savingDefaultsModal.close();
        }
    };

    privateScope.render = function () {
        privateScope.applying = false;
        $container.find('.defaults-dialog__content').show();
        $container.find('.defaults-dialog__wizard').hide();
        let $place = $container.find('.defaults-dialog__options');
        $place.html("");
        for (let i in defaultsDialogData) {
            if (defaultsDialogData.hasOwnProperty(i)) {
                let preset = defaultsDialogData[i];
                let $element = $("<div class='default_btn defaults_btn'>\
                        <a class='confirm' href='#'></a>\
                    </div>")

                if (preset.notRecommended) {
                    $element.addClass("defaults_btn--not-recommended");
                }

                $element.find("a").html(preset.title);
                $element.data("index", i).on('click', privateScope.onPresetClick)
                $element.appendTo($place);
            }
        }
        privateScope.bindCraftName();
    }

    return publicScope;
})();

export default defaultsDialog;
