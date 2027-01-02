'use strict';

import semver from 'semver';
import Map from 'ol/Map.js';
import XYZ from 'ol/source/XYZ.js';
import OSM from 'ol/source/OSM.js';
import TileWMS from 'ol/source/TileWMS'
import TileLayer from 'ol/layer/Tile.js';
import View from 'ol/View.js'
import { fromLonLat } from 'ol/proj';
import Style from 'ol/style/Style'
import Icon from 'ol/style/Icon';
import Text from 'ol/style/Text';
import Fill from 'ol/style/Fill';
import Stroke  from 'ol/style/Stroke';
import Point from 'ol/geom/Point.js';
import Feature from 'ol/Feature';
import { circular } from 'ol/geom/Polygon';
import VectorSource from 'ol/source/Vector.js';
import VectorLayer from 'ol/layer/Vector.js';

import MSPChainerClass from './../js/msp/MSPchainer';
import mspHelper from './../js/msp/MSPHelper';
import MSPCodes from './../js/msp/MSPCodes';
import MSP from './../js/msp';
import interval from './../js/intervals';
import GUI from './../js/gui';
import FC from './../js/fc';
import CONFIGURATOR from './../js/data_storage';
import i18n from './../js/localization';
import Settings from './../js/settings';
import serialPortHelper from './../js/serialPortHelper';
import features from './../js/feature_framework';
import { globalSettings } from './../js/globalSettings';
import jBox from 'jbox';
import SerialBackend from '../js/serial_backend';
import ublox from '../js/ublox/UBLOX';
import dialog from '../js/dialog';
import {
    GNSS_CONSTELLATIONS,
    GNSS_EXTENDED,
    gnssMasksKnown,
    gnssNames,
    gnssIsOffered,
    gnssIsConfirmed,
    gnssWanted,
    gnssCanTry,
    gnssTry
} from '../js/gpsConstellations';


const gpsTab = {};

// Loading a setting shows its row with an inline display that outranks the class: clear it first
function show_row(row, visible) {
    row.css('display', '').toggleClass('is-hidden', !visible);
}

