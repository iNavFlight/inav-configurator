'use strict';


import wNumb from 'wnumb/wNumb';
import noUiSlider from 'nouislider';

import mspHelper from './../js/msp/MSPHelper';
import MSPCodes from './../js/msp/MSPCodes';
import MSP from './../js/msp';
import GUI from './../js/gui';
import FC from './../js/fc';
import adjustBoxNameIfPeripheralWithModeID from './../js/peripherals';
import i18n from './../js/localization';
import interval from './../js/intervals';
import store from './../js/store';
import CONFIGURATOR from './../js/data_storage';
import { videoSystemChoices, needsMspDisplayPort, hasMspDisplayPort, hasLegacyDjiPort } from './../js/osdVideoSystems';
import {
    RADIO_WIZARD_STORE_KEY, RADIO_WIZARD_EXPANDED_STORE_KEY, normalizeWizardState, normalizeWizardExpanded, modeListShown,
    RADIO_WIZARD_MODEL_STORE_KEY, RADIO_WIZARD_MODEL_ASSIGNMENT, normalizeWizardModel, wizardModelPreset,
} from './../js/radioWizard';
import {
    VIDEO_SYSTEM_SETTING, isArmed, compareVideoSystem, encodeVideoSystem, videoSystemLocks, modeRangesChanged, createVideoSystemWriter,
} from './../js/radioWizardVideo';
import {
    TEMPLATES, PROFILES, EDGETX_BOARDS, RADIOS, ACRO, radioTemplateId, radioForBoard, normalizeKnobs, modeById, wizardPlatform, platformProfile,
    radioModelBoard, modelBoard, modelRadioBoards, armingOf, planAdjustments, encodeAdjustmentRangeWrite, MAX_ADJUSTMENT_RANGES,
    planOsdLayouts, OSD_NONE, OSD_SCREENS, decodeOsdLayoutCounts, decodeOsdLayout,
    DEFAULT_RADIO_ID, CUSTOM_RADIO_STORE_KEY, CUSTOM_RADIO_DRAFT_STORE_KEY, isCustomRadio, normalizeCustomRadios, registerCustomRadios,
    customRadioStoreValue, transcribeRows, registerRowTemplates, templateForCard, templateWithoutPresets, moveRadioElement, PRESETS,
    FIRST_AUX_CHANNEL, ETHOS_RADIOS, isEthosRadio, DEFAULT_RCMAP,
    ETHOS_RELEASE, ETHOS_MIN_FIRMWARE, ethosRowTargets, ethosModel, nextEthosModelFile, offeredVariants, armKnobs,
    adjustmentsWritten, otherAdjustmentChannels, reservedUsers, dependsOnChannel,
} from './../js/radioSetup/index.js';
import {
    AVATAR_POSITIONS_STORE_KEY, normalizeAvatarPositions, positionsOf, setElementPlace, movablePositions, withMovablePositions,
    positionEditKind, positionEditActive, togglePositionEdit, draggable, dragPlace,
} from './../js/radioAvatarPositions';
import { createPointerDrag, svgPoint } from './../js/radioWizardPointerDrag';
import { encodeLayoutItem } from './../js/osdLayouts';
import { FLIGHT_MODES } from './../js/flightModes.js';
import { parseRadioYaml, compareRadioWithTemplate, sdWritePlan, modelPlacement } from './../js/radioSetup/radioSd.js';
import {
    RADIO_WIZARD_SETUP_STORE_KEY, normalizeWizardSetup, setCellOverride, decodeCell, planApply, rcMapToString, presetsOffered, channelChoices,
} from './../js/radioWizardPanel';
import { presetUsedSwitches, servoRuleRcChannels, chainLines } from './../js/radioWizardPreset';
import {
    RADIO_WIZARD_KNOBS_STORE_KEY, assignmentModel, presetModel, knobChoices, setKnob, setKnobStep, encodeKnob,
    servoPlanFunctions, RADIO_WIZARD_LINK_STORE_KEY, checkStoredRanges,
} from './../js/radioWizardKnobs';
import { LINK_IDS, linkOf, normalizeLink } from './../js/radioWizardLink';
import {
    modeGroups, editKey, openControl, applyControl, applyLoaded, presetChangesOf, withPresetChanges, presetToCustom, presetEditVerdict, reverseValues, hasVtolMode, latchingSwitches, vtolOffered, vtolValues,
    armOnSlowElement, armNoticeDue,
} from './../js/radioWizardEdit';
import {
    RADIO_WIZARD_CUSTOM_STORE_KEY, normalizeCustomModels, customStoreValue, linkCustoms, linkedModel, linkedPreset, modelUnsaved, lostChanges,
    customNameMax, customNameText, modelChoices, chooseModel, setCustomName, customModelName, planCustomSave, saveCustom, resetModelChanges,
    RADIO_WIZARD_NAMES_STORE_KEY, aircraftNames, withAircraftNames, withoutSuggestedName,
} from './../js/radioWizardCustom';
import {
    modelFileData, serializeModelFile, parseModelFile, resolveModelFile, applyModelFile, writeModelFile, readModelFile, filePositionsDiffer,
} from './../js/radioWizardFile';
import { VOICES, DEFAULT_VOICE } from './../js/radioSetup/voices.js';
import { cardChoice, watchCards, runCardWrite, ANY_BOARD } from './../js/radioWizardCard';
import { NEW_RADIO_VALUE, normalizeEdit, draftOf, draftUnsaved, applyLoadedCustom } from './../js/radioWizardRadio';
import { createRadioEditor } from './../js/radioWizardRadioEditor';
import { runFcApply, writeAdjustmentRanges, writeOsdLayouts } from './../js/radioWizardApply';
import { loadRadioModel, skippedParams, skippedKey } from './../js/radioWizardLoad';
import { buildAvatarModel, buildRadioAvatarModel, avatarElement, createAvatarLive, LIVE_NO_SIGNAL, LIVE_OUT_OF_RANGE } from './../js/radioAvatar';
import { renderAvatarSvg, positionSymbols } from './../js/radioAvatarSvg';
import { readPerFc, writePerFc } from './../js/fcIdentity';
import dialog from './../js/dialog';
import { radioWizardDialog, radioWizardConfirm } from './../js/radioWizardDialog';
import {
    SERVO_WIZARD_BUILDS_KEY, MAX_LOGIC_CONDITIONS, TRIGGER_MIN, TRIGGER_MAX, TRIGGER_STEP, CAMBER_MIN_GAP,
    BUTTERFLY_MIN_WIDTH, rolesFromBuild, readTriggers, camberZone, butterflyActive, camberDisplay,
    validateTriggers, planTriggerWrites, sameReading, encodeLogicConditionWrite, runTriggerSave, withTimeout,
    CAMBER_BOXES, CAMBER_BOX_HANDLES, camberBoxRanges, moveCamberLimit, liveState, logicConditionRcChannels, logicConditionChannelUses, triggerRcChannels,
} from './../js/gliderTriggers';


var ORIG_AUX_CONFIG_IDS = [];

const auxiliaryTab = {};

auxiliaryTab.initialize = function (callback) {
    GUI.active_tab_ref = this;
    GUI.active_tab = this;

    let LOCAL_AUX_CONFIG = [];
    let LOCAL_AUX_CONFIG_IDS = [];
    let prevChannelsValues = null;

    MSP.send_message(MSPCodes.MSP_MODE_RANGES, false, false, get_box_ids);

    function get_box_ids() {
        MSP.send_message(MSPCodes.MSP_BOXIDS, false, false, function () {
            FC.generateAuxConfig();

            //Copy global settings into local ones
            LOCAL_AUX_CONFIG = Array.from(FC.AUX_CONFIG);
            LOCAL_AUX_CONFIG_IDS = Array.from(FC.AUX_CONFIG_IDS);

            get_rc_data();
        });
    }

    function get_rc_data() {
        MSP.send_message(MSPCodes.MSP_RC, false, false, get_craft_name);
    }

    // Into FC.CONFIG.name, for the model name of the radio wizard: the OSD tab may have changed it since the connection
    function get_craft_name() {
        MSP.send_message(MSPCodes.MSP_NAME, false, false, load_html);
    }

    function load_html() {
        sort_modes_for_display();
        import('./auxiliary.html?raw').then(({default: html}) => GUI.load(html, process_html));
    }

    // This object separates out the dividers. This is also used to order the modes
    const modeSections = {};
        modeSections["Arming"] = ["ARM", "PREARM"];
        modeSections["Flight Modes"] = ["ANGLE", "HORIZON", "MANUAL", "ANGLE HOLD"];
        modeSections["Navigation Modes"] = ["NAV COURSE HOLD", "NAV CRUISE", "NAV POSHOLD", "NAV RTH", "NAV WP", "GCS NAV"];
        modeSections["Flight Mode Modifiers"] = ["NAV ALTHOLD", "HEADING HOLD", "AIR MODE", "SOARING", "SURFACE", "TURN ASSIST"];
        modeSections["Fixed Wing"] = ["AUTO TUNE", "SERVO AUTOTRIM", "AUTO LEVEL TRIM", "AUTO SPEED", "NAV LAUNCH", "LOITER CHANGE", "FLAPERON", "THRUST REVERSE"];
        modeSections["Multi-rotor"] = ["FPV ANGLE MIX", "TURTLE", "MC BRAKING", "HEADFREE", "HEADADJ"];
        modeSections["OSD Modes"] = ["IN FLIGHT MENU", "OSD OFF", "OSD ALT 1", "OSD ALT 2", "OSD ALT 3"];
        modeSections["FPV Camera Modes"] = ["CAMSTAB", "CAMERA CONTROL 1", "CAMERA CONTROL 2", "CAMERA CONTROL 3", "THERMAL CALIBRATE"];
        modeSections["VTOL"] = ["MIXER PROFILE 2", "MIXER TRANSITION"];
        modeSections["Beeper"] = ["BEEPER", "BEEPER MUTE"];
        modeSections["Gimbal"] = ["GIMBAL LEVEL TILT", "GIMBAL LEVEL ROLL", "GIMBAL LEVEL PAN", "GIMBAL HEADTRACKER", "GIMBAL CENTER"];
        modeSections["Misc Modes"] = ["LEDS OFF", "LIGHTS", "HOME RESET", "WP PLANNER", "MISSION CHANGE", "BLACKBOX", "FAILSAFE", "MULTI FUNCTION", "KILLSWITCH", "TELEMETRY", "MSP RC OVERRIDE", "USER1", "USER2", "USER3", "USER4"];

    function sort_modes_for_display() {
        // Sort the modes
        var tmpAUX_CONFIG = [];
        var tmpAUX_CONFIG_IDS =[];
        var found = false;
        var sortedID = 0;

        for (let i=0; i<LOCAL_AUX_CONFIG.length; i++) {
            tmpAUX_CONFIG[i] = LOCAL_AUX_CONFIG[i];
            tmpAUX_CONFIG_IDS[i] = LOCAL_AUX_CONFIG_IDS[i];
        }

        LOCAL_AUX_CONFIG = [];
        LOCAL_AUX_CONFIG_IDS = [];

        for (let categoryModesIndex in modeSections) {
            let categoryModes = modeSections[categoryModesIndex];
            for (let cM=0; cM<categoryModes.length; cM++){
                for(let j=0; j<tmpAUX_CONFIG.length; j++) {
                    if (categoryModes[cM] === tmpAUX_CONFIG[j]) {
                        LOCAL_AUX_CONFIG[sortedID] = tmpAUX_CONFIG[j];
                        LOCAL_AUX_CONFIG_IDS[sortedID] = tmpAUX_CONFIG_IDS[j];
                        ORIG_AUX_CONFIG_IDS[sortedID++] = j;

                        break;
                    }
                }
            }
        }

        // There are modes that are missing from the modeSections object. Add them to the end until they are ordered correctly.
        if (tmpAUX_CONFIG.length > LOCAL_AUX_CONFIG.length) {
            for (let i=0; i<tmpAUX_CONFIG.length; i++) {
                found = false;
                for (let j=0; j<LOCAL_AUX_CONFIG.length; j++) {
                    if (tmpAUX_CONFIG[i] === LOCAL_AUX_CONFIG[j]) {
                        found = true;
                        break;
                    }
                }

                if (!found) {
                    LOCAL_AUX_CONFIG[sortedID] = tmpAUX_CONFIG[i];
                    LOCAL_AUX_CONFIG_IDS[sortedID] = tmpAUX_CONFIG_IDS[i];
                    ORIG_AUX_CONFIG_IDS[sortedID++] = i;
                }
            }
        }
    }

    function createModeSection(sectionName) {
        var modeSectionTemplate = $('#tab-auxiliary-templates .modeSection');
        var newModeSection = modeSectionTemplate.clone();
        $(newModeSection).attr('id', 'section-' + sectionName);
        $(newModeSection).find('.modeSectionName').text(sectionName);

        return newModeSection;
    }

    function createMode(modeIndex, modeId) {
        var modeTemplate = $('#tab-auxiliary-templates .mode');
        var newMode = modeTemplate.clone();
        var modeName = LOCAL_AUX_CONFIG[modeIndex];

        // If the runcam split peripheral is used, then adjust the boxname(BOXCAMERA1, BOXCAMERA2, BOXCAMERA3)
        // If platform is fixed wing, rename POS HOLD to LOITER
        modeName = adjustBoxNameIfPeripheralWithModeID(modeId, modeName);

        $(newMode).attr('id', 'mode-' + modeIndex);
        $(newMode).find('.name').text(modeName);

        $(newMode).data('index', modeIndex);
        $(newMode).data('id', modeId);
        $(newMode).data('origId', ORIG_AUX_CONFIG_IDS[modeIndex]);
        $(newMode).data('modeName', LOCAL_AUX_CONFIG[modeIndex]);

        $(newMode).find('.name').data('modeElement', newMode);
        $(newMode).find('a.addRange').data('modeElement', newMode);

        return newMode;
    }

    function configureRangeTemplate(auxChannelCount) {

        var rangeTemplate = $('#tab-auxiliary-templates .range');

        var channelList = $(rangeTemplate).find('.channel');
        var channelOptionTemplate = $(channelList).find('option');
        channelOptionTemplate.remove();

        //add value to autodetect channel
        let channelOption = channelOptionTemplate.clone();
        channelOption.text(i18n.getMessage('auxiliaryAutoChannelSelect'));
        channelOption.val(-1);
        channelList.append(channelOption);

        for (var channelIndex = 0; channelIndex < auxChannelCount; channelIndex++) {
            channelOption = channelOptionTemplate.clone();
            channelOption.text('CH ' + (channelIndex + 5));
            channelOption.val(channelIndex);
            channelList.append(channelOption);
        }
        channelList.val(0);
    }

    function addRangeToMode(modeElement, auxChannelIndex, range) {
        var modeIndex = $(modeElement).data('index');

        var channel_range = {
                'min': [  900 ],
                'max': [ 2100 ]
            };

        var rangeValues = [1300, 1700]; // matches MultiWii default values for the old checkbox MID range.
        if (range != undefined) {
            rangeValues = [range.start, range.end];
        }

        var rangeIndex = $(modeElement).find('.range').length;

        var rangeElement = $('#tab-auxiliary-templates .range').clone();
        rangeElement.attr('id', 'mode-' + modeIndex + '-range-' + rangeIndex);
        modeElement.find('.ranges').append(rangeElement);

        var channelSlider = $(rangeElement).find('.channel-slider')[0];
        noUiSlider.create(channelSlider,{
            start: rangeValues,
            behaviour: 'snap-drag',
            margin: 50,
            step: 25,
            connect: true,
            range: channel_range,
            format: wNumb({
                decimals: 0
            }),
            pips: {
                mode: 'values',
                values: [900, 1000, 1200, 1400, 1500, 1600, 1800, 2000, 2100],
                density: 4,
                stepped: true
            }
        });

        channelSlider.noUiSlider.on('update', values =>  {
            var elementName =  '#mode-' + modeIndex + '-range-' + rangeIndex;
            $(elementName + ' .lowerLimitValue').text(values[0]);
            $(elementName + ' .upperLimitValue').text(values[1]);
        });

        $(rangeElement).find('.deleteRange').data('rangeElement', rangeElement);

        $(rangeElement).find('a.deleteRange').on('click', function () {
            var rangeElement = $(this).data('rangeElement');
            modeElement.removeClass('inRange');
            rangeElement.remove();
        });

        $(rangeElement).find('.channel').val(auxChannelIndex);

    }

    function process_html() {

        var auxChannelCount = FC.RC.active_channels - 4;

        configureRangeTemplate(auxChannelCount);

        var modeTableBodyElement = $('.tab-auxiliary .modes tbody');
        let modeSelectionID = "";
        let modeSelectionRange = "";
        const shownModes = [];   // the rows as they stand here, for the choices of the radio wizard

        for (var modeIndex = 0; modeIndex < LOCAL_AUX_CONFIG.length; modeIndex++) {
            // Get current mode category
            for (modeSelectionRange in modeSections) {
                if (modeSections[modeSelectionRange].indexOf(LOCAL_AUX_CONFIG[modeIndex]) != -1) {
                    break;
                }
            }

            // Create divider if needed
            if (modeSelectionRange != modeSelectionID) {
                modeSelectionID = modeSelectionRange;
                var newSection = createModeSection(modeSelectionRange);
                modeTableBodyElement.append(newSection);
            }

            var modeId = LOCAL_AUX_CONFIG_IDS[modeIndex];
            var newMode = createMode(modeIndex, modeId);
            modeTableBodyElement.append(newMode);
            shownModes.push({ id: modeId, name: newMode.find('.name').text(), section: modeSelectionRange });

            // generate ranges from the supplied AUX names and MODE_RANGE data
            for (var modeRangeIndex = 0; modeRangeIndex < FC.MODE_RANGES.length; modeRangeIndex++) {
                var modeRange = FC.MODE_RANGES[modeRangeIndex];

                if (modeRange.id != modeId) {
                    continue;
                }

                var range = modeRange.range;
                if (!(range.start < range.end)) {
                    continue; // invalid!
                }

                addRangeToMode(newMode, modeRange.auxChannelIndex, range)
            }

        }

        function findFirstUnusedChannel(modeElement) {
            var auxChannelIndexCandidates = [];
            for (var auxChannelIndex = 0; auxChannelIndex < auxChannelCount; auxChannelIndex++) {
                auxChannelIndexCandidates.push(auxChannelIndex);
            }

            $(modeElement).find('.channel').each( function() {
                var valueToRemove = $(this).val();
                auxChannelIndexCandidates = auxChannelIndexCandidates.filter(function(item) {
                    return item != valueToRemove;
                });
            });

            return auxChannelIndexCandidates[0];
        }

        $('a.addRange').on('click', function () {
            var modeElement = $(this).data('modeElement');
            addRangeToMode(modeElement, -1);
        });

        // translate to user-selected language
       i18n.localize();

        // UI Hooks
        $('a.save').on('click', function () {
            saveModes();
        });

        // The tab's one way to the FC, for Save and for "Apply Settings to Flight Controller" of the radio
        // wizard. done (only the wizard): how it ended, see saveModes() of js/radioWizardApply.js.
        function saveModes(done) {

            // Camber / Butterfly rows: checked first; a refusal sends nothing at all
            const gliderSave = prepareGliderSave();
            if (gliderSave === null) {
                if (done) {
                    done({ status: 'nothingSent', told: true });
                }
                return;
            }
            const modesSave = beginModesSave(done);

            // update internal data structures based on current UI elements

            // we must send this many back to the FC - overwrite all of the old ones to be sure.
            var requiredModesRangeCount = FC.MODE_RANGES.length;

            // Modes this configurator build doesn't recognize (e.g. added by a newer
            // firmware than this local FLIGHT_MODES table knows about) get no row in
            // the UI at all - preserve their existing assignments as-is instead of
            // letting the rebuild below silently disable them.
            var recognizedIds = new Set(LOCAL_AUX_CONFIG_IDS);
            var unrecognizedRanges = FC.MODE_RANGES.filter(function (modeRange) {
                return !recognizedIds.has(modeRange.id);
            });

            FC.MODE_RANGES = [];

            var uniqueModes = [];

            // .glider-mode: Camber / Air Brakes boxes (logic conditions, saved by runGliderSave), no modes
            $('.tab-auxiliary .modes .mode:not(.glider-mode)').each(function () {
                var modeElement = $(this);
                var modeId = modeElement.data('id');
                $(modeElement).find('.range').each(function() {

                    var rangeValues = $(this).find('.channel-slider')[0].noUiSlider.get(true);
                    var modeRange = {
                        id: modeId,
                        auxChannelIndex: parseInt($(this).find('.channel').val()),
                        range: {
                            start: rangeValues[0],
                            end: rangeValues[1]
                        }
                    };

                    uniqueModes.push(modeElement.find('.name').text());

                    FC.MODE_RANGES.push(modeRange);
                });
            });

            for (var preservedIndex = 0; preservedIndex < unrecognizedRanges.length && FC.MODE_RANGES.length < requiredModesRangeCount; preservedIndex++) {
                FC.MODE_RANGES.push(unrecognizedRanges[preservedIndex]);
            }

            for (var modeRangeIndex = FC.MODE_RANGES.length; modeRangeIndex < requiredModesRangeCount; modeRangeIndex++) {
                var defaultModeRange = {
                    id: 0,
                    auxChannelIndex: 0,
                    range: {
                        start: 900,
                        end: 900
                    }
                };
                FC.MODE_RANGES.push(defaultModeRange);
            }
            modesSave.ranges = FC.MODE_RANGES;
            //
            // send data to FC
            //
            if (gliderSave.writes.length === 0) {
                mspHelper.sendModeRanges(save_to_eeprom);
            } else {
                // logic conditions first (written, read back, compared), then the mode ranges, then EEPROM once
                runGliderSave(gliderSave, modesSave);
            }

            function save_to_eeprom(accepted) {
                // The wizard never stores half of its ranges
                if (done && !accepted) {
                    finishModesSave(modesSave, false);
                    return;
                }
                MSP.send_message(MSPCodes.MSP_EEPROM_WRITE, false, false, function (response) {
                    finishModesSave(modesSave, accepted && mspAccepted(response));
                });
            }
        }


        function update_marker(auxChannelIndex, channelPosition) {

            if (channelPosition < 900) {
                channelPosition = 900;
            } else if (channelPosition > 2100) {
                channelPosition = 2100;
            }

            var percentage = (channelPosition - 900) / (2100-900) * 100;

            $('.modes .ranges .range').each( function () {
                var auxChannelCandidateIndex = $(this).find('.channel').val();
                if (auxChannelCandidateIndex != auxChannelIndex) {
                    return;
                }

                $(this).find('.marker').css('left', percentage + '%');
            });
        }

        // data pulling functions used inside interval timer
        function get_rc_data() {
            MSP.send_message(MSPCodes.MSP_RC, false, false, update_ui);
        }

        function isRangeSelected(modeElement, auxChannelCount) {
            var modeRanges = modeElement.find(' .range');
            for (let r = 0; r < modeRanges.length; r++) {
                // update_marker() never moves the marker for auto-select (-1) or a channel the receiver lacks
                const channel = Number.parseInt($(modeRanges[r]).find('.channel').val(), 10);
                if (!Number.isInteger(channel) || channel < 0 || channel >= auxChannelCount) {
                    continue;
                }
                const markerPosition = Number.parseFloat($(modeRanges[r]).find('.marker')[0].style.left);
                if (!Number.isFinite(markerPosition)) {
                    continue;
                }

                const rangeLow = ($(modeRanges[r]).find('.lowerLimitValue').html() - 900) / (2100-900) * 100;
                const rangeHigh = ($(modeRanges[r]).find('.upperLimitValue').html() - 900) / (2100-900) * 100;

                if ((markerPosition >= rangeLow) && (markerPosition <= rangeHigh)) {
                    return true;
                }
            }
            return false;
        }

        function update_ui() {
            let hasUsedMode = false;
            let acroEnabled = true;
            const acroFail = new Set(["ANGLE", "HORIZON", "MANUAL", "ANGLE HOLD", "NAV RTH", "NAV POSHOLD", "NAV CRUISE", "NAV COURSE HOLD", "NAV WP", "GCS NAV"]);

            var auxChannelCount = FC.RC.active_channels - 4;

            for (var i = 0; i < (auxChannelCount); i++) {
                update_marker(i, FC.RC.channels[i + 4]);
            }

            for (var i = 0; i < LOCAL_AUX_CONFIG.length; i++) {
                var modeElement = $('#mode-' + i);
                const modeActive = FC.isModeBitSet(modeElement.data('origId'));

                // Before the unused-mode skip: the FC forces MANUAL on a fixed wing while sensors calibrate, range or not
                // modeElement directly: a lookup by position among all '.mode .name' would be shifted
                // by the Camber / Air Brakes boxes placed between the sections
                if (modeActive) {
                    modeElement.addClass('on').removeClass('inRange').removeClass('off');

                    if (acroFail.has(modeElement.data('modeName'))) {
                        acroEnabled = false;
                    }
                }

                if (modeElement.find(' .range').length == 0) {
                    // if the mode is unused, skip it
                    if (!modeActive) {
                        modeElement.removeClass('off').removeClass('on');
                    }
                    continue;
                }

                hasUsedMode = true;
                if (modeActive) {
                    continue;
                }

                if (isRangeSelected(modeElement, auxChannelCount)) {
                    modeElement.removeClass('on').addClass('inRange').removeClass('off');

                    if (acroFail.has(modeElement.data('modeName'))) {
                        acroEnabled = false;
                    }
                } else {
                    // If not, it is shown as disabled.
                    modeElement.removeClass('on').removeClass('inRange').addClass('off');
                }
            }

            if (acroEnabled) {
                $('.acroEnabled').addClass('on').removeClass('off');
            } else {
                $('.acroEnabled').removeClass('on').addClass('off');
            }

            let hideUnused = hideUnusedModes && hasUsedMode;
            for (let i = 0; i < LOCAL_AUX_CONFIG.length; i++) {
                let modeElement = $('#mode-' + i);
                if (modeElement.find(' .range').length == 0) {
                    modeElement.toggle(!hideUnused);
                }
            }

           auto_select_channel(FC.RC.channels, FC.RC.active_channels, FC.MISC.rssi_channel);

            $(".modeSection").each(function() {
                $(this).toggle(!hideUnused);
            });

            updateRadioWizardAvatar(acroEnabled);
            updateGliderLive();
        }

        /**
         * Autodetect channel based on maximum deference with previous value
         * minimum value to autodetect is 100
         */
        function auto_select_channel(RC_channels, activeChannels, RSSI_channel) {
            const auto_option = $('.tab-auxiliary select.channel option[value="-1"]:selected');
            if (auto_option.length === 0) {
                prevChannelsValues = null;
                return;
            }

            const fillPrevChannelsValues = function () {
                prevChannelsValues = RC_channels.slice(0); //clone array
            };

            if (!prevChannelsValues || RC_channels.length === 0) return fillPrevChannelsValues();

            let diff_array = RC_channels.map(function(currentValue, index) {
                return Math.abs(prevChannelsValues[index] - currentValue);
            });

            diff_array = diff_array.slice(0, activeChannels);

            const largest = diff_array.reduce(function(x,y){
                return (x > y) ? x : y;
            }, 0);

            //minimum change to autoselect is 100
            if (largest < 100) return fillPrevChannelsValues();

            const indexOfMaxValue = diff_array.indexOf(largest);
            if (indexOfMaxValue >= 4 && indexOfMaxValue != RSSI_channel - 1){ //set channel
                auto_option.parent().val(indexOfMaxValue - 4);
            }

            return fillPrevChannelsValues();
        }

        let hideUnusedModes = false;
        let hideUnusedModesStore = store.get('hideUnusedModes', false);
        $("input#switch-toggle-unused")
            .on('change', function () {
                hideUnusedModes = $(this).prop("checked");
                store.set('hideUnusedModes', hideUnusedModes);
                update_ui();
            })
            .prop("checked", !!hideUnusedModesStore)
            .trigger('change');

        servoRulesRead = null;   // the servo rules are read again for this opening of the tab
        initRadioWizard({
            addRangeToMode: addRangeToMode, knownIds: LOCAL_AUX_CONFIG_IDS, auxChannelCount: auxChannelCount, modes: shownModes, saveModes: saveModes,
        });
        initGliderTriggers(auxChannelCount);

        // update ui instantly on first load
        update_ui();

        // enable data pulling
        interval.add('aux_data_pull', get_rc_data, 50);

        sizeAcroDisplay();

        GUI.content_ready(callback);
    }
};

