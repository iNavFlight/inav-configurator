'use strict';

import semver from 'semver';

import GUI from './gui';
import MSP from './msp';
import FC from './fc';
import MSPCodes from './msp/MSPCodes';
import mspHelper from './msp/MSPHelper';
import { ConnectionType, Connection } from './connection/connection';
import connectionFactory from './connection/connectionFactory';
import CONFIGURATOR from './data_storage';
import  { PortHandler } from './port_handler';
import { requestDfuPermission } from './web/dfu';
import ConnectionWebSerial from './connection/connectionWebSerial';
import i18n from './../js/localization';
import interval from './intervals';
import periodicStatusUpdater from './periodicStatusUpdater';
import mspQueue from './serial_queue';
import timeout from './timeouts';
import defaultsDialog from './defaults_dialog';
import { SITLProcess } from './sitl';
import update from './globalUpdates';
import BitHelper from './bitHelper';
import jBox from 'jbox';
import groundstation from './groundstation';
import ltmDecoder from './ltmDecoder';
import createLtmProtocolGate from './ltmProtocolGate';
import mspDeduplicationQueue from './msp/mspDeduplicationQueue';
import store from './store';
import dialog from './dialog';
import { isServoTesterUnsupportedByTarget, isServoTesterOnlyFirmware } from './servoTester';
import cliTab from '../tabs/cli';
import javascriptProgrammingTab from '../tabs/javascript_programming';

