'use strict';

import MSPChainerClass from './../js/msp/MSPchainer';
import mspHelper from './../js/msp/MSPHelper';
import MSPCodes from './../js/msp/MSPCodes';
import MSP from './../js/msp';
import GUI from './../js/gui';
import FC from './../js/fc';
import i18n from './../js/localization';
import store from './../js/store';
import { mixer, platform, PLATFORM, INPUT, STABILIZED } from './../js/model';
import Settings from './../js/settings';
import { getMotorPositions } from './../js/motorPositions';
import jBox from 'jbox';
import interval from './../js/intervals';
import ServoMixRule from './../js/servoMixRule';
import { getServoTargetWarning } from './../js/servoMixerTargetWarning';
import MotorMixRule from './../js/motorMixRule';
import BitHelper from './../js/bitHelper';
import servoWizard from './servoWizard';
import { fcVtolSwitch } from './servoWizardVtol.js';
import { hasHoverProfile } from './vtolSwitch.js';
import { isHoverPlatform, vtolMixerView } from './../js/vtolSwitch.js';
import servoDeflections from './servoDeflections';
import { applyWizardLcOwners } from './../js/servoWizardLcOwners';
import mixerPreview3d from './../js/mixerPreview3d';
import { applyFixedWingTuning, fixedWingKind, tuningLog } from './../js/fixedWingTuning.js';
import periodicStatusUpdater from './../js/periodicStatusUpdater';
import { presetAirframe } from './../js/servoWizardGenerator';

const mixerTab = {};