// Opt-in "Modes & Radio Wizard": the drawn transmitter, a dialog per control, the model row (Model, Name, Save
// Model, Remove Model, Load Model from Radio) and the two Apply buttons. Nothing is sent or written before its
// button was pressed and confirmed; "Apply Settings to Flight Controller" puts
// the ranges into this tab's sliders and takes the tab's own save (saveModes() in process_html()), with a
// preset then osd_video_system. Otherwise the FC is only read, and only once the wizard is on. Logic
// without DOM: js/radioWizardEdit.js (dialogs), js/radioWizardApply.js (FC), js/radioWizardCard.js (SD
// card), js/radioWizardLoad.js (model of the radio), js/radioWizardPanel.js and js/radioWizardKnobs.js.
let radioWizardState = null;
let radioWizardSetup = null;
// The model names typed for this aircraft (js/radioWizardCustom.js aircraftNames()). fc: FC.CONFIG, as for the radio link;
// setup: the setup they were last loaded into or kept from
let radioWizardNames = { fc: null, setup: null, own: null };
// Assigned knobs and sliders per template (js/radioWizardKnobs.js)
let radioWizardKnobs = null;
// The radio link of this aircraft (js/radioWizardLink.js). fc: FC.CONFIG, a new object with every
// connection, so a value that cannot be stored per FC ends with the connection.
let radioWizardLink = { fc: null, id: null };
// Mode ranges the FC has stored, as read when the tab opened or after a confirmed save; null = not known
let radioWizardStoredRanges = null;
// Newest save of this tab (beginModesSave) until the FC confirmed it
let radioWizardPendingSave = null;
let radioWizardExpanded = null;
// 'assignment' (the Custom model) or a preset key (js/radioWizard.js RADIO_WIZARD_MODELS).
let radioWizardModel = null;
// Saved Custom models per template (js/radioWizardCustom.js)
let radioWizardCustoms = null;
// { addRangeToMode, knownIds (box ids with a row), auxChannelCount, modes (rows of the list: id, name,
// section), saveModes } from process_html(), a new object with every opening of the tab
let radioWizardTab = null;
// Live state of the avatar; bound to the drawn model, detached while the panel is hidden or the
// tab is left, so the 50 ms MSP_RC tick of the tab then touches nothing.
const radioWizardAvatarLive = createAvatarLive();
let radioWizardAcroActive = false;
// false once the tab is left, until initRadioWizard() runs again for the new DOM.
let radioWizardShown = false;
// What the FC said about osd_video_system: { choices, displayPort, fcType, osdFeature, legacyDji, chosen }, null when not
// read or the FC has no such setting. chosen: the name the pilot picked since it was read, null = none. Only
// that is ever written; it is not kept, it would be the video system of another aircraft.
let radioWizardVideo = null;
// One of the buttons of the wizard is at work. Module-wide, so a run from an earlier opening of the tab blocks a second one.
let radioWizardBusy = false;
// Open dialog about the assignment of this tab, closed when the tab is left
let radioWizardTabDialog = null;
// The progress dialog that is open (it has no button of its own), or null
let radioWizardProgressDialog = null;
// Called with the live state while the dialog of a control is open, and on every render while a model is chosen
let radioWizardControlLive = null;
let radioWizardLoadRefresh = null;
// Radio SD card (js/main/radioSd.js does the file work in the main process): the folder used last
const RADIO_WIZARD_SD_STORE_KEY = 'radio_wizard_sd_path';
// mode_range_logic_operator of the FC ('OR', 'AND'), null = not read
let radioWizardRangeLogic = null;
// platform_type, motorstop_on_low, fixed_wing_auto_arm of the FC for the button chain of the presets
// (js/radioSetup/presets.js armingOf()), null = not read: the chain then gets no stick commands
let radioWizardArming = null;
// The FC's adjustment ranges (FC.ADJUSTMENT_RANGES) as read with this opening of the tab, all of them; null = not
// read. The in-flight tuning of Maiden & Tuning writes five of them (js/radioSetup/adjustments.js).
let radioWizardAdjustments = null;
// FC.MISC.rssi_channel as read with this opening of the tab (0 = none), null = not read
let radioWizardRssiChannel = null;
// [{ name, channel }] of the CHANNEL_SETTINGS in use, read the same way, null = not read
let radioWizardSettingChannels = null;
// The FC's OSD layouts as read with this opening of the tab: { layoutCount, itemCount, layouts }, OSD_NONE when it has
// no OSD, null = not read. A preset fills ALT 1-3 while they are empty (js/radioSetup/osdScreens.js).
let radioWizardOsd = null;
// The pilot's own radios (js/radioSetup/customRadios.js) and their editor (js/radioWizardRadioEditor.js), new with
// every opening of the tab
let radioWizardRadios = [];
let radioWizardRadioEditor = null;
// Places moved on the avatar (js/radioAvatarPositions.js), the pointer that moves them, and the template the mode "Edit
// Physical Switch Positions" is on for (null = off; it ends with a change of the transmitter and with the tab)
let radioWizardPositions = {};
let radioWizardAvatarDrag = null;
let radioWizardPositionEdit = null;
// Module-wide, so a write still running from an earlier opening of the tab blocks a second one.
const radioWizardVideoWriter = createVideoSystemWriter({
    blocker: function () {
        if (!CONFIGURATOR.connectionValid) {
            return 'disconnected';
        }
        return isArmed(FC.CONFIG.armingFlags) ? 'armed' : null;
    },
    writeValue: function (type) {
        return mspHelper.setSetting(VIDEO_SYSTEM_SETTING, type);
    },
    readValue: function () {
        return mspHelper.getSetting(VIDEO_SYSTEM_SETTING).then(function (result) {
            return result ? result.value : null;
        });
    },
    saveToEeprom: function () {
        return MSP.promise(MSPCodes.MSP_EEPROM_WRITE).then(mspAccepted);
    },
});

function saveRadioWizardState() {
    store.set(RADIO_WIZARD_STORE_KEY, radioWizardState);
}

function saveRadioWizardSetup() {
    store.set(RADIO_WIZARD_SETUP_STORE_KEY, radioWizardSetup);
    if (CONFIGURATOR.connectionValid) {
        radioWizardNames = { fc: FC.CONFIG, setup: radioWizardSetup, own: aircraftNames(radioWizardSetup, radioWizardNames) };
        writePerFc(store, RADIO_WIZARD_NAMES_STORE_KEY, FC, radioWizardNames.own);
    }
}

// The setup with the names typed for the connected FC; without its unique ID kept for this connection
function radioWizardOwnNames(setup) {
    if (!CONFIGURATOR.connectionValid) {
        return setup;
    }
    const session = radioWizardNames.fc === FC.CONFIG ? radioWizardNames.own : null;
    const own = readPerFc(store, RADIO_WIZARD_NAMES_STORE_KEY, FC) ?? session;
    radioWizardNames = { fc: FC.CONFIG, setup: withAircraftNames(setup, own), own: own };
    return radioWizardNames.setup;
}

function setRadioWizardStoredRanges(ranges) {
    radioWizardStoredRanges = ranges;
    renderRadioWizard();
}

// The ranges just read count as stored, unless a save on this connection was never confirmed.
function loadRadioWizardStoredRanges() {
    radioWizardStoredRanges = radioWizardPendingSave && radioWizardPendingSave.fc === FC.CONFIG ? null : FC.MODE_RANGES;
}

// The FC took the frame: neither given up by the queue (false) nor answered with an error, as
// MSP_EEPROM_WRITE while armed (fc_msp.c:3143-3151)
function mspAccepted(response) {
    return Boolean(response) && !response.unsupported;
}

// MSP refuses these writes for the rest of the connection, without calling back: the FC's answer with the
// values they hand back could not be read. MSP_EEPROM_WRITE and MSP_SET_REBOOT are never refused.
function radioWizardWriteBlocked(codes) {
    return codes.some(function (code) { return MSP.blockedWriteSource(code) !== false; });
}

// The tab's save from the moment it changes FC.MODE_RANGES. The stored ranges are not known until the
// FC confirmed them, also when the tab is opened again: after a refused EEPROM write it reports the
// new ranges from RAM and loses them with the power.
function beginModesSave(done) {
    const save = { fc: FC.CONFIG, previous: FC.MODE_RANGES, stored: radioWizardStoredRanges, ranges: null, done: done };
    radioWizardPendingSave = save;
    setRadioWizardStoredRanges(null);
    return save;
}

// The EEPROM write was answered. Only the newest save counts, and only if what it sent is still there:
// sendModeRanges() reads FC.MODE_RANGES range by range. With the wizard off the log is always the same.
function finishModesSave(save, accepted) {
    GUI.log(i18n.getMessage(accepted || !radioWizardState.enabled ? 'auxiliaryEepromSaved' : 'auxiliaryRadioWizardSaveRefused'));
    const stored = accepted && save === radioWizardPendingSave && save.ranges === FC.MODE_RANGES;
    if (stored) {
        radioWizardPendingSave = null;
        setRadioWizardStoredRanges(save.ranges);
    }
    if (save.done) {
        if (stored) {
            save.done({ status: 'saved' });
        } else {
            save.done(accepted ? { status: 'unconfirmed', reason: 'changed' } : { status: 'notStored', reason: 'refused' });
        }
    }
}

// Stopped before a mode range went out: FC.MODE_RANGES and what is known about the FC as before,
// unless another connection (another FC) took its place meanwhile.
function cancelModesSave(save) {
    if (save.fc !== FC.CONFIG) {
        return;
    }
    FC.MODE_RANGES = save.previous;
    if (save === radioWizardPendingSave && save.stored !== null) {
        radioWizardPendingSave = null;
        setRadioWizardStoredRanges(save.stored);
    }
}

function saveRadioWizardKnobs() {
    store.set(RADIO_WIZARD_KNOBS_STORE_KEY, radioWizardKnobs);
}

function saveRadioWizardPositions(positions) {
    radioWizardPositions = positions;
    store.set(AVATAR_POSITIONS_STORE_KEY, radioWizardPositions);
}

// What "Edit Physical Switch Positions" moves on this template (js/radioAvatarPositions.js positionEditKind()): 'own' a
// radio of the pilot's own (into its definition), 'rows' the elements of a row's generated template its drawing has no
// place for, null = no button (a drawing of a real radio: its places are fixed)
function radioWizardPositionKind(templateId) {
    return templateId && TEMPLATES[templateId] ? positionEditKind(TEMPLATES[templateId]) : null;
}

// The moved places of the template that apply (only those of its elements in the rows)
function radioWizardMovablePositions(templateId) {
    return templateId && TEMPLATES[templateId] ? movablePositions(radioWizardPositions, TEMPLATES[templateId]) : {};
}

// An element let go in the mode "Edit Physical Switch Positions" (initRadioWizard()): place { face, x, y } 0..1.
// A radio of the pilot's own takes it into its definition (the face / x / y its editor and the model file carry), a
// generated template's element in the rows into the positions store.
function moveRadioWizardElement(name, place) {
    const templateId = radioWizardTemplateId();
    const kind = radioWizardPositionKind(templateId);
    if (!kind || !positionEditActive(radioWizardPositionEdit, templateId) || radioWizardBusy || radioWizardTabDialog
        || (radioWizardRadioEditor && radioWizardRadioEditor.isOpen())) {
        return;
    }
    if (kind === 'own') {
        setRadioWizardRadios(moveRadioElement(radioWizardRadios, templateId, name, place));
    } else {
        saveRadioWizardPositions(setElementPlace(radioWizardPositions, templateId, name, place));
    }
    renderRadioWizard();
}

// "Reset Positions" (a generated template's elements in the rows only; a radio of the pilot's own has no template to go
// back to): those elements back in the rows, on Yes
async function resetRadioWizardPositions(title) {
    const templateId = radioWizardTemplateId();
    if (radioWizardPositionKind(templateId) !== 'rows' || !positionEditActive(radioWizardPositionEdit, templateId)
        || Object.keys(radioWizardMovablePositions(templateId)).length === 0) {
        return;
    }
    const answer = await radioWizardAsk({
        title: title,
        intro: radioWizardPlainMessage('auxiliaryRadioWizardPositionsResetConfirm'),
        buttons: radioWizardCancelOr('reset'),
    });
    if (answer !== true || !radioWizardShown || radioWizardTemplateId() !== templateId) {
        return;
    }
    saveRadioWizardPositions(withMovablePositions(radioWizardPositions, TEMPLATES[templateId], {}));
    renderRadioWizard();
}

// The assignment as js/radioWizardEdit.js and js/radioWizardCustom.js take and return it
function radioWizardAssignment() {
    return {
        transmitter: radioWizardState.transmitter, model: radioWizardModel, setup: radioWizardSetup, knobs: radioWizardKnobs, customs: radioWizardCustoms,
        craftName: CONFIGURATOR.connectionValid ? FC.CONFIG.name : '',
    };
}

function setRadioWizardAssignment(assignment) {
    const next = withoutSuggestedName(assignment);
    radioWizardState.transmitter = next.transmitter;
    radioWizardModel = next.model;
    radioWizardSetup = next.setup;
    radioWizardKnobs = next.knobs;
    saveRadioWizardState();
    store.set(RADIO_WIZARD_MODEL_STORE_KEY, radioWizardModel);
    saveRadioWizardSetup();
    saveRadioWizardKnobs();
    if (next.customs !== radioWizardCustoms) {
        radioWizardCustoms = next.customs;
        store.set(RADIO_WIZARD_CUSTOM_STORE_KEY, customStoreValue(radioWizardCustoms, store.get(RADIO_WIZARD_CUSTOM_STORE_KEY, null)));
    }
    $('#radio-wizard-transmitter').val(radioWizardState.transmitter);
    renderRadioWizard();
}

// TEMPLATES key of the chosen transmitter; null = a row of the dropdown without a template yet
// (its avatar is only shown; nothing to apply, save or write). Overrides are kept per template, so
// rows sharing one (X10 and TX16S) share them.
function radioWizardTemplateId() {
    return radioWizardState ? radioTemplateId(radioWizardState.transmitter) : null;
}

// An Ethos row (js/radioSetup/radios.js ETHOS_RADIOS) is chosen (beta): the FC and model files work as for every radio,
// the radio gets its model through the Ethos simulator (applyEthosRadioWizardToRadio()); loading a model from the radio
// is not there yet (locked in renderRadioWizard(), refused by loadRadioWizardFromRadio()).
function radioWizardEthosShown() {
    return Boolean(radioWizardState) && isEthosRadio(radioWizardState.transmitter);
}

// Fold-out parts (js/radioWizard.js RADIO_WIZARD_EXPANDABLE): toggle arrow as in the API reference
// of the JavaScript Programming tab (tabs/javascript_programming.html, .js "API Reference toggle"),
// the switch table hidden while the transmitter has no template. animate: slide as that toggle does.
// The tab's own list (.modes-only) comes with its Save bar, "Hide unused modes" and the Acro display.
function showRadioWizardExpanded(animate) {
    const hasTemplate = radioWizardTemplateId() !== null;
    const listShown = modeListShown(radioWizardState.enabled, radioWizardExpanded);
    $('.tab-auxiliary .radio-wizard-template-only').toggle(hasTemplate);
    $('.tab-auxiliary .radio-wizard-expand').each(function () {
        const open = radioWizardExpanded[$(this).data('expand')] === true;
        $(this).find('.radio-wizard-expand-arrow').text(open ? '▼ ' : '▶ ');
    });
    const show = function ($part, shown) {
        // Own display, not :visible, so a part keeps its state while the whole panel is hidden.
        if (shown === ($part[0].style.display !== 'none')) {
            return;
        }
        if (animate) {
            $part.stop(true, true)[shown ? 'slideDown' : 'slideUp']();
        } else {
            $part.stop(true, true).toggle(shown);
        }
    };
    show($('.tab-auxiliary .radio-wizard-expandable'), hasTemplate && radioWizardExpanded.assignment === true);
    show($('.tab-auxiliary div.modes-only[data-expand]'), listShown);
    $('.tab-auxiliary .modes-only').not('[data-expand]').toggle(listShown);
    $('.tab-auxiliary').toggleClass('modes-folded', !listShown);
    sizeAcroDisplay();
}

// The Acro display is as wide as the name column of the list, which has no width while it is folded.
function sizeAcroDisplay() {
    if ($('#mode-0 .info').is(':visible')) {
        $('.tab-auxiliary .acroEnabled').width($('#mode-0 .info').width());
    }
}

// tab: { addRangeToMode, knownIds (box ids with a row), auxChannelCount } from process_html().
// RC channels of the FC's servo mixer rules, with those of the other mixer profile (VTOL), null until they are read
// (nothing is applied or written then), and what the Servo Wizard calls these channels
let radioWizardKnobServoChannels = null;
let radioWizardKnobFunctions = {};

// The FC's servo mixer rules, read (only read) once per opening of the tab for the radio wizard and the glider boxes;
// done runs when they are in FC.SERVO_RULES, not when the FC did not answer
let servoRulesRead = null;
function readServoMixRules(done) {
    if (!servoRulesRead) {
        servoRulesRead = new Promise(function (resolve) {
            mspHelper.loadServoMixRules(function (response) { resolve(mspAccepted(response)); });
        });
    }
    servoRulesRead.then(function (read) {
        if (read) {
            done();
        }
    }).catch(radioWizardFailed);
}

function loadRadioWizardServoChannels() {
    radioWizardKnobServoChannels = null;
    radioWizardKnobFunctions = {};
    readServoMixRules(function () {
        const plain = function (rule) {
            return { used: rule.isUsed(), target: Number(rule.getTarget()), input: Number(rule.getInput()) };
        };
        const rules = FC.SERVO_RULES.get().map(plain);
        radioWizardKnobServoChannels = servoRuleRcChannels(rules.concat(FC.SERVO_RULES.getInactive().map(plain)));
        radioWizardKnobFunctions = servoPlanFunctions(readPerFc(store, SERVO_WIZARD_BUILDS_KEY, FC), rules.filter(function (rule) { return rule.used; }));
        renderRadioWizard();
    });
}

// Channels of the FC's logic conditions for planKnobs(), whoever wrote them, and those chosen in the
// Camber and Butterfly boxes but not saved yet; null while the conditions are not read
function radioWizardConditionChannels() {
    if (glider.loading || !glider.conditions) {
        return null;
    }
    const chosen = Object.values(glider.channel).map(gliderChannelNumber).filter(function (ch) { return ch !== null; });
    return [...new Set(logicConditionRcChannels(glider.conditions).concat(chosen))];
}

// The RC channels something the wizard does not manage uses (js/radioSetup/reserved.js: [{ channel, user, servo?, soft? }]),
// null while the FC has not told all of it. The models keep off them; a further source is one more entry of this list.
// Not in it: mode ranges and adjustment ranges the wizard replaces when it saves.
function radioWizardReservedChannels() {
    if (radioWizardKnobServoChannels === null || glider.loading || !glider.conditions || radioWizardRssiChannel === null || radioWizardSettingChannels === null
        || radioWizardAdjustments === null) {
        return null;
    }
    const user = function (key, param) {
        return radioWizardPlainMessage('auxiliaryRadioWizardUser_' + key, param === undefined ? [] : [String(param)]);
    };
    const uses = logicConditionChannelUses(glider.conditions);
    const chosen = ['camber', 'butterfly'].map(function (trigger) { return { channel: gliderChannelNumber(glider.channel[trigger]), user: gliderLabel(trigger) }; });
    // A condition of Camber or Butterfly holds its channel as well when the boxes cannot show it (changed in the
    // Programming tab) or show another one that is not saved yet
    const named = chosen.concat(uses.filter(function (use) { return use.override; })).map(function (entry) { return entry.channel; });
    const triggers = triggerRcChannels(glider.conditions, glider.roles).filter(function (channel) { return !named.includes(channel); });
    return [
        ...radioWizardKnobServoChannels.map(function (channel) { return { channel: channel, user: user('servo'), servo: true }; }),
        ...chosen,
        ...uses.map(function ({ index, channel, override }) {
            return { channel: channel, user: user(override ? 'override' : 'condition', index), soft: !override && !triggers.includes(channel) };
        }),
        { channel: radioWizardRssiChannel, user: user('rssi') },
        ...radioWizardSettingChannels.map(function ({ name, channel }) { return { channel: channel, user: user('setting', name) }; }),
        ...otherAdjustmentChannels(radioWizardAdjustments).map(function ({ index, channel }) { return { channel: channel, user: user('adjustment', index + 1) }; }),
        // Modes without a row in this tab: its save keeps their ranges. Soft: the box may only be hidden for now, and the range
        // may be the preset's own (NAV LAUNCH while the launch mode is on for good)
        ...FC.MODE_RANGES.filter(function (range) { return dependsOnChannel(range.range) && !radioWizardTab.knownIds.includes(range.id); })
            .map(function (range) { return { channel: range.auxChannelIndex + FIRST_AUX_CHANNEL, user: user('mode', radioWizardModeName(range.id)), soft: true }; }),
    ].filter(function (entry) { return entry.channel; });
}

// Stored per FC; without its unique ID kept for this connection. Never the value of another FC.
function loadRadioWizardLink() {
    const session = radioWizardLink.fc === FC.CONFIG ? radioWizardLink.id : null;
    radioWizardLink = { fc: FC.CONFIG, id: normalizeLink(readPerFc(store, RADIO_WIZARD_LINK_STORE_KEY, FC) ?? session) };
}

function setRadioWizardLink(value) {
    radioWizardLink = { fc: FC.CONFIG, id: normalizeLink(value) };
    writePerFc(store, RADIO_WIZARD_LINK_STORE_KEY, FC, radioWizardLink.id);
}

// ---- Radios of the pilot's own: js/radioSetup/customRadios.js, editor js/radioWizardRadio.js and js/radioWizardRadioEditor.js

// The saved radios into the store and the templates of the wizard; then its stores are read again, so the models,
// knobs and cells of a radio that changed follow its new elements and core, and those of a removed one go.
function setRadioWizardRadios(radios) {
    radioWizardRadios = radios;
    store.set(CUSTOM_RADIO_STORE_KEY, customRadioStoreValue(radios, store.get(CUSTOM_RADIO_STORE_KEY, null)));
    registerCustomRadios(radios);
    radioWizardCustoms = normalizeCustomModels(customStoreValue(radioWizardCustoms, store.get(RADIO_WIZARD_CUSTOM_STORE_KEY, null)));
    store.set(RADIO_WIZARD_CUSTOM_STORE_KEY, customStoreValue(radioWizardCustoms, store.get(RADIO_WIZARD_CUSTOM_STORE_KEY, null)));
    radioWizardSetup = linkCustoms(normalizeWizardSetup(radioWizardSetup), radioWizardCustoms);
    radioWizardKnobs = normalizeKnobs(radioWizardKnobs);
    saveRadioWizardSetup();
    saveRadioWizardKnobs();
}

// Platform of the connected FC (js/radioSetup/profiles.js wizardPlatform()), null without FC: the presets are fixed-wing
// presets, multirotors and the other platforms get Custom models only, with a core proposal of their own.
function radioWizardPlatform() {
    return CONFIGURATOR.connectionValid ? wizardPlatform(FC.MIXER_CONFIG && FC.MIXER_CONFIG.platformType) : null;
}

// The core proposal of the Custom model for this FC: the boxes it offers (FC.AUX_CONFIG_IDS) on its platform
function radioWizardProfile(templateId) {
    return platformProfile(PROFILES[templateId], radioWizardPlatform(), radioWizardOfferedIds());
}

// The boxes the connected FC offers, null without FC
function radioWizardOfferedIds() {
    return CONFIGURATOR.connectionValid ? FC.AUX_CONFIG_IDS : null;
}

// No preset in the Model dropdown: a radio of the pilot's own, a row's generated template, or an FC that is no fixed wing
function radioWizardWithoutPresets() {
    return templateWithoutPresets(radioWizardTemplateId()) || !presetsOffered(radioWizardPlatform());
}

// A radio of the pilot's own has no presets: the model choice goes back to Custom, its setup stays as it is.
function radioWizardNoPresetOnCustom() {
    // The same for a row's generated template (js/radioSetup/rowTemplates.js) and an FC that is no fixed wing
    if (radioWizardWithoutPresets() && wizardModelPreset(radioWizardModel)) {
        radioWizardModel = RADIO_WIZARD_MODEL_ASSIGNMENT;
        store.set(RADIO_WIZARD_MODEL_STORE_KEY, radioWizardModel);
    }
}

// The Transmitter dropdown: the list of radios.js, the group of its Ethos rows (work in progress), then the group of the
// pilot's own radios by name with "New custom radio..." at the end. The saved radio being edited with changes carries
// "(unsaved changes)". Filled again only when the list changed, so it does not close while it is open.
function fillRadioWizardTransmitters() {
    const edit = radioWizardRadioEditor ? radioWizardRadioEditor.edit() : null;
    const changed = edit && edit.savedId && draftUnsaved(edit, radioWizardRadios) ? edit.savedId : null;
    // EdgeTX and Ethos rows in one list, by maker, then name
    const byName = function (a, b) { return a.localeCompare(b, 'en', { sensitivity: 'base' }); };
    const listed = RADIOS.concat(ETHOS_RADIOS)
        .sort(function (a, b) { return byName(a.maker, b.maker) || byName(a.label, b.label); })
        .map(function (tx) { return [tx.id, tx.label]; });
    const own = radioWizardRadios.slice().sort(function (a, b) { return byName(a.name, b.name); })
        .map(function (radio) {
            return [radio.id, radio.id === changed ? radioWizardPlainMessage('auxiliaryRadioWizardCustomChanged', [radio.name]) : radio.name];
        })
        .concat([[NEW_RADIO_VALUE, radioWizardPlainMessage('auxiliaryRadioWizardRadioNew')]]);
    const $transmitter = $('#radio-wizard-transmitter');
    const options = JSON.stringify([listed, own]);
    if ($transmitter.data('options') !== options) {
        $transmitter.empty().data('options', options);
        listed.forEach(function ([value, label]) {
            $transmitter.append($('<option>').val(value).text(label));
        });
        const $group = $('<optgroup>').attr('label', i18n.getMessage('auxiliaryRadioWizardRadioGroup')).appendTo($transmitter);
        own.forEach(function ([value, label]) {
            $group.append($('<option>').val(value).text(label));
        });
    }
    $transmitter.val(edit ? (edit.savedId || NEW_RADIO_VALUE) : radioWizardState.transmitter);
}