var SerialBackend = (function () {

    var publicScope = {},
        privateScope = {};

    privateScope.isDemoRunning = false;

    privateScope.isWirelessMode = false;

    privateScope.reopenTab = null;

    privateScope.servoTester = {
        requested: false,   // the session was started with the Servo Tester button; survives the reboot into it
        rebootSent: false,  // one reboot into the tester per click
        active: false,      // the board runs the tester and its view is open
        remindOnClose: false, // the board left behind has no other firmware than the tester
    };

    privateScope.ltmProtocolGate = createLtmProtocolGate({
        ltmDecoder,
        wasMspReceiving: function () {
            return MSP.wasEverReceiving();
        },
        activateGroundstation: function () {
            groundstation.activate($('#main-wrapper'));
        }
    });

    /*
     * Handle "Wireless" mode with strict queueing of messages
     */
    publicScope.init = function() {

        privateScope.$port = $('#port'),
        privateScope.$baud = $('#baud'),
        publicScope.$portOverride = $('#port-override'),
        mspHelper.setSensorStatusEx(privateScope.sensor_status_ex);

        $('#wireless-mode').on('change', function () {
            var $this = $(this);

            if ($this.is(':checked')) {
                mspQueue.setLockMethod('hard');
            } else {
                mspQueue.setLockMethod('soft');
            }
        });

        GUI.handleReconnect = function (reopenLastTab = true) {

            let modal = new jBox('Modal', {
                width: 400,
                height: 120,
                animation: false,
                closeOnClick: false,
                closeOnEsc: false,
                content: '<div id="modal-reconnect"><div data-i18n="deviceRebooting">Device - <span style="color: red">Rebooting</span></div></div>'
            }).open();

            if (typeof reopenLastTab === 'boolean') {
                const $anchor = $('#tabs > ul li.active a');
                privateScope.reopenTab = reopenLastTab && $anchor.length ? $anchor : null;
            } else {
                // Callers may pass an <a> or an <li>; normalize to the <a> element
                const $el = reopenLastTab ? $(reopenLastTab) : null;
                if ($el) {
                    const anchor = $el.is('a') ? $el : $('a', $el);
                    privateScope.reopenTab = anchor.length ? anchor : null;
                } else {
                    privateScope.reopenTab = null;
                }
            }

            /*
            Disconnect
            */
            setTimeout(function () {
                privateScope.reConnect();
            }, 100);

            /*
            Connect again
            */
            setTimeout(function start_connection() {
                modal.close();
                privateScope.reConnect();
            }, 5000);
        };


        GUI.updateManualPortVisibility = function(){
            // No option may be selected (jQuery .val() with a value that has no <option>
            // clears the selection); .data() of that empty match is undefined.
            var portData = privateScope.$port.find('option:selected').data() || {};
            if (portData.isManual || portData.isTcp || portData.isUdp) {
                $('#port-override-option').show();
            }
            else {
                $('#port-override-option').hide();
            }

            if (portData.isTcp || portData.isUdp) {
                $('#port-override-label').text("IP:Port");
            } else {
                $('#port-override-label').text("Port");
            }

            if (portData.isDFU || portData.isBle || portData.isTcp || portData.isUdp || portData.isSitl) {
                privateScope.$baud.hide();
            }
            else {
                privateScope.$baud.show();
            }

            if (portData.isBle || portData.isTcp || portData.isUdp || portData.isSitl) {
                $('.tab_firmware_flasher').hide();
            } else {
                $('.tab_firmware_flasher').show();
            }
            var type = ConnectionType.Serial;
            if (portData.isBle) {
                type = ConnectionType.BLE;
            } else if (portData.isSitl && globalThis.__INAV_BROWSER_BUILD__) {
                // Browser build talks to WASM SITL in-process via ccall, not TCP.
                type = ConnectionType.serialEXT;
            } else if (portData.isTcp || portData.isSitl) {
                type = ConnectionType.TCP;
            } else if (portData.isUdp) {
                type = ConnectionType.UDP;
            }
            CONFIGURATOR.connection = connectionFactory(type, CONFIGURATOR.connection);

        };

        GUI.updateManualPortVisibility();

        publicScope.$portOverride.on('change', function () {
            store.set('portOverride', publicScope.$portOverride.val());
        });

        publicScope.$portOverride.val(store.get('portOverride', ''));

        privateScope.$port.on('change', function (target) {
            var portData = privateScope.$port.find('option:selected').data() || {};
            if (portData.isDfuPermission) {
                requestDfuPermission().then(() => PortHandler.check_usb_devices());
            }
            if (privateScope.$port.val() === ConnectionWebSerial.CHOOSE_PORT_ID) {
                // Deferred one tick so the select's own native dropdown has
                // fully closed before requestPort() tries to open a new native
                // popup - opening it synchronously here can be silently
                // dropped by the OS while the previous popup is still
                // tearing down. User activation survives this; its window is
                // several seconds, not one task.
                setTimeout(() => {
                    privateScope.servoTester.requested = false;
                    privateScope.reopenTab = null;
                    privateScope.reConnect();
                }, 0);
            }
            GUI.updateManualPortVisibility();
        });

    $('#connectbutton a.connect').on('click', () => {
        if (GUI.connected_to === false && GUI.connecting_to === false) {
            privateScope.servoTester.requested = false;
        }
        privateScope.reopenTab = null;
        privateScope.reConnect()
    });

    // Tabs remove every .jBox-wrapper when they are left: a new dialog each time, its content is in one only while it is open
    const servoTesterContent = $('#servoTesterConfirmContent');
    let servoTesterModal = null;
    $('#servotesterbutton a.connect').on('click', () => {
        if (servoTesterModal?.isOpen) {
            return;
        }
        servoTesterModal = new jBox('Modal', {
            width: 480,
            height: 240,
            closeButton: 'title',
            animation: false,
            fade: 0,
            closeOnClick: false,
            title: i18n.getMessage('servoTester'),
            content: servoTesterContent,
            onClose: () => servoTesterContent.css({ display: 'none' }).appendTo('body'),
            onCloseComplete: () => servoTesterModal.destroy()
        });
        servoTesterModal.open();
    });
    $('#servotester-no').on('click', () => servoTesterModal.close());
    $('#servotester-yes').on('click', () => {
        if (!servoTesterModal.isOpen) { // already answered
            return;
        }
        servoTesterModal.close();
        if (GUI.connected_to === false && GUI.connecting_to === false) {
            privateScope.servoTester.requested = true;
            privateScope.servoTester.rebootSent = false;
            privateScope.reopenTab = null;
            privateScope.reConnect();
        }
    });

    privateScope.reConnect = function() {
        if (groundstation.isActivated()) {
            groundstation.deactivate();
        }

        if (GUI.connect_lock != true) { // GUI control overrides the user control

                // Use the real connection state, not a toggle flag that competing
                // async aborts could desync.
                const isIdle = (GUI.connected_to === false) && (GUI.connecting_to === false);
                var selected_baud = parseInt(privateScope.$baud.val());
                var selected_port = PortHandler.selected_port_name(privateScope.$port, publicScope.$portOverride);

                // The demo SITL restarts itself into the servo tester. A new process would start without it.
                const demoRebooting = selected_port == 'sitl-demo' && privateScope.servoTester.requested
                    && privateScope.servoTester.rebootSent && !privateScope.servoTester.active;

                if (selected_port === 'DFU') {
                    GUI.log(i18n.getMessage('dfu_connect_message'));
                }
                else if (isIdle && selected_port === null) {
                    // No option selected: nothing to connect to. Disconnecting still works.
                    console.log('No port selected, not connecting');
                }
                else if (selected_port != '0') {
                    if (isIdle) {
                        console.log('Connecting to: ' + selected_port);
                        GUI.connecting_to = selected_port;

                        // Clear leftover MSP state so a fast reconnect isn't
                        // blocked by a previous session's retrying requests.
                        mspQueue.flush();
                        mspQueue.freeHardLock();
                        mspQueue.freeSoftLock();
                        mspDeduplicationQueue.flush();
                        MSP.disconnect_cleanup();
                        privateScope.ltmProtocolGate.reset();

                        // lock port select & baud while we are connecting / connected
                        $('#port, #baud, #delay').prop('disabled', true);
                        $('#connectbutton a.connect_state').text(i18n.getMessage('connecting'));
                        $('#servotesterbutton').hide();

                        if (selected_port == 'tcp' || selected_port == 'udp') {
                            CONFIGURATOR.connection.connect(publicScope.$portOverride.val(), {}, privateScope.onOpen);
                        } else if (selected_port == 'sitl' && globalThis.__INAV_BROWSER_BUILD__) {
                            // WASM SITL must already be running (started from the SITL
                            // tab); connectionExt reports a clean failure via onOpen
                            // if it isn't, same as a native SITL not listening on TCP.
                            CONFIGURATOR.connection.connect(0, {}, privateScope.onOpen);
                        } else if (selected_port == 'sitl' || demoRebooting) {
                            CONFIGURATOR.connection.connect("127.0.0.1:5760", {}, privateScope.onOpen);
                        } else if (selected_port == 'sitl-demo') {
                            SITLProcess.stop();
                            SITLProcess.start("demo.bin");
                            this.isDemoRunning = true;

                            // Wait 1 sec until SITL is ready
                            setTimeout(() => {
                                CONFIGURATOR.connection.connect("127.0.0.1:5760", {}, privateScope.onOpen);
                            }, 1000);
                        } else {
                            CONFIGURATOR.connection.connect(selected_port, {bitrate: selected_baud}, privateScope.onOpen);
                        }
                    } else {
                        // Check for unsaved changes in JavaScript Programming tab
                        if (GUI.active_tab === javascriptProgrammingTab &&
                            javascriptProgrammingTab.isDirty) {
                            // confirmDiscard clears isDirty, so the landing-tab switch after disconnect does not prompt again
                            javascriptProgrammingTab.confirmDiscard().then(leave => {
                                if (leave && (GUI.connected_to !== false || GUI.connecting_to !== false)) {
                                    privateScope.reConnect();
                                }
                            });
                            return;
                        }

                        if (this.isDemoRunning && !demoRebooting) {
                            SITLProcess.stop();
                            this.isDemoRunning = false;
                        }

                        var wasConnected = CONFIGURATOR.connectionValid;

                        timeout.killAll();
                        interval.killAll(['global_data_refresh', 'msp-load-update']);

                        if (CONFIGURATOR.cliActive) {
                            GUI.tab_switch_cleanup(finishDisconnect);
                        } else if (privateScope.servoTester.active) {
                            GUI.tab_switch_cleanup(() => privateScope.leaveServoTester(finishDisconnect));
                        } else {
                            GUI.tab_switch_cleanup();
                            finishDisconnect();

                        }

                        function finishDisconnect() {
                            GUI.tab_switch_in_progress = false;
                            CONFIGURATOR.connectionValid = false;
                            GUI.connected_to = false;
                            GUI.connecting_to = false;
                            GUI.allowedTabs = GUI.defaultAllowedTabsWhenDisconnected.slice();

                            /*
                            * Flush
                            */
                            mspQueue.flush();
                            mspQueue.freeHardLock();
                            mspQueue.freeSoftLock();
                            mspDeduplicationQueue.flush();

                            CONFIGURATOR.connection.disconnect(privateScope.onClosed);
                            MSP.disconnect_cleanup();
                            privateScope.ltmProtocolGate.reset();

                            // Left open, it would write its defaults to the next board, also in the servo tester
                            $('#defaults-wrapper').hide();

                            // Reset various UI elements
                            $('span.i2c-error').text(0);
                            $('span.cycle-time').text(0);
                            $('span.cpu-load').text('');

                            // unlock port select & baud
                            privateScope.$port.prop('disabled', false);
                            privateScope.$baud.prop('disabled', false);

                            // reset connect / disconnect button
                            $('#connectbutton a.connect').removeClass('active');
                            $('#connectbutton a.connect_state').text(i18n.getMessage('connect'));
                            $('#servotesterbutton').show();

                            // reset active sensor indicators
                            privateScope.sensor_status(0);

                            if (wasConnected) {
                                // detach listeners and remove element data
                                $('#content').empty();
                            }

                            $('#tabs .tab_landing a').trigger( "click" );
                        }
                    }
                }
            }
        }

        PortHandler.initialize();
    }

    privateScope.onValidFirmware = function ()
    {
    MSP.send_message(MSPCodes.MSP_BUILD_INFO, false, false, function () {

        GUI.log(i18n.getMessage('buildInfoReceived', [FC.CONFIG.buildInfo]));

        MSP.send_message(MSPCodes.MSP_BOARD_INFO, false, false, function () {

            GUI.log(i18n.getMessage('boardInfoReceived', [FC.CONFIG.boardIdentifier, FC.CONFIG.boardVersion]));

            MSP.send_message(MSPCodes.MSP_UID, false, false, function () {

                GUI.log(i18n.getMessage('uniqueDeviceIdReceived', [FC.CONFIG.uid[0].toString(16) + FC.CONFIG.uid[1].toString(16) + FC.CONFIG.uid[2].toString(16)]));

                if (privateScope.servoTester.requested) {
                    privateScope.startServoTester();
                    return;
                }

                if (isServoTesterOnlyFirmware(FC.CONFIG.capabilities)) {
                    privateScope.refuseConnection('servoTesterOnlyFirmware');
                    return;
                }

                // continue as usually
                CONFIGURATOR.connectionValid = true;
                GUI.allowedTabs = GUI.defaultAllowedTabsWhenConnected.slice();
                privateScope.onConnect();

                defaultsDialog.init().then( () => {

                    if (privateScope.reopenTab) {
                        privateScope.reopenTab.trigger('click');
                    } else {
                        $(`#tabs ul.mode-connected .tab_setup a`).trigger('click');
                    }

                    update.firmwareVersion();
                }).catch(console.error);
            });
        });
    });
}

    /*
     * Servo tester session: reboot the board into the tester once and open the
     * tester view after the reconnect. A board still in the tester is rebooted as
     * well, it holds pulses the view does not know. The tester lasts until the
     * next reset; disconnecting reboots the board normally.
     */
    privateScope.startServoTester = function () {
        if (isServoTesterUnsupportedByTarget(FC.CONFIG.capabilities)) {
            privateScope.refuseConnection('servoTesterTargetNotSupported');
            return;
        }

        MSP.send_message(MSPCodes.MSP2_INAV_SERVO_TESTER, false, false, function () {
            if (!FC.SERVO_TESTER.supported) {
                privateScope.refuseConnection('servoTesterNotSupported');
            } else if (!privateScope.servoTester.rebootSent) {
                privateScope.servoTester.rebootSent = true;
                GUI.log(i18n.getMessage('servoTesterRebooting'));
                MSP.send_message(MSPCodes.MSP2_INAV_SERVO_TESTER_REBOOT, false, false, function () {
                    GUI.handleReconnect(false);
                });
            } else if (FC.SERVO_TESTER.active) {
                privateScope.enterServoTester();
            } else {
                // The board refuses the reboot while armed
                privateScope.refuseConnection('servoTesterStartFailed');
            }
        });
    };

    privateScope.enterServoTester = function () {
        privateScope.servoTester.active = true;
        CONFIGURATOR.connectionValid = true;
        GUI.allowedTabs = ['servo_tester'];
        // Before onConnect(): a tab switch flushes the MSP queue and its requests with it
        $('#tabs ul.mode-connected .tab_servo_tester a').trigger('click');
        privateScope.onConnect();
        update.firmwareVersion();
    };

    privateScope.refuseConnection = function (messageKey) {
        privateScope.servoTester.requested = false;
        const message = i18n.getMessage(messageKey);
        GUI.log(message);
        $('#connectbutton a.connect').trigger('click'); // disconnect
        dialog.alert(message);
    };

    privateScope.leaveServoTester = function (done) {
        privateScope.servoTester.active = false;
        privateScope.servoTester.remindOnClose = isServoTesterOnlyFirmware(FC.CONFIG.capabilities);
        // A normal reboot ends the tester. Without an answer (cable pulled) close anyway.
        timeout.add('servo_tester_leave', done, 1000);
        MSP.send_message(MSPCodes.MSP_SET_REBOOT, false, false, function () {
            timeout.remove('servo_tester_leave');
            done();
        });
    };

    privateScope.onInvalidFirmwareVariant = function ()
    {
        GUI.log(i18n.getMessage('firmwareVariantNotSupported'));
        CONFIGURATOR.connectionValid = true; // making it possible to open the CLI tab
        GUI.allowedTabs = ['cli'];
        privateScope.onConnect();
        $('#tabs .tab_cli a').trigger( "click" );
    }

    privateScope.onInvalidFirmwareVersion = function ()
    {
        GUI.log(i18n.getMessage('firmwareVersionNotSupported', [CONFIGURATOR.minfirmwareVersionAccepted, CONFIGURATOR.maxFirmwareVersionAccepted]));
        CONFIGURATOR.connectionValid = true; // making it possible to open the CLI tab
        GUI.allowedTabs = ['cli'];
        privateScope.onConnect();
        $('#tabs .tab_cli a').trigger( "click" );
    }

    privateScope.onBleNotSupported = function () {
        GUI.log(i18n.getMessage('connectionBleNotSupported'));
        CONFIGURATOR.connection.abort();
    }


    privateScope.onOpen = function (openInfo) {

        if (FC.restartRequired) {
            GUI.log("<span style='color: red; font-weight: bolder'><strong>" + i18n.getMessage("illegalStateRestartRequired") + "</strong></span>");
            $('#connectbutton a.connect').trigger( "click" ); // disconnect
            return;
        }

        if (openInfo) {
            // update connected_to
            GUI.connected_to = GUI.connecting_to;

            // reset connecting_to
            GUI.connecting_to = false;

            GUI.log(i18n.getMessage('serialPortOpened', [openInfo.connectionId]));

            // save selected port if the port differs
            var last_used_port = store.get('last_used_port', false);
            if (last_used_port) {
                if (last_used_port != GUI.connected_to) {
                    // last used port doesn't match the one found in local db, we will store the new one
                    store.set('last_used_port', GUI.connected_to);
                }
            } else {
                // variable isn't stored yet, saving
                store.set('last_used_port', GUI.connected_to);
            }


            store.set('last_used_bps', CONFIGURATOR.connection.bitrate);
            store.set('wireless_mode_enabled', $('#wireless-mode').is(":checked"));

            // Reset state BEFORE adding receive listeners to ensure any
            // garbage bytes or boot messages don't corrupt the MSP decoder
            FC.resetState();
            MSP.disconnect_cleanup();
            privateScope.ltmProtocolGate.reset();

            CONFIGURATOR.connection.addOnReceiveListener(publicScope.read_serial);
            CONFIGURATOR.connection.addOnReceiveListener(publicScope.read_ltm);

            // disconnect after 10 seconds with error if we don't get IDENT data
            timeout.add('connecting', function () {

                //As we add LTM listener, we need to invalidate connection only when both protocols are not listening!
                if (!CONFIGURATOR.connectionValid && !ltmDecoder.isReceiving()) {
                    GUI.log(i18n.getMessage('noConfigurationReceived'));

                        mspQueue.flush();
                        mspQueue.freeHardLock();
                        mspQueue.freeSoftLock();
                        mspDeduplicationQueue.flush();
                        CONFIGURATOR.connection.emptyOutputBuffer();

                    $('#connectbutton a.connect').click(); // disconnect
                }
            }, 10000);

            // LTM is only a fallback for an LTM-only connection. Once MSP has
            // been validated, its payloads (including raw dataflash blocks)
            // must never be interpreted as LTM telemetry.
            interval.add('ltm-connection-check', function () {
                privateScope.ltmProtocolGate.activateGroundstationIfLtmOnly();
            }, 1000);

            // request configuration data. Start with MSPv1 and
            // upgrade to MSPv2 if possible.
            MSP.protocolVersion = MSP.constants.PROTOCOL_V2;
            MSP.send_message(MSPCodes.MSP_API_VERSION, false, false, function () {

                if (FC.CONFIG.apiVersion === "0.0.0") {
                    GUI.log("<span style='color: red; font-weight: bolder'><strong>" + i18n.getMessage("illegalStateRestartRequired") + "</strong></span>");
                    FC.restartRequired = true;
                    return;
                }

                GUI.log(i18n.getMessage('apiVersionReceived', [FC.CONFIG.apiVersion]));

                MSP.send_message(MSPCodes.MSP_FC_VARIANT, false, false, function () {
                    if (FC.CONFIG.flightControllerIdentifier == 'INAV') {
                        MSP.send_message(MSPCodes.MSP_FC_VERSION, false, false, function () {

                            GUI.log(i18n.getMessage('fcInfoReceived', [FC.CONFIG.flightControllerIdentifier, FC.CONFIG.flightControllerVersion]));
                            if (semver.gte(FC.CONFIG.flightControllerVersion, CONFIGURATOR.minfirmwareVersionAccepted) && semver.lt(FC.CONFIG.flightControllerVersion, CONFIGURATOR.maxFirmwareVersionAccepted)) {
                                if (CONFIGURATOR.connection.type == ConnectionType.BLE && semver.lt(FC.CONFIG.flightControllerVersion, "5.0.0")) {
                                    privateScope.onBleNotSupported();
                                } else {
                                    mspHelper.getCraftName(function(name) {
                                        if (name) {
                                            FC.CONFIG.name = name;
                                        }
                                        privateScope.onValidFirmware();
                                    });
                                }
                            } else  {
                                privateScope.onInvalidFirmwareVersion();
                            }
                        });
                    } else {
                        privateScope.onInvalidFirmwareVariant();
                    }
                });
            });
        } else {
            console.log('Failed to open serial port');
            GUI.log(i18n.getMessage('serialPortOpenFail'));

            // Clear connecting state so the button reflects "disconnected".
            GUI.connecting_to = false;
            GUI.connected_to = false;

            var $connectButton = $('#connectbutton');

            $connectButton.find('.connect_state').text(i18n.getMessage('connect'));
            $connectButton.find('.connect').removeClass('active');
            $('#servotesterbutton').show();

            // unlock port select & baud
            $('#port, #baud, #delay').prop('disabled', false);
        }
    }

    // The servo tester leaves the battery voltage and the disconnect button on screen, nothing else
    privateScope.toggleForServoTester = function () {
        const active = privateScope.servoTester.active;
        $('.tab_container, #log, #status-bar, #options, .logo_text, .logo_text_firmware, .bottomStatusIcons').toggle(!active);
        if (active) {
            $('#sensor-status, #dataflash_wrapper_global, #profiles_wrapper_global, #portsinput').hide();
        }
    };

    privateScope.onConnect = function () {
        timeout.remove('connecting'); // kill connecting timer
        $('#connectbutton a.connect_state').text(i18n.getMessage('disconnect')).addClass('active');
        $('#connectbutton a.connect').addClass('active');
        $('.mode-disconnected').hide();
        $('.mode-connected').show();
        privateScope.toggleForServoTester();

        MSP.send_message(MSPCodes.MSP_BOXIDS, false, false, function () {
            FC.generateAuxConfig();
        });

        MSP.send_message(MSPCodes.MSP_DATAFLASH_SUMMARY, false, false, function () {
            $('#sensor-status').show();
            $('#portsinput').hide();
            $('#dataflash_wrapper_global').show();
            $('#profiles_wrapper_global').show();
            privateScope.toggleForServoTester();

            /*
            * Init PIDs bank with a length that depends on the version
            */
            let pidCount = 12;

            for (let i = 0; i < pidCount; i++) {
                FC.PIDs.push(new Array(4));
            }


            interval.add('msp-load-update', function () {
                $('#msp-version').text("MSP version: " + MSP.protocolVersion.toFixed(0));
                $('#msp-load').text("MSP load: " + mspQueue.getLoad().toFixed(1));
                $('#msp-roundtrip').text("MSP round trip: " + mspQueue.getRoundtrip().toFixed(0));
                $('#hardware-roundtrip').text("HW round trip: " + mspQueue.getHardwareRoundtrip().toFixed(0));
            }, 100);

            interval.add('global_data_refresh', periodicStatusUpdater.run, periodicStatusUpdater.getUpdateInterval(CONFIGURATOR.connection.bitrate), false);
        });
    }

    privateScope.onClosed = function (result) {
        if (result) { // All went as expected
            GUI.log(i18n.getMessage('serialPortClosedOk'));
        } else { // Something went wrong
            GUI.log(i18n.getMessage('serialPortClosedFail'));
        }

        $('.mode-connected').hide();
        $('.mode-disconnected').show();

        $('#sensor-status').hide();
        $('#portsinput').show();
        $('#dataflash_wrapper_global').hide();
        $('#profiles_wrapper_global').hide();
        $('#quad-status_wrapper').hide();
        privateScope.toggleForServoTester();

        if (privateScope.servoTester.remindOnClose) {
            privateScope.servoTester.remindOnClose = false;
            const message = i18n.getMessage('servoTesterOnlyReminder');
            GUI.log(message);
            // The dialog stops all drawing, so let the tester view go first
            setTimeout(() => dialog.alert(message), 100);
        }

        //updateFirmwareVersion();
    }

    publicScope.read_serial = function (info) {
        if (!CONFIGURATOR.cliActive) {
            MSP.read(info);
        } else if (CONFIGURATOR.cliActive) {
            cliTab.read(info);
        }
    }

    publicScope.read_ltm = function (info) {
        privateScope.ltmProtocolGate.read(info);
    }

    /**
     * Sensor handler used in INAV >= 1.5
     * @param hw_status
     */
    privateScope.sensor_status_ex = function (hw_status)
    {
        var statusHash = privateScope.sensor_status_hash(hw_status);

        if (privateScope.sensor_status_ex.previousHash == statusHash) {
            return;
        }

        privateScope.sensor_status_ex.previousHash = statusHash;

        privateScope.sensor_status_update_icon('.gyro',      '.gyroicon',        hw_status.gyroHwStatus);
        privateScope.sensor_status_update_icon('.accel',     '.accicon',         hw_status.accHwStatus);
        privateScope.sensor_status_update_icon('.mag',       '.magicon',         hw_status.magHwStatus);
        privateScope.sensor_status_update_icon('.baro',      '.baroicon',        hw_status.baroHwStatus);
        privateScope.sensor_status_update_icon('.gps',       '.gpsicon',         hw_status.gpsHwStatus);
        privateScope.sensor_status_update_icon('.sonar',     '.sonaricon',       hw_status.rangeHwStatus);
        privateScope.sensor_status_update_icon('.airspeed',  '.airspeedicon',    hw_status.speedHwStatus);
        privateScope.sensor_status_update_icon('.opflow',    '.opflowicon',      hw_status.flowHwStatus);
    }

    privateScope.sensor_status_update_icon = function (sensId, sensIconId, status)
    {
        var e_sensor_status = $('#sensor-status');

        if (status == 0) {
            $(sensId, e_sensor_status).removeClass('on');
            $(sensIconId, e_sensor_status).removeClass('active');
            $(sensIconId, e_sensor_status).removeClass('error');
        }
        else if (status == 1) {
            $(sensId, e_sensor_status).addClass('on');
            $(sensIconId, e_sensor_status).addClass('active');
            $(sensIconId, e_sensor_status).removeClass('error');
        }
        else {
            $(sensId, e_sensor_status).removeClass('on');
            $(sensIconId, e_sensor_status).removeClass('active');
            $(sensIconId, e_sensor_status).addClass('error');
        }
    }

    privateScope.sensor_status_hash = function (hw_status)
    {
        return "S" +
            hw_status.isHardwareHealthy +
            hw_status.gyroHwStatus +
            hw_status.accHwStatus +
            hw_status.magHwStatus +
            hw_status.baroHwStatus +
            hw_status.gpsHwStatus +
            hw_status.rangeHwStatus +
            hw_status.speedHwStatus +
            hw_status.flowHwStatus;
    }

    // Only caller left is the sensor row reset in finishDisconnect().
    privateScope.sensor_status = function (sensors_detected) {

        if (!FC.SENSOR_STATUS) {
            return;
        }

        FC.SENSOR_STATUS.isHardwareHealthy = 1;
        FC.SENSOR_STATUS.gyroHwStatus      = publicScope.have_sensor(sensors_detected, 'gyro') ? 1 : 0;
        FC.SENSOR_STATUS.accHwStatus       = publicScope.have_sensor(sensors_detected, 'acc') ? 1 : 0;
        FC.SENSOR_STATUS.magHwStatus       = publicScope.have_sensor(sensors_detected, 'mag') ? 1 : 0;
        FC.SENSOR_STATUS.baroHwStatus      = publicScope.have_sensor(sensors_detected, 'baro') ? 1 : 0;
        FC.SENSOR_STATUS.gpsHwStatus       = publicScope.have_sensor(sensors_detected, 'gps') ? 1 : 0;
        FC.SENSOR_STATUS.rangeHwStatus     = publicScope.have_sensor(sensors_detected, 'sonar') ? 1 : 0;
        FC.SENSOR_STATUS.speedHwStatus     = publicScope.have_sensor(sensors_detected, 'airspeed') ? 1 : 0;
        FC.SENSOR_STATUS.flowHwStatus      = publicScope.have_sensor(sensors_detected, 'opflow') ? 1 : 0;
        privateScope.sensor_status_ex(FC.SENSOR_STATUS);
    }

    publicScope.have_sensor = function (sensors_detected, sensor_code) {
        switch(sensor_code) {
            case 'acc':
            case 'gyro':
                return BitHelper.bit_check(sensors_detected, 0);
            case 'baro':
                return BitHelper.bit_check(sensors_detected, 1);
            case 'mag':
                return BitHelper.bit_check(sensors_detected, 2);
            case 'gps':
                return BitHelper.bit_check(sensors_detected, 3);
            case 'sonar':
                return BitHelper.bit_check(sensors_detected, 4);
            case 'opflow':
                return BitHelper.bit_check(sensors_detected, 5);
            case 'airspeed':
                return BitHelper.bit_check(sensors_detected, 6);
        }
        return false;
    }


    return publicScope;

})();

export default SerialBackend;