mixerTab.initialize = function (callback, scrollPosition) {

    let loadChainer = new MSPChainerClass(),
        saveChainer = new MSPChainerClass(),
        currentPlatform,
        currentMixerPreset,
        loadedMixerPresetID,
        $servoMixTable,
        $servoMixTableBody,
        $motorMixTable,
        $motorMixTableBody,
        modal,
        motorWizardModal,
        servoTargetWarningModal;

    if (GUI.active_tab !== this) {
        GUI.active_tab = this;
    }

    loadChainer.setChain([
        mspHelper.queryFcStatus, // the active mixer profile: unknown right after a connect
        mspHelper.loadMixerConfig,
        mspHelper.loadMotors,
        mspHelper.loadServoMixRules,
        mspHelper.loadMotorMixRules,
        mspHelper.loadAdvancedConfig,
        mspHelper.loadOutputMappingExt,
        mspHelper.loadTimerOutputModes,
        mspHelper.loadLogicConditions,
        mspHelper.loadModeRanges,
        mspHelper.loadEzTune,
    ]);
    loadChainer.setExitPoint(loadHtml);
    loadChainer.execute();

    saveChainer.setChain([
        mspHelper.saveMixerConfig,
        mspHelper.sendServoMixer,
        mspHelper.sendMotorMixer,
        mspHelper.sendTimerOutputModes,
        saveSettings,
        saveFixedWingTuning,
        mspHelper.saveToEeprom
    ]);
    saveChainer.setExitPoint(reboot);

    function saveSettings(onComplete) {
        Settings.saveInputs(onComplete);
    }

    // Airplane: the flight values of a tail or a flying wing go with the preset; only values
    // still at the other kind's default change, in all three control profiles as the
    // first-start dialog sets them (js/fixedWingTuning.js). No wizard is open while the
    // Mixer tab saves, so the profile switches (each one an EEPROM write on the FC) cannot
    // hit a MANUAL slot or a servo hold; while armed only the active profile is touched.
    function saveFixedWingTuning(onComplete) {
        const airframe = FC.MIXER_CONFIG.platformType == PLATFORM.AIRPLANE ? presetAirframe(FC.MIXER_CONFIG.appliedMixerPreset) : null;
        // a VTOL has them in the control profile of the airplane only, set by the servo wizard
        const kind = airframe?.vtol ? null : fixedWingKind(airframe?.tail);
        if (!kind) {
            onComplete();
            return;
        }
        const armed = BitHelper.bit_check(FC.CONFIG.armingFlags, 2);   // ARMED, js/gui.js
        const helper = {
            getSetting: (name) => mspHelper.getSetting(name),
            setSetting: (name, value) => mspHelper.setSetting(name, value),
            currentProfile: FC.CONFIG.profile,
        };
        if (!armed) {
            // the FC answers error while armed (fc_msp.c:2237-2240): not switched
            helper.selectProfile = (i) => MSP.promise(MSPCodes.MSP_SELECT_SETTING, [i]).then((r) => r !== false && !r.error);
        }
        // a status poll that saw a temporary profile would reload this tab mid-save
        periodicStatusUpdater.stop();
        applyFixedWingTuning(helper, kind).then((changes) => {
            tuningLog(kind, changes, (key, params) => i18n.getMessage(key, params)).forEach((line) => GUI.log(line));
        }).catch((e) => {
            console.error('fixed wing tuning', e);
            GUI.log(i18n.getMessage('fixedWingTuningFailed', [String(e && e.message || e)]));
        }).finally(() => {
            periodicStatusUpdater.resume();
            onComplete();
        });
    }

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
        GUI.handleReconnect($('.tab_mixer a'));
    }

    function loadHtml() {
        import('./mixer.html?raw').then(({default: html}) => GUI.load(html, Settings.processHtml(processHtml)));
    }

    function buildTimerGroups(outputCount) {
        const groups = [];
        for (let i = 0; i < outputCount; i++) {
            const timerId = FC.OUTPUT_MAPPING.getTimerId(i);
            const color = FC.OUTPUT_MAPPING.getOutputTimerColor(i);
            if (groups.length > 0 && groups.at(-1).timerId === timerId) {
                groups.at(-1).count++;
            } else {
                groups.push({ timerId, count: 1, color });
            }
        }
        return groups;
    }

    function buildTimerSelectHtml(group) {
        const O = FC.OUTPUT_MAPPING;
        const usageMode = O.getTimerOverride(group.timerId) ?? O.TIMER_OUTPUT_MODE_AUTO;
        let displayMode = usageMode;
        if (usageMode === O.TIMER_OUTPUT_MODE_AUTO) {
            if (O.isTimerDefaultLed(group.timerId))         displayMode = O.TIMER_OUTPUT_MODE_LED;
            else if (O.isTimerDefaultBeeper(group.timerId)) displayMode = O.TIMER_OUTPUT_MODE_BEEPER;
        }
        const optionsHtml = [
            [O.TIMER_OUTPUT_MODE_AUTO,   'AUTO'],
            [O.TIMER_OUTPUT_MODE_MOTORS, 'MOTORS'],
            [O.TIMER_OUTPUT_MODE_SERVOS, 'SERVOS'],
            [O.TIMER_OUTPUT_MODE_LED,    'LED'],
            [O.TIMER_OUTPUT_MODE_PINIO,  'PINIO / PWM'],
            [O.TIMER_OUTPUT_MODE_BEEPER, 'BEEPER'],
        ].map(([value, label]) =>
            '<option value=' + value + (displayMode === value ? ' selected' : '') + '>' + label + '</option>'
        ).join('');
        return 'Timer&nbsp;' + (group.timerId + 1) + ' <select id="timer-output-' + group.timerId + '">' + optionsHtml + '</select>';
    }

    function renderOutputTable() {
        const outputCount = FC.OUTPUT_MAPPING.getOutputCount();
        const $timerRow = $('#timer-row');
        const $outputRow = $('#output-row');
        const $functionRow = $('#function-row');

        $timerRow.append('<th></th>');
        $outputRow.append('<th data-i18n="mappingTableOutput"></th>');
        $functionRow.append('<th data-i18n="mappingTableFunction"></th>');

        const groups = buildTimerGroups(outputCount);

        for (const group of groups) {
            const selectHtml = buildTimerSelectHtml(group);
            $timerRow.append('<td colspan="' + group.count + '" style="background-color: ' + group.color + '; padding-right: 4px">' + selectHtml + '</td>');
        }

        for (let i = 1; i <= outputCount; i++) {
            const color = FC.OUTPUT_MAPPING.getOutputTimerColor(i - 1);
            const isLed = FC.OUTPUT_MAPPING.isLedPin(i - 1);
            const isBeeper = FC.OUTPUT_MAPPING.isBeeperPin(i - 1);
            $outputRow.append('<td style="background-color: ' + color + '">S' + i + (isLed ? '/LED' : '') + (isBeeper ? '/Buzzer' : '') + '</td>');
            $functionRow.append('<td id="function-' + i + '">-</td>');
        }

        $outputRow.find('td').css('width', 100 / (outputCount + 1) + '%');

        for (const group of groups) {
            $('#timer-output-' + group.timerId).on('change', function() {
                updateTimerOverride();
                if (FC.OUTPUT_MAPPING.hasDirectAssignment()) {
                    mspHelper.queryOutputAssignment(renderOutputMapping);
                } else {
                    renderOutputMapping();
                }
            });
        }
    }

    function updateTimerOverride() {
        let timers = FC.OUTPUT_MAPPING.getUsedTimerIds();

        for(let i = 0; i < timers.length; ++i) {
            let timerId = timers[i];
            let $select = $('#timer-output-' + timerId);
            if(!$select) {
                continue;
            }
            FC.OUTPUT_MAPPING.setTimerOverride(timerId, $select.val());
        }
    }

    function renderOutputMapping() {
        let isMR = FC.MIXER_CONFIG.platformType == PLATFORM.MULTIROTOR || FC.MIXER_CONFIG.platformType == PLATFORM.TRICOPTER;
        // Motors on a serial bus get no pad, as in the firmware's pwmBuildTimerOutputList()
        const motors = FC.motorsUseTimers() ? FC.MOTOR_RULES.getNumberOfConfiguredMotors() : 0;
        let jsMap = FC.OUTPUT_MAPPING.getOutputTable(isMR, motors, FC.SERVO_RULES.getUsedServoIndexes());
        let outputMap;
        if (FC.OUTPUT_MAPPING.hasDirectAssignment()) {
            outputMap = FC.OUTPUT_MAPPING.getOutputTableDirect();
            for (let i = 0; i < Math.min(outputMap.length, jsMap.length); i++) {
                if (outputMap[i] === '-' && jsMap[i] && jsMap[i] !== '-') outputMap[i] = jsMap[i]; // fill in default LED and beeper
            }
        } else {
            outputMap = jsMap;
        }

        for (let i = 1; i <= FC.OUTPUT_MAPPING.getOutputCount(); i++) {
            $('#function-' + i).html(outputMap[i - 1]);
        }

        renderServoOutputImage(outputMap);
    }

    function renderServoOutputImage(outputMap) {
        let mixerPreview = $('.mixerPreview');
        mixerPreview.find('.outputImageNumber').remove();

        $(".mix-rule-servo").each(function() {
            $(this).css("background-color", "");
            $(this).css("font-weight", "");
            $(this).css("color", "");
        });

        // 3D model in place of the preset image; image and numbers below stay (hidden)
        mixerPreview3d.update(mixerPreview, {
            preset: currentMixerPreset,
            loadedPresetId: loadedMixerPresetID,
            servoRules: FC.SERVO_RULES.get(),
            motorRules: FC.MOTOR_RULES.get(),
            wizard: FC.MIXER_CONFIG.platformType == PLATFORM.AIRPLANE ? servoWizard.previewBuild() : null,
            reversed: $('#motor_direction_inverted').is(':checked'),
        });

        if (FC.MIXER_CONFIG.platformType == PLATFORM.AIRPLANE) {
            if (outputMap != null && currentMixerPreset.hasOwnProperty('imageOutputsNumbers')) {
                let outputPad = 1;
                let outputArea = null;
                let inputBoxes = null;
                let surfaces = {
                    aileronSet: mixer.countSurfaceType(currentMixerPreset, INPUT.STABILIZED_ROLL),
                    elevatorSet: mixer.countSurfaceType(currentMixerPreset, INPUT.STABILIZED_PITCH),
                    rudderSet: mixer.countSurfaceType(currentMixerPreset, INPUT.STABILIZED_YAW),
                };
                let motors = [];
                let servoRules = FC.SERVO_RULES;

                for (let omIndex of outputMap) {
                    if (omIndex != '-') {
                        omIndex = omIndex.split(' ');
                        if (omIndex[0] == "Motor") {
                            motors.push(outputPad);
                        } else {
                            let servo = servoRules.getServoMixRuleFromTarget(omIndex[1]);
                            if (servo == null) {continue;}
                            let divID = "servoPreview" + omIndex[1];
                            
                            switch (parseInt(servo.getInput())) {
                                case INPUT.STABILIZED_PITCH:
                                case STABILIZED.PITCH_POSITIVE:
                                case STABILIZED.PITCH_NEGATIVE:
                                case INPUT.RC_PITCH:
                                    outputArea = getOutputImageArea(currentMixerPreset.imageOutputsNumbers, INPUT.STABILIZED_PITCH, surfaces.elevatorSet);
                                    if (outputArea != null) {
                                        mixerPreview.append('<div id="' + divID + '" class="outputImageNumber">S' + outputPad + '</div>');

                                        $("#"+divID).css("top", outputArea.top + "px");
                                        $("#"+divID).css("left", outputArea.left + "px");
                                        $("#"+divID).css("border-color", outputArea.colour);

                                        inputBoxes = getServoNumberInput(servo.getTarget());
                                        if (inputBoxes.length > 0) {
                                            $.each(inputBoxes, function() {
                                                $(this).css("background-color", outputArea.colour);
                                                $(this).css("font-weight", "bold");
                                                $(this).css("color", "#FFFFFF");
                                            });
                                        }

                                        surfaces.elevatorSet--;
                                    }
                                    break;
                                case INPUT.STABILIZED_ROLL:
                                case STABILIZED.ROLL_POSITIVE:
                                case STABILIZED.ROLL_NEGATIVE:
                                case INPUT.RC_ROLL:
                                    outputArea = getOutputImageArea(currentMixerPreset.imageOutputsNumbers, INPUT.STABILIZED_ROLL, surfaces.aileronSet);
                                    if (outputArea != null) {
                                        mixerPreview.append('<div id="' + divID + '" class="outputImageNumber">S' + outputPad + '</div>');

                                        $("#"+divID).css("top", outputArea.top + "px");
                                        $("#"+divID).css("left", outputArea.left + "px");
                                        $("#"+divID).css("border-color", outputArea.colour);

                                        inputBoxes = getServoNumberInput(servo.getTarget());
                                        if (inputBoxes.length > 0) {
                                            $.each(inputBoxes, function() {
                                                $(this).css("background-color", outputArea.colour);
                                                $(this).css("font-weight", "bold");
                                                $(this).css("color", "#FFFFFF");
                                            });
                                        }

                                        surfaces.aileronSet--;
                                    }
                                    break;
                                case INPUT.STABILIZED_YAW:
                                case STABILIZED.YAW_POSITIVE:
                                case STABILIZED.YAW_NEGATIVE:
                                case INPUT.RC_YAW:
                                    outputArea = getOutputImageArea(currentMixerPreset.imageOutputsNumbers, INPUT.STABILIZED_YAW, surfaces.rudderSet);
                                    if (outputArea != null) {
                                        mixerPreview.append('<div id="' + divID + '" class="outputImageNumber">S' + outputPad + '</div>');

                                        $("#"+divID).css("top", outputArea.top + "px");
                                        $("#"+divID).css("left", outputArea.left + "px");
                                        $("#"+divID).css("border-color", outputArea.colour);

                                        inputBoxes = getServoNumberInput(servo.getTarget());
                                        if (inputBoxes.length > 0) {
                                            $.each(inputBoxes, function() {
                                                $(this).css("background-color", outputArea.colour);
                                                $(this).css("font-weight", "bold");
                                                $(this).css("color", "#FFFFFF");
                                            });
                                        }

                                        surfaces.rudderSet--;
                                    }
                                    break;
                            }
                        }
                    }

                    outputPad++;
                }

                if (motors.length > 0) {
                    mixerPreview.append('<div id="motorsPreview" class="outputImageNumber isMotor">S' + motors.join('/') + '</div>');

                    outputArea = getOutputImageArea(currentMixerPreset.imageOutputsNumbers, INPUT.STABILIZED_THROTTLE, 0);
                    if (outputArea != null) {
                        $("#motorsPreview").css("top", outputArea.top + "px");
                        $("#motorsPreview").css("left", outputArea.left + "px");
                        $("#motorsPreview").css("border-color", outputArea.colour);
                    }
                }
            }
        }
    }

    var lastRoll = -1;
    var lastPitch = -1;
    var lastYaw = -1;

    function getOutputImageArea(outputImageAreas, input, surfacesSet) {
        let returnArea = null;
        
        for (let area of outputImageAreas) {
            if (area.input == input) {
                if ( input === INPUT.STABILIZED_THROTTLE
                    || (surfacesSet > 0 && 
                            ((input === INPUT.STABILIZED_YAW && surfacesSet !== lastYaw) 
                            || (input === INPUT.STABILIZED_ROLL && surfacesSet !== lastRoll) 
                            || (input === INPUT.STABILIZED_PITCH && surfacesSet !== lastPitch))
                        )
                ) {
                    returnArea = area;
                }

                if (input === INPUT.STABILIZED_ROLL) {
                    lastRoll = surfacesSet-1;
                } else if (input === INPUT.STABILIZED_PITCH) {
                    lastPitch = surfacesSet-1;
                } else if (input === INPUT.STABILIZED_YAW) {
                    lastYaw = surfacesSet-1;
                }

                if (returnArea !== null) {
                    break;
                }
            }
        }

        return returnArea;
    }

    function getServoNumberInput(target) {
        let servoInputs = [];

        $(".mix-rule-servo").each(function() {
            if ($(this).val() == target) {
                servoInputs.push($(this));
            }
        });

        return servoInputs;
    }

    function renderServoMixRules() {
        /*
         * Process servo mix table UI
         */
        let rules = FC.SERVO_RULES.get();
        $servoMixTableBody.find("*").remove();
        for (let servoRuleIndex in rules) {
            if (rules.hasOwnProperty(servoRuleIndex)) {
                const servoRule = rules[servoRuleIndex];

                $servoMixTableBody.append('\
                    <tr>\
                    <td><input type="number" class="mix-rule-servo" step="1" min="0" max="15" /></td>\
                    <td><select class="mix-rule-input"></select></td>\
                    <td class="mixer-fixed-value-col"><input type="number" class="mix-rule-fixed-value" min="875" max="2125" disabled /></td> \
                    <td><input type="number" class="mix-rule-rate" step="1" min="-125" max="125" /></td>\
                    <td><input type="number" class="mix-rule-speed" step="1" min="0" max="255" /></td>\
                    <td class="mixer-table__condition"></td>\
                    <td><span class="btn default_btn narrow red"><a href="#" data-role="role-servo-delete" data-i18n="servoMixerDelete"></a></span></td>\
                    </tr>\
                ');

                const $row = $servoMixTableBody.find('tr:last');

                GUI.renderLogicConditionSelect(
                    $row.find('.mixer-table__condition'), 
                    FC.LOGIC_CONDITIONS, 
                    servoRule.getConditionId(), 
                    function () {
                        servoRule.setConditionId($(this).val());
                    },
                    true,
                    true
                );

                GUI.fillSelect($row.find(".mix-rule-input"), FC.getServoMixInputNames(), servoRule.getInput());

                if (!FC.MIXER_CONFIG.hasFlaps) {
                    $row.find(".mix-rule-input").children('option[value="14"]').remove();
                }

                $row.find(".mix-rule-input").val(servoRule.getInput()).on('change', function () {
                    servoRule.setInput($(this).val());
                    updateFixedValueVisibility($row, $(this));

                    renderOutputMapping();
                });

                $row.find(".mix-rule-servo").val(servoRule.getTarget()).on('change', function () {
                    const enteredTarget = Number($(this).val());

                    servoRule.setTarget(enteredTarget);

                    const warning = getServoTargetWarning(FC.SERVO_RULES.get(), enteredTarget);
                    if (warning) {
                        $('#servoTargetWarningContent .servo-target-warning-text')
                            .html(i18n.getMessage('servoMixRuleInvalidServoTarget', [warning.ruleCount, warning.enteredTarget]));
                        servoTargetWarningModal.open();
                    }
                });

                $row.find(".mix-rule-rate").val(servoRule.getRate()).on('change', function () {
                    servoRule.setRate($(this).val());
                    $row.find(".mix-rule-fixed-value").val(mapServoWeightToFixedValue($(this).val()));
                });

                $row.find(".mix-rule-fixed-value").val(mapServoWeightToFixedValue($row.find(".mix-rule-rate").val()));

                $row.find(".mix-rule-speed").val(servoRule.getSpeed()).on('change', function () {
                    servoRule.setSpeed($(this).val());
                });

                $row.find("[data-role='role-servo-delete']").attr("data-index", servoRuleIndex);

                updateFixedValueVisibility($row, $row.find(".mix-rule-input"));
            }
        }

        let rate_inputs = $('.mix-rule-rate');
        rate_inputs.attr("min", -1000);
        rate_inputs.attr("max", 1000);

       i18n.localize();;
    }

    function updateFixedValueVisibility(row, $mixRuleInput) {

        // Show the fixed value input box if "Fixed Value" input was selected for this servo
        const $fixedValueCalcInput = row.find(".mix-rule-fixed-value");
        if (FC.getServoMixInputNames()[$mixRuleInput.val()] === 'Fixed Value') {
            $fixedValueCalcInput.show();
        } else {
            $fixedValueCalcInput.hide();
            row.find(".mix-rule-speed").prop('disabled', false);
        }

        // Show the Fixed Value column if at least one servo has the "MAX" input assigned
        const $fixedValueCol = $("#servo-mix-table").find(".mixer-fixed-value-col");
        const rules = FC.SERVO_RULES.get();
        for (let servoRuleIndex in rules) {
            if (rules.hasOwnProperty(servoRuleIndex)) {
                if (FC.getServoMixInputNames()[rules[servoRuleIndex].getInput()] === 'Fixed Value') {
                    $fixedValueCol.show();
                    return;
                }
            }
        }
        $fixedValueCol.hide();
    }

    function mapServoWeightToFixedValue(weight) {
        return (parseInt(weight) + 100) * 1000 / 200 + 1000;
    }


    function labelMotorNumbers() {

        let index = 0;
        var rules;

        if (currentMixerPreset.id == loadedMixerPresetID) {
            rules = FC.MOTOR_RULES.get();
        } else {
            rules = currentMixerPreset.motorMixer;
        }

        if (currentMixerPreset.image != 'quad_x' && currentMixerPreset.image != 'quad_p') {
            for (let i = 1; i < 5; i++) {
                $("#motorNumber"+i).css("visibility", "hidden");
            }
        }

        const $img = $("#motor-mixer-preview-img");
        const imgHeight = $img.height();

        // Skip positioning if image hasn't loaded yet (height would be 0)
        if (imgHeight === 0) {
            return;
        }

        for (const i in rules) {
            if (rules.hasOwnProperty(i)) {
                const rule = rules[i];
                index++;

                if (currentMixerPreset.image != 'quad_x' && currentMixerPreset.image != 'quad_p') {
                    continue;
                }

                let top_px = 28;
                let left_px = 28;

                const roll = rule.getRoll();
                const pitch = rule.getPitch();

                if (Math.abs(roll) < 0.1) {
                    // Center horizontally (Plus: front/rear motors)
                    left_px = ($img.width() - 14) / 2;
                } else if (roll < -0.5) {
                    left_px = $img.width() - 42;
                }

                if (Math.abs(pitch) < 0.1) {
                    // Center vertically (Plus: left/right motors)
                    top_px = (imgHeight - 14) / 2;
                } else if (pitch > 0.5) {
                    top_px = imgHeight - 44;
                }

                $("#motorNumber"+index).css("left", left_px + "px");
                $("#motorNumber"+index).css("top", top_px + "px");
                $("#motorNumber"+index).removeClass("is-hidden");
                $("#motorNumber"+index).css("visibility", "visible");
            }
        }
    }


    function renderMotorMixRules() {

        /*
         * Process motor mix table UI
         */
        var rules = FC.MOTOR_RULES.get();
        $motorMixTableBody.find("*").remove();
        let index = 0;
        for (const i in rules) {
            if (rules.hasOwnProperty(i)) {
                const rule = rules[i];
                index++;

                $motorMixTableBody.append('\
                    <tr>\
                    <td><span class="mix-rule-motor"></span></td>\
                    <td>\
                        <input type="number" class="mix-rule-throttle" step="0.001" min="-2" max="2" />\
                        <div class="throttle-warning-text" data-i18n="mixerThrottleWarning" ></div>\
                    </td>\
                    <td><input type="number" class="mix-rule-roll" step="0.001" min="-2" max="2" /></td>\
                    <td><input type="number" class="mix-rule-pitch" step="0.001" min="-2" max="2" /></td>\
                    <td><input type="number" class="mix-rule-yaw" step="0.001" min="-2" max="2" /></td>\
                    <td><span class="btn default_btn narrow red"><a href="#" data-role="role-motor-delete" data-i18n="servoMixerDelete"></a></span></td>\
                    </tr>\
                ');

                const $row = $motorMixTableBody.find('tr:last');

                $row.find('.mix-rule-motor').html(index);
                const $throttleInput = $row.find('.mix-rule-throttle').val(rule.getThrottle());
                const $warningBox = $row.find('.throttle-warning-text');
    
                // Function to update throttle and show/hide warning box
                function updateThrottle() {
                    rule.setThrottle($throttleInput.val());
                    // Change color if value exceeds 1
                    if (parseFloat($throttleInput.val()) > 1 || parseFloat($throttleInput.val()) < 0) {
                        $throttleInput.css('background-color', 'orange');
                        // Show warning box
                        $warningBox.show();
                    } else {
                        $throttleInput.css('background-color', ''); // Reset to default
                        // Hide warning box
                        $warningBox.hide();
                    }
                }
                updateThrottle();
                $throttleInput.on('change', updateThrottle);

                $row.find('.mix-rule-roll').val(rule.getRoll()).on('change', function () {
                    rule.setRoll($(this).val());
                });
                $row.find('.mix-rule-pitch').val(rule.getPitch()).on('change', function () {
                    rule.setPitch($(this).val());
                });
                $row.find('.mix-rule-yaw').val(rule.getYaw()).on('change', function () {
                    rule.setYaw($(this).val());
                });
                $row.find("[data-role='role-motor-delete']").attr("data-index", i);
            }

        }
       labelMotorNumbers();
       i18n.localize();;
    }

    function saveAndReboot() {
        /*
         * Send mixer rules
         */
        FC.SERVO_RULES.cleanup();
        FC.SERVO_RULES.inflate();
        FC.MOTOR_RULES.cleanup();
        FC.MOTOR_RULES.inflate();

        updateTimerOverride();

        saveChainer.execute();
    }

    function processHtml(settingsPromise) {

        $servoMixTable = $('#servo-mix-table');
        $servoMixTableBody = $servoMixTable.find('tbody');
        $motorMixTable = $('#motor-mix-table');
        $motorMixTableBody = $motorMixTable.find('tbody');

        // A VTOL shows its airplane in both mixer profiles; in hover platform and preset are locked
        const vtolView = vtolMixerView({ platformType: FC.MIXER_CONFIG.platformType, vtolPreset: !!mixer.getById(FC.MIXER_CONFIG.appliedMixerPreset)?.vtol,
            mixerProfile: FC.CONFIG.mixer_profile, vtolSwitch: fcVtolSwitch(), ranges: FC.MODE_RANGES,
            otherUsed: FC.MOTOR_RULES.getInactive().some((r) => r.isUsed()) });
        const shownPlatform = () => (vtolView.locked ? vtolView.platform : FC.MIXER_CONFIG.platformType);

        // The platform menu: "Multirotor" stands for the tricopter too and keeps it. A locked VTOL keeps its hover platform.
        function choosePlatform(chosen) {
            if (vtolView.locked) return;
            if (!(chosen == PLATFORM.MULTIROTOR && isHoverPlatform(FC.MIXER_CONFIG.platformType))) FC.MIXER_CONFIG.platformType = chosen;
        }

        // A preset the user picks under "Multirotor" sets the platform: the tricopter presets have their own
        // (mixer and PIDs). Not for a locked VTOL: its preset is an airplane's.
        function choosePresetPlatform(preset) {
            if (vtolView.locked || !isHoverPlatform(FC.MIXER_CONFIG.platformType)) return;
            FC.MIXER_CONFIG.platformType = preset.platform;
        }

        // locked: the menus show the airplane while the hover profile is active
        function vtolModeText({ mode, locked }) {
            if (!mode) return '';
            const name = i18n.getMessage(`servoWizardVtolProfile_${mode.hover ? 1 : 0}`);
            const key = mode.channel ? 'mixerVtolModeSwitch' : mode.offered ? 'mixerVtolMode' : 'mixerVtolModeProfile';
            const text = i18n.getMessage(key, [name, mode.profile, mode.channel]);
            return locked ? `${text} ${i18n.getMessage('mixerVtolModeLocked')}` : text;
        }

        function fillMixerPreset() {
            let mixers = isHoverPlatform(shownPlatform())
                ? [...mixer.getByPlatform(PLATFORM.MULTIROTOR), ...mixer.getByPlatform(PLATFORM.TRICOPTER)]
                : mixer.getByPlatform(shownPlatform());

            $mixerPreset.find("*").remove();
            for (let i in mixers) {
                if (mixers.hasOwnProperty(i)) {
                    let m = mixers[i];
                    const unavailable = m.vtol && !hasHoverProfile();
                    $('<option>').val(m.id).prop('disabled', unavailable).appendTo($mixerPreset)
                        .text(unavailable ? `${m.name}: ${i18n.getMessage('mixerVtolOneProfile')}` : m.name);
                }
            }
        }

        let $platformSelect = $('#platform-type'),
            platforms = platform.getList(),
            $mixerPreset = $('#mixer-preset'),
            $wizardButton = $("#mixer-wizard");

        motorWizardModal = new jBox('Modal', {
            width: 500,
            height: 560,
            closeButton: 'title',
            animation: false,
            attach: $wizardButton,
            title: i18n.getMessage("mixerWizardModalTitle"),
            content: $('#mixerWizardContent')
        });

        servoWizard.init({ reboot: reboot, refresh: () => { renderServoMixRules(); renderMotorMixRules(); renderOutputMapping(); } });
        servoDeflections.init({ refresh: () => { renderServoMixRules(); renderOutputMapping(); } });

        // Motor Wizard State Machine
        const wizardState = {
            currentMotor: 0,        // Which motor we're currently locating
            motorPositions: {},     // Map: motorIndex -> positionIndex
            locateInterval: null,   // Interval for repeating locate command
            isActive: false,        // Is wizard in progress?
            savedDshotBeeper: null  // Original dshot_beeper_enabled value to restore
        };

        function sendMotorValues(motorIndex, value) {
            var buffer = [];
            for (var i = 0; i < 8; i++) {
                var val = (i === motorIndex) ? value : FC.MISC.mincommand;
                buffer.push(BitHelper.lowByte(val));
                buffer.push(BitHelper.highByte(val));
            }
            MSP.send_message(MSPCodes.MSP_SET_MOTOR, buffer);
        }

        function stopMotors() {
            if (wizardState.locateInterval) {
                clearInterval(wizardState.locateInterval);
                wizardState.locateInterval = null;
            }
            sendMotorValues(-1, FC.MISC.mincommand);  // All motors at mincommand
        }

        function resetWizard(numMotors) {
            wizardState.currentMotor = 0;
            wizardState.motorPositions = {};
            wizardState.isActive = false;

            stopMotors();

            $('#wizard-intro').removeClass('is-hidden');
            $('#wizard-progress').addClass('is-hidden');
            $('#wizard-complete').addClass('is-hidden');

            // Regenerate progress steps for this motor count
            const $bar = $('.wizard-progress-bar').empty();
            for (let i = 0; i < numMotors; i++) {
                $bar.append(`<div class="wizard-progress-step" data-step="${i}">${i + 1}</div>`);
            }
        }

        function buildPositionButtons(positions) {
            const $preview = $('.wizard-motor-preview');
            $preview.find('.wizard-position-btn').remove();
            // Button is 42×42px (36px plus the 3px border); offset by half to center it on the SVG coordinate
            const HALF = 21;
            positions.forEach((pos, i) => {
                $preview.append(
                    `<div class="wizard-position-btn" id="wizardPos${i}" data-position="${i}"
                          style="left:${pos.x - HALF}px;top:${pos.y - HALF}px">
                         <span class="position-label"></span>
                     </div>`
                );
            });
        }

        function updateWizardProgress(motorIndex) {
            $('#wizard-current-motor').text(motorIndex + 1);

            $('.wizard-progress-step').each(function() {
                const step = parseInt($(this).attr('data-step'), 10);
                $(this).removeClass('active complete');
                if (step < motorIndex) {
                    $(this).addClass('complete');
                } else if (step === motorIndex) {
                    $(this).addClass('active');
                }
            });

            $('.wizard-position-btn').each(function() {
                const pos = parseInt($(this).attr('data-position'), 10);
                const isAssigned = Object.values(wizardState.motorPositions).includes(pos);
                if (!isAssigned) {
                    $(this).addClass('waiting');
                }
            });
        }

        function startMotorPulse(motorIndex) {
            // Three short twitches with a pause, repeating
            // ON 20ms, OFF 20ms, ON 20ms, OFF 20ms, ON 20ms, OFF 700ms (800ms cycle)
            // Safety: every tick defaults to OFF unless inside an ON window
            var spinValue = Math.round(FC.MISC.mincommand + 0.15 * (FC.MISC.maxthrottle - FC.MISC.mincommand));
            var stopped = FC.MISC.mincommand;
            var startTime = Date.now();
            var CYCLE = 800;

            sendMotorValues(motorIndex, spinValue);
            wizardState.locateInterval = setInterval(function() {
                var elapsed = (Date.now() - startTime) % CYCLE;
                // ON windows: [0,20), [40,60), [80,100)
                var isOn = (elapsed < 20) || (elapsed >= 40 && elapsed < 60) || (elapsed >= 80 && elapsed < 100);
                sendMotorValues(motorIndex, isOn ? spinValue : stopped);
            }, 10);
        }

        function startLocatingMotor(motorIndex) {
            updateWizardProgress(motorIndex);
            stopMotors();
            startMotorPulse(motorIndex);
        }

        function onPositionClicked(positionIndex) {
            if (!wizardState.isActive) return;

            stopMotors();

            // Record this motor's position
            wizardState.motorPositions[wizardState.currentMotor] = positionIndex;

            // Update the button to show the motor number
            const $btn = $(`#wizardPos${positionIndex}`);
            $btn.removeClass('waiting').addClass('assigned');
            $btn.find('.position-label').text(wizardState.currentMotor + 1);

            // Remove waiting state from all buttons
            $('.wizard-position-btn').removeClass('waiting');

            // Move to next motor or complete
            wizardState.currentMotor++;

            if (wizardState.currentMotor >= currentMixerPreset.motorMixer.length) {
                // All motors identified
                wizardComplete();
            } else {
                // Start locating next motor
                startLocatingMotor(wizardState.currentMotor);
            }
        }

        function wizardComplete() {
            wizardState.isActive = false;

            // Mark all progress steps complete
            $('.wizard-progress-step').removeClass('active').addClass('complete');

            $('#wizard-progress').addClass('is-hidden');
            $('#wizard-complete').removeClass('is-hidden');
        }

        // Position button click handler — delegated so it works on dynamically generated buttons
        $('.wizard-motor-preview').on('click', '.wizard-position-btn', function() {
            if (!$(this).hasClass('waiting')) return;
            const positionIndex = parseInt($(this).attr('data-position'), 10);
            onPositionClicked(positionIndex);
        });

        // Start button click handler
        $('#wizard-start-button').on('click', function() {
            if (wizardState.isActive) return;
            wizardState.isActive = true;
            wizardState.currentMotor = 0;
            wizardState.motorPositions = {};

            $('#wizard-intro').addClass('is-hidden');
            $('#wizard-progress').removeClass('is-hidden');

            // Disable DShot beeper so it doesn't twitch all motors during locate
            mspHelper.getSetting('dshot_beeper_enabled').then(function(setting) {
                if (setting) {
                    wizardState.savedDshotBeeper = setting.value;
                    if (setting.value) {
                        mspHelper.setSetting('dshot_beeper_enabled', 0, function() {
                            startLocatingMotor(0);
                        });
                        return;
                    }
                }
                startLocatingMotor(0);
            }).catch(function() {
                startLocatingMotor(0);
            });
        });

        // Emergency stop button click handler
        $('#wizard-stop-button').on('click', function() {
            stopMotors();
            motorWizardModal.close();
        });

        // Apply button click handler
        $('#wizard-apply-button').on('click', function() {
            // Build motor rules from wizard results
            FC.MOTOR_RULES.flush();

            const numMotors = currentMixerPreset.motorMixer.length;
            for (let motorIndex = 0; motorIndex < numMotors; motorIndex++) {
                const positionIndex = wizardState.motorPositions[motorIndex];
                const r = currentMixerPreset.motorMixer[positionIndex];

                FC.MOTOR_RULES.put(
                    new MotorMixRule(
                        r.getThrottle(),
                        r.getRoll(),
                        r.getPitch(),
                        r.getYaw()
                    )
                );
            }

            renderMotorMixRules();
            FC.OUTPUT_MAPPING.invalidateDirectAssignment();
            renderOutputMapping();

            motorWizardModal.close();
            saveAndReboot();
        });

        // Reset wizard when modal opens
        motorWizardModal.options.onOpen = function() {
            const positions = getMotorPositions(currentMixerPreset.image);
            if (!positions) {
                motorWizardModal.close();
                return;
            }
            resetWizard(positions.length);

            // Update preview image
            const $wizardImg = $('#wizard-preview-img');
            const $mainImg = $('#motor-mixer-preview-img');
            if ($mainImg.attr('src')) {
                $wizardImg.attr('src', $mainImg.attr('src'));
            }

            buildPositionButtons(positions);
        };

        // Clean up when modal closes
        motorWizardModal.options.onClose = function() {
            stopMotors();
            wizardState.isActive = false;

            // Restore DShot beeper if it was enabled before the wizard
            if (wizardState.savedDshotBeeper) {
                mspHelper.setSetting('dshot_beeper_enabled', wizardState.savedDshotBeeper);
                wizardState.savedDshotBeeper = null;
            }
        };

        const updateMotorDirection = function () {
            let motorDirectionCheckbox = $('input[name=motor_direction_inverted]:checked');
            // the platform shown: a VTOL locked in hover shows its airplane preset, which has no *_reverse image
            const isReversed = motorDirectionCheckbox.val() == 1 && isHoverPlatform(shownPlatform());

            import(`./../resources/motor_order/${currentMixerPreset.image}${isReversed ? "_reverse" : ""}.svg`).then(({default: path}) => {
                const $img = $('.mixerPreview img');
                $img.attr('src', path);
                // Wait for image to load before positioning motor numbers
                $img.off('load.motorNumbers').on('load.motorNumbers', function() {
                    labelMotorNumbers();
                });
                // If image is already cached, load event won't fire, so check complete
                if ($img[0].complete) {
                    labelMotorNumbers();
                }
            });

            renderOutputMapping();
        };

        $("#motor_direction_inverted").on('change', updateMotorDirection);
        $("#motor_direction_normal").on('change', updateMotorDirection);

        $platformSelect.find("*").remove();

        for (let i in platforms) {
            if (platforms.hasOwnProperty(i)) {
                let p = platforms[i];
                if (p.id == PLATFORM.TRICOPTER) continue;
                $platformSelect.append('<option value="' + p.id + '">' + p.name + '</option>');
            }
        }

        $platformSelect.on('change', function () {
            choosePlatform(Number.parseInt($platformSelect.val(), 10));
            currentPlatform = platform.getById(FC.MIXER_CONFIG.platformType);

            var $platformSelectParent = $platformSelect.parent('.select');

            fillMixerPreset();
            $mixerPreset.trigger('change');
        });

        currentPlatform = platform.getById(FC.MIXER_CONFIG.platformType);
        $platformSelect.val(isHoverPlatform(shownPlatform()) ? PLATFORM.MULTIROTOR : shownPlatform()).trigger('change');
        $platformSelect.add($mixerPreset).prop('disabled', vtolView.locked);

        // Which profile of a VTOL is active, above the platform, which is the airplane's in either.
        // The tab is loaded again when the FC changes the profile (GUI.updateProfileChange)
        $('#mixerVtolMode').toggleClass('is-hidden', !vtolView.mode).html(vtolModeText(vtolView));

        $mixerPreset.on('change', function (event) {
            const presetId = parseInt($mixerPreset.val(), 10);
            currentMixerPreset = mixer.getById(presetId);
            // not when the tab fills the menu: that is no choice of the user
            if (event.originalEvent) choosePresetPlatform(currentMixerPreset);
            currentPlatform = platform.getById(FC.MIXER_CONFIG.platformType);

            FC.MIXER_CONFIG.appliedMixerPreset = presetId;

            const wizardSupported = getMotorPositions(currentMixerPreset.image) !== null;
            $("#mixer-wizard-gui_box").toggleClass("is-hidden", !wizardSupported);

            // a VTOL preset has rules in both mixer profiles: only the servo wizard writes them
            const vtol = !!currentMixerPreset.vtol;
            const loaded = vtol ? !!servoWizard.previewBuild() : currentMixerPreset.id == loadedMixerPresetID;
            // in the hover profile of a VTOL the mode line says it all (#mixerVtolMode)
            const airplane = FC.MIXER_CONFIG.platformType == PLATFORM.AIRPLANE;
            const message = vtol ? 'mixerVtolUseWizard' : 'mixerNotLoaded';
            // the key as well: i18n.localize() runs after this and on a change of language
            $("#needToUpdateMixerMessage").data('i18n', message).html(i18n.getMessage(message))
                .toggleClass("is-hidden", !airplane || loaded);
            $('#load-and-apply-mixer-button').parent().toggleClass("is-hidden", vtol);

            // a locked VTOL shows an airplane: no motor direction, its motor rules carry the spin
            if (isHoverPlatform(shownPlatform())) {
                $('#motor_direction_container').removeClass("is-hidden");
                $('#platform-type').parent('.select').removeClass('no-bottom-border');
            } else {
                $('#motor_direction_container').addClass("is-hidden");
                $('#platform-type').parent('.select').addClass('no-bottom-border');
            }

            if (!isHoverPlatform(FC.MIXER_CONFIG.platformType)) {
                FC.EZ_TUNE.enabled = 0;
                mspHelper.saveEzTune();
            }

            updateMotorDirection();
            servoWizard.updateVisibility();
            servoDeflections.updateVisibility();
        });

        if (FC.MIXER_CONFIG.appliedMixerPreset > -1) {
            loadedMixerPresetID = FC.MIXER_CONFIG.appliedMixerPreset;
            $("#needToUpdateMixerMessage").addClass("is-hidden");
            $mixerPreset.val(FC.MIXER_CONFIG.appliedMixerPreset).trigger('change');
        } else {
            // the menu lists the multirotor presets first: a tricopter gets its own
            const first = mixer.getByPlatform(FC.MIXER_CONFIG.platformType)[0];
            if (first) $mixerPreset.val(first.id);
            $mixerPreset.trigger('change');
        }

        // Re-run after settings load, since configureInputs() is async.
        settingsPromise.then(() => updateMotorDirection());

        modal = new jBox('Modal', {
            width: 480,
            height: 240,
            closeButton: 'title',
            animation: false,
            attach: $('#load-and-apply-mixer-button'),
            title: i18n.getMessage("mixerApplyModalTitle"),
            content: $('#mixerApplyContent')
        });

        servoTargetWarningModal = new jBox('Modal', {
            width: 480,
            height: 200,
            closeButton: 'title',
            animation: false,
            title: i18n.getMessage("servoMixRuleInvalidServoTargetTitle"),
            content: $('#servoTargetWarningContent')
        });

        $('#execute-button').on('click', function () {
            choosePresetPlatform(currentMixerPreset); // the preset loaded is chosen, also one the tab kept
            loadedMixerPresetID = currentMixerPreset.id;
            mixer.loadServoRules(FC, currentMixerPreset);
            mixer.loadMotorRules(FC, currentMixerPreset);
            FC.MIXER_CONFIG.hasFlaps = (currentMixerPreset.hasFlaps === true) ? true : false;
            renderServoMixRules();
            renderMotorMixRules();
            renderOutputMapping();
            modal.close();
            saveAndReboot();
        });

        $servoMixTableBody.on('click', "[data-role='role-servo-delete']", function (event) {
            FC.SERVO_RULES.drop($(event.currentTarget).attr("data-index"));
            renderServoMixRules();
            FC.OUTPUT_MAPPING.invalidateDirectAssignment();
            renderOutputMapping();
        });

        $motorMixTableBody.on('click', "[data-role='role-motor-delete']", function (event) {
            FC.MOTOR_RULES.drop($(event.currentTarget).attr("data-index"));
            renderMotorMixRules();
            FC.OUTPUT_MAPPING.invalidateDirectAssignment();
            renderOutputMapping();
        });

        $servoMixTableBody.on('change', "input", function (event) {
            renderOutputMapping();
        });

        $("[data-role='role-servo-add']").on('click', function () {
            if (FC.SERVO_RULES.hasFreeSlots()) {
                FC.SERVO_RULES.put(new ServoMixRule(FC.SERVO_RULES.getNextUnusedIndex(), 0, 100, 0));
                renderServoMixRules();
                FC.OUTPUT_MAPPING.invalidateDirectAssignment();
                renderOutputMapping();
            }
        });

        $("[data-role='role-motor-add']").on('click', function () {
            if (FC.MOTOR_RULES.hasFreeSlots()) {
                FC.MOTOR_RULES.put(new MotorMixRule(1, 0, 0, 0));
                renderMotorMixRules();
                FC.OUTPUT_MAPPING.invalidateDirectAssignment();
                renderOutputMapping();
            }
        });

        $("[data-role='role-logic-conditions-open']").on('click', function () {
            // the servo wizard's conditions locked and labelled, as in the Programming tab
            applyWizardLcOwners(FC.LOGIC_CONDITIONS, store, FC, i18n);
            FC.LOGIC_CONDITIONS.open();
        });

        $('#save-button').on('click', saveAndReboot);

        renderServoMixRules();
        renderMotorMixRules();

        renderOutputTable();
        renderOutputMapping();

        // Attempt to enhance output preview with firmware-authoritative assignments.
        // Tab is already functional above; this re-renders if/when firmware responds.
        // The settled guard handles the edge case of a malformed packet causing no callback.
        {
            let settled = false;
            const onOutputAssignmentLoaded = function() {
                if (settled) return;
                settled = true;
                renderOutputMapping();
            };
            mspHelper.loadOutputAssignment(onOutputAssignmentLoaded);
            setTimeout(onOutputAssignmentLoaded, 2000);
        }

        FC.LOGIC_CONDITIONS.init($('#logic-wrapper'));

        i18n.localize();;

        interval.add('logic_conditions_pull', getLogicConditionsStatus, 350);

        // configureInputs() populates radio buttons asynchronously via MSP.
        // The synchronous $mixerPreset.trigger('change') above fires before
        // those requests complete, so re-run once the real values are in.
        settingsPromise.then(() => updateMotorDirection())
            .catch((error) => console.error('Settings load failed, motor direction not updated:', error));

        GUI.content_ready(callback);

        servoWizard.resume().catch((error) => console.error('servo wizard resume failed:', error));
    }

    function getLogicConditionsStatus() {
        mspHelper.loadLogicConditionsStatus(onStatusPullDone);
    }

    function onStatusPullDone() {
        FC.LOGIC_CONDITIONS.update(FC.LOGIC_CONDITIONS_STATUS);
    }

};

// The servo wizard and the deflections page restore the FC before the tab is left (and the
// disconnect waits for it)
mixerTab.holdsConnection = () => servoWizard.holdsConnection() || servoDeflections.holdsConnection();

mixerTab.cleanup = function (callback) {
    // the servo wizard's motor step: no motor twitches on while the cleanups below wait
    servoWizard.stopMotors();
    mixerPreview3d.dispose();
    servoDeflections.cleanup(() => servoWizard.cleanup(function () {
        //delete modal;
        //delete motorWizardModal;
        // the open "Rebooting" dialog of GUI.handleReconnect stays: the cleanup runs again when the connection closes
        $('.jBox-wrapper').not(':visible:has(#modal-reconnect)').remove();
        if (callback) callback();
    }));
};

export default mixerTab;