// A choice of the Transmitter dropdown. An open editor is closed first; changes that are not saved go only on Yes.
async function chooseRadioWizardTransmitter(value) {
    if (radioWizardRadioEditor.isOpen() && !(await radioWizardRadioEditor.close())) {
        fillRadioWizardTransmitters();
        return;
    }
    if (!radioWizardShown) {
        return;
    }
    if (value === NEW_RADIO_VALUE) {
        openRadioWizardRadioEditor(null);
        return;
    }
    radioWizardState.transmitter = value;
    saveRadioWizardState();
    radioWizardNoPresetOnCustom();
    fillRadioWizardTransmitters();
    renderRadioWizard();
}

// edit: { draft, savedId }, null = a new radio
function openRadioWizardRadioEditor(edit) {
    $('.tab-auxiliary .radio-wizard-panel').addClass('radio-wizard-editing');
    radioWizardRadioEditor.open(edit);
    fillRadioWizardTransmitters();
}

function endRadioWizardRadioEditor() {
    $('.tab-auxiliary .radio-wizard-panel').removeClass('radio-wizard-editing');
    fillRadioWizardTransmitters();
    renderRadioWizard();
}

// Connect a radio and read its radio.yml (the folder chosen as for "Apply Settings to Radio"); null = cancelled.
async function readRadioWizardRadioYml(title) {
    const root = await askRadioWizardCard(title, ANY_BOARD);
    if (!root) {
        return null;
    }
    const info = await inspectRadioWizardCard(root);
    if (!info.ok) {
        await radioWizardNotice(title, { error: radioWizardCardProblem(info) });
        return null;
    }
    return info.radioYml;
}

function initRadioWizardRadios() {
    radioWizardRadioEditor = createRadioEditor({
        $root: $('.tab-auxiliary .radio-wizard-radio-editor').empty(),
        text: radioWizardPlainMessage,
        avatarTexts: function () {
            return radioWizardAvatarTexts({
                locked: i18n.getMessage('auxiliaryRadioWizardAvatarLocked'),
                notMixed: '',
                proportional: function () { return ''; },
            });
        },
        ask: radioWizardAsk,
        notice: radioWizardNotice,
        readCard: readRadioWizardRadioYml,
        cardAvailable: typeof window.electronAPI.radioSdInspect === 'function',
        radios: function () { return radioWizardRadios; },
        modelCount: function (id) { return (radioWizardCustoms[id] || []).length; },
        persist: function (edit) { store.set(CUSTOM_RADIO_DRAFT_STORE_KEY, edit); },
        saved: function (radios, id, name) {
            setRadioWizardRadios(radios);
            radioWizardState.transmitter = id;
            saveRadioWizardState();
            radioWizardNoPresetOnCustom();
            GUI.log(radioWizardPlainMessage('auxiliaryRadioWizardRadioSaved', [name]));
            endRadioWizardRadioEditor();
        },
        removed: function (radios, id) {
            // Its saved models go with it
            const stored = store.get(RADIO_WIZARD_CUSTOM_STORE_KEY, null);
            if (stored && typeof stored === 'object' && Object.hasOwn(stored, id)) {
                delete stored[id];
                store.set(RADIO_WIZARD_CUSTOM_STORE_KEY, stored);
            }
            setRadioWizardRadios(radios);
            if (radioWizardState.transmitter === id) {
                radioWizardState.transmitter = DEFAULT_RADIO_ID;
                saveRadioWizardState();
            }
            endRadioWizardRadioEditor();
        },
        closed: endRadioWizardRadioEditor,
        changed: fillRadioWizardTransmitters,
        // One action of the wizard at a time, as runRadioWizardAction()
        run: async function (action) {
            if (radioWizardBusy || radioWizardTabDialog) {
                return;
            }
            radioWizardBusy = true;
            try {
                await action();
            } catch (err) {
                radioWizardFailed(err, i18n.getMessage('auxiliaryRadioWizardRadioEdit'));
            } finally {
                radioWizardBusy = false;
            }
        },
    });
    fillRadioWizardTransmitters();
    $('.tab-auxiliary .radio-wizard-radio-edit a').on('click', function (e) {
        e.preventDefault();
        const radio = radioWizardRadios.find(function (r) { return r.id === radioWizardState.transmitter; });
        if (radio && !radioWizardBusy && !radioWizardTabDialog) {
            openRadioWizardRadioEditor({ draft: draftOf(radio), savedId: radio.id });
        }
    });
    // A radio being made when the tab was left
    const stored = normalizeEdit(store.get(CUSTOM_RADIO_DRAFT_STORE_KEY, null), radioWizardRadios);
    if (stored) {
        openRadioWizardRadioEditor(stored);
    }
}

// The table to set up a radio of the pilot's own without radio.yml by hand (transcribeRows()), in the columns of the
// switch table; hidden for every other radio, also for an Ethos row (no model file either, but nothing to apply).
function renderRadioWizardTranscribe(computed) {
    const rows = computed && computed.edgetx.noFile && !radioWizardEthosShown() ? transcribeRows(TEMPLATES[radioWizardTemplateId()], computed.view) : null;
    $('.tab-auxiliary .radio-wizard-transcribe').toggle(rows !== null);
    const $body = $('.tab-auxiliary .radio-wizard-transcribe tbody').empty();
    if (!rows) {
        return;
    }
    $('.tab-auxiliary .radio-wizard-transcribe-positions').attr('colspan', Math.max(1, ...rows.map(function (row) { return row.positions.length; })));
    rows.forEach(function (row) {
        const $tr = $('<tr>').appendTo($body);
        $tr.append($('<td>').text('CH' + row.channel), $('<td>').text(row.sw), $('<td>').text(i18n.getMessage('auxiliaryRadioWizardRadioType_' + row.type)));
        row.positions.forEach(function (position) {
            $('<td>').addClass('radio-wizard-cell')
                .append($('<span>').addClass('radio-wizard-position').text(position.label))
                .append($('<span>').text(position.text || i18n.getMessage('auxiliaryRadioWizardCellFree')))
                .append($('<span>').addClass('radio-wizard-position').text(radioWizardPlainMessage('auxiliaryRadioWizardTranscribeRange', [position.start, position.end])))
                .appendTo($tr);
        });
    });
}

function initRadioWizard(tab) {
    radioWizardTab = tab;
    radioWizardShown = true;
    // The templates of the rows without one of their own and the pilot's own radios first: the stores below keep only
    // what belongs to a template
    registerRowTemplates();
    radioWizardRadios = normalizeCustomRadios(store.get(CUSTOM_RADIO_STORE_KEY, null));
    registerCustomRadios(radioWizardRadios);
    radioWizardPositions = normalizeAvatarPositions(store.get(AVATAR_POSITIONS_STORE_KEY, null));
    radioWizardPositionEdit = null;
    radioWizardState = normalizeWizardState(store.get(RADIO_WIZARD_STORE_KEY, null));
    const storedSetup = store.get(RADIO_WIZARD_SETUP_STORE_KEY, null);
    radioWizardCustoms = normalizeCustomModels(store.get(RADIO_WIZARD_CUSTOM_STORE_KEY, null));
    radioWizardSetup = radioWizardOwnNames(linkCustoms(normalizeWizardSetup(storedSetup), radioWizardCustoms));
    if (storedSetup && typeof storedSetup === 'object' && 'stage' in storedSetup) {
        // A store from the time of the stages, now folded into the Custom models: kept in the new form
        saveRadioWizardSetup();
    }
    radioWizardKnobs = normalizeKnobs(store.get(RADIO_WIZARD_KNOBS_STORE_KEY, null));
    loadRadioWizardLink();
    loadRadioWizardStoredRanges();
    radioWizardExpanded = normalizeWizardExpanded(store.get(RADIO_WIZARD_EXPANDED_STORE_KEY, null));
    radioWizardModel = normalizeWizardModel(store.get(RADIO_WIZARD_MODEL_STORE_KEY, null));
    radioWizardVideo = null;
    radioWizardRangeLogic = null;
    radioWizardArming = null;
    radioWizardAdjustments = null;
    radioWizardRssiChannel = null;
    radioWizardSettingChannels = null;
    radioWizardOsd = null;
    let fcDataLoaded = false;

    radioWizardNoPresetOnCustom();
    initRadioWizardRadios();
    $('#radio-wizard-transmitter').on('change', function () {
        chooseRadioWizardTransmitter($(this).val()).catch(function (err) {
            radioWizardFailed(err, i18n.getMessage('auxiliaryRadioWizardTransmitter'));
        });
    });

    // Filled by renderRadioWizardCustom(): Custom and the saved Custom models of this transmitter, the presets and
    // the saved preset models
    $('#radio-wizard-model').on('change', function () {
        chooseRadioWizardModel($(this).val()).catch(function (err) {
            radioWizardFailed(err, i18n.getMessage('auxiliaryRadioWizardModel'));
        });
    });
    // While typing only the Model dropdown follows the name; it is stored when the field is left (change)
    $('#radio-wizard-custom-name').on('input', function () {
        radioWizardSetup = setCustomName(radioWizardAssignment(), $(this).val()).setup;
        renderRadioWizardCustom();
    }).on('change', saveRadioWizardSetup).on('blur', renderRadioWizardCustom);
    [
        ['.radio-wizard-custom-save', saveRadioWizardCustom],
        ['.radio-wizard-load-file', loadRadioWizardFromFile],
    ].forEach(function ([button, action]) {
        $('.tab-auxiliary ' + button).on('click', function (e) {
            e.preventDefault();
            runRadioWizardAction($(this), action);
        });
    });

    const $link = $('#radio-wizard-link');
    LINK_IDS.forEach(function (id) {
        $link.append($('<option>').val(id).text(i18n.getMessage('auxiliaryRadioWizardLink_' + id)));
    });
    $link.val(radioWizardLink.id).on('change', function () {
        setRadioWizardLink($(this).val());
        renderRadioWizard();
    });

    $('.tab-auxiliary .radio-wizard-assignment').on('change', 'select', function () {
        const $select = $(this);
        const set = $select.data('knob') ? setRadioWizardKnob : setRadioWizardCell;
        set($select.data('sw'), $select.data('pos'), $select.val());
    });

    // Symbol and callout of a control are one target: a click, Enter or Space opens its dialog.
    const controlOf = function (element) {
        return String($(element).attr('data-sw'));
    };
    // In the mode "Edit Physical Switch Positions" every movable element (js/radioAvatarPositions.js draggable()) is
    // grabbed on its symbol, knob or slider (not on its callout) and let go where it belongs, on the same face or the
    // other one; a click opens nothing
    const editingPositions = function () {
        return positionEditActive(radioWizardPositionEdit, radioWizardTemplateId());
    };
    const openControlOf = function (part) {
        const sw = controlOf(part);
        openRadioWizardControl(sw).catch(function (err) { radioWizardFailed(err, sw); });
    };
    const $avatar = $('.tab-auxiliary .radio-wizard-avatar');
    radioWizardAvatarDrag = createPointerDrag({
        $area: $avatar,
        selector: '.radio-avatar-switch[data-sw], .radio-avatar-analog[data-el], .radio-avatar-hit[data-sw]',
        ns: '.radioWizardAvatarDrag',
        start: function (target, e) {
            const name = $(target).attr('data-sw') || $(target).attr('data-el');
            const svg = target.closest('svg.radio-avatar-svg');
            return svg && draggable(radioWizardAvatarLive.model, name) ? { name: name, from: svgPoint(svg, e.clientX, e.clientY) } : null;
        },
        end: function (info, clientX, clientY) {
            const svg = document.elementFromPoint(clientX, clientY)?.closest('svg.radio-avatar-svg');
            const to = svg && $avatar[0].contains(svg) ? svgPoint(svg, clientX, clientY) : null;
            const place = to ? dragPlace(radioWizardAvatarLive.model, info.name, info.from, to) : null;
            if (place) {
                moveRadioWizardElement(info.name, place);
            }
        },
    });
    $avatar
        .on('click', '.editable', function () {
            if (radioWizardAvatarDrag.consumeClick() || editingPositions()) {
                return;
            }
            openControlOf(this);
        })
        .on('keydown', '.editable', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (!editingPositions()) {
                    openControlOf(this);
                }
            }
        })
        .on('mouseenter mouseleave', '.editable', function (e) {
            $('.tab-auxiliary .radio-wizard-avatar .editable[data-sw="' + controlOf(this) + '"]').toggleClass('hover', e.type === 'mouseenter');
        });

    // "Edit Physical Switch Positions" / "Done": the mode on and off (no lock in the dialogs). The
    // buttons stand between the front and the shoulder drawing and are drawn with them (drawRadioWizardAvatar())
    $('.tab-auxiliary .radio-wizard-avatar').on('click', '.radio-wizard-positions-edit', function (e) {
        e.preventDefault();
        if ($(this).hasClass('disabled') || radioWizardBusy || radioWizardTabDialog) {
            return;
        }
        const templateId = radioWizardTemplateId();
        radioWizardPositionEdit = togglePositionEdit(radioWizardPositionEdit, templateId, radioWizardPositionKind(templateId) !== null);
        renderRadioWizard();
    });
    $('.tab-auxiliary .radio-wizard-avatar').on('click', '.radio-wizard-positions-reset', function (e) {
        e.preventDefault();
        runRadioWizardAction($(this), resetRadioWizardPositions);
    });

    $('.tab-auxiliary .radio-wizard-reset').on('click', function (e) {
        e.preventDefault();
        const templateId = radioWizardTemplateId();
        if (!templateId) {
            return;
        }
        // A Custom model loses its cells, its own channels and the knobs and sliders; a preset its switch changes and the
        // knobs and sliders, the Custom model is not in sight and stays (js/radioWizardCustom.js resetModelChanges())
        const next = resetModelChanges(radioWizardAssignment());
        if (next) {
            setRadioWizardAssignment(next);
        }
    });

    $('.tab-auxiliary .radio-wizard-expand').on('click', function (e) {
        e.preventDefault();
        const key = $(this).data('expand');
        radioWizardExpanded[key] = !radioWizardExpanded[key];
        store.set(RADIO_WIZARD_EXPANDED_STORE_KEY, radioWizardExpanded);
        showRadioWizardExpanded(true);
    });

    const sdAvailable = typeof window.electronAPI.radioSdInspect === 'function';
    $('.tab-auxiliary .radio-wizard-sd').toggle(sdAvailable);   // the browser build (js/browser/platform.js) has no SD card access
    [
        ['.radio-wizard-apply-fc', applyRadioWizardToFc], ['.radio-wizard-apply-radio', applyRadioWizardToRadio],
        ['.radio-wizard-load', loadRadioWizardFromRadio],
    ].forEach(function ([button, action]) {
        $('.tab-auxiliary ' + button).on('click', function (e) {
            e.preventDefault();
            runRadioWizardAction($(this), action);
        });
    });

    const $voice = $('#radio-wizard-voice').append($('<option>').val('').text(i18n.getMessage('auxiliaryRadioWizardVoice_none')));
    if (sdAvailable) {
        window.electronAPI.radioSdVoices().then(function (ids) {
            if (radioWizardState.voice && !ids.includes(radioWizardState.voice)) {
                radioWizardState.voice = DEFAULT_VOICE;
            }
            VOICES.filter(function ({ id }) { return ids.includes(id); }).forEach(function ({ id, name }) {
                $voice.append($('<option>').val(id).text(name));
            });
            $voice.val(radioWizardState.voice || '');
        }).catch(radioWizardFailed);
    }
    $voice.on('change', function () {
        radioWizardState.voice = $(this).val() || false;
        saveRadioWizardState();
        renderRadioWizard(); // the preset models announce the flight modes
    });

    $('#radio-wizard-video-system').on('change', function () {
        radioWizardVideo.chosen = $(this).val();
    });

    const showOptions = function () {
        $('.tab-auxiliary .radio-wizard-panel').toggle(radioWizardState.enabled);
        showRadioWizardExpanded(false);
        if (radioWizardState.enabled) {
            renderRadioWizard();
        } else {
            radioWizardAvatarLive.detach();
            $('.tab-auxiliary .radio-wizard-avatar').empty();
        }
        if (radioWizardState.enabled && !fcDataLoaded) {
            fcDataLoaded = true;
            // The stick order is only read, for the channel order of the EdgeTX model.
            mspHelper.loadRcMap(renderRadioWizard);
            // Read only: their RC channels are not for mode switches.
            loadRadioWizardServoChannels();
            // Their channels too; while the tab opens, initGliderTriggers() reads them.
            if (glider.shown && !glider.conditions && !glider.loading) {
                loadGliderTriggers();
            }
            loadRadioWizardVideoSystems();
            loadRadioWizardRangeLogic();
            loadRadioWizardArming();
            loadRadioWizardAdjustments();
            loadRadioWizardRssiChannel();
            loadRadioWizardSettingChannels();
            loadRadioWizardOsd();
        }
    };
    $('#radio-wizard-enabled').prop('checked', radioWizardState.enabled).on('change', function () {
        radioWizardState.enabled = $(this).prop('checked');
        saveRadioWizardState();
        showOptions();
    });
    showOptions();
}

// A promise nobody waits for ends here when it goes wrong: with the title of what the pilot did as a notice, without one
// (the tab reading on its own) as a line in the log
function radioWizardFailed(err, title) {
    console.error(err);
    if (title) {
        // The progress dialog of the action has no button of its own
        if (radioWizardProgressDialog) {
            radioWizardProgressDialog.close();
        }
        radioWizardNotice(title, { error: radioWizardSdText('FAILED') });
    } else {
        GUI.log(radioWizardPlainMessage('auxiliaryRadioWizard') + ': ' + radioWizardSdText('FAILED'));
    }
}

// One button at a time. An error on the way is told like any other end, and leaves no progress dialog behind.
async function runRadioWizardAction($button, action) {
    if (radioWizardBusy || $button.hasClass('disabled')) {
        return;
    }
    radioWizardBusy = true;
    const title = $button.text();
    try {
        await action(title);
    } catch (err) {
        radioWizardFailed(err, title);
    } finally {
        radioWizardBusy = false;
    }
}

// A dialog about the assignment of this tab: closed with the tab, then the same as Cancel.
async function radioWizardAsk(options, setUp) {
    const dialogHandle = radioWizardDialog(options);
    radioWizardTabDialog = dialogHandle;
    try {
        if (setUp) {
            setUp(dialogHandle);
        }
        return await dialogHandle.closed;
    } catch (err) {
        dialogHandle.close();
        throw err;
    } finally {
        radioWizardTabDialog = null;
    }
}

// The buttons of a question: Cancel (null) and the main button with its locale key
function radioWizardCancelOr(key, value = true) {
    return [
        { label: radioWizardPlainMessage('auxiliaryRadioWizardDialogCancel'), value: null },
        { label: radioWizardPlainMessage(key), value: value, main: true },
    ];
}

// "Discard changes?" before a step that loses unsaved changes (lostChanges() of js/radioWizardCustom.js); true = Yes
async function radioWizardAskDiscard(title, lost) {
    const answer = await radioWizardAsk({
        title: title,
        intro: lost && lost.name ? radioWizardPlainMessage('auxiliaryRadioWizardCustomDiscardChanges', [lost.name])
            : radioWizardPlainMessage('auxiliaryRadioWizardCustomDiscardUnsaved'),
        buttons: radioWizardCancelOr('auxiliaryRadioWizardCustomDiscard'),
    });
    return answer === true;
}

// How an action ended. error: shown in the error colour; rows, notes, buttons as for radioWizardDialog()
function radioWizardNotice(title, { error, ...options }) {
    if (error) {
        GUI.log(error);
    }
    return radioWizardDialog({
        title: title,
        body: error ? $('<p class="modal__text radio-wizard-dialog__error">').text(error) : null,
        buttons: [{ label: radioWizardPlainMessage('auxiliaryRadioWizardDialogOk'), value: null, main: true }],
        ...options,
    }).closed;
}

// After a change of the assignment that put ARM on a slider, pot or 6-position switch (js/radioWizardEdit.js armNoticeDue()):
// a note to read, the assignment stands. before: armOnSlowElement() ahead of the change, [] for a loaded model file
async function radioWizardArmNotice(before) {
    if (radioWizardShown && armNoticeDue(before, radioWizardAssignment())) {
        await radioWizardNotice(radioWizardPlainMessage('auxiliaryRadioWizardArmSlowTitle'), { intro: radioWizardPlainMessage('auxiliaryRadioWizardArmSlow') });
    }
}

// Something is running: no button, ends with close().
function radioWizardProgress(title, text) {
    radioWizardProgressDialog = radioWizardDialog({ title: title, intro: text, onClose: function () { radioWizardProgressDialog = null; } });
    return radioWizardProgressDialog;
}

// The video systems come from the FC's own osd_video_system lookup table, so names and indexes
// match its firmware; which ones are selectable depends on an MSP DisplayPort serial port. Ports,
// features and the value are read again on every opening of the tab, so a port changed in the
// Ports tab counts from the next opening on. Only reads; without an answer there is nothing to choose.
function loadRadioWizardVideoSystems() {
    const tab = radioWizardTab;
    mspHelper.loadFeatures(function () {
        mspHelper.loadSerialPorts(function () {
            const isMspDisplay = hasMspDisplayPort(FC.SERIAL_CONFIG.ports);
            mspHelper.getSetting(VIDEO_SYSTEM_SETTING).then(function (result) {
                const videoTypes = result?.setting?.table?.values;
                if (tab !== radioWizardTab) {
                    return;
                }
                radioWizardVideo = videoTypes ? {
                    choices: videoSystemChoices(videoTypes, isMspDisplay),
                    displayPort: isMspDisplay,
                    fcType: result.value,
                    osdFeature: FC.isFeatureEnabled('OSD'),
                    legacyDji: hasLegacyDjiPort(FC.SERIAL_CONFIG.ports),
                    chosen: null,
                } : null;
                fillRadioWizardVideoSystems();
            }).catch(function (err) {
                console.error(err);
                if (tab === radioWizardTab) {
                    radioWizardVideo = null;
                    fillRadioWizardVideoSystems();
                }
            });
        });
    });
}

function fillRadioWizardVideoSystems() {
    if (!radioWizardShown) {
        return;
    }
    const $videoSystem = $('#radio-wizard-video-system').empty();
    if (radioWizardVideo) {
        const { choices, fcType, legacyDji } = radioWizardVideo;
        choices.forEach(function (choice) {
            $videoSystem.append($('<option>').val(choice.name).text(choice.name).prop('disabled', !choice.enabled));
        });
        // Always the FC's value, also one that cannot be chosen; empty when it is none of these
        const held = choices.find(function (choice) { return choice.type === fcType; });
        $videoSystem.val(held ? held.name : []);
        $('.tab-auxiliary .radio-wizard-ports-hint')
            .text(radioWizardPlainMessage(legacyDji ? 'auxiliaryRadioWizardPortsHintLegacyDji' : 'auxiliaryRadioWizardPortsHint'));
    }
    showRadioWizardVideo();
}

// Only the presets set the video system.
function showRadioWizardVideo() {
    const shown = radioWizardVideo !== null && radioWizardTemplateId() !== null && wizardModelPreset(radioWizardModel) !== null;
    $('.tab-auxiliary .radio-wizard-video').toggle(shown);
    $('.tab-auxiliary .radio-wizard-ports-hint').toggle(shown && needsMspDisplayPort(radioWizardVideo.choices));
}

// Mode ranges as the sliders show them, read the same way as the tab's Save does.
function radioWizardSliderRanges() {
    const ranges = [];
    $('.tab-auxiliary .modes .mode:not(.glider-mode)').each(function () {
        const modeId = $(this).data('id');
        $(this).find('.range').each(function () {
            const values = $(this).find('.channel-slider')[0].noUiSlider.get(true);
            ranges.push({
                id: modeId,
                auxChannelIndex: parseInt($(this).find('.channel').val()),
                range: { start: values[0], end: values[1] },
            });
        });
    });
    return ranges;
}

// The FC's video system against the chosen one, and why it could not be written now.
function radioWizardVideoContext() {
    const video = radioWizardVideo;
    const wizardName = video.chosen;
    const comparison = compareVideoSystem(video.choices, video.fcType, wizardName);
    const locks = videoSystemLocks({
        connected: CONFIGURATOR.connectionValid,
        osdAvailable: true,
        osdFeature: video.osdFeature,
        armed: isArmed(FC.CONFIG.armingFlags),
        choices: video.choices,
        fcType: video.fcType,
        wizardName: wizardName,
        modesDirty: modeRangesChanged(radioWizardSliderRanges(), FC.MODE_RANGES, radioWizardTab.knownIds),
        busy: radioWizardVideoWriter.isBusy(),
        unreadable: radioWizardWriteBlocked([MSPCodes.MSPV2_SET_SETTING]),
    });
    return { comparison: comparison, locks: locks };
}

// FC value for display: its name, marked when this configurator does not know it.
function radioWizardFcVideoLabel(comparison) {
    if (comparison.fcType === null) {
        return radioWizardPlainMessage('auxiliaryRadioWizardVideoFcUnread');
    }
    if (comparison.fcName === null) {
        return radioWizardPlainMessage('auxiliaryRadioWizardVideoUnknownIndex', [comparison.fcType]);
    }
    return comparison.fcKnown ? comparison.fcName
        : radioWizardPlainMessage('auxiliaryRadioWizardVideoUnknownName', [comparison.fcName]);
}

// osd_video_system after the modes are stored: written, read back, stored in EEPROM (createVideoSystemWriter).
// Connection, arming, ports and unsaved sliders are checked again first; { status: 'locked', locks } if so.
async function writeRadioWizardVideoSystem(comparison, sameTab) {
    if (!CONFIGURATOR.connectionValid) {
        return { status: 'locked', locks: ['disconnected'] };
    }
    if (!sameTab()) {
        return { status: 'failed', outcome: 'nothingSent', reason: 'error' };
    }
    const now = radioWizardVideoContext();
    if (now.locks.length > 0) {
        return { status: 'locked', locks: now.locks };
    }
    const result = await radioWizardVideoWriter.run({
        type: encodeVideoSystem(radioWizardVideo.choices, comparison.wizardName),
        oldType: comparison.fcType,
        confirm: function () { return Promise.resolve(true); },   // confirmed together with the modes
    });
    if (result.status === 'saved' && radioWizardVideo) {
        radioWizardVideo.fcType = result.value;
    }
    return result.status === 'busy' ? { status: 'locked', locks: ['busy'] } : result;
}