gpsTab.initialize = function (callback) {

    if (GUI.active_tab !== this) {
        GUI.active_tab = this;
    }

    // mavlink ADSB_EMITTER_TYPE
    const ADSB_VEHICLE_TYPE = {
        0: {iconNum: 14, name: 'No info'}, // ADSB_EMITTER_TYPE_NO_INFO
        1: {iconNum: 1,  name: 'Light'}, // ADSB_EMITTER_TYPE_LIGHT
        2: {iconNum: 1,  name: 'Small'}, // ADSB_EMITTER_TYPE_SMALL
        3: {iconNum: 2,  name: 'Large'}, // ADSB_EMITTER_TYPE_LARGE
        4: {iconNum: 14, name: 'High vortex large'}, // ADSB_EMITTER_TYPE_HIGH_VORTEX_LARGE
        5: {iconNum: 5,  name: 'Heavy'}, // ADSB_EMITTER_TYPE_HEAVY
        6: {iconNum: 14, name: 'Manuv'}, // ADSB_EMITTER_TYPE_HIGHLY_MANUV
        7: {iconNum: 13, name: 'Rotorcraft'}, // ADSB_EMITTER_TYPE_ROTOCRAFT
        8: {iconNum: 14, name: 'Unassigned'}, // ADSB_EMITTER_TYPE_UNASSIGNED
        9: {iconNum: 6,  name: 'Glider'}, // ADSB_EMITTER_TYPE_GLIDER
        10:{iconNum: 7,  name: 'Lighter air'}, // ADSB_EMITTER_TYPE_LIGHTER_AIR
        11:{iconNum: 15, name: 'Parachute'}, // ADSB_EMITTER_TYPE_PARACHUTE
        12:{iconNum: 1,  name: 'Ultra light'}, // ADSB_EMITTER_TYPE_ULTRA_LIGHT
        13:{iconNum: 14, name: 'Unassigned 2'}, // ADSB_EMITTER_TYPE_UNASSIGNED2
        14:{iconNum: 8,  name: 'UAV'}, // ADSB_EMITTER_TYPE_UAV
        15:{iconNum: 14, name: 'Space'}, // ADSB_EMITTER_TYPE_SPACE
        16:{iconNum: 14, name: 'Unassigned 3'}, // ADSB_EMITTER_TYPE_UNASSGINED3
        17:{iconNum: 9,  name: 'Surface'}, // ADSB_EMITTER_TYPE_EMERGENCY_SURFACE
        18:{iconNum: 10, name: 'Service surface'}, // ADSB_EMITTER_TYPE_SERVICE_SURFACE
        19:{iconNum: 12, name: 'Pint obstacle'}, // ADSB_EMITTER_TYPE_POINT_OBSTACLE
        getTypeById: function(id){
            return this[id] !== undefined ? this[id] : this[0];
        },
    };

    var loadChainer = new MSPChainerClass();

    var loadChain = [
        mspHelper.loadFeatures,
        mspHelper.loadSerialPorts,
        mspHelper.loadMiscV2,
        mspHelper.loadADSBLimits,
    ];

    loadChainer.setChain(loadChain);
    loadChainer.setExitPoint(load_html);
    loadChainer.execute();

    var saveChainer = new MSPChainerClass();

    var saveChain = [
        mspHelper.saveMiscV2,
        mspHelper.saveSerialPorts,
        saveSettings,
        mspHelper.saveToEeprom
    ];

    function saveSettings(onComplete) {
        Settings.saveInputs(onComplete);
    }

    saveChainer.setChain(saveChain);
    saveChainer.setExitPoint(reboot);

    function reboot() {
        //noinspection JSUnresolvedVariable
        GUI.log(i18n.getMessage('configurationEepromSaved'));

        GUI.tab_switch_cleanup(function () {
            MSP.send_message(MSPCodes.MSP_SET_REBOOT, false, false, function () {
                //noinspection JSUnresolvedVariable
                GUI.log(i18n.getMessage('deviceRebooting'));
                GUI.handleReconnect($('.tab_gps a'));
            });
        });
    }
    
    async function loadIcons() {
        for (let i = 0; i <= 19; i++) {
            ADSB_VEHICLE_TYPE.getTypeById(i).icon = (await import(`./../resources/adsb/adsb_${ADSB_VEHICLE_TYPE.getTypeById(i).iconNum}.png?inline`)).default;
        }
        arrowIcon = (await import('./../images/icons/map/cf_icon_position.png?inline')).default;
    }

    async function load_html() {
        const { default: html } = await import('./gps.html?raw');
        await loadIcons();
        GUI.load(html, Settings.processHtml(process_html));
    }

    let cursorInitialized = false;
    let iconStyle;
    let mapHandler;
    let iconGeometry;
    let iconFeature;

    let vehicleVectorSource;
    let vehiclesCursorInitialized = false;
    let arrowIcon;

    function renderAdsbListTable() {
        // Create table only if it doesn't exist yet
        if ($('.adsbVehicleList').find('.adsb-table').length === 0) {
            var $table = $('<table>').addClass('adsb-table');
            var $thead = $('<thead>');
            var $headerRow = $('<tr>');
            [
                i18n.getMessage('adsbCallsign'),
                'ICAO',
                i18n.getMessage('gpsLat'),
                i18n.getMessage('gpsLon'),
                i18n.getMessage('adsbAlt'),
                i18n.getMessage('adsbHeading'),
                'TSLC',
                'TTL',
                i18n.getMessage('adsbEmitter')
            ].forEach(function(col) {
                $headerRow.append($('<th>').addClass('adsb-table__header').text(col));
            });
            $thead.append($headerRow);
            $table.append($thead);
            $table.append($('<tbody>').addClass('adsb-table__body'));

            var $wrapper = $('<div>').addClass('adsb-table__wrapper').append($table);
            $('.adsbVehicleList').empty().append($wrapper);
        }

        var $tbody = $('.adsb-table__body');

        if (FC.ADSB_VEHICLES.vehicles.length === 0) {
            $tbody.empty();
            $tbody.append(
                $('<tr>').append(
                    $('<td>').attr('colspan', 9).addClass('adsb-table__empty').text(i18n.getMessage('noVehicles'))
                )
            );
            return;
        }

        // Remove extra rows if vehicle count decreased
        var existingRows = $tbody.find('tr');
        if (existingRows.length > FC.ADSB_VEHICLES.vehicles.length) {
            existingRows.slice(FC.ADSB_VEHICLES.vehicles.length).remove();
        }

        FC.ADSB_VEHICLES.vehicles.forEach(function(v, i) {
            var cells = [
                v.callsign || '—',
                '0x' + (v.icao >>> 0).toString(16).toUpperCase().padStart(6, '0'),
                (v.lat / 1e7).toFixed(5),
                (v.lon / 1e7).toFixed(5),
                (v.altCM / 100).toFixed(0) + 'm',
                v.headingDegrees + '°',
                v.tslc + 's',
                v.ttl,
                v.emitterType
            ];

            var isAlert   = FC.ADSB_WARNING_ICAO != null ? (FC.ADSB_WARNING_ICAO.icao == v.icao && FC.ADSB_WARNING_ICAO.isAlert == 1) : 0;
            var isWarning = FC.ADSB_WARNING_ICAO != null ?  (FC.ADSB_WARNING_ICAO.icao == v.icao && FC.ADSB_WARNING_ICAO.isAlert != 1) : 0;
            var rowClass  = isAlert ? 'adsb-table__row--alert' : isWarning ? 'adsb-table__row--warning' : 'adsb-table__row--normal';

            var $row = $tbody.find('tr').eq(i);

            if ($row.length === 0) {
                // Row doesn't exist yet — create it
                $row = $('<tr>');
                cells.forEach(function() {
                    $row.append($('<td>').addClass('adsb-table__cell'));
                });
                $tbody.append($row);
            }

            // Update classes and cell values without rebuilding the DOM
            $row.removeClass('adsb-table__row--alert adsb-table__row--warning adsb-table__row--normal adsb-table__row--stale');
            $row.addClass(rowClass);
            if (v.tslc > 10) $row.addClass('adsb-table__row--stale');

            $row.find('td').each(function(j) {
                $(this).text(cells[j]);
            });
        });

        $('.adsbVehicleListRow').show();
    }

    async function process_html(settingsPromise) {
        // Wait for settings to finish loading to avoid race conditions
        // where user changes are overwritten by background setting loads
        if (settingsPromise) {
            await settingsPromise;
        }

        i18n.localize();

        var fcFeatures = FC.getFeatures();

        features.updateUI($('.tab-gps'), FC.FEATURES);

        //Generate serial port options
        let $port = $('#gps_port');
        let $baud = $('#gps_baud');

        let ports = serialPortHelper.getPortIdentifiersForFunction('GPS');

        let currentPort = null;

        if (ports.length == 1) {
            currentPort = ports[0];
        }

        let availablePorts = serialPortHelper.getPortList();

        //Generate port select
        $port.append('<option value="-1">NONE</option>');
        for (let i = 0; i < availablePorts.length; i++) {
            let port = availablePorts[i];
            $port.append('<option value="' + port.identifier + '">' + port.displayName + '</option>');
        }

        //Generate baud select
        const gpsPortConfig = currentPort !== null ? serialPortHelper.getPortByIdentifier(currentPort) : null;
        serialPortHelper.fillBaudSelect($baud, 'SENSOR', gpsPortConfig?.sensors_baudrate);

        //Select defaults
        if (currentPort !== null) {
            $port.val(currentPort);
        } else {
            $port.val(-1);
            $baud.val(serialPortHelper.getRuleByName('GPS').defaultBaud);
        }

        // generate GPS
        // GPS protocol options come from the FC's live gps_provider setting table
        // (not a hardcoded array) so this can never drift from whatever enum
        // ordering the connected firmware actually uses.
        mspHelper.getSetting('gps_provider').then(function (data) {
            if (!data?.setting?.table) {
                return;
            }
            const gpsProtocols = data.setting.table.values;
            const droneCanIndex = gpsProtocols.indexOf('DRONECAN');

            var gps_protocol_e = $('#gps_protocol');
            for (let i = 0; i < gpsProtocols.length; i++) {
                gps_protocol_e.append('<option value="' + i + '">' + gpsProtocols[i] + '</option>');
            }

            gps_protocol_e.on('change', function () {
                FC.MISC.gps_type = parseInt($(this).val());
                const isDroneCAN = FC.MISC.gps_type === droneCanIndex;
                $('#gps_port').closest('.select').toggle(!isDroneCAN);
                $('#gps_baud').closest('.select').toggle(!isDroneCAN);
                $('#gps_dronecan_info').toggle(isDroneCAN);
                if (isDroneCAN) {
                    $port.val(-1);
                }
            });

            gps_protocol_e.val(FC.MISC.gps_type);
            gps_protocol_e.trigger('change');
        });

        var gpsSbas = FC.getGpsSbasProviders();

        var gps_ubx_sbas_e = $('#gps_ubx_sbas');
        for (let i = 0; i < gpsSbas.length; i++) {
            gps_ubx_sbas_e.append('<option value="' + i + '">' + gpsSbas[i] + '</option>');
        }

        gps_ubx_sbas_e.on('change', function () {
            FC.MISC.gps_ubx_sbas = parseInt($(this).val());
        });

        gps_ubx_sbas_e.val(FC.MISC.gps_ubx_sbas);

        // GPS Preset Configuration
        const GPS_PRESETS = {
            m8: {
                name: "u-blox M8",
                galileo: true,
                glonass: true,
                beidou: true,
                rate: 8,
                description: [
                    "4 GNSS constellations for maximum accuracy",
                    "8Hz update rate (conservative for M8)",
                    "Best for: Navigation, position hold, slower aircraft"
                ]
            },
            'm9-precision': {
                name: "u-blox M9 (Precision Mode)",
                galileo: true,
                glonass: false,
                beidou: true,
                rate: 5,
                description: [
                    "3 GNSS constellations (GPS+Galileo+Beidou) → 32 satellites",
                    "5Hz update rate, HDOP ~1.0-1.3",
                    "Best for: Long-range cruise, position hold, navigation missions"
                ]
            },
            'm9-sport': {
                name: "u-blox M9 (Sport Mode)",
                galileo: true,
                glonass: false,
                beidou: true,
                rate: 10,
                description: [
                    "3 GNSS constellations (GPS+Galileo+Beidou) → 16 satellites",
                    "10Hz update rate (hardware limit), HDOP ~2.0-2.5",
                    "Best for: Fast flying, racing, acrobatics, quick response"
                ]
            },
            m10: {
                name: "u-blox M10",
                galileo: true,
                glonass: false,
                beidou: true,
                rate: 8,
                description: [
                    "3 GNSS constellations (GPS+Galileo+Beidou)",
                    "8Hz update rate (safe for M10 default CPU clock)",
                    "Best for: General use, balanced performance"
                ]
            },
            'm10-highperf': {
                name: "u-blox M10 (High-Performance)",
                galileo: true,
                glonass: true,
                beidou: true,
                rate: 10,
                description: [
                    "4 GNSS constellations for maximum satellites",
                    "10Hz update rate (requires high-performance CPU clock)",
                    "Only use if you KNOW your M10 has high-performance clock enabled"
                ]
            },
            manual: {
                name: "Manual Settings",
                description: [
                    "Full control over constellation selection and update rate",
                    "For advanced users and special requirements"
                ]
            }
        };

        function detectGPSPreset(hwVersion) {
            switch(hwVersion) {
                case 0x48: return 'm8';
                case 0x49: return 'm9-precision';
                case 0x4A: return 'm10';
                default:   return 'manual';
            }
        }

        function applyGPSPreset(presetId) {
            // Handle special cases first (before checking GPS_PRESETS)
            if (presetId === 'manual') {
                // Enable all controls
                $('.preset-controlled').prop('disabled', false);
                $('#gps_ublox_nav_hz').prop('disabled', false);
                $('#preset_info').hide();
                return;
            }

            if (presetId === 'auto') {
                // Try to auto-detect from FC
                if (FC.GPS_DATA && FC.GPS_DATA.hwVersion) {
                    const detectedPreset = detectGPSPreset(FC.GPS_DATA.hwVersion);
                    applyGPSPreset(detectedPreset);
                    $('#gps_preset_mode').val(detectedPreset);
                    GUI.log(i18n.getMessage('gpsAutoDetectSuccess') + ' ' + GPS_PRESETS[detectedPreset].name);
                } else {
                    // Fall back to manual if can't detect
                    applyGPSPreset('manual');
                    $('#gps_preset_mode').val('manual');
                    GUI.log(i18n.getMessage('gpsAutoDetectFailed'));
                }
                return;
            }

            // Normal preset application
            const preset = GPS_PRESETS[presetId];
            if (!preset) return;

            // Apply preset values (user can still adjust after applying)
            $('#gps_use_galileo').prop('checked', preset.galileo);
            $('#gps_use_glonass').prop('checked', preset.glonass);
            $('#gps_use_beidou').prop('checked', preset.beidou);
            $('#gps_ublox_nav_hz').val(preset.rate);

            // Show preset info
            $('#preset_name').text(preset.name);
            $('#preset_details').html(preset.description.map(d => `<li>${d}</li>`).join(''));
            $('#preset_info').show();
        }

        // Set up preset mode handler (namespaced to prevent memory leaks)
        $('#gps_preset_mode').on('change.gpsTab', function() {
            applyGPSPreset($(this).val());
        });

        // The hardware version alone: F10 and M10 both report 000A0000, so the module name wins
        const UBLOX_GENERATION = {
            0x48: 'u-blox M8',
            0x49: 'u-blox M9',
            0x4A: 'u-blox M10'
        };

        function updateReceiverName() {
            if (!FC.GPS_DATA?.hwVersion) {
                return;
            }

            const name = FC.GPS_DATA.moduleName || UBLOX_GENERATION[FC.GPS_DATA.hwVersion] || '';
            $('#gps_title_model').text(name ? ' - ' + name : '');
        }

        // Initialize - default to manual mode to preserve user's existing settings
        // User can explicitly select a preset or use "Auto-detect" if desired
        applyGPSPreset('manual');

        // Name the receiver after a short delay, to let the first GPS data arrive
        setTimeout(updateReceiverName, 500);

        let mapView = new View({
            center: [0, 0],
            zoom: 15
        });

        let mapLayers = [];

        if (globalSettings.mapProviderType == 'esri') {
            mapLayers.push(new TileLayer({
                    source: new XYZ({
                        url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
                        attributions: 'Source: <a href="https://www.esri.com/" target="_blank">Esri</a>, Maxar, Earthstar Geographics, and the GIS User Community',
                        maxZoom: 19
                    })
            }));
            mapLayers.push(new TileLayer({
                    source: new XYZ({
                        url: 'https://services.arcgisonline.com/arcgis/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
                        maxZoom: 19
                    })
            }));
            mapLayers.push(new TileLayer({
                    source: new XYZ({
                        url: 'https://services.arcgisonline.com/arcgis/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
                        maxZoom: 19
                    })
            }));
        } else if (globalSettings.mapProviderType == 'mapproxy' ) {
            mapLayers.push(new TileLayer({
                source: new TileWMS({
                            url: globalSettings.proxyURL,
                            params: {'LAYERS':globalSettings.proxyLayer}
                        })
            }));
        } else {
            mapLayers.push(new TileLayer({
                source: new OSM()
            }));
        }

        $("#center_button").on('click.gpsTab', function () {
            let lat = FC.GPS_DATA.lat / 10000000;
            let lon = FC.GPS_DATA.lon / 10000000;
            let center = fromLonLat([lon, lat]);
            mapView.setCenter(center);
        });

        mapHandler = new Map({
            target: 'gps-map',
            layers: mapLayers,
            view: mapView
        });

        gpsTab.toolboxAdsbVehicle = new jBox('Mouse', {
            position: {
                x: "right",
                y: "bottom"
            },
            offset: {
                x: -5,
                y: 20,
            },
        });

        mapHandler.on('pointermove', function(evt) {
            var feature = mapHandler.forEachFeatureAtPixel(mapHandler.getEventPixel(evt.originalEvent), function(feature, layer) {
                return feature;
            });

            if (feature && feature.get('data') && feature.get('name')) {
                gpsTab.toolboxAdsbVehicle.setContent(
                    `ICAO: <strong>0x${(feature.get('data').icao >>> 0).toString(16).toUpperCase().padStart(6, '0')}</strong><br />
                    ${i18n.getMessage('adsbCallsign')}: <strong>${feature.get('name')}</strong><br />
                    ${i18n.getMessage('gpsLat')}: <strong>${feature.get('data').lat / 10000000}</strong><br />
                    ${i18n.getMessage('gpsLon')}: <strong>${feature.get('data').lon / 10000000}</strong><br />
                    ${i18n.getMessage('adsbAsl')}: <strong>${(feature.get('data').altCM) / 100}m</strong><br />
                    ${i18n.getMessage('adsbHeading')}: <strong>${feature.get('data').headingDegrees}°</strong><br />
                    ${i18n.getMessage('adsbType')}: <strong>${ADSB_VEHICLE_TYPE.getTypeById(feature.get('data').emitterType).name}</strong>`
                ).open();
            } else {
                gpsTab.toolboxAdsbVehicle.close();
            }
        });

        let center = fromLonLat([0, 0]);
        mapView.setCenter(center);
        mapView.setZoom(2);

        function get_raw_gps_data() {
            MSP.send_message(MSPCodes.MSP_RAW_GPS, false, false, get_comp_gps_data);
        }

        function get_comp_gps_data() {
            MSP.send_message(MSPCodes.MSP_COMP_GPS, false, false, get_gpsstatistics_data);
        }

        function get_gpsstatistics_data() {
            MSP.send_message(MSPCodes.MSP_GPSSTATISTICS, false, false, update_gps_ui);
        }

        function get_raw_adsb_data() {
            MSP.send_message(MSPCodes.MSP2_ADSB_VEHICLE_LIST, false, false, get_adsb_warning);
        }

        function get_adsb_warning() {
            if(FC.ADSB_VEHICLES.vehiclesCount > 0) {
                MSP.send_message(MSPCodes.MSP2_ADSB_WARNING_VEHICLE_ICAO, false, false, update_adsb_ui);
            } else {
                FC.ADSB_WARNING_ICAO = null
                update_adsb_ui();
            }
        }

        // From the tab's own presets, not a second table that could drift from them
        const NAV_HZ_PRESETS = {
            0x48: ['m8'],
            0x49: ['m9-precision', 'm9-sport'],
            0x4A: ['m10', 'm10-highperf']
        };

        function update_nav_hz_limit() {
            const field = $('#gps_ublox_nav_hz');
            const presets = NAV_HZ_PRESETS[FC.GPS_DATA.hwVersion];

            if (!presets) {
                field.removeAttr('title');
                return;
            }

            // Only a hint: settings.js would cut a faster rate to the field's max on save
            const ceiling = Math.max(...presets.map(id => GPS_PRESETS[id].rate));
            field.attr('title', i18n.getMessage('gpsUpdateRateCeiling', [String(ceiling)]));
        }

        const gnssSwitches = GNSS_CONSTELLATIONS.filter(c => c.box);
        // The settings are loaded by now, and nothing has touched the switches yet
        const savedGnss = selected_gnss();

        function update_gnss_availability() {
            const supported = FC.GPS_DATA.gnssSupported;
            const extended = FC.GPS_DATA.gnssExtended;
            const enabled = FC.GPS_DATA.gnssEnabled;
            // Saved, but the receiver did not take it when it started
            const notInUse = gnssMasksKnown(enabled) ? savedGnss & supported & ~enabled : 0;

            // A major's switch is withdrawn only when the receiver has said it lacks it
            gnssSwitches.forEach(function (c) {
                const offered = gnssIsOffered(supported, c);
                const row = $(c.box).closest('.checkbox');

                // Hidden inputs are still saved: clear the setting too, or nobody could turn it off
                if (!offered && $(c.box).is(':checked')) {
                    $(c.box).prop('checked', false).trigger('change');
                }

                show_row(row, offered);
                row.find('.gnss-not-in-use').toggleClass('is-hidden', !(notInUse & c.bit) || !$(c.box).is(':checked'));
            });

            const sbas = GNSS_EXTENDED.find(e => e.key === 'sbas');
            show_row($(sbas.row).closest('.select'), gnssIsOffered(extended, sbas));

            // The rest appear only once the receiver confirms them
            const rows = GNSS_CONSTELLATIONS.filter(c => c.row)
                .map(c => ({ el: c.row, on: gnssIsConfirmed(supported, c) }))
                .concat(GNSS_EXTENDED.filter(e => e !== sbas)
                    .map(e => ({ el: e.box || e.row, on: gnssIsConfirmed(extended, e) })));

            rows.forEach(function (r) {
                show_row($(r.el).closest('.checkbox'), r.on);
            });
        }

        function selected_gnss() {
            return gnssSwitches
                .filter(c => $(c.box).is(':checked'))
                .reduce((mask, c) => mask | c.bit, 0);
        }

        function select_gnss(mask) {
            gnssSwitches.forEach(function (c) {
                $(c.box).prop('checked', (mask & c.bit) !== 0).trigger('change');
            });
        }

        function open_gnss_modal(template, options) {
            return new jBox('Modal', {
                animation: false,
                closeButton: false,
                closeOnClick: false,
                closeOnEsc: false,
                content: $(template).html(),
                onCloseComplete: function () {
                    this.destroy();
                },
                ...options
            }).open();
        }

        function show_gnss_refusal(reason) {
            const modal = open_gnss_modal('#modal-gnss-refused', { width: 460, height: 210, closeOnEsc: true });
            modal.content.find('.gnss-refused-reason').text(reason);
            modal.content.find('.modal__button').on('click', () => modal.close());
        }

        function gnss_refusal(selected, enabled) {
            const supported = FC.GPS_DATA.gnssSupported;
            const max = FC.GPS_DATA.gnssMaxConcurrent;
            const wanted = gnssWanted(selected, supported);
            const missing = gnssNames(wanted & ~enabled);

            if (gnssNames(wanted).length > max) {
                return i18n.getMessage('gpsConstellationsTooMany', [String(max)]);
            }
            return missing.length
                ? i18n.getMessage('gpsConstellationsRefusedOne', [missing.join(', ')])
                : i18n.getMessage('gpsConstellationsRefused');
        }

        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

        // A new selection is saved only once the receiver runs it: all that was asked, or as before
        async function try_gnss() {
            const supported = FC.GPS_DATA.gnssSupported;
            const selected = selected_gnss();

            if (!gnssCanTry(FC.GPS_DATA.hwVersion, FC.GPS_DATA.gnssMaxConcurrent) ||
                gnssWanted(selected, supported) === gnssWanted(savedGnss, supported)) {
                return true;
            }

            const trying = open_gnss_modal('#modal-gnss-trying', { width: 400 });
            gpsTab.gnssTrying = trying;

            const connected = () => gpsTab.gnssTrying === trying;
            // On a lost link an MSP request never settles. Longer than the time after which a lost one is sent again
            const replyMs = CONFIGURATOR.connection.getTimeout() + 500;
            const taken = async request => await Promise.race([request, wait(replyMs).then(() => false)]) !== false;
            // Only these: the first read has to follow the write that starts the trial
            const changed = gnssSwitches.filter(c => (selected ^ savedGnss) & c.bit);

            const { outcome, enabled } = await gnssTry({
                selected, previous: savedGnss, supported, wait,
                write: async mask => {
                    let all = true;
                    for (const c of changed) {
                        // Not after a disconnection: the next FC may be another one
                        if (!connected()) {
                            return false;
                        }
                        all = await taken(mspHelper.setSetting($(c.box).data('setting'), mask & c.bit ? 1 : 0)) && all;
                    }
                    return all;
                },
                read: async () => await taken(MSP.promise(MSPCodes.MSP_GPSSTATISTICS)) ? FC.GPS_DATA.gnssEnabled : 0
            });

            if (!connected()) {
                return false;
            }
            trying.close();
            gpsTab.gnssTrying = null;

            if (outcome === 'accepted' || outcome === 'untested') {
                return true;
            }

            select_gnss(savedGnss);
            show_gnss_refusal(outcome === 'silent'
                ? i18n.getMessage('gpsConstellationsNoAnswer')
                : gnss_refusal(selected, enabled));
            return false;
        }

        // Now too, so a row not confirmed is never shown just because its setting loaded
        update_gnss_availability();

        function update_gps_ui() {
            update_gnss_availability();
            update_nav_hz_limit();
            // The module name can arrive after the one-shot check at tab open
            updateReceiverName();

            let lat = FC.GPS_DATA.lat / 10000000;
            let lon = FC.GPS_DATA.lon / 10000000;

            let gpsFixType = i18n.getMessage('gpsFixNone');
            if (FC.GPS_DATA.fix >= 2) {
                gpsFixType = i18n.getMessage('gpsFix3D');
            } else if (FC.GPS_DATA.fix >= 1) {
                gpsFixType = i18n.getMessage('gpsFix2D');
            }

            $('.GPS_info td.fix').html(gpsFixType);
            $('.GPS_info td.alt').text(FC.GPS_DATA.alt + ' m');
            $('.GPS_info td.lat').text(lat.toFixed(4) + ' deg');
            $('.GPS_info td.lon').text(lon.toFixed(4) + ' deg');
            $('.GPS_info td.speed').text(FC.GPS_DATA.speed + ' cm/s');
            $('.GPS_info td.sats').text(FC.GPS_DATA.numSat);
            $('.GPS_info td.distToHome').text(FC.GPS_DATA.distanceToHome + ' m');

            let gpsRate = 0;
            if (FC.GPS_DATA.messageDt > 0) {
                gpsRate = 1000 / FC.GPS_DATA.messageDt;
            }

            $('.GPS_stat td.messages').text(FC.GPS_DATA.packetCount);
            $('.GPS_stat td.rate').text(gpsRate.toFixed(1) + ' Hz');
            $('.GPS_stat td.errors').text(FC.GPS_DATA.errors);
            $('.GPS_stat td.timeouts').text(FC.GPS_DATA.timeouts);
            $('.GPS_stat td.eph').text((FC.GPS_DATA.eph / 100).toFixed(2) + ' m');
            $('.GPS_stat td.epv').text((FC.GPS_DATA.epv / 100).toFixed(2) + ' m');
            $('.GPS_stat td.hdop').text((FC.GPS_DATA.hdop / 100).toFixed(2));

            //Update map
            if (FC.GPS_DATA.fix >= 2) {

                let center = fromLonLat([lon, lat]);

                if (!cursorInitialized) {
                    cursorInitialized = true;

                    iconStyle = new Style({
                        image: new Icon(({
                            anchor: [0.5, 1],
                            opacity: 1,
                            scale: 0.5,
                            src: arrowIcon
                        }))
                    });

                    let currentPositionLayer;
                    iconGeometry = new Point(fromLonLat([0, 0]));
                    iconFeature = new Feature({
                        geometry: iconGeometry
                    });

                    iconFeature.setStyle(iconStyle);

                    let vectorSource = new VectorSource({
                        features: [iconFeature]
                    });
                    currentPositionLayer = new VectorLayer ({
                        source: vectorSource
                    });

                    mapHandler.addLayer(currentPositionLayer);

                    mapView.setCenter(center);
                    mapView.setZoom(14);
                }

                iconGeometry.setCoordinates(center);

            }
        }

        function update_adsb_ui() {

            if (vehiclesCursorInitialized) {
                vehicleVectorSource.clear();
            }

            $('.adsbVehicleTotalMessages').html(FC.ADSB_VEHICLES.vehiclePacketCount);
            $('.adsbHeartbeatTotalMessages').html(FC.ADSB_VEHICLES.heartbeatPacketCount);

            if(FC.ADSB_VEHICLES.vehiclePacketCount > 0){
                if (FC.ADSB_WARNING_ICAO != null && FC.ADSB_WARNING_ICAO.icao != null && FC.ADSB_WARNING_ICAO.icao != 0){
                    $('.adsbWarningIcao').html('0x' + (FC.ADSB_WARNING_ICAO.icao >>> 0).toString(16).toUpperCase().padStart(6, '0'));
                    $('.adsbWarningType').html(FC.ADSB_WARNING_ICAO.isAlert == 1 ? i18n.getMessage('adsbAlert') : i18n.getMessage('adsbWarning'));
                }else{
                    $('.adsbWarningIcao').html('0x00');
                    $('.adsbWarningType').html(i18n.getMessage('adsbNoWarning'));
                }


                $('.adsbWarningIcaoRow').show();
                $('.adsbWarningTypeRow').show();
                renderAdsbListTable();
            }else{
                $('.adsbWarningIcaoRow').hide();
                $('.adsbWarningTypeRow').hide();
                $('.adsbVehicleListRow').hide();
            }


            for (let key in FC.ADSB_VEHICLES.vehicles) {
                let vehicle = FC.ADSB_VEHICLES.vehicles[key];

                if (!vehiclesCursorInitialized) {
                    vehiclesCursorInitialized = true;

                    vehicleVectorSource = new VectorSource({});

                    let vehicleLayer = new VectorLayer({
                        source: vehicleVectorSource
                    });

                    mapHandler.addLayer(vehicleLayer);
                }

                if (vehicle.lat != 0 && vehicle.lon != 0 && vehicle.ttl > 0) {
                    let vehicleIconStyle = new Style({
                        image: new Icon(({
                            opacity: 1,
                            rotation: vehicle.headingDegrees * (Math.PI / 180),
                            scale: 0.8,
                            anchor: [0.5, 0.5],
                            src: ADSB_VEHICLE_TYPE.getTypeById(vehicle.emitterType).icon,
                        })),
                        text: new Text(({
                            text: vehicle.callsign,
                            textAlign: 'center',
                            textBaseline: "bottom",
                            offsetY: +40,
                            padding: [2, 2, 2, 2],
                            backgroundFill: new Fill({ color: '#444444' }),
                            fill: new Fill({color: '#ffffff'}),
                        })),
                    });


                    let iconGeometry = new Point(fromLonLat([vehicle.lon / 10000000, vehicle.lat / 10000000]));
                    let iconFeature = new Feature({
                        geometry: iconGeometry,
                        name: vehicle.callsign,
                        type: 'adsb',
                        data: vehicle,
                    });

                    iconFeature.setStyle(vehicleIconStyle);
                    vehicleVectorSource.addFeature(iconFeature);
                }
            }

            /////////////////////////////////////////////////////////////////////////////////
            if (FC.GPS_DATA.fix >= 2  && vehiclesCursorInitialized && FC.ADSB_LIMITS.adsb_distance_alert > 0 &&  FC.ADSB_LIMITS.adsb_distance_warning > 0){
                let lat = FC.GPS_DATA.lat / 10000000;
                let lon = FC.GPS_DATA.lon / 10000000;

                let circleWarning = circular(
                    [lon, lat],
                    FC.ADSB_LIMITS.adsb_distance_warning,
                    64
                );
                circleWarning.transform('EPSG:4326', 'EPSG:3857');

                let featureWarning = new Feature({ geometry: circleWarning });
                featureWarning.setStyle(new Style({
                    fill: new Fill({
                        color: 'rgba(255, 255, 0, 0.15)'
                    }),
                    stroke: new Stroke({
                        color: '#ffff00',
                        width: 2
                    })
                }));

                vehicleVectorSource.addFeature(featureWarning);

                let circleAlert = circular(
                    [lon, lat],
                    FC.ADSB_LIMITS.adsb_distance_alert,
                    64
                );

                circleAlert.transform('EPSG:4326', 'EPSG:3857');

                let featureAlert = new Feature({ geometry: circleAlert });
                featureAlert.setStyle(new Style({
                    fill: new Fill({
                        color: 'rgba(255, 0, 0, 0.15)'
                    }),
                    stroke: new Stroke({
                        color: '#ff0000',
                        width: 2
                    })
                }));

                vehicleVectorSource.addFeature(featureAlert);
            }
///////////////////////////////////////////////////////////////////////////////
        }

        /*
         * enable data pulling
         * GPS is usually refreshed at 5Hz, there is no reason to pull it much more often, really...
         */
        interval.add('gps_pull', function gps_update() {
            // avoid usage of the GPS commands until a GPS sensor is detected for targets that are compiled without GPS support.
            if (!SerialBackend.have_sensor(FC.CONFIG.activeSensors, 'gps')) {
                update_gps_ui();
                return;
            }

            get_raw_gps_data();

        }, 200);


        if (semver.gte(FC.CONFIG.flightControllerVersion, "8.0.0")) {
            $('.adsb_info_block').hide();
            mspHelper.loadSerialPorts(function () {
                for(var i  in FC.SERIAL_CONFIG.ports){
                   if(FC.SERIAL_CONFIG.ports[i].functions && FC.SERIAL_CONFIG.ports[i].functions.includes("TELEMETRY_MAVLINK")){
                       $('.adsb_info_block').show();
                       interval.add('adsb_pull', get_raw_adsb_data, 200);
                       break;
                   }
                }
            });
        }

        $('a.save').on('click.gpsTab', async function () {
            if (gpsTab.gnssTrying || !await try_gnss()) {
                return;
            }

            serialPortHelper.set($port.val(), 'GPS', $baud.val());
            features.reset();
            features.fromUI($('.tab-gps'));
            features.execute(function () {
                saveChainer.execute();
            });
        });

        function processUbloxData(data) {
            if(data != null) {
                //console.log("processing data type: " + typeof(data));
                let totalSent = 0;
                let total = data.length;

                var ubloxChainer = MSPChainerClass();
                var chain = [];
                let d = new Date();

                GUI.log(i18n.getMessage('gpsAssistnowStart'));
                data.forEach((item) => {
                    chain.push(function (callback) {
                        //console.log("UBX command: " + item.length);
                        let callCallback = false;
                        if (ublox.isAssistnowDataRelevant(item, d.getUTCFullYear(), d.getUTCMonth()+1, d.getUTCDate()+1)) {
                            mspHelper.sendUbloxCommand(item, callback);
                        } else {
                            // Ignore msp command, but keep counter going.
                            callCallback = true;
                        }
                        totalSent++;
                        if((totalSent % 100) == 0) {
                            GUI.log(totalSent + '/' + total + ' ' + i18n.getMessage('gpsAssistnowUpdate'));
                        }
                        if(callCallback) {
                            callback();
                        }
                    });
                });
                ubloxChainer.setChain(chain);
                ubloxChainer.setExitPoint(function () {
                    if ((totalSent % 100) != 0) {
                        GUI.log(totalSent + '/' + total + ' ' + i18n.getMessage('gpsAssistnowUpdate'));
                    }
                    GUI.log(i18n.getMessage('gpsAssistnowDone'));
                });

                ubloxChainer.execute();
            }
        }

        $('a.loadAssistnowOnline').on('click.gpsTab', function () {
            if(globalSettings.assistnowApiKey != null && globalSettings.assistnowApiKey != '') {
                ublox.loadAssistnowOnline(processUbloxData);
           } else {
                dialog.alert("Assistnow Token not set!");
            }
        });

        $('a.loadAssistnowOffline').on('click.gpsTab', function () {
            if(globalSettings.assistnowApiKey != null && globalSettings.assistnowApiKey != '') {
                ublox.loadAssistnowOffline(processUbloxData);
            } else {
                dialog.alert("Assistnow Token not set!");
            }
        });

        GUI.content_ready(callback);
    }

};

gpsTab.cleanup = function (callback) {
    // Remove all namespaced event handlers to prevent memory leaks
    $('#gps_preset_mode').off('.gpsTab');
    $('#center_button').off('.gpsTab');
    $('a.save').off('.gpsTab');
    $('a.loadAssistnowOnline').off('.gpsTab');
    $('a.loadAssistnowOffline').off('.gpsTab');

    // Disconnected during a trial: its window cannot be closed by hand
    gpsTab.gnssTrying?.close();
    gpsTab.gnssTrying = null;

    if (callback) callback();
    if (gpsTab.toolboxAdsbVehicle){
        gpsTab.toolboxAdsbVehicle.close();
    }
};

export default gpsTab;