function radioWizardVideoLockText(locks) {
    return locks.map(function (lock) { return radioWizardPlainMessage('auxiliaryRadioWizardVideoLock_' + lock); }).join(' ');
}

// What happened to the video system when it was not saved, see createVideoSystemWriter()
function radioWizardVideoFailureText(result) {
    if (result.status === 'locked') {
        return radioWizardPlainMessage('auxiliaryRadioWizardVideoNotWritten', [radioWizardVideoLockText(result.locks)]);
    }
    const reason = radioWizardPlainMessage('auxiliaryRadioWizardVideoReason_' + result.reason);
    if (result.outcome === 'nothingSent') {
        return radioWizardPlainMessage('auxiliaryRadioWizardVideoNothingSent', [reason]);
    }
    if (result.outcome === 'notStored') {
        return radioWizardPlainMessage(result.rolledBack ? 'auxiliaryRadioWizardVideoNotStoredRestored' : 'auxiliaryRadioWizardVideoNotStored', [reason]);
    }
    return radioWizardPlainMessage('auxiliaryRadioWizardVideoStoreUnconfirmed', [reason]);
}

// i18n.getMessage escapes parameters for HTML; these texts go into .text() and the wizard's dialogs.
function radioWizardPlainMessage(key, params) {
    const message = i18n.getMessage(key, params);
    return message ? $('<textarea>').html(message).text() : message;
}

function radioWizardFindingText(finding) {
    const text = finding.i18n ? radioWizardPlainMessage(finding.i18n.key, finding.i18n.params) : finding.text;
    return i18n.getMessage('auxiliaryRadioWizardLevel_' + finding.level) + ': ' + (text || finding.text);
}

// Texts of the errors (errors = true: they lock a button and stand next to it) or of the warnings and
// notes, which stand in the dialog of the action they concern; warnings first, each text once.
function radioWizardFindingTexts(findings, errors) {
    const levels = errors ? ['error'] : ['warn', 'info'];
    return [...new Set(levels.flatMap(function (level) {
        return findings.filter(function (finding) { return finding.level === level; }).map(radioWizardFindingText);
    }))];
}

// Both models the same way. cardFiles: files in MODELS/ of the radio's SD card, so the model gets a free
// name or slot there. Returns null for a transmitter without a template, else
//   view:          what the drawing and the table show; edgetx: the radio model; plan: the FC's ranges
//   fcFindings:    findings for the flight controller; radioFindings: for the radio and the file, also
//                  against the ranges the FC has stored and what locks them (checkStoredRanges). Those of
//                  the model are in both.
//   adjust:        planAdjustments() of the in-flight tuning (js/radioSetup/adjustments.js)
//   osd:           planOsdLayouts() of the OSD layouts ALT 1-3 (js/radioSetup/osdScreens.js), null = Custom model
//   outdated:     the FC has stored other mode or adjustment ranges than these
//   usedSwitches:  switches the model uses; preset: key of the preset, null = Custom model
// One source for the FC ranges and the radio file, so the two can never come from different models.
function radioWizardCompute(cardFiles) {
    const tx = radioWizardTemplateId();
    if (!tx) {
        return null;
    }
    const applyInput = {
        knownIds: radioWizardTab.knownIds,
        currentModeRanges: FC.MODE_RANGES,
        auxChannelCount: radioWizardTab.auxChannelCount,
        slotCount: FC.MODE_RANGES.length,
        rangeLogic: radioWizardRangeLogic,
    };
    const preset = wizardModelPreset(radioWizardModel);
    const result = function (view, edgetx, modelFindings, plan, usedSwitches) {
        const checked = checkStoredRanges({
            edgetx: edgetx, plan: plan, storedRanges: radioWizardStoredRanges, knownIds: radioWizardTab.knownIds, knobs: view.knobs,
        });
        // The in-flight tuning of a preset; without it an earlier set of the wizard is set free (its channels now
        // carry something else)
        const adjust = planAdjustments({ current: radioWizardAdjustments, tuning: edgetx.tuning || null });
        // The screens of the OSD layouts ALT 1-3, only for a preset (the Custom model's pilot sets up his own); here
        // for the video system chosen, the Apply plans them again for the one it really writes
        const osd = preset ? radioWizardOsdPlan(plan, radioWizardVideo && radioWizardVideo.chosen) : null;
        // An Ethos row: its model for the Ethos simulator instead of the EdgeTX file (radioWizardEthosModel())
        const ethos = radioWizardEthosModel(view, edgetx, customModelName(radioWizardAssignment()) || shared.modelName);
        return {
            view: view,
            edgetx: checked.edgetx,
            ethos: ethos && { ...ethos, ok: ethos.ok && !view.hasErrors && checked.findings.length === 0 },
            plan: plan,
            adjust: adjust,
            osd: osd,
            fcFindings: modelFindings.filter(function (f) { return !RADIO_WIZARD_FILE_FINDINGS.includes(f.code); }).concat(plan.findings, adjust.findings, osd ? osd.findings : []),
            radioFindings: [...new Set(modelFindings.concat(edgetx.findings, ethos ? ethos.findings : []))].filter(function (f) { return f.code !== 'MODULE_NOT_SET'; }).concat(checked.findings),
            outdated: checked.outdated || !adjust.ok || !adjustmentsWritten(adjust.writes, radioWizardAdjustments || []),
            usedSwitches: usedSwitches,
            preset: preset,
        };
    };
    const shared = { ...radioWizardModelInput(tx), knobs: radioWizardKnobs[tx], existingFiles: cardFiles || [] };
    if (preset) {
        const { view, edgetx } = radioWizardPresetModel(preset, {
            ...shared, modelName: customModelName(radioWizardAssignment()) || shared.modelName, changes: presetChangesOf(radioWizardAssignment(), tx, preset),
        });
        return result(view, edgetx, edgetx.findings, planApply({ view: edgetx, ...applyInput }), presetUsedSwitches(tx, edgetx.channels));
    }
    // The switches take the channels everything else leaves free; not read: locked like a preset
    // profile: the core proposal for the FC's platform; pins: the pilot's own channels of switches
    const { view, edgetx } = assignmentModel({
        overrides: radioWizardSetup.overrides[tx] || {}, ...shared, modelName: customModelName(radioWizardAssignment()) || shared.modelName,
        reservedChannels: radioWizardReservedChannels(),
        profile: radioWizardProfile(tx), pins: (radioWizardSetup.channels || {})[tx] || {},
    });
    return result(view, edgetx, view.findings, planApply({ view: view, ...applyInput }),
        view.rows.filter(function (row) { return row.channel; }).map(function (row) { return row.sw; }));
}

// The Ethos model of an Ethos row (js/radioSetup/ethosModel.js ethosModel(), plus target: the Ethos target whose simulator
// makes it), null for every other row. target: one of the row's (js/radioSetup/ethosBoards.js ethosRowTargets()); by
// default the first with a measured source table. The stick order is the FC's, as for the EdgeTX file.
function radioWizardEthosModel(view, edgetx, modelName, target) {
    if (!radioWizardEthosShown()) {
        return null;
    }
    const targets = ethosRowTargets(radioWizardState.transmitter);
    const board = target || targets.usable[0] || targets.all[0] || null;
    const model = ethosModel({ template: TEMPLATES[radioWizardTemplateId()], view: view, board: board, rcmap: edgetx.rcmap, modelName: modelName });
    const rcmapKnown = rcMapToString(FC.RC_MAP) !== null;
    const findings = rcmapKnown ? model.findings : model.findings.concat({
        level: 'info', code: 'RCMAP_DEFAULT', text: 'Stick order of the flight controller unknown; the model uses ' + DEFAULT_RCMAP,
        i18n: { key: 'auxiliaryRadioWizardRcMapDefault', params: [DEFAULT_RCMAP] },
    });
    return { ...model, findings: findings, target: board, modelName: modelName };
}

// Findings of a preset that only concern its file. No model has RF module settings; that is said once the
// model is saved or written, not asked every time before.
const RADIO_WIZARD_FILE_FINDINGS = ['MODULE_NOT_SET', 'VOICE_NO_FILE'];

// What every model of a transmitter needs from the FC and the options
function radioWizardModelInput(templateId) {
    return {
        transmitter: templateId, servoChannels: radioWizardKnobServoChannels, conditionChannels: radioWizardConditionChannels(),
        functions: radioWizardKnobFunctions, linkChannels: radioWizardLink.id, rcMap: FC.RC_MAP,
        // Model name on the radio = craft name of the FC (MSP_NAME), like the Servo Wizard's start dialog sets it;
        // a model with a name takes that one (radioWizardCompute()).
        modelName: FC.CONFIG && FC.CONFIG.name,
        // The file of the chosen row (the T15 rows store their function buttons differently); for another
        // template (a card being loaded) the template's own
        board: radioWizardTemplateId() === templateId ? radioModelBoard(radioWizardState.transmitter) : null,
    };
}

function radioWizardPresetModel(preset, input) {
    return presetModel({
        preset: preset, reservedChannels: radioWizardReservedChannels(), voice: radioWizardState.voice, arming: radioWizardArming, knownIds: radioWizardOfferedIds(), ...input,
    });
}

// planOsdLayouts() for the modes of this plan, with the layouts read from the FC (current: another answer of it).
// written: the video system the Apply writes, null = the one the FC holds; the screens are placed for that one.
function radioWizardOsdPlan(plan, written, current) {
    return planOsdLayouts({
        modeIds: plan.wanted.map(function (range) { return range.id; }),
        current: current === undefined ? radioWizardOsd : current,
        videoSystem: radioWizardOsdVideo(written),
        // The same test as the OSD tab's (HARDWARE.capabilities.isMspDisplay), read with the video systems
        displayPort: radioWizardVideo ? radioWizardVideo.displayPort : null,
        osdFeature: radioWizardVideo ? radioWizardVideo.osdFeature : null,
    });
}

function radioWizardOsdVideo(written) {
    if (!radioWizardVideo) {
        return null;
    }
    if (written) {
        return written;
    }
    const held = radioWizardVideo.choices.find(function (choice) { return choice.type === radioWizardVideo.fcType; });
    return held ? held.name : null;
}

function renderRadioWizard() {
    if (!radioWizardState || !radioWizardState.enabled || !radioWizardTab || !radioWizardShown) {
        return;
    }
    const computed = radioWizardCompute();
    $('.tab-auxiliary .radio-wizard-no-template').toggle(!computed);
    showRadioWizardExpanded(false);
    showRadioWizardVideo();
    const errors = computed ? radioWizardFindingTexts(computed.fcFindings.concat(computed.radioFindings), true) : [];
    $('.tab-auxiliary .spacer_box > .radio-wizard-errors').empty().append(errors.map(function (text) { return $('<li>').text(text); }));
    const lock = function (button, locked) {
        $('.tab-auxiliary ' + button).toggleClass('disabled', locked).attr('aria-disabled', String(locked));
    };
    // An Ethos row (beta): the model goes to the radio through the Ethos simulator (computed.ethos), loading a model from
    // the radio is not there yet; the note says so
    const ethos = radioWizardEthosShown();
    $('.tab-auxiliary .radio-wizard-ethos').toggle(ethos);
    lock('.radio-wizard-apply-fc', !computed || !computed.plan.ok || !computed.adjust.ok);
    lock('.radio-wizard-apply-radio', !computed || !(ethos ? computed.ethos && computed.ethos.ok : computed.edgetx.ok));
    lock('.radio-wizard-load', ethos || !computed);
    // A radio of the pilot's own without radio.yml: no file to load or write, the table to set it up by hand instead
    $('.tab-auxiliary .radio-wizard-sd').toggle(typeof window.electronAPI.radioSdInspect === 'function' && (ethos || !(computed && computed.edgetx.noFile)));
    $('.tab-auxiliary .radio-wizard-radio-edit').toggle(isCustomRadio(radioWizardState.transmitter));
    // The mode "Edit Physical Switch Positions" ends where there is nothing to move (its buttons: drawRadioWizardAvatar())
    const templateId = radioWizardTemplateId();
    if (computed === null || radioWizardPositionKind(templateId) === null || !positionEditActive(radioWizardPositionEdit, templateId)) {
        radioWizardPositionEdit = null;
    }
    renderRadioWizardTranscribe(computed);
    renderRadioWizardCustom();
    if (!computed) {
        // A transmitter without a template: its avatar, if it is drawn, as a picture only
        $('.tab-auxiliary .radio-wizard-assignment tbody').empty();
        radioWizardAvatarLive.detach();
        drawRadioWizardAvatar(buildRadioAvatarModel(radioWizardState.transmitter));
        return;
    }
    const { view, preset } = computed;
    renderRadioWizardTable(view, preset);
    renderRadioWizardAvatar(view, Boolean(preset));
    if (radioWizardLoadRefresh) {
        radioWizardLoadRefresh();
    }
}

// The Model dropdown, in two groups as the Adjustments tab groups its functions (optgroup): Custom with the saved
// Custom models, the presets with the saved preset models (with the preset they rest on). Then the name of the
// model shown and the buttons to save and remove it (js/radioWizardCustom.js). Text of the pilot only through
// text() and val().
function renderRadioWizardCustom() {
    const assignment = radioWizardAssignment();
    const { choices: all, value } = modelChoices(assignment);
    // A radio of the pilot's own, a row's generated template and an FC that is no fixed wing have no presets: Custom and
    // its saved Custom models only (a saved preset model stays in the store)
    const custom = radioWizardWithoutPresets();
    const choices = all.filter(function (choice) { return !custom || choice.group === 'custom'; });
    const options = choices.map(function (choice) {
        let label = choice.name;
        if (choice.kind !== 'saved') {
            label = i18n.getMessage('auxiliaryRadioWizardModel_' + choice.value);
        } else {
            if (choice.preset) {
                label = radioWizardPlainMessage('auxiliaryRadioWizardModelSavedPreset', [choice.name, i18n.getMessage('auxiliaryRadioWizardModel_' + choice.preset)]);
            }
            if (choice.changed) {
                label = radioWizardPlainMessage('auxiliaryRadioWizardCustomChanged', [label]);
            }
        }
        return [choice.value, label, choice.group];
    });
    const $model = $('#radio-wizard-model');
    // Filled again only when the list changed, so a render does not close it while it is open
    if ($model.data('options') !== JSON.stringify(options)) {
        $model.empty().data('options', JSON.stringify(options));
        (custom ? ['custom'] : ['custom', 'preset']).forEach(function (group) {
            // without FC the platform is not known: the presets say that they are for fixed wings
            const key = group === 'preset' && radioWizardPlatform() === null ? 'presetFixedWing' : group;
            const $group = $('<optgroup>').attr('label', i18n.getMessage('auxiliaryRadioWizardModelGroup_' + key)).appendTo($model);
            options.filter(function (option) { return option[2] === group; }).forEach(function ([optionValue, label]) {
                $group.append($('<option>').val(optionValue).text(label));
            });
        });
    }
    $model.val(value);
    const tx = radioWizardTemplateId();
    $('.tab-auxiliary .radio-wizard-custom').toggle(tx !== null);
    if (tx === null) {
        return;
    }
    const $name = $('#radio-wizard-custom-name').attr('maxlength', customNameMax(tx));
    // Not while the pilot types in it: an emptied field takes the suggestion when it is left
    if (!$name.is(':focus') && $name.val() !== customNameText(assignment)) {
        $name.val(customNameText(assignment));
    }
}

// A choice of the Model dropdown. Changes that are not saved are only discarded on Yes; on No the dropdown
// shows what it showed before.
async function chooseRadioWizardModel(value) {
    const choice = chooseModel(radioWizardAssignment(), value);
    if (choice.discards) {
        const yes = await radioWizardAskDiscard(i18n.getMessage('auxiliaryRadioWizardModel'), lostChanges(radioWizardAssignment(), choice.state));
        if (!radioWizardShown) {
            return;
        }
        if (!yes) {
            renderRadioWizardCustom();
            return;
        }
        // The state as it is now, the question was about the same choice
        setRadioWizardAssignment(chooseModel(radioWizardAssignment(), value).state);
        return;
    }
    setRadioWizardAssignment(choice.state);
}

// Saves the model shown (Custom or preset) under the name in its field as a file on the computer (save dialog,
// js/radioWizardFile.js) and in the Model dropdown; a saved model of that name is only overwritten on Yes. Cancel in
// the save dialog, a model changed while it was open or a file that cannot be written: nothing is saved. Nothing
// goes to the radio.
async function saveRadioWizardCustom(title) {
    const name = function () {
        return customNameText(radioWizardAssignment());
    };
    const plan = planCustomSave(radioWizardAssignment(), name());
    if (!plan) {
        return;
    }
    if (!plan.ok) {
        await radioWizardNotice(title, { error: radioWizardPlainMessage('auxiliaryRadioWizardName_' + plan.code, plan.params) });
        return;
    }
    // The saved model being worked on, without changes: the dropdown keeps it as it is, only the file is written
    const unchanged = linkedModel(radioWizardAssignment()) !== null && !modelUnsaved(radioWizardAssignment());
    if (plan.overwrites !== null && !unchanged) {
        const answer = await radioWizardAsk({
            title: title,
            intro: radioWizardPlainMessage('auxiliaryRadioWizardCustomOverwrite', [plan.overwrites]),
            buttons: radioWizardCancelOr('auxiliaryRadioWizardRadioOverwriteYes'),
        });
        if (answer !== true || !radioWizardShown) {
            return;
        }
        const now = planCustomSave(radioWizardAssignment(), name());
        if (!now || !now.ok || now.name !== plan.name || now.overwrites !== plan.overwrites) {
            return;
        }
    }
    const shownVideo = function () {
        return radioWizardOsdVideo(radioWizardVideo && radioWizardVideo.chosen);
    };
    const video = shownVideo();
    // What the file is made of; changed while the save dialog is open (it does not block the window): nothing saved
    const key = function () {
        return JSON.stringify([editKey(radioWizardAssignment()), name(), radioWizardLink.id, shownVideo()]);
    };
    const opened = key();
    const saved = saveCustom(radioWizardAssignment(), plan.name);
    // The places moved on this transmitter go with it (js/radioWizardFile.js positions): of a generated template those of
    // its elements in the rows; a radio of the pilot's own carries its places in its definition (transmitter.radio)
    const data = modelFileData(saved, {
        radios: radioWizardRadios, videoSystem: video, linkChannels: radioWizardLink.id, version: window.electronAPI.appGetVersion(),
        positions: radioWizardMovablePositions(radioWizardTemplateId()),
    });
    if (!data) {
        return;
    }
    const written = await writeModelFile(window.electronAPI, {
        name: plan.name,
        text: serializeModelFile(data),
        filterName: radioWizardPlainMessage('auxiliaryRadioWizardModelFileFilter'),
        ready: function () {
            const now = planCustomSave(radioWizardAssignment(), name());
            return radioWizardShown && key() === opened && now && now.ok && now.name === plan.name && now.overwrites === plan.overwrites;
        },
    });
    if (written.status === 'canceled' || !radioWizardShown) {
        return;
    }
    if (written.status === 'stale') {
        await radioWizardNotice(title, { error: radioWizardPlainMessage('auxiliaryRadioWizardControlStale') });
        return;
    }
    if (written.status === 'failed') {
        await radioWizardNotice(title, { error: radioWizardPlainMessage('auxiliaryRadioWizardModelFileWriteFailed', [String(written.error && written.error.message || written.error)]) });
        return;
    }
    setRadioWizardAssignment(saveCustom(radioWizardAssignment(), plan.name));
    GUI.log(radioWizardPlainMessage('auxiliaryRadioWizardModelFileSaved', [plan.name, written.filePath.replace(/^browser-download:/, '')]));
}

// "Load Model from File": a file of Save Model (js/radioWizardFile.js) into the wizard, onto the transmitter it was
// made on. A radio of the pilot's own that is not here is added on Yes; changes that would be lost go only on Yes.
// Changes only the wizard (and the link channels of this FC); nothing goes to the FC or the radio.
async function loadRadioWizardFromFile(title) {
    if (radioWizardRadioEditor && radioWizardRadioEditor.isOpen()) {
        return;
    }
    const read = await readModelFile(window.electronAPI, {
        filterName: radioWizardPlainMessage('auxiliaryRadioWizardModelFileFilter'),
        allName: radioWizardPlainMessage('auxiliaryRadioWizardModelFileAll'),
    });
    if (read.status === 'canceled' || !radioWizardShown) {
        return;
    }
    if (read.status === 'failed') {
        await radioWizardNotice(title, { error: radioWizardPlainMessage('auxiliaryRadioWizardModelFileReadFailed') });
        return;
    }
    const parsed = parseModelFile(read.text);
    const target = parsed.ok ? resolveModelFile(parsed.file, radioWizardRadios) : parsed;
    if (!target.ok) {
        await radioWizardNotice(title, { error: radioWizardPlainMessage('auxiliaryRadioWizardModelFile_' + target.code, target.params) });
        return;
    }
    const file = parsed.file;
    if (target.addRadio) {
        const answer = await radioWizardAsk({
            title: title,
            intro: radioWizardPlainMessage('auxiliaryRadioWizardModelFileAddRadio', [target.addRadio.name]),
            buttons: radioWizardCancelOr('auxiliaryRadioWizardModelFileAddRadioYes'),
        });
        if (answer !== true || !radioWizardShown) {
            return;
        }
        // A new radio: nothing of it to lose; the list may have changed meanwhile
        const now = resolveModelFile(file, radioWizardRadios);
        if (!now.ok || !now.addRadio) {
            return;
        }
        setRadioWizardRadios(radioWizardRadios.concat(now.addRadio));
        fillRadioWizardTransmitters();
        GUI.log(radioWizardPlainMessage('auxiliaryRadioWizardRadioSaved', [now.addRadio.name]));
        target.transmitter = now.transmitter;
        target.templateId = now.templateId;
    }
    // Changes on the file's transmitter that are not saved
    const loaded = function () {
        const before = { ...radioWizardAssignment(), transmitter: target.transmitter };
        return { before: before, ...applyModelFile(before, file, target) };
    };
    const first = loaded();
    const lost = lostChanges(first.before, first.state);
    if (lost) {
        const yes = await radioWizardAskDiscard(title, lost);
        if (!yes || !radioWizardShown) {
            return;
        }
    }
    // Places of the elements in the file that differ from those set here: taken over only on Yes, the model loads either way.
    // Only those of a generated template's elements in the rows count; a drawing's places are fixed.
    const targetTemplate = TEMPLATES[target.templateId];
    const filePlaces = targetTemplate && file.positions ? movablePositions({ [target.templateId]: file.positions }, targetTemplate) : {};
    let positions = null;
    if (filePositionsDiffer({ positions: Object.keys(filePlaces).length ? filePlaces : null }, radioWizardMovablePositions(target.templateId))) {
        const take = await radioWizardAsk({
            title: title,
            intro: radioWizardPlainMessage('auxiliaryRadioWizardPositionsFile'),
            buttons: [
                { label: radioWizardPlainMessage('auxiliaryRadioWizardPositionsFileNo'), value: null },
                { label: radioWizardPlainMessage('auxiliaryRadioWizardPositionsFileYes'), value: true, main: true },
            ],
        });
        if (!radioWizardShown) {
            return;
        }
        positions = take === true ? filePlaces : null;
    }
    // The state as it is now, the question was about the same file
    const result = loaded();
    if (positions) {
        saveRadioWizardPositions(withMovablePositions(radioWizardPositions, targetTemplate, positions));
    }
    if (file.linkChannels !== null) {
        setRadioWizardLink(file.linkChannels);
        $('#radio-wizard-link').val(radioWizardLink.id);
    }
    // Only a video system this FC offers; it is written with the next Apply to FC, as one picked by hand
    const video = radioWizardVideo && file.videoSystem
        ? radioWizardVideo.choices.find(function (choice) { return choice.name === file.videoSystem && choice.enabled; }) : null;
    if (video) {
        radioWizardVideo.chosen = video.name;
        $('#radio-wizard-video-system').val(video.name);
    }
    setRadioWizardAssignment(result.state);
    GUI.log(radioWizardPlainMessage('auxiliaryRadioWizardModelFileLoaded', [file.name || read.filePath]));
    if (result.dropped) {
        await radioWizardNotice(title, { error: radioWizardPlainMessage('auxiliaryRadioWizardModelFileDropped') });
    }
    await radioWizardArmNotice([]);
}

function renderRadioWizardTable(view, preset) {
    const maxPositions = Math.max(1, ...view.rows.concat(view.knobs).map(function (row) { return row.cells.length; }));
    $('.tab-auxiliary .radio-wizard-positions').attr('colspan', maxPositions);
    // Only the table itself: jQuery fills several targets with copies, and a copied select shows its first option
    const $body = $('.tab-auxiliary .radio-wizard-expandable .radio-wizard-assignment tbody').empty();
    view.rows.forEach(function (row) {
        const channels = row.channels || (row.channel ? [row.channel] : []);
        // a chain button without a channel works on the radio itself: its hint instead of "-"
        const $tr = $('<tr>').toggleClass('radio-wizard-unused', !row.channel && !row.chain);
        $tr.append($('<td>').text(channels.length ? channels.map(function (c) { return 'CH' + c; }).join(', ')
            : (row.chain ? i18n.getMessage('auxiliaryRadioWizardAvatarChain') : '-')));
        $tr.append($('<td>').text(row.sw));
        $tr.append($('<td>').text(row.type));
        row.cells.forEach(function (cell) {
            const $td = $('<td>').addClass('radio-wizard-cell').toggleClass('radio-wizard-user', cell.src === 'user');
            $td.append($('<span>').addClass('radio-wizard-position').text(cell.label));
            // ARM on a button pair: "ARM (with SG)"
            const shown = radioWizardCellText(cell.value) + (cell.pair ? ' (' + radioWizardPlainMessage('auxiliaryRadioWizardAvatarWithPair', [cell.pair]) + ')' : '');
            if (preset) {
                $td.append($('<span>').text(shown));
            } else {
                $td.append(radioWizardModeSelect(cell.value).data({ sw: row.sw, pos: cell.pos }));
            }
            $tr.append($td);
        });
        for (let k = row.cells.length; k < maxPositions; k++) {
            $tr.append($('<td>'));
        }
        $body.append($tr);
        // The button of the preset's chain of stick commands: what holding and releasing it does on the radio
        if (row.chain) {
            const $chain = $('<td>').attr('colspan', maxPositions).attr('title', radioWizardPlainMessage('auxiliaryRadioWizardChainNote'));
            chainLines(row.chain.commands).forEach(function (line, k) {
                $chain.append(k ? $('<br>') : null, $('<span>').text(radioWizardChainLine(line)));
            });
            $body.append($('<tr>').append($('<td>'), $('<td>'), $('<td>'), $chain));
        }
    });
    const knobs = radioWizardKnobs[radioWizardTemplateId()];
    view.knobs.forEach(function (knob) {
        const $tr = $('<tr>').toggleClass('radio-wizard-unused', !knob.channel);
        $tr.append($('<td>').text((knob.channels || [knob.channel]).map(function (c) { return c ? 'CH' + c : '-'; }).join(', ')));
        $tr.append($('<td>').text(knob.sw));
        // The knob a preset takes itself (the OSD layouts on S1): its steps like the locked cells of a switch
        if (knob.locked) {
            $tr.append($('<td>').text(knob.type));
        } else {
            $tr.append($('<td>').toggleClass('radio-wizard-user', knob.value !== '').text(knob.type + ' ')
                .append(radioWizardKnobSelect(knobs[knob.sw]).data({ knob: true, sw: knob.sw })));
        }
        const cells = knob.steps ? knob.cells : [];
        cells.forEach(function (cell) {
            const $td = $('<td>').addClass('radio-wizard-cell').toggleClass('radio-wizard-user', cell.src === 'user')
                .append($('<span>').addClass('radio-wizard-position').text(cell.label));
            if (cell.locked) {
                $td.addClass('radio-wizard-locked').append($('<span>').addClass('radio-wizard-core').text(radioWizardCellText(cell.value)));
            } else {
                $td.append(radioWizardModeSelect(cell.value, true).data({ knob: true, sw: knob.sw, pos: cell.pos }));
            }
            $tr.append($td);
        });
        for (let k = cells.length; k < maxPositions; k++) {
            $tr.append($('<td>'));
        }
        $body.append($tr);
    });
    const presetChanged = Boolean(preset) && Object.keys(presetChangesOf(radioWizardAssignment(), radioWizardTemplateId(), preset)).length > 0;
    $('.tab-auxiliary .radio-wizard-reset').toggleClass('disabled', Boolean(preset) && !presetChanged && !view.knobs.some(function (knob) { return knob.value !== ''; }));
}

// One hold time of a button chain (js/radioWizardPreset.js chainLines())
function radioWizardChainLine(line) {
    return radioWizardPlainMessage('auxiliaryRadioWizardChainLine_' + line.key, [String(line.from), line.to === null ? '' : String(line.to)]);
}

// Name of a mode as the list of this tab shows it (NAV LOITER on an airplane), also for a mode the FC
// does not offer at the moment.
function radioWizardModeName(id) {
    const shown = radioWizardTab.modes.find(function (mode) { return mode.id === id; });
    const listed = modeById(id)?.name || FLIGHT_MODES.find(function (mode) { return mode.permanentId === id; })?.boxName;
    return shown ? shown.name : adjustBoxNameIfPeripheralWithModeID(id, listed || 'box #' + id);
}

// Text of a cell value (encodeCell() in js/radioWizardPanel.js)
function radioWizardCellText(value) {
    const decoded = decodeCell(value);
    if (decoded === null || decoded === undefined) {
        return i18n.getMessage('auxiliaryRadioWizardCellFree');
    }
    return decoded === ACRO ? ACRO : [].concat(decoded).map(radioWizardModeName).join(' + ');
}

// Modes of a switch position or, with knob, of a step: free, and the modes of this tab's list in its
// categories. A value that is none of them (several modes, a mode this FC does not offer) stays listed.
function radioWizardModeSelect(value, knob) {
    const $select = $('<select>').append($('<option>').val('').text(i18n.getMessage('auxiliaryRadioWizardCellFree')));
    // ACRO (no mode, the stabilisation switch's position without ANGLE / HORIZON / MANUAL) on any switch position
    if (knob !== true) {
        $select.append($('<option>').val(ACRO).text(ACRO));
    }
    const groups = modeGroups(radioWizardTab.modes, { knob: knob === true });
    if (value !== '' && !groups.some(function (group) { return group.modes.some(function (mode) { return mode.value === value; }); })) {
        $select.append($('<option>').val(value).text(radioWizardCellText(value)));
    }
    groups.forEach(function (group) {
        const $group = $('<optgroup>').attr('label', group.section).appendTo($select);
        group.modes.forEach(function (mode) {
            $group.append($('<option>').val(mode.value).text(mode.label));
        });
    });
    return $select.val(value);
}

function setRadioWizardCell(sw, pos, encoded) {
    const tx = radioWizardTemplateId();
    if (!tx || wizardModelPreset(radioWizardModel)) {
        return;
    }
    const armBefore = armOnSlowElement(radioWizardAssignment());
    radioWizardSetup.overrides[tx] = setCellOverride(TEMPLATES[tx], PROFILES[tx], radioWizardSetup.overrides[tx], sw, pos, encoded);
    saveRadioWizardSetup();
    renderRadioWizard();
    radioWizardArmNotice(armBefore).catch(radioWizardFailed);
}

// What a channel of the servo rules moves: "Spoiler (CH9)" while the Servo Wizard's plan fits the FC,
// else "CH9".
function radioWizardChannelText(channel) {
    const names = (radioWizardKnobFunctions[channel] || []).map(function (what) {
        return what.name || radioWizardPlainMessage('auxiliaryRadioWizardKnobFunction_' + what.function);
    });
    return names.length ? names.join(' + ') + ' (CH' + channel + ')' : 'CH' + channel;
}

// What a knob or slider does; entry: its assignment
function radioWizardKnobSelect(entry) {
    const $select = $('<select>');
    knobChoices(entry, radioWizardKnobServoChannels).forEach(function (choice) {
        let text = i18n.getMessage('auxiliaryRadioWizardCellFree');
        if (choice.channel) {
            text = radioWizardChannelText(choice.channel);
        } else if (choice.steps) {
            text = radioWizardPlainMessage('auxiliaryRadioWizardKnobSteps', [choice.steps]);
        }
        $select.append($('<option>').val(choice.value).text(text));
    });
    return $select.val(encodeKnob(entry));
}

// pos undefined: what the knob does, else the mode of one step.
function setRadioWizardKnob(name, pos, value) {
    const tx = radioWizardTemplateId();
    if (!tx) {
        return;
    }
    const armBefore = armOnSlowElement(radioWizardAssignment());
    radioWizardKnobs[tx] = pos === undefined
        ? setKnob(TEMPLATES[tx], radioWizardKnobs[tx], name, value, radioWizardKnobServoChannels)
        : setKnobStep(TEMPLATES[tx], radioWizardKnobs[tx], name, pos, value);
    saveRadioWizardKnobs();
    renderRadioWizard();
    radioWizardArmNotice(armBefore).catch(radioWizardFailed);
}

// "Edit Physical Switch Positions" (while on "Done", in the same button) between the front and the shoulder drawing,
// for a generated template beside it "Reset Positions" while on; the kind of buttons of the wizard's other actions.
// buttons: { editing, reset (shown), resetLocked }
function radioWizardPositionButtons(buttons) {
    const button = function (cls, key) {
        return $('<div>').addClass('btn default_btn narrow')
            .append($('<a>').attr('href', '#').addClass(cls).text(i18n.getMessage(key)));
    };
    const $bar = $('<div>').addClass('radio-wizard-actions radio-wizard-positions-bar')
        .append(button('radio-wizard-positions-edit', buttons.editing ? 'auxiliaryRadioWizardPositionsDone' : 'auxiliaryRadioWizardPositionsEdit'));
    if (buttons.reset) {
        const $reset = button('radio-wizard-positions-reset', 'auxiliaryRadioWizardPositionsReset').appendTo($bar);
        $reset.children('a').toggleClass('disabled', buttons.resetLocked).attr('aria-disabled', String(buttons.resetLocked));
    }
    return $bar;
}

// The texts of an avatar (renderAvatarSvg()): those both avatars share, plus the given ones
function radioWizardAvatarTexts(own) {
    return {
        title: i18n.getMessage('auxiliaryRadioWizardAvatar'),
        free: i18n.getMessage('auxiliaryRadioWizardCellFree'),
        modeName: radioWizardModeName,
        unplaced: function (list) { return radioWizardPlainMessage('auxiliaryRadioWizardAvatarUnplaced', [list]); },
        ...own,
    };
}

// Replaces the avatar by the given model, front and shoulder; null = no avatar. positionButtons: the buttons of
// "Edit Physical Switch Positions" after the first face (radioWizardPositionButtons()), null = none.
function drawRadioWizardAvatar(model, positionButtons = null) {
    const $avatar = $('.tab-auxiliary .radio-wizard-avatar').empty();
    if (!model) {
        return;
    }
    const texts = radioWizardAvatarTexts({
        notMixed: i18n.getMessage('auxiliaryRadioWizardAvatarNotMixed'),
        chainHint: i18n.getMessage('auxiliaryRadioWizardAvatarChain'),
        shownOnly: i18n.getMessage('auxiliaryRadioWizardAvatarShownOnly'),
        shownOnlyNote: i18n.getMessage('auxiliaryRadioWizardAvatarShownOnlyNote'),
        chainLine: radioWizardChainLine,
        withPair: function (sw) { return radioWizardPlainMessage('auxiliaryRadioWizardAvatarWithPair', [sw]); },
        proportional: function (element) { return radioWizardChannelText(element.wanted); },
    });
    const faceTitles = {
        front: i18n.getMessage('auxiliaryRadioWizardAvatarFront'),
        top: i18n.getMessage('auxiliaryRadioWizardAvatarTop'),
    };
    model.faces.forEach(function (face, index) {
        $('<div>').addClass('radio-avatar-view')
            .append($('<p>').addClass('radio-avatar-face').text(faceTitles[face]))
            .append(renderAvatarSvg(model, face, texts))
            .appendTo($avatar);
        if (index === 0 && positionButtons) {
            radioWizardPositionButtons(positionButtons).appendTo($avatar);
        }
    });
}

// Draws the avatar of the current view anew (front and shoulder) and binds the live state to it;
// nothing of a previous transmitter or model survives, only the focus of the keyboard. An open dialog has
// its own copy of everything. presetShown: the switches have no live state (avatarLiveState()).
// "Edit Physical Switch Positions" only where something can be moved (radioWizardPositionKind()).
function renderRadioWizardAvatar(view, presetShown) {
    const focused = $(document.activeElement).closest('.radio-wizard-avatar .editable').attr('data-sw');
    const focusedButton = $(document.activeElement).is('.radio-wizard-avatar .radio-wizard-positions-edit');
    const editing = positionEditActive(radioWizardPositionEdit, view.transmitter);
    const model = buildAvatarModel(view, {
        readOnly: presetShown, radio: radioWizardState.transmitter, positions: positionsOf(radioWizardPositions, view.transmitter),
        editPositions: editing,
    });
    const kind = radioWizardPositionKind(view.transmitter);
    const buttons = kind && model.elements.some(function (e) { return e.movable; }) ? {
        editing: editing,
        reset: editing && kind === 'rows',
        resetLocked: Object.keys(radioWizardMovablePositions(view.transmitter)).length === 0,
    } : null;
    drawRadioWizardAvatar(model, buttons);
    radioWizardAvatarLive.attach(model);
    updateRadioWizardAvatar();
    if (focused) {
        focusRadioWizardControl(focused);
    } else if (focusedButton) {
        $('.tab-auxiliary .radio-wizard-avatar .radio-wizard-positions-edit')[0]?.focus({ preventScroll: true });
    }
}

// Whether mixer profile 1 is the multirotor of a VTOL, against the usual order; null = not known. From the profile the
// platform was read with: the active one follows the pilot's switch, the platform is not read again here.
function radioWizardMultirotorFirst() {
    const platform = radioWizardPlatform();
    if (platform === null) {
        return false;
    }
    const profile = FC.MIXER_CONFIG.mixerProfile;
    return [0, 1].includes(profile) ? platform === (profile === 1 ? 'airplane' : 'multirotor') : null;
}

function focusRadioWizardControl(sw) {
    $('.tab-auxiliary .radio-wizard-avatar .editable[tabindex][data-sw="' + sw + '"]')[0]?.focus({ preventScroll: true });
}

// The dialog of a switch, knob or slider: its callout, larger, with a choice per position. Nothing changes
// before OK, which takes all positions together (applyControl() in js/radioWizardEdit.js).
async function openRadioWizardControl(sw) {
    const computed = radioWizardCompute();
    const control = computed ? openControl(radioWizardAssignment(), computed.view, sw) : null;
    const element = avatarElement(radioWizardAvatarLive.model, sw);
    if (!control || !element || radioWizardBusy || radioWizardTabDialog) {
        return;
    }
    const $box = $('<div class="radio-wizard-control">').toggleClass('free', !element.used);
    const channels = (element.channels || []).map(function (c) { return 'CH' + c; }).join(', ');
    const $live = $('<span class="radio-wizard-control__live">');
    $('<div class="radio-wizard-control__head">').append($('<span>').text(channels ? sw + ' → ' + channels : sw)).append($live).appendTo($box);
    const $rows = $('<div>').appendTo($box);
    const addRow = function (symbol, label, $choice) {
        return $('<div class="radio-wizard-control__row">')
            .append($('<span class="radio-wizard-control__symbol">').text(symbol))
            .append($('<span>').text(label === symbol ? '' : label))
            .append($choice).appendTo($rows);
    };
    const values = {};
    let draft = control.knobs;
    let channel;
    if (control.kind === 'switch') {
        const symbols = positionSymbols(element);
        const selects = {};
        control.cells.forEach(function (cell) {
            const $choice = radioWizardModeSelect(cell.value).attr('aria-label', sw + ' ' + cell.label)
                .on('change', function () { values[cell.pos] = $(this).val(); });
            selects[cell.pos] = $choice;
            addRow(symbols[cell.pos], cell.label, $choice).attr('data-pos', cell.pos);
        });
        // The channel, also of a switch without a mode: the pilot's own in a Custom model (automatic by default), read-only
        // in a preset, whose channel layout is the point of it (the head above says it). Channels something else uses and
        // those given to another switch are shown but not offered; a switch without a mode may feed the first ones.
        if (!wizardModelPreset(radioWizardModel)) {
            const tx = radioWizardTemplateId();
            const pins = (radioWizardSetup.channels || {})[tx] || {};
            const $channel = $('<select>').attr('aria-label', sw + ' ' + i18n.getMessage('auxiliaryRadioWizardControlChannel'));
            const partner = (element.positions || []).map(function (p) { return p.pair; }).find(Boolean);
            // the channels the switches leave free, as radioWizardKnobs.js assignmentModel() takes them (avoid)
            const reserved = radioWizardReservedChannels() || [];
            const avoid = reserved.map(function (entry) { return entry.channel; });
            channelChoices({ sw: sw, pins: pins, avoid: avoid, lastChannel: linkOf(radioWizardLink.id).channels, pair: partner ? [sw, partner] : null }).forEach(function (choice) {
                const text = choice.channel === null
                    ? radioWizardPlainMessage(control.idle ? 'auxiliaryRadioWizardControlChannelNone' : 'auxiliaryRadioWizardControlChannelAuto', ['CH' + control.channel])
                    : (choice.reason ? radioWizardPlainMessage('auxiliaryRadioWizardControlChannel_' + choice.reason, ['CH' + choice.channel, reservedUsers(reserved, choice.channel)]) : 'CH' + choice.channel);
                $channel.append($('<option>').val(choice.value).text(text).prop('disabled', choice.reason !== null && choice.channel !== control.pin && !(choice.reason === 'servo' && control.idle)));
            });
            $channel.val(control.pin === null ? '' : String(control.pin)).on('change', function () { channel = $(this).val(); });
            $('<div class="radio-wizard-control__row">').append($('<span>')).append($('<span>').text(i18n.getMessage('auxiliaryRadioWizardControlChannel')))
                .append($channel).insertBefore($rows);
        }
        // Buttons that fill in the choices of all positions, taken with OK as one change
        const $actions = $('<div class="radio-wizard-control__actions">');
        const addFill = function (key, choices) {
            $('<div class="btn default_btn narrow">').append($('<a href="#">').text(i18n.getMessage(key)).on('click', function (event) {
                event.preventDefault();
                const filled = choices();
                Object.keys(filled).forEach(function (pos) {
                    if (!selects[pos].find('option').filter(function () { return $(this).val() === filled[pos]; }).length) {
                        selects[pos].append($('<option>').val(filled[pos]).text(radioWizardCellText(filled[pos])));
                    }
                    selects[pos].val(filled[pos]);
                    values[pos] = filled[pos];
                });
                showVtolNote();
            })).appendTo($actions);
        };
        // What the two modes of a VTOL do, as long as a position has one of them
        const multirotorFirst = radioWizardMultirotorFirst();
        const $vtolNote = $('<p class="note note_spacer">').text(i18n.getMessage(multirotorFirst ? 'auxiliaryRadioWizardVtolNoteSwapped' : 'auxiliaryRadioWizardVtolNote'));
        const showVtolNote = function () {
            $vtolNote.toggle(multirotorFirst !== null && Object.values(selects).some(function ($choice) { return hasVtolMode($choice.val()); }));
        };
        $rows.on('change', showVtolNote);
        if (control.reversible) {
            addFill('auxiliaryRadioWizardControlReverse', function () { return reverseValues(control, values); });
        }
        if (multirotorFirst !== null && vtolOffered(control, computed.view, radioWizardTab.knownIds)) {
            addFill('auxiliaryRadioWizardControlVtol', function () { return vtolValues(multirotorFirst); });
        }
        if ($actions.children().length > 0) {
            $actions.appendTo($box);
        }
        $vtolNote.appendTo($box);
        showVtolNote();
    } else {
        const template = TEMPLATES[radioWizardTemplateId()];
        const $what = radioWizardKnobSelect(draft[sw]).attr('aria-label', sw);
        const addSteps = function () {
            $rows.empty();
            (draft[sw]?.steps || []).forEach(function (id, pos) {
                const $choice = radioWizardModeSelect(id === null ? '' : String(id), true).attr('aria-label', sw + ' ' + (pos + 1));
                addRow(String(pos + 1), '', $choice.on('change', function () {
                    draft = setKnobStep(template, draft, sw, pos, $(this).val());
                })).attr('data-pos', pos);
            });
        };
        $what.on('change', function () {
            draft = setKnob(template, draft, sw, $(this).val(), radioWizardKnobServoChannels);
            addSteps();
        });
        $('<div class="radio-wizard-control__row">').append($('<span>')).append($('<span>').text(i18n.getMessage('auxiliaryRadioWizardControlDoes'))).append($what).insertBefore($rows);
        addSteps();
    }
    const notes = element.unverified ? [radioWizardPlainMessage('auxiliaryRadioWizardKnob_UNVERIFIED', [sw])] : [];
    radioWizardControlLive = function (states) {
        const state = states[sw];
        $live.text(state ? radioWizardLiveText(state) : '');
        $rows.children().each(function () {
            $(this).toggleClass('active', Boolean(state) && state.pos !== null && Number($(this).attr('data-pos')) === state.pos);
        });
    };
    updateRadioWizardAvatar();
    const answer = await radioWizardAsk({
        title: sw,
        body: $box,
        notes: notes,
        buttons: radioWizardCancelOr('auxiliaryRadioWizardDialogOk'),
    });
    radioWizardControlLive = null;
    if (!radioWizardShown) {
        return;
    }
    if (answer === true) {
        const armBefore = armOnSlowElement(radioWizardAssignment());
        const result = applyControl(radioWizardAssignment(), control, control.kind === 'knob' ? draft : values, channel, radioWizardOfferedIds());
        if (result.status === 'changed' && control.kind === 'switch' && wizardModelPreset(radioWizardModel)) {
            await takeRadioWizardPresetEdit(sw, result.state);
            return;
        }
        if (result.status === 'changed') {
            setRadioWizardAssignment(result.state);
            await radioWizardArmNotice(armBefore);
        } else if (result.status === 'stale') {
            radioWizardNotice(sw, { error: radioWizardPlainMessage('auxiliaryRadioWizardControlStale') });
            return;
        }
    }
    focusRadioWizardControl(sw);
}

// A switch change of a preset (applyControl()): taken while the preset still fits its channels and its guards
// (presetEditVerdict()). A change that breaks a safety guard is refused and said why; one that does not fit the channels
// is not taken either, unless the pilot goes on as a Custom model (presetToCustom(): the preset with this change, the
// preset itself keeps its changes from before). Never Custom without the pilot's yes, never a preset that is wrong.
// Judged with every box offered: the changes stay for the next FC, which may offer NAV LAUNCH.
async function takeRadioWizardPresetEdit(sw, next) {
    const before = radioWizardAssignment();
    const armBefore = armOnSlowElement(before);
    const tx = radioWizardTemplateId();
    const preset = wizardModelPreset(radioWizardModel);
    const findingsOf = function (state) {
        return radioWizardPresetModel(preset, {
            ...radioWizardModelInput(tx), knobs: radioWizardKnobs[tx], existingFiles: [], changes: presetChangesOf(state, tx, preset), knownIds: null,
        }).edgetx.findings;
    };
    const verdict = presetEditVerdict(findingsOf(before), findingsOf(next));
    if (verdict.kind === 'ok') {
        setRadioWizardAssignment(next);
        await radioWizardArmNotice(armBefore);
        focusRadioWizardControl(sw);
        return;
    }
    const texts = radioWizardFindingTexts(verdict.findings, true);
    if (verdict.kind === 'refused') {
        await radioWizardNotice(sw, { error: radioWizardPlainMessage('auxiliaryRadioWizardPresetEditRefused'), notes: texts });
        return;
    }
    const answer = await radioWizardAsk({
        title: sw,
        body: $('<p class="modal__text radio-wizard-dialog__error">').text(radioWizardPlainMessage('auxiliaryRadioWizardPresetEditMisfit')),
        notes: texts,
        buttons: radioWizardCancelOr('auxiliaryRadioWizardPresetEditCustom'),
    });
    if (answer !== true || !radioWizardShown || editKey(radioWizardAssignment()) !== editKey(before)) {
        return;
    }
    const custom = presetToCustom(next, radioWizardOfferedIds());
    if (custom) {
        setRadioWizardAssignment(withPresetChanges(custom, tx, preset, presetChangesOf(before, tx, preset)));
        await radioWizardArmNotice(armBefore);
    }
}

function radioWizardModeActive(id) {
    const index = FC.AUX_CONFIG_IDS.indexOf(id);
    return index >= 0 && FC.isModeBitSet(index);
}

// Called from the tab's update_ui() in its 50 ms MSP_RC cycle (no own polling) and after every
// render. Only switches whose live state changed are touched.
function updateRadioWizardAvatar(acroActive) {
    if (acroActive !== undefined) {
        radioWizardAcroActive = acroActive;
    }
    if (!radioWizardState || !radioWizardState.enabled || !radioWizardShown) {
        return;
    }
    const result = radioWizardAvatarLive.tick({
        channels: FC.RC.channels,
        activeChannels: FC.RC.active_channels,
        isModeActive: radioWizardModeActive,
        acroActive: radioWizardAcroActive,
    });
    if (!result) {
        return;
    }
    if (radioWizardControlLive) {
        radioWizardControlLive(result.state);
    }
    const $avatar = $('.tab-auxiliary .radio-wizard-avatar');
    result.changed.forEach(function (sw) {
        showRadioWizardAvatarLive($avatar, sw, result.state[sw]);
    });
}

function radioWizardLiveText(state) {
    if (state.signal === LIVE_NO_SIGNAL) {
        return i18n.getMessage('auxiliaryRadioWizardAvatarNoSignal');
    }
    return state.us === null ? '–' : state.us + ' µs';
}

function showRadioWizardAvatarLive($avatar, sw, state) {
    const ofSwitch = '[data-sw="' + sw + '"]';
    const $rows = $avatar.find('.radio-avatar-row' + ofSwitch).removeClass('active on inRange free');
    $rows.find('tspan').removeClass('on inRange');
    const $markers = $avatar.find('.radio-avatar-dot' + ofSwitch + ', .radio-avatar-btn' + ofSwitch).removeClass('active');
    $avatar.find('.radio-avatar-callout' + ofSwitch)
        .toggleClass('nosignal', state.signal === LIVE_NO_SIGNAL)
        .toggleClass('outofrange', state.signal === LIVE_OUT_OF_RANGE);
    $avatar.find('.radio-avatar-live' + ofSwitch).text(radioWizardLiveText(state));
    if (state.pos === null) {
        return;
    }
    const atPos = '[data-pos="' + state.pos + '"]';
    const $row = $rows.filter(atPos).addClass('active ' + state.state);
    $markers.filter(atPos).addClass('active');
    state.modes.forEach(function (m) {
        $row.find('tspan[data-mode="' + m.mode + '"]').addClass(m.state);
    });
}

// Puts these ranges into the sliders instead of all that are there; nothing goes to the FC.
function setRadioWizardSliders(ranges) {
    const $modes = $('.tab-auxiliary .modes .mode:not(.glider-mode)');
    $modes.each(function () {
        $(this).find('.range').remove();
        $(this).removeClass('inRange');
    });
    ranges.forEach(function (range) {
        const $mode = $modes.filter(function () { return $(this).data('id') === range.id; }).first();
        radioWizardTab.addRangeToMode($mode, range.auxChannelIndex, range.range);
    });
}

// "Apply Settings to Flight Controller": one confirmation, then the ranges through the sliders and the
// tab's own save, with a preset then the video system and the reboot it needs (steps and every way they
// can end: js/radioWizardApply.js).
async function applyRadioWizardToFc(title) {
    const computed = radioWizardCompute();
    if (!computed || !computed.plan.ok || (computed.adjust && !computed.adjust.ok)) {
        return;
    }
    const tab = radioWizardTab;
    const adjustWrites = computed.adjust ? computed.adjust.writes : [];
    const fc = FC.CONFIG;
    const video = computed.preset && radioWizardVideo && radioWizardVideo.chosen !== null ? radioWizardVideoContext() : null;
    // Unsaved changes of the sliders are replaced, not lost with the reboot
    const videoLocks = video ? video.locks.filter(function (lock) { return lock !== 'unsavedModes'; }) : [];
    const writeVideo = video !== null && !video.comparison.inSync && videoLocks.length === 0;
    // The OSD layouts ALT 1-3 for the video system they will have after this Apply
    const osdVideo = writeVideo ? video.comparison.wizardName : null;
    const osd = computed.osd ? radioWizardOsdPlan(computed.plan, osdVideo) : null;
    const osdWrites = osd ? osd.writes : [];
    const sameTab = function () {
        return radioWizardShown && tab === radioWizardTab && fc === FC.CONFIG;
    };
    let progress = null;
    const result = await runFcApply({
        blocker: function () {
            if (!CONFIGURATOR.connectionValid) {
                return 'disconnected';
            }
            if (isArmed(FC.CONFIG.armingFlags)) {
                return 'armed';
            }
            if (glider.busy || radioWizardVideoWriter.isBusy()) {
                return 'busy';
            }
            // The video system has its own lock and does not stop the modes
            const codes = [MSPCodes.MSP_SET_MODE_RANGE].concat(gliderChanged() ? MSPCodes.MSP2_INAV_SET_LOGIC_CONDITIONS : [],
                adjustWrites.length ? MSPCodes.MSP_SET_ADJUSTMENT_RANGE : [], osdWrites.length ? MSPCodes.MSP2_INAV_OSD_SET_LAYOUT_ITEM : []);
            return radioWizardWriteBlocked(codes) ? 'unreadable' : null;
        },
        confirm: function () {
            return radioWizardAsk(radioWizardFcConfirmation(title, computed, video, videoLocks, writeVideo, osd));
        },
        unchanged: function () {
            const now = sameTab() ? radioWizardCompute() : null;
            return Boolean(now) && now.plan.ok && now.preset === computed.preset && JSON.stringify(now.plan.ranges) === JSON.stringify(computed.plan.ranges)
                && (!now.adjust || (now.adjust.ok && JSON.stringify(now.adjust.writes) === JSON.stringify(adjustWrites)))
                && (!osd || JSON.stringify(radioWizardOsdPlan(now.plan, osdVideo).writes) === JSON.stringify(osdWrites))
                && (!writeVideo || radioWizardVideoContext().comparison.wizardName === video.comparison.wizardName);
        },
        setModes: function () {
            const before = radioWizardSliderRanges();
            progress = radioWizardProgress(title, radioWizardPlainMessage('auxiliaryRadioWizardFcBusy'));
            setRadioWizardSliders(computed.plan.ranges);
            return function () {
                if (sameTab()) {
                    setRadioWizardSliders(before);
                }
            };
        },
        saveModes: function () {
            return new Promise(function (resolve) {
                tab.saveModes(resolve);
            });
        },
        connected: function () {
            return CONFIGURATOR.connectionValid && fc === FC.CONFIG;
        },
        writeAdjustments: adjustWrites.length ? function () {
            return writeRadioWizardAdjustments(computed.edgetx.tuning || null, adjustWrites);
        } : null,
        writeOsd: osdWrites.length ? function () {
            return writeRadioWizardOsd(computed.plan, osdVideo, osdWrites);
        } : null,
        writeVideo: writeVideo ? function () {
            return writeRadioWizardVideoSystem(video.comparison, sameTab);
        } : null,
    });
    if (progress) {
        progress.close();
    }
    await finishRadioWizardFcApply(title, result, computed.outdated, video, { adjust: computed.adjust, osd: osd });
}

// After a complete save to the FC, so the radio is not forgotten. title: the text of the radio button
async function askRadioWizardRadioToo(title) {
    const answer = await radioWizardAsk({
        title: radioWizardPlainMessage('auxiliaryRadioWizardRadioTooTitle'),
        buttons: radioWizardCancelOr('auxiliaryRadioWizardApplyRadio'),
    });
    if (answer !== true) {
        return;
    }
    try {
        await applyRadioWizardToRadio(title);
    } catch (err) {
        // Told under the radio's title, the save to the FC was complete
        radioWizardFailed(err, title);
    }
}

// The adjustment ranges of the in-flight tuning, after the modes (js/radioWizardApply.js writeAdjustmentRanges())
function writeRadioWizardAdjustments(tuning, planned) {
    return writeAdjustmentRanges({
        read: readRadioWizardAdjustments,
        replan: function (current) { return planAdjustments({ current: current, tuning: tuning }); },
        planned: planned,
        send: function (write) { return MSP.promise(MSPCodes.MSP_SET_ADJUSTMENT_RANGE, encodeAdjustmentRangeWrite(write)); },
        save: function () { return MSP.promise(MSPCodes.MSP_EEPROM_WRITE).then(mspAccepted); },
    }).then(function (result) {
        // What the FC holds now, also after a write that went wrong
        loadRadioWizardAdjustments();
        return result;
    });
}

// Rows of the confirmation for the adjustment ranges: one per range written or set free, by its number on the FC
function radioWizardAdjustmentRows(adjust) {
    if (!adjust || !adjust.writes.length) {
        return [];
    }
    return adjust.writes.map(function (write) {
        const label = radioWizardPlainMessage('auxiliaryRadioWizardAdjustRange', [write.index + 1]);
        if (adjust.cleared.includes(write.index)) {
            return [label, radioWizardPlainMessage('auxiliaryRadioWizardAdjustCleared')];
        }
        return [label, radioWizardPlainMessage('auxiliaryRadioWizardAdjustRow', [radioWizardPlainMessage('adjustmentsFunction' + write.adjustmentFunction),
            'CH' + (write.auxChannelIndex + FIRST_AUX_CHANNEL), write.range.start, write.range.end, 'CH' + (write.auxSwitchChannelIndex + FIRST_AUX_CHANNEL)])];
    });
}

function radioWizardFcConfirmation(title, computed, video, videoLocks, writeVideo, osd) {
    const held = FC.MODE_RANGES.filter(function (range) {
        return range.range.start < range.range.end && radioWizardTab.knownIds.includes(range.id);
    }).length;
    const rows = radioWizardAdjustmentRows(computed.adjust);
    if (osd && osd.writes.length) {
        // Why they are not filled, if so, stands in the findings (computed.osd)
        rows.push([radioWizardPlainMessage('auxiliaryRadioWizardOsdLayouts'),
            radioWizardPlainMessage('auxiliaryRadioWizardOsdFill', [osd.grid.name, osd.grid.cols, osd.grid.rows])]);
    }
    const notes = [];
    const findings = [];
    if (writeVideo) {
        const fcLabel = radioWizardFcVideoLabel(video.comparison);
        rows.push([radioWizardPlainMessage('auxiliaryRadioWizardVideoSystem'), fcLabel + ' → ' + video.comparison.wizardName]);
        notes.push(radioWizardPlainMessage('auxiliaryRadioWizardVideoReboot'));
        if (!video.comparison.fcKnown) {
            findings.push(radioWizardPlainMessage('auxiliaryRadioWizardVideoConfirmUnknown', [fcLabel]));
        }
    } else if (video && !video.comparison.inSync) {
        findings.push(radioWizardPlainMessage('auxiliaryRadioWizardVideoStays', [radioWizardFcVideoLabel(video.comparison), radioWizardVideoLockText(videoLocks)]));
    }
    if (computed.outdated) {
        notes.push(radioWizardPlainMessage('auxiliaryRadioWizardApplyRadioToo'));
    }
    if (modeRangesChanged(radioWizardSliderRanges(), FC.MODE_RANGES, radioWizardTab.knownIds)) {
        findings.push(radioWizardPlainMessage('auxiliaryRadioWizardFcUnsaved'));
    }
    if (gliderChanged()) {
        findings.push(radioWizardPlainMessage('auxiliaryRadioWizardFcGlider'));
    }
    return {
        title: title,
        intro: radioWizardPlainMessage('auxiliaryRadioWizardFcConfirm', [held, computed.plan.ranges.length]),
        rows: rows,
        notes: notes,
        findings: findings.concat(radioWizardFindingTexts(computed.fcFindings, false)),
        buttons: radioWizardCancelOr(writeVideo ? 'auxiliaryRadioWizardFcApplyReboot' : 'auxiliaryButtonSave'),
    };
}

// plans: { adjust, osd } of the Apply (planAdjustments(), planOsdLayouts()), for what the result says about them
async function finishRadioWizardFcApply(title, result, outdated, video, plans = {}) {
    if (result.status === 'cancelled' || result.told) {
        return;
    }
    if (result.status !== 'saved') {
        const key = result.status === 'blocked' ? result.reason : result.status;
        radioWizardNotice(title, { error: radioWizardPlainMessage(key === 'nothingSent' ? 'auxiliaryGliderNothingSent' : 'auxiliaryRadioWizardFcFailed_' + key) });
        return;
    }
    const saved = radioWizardPlainMessage('auxiliaryRadioWizardFcSaved');
    GUI.log(saved);
    const notes = outdated ? [radioWizardPlainMessage('auxiliaryRadioWizardApplyRadioToo')] : [];
    if (result.adjust && result.adjust.status !== 'saved') {
        // The modes are safe, the adjustment ranges are not; the video system was left as it is
        radioWizardNotice(title, { intro: saved, error: radioWizardPlainMessage('auxiliaryRadioWizardAdjustFailed_' + result.adjust.status) });
        return;
    }
    const before = [];
    if (result.adjust) {
        // A model without the tuning only sets the wizard's earlier ranges free
        const removed = plans.adjust && plans.adjust.cleared.length > 0;
        const adjustSaved = radioWizardPlainMessage(removed ? 'auxiliaryRadioWizardAdjustRemoved' : 'auxiliaryRadioWizardAdjustSaved');
        GUI.log(adjustSaved);
        before.push(adjustSaved);
    }
    if (result.osd && result.osd.status !== 'saved') {
        // The modes and the adjustment ranges are safe, the OSD layouts are not; the video system was left as it is
        radioWizardNotice(title, { intro: saved, notes: before, error: radioWizardPlainMessage('auxiliaryRadioWizardOsdFailed_' + result.osd.status) });
        return;
    }
    if (result.osd) {
        const osdSaved = radioWizardPlainMessage('auxiliaryRadioWizardOsdSaved');
        GUI.log(osdSaved);
        before.push(osdSaved);
    } else if (plans.osd) {
        // Not filled: already set up, no OSD, not read (the note on MULTI FUNCTION stood in the question)
        plans.osd.findings.filter(function (finding) { return !finding.code.startsWith('MULTI_FUNCTION'); }).forEach(function (finding) {
            before.push(radioWizardPlainMessage(finding.i18n.key, finding.i18n.params));
        });
    }
    notes.unshift(...before);
    if (!result.video) {
        // All stored and the tab stays: the question replaces the note, unless the radio button is not usable
        const $radio = $('.tab-auxiliary .radio-wizard-apply-radio:not(.disabled):visible');
        await radioWizardNotice(title, { intro: saved, notes: $radio.length > 0 ? before : notes });
        if ($radio.length > 0 && radioWizardShown) {
            await askRadioWizardRadioToo($radio.text());
        }
        return;
    }
    if (result.video.status !== 'saved') {
        // The modes (and what came after them) are safe, the video system is not: all in one dialog
        radioWizardNotice(title, { intro: saved, notes: notes, error: radioWizardVideoFailureText(result.video) });
        if (radioWizardShown && CONFIGURATOR.connectionValid) {
            loadRadioWizardVideoSystems(); // the choice starts from what the FC holds now
        }
        return;
    }
    const videoSaved = radioWizardPlainMessage('auxiliaryRadioWizardVideoSaved', [video.comparison.wizardName]);
    GUI.log(videoSaved);
    radioWizardNotice(title, { intro: saved, notes: [videoSaved].concat(notes) });
    GUI.tab_switch_cleanup(function () {
        MSP.send_message(MSPCodes.MSP_SET_REBOOT, false, false, function () {
            GUI.log(i18n.getMessage('deviceRebooting'));
            GUI.handleReconnect($('.tab_auxiliary a'));
        });
    });
}

// ---- Radio SD card: connect, back up, write one model, eject; load a model --------------------------
// Pure rules: js/radioSetup/radioSd.js (radio.yml, comparison, gate); file work and the OS rules:
// js/main/radioSd.js and js/main/radioSdPlatform.js in the main process, which check the folder
// again on every call and refuse a write without a verified backup of the same card.

function radioWizardSdText(code, params) {
    return radioWizardPlainMessage('auxiliaryRadioWizardSdCode_' + code, params)
        || radioWizardPlainMessage('auxiliaryRadioWizardSdCodeUnknown', [code]);
}

// Joins for display only, with the separator the folder already uses (no path module here).
function radioWizardSdJoin(root, ...parts) {
    const sep = String(root).includes('\\') ? '\\' : '/';
    return String(root).replace(/[\\/]+$/, '') + sep + parts.join(sep);
}

// The card in this folder as it is now; never throws.
async function inspectRadioWizardCard(root) {
    let info;
    try {
        info = await window.electronAPI.radioSdInspect(root);
    } catch (err) {
        console.error(err);
        info = { ok: false, code: 'FAILED', root: root };
    }
    return info;
}

function radioWizardCardProblem(info) {
    return radioWizardSdText(info.code) + (info.suggestion ? ' ' + radioWizardPlainMessage('auxiliaryRadioWizardSdSuggestion', [info.suggestion]) : '');
}

// First step of everything with the radio: connect it. Cards are looked for while the dialog is open; "Next"
// needs one that fits (cardChoice() in js/radioWizardCard.js). templateId: only radios of that template,
// null: every radio with one. Returns the folder of the card, null = cancelled.
async function askRadioWizardCard(title, templateId) {
    let folder = store.get(RADIO_WIZARD_SD_STORE_KEY, null);
    folder = typeof folder === 'string' && folder ? folder : null;
    let byHand = false;
    let selected = null;
    let seen = { found: [], folder: null };
    let choice = null;
    let drawn = null;
    let handle = null;

    const $body = $('<div>');
    const $status = $('<p class="modal__text">').appendTo($body);
    const $card = $('<select>').attr('aria-label', title).appendTo($body).hide();
    const $folder = $('<a href="#" class="radio-wizard-dialog__folder">').text(radioWizardPlainMessage('auxiliaryRadioWizardSdSelect')).appendTo($body).hide();
    const label = function (card) {
        return (card.board || '?') + ' (' + card.root + ')';
    };
    const draw = function () {
        choice = cardChoice({ ...seen, byHand: byHand, selected: selected, templateId: templateId });
        // Only what changed, so an open selection stays open
        const state = JSON.stringify([choice, seen.folder && seen.folder.text]);
        if (state === drawn) {
            return;
        }
        drawn = state;
        const card = choice.cards.find(function (c) { return c.root === choice.root; });
        let text = radioWizardPlainMessage('auxiliaryRadioWizardCardNone');
        if (choice.problem) {
            text = seen.folder.text;
        } else if (card) {
            const other = templateId ? 'auxiliaryRadioWizardCardOther' : 'auxiliaryRadioWizardCardOtherUnknown';
            text = radioWizardPlainMessage(card.usable ? 'auxiliaryRadioWizardCardFound' : other, [label(card)]);
        } else if (choice.cards.length > 0) {
            text = radioWizardPlainMessage('auxiliaryRadioWizardCardSeveral');
        }
        $status.text(text);
        $card.empty().toggle(choice.cards.length > 1);
        if (!card) {
            $card.append($('<option>').val('').text('-'));
        }
        choice.cards.forEach(function (c) {
            $card.append($('<option>').val(c.root).text(label(c)).prop('disabled', !c.usable));
        });
        $card.val(choice.root || '');
        $folder.toggle(choice.cards.length === 0);
        handle.enable('next', choice.usable);
    };
    const watch = {};
    const answer = await radioWizardAsk({
        title: title,
        intro: radioWizardPlainMessage('auxiliaryRadioWizardConnect'),
        body: $body,
        buttons: radioWizardCancelOr('auxiliaryRadioWizardNext', 'next'),
        onClose: function () { watch.cards.stop(); },
    }, function (opened) {
        handle = opened;
        draw();
        watch.cards = watchCards({
            look: async function () {
                const looked = folder;
                const found = await window.electronAPI.radioSdCandidates();
                const info = looked ? await inspectRadioWizardCard(looked) : null;
                return {
                    found: Array.isArray(found) ? found : [],
                    folder: info && {
                        root: info.root || looked, board: info.ok ? parseRadioYaml(info.radioYml).board : null, code: info.ok ? null : info.code,
                        text: info.ok ? '' : radioWizardCardProblem(info),
                    },
                };
            },
            show: function (result) {
                seen = result;
                draw();
            },
        });
        $card.on('change', function () {
            selected = $(this).val() || null;
            draw();
        });
        $folder.on('click', function (e) {
            e.preventDefault();
            dialog.showOpenDialog({
                title: radioWizardPlainMessage('auxiliaryRadioWizardSdSelect'),
                properties: ['openDirectory'],
            }).then(function (result) {
                if (handle === radioWizardTabDialog && !result.canceled && result.filePaths && result.filePaths.length > 0) {
                    folder = result.filePaths[0];
                    byHand = true;
                    selected = null;
                    watch.cards.again();
                }
            }).catch(function (err) { radioWizardFailed(err, radioWizardPlainMessage('auxiliaryRadioWizardSdSelect')); });
        });
    });
    if (answer !== 'next' || !choice.usable) {
        return null;
    }
    store.set(RADIO_WIZARD_SD_STORE_KEY, choice.root);
    return choice.root;
}

// The model for this card and whether it may be written; null once the tab is left.
function radioWizardCardPlan(info) {
    // An Ethos row has no model to write (radioWizardEthosShown())
    const computed = radioWizardShown && !radioWizardEthosShown() ? radioWizardCompute(info.ok ? info.modelFiles : []) : null;
    if (!computed) {
        return null;
    }
    const template = TEMPLATES[radioWizardTemplateId()];
    const radio = info.ok ? parseRadioYaml(info.radioYml) : null;
    // The file is made for the board of the chosen row (radioWizardModelInput()); it goes to no other one
    const modelBoards = modelRadioBoards(template, modelBoard(template, radioModelBoard(radioWizardState.transmitter)));
    const compare = radio ? compareRadioWithTemplate(template, radio, {
        usedSwitches: computed.usedSwitches, latchSwitches: latchingSwitches(computed.view), modelBoards: modelBoards,
    }) : null;
    return {
        ...sdWritePlan({ sd: info, compare: compare, edgetx: computed.edgetx }),
        compare: compare, radio: radio, computed: computed, yaml: computed.edgetx.yaml, outdated: computed.outdated,
        placement: computed.edgetx.path ? modelPlacement(EDGETX_BOARDS[template.edgetxBoard].storage, computed.edgetx.path) : null,
    };
}

function radioWizardSdMismatchText(compare) {
    const list = compare.mismatches.filter(function (m) { return m.used; }).map(function (m) {
        return radioWizardPlainMessage('auxiliaryRadioWizardSdMismatchItem', [m.sw, m.actual || '-', m.expected]);
    });
    return list.length > 0
        ? radioWizardPlainMessage('auxiliaryRadioWizardSdMismatchConfirm', [list.join(', ')])
        : radioWizardPlainMessage('auxiliaryRadioWizardSdSwitchesUnknownConfirm');
}

// "Apply Settings to Radio": connect -> confirmation (target, backup folder, list file, differences) ->
// backup and write with read-back (runCardWrite() in js/radioWizardCard.js) -> how to select the model.
async function applyRadioWizardToRadio(title) {
    if (radioWizardEthosShown()) {
        await applyEthosRadioWizardToRadio(title);
        return;
    }
    const root = await askRadioWizardCard(title, radioWizardTemplateId());
    if (!root) {
        return;
    }
    const backupRoot = await window.electronAPI.getBackupDir();
    let progress = null;
    const result = await runCardWrite({
        inspect: function () { return inspectRadioWizardCard(root); },
        plan: radioWizardCardPlan,
        confirm: function (plan, info) {
            return radioWizardAsk(radioWizardCardConfirmation(title, plan, info, backupRoot));
        },
        backup: async function (info) {
            progress = radioWizardProgress(title, radioWizardPlainMessage('auxiliaryRadioWizardSdBusy'));
            GUI.log(radioWizardPlainMessage('auxiliaryRadioWizardSdBackupStart', [info.root]));
            const backup = await radioWizardCardCall('radioSdBackup', info.root, { board: parseRadioYaml(info.radioYml).board, expectedRadioHash: info.radioHash });
            if (backup.ok) {
                GUI.log(radioWizardPlainMessage('auxiliaryRadioWizardSdBackupDone', [backup.files, backup.dir]));
            }
            return backup;
        },
        write: function (info, plan, backup) {
            return radioWizardCardCall('radioSdWriteModel', info.root, {
                rel: plan.target, text: plan.yaml, expectedRadioHash: info.radioHash, backupDir: backup.dir,
            });
        },
    });
    if (progress) {
        progress.close();
    }
    await finishRadioWizardCardWrite(title, result);
}

// ---- Ethos radio: simulator, the radio's drive, one model ---------------------------------------------------------
// Pure rules: js/radioSetup/ethosModel.js (model, sweep, judgement), js/radioSetup/ethosBoards.js (targets, pinned
// simulator assets). In the main process js/main/ethosSim.js downloads, checks and runs the simulator in a process of
// its own and keeps only a model file that passed; js/main/ethosStorage.js backs up the radio's models and writes that
// file under a free model number, never over an existing one.

const RADIO_WIZARD_ETHOS_STORE_KEY = 'radio_wizard_ethos_path';
const RADIO_WIZARD_ETHOS_PROBLEMS_SHOWN = 10;

function radioWizardEthosText(code) {
    return radioWizardPlainMessage('auxiliaryRadioWizardEthosCode_' + code) || radioWizardSdText(code);
}

async function radioWizardEthosCall(name, ...args) {
    try {
        return await window.electronAPI[name](...args);
    } catch (err) {
        return { ok: false, code: 'FAILED', message: String(err) };
    }
}

// The Ethos model of the assignment shown, made for target (null: the row's default); null when it cannot go to the radio
function radioWizardEthosNow(target) {
    const computed = radioWizardShown && radioWizardEthosShown() ? radioWizardCompute() : null;
    if (!computed || !computed.ethos || !computed.ethos.ok) {
        return null;
    }
    const ethos = !target || target === computed.ethos.target ? computed.ethos
        : radioWizardEthosModel(computed.view, computed.edgetx, computed.ethos.modelName, target);
    return ethos.ok ? { computed: computed, ethos: ethos } : null;
}

// The target whose simulator makes the model: the row's only target with a checked simulator, or the one the pilot
// picks (a model file is made for exactly one target, ethosRowTargets()). null = none or cancelled.
async function askRadioWizardEthosTarget(title) {
    const targets = ethosRowTargets(radioWizardState.transmitter);
    if (targets.usable.length === 0) {
        await radioWizardNotice(title, { error: radioWizardPlainMessage('auxiliaryRadioWizardEthosNoTarget', [targets.all.join(', ')]) });
        return null;
    }
    if (targets.usable.length === 1) {
        return targets.usable[0];
    }
    // As the model choice of the load dialog (loadRadioWizardFromRadio())
    const $select = $('<select>');
    targets.usable.forEach(function (name) {
        $select.append($('<option>').val(name).text(name));
    });
    const $body = $('<div>');
    $('<label>').append($('<span>').text(radioWizardPlainMessage('auxiliaryRadioWizardEthosRowRadio'))).append($select).appendTo($body);
    const answer = await radioWizardAsk({
        title: title,
        intro: radioWizardPlainMessage('auxiliaryRadioWizardEthosTargetAsk'),
        body: $body,
        buttons: radioWizardCancelOr('auxiliaryRadioWizardNext', 'next'),
    });
    return answer === 'next' && targets.usable.includes($select.val()) ? $select.val() : null;
}

// The simulator of the target on this computer: downloaded on Yes when it is not (source and size asked first).
async function readyRadioWizardEthosSimulator(title, target) {
    const status = await radioWizardEthosCall('ethosSimStatus', target);
    if (!status.ok) {
        await radioWizardNotice(title, { error: radioWizardEthosText(status.code) });
        return false;
    }
    if (status.cached) {
        return true;
    }
    const answer = await radioWizardAsk({
        title: title,
        intro: radioWizardPlainMessage('auxiliaryRadioWizardEthosDownloadAsk', [target, status.release]),
        rows: [
            [radioWizardPlainMessage('auxiliaryRadioWizardEthosRowSource'), status.url, 'path'],
            [radioWizardPlainMessage('auxiliaryRadioWizardEthosRowSize'), radioWizardPlainMessage('auxiliaryRadioWizardEthosSizeMb', [(status.bytes / 1048576).toFixed(1)])],
        ],
        buttons: radioWizardCancelOr('auxiliaryRadioWizardEthosDownload'),
    });
    if (answer !== true || !radioWizardShown) {
        return false;
    }
    const progress = radioWizardProgress(title, radioWizardPlainMessage('auxiliaryRadioWizardEthosDownloading', [target]));
    const result = await radioWizardEthosCall('ethosSimDownload', target);
    progress.close();
    if (!result.ok) {
        if (result.message) {
            console.error(result.message);
        }
        await radioWizardNotice(title, { error: radioWizardEthosText(result.code) });
        return false;
    }
    GUI.log(radioWizardPlainMessage('auxiliaryRadioWizardEthosDownloaded', [target, result.dir]));
    return radioWizardShown;
}

// The radio's drive in USB storage mode, chosen by the pilot; null = cancelled
async function askRadioWizardEthosFolder(title) {
    const go = await radioWizardAsk({
        title: title,
        intro: radioWizardPlainMessage('auxiliaryRadioWizardEthosConnect'),
        buttons: radioWizardCancelOr('auxiliaryRadioWizardEthosSelect'),
    });
    if (go !== true || !radioWizardShown) {
        return null;
    }
    const last = store.get(RADIO_WIZARD_ETHOS_STORE_KEY, null);
    const result = await dialog.showOpenDialog({
        title: radioWizardPlainMessage('auxiliaryRadioWizardEthosSelect'),
        properties: ['openDirectory'],
        ...(typeof last === 'string' && last ? { defaultPath: last } : {}),
    });
    if (!radioWizardShown || !result || result.canceled || !result.filePaths || result.filePaths.length === 0) {
        return null;
    }
    return result.filePaths[0];
}

function radioWizardEthosProblems(problems) {
    const texts = (problems || []).map(function (p) {
        return radioWizardPlainMessage('auxiliaryRadioWizardEthosProblem_' + p.code, p.params) || p.text;
    });
    const shown = texts.slice(0, RADIO_WIZARD_ETHOS_PROBLEMS_SHOWN);
    if (texts.length > shown.length) {
        shown.push(radioWizardPlainMessage('auxiliaryRadioWizardEthosProblemsMore', [texts.length - shown.length]));
    }
    return shown;
}

// "Apply Settings to Radio" for an Ethos row: target -> simulator (download on Yes) -> the radio's drive -> model made
// and checked in the simulator (every switch position against the ranges this wizard sets on the FC) -> confirmation
// (with the warning when the FC stores other ranges) -> backup of the radio's models and the write of the checked file
// under a free model number, one operation in the main process -> how to select it. Any failure on the way writes
// nothing.
async function applyEthosRadioWizardToRadio(title) {
    if (typeof window.electronAPI.ethosMakeModel !== 'function' || !radioWizardEthosNow(null)) {
        return;
    }
    const target = await askRadioWizardEthosTarget(title);
    if (!target || !radioWizardShown || !(await readyRadioWizardEthosSimulator(title, target))) {
        return;
    }
    const root = await askRadioWizardEthosFolder(title);
    if (!root) {
        return;
    }
    const info = await radioWizardEthosCall('ethosRadioInspect', root);
    if (!info.ok) {
        await radioWizardNotice(title, { error: radioWizardEthosText(info.code) });
        return;
    }
    store.set(RADIO_WIZARD_ETHOS_STORE_KEY, info.root);
    const file = nextEthosModelFile(info.models);
    if (!file) {
        await radioWizardNotice(title, { error: radioWizardPlainMessage('auxiliaryRadioWizardEthosNoFreeModel') });
        return;
    }
    const now = radioWizardEthosNow(target);
    if (!now) {
        return;
    }
    const { computed, ethos } = now;
    const checking = radioWizardProgress(title, radioWizardPlainMessage('auxiliaryRadioWizardEthosChecking', [target]));
    const made = await radioWizardEthosCall('ethosMakeModel', {
        target: target, file: file, patch: ethos.patch, channels: ethos.channels, ranges: computed.view.ranges,
    });
    checking.close();
    if (!made.ok) {
        if (made.message) {
            console.error(made.message);
        }
        await radioWizardNotice(title, { error: radioWizardEthosText(made.code), notes: radioWizardEthosProblems(made.problems) });
        return;
    }
    if (!radioWizardShown) {
        return;
    }
    const backupRoot = await window.electronAPI.getBackupDir();
    const answer = await radioWizardAsk({
        title: title,
        intro: radioWizardPlainMessage('auxiliaryRadioWizardEthosConfirm'),
        rows: [
            [radioWizardPlainMessage('auxiliaryRadioWizardEthosRowRadio'), target + ', Ethos ' + ETHOS_MIN_FIRMWARE + '+'],
            [radioWizardPlainMessage('auxiliaryRadioWizardSdRowTarget'), radioWizardSdJoin(info.root, info.modelsName, file), 'path'],
            [radioWizardPlainMessage('auxiliaryRadioWizardSdRowBackup'), radioWizardSdJoin(backupRoot, 'radio-sd-…-ethos-' + target.toLowerCase()), 'path'],
            [radioWizardPlainMessage('auxiliaryRadioWizardEthosRowCheck'), radioWizardPlainMessage('auxiliaryRadioWizardEthosChecked', [made.steps])],
        ],
        notes: [radioWizardPlainMessage('auxiliaryRadioWizardEthosNoOverwrite'), radioWizardPlainMessage('auxiliaryRadioWizardEthos')],
        // As the SD card's confirmation (radioWizardCardConfirmation()): the check compares with the ranges of this
        // wizard, so a FC that stores other ranges is said, and the button says so too
        warning: computed.outdated ? radioWizardPlainMessage('auxiliaryRadioWizardStoredOutdated') : '',
        findings: radioWizardFindingTexts(computed.radioFindings, false),
        buttons: radioWizardCancelOr(computed.outdated ? 'auxiliaryRadioWizardSdWriteAnyway' : 'auxiliaryRadioWizardSdBackupAndWrite'),
    });
    if (answer !== true || !radioWizardShown) {
        return;
    }
    // Changed while the dialog was open: not the model that was checked
    const again = radioWizardEthosNow(target);
    if (!again || JSON.stringify(again.ethos.patch) !== JSON.stringify(ethos.patch)) {
        await radioWizardNotice(title, { error: radioWizardPlainMessage('auxiliaryRadioWizardControlStale') });
        return;
    }
    const busy = radioWizardProgress(title, radioWizardPlainMessage('auxiliaryRadioWizardEthosBusy'));
    GUI.log(radioWizardPlainMessage('auxiliaryRadioWizardEthosBackupStart', [info.root]));
    // Backup and write in one operation of the main process (js/main/ethosSim.js writeCheckedModel())
    const write = await radioWizardEthosCall('ethosRadioWrite', info.root, {
        token: made.token, target: target, file: file, expectedIdentity: info.identity,
    });
    busy.close();
    if (write.backupDir && write.backupFiles) {
        GUI.log(radioWizardPlainMessage('auxiliaryRadioWizardEthosBackupDone', [write.backupFiles, write.backupDir]));
    }
    if (!write.ok) {
        if (write.message) {
            console.error(write.message);
        }
        await radioWizardNotice(title, {
            error: !write.backupDir ? radioWizardPlainMessage('auxiliaryRadioWizardSdBackupFailed', [radioWizardEthosText(write.code)])
                : radioWizardPlainMessage('auxiliaryRadioWizardSdWriteFailed', [radioWizardEthosText(write.code), write.backupDir]),
        });
        return;
    }
    GUI.log(radioWizardPlainMessage('auxiliaryRadioWizardSdWrittenLog', [write.path, write.backupDir]));
    await radioWizardNotice(title, {
        intro: radioWizardPlainMessage('auxiliaryRadioWizardSdWrittenTitle'),
        rows: [
            [radioWizardPlainMessage('auxiliaryRadioWizardSdRowTarget'), write.path, 'path'],
            [radioWizardPlainMessage('auxiliaryRadioWizardSdRowBackup'), write.backupDir, 'path'],
        ],
        notes: [
            radioWizardPlainMessage('auxiliaryRadioWizardEthosWrittenSelect', [ethos.patch.name]),
            radioWizardPlainMessage('auxiliaryRadioWizardEthosCheckBeforeFlight'),
        ],
    });
}

async function radioWizardCardCall(name, root, options) {
    try {
        return await window.electronAPI[name](root, options);
    } catch (err) {
        return { ok: false, code: 'FAILED', message: String(err) };
    }
}

function radioWizardCardConfirmation(title, plan, info, backupRoot) {
    const { radio, compare, computed, placement, needsConfirm, outdated } = plan;
    // The radio stands in the rows, differences of used switches in the warning
    const others = compare.findings.filter(function (f) { return f.level === 'info' && f.code !== 'BOARD_OK'; });
    return {
        title: title,
        intro: radioWizardPlainMessage('auxiliaryRadioWizardSdConfirm'),
        rows: [
            [radioWizardPlainMessage('auxiliaryRadioWizardSdRowRadio'), radio.board + ', EdgeTX ' + (radio.semver || '?')],
            [radioWizardPlainMessage('auxiliaryRadioWizardSdRowTarget'), radioWizardSdJoin(info.root, ...plan.target.split('/')), 'path'],
            [radioWizardPlainMessage('auxiliaryRadioWizardSdRowBackup'), radioWizardSdJoin(backupRoot, 'radio-sd-…-' + String(radio.board).toLowerCase()), 'path'],
            [radioWizardPlainMessage('auxiliaryRadioWizardSdRowList'), radioWizardPlainMessage(placement.storage === 'slots'
                ? 'auxiliaryRadioWizardSdListSlots' : 'auxiliaryRadioWizardSdListColour')],
        ],
        notes: [radioWizardPlainMessage('auxiliaryRadioWizardSdConfirmNever')],
        warning: [
            outdated ? radioWizardPlainMessage('auxiliaryRadioWizardStoredOutdated') : '',
            needsConfirm ? radioWizardSdMismatchText(compare) : '',
        ].filter(Boolean).join(' '),
        findings: radioWizardFindingTexts(computed.radioFindings.concat(others), false),
        buttons: radioWizardCancelOr(needsConfirm || outdated ? 'auxiliaryRadioWizardSdWriteAnyway' : 'auxiliaryRadioWizardSdBackupAndWrite'),
    };
}

// Why this card gets no model (sdWritePlan): what the card or the model itself says, else the reason
function radioWizardCardLockText(plan, info) {
    if (!info.ok) {
        return radioWizardCardProblem(info);
    }
    const errors = radioWizardFindingTexts((plan.compare ? plan.compare.findings : []).concat(plan.computed.radioFindings), true);
    // The same radio with other switches fitted has a row of its own (radios.js variantOf)
    const fits = plan.compare && plan.compare.blocked && plan.compare.mismatches.length > 0 ? templateForCard(plan.radio) : null;
    if (fits && fits !== radioWizardTemplateId()
        && !compareRadioWithTemplate(TEMPLATES[fits], plan.radio, { usedSwitches: plan.computed.usedSwitches }).blocked) {
        errors.push(radioWizardPlainMessage('auxiliaryRadioWizardSdOtherRow', [radioForBoard(plan.radio.board, fits).label]));
    }
    return (errors.length > 0 ? errors : plan.reasons.map(function (reason) { return radioWizardSdText(reason); })).join(' ');
}

async function finishRadioWizardCardWrite(title, { status, plan, info, backup, write }) {
    if (status === 'cancelled' || (status === 'locked' && !plan)) {
        return;
    }
    if (status !== 'written') {
        const failed = status === 'backupFailed' ? backup : write;
        const errors = {
            locked: function () { return radioWizardCardLockText(plan, info); },
            changed: function () { return radioWizardPlainMessage('auxiliaryRadioWizardSdChanged'); },
            backupFailed: function () { return radioWizardPlainMessage('auxiliaryRadioWizardSdBackupFailed', [radioWizardSdText(backup.code)]); },
            writeFailed: function () { return radioWizardPlainMessage('auxiliaryRadioWizardSdWriteFailed', [radioWizardSdText(write.code), backup.dir]); },
        };
        if (failed && failed.message) {
            console.error(failed.message);
        }
        radioWizardNotice(title, { error: errors[status]() });
        return;
    }
    const { placement, computed } = plan;
    GUI.log(radioWizardPlainMessage('auxiliaryRadioWizardSdWrittenLog', [write.path, backup.dir]));
    const buttons = [{ label: radioWizardPlainMessage('auxiliaryRadioWizardDialogOk'), value: null, main: !info.ejectable }];
    if (info.ejectable) {
        buttons.push({ label: radioWizardPlainMessage('auxiliaryRadioWizardSdEject'), value: 'eject', main: true });
    }
    const answer = await radioWizardNotice(title, {
        intro: radioWizardPlainMessage('auxiliaryRadioWizardSdWrittenTitle'),
        rows: [
            [radioWizardPlainMessage('auxiliaryRadioWizardSdRowTarget'), write.path, 'path'],
            [radioWizardPlainMessage('auxiliaryRadioWizardSdRowBackup'), backup.dir, 'path'],
        ],
        notes: [
            placement.storage === 'slots'
                ? radioWizardPlainMessage('auxiliaryRadioWizardSdSelectSlot', [placement.position, placement.file, computed.edgetx.modelName])
                : radioWizardPlainMessage('auxiliaryRadioWizardSdSelectList', [placement.file, computed.edgetx.modelName]),
            radioWizardPlainMessage('auxiliaryRadioWizardSdModuleNote'),
        ].concat(info.ejectable ? [] : [radioWizardPlainMessage('auxiliaryRadioWizardSdEjectManual')]),
        warning: radioWizardPlainMessage('auxiliaryRadioWizardSdResetFlight'),
        buttons: buttons,
    });
    if (answer === 'eject') {
        await ejectRadioWizardSd(title, info.root);
    }
}

async function ejectRadioWizardSd(title, root) {
    const result = await radioWizardCardCall('radioSdEject', root);
    if (!result.ok) {
        radioWizardNotice(title, { error: radioWizardSdText(result.code) + (result.message ? ' (' + result.message + ')' : '') });
        return;
    }
    const text = radioWizardPlainMessage(result.poweredOff === false ? 'auxiliaryRadioWizardSdUnmounted' : 'auxiliaryRadioWizardSdEjected', [root]);
    GUI.log(text);
    radioWizardNotice(title, { intro: text });
}

// How the FC combines the ranges of a mode, for planApply() and a model loaded from the radio
function loadRadioWizardRangeLogic() {
    const fc = FC.CONFIG;
    mspHelper.getSetting('mode_range_logic_operator').then(function (result) {
        if (fc !== FC.CONFIG) {
            return;
        }
        radioWizardRangeLogic = result?.setting?.table?.values?.[result.value] || null;
        renderRadioWizard();
    }).catch(radioWizardFailed);
}

// Whether INAV can arm from the throttle alone: then the button chain of a preset gets no stick commands.
// Only read; a setting the FC does not have, or no answer, leaves it not read.
function loadRadioWizardArming() {
    const fc = FC.CONFIG;
    Promise.all(['platform_type', 'motorstop_on_low', 'fixed_wing_auto_arm'].map(function (name) {
        return mspHelper.getSetting(name);
    })).then(function (results) {
        if (fc !== FC.CONFIG) {
            return;
        }
        const [platform, motorStop, autoArm] = results;
        radioWizardArming = armingOf({
            platform: platform?.setting?.table?.values?.[platform.value] ?? null,
            motorStop: motorStop ? motorStop.value : null,
            autoArm: autoArm ? autoArm.value : null,
        });
        renderRadioWizard();
    }).catch(radioWizardFailed);
}

// The FC's adjustment ranges, for the in-flight tuning of a preset; only read. Taken only when all of them came.
function readRadioWizardAdjustments() {
    return new Promise(function (resolve) {
        MSP.send_message(MSPCodes.MSP_ADJUSTMENT_RANGES, false, false, function (response) {
            const list = mspAccepted(response) ? FC.ADJUSTMENT_RANGES : null;
            resolve(Array.isArray(list) && list.length === MAX_ADJUSTMENT_RANGES ? list.map(function (r) { return { ...r, range: { ...r.range } }; }) : null);
        });
    });
}

function loadRadioWizardAdjustments() {
    const fc = FC.CONFIG;
    readRadioWizardAdjustments().then(function (list) {
        if (fc !== FC.CONFIG) {
            return;
        }
        radioWizardAdjustments = list;
        renderRadioWizard();
    }).catch(radioWizardFailed);
}

// The channel the receiver's RSSI is on, for radioWizardReservedChannels(); only read
function loadRadioWizardRssiChannel() {
    const fc = FC.CONFIG;
    mspHelper.loadMiscV2(function (response) {
        if (fc !== FC.CONFIG || !mspAccepted(response)) {
            return;
        }
        radioWizardRssiChannel = FC.MISC.rssi_channel;
        renderRadioWizard();
    });
}

// Settings with an RC channel, counted from 1 (settings.yaml; navigation_fixedwing.c, gimbal_serial.c): Auto Speed on a stick
// (the throttle by default) and gimbal channel 0 use none here
const CHANNEL_SETTINGS = ['fw_auto_speed_channel', 'gimbal_pan_channel', 'gimbal_tilt_channel', 'gimbal_roll_channel'];

// For radioWizardReservedChannels(); only read. A setting this firmware does not have (getSetting() gives null) uses none
function loadRadioWizardSettingChannels() {
    const fc = FC.CONFIG;
    Promise.all(CHANNEL_SETTINGS.map(function (name) { return mspHelper.getSetting(name); })).then(function (results) {
        if (fc !== FC.CONFIG) {
            return;
        }
        radioWizardSettingChannels = results.map(function (result, i) { return { name: CHANNEL_SETTINGS[i], channel: result ? result.value : 0 }; })
            .filter(function (setting) { return setting.channel >= FIRST_AUX_CHANNEL; });
        renderRadioWizard();
    }).catch(radioWizardFailed);
}

// The FC's OSD layouts 0 to ALT 3 (MSP2_INAV_OSD_LAYOUTS, fc_msp.c:4851-4877); only read. OSD_NONE when the FC answers
// with an error (firmware without OSD), null when an answer is missing or short.
async function readRadioWizardOsdLayouts() {
    const answer = function (response) {
        return response && !response.unsupported ? response.data : null;
    };
    const first = await MSP.promise(MSPCodes.MSP2_INAV_OSD_LAYOUTS);
    if (first && first.unsupported) {
        return OSD_NONE;
    }
    const counts = decodeOsdLayoutCounts(answer(first));
    if (!counts) {
        return null;
    }
    const layouts = [];
    for (let layout = 0; layout < Math.min(counts.layoutCount, OSD_SCREENS.length + 1); layout++) {
        const words = decodeOsdLayout(answer(await MSP.promise(MSPCodes.MSP2_INAV_OSD_LAYOUTS, [layout])), counts.itemCount);
        if (!words) {
            return null;
        }
        layouts.push(words);
    }
    return { layoutCount: counts.layoutCount, itemCount: counts.itemCount, layouts: layouts };
}

function loadRadioWizardOsd() {
    const fc = FC.CONFIG;
    readRadioWizardOsdLayouts().catch(function (err) {
        radioWizardFailed(err);
        return null;
    }).then(function (current) {
        if (fc !== FC.CONFIG) {
            return;
        }
        radioWizardOsd = current;
        renderRadioWizard();
    }).catch(radioWizardFailed);
}

// The OSD layouts ALT 1-3, after the adjustment ranges (js/radioWizardApply.js writeOsdLayouts())
function writeRadioWizardOsd(plan, written, planned) {
    return writeOsdLayouts({
        read: readRadioWizardOsdLayouts,
        replan: function (current) { return radioWizardOsdPlan(plan, written, current); },
        planned: planned,
        send: function (write) { return MSP.promise(MSPCodes.MSP2_INAV_OSD_SET_LAYOUT_ITEM, encodeLayoutItem(write.layout, write.item, write.word)); },
        save: function () { return MSP.promise(MSPCodes.MSP_EEPROM_WRITE).then(mspAccepted); },
    }).then(function (result) {
        // What the FC holds now, also after a write that went wrong
        loadRadioWizardOsd();
        return result;
    });
}

// "Load Model from Radio": connect -> choose a model, see what it gives -> Load. The model says which
// switch moves which channel, the FC's stored ranges which mode that is (js/radioWizardLoad.js). Changes
// only the wizard; nothing goes to the FC or the card.
async function loadRadioWizardFromRadio(title) {
    if (radioWizardEthosShown()) {
        return;
    }
    const root = await askRadioWizardCard(title, null);
    if (!root) {
        return;
    }
    const info = await inspectRadioWizardCard(root);
    const card = { expectedRadioHash: info.radioHash };
    const list = info.ok ? await radioWizardCardCall('radioSdModels', root, card) : info;
    if (!list.ok || list.models.length === 0) {
        radioWizardNotice(title, { error: list.ok ? radioWizardPlainMessage('auxiliaryRadioLoadNoModels') : radioWizardCardProblem(list) });
        return;
    }
    if (!radioWizardShown) {
        return;
    }
    const opened = editKey(radioWizardAssignment());
    const board = parseRadioYaml(info.radioYml).board;
    let chosen = { file: '', text: null, code: null };
    let result = null;
    let drawn = null;

    const $body = $('<div>');
    $('<p class="modal__text note note_spacer">').text(radioWizardPlainMessage('auxiliaryRadioLoadWarning')).appendTo($body);
    $('<p class="modal__text">').text(radioWizardPlainMessage('auxiliaryRadioLoadFc', [FC.CONFIG.name || FC.CONFIG.target || FC.CONFIG.boardIdentifier])).appendTo($body);
    const $model = $('<select>').append($('<option>').val('').text(radioWizardPlainMessage('auxiliaryRadioLoadChoose')));
    list.models.forEach(function (m) {
        $model.append($('<option>').val(m.file).text(m.name ? m.name + ' (' + m.file + ')' : m.file));
    });
    $('<label>').append($('<span>').text(radioWizardPlainMessage('auxiliaryRadioWizardModel'))).append($model).appendTo($body);
    const $preview = $('<div class="radio-wizard-dialog__preview">').appendTo($body);

    const answer = await radioWizardAsk({
        title: title,
        body: $body,
        width: 640,
        buttons: radioWizardCancelOr('auxiliaryRadioLoadLoad'),
    }, function (handle) {
        // Also with every render: what the FC still had to say may have come in
        const draw = function () {
            const input = chosen.text === null ? null : radioWizardLoadInput(chosen.text, info.radioYml);
            const key = JSON.stringify([input, chosen.code, radioWizardState.transmitter]);
            if (key === drawn) {
                return;
            }
            drawn = key;
            result = null;
            $preview.empty();
            if (chosen.code) {
                $('<p class="modal__text radio-wizard-dialog__error">').text(radioWizardSdText(chosen.code)).appendTo($preview);
            } else if (input) {
                try {
                    result = loadRadioModel(input);
                } catch (err) {
                    console.error(err);
                    result = { state: 'blocked', code: 'FAILED', detail: '', reason: null };
                }
                showRadioWizardLoadPreview($preview, result, board);
            }
            handle.enable(true, result !== null && result.state === 'done');
        };
        radioWizardLoadRefresh = draw;
        $model.on('change', async function () {
            const mine = { file: $(this).val(), text: null, code: null };
            chosen = mine;
            draw();
            if (mine.file) {
                const read = await radioWizardCardCall('radioSdReadModel', root, { ...card, file: mine.file });
                Object.assign(mine, read.ok ? { text: read.text } : { code: read.code });
            }
            if (chosen === mine && radioWizardLoadRefresh === draw) {
                draw();
            }
        });
        draw();
    });
    radioWizardLoadRefresh = null;
    if (!answer || !radioWizardShown || !result || result.state !== 'done') {
        return;
    }
    // The setup is still the one the preview was shown against
    // A Custom model of the radio of the pilot's own shown stays on it (it is no row of the dropdown's list)
    const own = isCustomRadio(radioWizardState.transmitter) && result.templateId === radioWizardState.transmitter;
    const next = editKey(radioWizardAssignment()) === opened ? (own ? applyLoadedCustom : applyLoaded)(radioWizardAssignment(), result, board) : null;
    if (next) {
        setRadioWizardAssignment(next);
        await radioWizardArmNotice([]);
    } else {
        radioWizardNotice(title, { error: radioWizardPlainMessage('auxiliaryRadioWizardControlStale') });
    }
}

function radioWizardLoadInput(modelText, radioText) {
    return {
        modelText: modelText, radioText: radioText,
        fc: {
            ranges: radioWizardStoredRanges, rcmap: rcMapToString(FC.RC_MAP), rangeLogic: radioWizardRangeLogic,
            conditions: glider.loading ? null : glider.conditions,
        },
        linkChannels: radioWizardLink.id,
        servoChannels: radioWizardKnobServoChannels,
        reservedChannels: radioWizardReservedChannels(),
        // The radio of the pilot's own shown first, when the card is of its board (it has no presets, loadRadioModel())
        templateId: isCustomRadio(radioWizardState.transmitter) ? radioWizardState.transmitter : null,
        // The core proposal of the Custom model for this FC's platform, as the wizard shows it
        profileOf: radioWizardProfile,
        // The presets as they are first, then with the switch changes the pilot has on them now and in his saved preset
        // models of that template, so a changed preset loads as one (js/radioWizardLoad.js); each also as for the
        // other settings of launch mode and servo trim (offeredVariants()): the radio may have been written before a change
        presets: function (templateId) {
            const offered = radioWizardOfferedIds();
            const candidates = function (preset, changes, knobs = {}) {
                return offeredVariants(offered).map(function (knownIds) { return {
                    preset: preset,
                    changes: changes,
                    // Without knobs: they are the pilot's own and decide nothing about a preset; except where ARM sits on one
                    wizard: function (id) {
                        const model = function (ids) {
                            return radioWizardPresetModel(preset, { ...radioWizardModelInput(id), knobs: knobs, existingFiles: [], changes: changes, knownIds: ids }).edgetx;
                        };
                        const edgetx = model(knownIds);
                        // the preview shows what the wizard shows afterwards: the preset for this FC
                        const { channels, chain } = knownIds === offered ? edgetx : model(offered);
                        return { transmitter: id, yaml: edgetx.yaml, ranges: edgetx.fcRanges, hasErrors: edgetx.hasErrors, channels: channels, chain: chain };
                    },
                }; });
            };
            const changed = [];
            const add = function (preset, changes, knobs) {
                const own = { preset: preset, changes: changes, knobs: armKnobs(TEMPLATES[templateId], knobs) };
                if (Object.keys(changes).length > 0 && !changed.some(function (c) { return JSON.stringify(c) === JSON.stringify(own); })) {
                    changed.push(own);
                }
            };
            PRESETS.forEach(function (preset) { add(preset, presetChangesOf(radioWizardAssignment(), templateId, preset), radioWizardKnobs[templateId]); });
            (radioWizardCustoms[templateId] || []).forEach(function (entry) { if (entry.preset) { add(entry.preset, entry.changes || {}, entry.knobs); } });
            return PRESETS.flatMap(function (preset) { return candidates(preset, {}); })
                .concat(changed.flatMap(function (c) { return candidates(c.preset, c.changes, c.knobs); }));
        },
    };
}

// What Load would put into the wizard and what it leaves out
function showRadioWizardLoadPreview($preview, result, board) {
    const reasonText = function (reason, detail) {
        return radioWizardPlainMessage('auxiliaryRadioCompareReason_' + reason, [String(detail)]);
    };
    const namesOf = function (ids) {
        return ids.map(radioWizardModeName).join(', ');
    };
    if (result.state !== 'done') {
        const detail = result.reason ? reasonText(result.reason, result.detail) : String(result.detail || '');
        $('<p class="modal__text radio-wizard-dialog__error">')
            .text(radioWizardPlainMessage('auxiliaryRadioLoadBlocked_' + result.code, [detail])).appendTo($preview);
        return;
    }
    const radio = radioForBoard(board, result.templateId);
    if (radio && radio.id !== radioWizardState.transmitter) {
        $('<p class="modal__text">').text(radioWizardPlainMessage('auxiliaryRadioLoadTransmitter', [radio.label])).appendTo($preview);
    }
    // What Load makes of it, and whether that loses changes of the card's transmitter that are not saved
    const before = radio ? { ...radioWizardAssignment(), transmitter: radio.id } : null;
    const next = before ? applyLoaded(before, result, board) : null;
    const unsaved = next !== null && lostChanges(before, next) !== null
        ? ' ' + radioWizardPlainMessage('auxiliaryRadioLoadCustomUnsaved') : '';
    if (wizardModelPreset(result.model)) {
        const presetName = i18n.getMessage('auxiliaryRadioWizardModel_' + result.model);
        const saved = next ? linkedPreset(next) : null;
        let text = radioWizardPlainMessage('auxiliaryRadioLoadPreset', [presetName]);
        if (saved) {
            text = radioWizardPlainMessage('auxiliaryRadioLoadPresetSaved', [saved.name, presetName]);
        } else if (result.name) {
            text = radioWizardPlainMessage('auxiliaryRadioLoadPresetNamed', [result.name, presetName]);
        }
        $('<p class="modal__text">').text(text + unsaved).appendTo($preview);
    } else {
        $('<p class="modal__text">').text(radioWizardPlainMessage(result.name ? 'auxiliaryRadioLoadCustom' : 'auxiliaryRadioLoadCustomNoName', [result.name])
            + unsaved).appendTo($preview);
    }
    const $table = $('<table class="radio-wizard-dialog__rows">').appendTo($preview);
    [...new Set(result.taken.map(function (cell) { return cell.sw; }))].forEach(function (sw) {
        const cells = result.taken.filter(function (cell) { return cell.sw === sw; }).map(function (cell) {
            if (cell.pos === null) {
                return cell.label;
            }
            return cell.label + ' ' + (cell.ids.length > 0 ? cell.ids.map(radioWizardModeName).join(' + ') : ACRO);
        });
        $('<tr>').append($('<th>').text(sw)).append($('<td class="radio-wizard-dialog__path">').text(cells.join(', '))).appendTo($table);
    });
    if (result.skipped.length > 0) {
        $('<p class="modal__text">').text(radioWizardPlainMessage('auxiliaryRadioLoadSkipped')).appendTo($preview);
        const $list = $('<ul>').appendTo($preview);
        result.skipped.forEach(function (entry) {
            const params = skippedParams(result.templateId, entry, namesOf, reasonText);
            const key = 'auxiliaryRadioLoadSkipped_' + skippedKey(entry.code, radioWizardLink.id);
            $('<li class="note note_spacer">').text(radioWizardPlainMessage(key, params)).appendTo($list);
        });
    }
}

// ---- Camber and Butterfly: the Servo Wizard's trigger logic conditions as mode boxes ---------------
// Logic without DOM: js/gliderTriggers.js. Two categories right after "Fixed Wing", cloned from the
// tab's own templates (same markup and classes as the modes): "Camber" with Speed, Neutral and
// Thermal on one channel, and "Air Brakes" with Butterfly (Spoilers and Land Assist have no
// function yet). They appear only where the store has lcRoles for this FC and the FC holds the
// expected form, and are written only with the tab's Save. The boxes carry the class glider-mode,
// which the tab's own mode handling skips (Save, the radio wizard's apply, the slider read-out),
// so they are never taken for real modes. Each box has exactly the one range of its role
// condition: Add Range stays disabled and there is no delete, because a role condition is never
// emptied (the Servo Wizard's mixer hangs on it); removing camber or butterfly is the Servo
// Wizard's job. The slider positions snap to the 25 us grid, the model keeps the FC's exact values
// (e.g. 1333) until a handle is moved, so opening and saving never rewrites an untouched threshold.
const GLIDER_READ_TIMEOUT_MS = 15000;
const GLIDER_WRITE_TIMEOUT_MS = 5000;
// The FC's own state of the role conditions, for the boxes' "active" look as with real modes
const GLIDER_STATUS_INTERVAL_MS = 250;
const glider = {
    shown: false,      // boxes belong to the DOM of the open tab
    busy: false,       // a save with logic conditions is running (module-wide, survives a tab change)
    loading: false,
    seq: 0,            // drops a read overtaken by a newer one or by leaving the tab
    roles: null,       // lcRoles from the store, null = no boxes at all
    conditions: null,  // the 64 slots as last read, null = not read
    read: null,        // readTriggers() of those
    model: null,       // { camber: { thermal, speed } | null, butterfly: { low, high } | null }
    channel: { camber: -1, butterfly: -1 },  // AUX index as in the mode rows' channel select
    sliders: {},       // noUiSlider elements by box (speed, neutral, thermal, butterfly)
    auxChannelCount: 0,
    rules: null,       // servo rules of both mixer profiles [{ used, input }] while there are no roles, null = not read
    flapsSeq: 0,       // drops a read of the servo rules overtaken by a newer one
};
const GLIDER_PIPS = { mode: 'values', values: [900, 1000, 1200, 1400, 1500, 1600, 1800, 2000, 2100], density: 4, stepped: true };

function initGliderTriggers(auxChannelCount) {
    glider.shown = true;
    glider.auxChannelCount = auxChannelCount;
    glider.loading = false;
    glider.conditions = null;
    glider.read = null;
    glider.model = null;
    glider.channel = { camber: -1, butterfly: -1 };   // those of the FC before
    glider.sliders = {};
    glider.roles = rolesFromBuild(readPerFc(store, SERVO_WIZARD_BUILDS_KEY, FC));
    glider.rules = null;
    if (!glider.roles) {
        loadGliderFlaps();
    }
    // Without roles there are no boxes; the radio wizard still needs the channels of the conditions.
    if (!glider.roles && !radioWizardState.enabled) {
        return;
    }
    if (glider.busy) {
        // a save from an earlier opening still runs; it reloads the boxes when it is done
        glider.loading = true;
        return;
    }
    loadGliderTriggers();
}

// All 64 slots as plain objects, or null (timeout, incomplete read, not connected)
function readGliderConditions() {
    if (!CONFIGURATOR.connectionValid) {
        return Promise.resolve(null);
    }
    const load = new Promise(function (resolve) {
        mspHelper.loadLogicConditions(function () { resolve(true); });
    });
    return withTimeout(load, GLIDER_READ_TIMEOUT_MS, false).then(function (ok) {
        const list = FC.LOGIC_CONDITIONS.get();
        // a slot that did not answer is missing from the list and would shift every index after it
        if (!ok || list.length !== MAX_LOGIC_CONDITIONS) {
            return null;
        }
        return list.map(function (c) {
            return {
                enabled: c.getEnabled() ? 1 : 0, activatorId: c.getActivatorId(), operation: c.getOperation(),
                operandAType: c.getOperandAType(), operandAValue: c.getOperandAValue(),
                operandBType: c.getOperandBType(), operandBValue: c.getOperandBValue(), flags: c.getFlags(),
            };
        });
    });
}

// Reads the FC and draws the boxes. Why a category is missing (not readable, role changed in the
// Programming tab) goes to the log line only, not into the tab.
function loadGliderTriggers() {
    const seq = ++glider.seq;
    glider.loading = true;
    glider.conditions = null;
    glider.read = null;
    glider.model = null;
    renderGliderTriggers();
    return readGliderConditions().then(function (conditions) {
        if (seq !== glider.seq || !glider.shown) {
            return;
        }
        glider.loading = false;
        glider.conditions = conditions;
        glider.read = conditions ? readTriggers(conditions, glider.roles) : null;
        if (!glider.read) {
            if (glider.roles) {
                GUI.log(gliderText('auxiliaryGliderReadFailed'));
            }
        } else {
            ['camber', 'butterfly'].forEach(function (trigger) {
                const r = glider.read[trigger];
                if (r && !r.ok) {
                    GUI.log(gliderText('auxiliaryGliderMismatch', [gliderLabel(trigger),
                        gliderText('auxiliaryGliderMismatch_' + r.code, [r.index === undefined ? '' : r.index])]));
                }
            });
        }
        const camber = glider.read && glider.read.camber && glider.read.camber.ok ? glider.read.camber : null;
        const butterfly = glider.read && glider.read.butterfly && glider.read.butterfly.ok ? glider.read.butterfly : null;
        glider.model = camber || butterfly ? {
            camber: camber ? { thermal: camber.thermal, speed: camber.speed } : null,
            butterfly: butterfly ? { low: butterfly.low, high: butterfly.high } : null,
        } : null;
        glider.channel = {
            camber: camber ? camber.channel - FIRST_AUX_CHANNEL : -1,
            butterfly: butterfly ? butterfly.channel - FIRST_AUX_CHANNEL : -1,
        };
        renderGliderTriggers();
        renderRadioWizard();
    }).catch(function (err) {
        radioWizardFailed(err);
        if (seq !== glider.seq || !glider.shown) {
            return;
        }
        // Not read, instead of being read for ever
        glider.loading = false;
        glider.conditions = null;
        glider.read = null;
        glider.model = null;
        renderGliderTriggers();
        renderRadioWizard();
    });
}

function gliderText(key, params) {
    return radioWizardPlainMessage(key, (params || []).map(String));
}

// Name of a trigger in the save dialog and the log
function gliderLabel(trigger) {
    return gliderText(trigger === 'camber' ? 'auxiliaryGliderCamber' : 'auxiliaryGliderButterfly');
}

// Where the categories go: right after the Fixed Wing section, i.e. before the next section that
// follows it; without Fixed Wing before the first section that comes after it in the tab's order;
// else at the end.
function gliderInsertAnchor($body) {
    const $fixedWing = $body.children('[id="section-Fixed Wing"]').first();
    if ($fixedWing.length) {
        return $fixedWing.nextAll('.modeSection').first();
    }
    const after = ['Multi-rotor', 'OSD Modes', 'FPV Camera Modes', 'VTOL', 'Beeper', 'Gimbal', 'Misc Modes'];
    for (const name of after) {
        const $section = $body.children('[id="section-' + name + '"]').first();
        if ($section.length) {
            return $section;
        }
    }
    return $();
}

function gliderSection(key) {
    const $section = $('#tab-auxiliary-templates .modeSection').clone();
    $section.attr('id', 'section-glider-' + key).addClass('glider-row');
    $section.find('.modeSectionName').text(gliderText('auxiliaryGliderCategory_' + key));
    return $section;
}

// A mode box from the tab's template; Add Range shown disabled (see the block comment)
function gliderBox(key) {
    const $mode = $('#tab-auxiliary-templates .mode').clone();
    $mode.attr('id', 'glider-mode-' + key).addClass('glider-row glider-mode').attr('data-glider', key);
    $mode.find('.name').text(gliderText('auxiliaryGliderMode_' + key));
    $mode.find('a.addRange').addClass('disabled').attr('aria-disabled', 'true').on('click', function (e) {
        e.preventDefault();
    });
    return $mode;
}

// The range line from the tab's template (channel select, Min/Max, slider with scale and marker),
// without the delete link
function gliderRange($mode, auxIndex) {
    const $range = $('#tab-auxiliary-templates .range').clone();
    $range.find('.delete').remove();
    const $channel = $range.find('.channel');
    if (auxIndex >= 0 && $channel.find('option[value="' + auxIndex + '"]').length === 0) {
        $channel.append($('<option>').val(auxIndex).text('CH ' + (auxIndex + FIRST_AUX_CHANNEL)));
    }
    $channel.val(auxIndex);
    $mode.find('.ranges').append($range);
    return $range;
}

function gliderSlider($range, options) {
    const slider = $range.find('.channel-slider')[0];
    noUiSlider.create(slider, Object.assign({
        step: TRIGGER_STEP,
        range: { min: TRIGGER_MIN, max: TRIGGER_MAX },
        format: wNumb({ decimals: 0 }),
        pips: GLIDER_PIPS,
    }, options));
    return slider;
}

function renderGliderTriggers() {
    if (!glider.shown) {
        return;
    }
    const $body = $('.tab-auxiliary table.modes > tbody').first();
    $body.children('.glider-row').remove();
    glider.sliders = {};
    if (!glider.model) {
        interval.remove('glider_lc_status');
        renderGliderFlapsHint($body);
        return;
    }
    const rows = [];
    if (glider.model.camber) {
        rows.push(gliderSection('camber'));
        CAMBER_BOXES.forEach(function (box) {
            rows.push(buildGliderCamberBox(box));
        });
    }
    // Air Brakes comes with any basis; without a butterfly role its box stays empty like Spoilers
    rows.push(gliderSection('airBrakes'));
    rows.push(buildGliderButterflyBox());
    rows.push(gliderBox('spoilers'));
    rows.push(gliderBox('landAssist'));
    const $anchor = gliderInsertAnchor($body);
    rows.forEach(function ($row) {
        if ($anchor.length) {
            $row.insertBefore($anchor);
        } else {
            $body.append($row);
        }
    });
    updateGliderLimits();
    interval.add('glider_lc_status', pollGliderStatus, GLIDER_STATUS_INTERVAL_MS);
}

// Flaps without the Servo Wizard's roles: the servo rules are read (only read) to say where camber and butterfly come
// from, in the Camber category and the note look of the tab (.note / .note_spacer as in tabs/auxiliary.html).
function loadGliderFlaps() {
    const seq = ++glider.flapsSeq;
    readServoMixRules(function () {
        if (!glider.shown || seq !== glider.flapsSeq || glider.roles) {
            return;
        }
        const plain = function (rule) {
            return { used: rule.isUsed(), input: Number(rule.getInput()) };
        };
        glider.rules = FC.SERVO_RULES.get().map(plain).concat(FC.SERVO_RULES.getInactive().map(plain));
        renderGliderTriggers();
    });
}

function renderGliderFlapsHint($body) {
    if (camberDisplay(glider.roles, glider.rules) !== 'hint') {
        return;
    }
    const $note = $('<tr class="glider-row glider-flaps-hint">').append($('<td colspan="2">').append(
        $('<div class="note">').append($('<div class="note_spacer">').append($('<p>').text(gliderText('auxiliaryGliderFlapsHint'))))));
    const $anchor = gliderInsertAnchor($body);
    [gliderSection('camber'), $note].forEach(function ($row) {
        if ($anchor.length) {
            $row.insertBefore($anchor);
        } else {
            $body.append($row);
        }
    });
}

function buildGliderCamberBox(box) {
    const $mode = gliderBox(box);
    const $range = gliderRange($mode, glider.channel.camber);
    const ranges = camberBoxRanges(glider.model.camber.thermal, glider.model.camber.speed);
    // Speed and Thermal end at the fixed 2100 / 900: one handle, the bar runs to that end
    const options = {
        speed: { start: [ranges.speed.start], connect: [false, true], behaviour: 'snap' },
        neutral: { start: [ranges.neutral.start, ranges.neutral.end], connect: true, margin: CAMBER_MIN_GAP, behaviour: 'snap' },
        thermal: { start: [ranges.thermal.end], connect: [true, false], behaviour: 'snap' },
    }[box];
    const slider = gliderSlider($range, options);
    glider.sliders[box] = slider;
    // Moves of the user only ('slide', 'change'; never fired by create or set)
    slider.noUiSlider.on('slide', function (values, handle) {
        moveGliderCamber(box, handle, values[handle], false);
    });
    slider.noUiSlider.on('change', function (values, handle) {
        moveGliderCamber(box, handle, values[handle], true);
    });
    // The three boxes share one channel
    $range.find('.channel').on('change', function () {
        setGliderCamberChannel(Number.parseInt($(this).val(), 10));
    });
    return $mode;
}

// A handle moved: the shared limit changes, the neighbour box follows. The box being dragged is
// set only on release (clamped), the others at once.
function moveGliderCamber(box, handle, value, released) {
    const limit = CAMBER_BOX_HANDLES[box][handle];
    glider.model.camber = moveCamberLimit(glider.model.camber, limit, value);
    const ranges = camberBoxRanges(glider.model.camber.thermal, glider.model.camber.speed);
    CAMBER_BOXES.forEach(function (b) {
        const slider = glider.sliders[b];
        if (!slider || (b === box && !released)) {
            return;
        }
        slider.noUiSlider.set({ speed: [ranges.speed.start], neutral: [ranges.neutral.start, ranges.neutral.end], thermal: [ranges.thermal.end] }[b]);
    });
    updateGliderLimits();
}

function setGliderCamberChannel(auxIndex) {
    const before = glider.channel.camber;
    glider.channel.camber = Number.isInteger(auxIndex) ? auxIndex : -1;
    $('.tab-auxiliary .glider-mode').each(function () {
        if (CAMBER_BOXES.includes($(this).attr('data-glider'))) {
            $(this).find('.channel').val(glider.channel.camber);
        }
    });
    if (glider.channel.camber !== before) {
        renderRadioWizard();   // reserved channels changed
    }
}

function buildGliderButterflyBox() {
    const $mode = gliderBox('butterfly');
    if (!glider.model.butterfly) {
        return $mode;
    }
    const model = glider.model.butterfly;
    const $range = gliderRange($mode, glider.channel.butterfly);
    const slider = gliderSlider($range, {
        start: [model.low, model.high],
        behaviour: 'snap-drag',
        margin: BUTTERFLY_MIN_WIDTH,
        connect: true,
    });
    glider.sliders.butterfly = slider;
    // A handle whose slider value changed takes that value, the other keeps its exact one
    // (dragging the bar moves both)
    let last = slider.noUiSlider.get(true).map(Math.round);
    const onMove = function (values) {
        const now = values.map(function (v) { return Math.round(Number(v)); });
        now.forEach(function (v, i) {
            if (v !== last[i]) {
                model[i === 0 ? 'low' : 'high'] = v;
            }
        });
        last = now;
        updateGliderLimits();
    };
    slider.noUiSlider.on('slide', onMove);
    slider.noUiSlider.on('change', onMove);
    $range.find('.channel').on('change', function () {
        const v = Number.parseInt($(this).val(), 10);
        glider.channel.butterfly = Number.isInteger(v) ? v : -1;
        renderRadioWizard();   // reserved channels changed
    });
    return $mode;
}

// Min / Max of every box from the exact model values, not the snapped slider positions
function updateGliderLimits() {
    if (!glider.model) {
        return;
    }
    const limits = {};
    if (glider.model.camber) {
        Object.assign(limits, camberBoxRanges(glider.model.camber.thermal, glider.model.camber.speed));
    }
    if (glider.model.butterfly) {
        limits.butterfly = { start: glider.model.butterfly.low, end: glider.model.butterfly.high };
    }
    Object.entries(limits).forEach(function ([box, range]) {
        const $box = $('#glider-mode-' + box);
        $box.find('.lowerLimitValue').text(range.start);
        $box.find('.upperLimitValue').text(range.end);
    });
}

function pollGliderStatus() {
    if (!glider.shown || !glider.model || glider.busy || !CONFIGURATOR.connectionValid) {
        return;
    }
    mspHelper.loadLogicConditionsStatus();
}

function gliderChannelNumber(auxIndex) {
    return Number.isInteger(auxIndex) && auxIndex >= 0 ? auxIndex + FIRST_AUX_CHANNEL : null;
}

function gliderWanted() {
    const m = glider.model;
    return {
        camber: m && m.camber ? { channel: gliderChannelNumber(glider.channel.camber), thermal: m.camber.thermal, speed: m.camber.speed } : null,
        butterfly: m && m.butterfly ? { channel: gliderChannelNumber(glider.channel.butterfly), low: m.butterfly.low, high: m.butterfly.high } : null,
    };
}

// Channels of the real mode ranges in the sliders, with the mode's name (for the save checks)
function gliderModeChannels() {
    const modes = [];
    $('.tab-auxiliary .modes .mode:not(.glider-mode)').each(function () {
        const name = $(this).data('modeName');
        $(this).find('.range').each(function () {
            const aux = Number.parseInt($(this).find('.channel').val(), 10);
            if (Number.isInteger(aux) && aux >= 0) {
                modes.push({ name: name, channel: aux + FIRST_AUX_CHANNEL });
            }
        });
    });
    return modes;
}

function gliderFindings() {
    return validateTriggers(Object.assign(gliderWanted(), { modes: gliderModeChannels(), auxChannelCount: glider.auxChannelCount }));
}

function gliderFindingText(finding) {
    const text = gliderText('auxiliaryGliderFinding_' + finding.code, finding.params);
    return finding.trigger ? gliderLabel(finding.trigger) + ': ' + text : text;
}

// FC state of a role condition: true / false, null when not known (not read yet)
function gliderRoleActive(role) {
    const index = glider.roles ? glider.roles[role] : undefined;
    if (index === undefined) {
        return null;
    }
    const value = FC.LOGIC_CONDITIONS_STATUS.get(index);
    return value === null ? null : value !== 0;
}

// From the tab's 50 ms MSP_RC cycle, after its own update_ui(): the boxes take the classes of a mode
// (on: the FC's role condition is true; inRange: the channel is in the box's range; off), boxes
// without a range none, and are hidden like unused modes. The marker on the slider is moved by
// the tab's own update_marker(). A camber box switched by auto detect takes the other two along.
function updateGliderLive() {
    if (!glider.shown || !glider.model) {
        return;
    }
    const $boxes = $('.tab-auxiliary .glider-mode');
    if (glider.model.camber) {
        $boxes.each(function () {
            if (!CAMBER_BOXES.includes($(this).attr('data-glider'))) {
                return;
            }
            const v = Number.parseInt($(this).find('.channel').val(), 10);
            if (Number.isInteger(v) && v !== glider.channel.camber) {
                setGliderCamberChannel(v);
            }
        });
    }
    const value = function (ch) {
        const v = ch ? FC.RC.channels[ch - 1] : undefined;
        return Number.isFinite(v) ? v : null;
    };
    const wanted = gliderWanted();
    const state = {};
    if (wanted.camber) {
        const zone = camberZone(value(wanted.camber.channel), wanted.camber.thermal, wanted.camber.speed);
        const speed = gliderRoleActive('camberSpeed');
        const thermal = gliderRoleActive('camberThermal');
        let neutral = gliderRoleActive('camberMid');
        if (neutral === null && speed !== null && thermal !== null) {
            neutral = !speed && !thermal;
        }
        state.speed = liveState(speed, zone === 'speed');
        state.neutral = liveState(neutral, zone === 'neutral');
        state.thermal = liveState(thermal, zone === 'thermal');
    }
    if (wanted.butterfly) {
        const b = wanted.butterfly;
        state.butterfly = liveState(gliderRoleActive('butterfly'), butterflyActive(value(b.channel), b.low, b.high));
    }
    const hideUnused = $('#switch-toggle-unused').prop('checked');
    $boxes.each(function () {
        const s = state[$(this).attr('data-glider')];
        $(this).removeClass('on inRange off');
        if (s) {
            $(this).addClass(s);
        }
        $(this).toggle(!(hideUnused && !s));
    });
}

// Camber / Butterfly rows with changes the next save would write
function gliderChanged() {
    return glider.shown && Boolean(glider.model) && planTriggerWrites(glider.conditions, glider.roles, glider.read, gliderWanted()).writes.length > 0;
}

function gliderNotice(title, lines) {
    return radioWizardConfirm({
        title: title,
        notes: lines.slice(0, -1),
        warning: lines[lines.length - 1],
        confirmLabel: radioWizardPlainMessage('auxiliaryRadioWizardDialogOk'),
    });
}

function gliderProblemText(problem) {
    return gliderText('auxiliaryGliderProblem_' + problem.code, [problem.needed, problem.free]);
}

// Checks before the tab's Save. null: refused, message shown, nothing may be sent. Otherwise
// { writes, wanted }; no writes = the tab's old save path.
function prepareGliderSave() {
    if (glider.busy) {
        GUI.log(gliderText('auxiliaryGliderBusy'));
        return null;
    }
    if (!glider.shown || !glider.model) {
        return { writes: [], wanted: null };
    }
    const wanted = gliderWanted();
    const errors = gliderFindings().filter(function (f) { return f.level === 'error'; });
    if (errors.length > 0) {
        gliderNotice(gliderText('auxiliaryGliderSaveBlockedTitle'), errors.map(gliderFindingText).concat(gliderText('auxiliaryGliderNothingSent')));
        return null;
    }
    const plan = planTriggerWrites(glider.conditions, glider.roles, glider.read, wanted);
    if (plan.problems.length > 0) {
        gliderNotice(gliderText('auxiliaryGliderSaveBlockedTitle'), plan.problems.map(gliderProblemText).concat(gliderText('auxiliaryGliderNothingSent')));
        return null;
    }
    if (plan.writes.length > 0 && isArmed(FC.CONFIG.armingFlags)) {
        gliderNotice(gliderText('auxiliaryGliderSaveBlockedTitle'), [gliderText('auxiliaryGliderSave_blocked_armed')]);
        return null;
    }
    plan.notes.forEach(function (note) {
        GUI.log(gliderText('auxiliaryGliderNote_' + note.code, [note.index]));
    });
    return { writes: plan.writes, wanted: wanted };
}

function runGliderSave(prepared, modesSave) {
    glider.busy = true;
    // An error reply of the FC ends the save only while the wizard is on; it never counts as stored
    let accepted = true;
    const drawn = glider.read;
    const roles = glider.roles;
    runTriggerSave({
        blocker: function () {
            if (!CONFIGURATOR.connectionValid) {
                return 'disconnected';
            }
            return isArmed(FC.CONFIG.armingFlags) ? 'armed' : null;
        },
        readConditions: readGliderConditions,
        // The FC must still hold what the rows were drawn from; then the same plan on fresh data
        replan: function (fresh) {
            const read = readTriggers(fresh, roles);
            if (!sameReading(read, drawn)) {
                return { changed: true };
            }
            const plan = planTriggerWrites(fresh, roles, read, prepared.wanted);
            return plan.problems.length > 0 ? { changed: true } : plan;
        },
        writeCondition: function (w) {
            const sent = MSP.promise(MSPCodes.MSP2_INAV_SET_LOGIC_CONDITIONS, encodeLogicConditionWrite(w.index, w.condition))
                .then(function (result) { return result !== false; });
            return withTimeout(sent, GLIDER_WRITE_TIMEOUT_MS, false);
        },
        sendModeRanges: function () {
            return withTimeout(new Promise(function (resolve) {
                mspHelper.sendModeRanges(function (all) {
                    accepted = all;
                    resolve(all || !radioWizardState.enabled);
                });
            }), GLIDER_READ_TIMEOUT_MS, false);
        },
        saveToEeprom: function () {
            const saved = MSP.promise(MSPCodes.MSP_EEPROM_WRITE).then(function (result) {
                accepted = accepted && mspAccepted(result);
                return result !== false && (accepted || !radioWizardState.enabled);
            });
            return withTimeout(saved, GLIDER_WRITE_TIMEOUT_MS, false);
        },
    }).then(function (result) {
        finishGliderSave(result, modesSave, accepted);
    }).catch(radioWizardFailed);
}

function finishGliderSave(result, modesSave, accepted) {
    glider.busy = false;
    if (result.status === 'saved') {
        finishModesSave(modesSave, accepted);
        if (result.written > 0) {
            GUI.log(gliderText('auxiliaryGliderSaved', [result.written]));
        }
    } else {
        // Before the mode ranges went out, FC.MODE_RANGES must keep what the FC holds
        const modesSent = result.status === 'failed' && (result.step === 'modes' || result.step === 'eeprom');
        if (!modesSent) {
            cancelModesSave(modesSave);
        }
        let key = 'auxiliaryGliderSave_' + result.status;
        let params = [];
        if (result.status === 'blocked') {
            key += '_' + result.reason;
        } else if (result.status === 'failed') {
            key += '_' + result.step;
            params = [result.step === 'write' ? result.index : result.step === 'verify' ? result.indexes.join(', ') : result.error || ''];
        }
        const text = gliderText(key, params);
        GUI.log(text);
        gliderNotice(gliderText('auxiliaryGliderSaveFailedTitle'), [text]);
        if (modesSave.done) {
            modesSave.done({ status: modesSent ? 'notStored' : 'nothingSent', told: true });
        }
    }
    // The rows show what the FC holds now
    if (glider.shown && CONFIGURATOR.connectionValid) {
        loadGliderTriggers();
    } else {
        glider.loading = false;
        renderGliderTriggers();
    }
}

auxiliaryTab.cleanup = function (callback) {
    // Unbind the wizard from this tab's DOM: late MSP callbacks (stick order, RC data) then render
    // and update nothing. A name field still in focus is stored first (it stores on change).
    $(document.activeElement).filter('.tab-auxiliary input[type="text"]').trigger('change');
    radioWizardAvatarLive.detach();
    radioWizardShown = false;
    if (radioWizardRadioEditor) {
        radioWizardRadioEditor.detach();   // its draft stays in the store
        radioWizardRadioEditor = null;
    }
    if (radioWizardAvatarDrag) {
        radioWizardAvatarDrag.detach();
        radioWizardAvatarDrag = null;
    }
    glider.shown = false;
    glider.seq++;
    // A question about this tab's assignment ends with it; notices and confirmations check for themselves.
    if (radioWizardTabDialog) {
        radioWizardTabDialog.close();
    }
    if (callback) callback();
};

$(window).on('resize', sizeAcroDisplay);

export default auxiliaryTab;
