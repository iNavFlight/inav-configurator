'use strict';

import { marked } from 'marked';
import semver from 'semver';

import i18n from './../js/localization';
import GUI from './../js/gui';
import MSP from './../js/msp';
import MSPCodes from './../js/msp/MSPCodes';
import FC from './../js/fc';
import { usbDevices, PortHandler } from './../js/port_handler';
import CONFIGURATOR from './../js/data_storage';
import SerialBackend from './../js/serial_backend';
import timeout from './../js/timeouts';
import interval from './../js/intervals';
import mspQueue from './../js/serial_queue';
import mspHelper from './../js/msp/MSPHelper';
import STM32 from './../js/protocols/stm32';
import STM32DFU from './../js/protocols/stm32usbdfu';

import mspDeduplicationQueue from './../js/msp/mspDeduplicationQueue';
import store from './../js/store';
import dialog from '../js/dialog.js';
import BackupRestore from './../js/backup_restore';
import MigrationHandler from './../js/migration/migration_handler';
import { FlashRestoreFlow, showMigrationPreview, prepareRestoreData, executeRestore } from './firmware_flasher_restore';
import {
    FIRMWARE_ONLY,
    SERVO_TESTER_ONLY,
    VARIANT_UNSTABLE_ONLY,
    VARIANT_TARGET_UNSUPPORTED,
    VARIANT_NOT_RELEASED,
    normalizeTargetName,
    splitVariant,
    parseDevFilename,
    parseFilename,
    listedNightlies,
    missingVariantReason,
} from './../js/firmwareReleases';
import { isServoTesterOnlyFirmware } from './../js/servoTester';

const firmwareFlasherTab = {};

const VARIANT_NOTES = {
    [VARIANT_UNSTABLE_ONLY]: 'firmwareFlasherVariantUnstableOnly',
    [VARIANT_TARGET_UNSUPPORTED]: 'firmwareFlasherVariantTargetUnsupported',
    [VARIANT_NOT_RELEASED]: 'firmwareFlasherVariantNotReleased',
};

/**
 * Disconnect with a timeout fallback.
 * After save/exit the FC reboots and the serial port may vanish before
 * the disconnect callback fires, which would leave connect_lock stuck.
 */
function disconnectSafely(callback) {
    var done = false;
    var fallback = setTimeout(function() {
        if (!done) {
            done = true;
            console.warn('Disconnect timed out, forcing unlock');
            callback();
        }
    }, 3000);

    try {
        CONFIGURATOR.connection.disconnect(function() {
            if (!done) {
                done = true;
                clearTimeout(fallback);
                callback();
            }
        });
    } catch (e) {
        if (!done) {
            done = true;
            clearTimeout(fallback);
            console.warn('Disconnect threw:', e);
            callback();
        }
    }
}

firmwareFlasherTab.initialize = function (callback) {

    if (GUI.active_tab !== firmwareFlasherTab) {
        GUI.active_tab = firmwareFlasherTab;
    }

    var intel_hex = false, // standard intel hex in string format
        parsed_hex = false, // parsed raw hex in array format
        localFirmwareLoaded = false, // true when firmware loaded from local file
        loadedVariant = FIRMWARE_ONLY,
        variantChanges = 0, // a file requested before the last change of the variant is dropped
        fileName = "inav.hex";

    import('./firmware_flasher.html?raw').then(({default: html}) => GUI.load(html, function () {
        // translate to user-selected language
        i18n.localize();

        function enable_load_online_button() {
            $(".load_remote_file").text(i18n.getMessage('firmwareFlasherButtonLoadOnline')).removeClass('disabled');
        }

        function parse_hex(str, callback) {
            // parsing hex in different thread
            const worker = new Worker(new URL('./../js/workers/hex_parser.js', import.meta.url));
            
            // "callback"
            worker.onmessage = function (event) {
                callback(event.data);
            };

            // send data/string over for processing
            worker.postMessage(str);
            
        }

        function resetProgress() {
            $('.progress').val(0).removeClass('valid invalid');
            $('span.progressLabel').text(i18n.getMessage('firmwareFlasherLoadFirmwareFile'));
            $('div.git_info').slideUp();
            $('div.release_info').slideUp();
        }

        // Says why the chosen board has no firmware of the chosen variant
        function showVariantNote() {
            const $variant = $('select[name="firmware_variant"] option:selected');
            const $board = $('select[name="board"] option:selected');
            let reason = null;

            if ($variant.val() !== FIRMWARE_ONLY && $board.length && $board.val() !== '0') {
                reason = missingVariantReason(
                    $variant.val(),
                    $board.val(),
                    firmwareFlasherTab.releasesData ?? [],
                    firmwareFlasherTab.devReleasesData ?? [],
                    $('input.show_development_releases').is(':checked')
                );
            }
            if (reason) {
                $('#firmware_variant_note p').text(i18n.getMessage(VARIANT_NOTES[reason], [$board.text(), $variant.text()]));
            }
            $('#firmware_variant_note').toggle(reason !== null);
        }

        // Fills the version list for the chosen board and variant
        function showFirmwareVersions() {
            const $board = $('select[name="board"] option:selected');
            const target = $board.val();
            const variant = $('select[name="firmware_variant"]').val();
            const descriptors = (firmwareFlasherTab.releases?.[target] ?? []).filter(descriptor => descriptor.variant === variant);

            var versions_e = $('select[name="firmware_version"]').empty();
            if (!target || target == 0) {
                versions_e.append($("<option value='0'>{0}</option>".format(i18n.getMessage('firmwareFlasherOptionLabelSelectFirmwareVersion'))));
            } else {
                versions_e.append($("<option value='0'>{0} {1}</option>".format(i18n.getMessage('firmwareFlasherOptionLabelSelectFirmwareVersionFor'), $board.text())));
            }

            descriptors.forEach(function(descriptor) {
                var select_e =
                        $("<option value='{0}'>{0} - {1} - {2} ({3})</option>".format(
                                descriptor.version,
                                descriptor.target,
                                descriptor.date,
                                descriptor.status
                        )).data('summary', descriptor);

                versions_e.append(select_e);
            });

            showVariantNote();
        }

        $('input.show_development_releases').on('click', function () {
            let selectedTarget = String($('select[name="board"]').val());
            GUI.log(i18n.getMessage('selectedTarget') + selectedTarget);
            buildBoardOptions();
            GUI.log(i18n.getMessage('toggledRCs'));
            if (selectedTarget === "0") {
                firmwareFlasherTab.getTarget();
            } else {
                $('select[name="board"] option[value="' + selectedTarget + '"]').attr("selected", "selected");
                $('select[name="board"]').trigger('change');
            }
        });

        // Unlike a change of the board this also takes effect while a board is being flashed:
        // neither a loaded file nor a listed version of the previous variant may stay behind.
        $('select[name="firmware_variant"]').on('change', function () {
            variantChanges++;
            intel_hex = false;
            parsed_hex = false;
            localFirmwareLoaded = false;
            $('a.flash_firmware').addClass('disabled');
            $('a.load_remote_file').text(i18n.getMessage('firmwareFlasherButtonLoadOnline')).addClass('disabled');

            if (!GUI.connect_lock) {
                resetProgress();
            }
            // A single entry means that the releases are loading or offline
            if ($('select[name="board"] option').length > 1) {
                // Nightlies that arrived after a version was chosen are not in the lists yet
                const board = $('select[name="board"]').val();
                buildBoardOptions();
                $('select[name="board"]').val(board);
                $('.target_search').trigger('input');
                showFirmwareVersions();
            }
        });

        $('.target_search').on('input', function(){
            var searchText = $('.target_search').val().toLocaleLowerCase();

            $('#board_targets option').each(function(i){
                var target = $(this);
                //alert("Comparing " + searchText + " with " + target.text());
                if (searchText.length > 0 && i !== 0) { 
                    if (target.text().toLowerCase().includes(searchText) || target.val().toLowerCase().includes(searchText)) {
                        target.show();
                    } else {
                        target.hide();
                    }
                } else {
                    target.show();
                }
            });
        });

        var buildBoardOptions = function(releasesData) {
            const start = performance.now();
            var boards_e = $('select[name="board"]').empty();
            var versions_e = $('select[name="firmware_version"]').empty();
            var showDevReleases = ($('input.show_development_releases').is(':checked'));
            
            boards_e.append($("<option value='0'>{0}</option>".format(i18n.getMessage('firmwareFlasherOptionLabelSelectBoard'))));
            versions_e.append($("<option value='0'>{0}</option>".format(i18n.getMessage('firmwareFlasherOptionLabelSelectFirmwareVersion'))));

            var releases = {};
            var sortedTargets = [];
            var unsortedTargets = [];
            // The release lists are fetched asynchronously; the unstable toggle can run before either arrives.
            var stableReleases = Array.isArray(firmwareFlasherTab.releasesData) ? firmwareFlasherTab.releasesData : [];
            var hasDevReleases = showDevReleases && Array.isArray(firmwareFlasherTab.devReleasesData);

            stableReleases.forEach(function(release){
                release.assets.forEach(function(asset){
                    var result = parseFilename(asset.name);

                    if ((!showDevReleases && release.prerelease) || !result) {
                        return;
                    }
                    if($.inArray(result.target_id, unsortedTargets) == -1) {
                        unsortedTargets.push(result.target_id);
                    }
                });
            });

            if (hasDevReleases) {
                firmwareFlasherTab.devReleasesData.forEach(function (release) {
                    release.assets.forEach(function (asset) {
                        var result = parseDevFilename(asset.name);

                        if (result) {
                            if ($.inArray(result.target_id, unsortedTargets) == -1) {
                                unsortedTargets.push(result.target_id);
                            }
                        }
                    });
                });
            }

            sortedTargets = unsortedTargets.sort();

            sortedTargets.forEach(function(release) {
                releases[release] = [];
            });

            stableReleases.forEach(function(release){

                var versionFromTagExpression = /v?(.*)/;
                var matchVersionFromTag = versionFromTagExpression.exec(release.tag_name);
                var version = matchVersionFromTag[1];

                release.assets.forEach(function(asset){
                    var result = parseFilename(asset.name);
                    if ((!showDevReleases && release.prerelease) || !result) {
                        return;
                    }

                    if (result.format != 'hex') {
                        return;
                    }

                    var date = new Date(release.published_at);
                    var formattedDate = "{0}-{1}-{2} {3}:{4}".format(
                            date.getFullYear(),
                            date.getMonth() + 1,
                            date.getDate(),
                            date.getUTCHours(),
                            date.getMinutes()
                    );
                    
                    var descriptor = {
                        "releaseUrl": release.html_url,
                        "name"      : semver.clean(release.name),
                        "version"   : release.tag_name,
                        // Browser fetches are subject to CORS; GitHub Releases assets don't send
                        // CORS headers, so the browser build needs the GitHub Pages mirror instead.
                        // Desktop (Electron) isn't subject to CORS, so it keeps using the real
                        // Releases asset URL.
                        "url"       : globalThis.__INAV_BROWSER_BUILD__
                            ? `https://inavflight.github.io/firmware/${release.tag_name}/${asset.name}`
                            : asset.browser_download_url,
                        "file"      : asset.name,
                        "target_id" : result.target_id,
                        "target"    : result.target,
                        "date"      : formattedDate,
                        "notes"     : release.body,
                        "status"    : release.prerelease ? "release-candidate" : "stable",
                        "variant"   : result.variant
                    };
                    // Skip duplicate entries (e.g. both hyphen and underscore variants of same target+version)
                    if (!releases[result.target_id].some(d => d.version === descriptor.version && d.status === descriptor.status && d.variant === descriptor.variant)) {
                        releases[result.target_id].push(descriptor);
                    }
                });
            });

            if (hasDevReleases) {
                listedNightlies(firmwareFlasherTab.devReleasesData).forEach(function(release){
                    var versionFromTagExpression = /v?(.*)/;
                    var matchVersionFromTag = versionFromTagExpression.exec(release.tag_name);
                    var version = matchVersionFromTag[1];

                    release.assets.forEach(function(asset){
                        var result = parseDevFilename(asset.name);
                        if ((!showDevReleases && release.prerelease) || !result) {
                            return;
                        }

                        if (result.format != 'hex') {
                            return;
                        }

                        var date = new Date(release.published_at);
                        var formattedDate = "{0}-{1}-{2} {3}:{4}".format(
                                date.getFullYear(),
                                date.getMonth() + 1,
                                date.getDate(),
                                date.getUTCHours(),
                                date.getMinutes()
                        );

                        var descriptor = {
                            "releaseUrl": release.html_url,
                            "name"      : semver.clean(release.name),
                            "version"   : release.tag_name,
                            // See the equivalent stable-release block above for why this is gated.
                            "url"       : globalThis.__INAV_BROWSER_BUILD__
                                ? `https://inavflight.github.io/firmware/${release.tag_name}/${asset.name}`
                                : asset.browser_download_url,
                            "file"      : asset.name,
                            "target_id" : result.target_id,
                            "target"    : result.target,
                            "date"      : formattedDate,
                            "notes"     : release.body,
                            "status"    : release.prerelease ? "nightly" : "stable",
                            "variant"   : result.variant
                        };
                        // Skip duplicate entries (e.g. both hyphen and underscore variants of same target+version)
                        if (!releases[result.target_id].some(d => d.version === descriptor.version && d.status === descriptor.status && d.variant === descriptor.variant)) {
                            releases[result.target_id].push(descriptor);
                        }
                    });
                });
            }
            
            var selectTargets = [];
            Object.keys(releases)
                .sort()
                .forEach(function(target, i) {
                    // Every board has the standard firmware; the list does not change with the variant
                    var descriptors = releases[target].filter(d => d.variant === FIRMWARE_ONLY);
                    descriptors.forEach(function(descriptor){
                        if($.inArray(target, selectTargets) == -1) {
                            selectTargets.push(target);
                            var select_e =
                                    $("<option value='{0}'>{1}</option>".format(
                                            descriptor.target_id,
                                            descriptor.target
                                    )).data('summary', descriptor);
                            boards_e.append(select_e);
                        }
                    });
                });
            firmwareFlasherTab.releases = releases;
            showVariantNote();
            const end = performance.now();
            console.log(`buildBoardOptions: ${end - start} ms`)
            return;
        };

        // A toggle before the nightly list arrived built the board list without nightlies.
        var applyLateNightlyReleases = function () {
            if (GUI.active_tab !== firmwareFlasherTab) {
                return;
            }
            // The board change handler skips the version list while locked, so wait for the lock to clear.
            if (GUI.connect_lock) {
                setTimeout(applyLateNightlyReleases, 500);
                return;
            }
            // The rebuild fires the board change handler, which would discard a loaded local hex or chosen version.
            if (!$('input.show_development_releases').is(':checked') || !Array.isArray(firmwareFlasherTab.releasesData)
                    || localFirmwareLoaded || $('select[name="firmware_version"]').val() !== '0') {
                return;
            }
            let selectedTarget = String($('select[name="board"]').val());
            buildBoardOptions();
            if (selectedTarget !== '0' && selectedTarget !== 'null') {
                $('select[name="board"] option[value="' + selectedTarget + '"]').attr("selected", "selected");
                $('select[name="board"]').trigger('change');
            }
        };

        $.get('https://api.github.com/repos/iNavFlight/inav-nightly/releases?per_page=50', function(releasesData) {
            firmwareFlasherTab.devReleasesData = releasesData;
            applyLateNightlyReleases();
            // With unstable releases hidden the lists stay, but the nightlies can tell more about the board
            if (!$('input.show_development_releases').is(':checked')) {
                showVariantNote();
            }
        }).fail(function (data){
            firmwareFlasherTab.devReleasesData = [];
            if (data["responseJSON"]){
                GUI.log("<b>GITHUB Query Failed: <code>{0}</code></b>".format(data["responseJSON"].message));
            }
            $('select[name="board"]').empty().append('<option value="0">Offline</option>');
            $('select[name="firmware_version"]').empty().append('<option value="0">Offline</option>');
            $('a.auto_select_target').addClass('disabled');
            showVariantNote();
        });


        $.get('https://api.github.com/repos/iNavFlight/inav/releases?per_page=10', function (releasesData){
            firmwareFlasherTab.releasesData = releasesData;
            buildBoardOptions(releasesData);

            // bind events
            $('select[name="board"]').on('change', function () {

                $("a.load_remote_file").addClass('disabled');

                if (!GUI.connect_lock) {
                    resetProgress();
                    $('a.flash_firmware').addClass('disabled');
                    showFirmwareVersions();
                }
            });

            $('a.auto_select_target').removeClass('disabled');
            firmwareFlasherTab.getTarget();
        }).fail(function (data){
            if (data["responseJSON"]){
                GUI.log("<b>GITHUB Query Failed: <code>{0}</code></b>".format(data["responseJSON"].message));
            }
            $('select[name="board"]').empty().append('<option value="0">Offline</option>');
            $('select[name="firmware_version"]').empty().append('<option value="0">Offline</option>');
            $('a.auto_select_target').addClass('disabled');
        });

        $('a.load_file').on('click', function () {

            var options = {
                filters: [ { name: "HEX file", extensions: ['hex'] } ]
            };
            dialog.showOpenDialog(options).then(result =>  {
                if (result.canceled) {
                    return;
                }

                let filename;
                if (result.filePaths.length == 1) {
                    filename = result.filePaths[0];
                }
                
                $('div.git_info').slideUp();

                const requestedAt = variantChanges;
                console.log('Loading file from: ' + filename);

                window.electronAPI.readFile(filename).then(response => {

                    if (response.error) {
                        console.log("Error loading local file", response.erroe);
                        return;
                    }

                    console.log('File loaded');

                    parse_hex(response.data.toString(), function (data) {
                        if (requestedAt !== variantChanges) {
                            return;
                        }
                        parsed_hex = data;

                        if (parsed_hex) {
                            localFirmwareLoaded = true;
                            loadedVariant = splitVariant(filename.split(/[\\/]/).pop()).variant;
                            $('a.flash_firmware').removeClass('disabled');

                            $('span.progressLabel').text('Loaded Local Firmware: (' + parsed_hex.bytes_total + ' bytes)');
                        } else {
                            $('span.progressLabel').text(i18n.getMessage('firmwareFlasherHexCorrupted'));
                        }
                    });
                });

            }).catch(err => console.error('Failed to load local firmware:', err));

        });

        /**
         * Lock / Unlock the firmware download button according to the firmware selection dropdown.
         */
        $('select[name="firmware_version"]').on('change', function(evt){
            $('div.release_info').slideUp();
            $('a.flash_firmware').addClass('disabled');
            if (evt.target.value=="0") {
                $("a.load_remote_file").addClass('disabled');
            }
            else {
                enable_load_online_button();
            }
        });

        $('a.load_remote_file').on('click', function () {

            if ($('select[name="firmware_version"]').val() == "0") {
                GUI.log(i18n.getMessage('noFirmwareSelectedToLoad'));
                return;
            }

            const requestedAt = variantChanges;

            function process_hex(data, summary) {
                intel_hex = data;
                localFirmwareLoaded = false;

                parse_hex(intel_hex, function (data) {
                    if (requestedAt !== variantChanges) {
                        return;
                    }
                    parsed_hex = data;

                    if (parsed_hex) {
                        loadedVariant = summary.variant;
                        var url;

                        $('span.progressLabel').html('<a class="save_firmware" href="#" title="Save Firmware">Loaded Online Firmware: (' + parsed_hex.bytes_total + ' bytes)</a>');

                        $('a.flash_firmware').removeClass('disabled');

                        if (summary.commit) {
                            $.get('https://api.github.com/repos/iNavFlight/inav/commits/' + summary.commit, function (data) {
                                var data = data,
                                    d = new Date(data.commit.author.date),
                                    offset = d.getTimezoneOffset() / 60,
                                    date;

                                date = d.getFullYear() + '.' + ('0' + (d.getMonth() + 1)).slice(-2) + '.' + ('0' + (d.getDate())).slice(-2);
                                date += ' @ ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
                                date += (offset > 0) ? ' GMT+' + offset : ' GMT' + offset;

                                $('div.git_info .committer').text(data.commit.author.name);
                                $('div.git_info .date').text(date);
                                $('div.git_info .hash').text(data.sha.slice(0, 7)).prop('href', 'https://api.github.com/repos/iNavFlight/inav/commit/' + data.sha);

                                $('div.git_info .message').text(data.commit.message);

                                $('div.git_info').slideDown();
                            });
                        }

                        $('div.release_info .target').text(summary.target);

                        var status_e = $('div.release_info .status');
                        if (summary.status == 'release-candidate') {
                            $('div.release_info .status').html(i18n.getMessage('firmwareFlasherReleaseStatusReleaseCandidate')).show();
                        } else {
                            status_e.hide();
                        }

                        $('div.release_info .name').text(summary.name).prop('href', summary.releaseUrl);
                        $('div.release_info .date').text(summary.date);
                        $('div.release_info .status').text(summary.status);
                        $('div.release_info .file').text(summary.file).prop('href', summary.url);

                        var formattedNotes = marked.parse(summary.notes);
                        $('div.release_info .notes').html(formattedNotes);
                        // Make links in the release notes open in a new window
                        $('div.release_info .notes a').each(function () {
                            $(this).attr('target', '_blank');
                        });

                        $('div.release_info').slideDown();

                    } else {
                        $('span.progressLabel').text(i18n.getMessage('firmwareFlasherHexCorrupted'));
                    }
                });
            }

            function failed_to_load() {
                if (requestedAt !== variantChanges) {
                    return;
                }
                $('span.progressLabel').text(i18n.getMessage('firmwareFlasherFailedToLoadOnlineFirmware'));
                $('a.flash_firmware').addClass('disabled');
                enable_load_online_button();
            }

            var summary = $('select[name="firmware_version"] option:selected').data('summary');
            if (summary) { // undefined while list is loading or while running offline
                fileName = summary.file;
                $(".load_remote_file").text(i18n.getMessage('firmwareFlasherButtonLoading')).addClass('disabled');
                $.get(summary.url, function (data) {
                    if (requestedAt !== variantChanges) {
                        return;
                    }
                    enable_load_online_button();
                    process_hex(data, summary);
                }).fail(failed_to_load);
            } else {
                $('span.progressLabel').text(i18n.getMessage('firmwareFlasherFailedToLoadOnlineFirmware'));
            }
        });

        $('a.flash_firmware').on('click', function () {
            if (!$(this).hasClass('disabled')) {
                if (!GUI.connect_lock) { // button disabled while flashing is in progress
                    if (parsed_hex != false) {
                        var options = {};
                        var skipAutoRestore = false;

                        if ($('input.erase_chip').is(':checked')) {
                            if (loadedVariant === SERVO_TESTER_ONLY) {
                                GUI.log(i18n.getMessage('firmwareFlasherServoTesterKeepsSettings'));
                            } else {
                                options.erase_chip = true;
                            }
                        }

                        var originalPort = String($('div#port-picker #port').val());
                        var originalBaud = parseInt($('div#port-picker #baud').val());

                        var currentVersion = (FC.CONFIG && FC.CONFIG.flightControllerVersion) ? FC.CONFIG.flightControllerVersion : null;
                        var selectedSummary = $('select[name="firmware_version"] option:selected').data('summary');
                        var targetVersion = (!localFirmwareLoaded && selectedSummary) ? semver.clean(selectedSummary.version) : null;
                        var isMinorOrMajorUpdate = false;

                        if (currentVersion && targetVersion && semver.valid(currentVersion) && semver.valid(targetVersion)) {
                            var diffType = semver.diff(currentVersion, targetVersion);
                            if (diffType && diffType !== 'patch' && diffType !== 'prepatch' && diffType !== 'prerelease') {
                                isMinorOrMajorUpdate = true;
                            }
                        }

                        if (isMinorOrMajorUpdate && !options.erase_chip && loadedVariant !== SERVO_TESTER_ONLY) {
                            showVersionWarning(currentVersion, targetVersion, function onContinue() {
                                skipAutoRestore = true;
                                proceedWithFlash();
                            });
                            return; // wait for user decision
                        }

                        proceedWithFlash();
                        return;

                        function showVersionWarning(fromVer, toVer, onContinue) {
                            var $warn = $('#version-warning-overlay');
                            $warn.find('.version-warning-overlay__text').text(
                                i18n.getMessage('firmwareFlasherVersionWarningText', [fromVer, toVer])
                            );
                            $warn.removeClass('is-hidden');
                            i18n.localize($warn);

                            var $continueBtn = $warn.find('.version-warning-overlay__btn--continue');
                            var $cancelBtn = $warn.find('.version-warning-overlay__btn--cancel');

                            function cleanup() {
                                $continueBtn.off('click.versionWarn');
                                $cancelBtn.off('click.versionWarn');
                                $warn.addClass('is-hidden');
                            }

                            $cancelBtn.on('click.versionWarn', function(e) {
                                e.preventDefault();
                                cleanup();
                            });

                            $continueBtn.on('click.versionWarn', function(e) {
                                e.preventDefault();
                                cleanup();
                                onContinue();
                            });
                        }

                        function proceedWithFlash() {
                        BackupRestore.clearLastAutoBackup();

                        var restoreFlow = new FlashRestoreFlow({
                            options,
                            skipAutoRestore,
                            originalPort,
                            originalBaud,
                            targetVersion,
                            disconnectSafely,
                        });

                        if (String($('div#port-picker #port').val()) != 'DFU') {
                            if (String($('div#port-picker #port').val()) != '0') {
                                var port = String($('div#port-picker #port').val()),
                                    baud;

                                switch (GUI.operating_system) {
                                    case 'Windows':
                                    case 'MacOS':
                                    case 'ChromeOS':
                                    case 'Linux':
                                    case 'UNIX':
                                        baud = 921600;
                                        break;

                                    default:
                                        baud = 115200;
                                }

                                if ($('input.updating').is(':checked')) {
                                    options.no_reboot = true;
                                } else {
                                    options.reboot_baud = parseInt($('div#port-picker #baud').val());
                                }

                                if ($('input.flash_manual_baud').is(':checked')) {
                                    baud = parseInt($('#flash_manual_baud_rate').val());
                                }

                                if (!options.no_reboot) {
                                    options.onCliReady = BackupRestore.createOnCliReadyHandler(function(msgKey) {
                                        $('span.progressLabel').text(i18n.getMessage(msgKey));
                                    }, async function(flash) {
                                        if (!options.erase_chip || await dialog.confirm(i18n.getMessage('firmwareFlasherEraseWithoutBackup'))) {
                                            flash();
                                            return;
                                        }
                                        $('span.progressLabel').text(i18n.getMessage('firmwareFlasherFlashCancelled'));
                                        await BackupRestore._exitCli();
                                        disconnectSafely(function() { GUI.connect_lock = false; });
                                    });
                                }

                                STM32.connect(port, baud, parsed_hex, options, () => restoreFlow.onFlashComplete());
                            } else {
                                console.log('Please select valid serial port');
                                GUI.log(i18n.getMessage('selectValidSerialPort'));
                            }
                        } else {
                            STM32DFU.connect(usbDevices, parsed_hex, options, () => restoreFlow.onFlashComplete());
                        }

                        } // end proceedWithFlash

                    } else {
                        $('span.progressLabel').text(i18n.getMessage('firmwareFlasherFirmwareNotLoaded'));
                    }
                }
            }
        });

        $('a.backup_config').on('click', function () {
            if (GUI.connect_lock) return;

            var port = String($('div#port-picker #port').val());
            if (port === '0' || port === 'DFU') {
                GUI.log(i18n.getMessage('selectValidSerialPort'));
                return;
            }

            $('span.progressLabel').text(i18n.getMessage('backupRestoreStatusConnecting'));

            var rebootBaud = parseInt($('div#port-picker #baud').val());
            GUI.connect_lock = true;

            CONFIGURATOR.connection.connect(port, {bitrate: rebootBaud}, function(openInfo) {
                if (!openInfo) {
                    GUI.connect_lock = false;
                    GUI.log(i18n.getMessage('failedToOpenSerialPort'));
                    return;
                }

                BackupRestore.performBackupToFile(function(msgKey) {
                    $('span.progressLabel').text(i18n.getMessage(msgKey));
                }).then(function(result) {
                    if (result) {
                        GUI.log(i18n.getMessage('backupRestoreBackupSaved', [result.filePath]));
                        $('span.progressLabel').text(i18n.getMessage('backupRestoreBackupComplete'));
                    } else {
                        $('span.progressLabel').text(i18n.getMessage('backupRestoreBackupCancelled'));
                    }
                    disconnectSafely(function() {
                        GUI.connect_lock = false;
                    });
                }).catch(function(err) {
                    console.error('Backup failed:', err);
                    GUI.log(i18n.getMessage('backupRestoreBackupFailed'));
                    $('span.progressLabel').text(i18n.getMessage('backupRestoreBackupFailed'));
                    disconnectSafely(function() {
                        GUI.connect_lock = false;
                    });
                });
            });
        });

        $('a.restore_config').on('click', async function () {
            if (GUI.connect_lock) return;

            var port = String($('div#port-picker #port').val());
            if (port === '0' || port === 'DFU') {
                GUI.log(i18n.getMessage('selectValidSerialPort'));
                return;
            }

            var backupDir = await window.electronAPI.getBackupDir();
            var fileResult = await window.electronAPI.showOpenDialog({
                defaultPath: backupDir,
                filters: [
                    { name: 'CLI/TXT', extensions: ['cli', 'txt'] },
                    { name: 'ALL', extensions: ['*'] },
                ],
                properties: ['openFile'],
            });

            if (fileResult.canceled || !fileResult.filePaths || fileResult.filePaths.length === 0) {
                $('span.progressLabel').text(i18n.getMessage('backupRestoreRestoreCancelled'));
                return;
            }

            var fileResponse = await window.electronAPI.readFile(fileResult.filePaths[0]);
            if (fileResponse.error) {
                GUI.log(i18n.getMessage('backupRestoreRestoreFailed'));
                $('span.progressLabel').text(i18n.getMessage('backupRestoreRestoreFailed'));
                return;
            }

            var fileData = fileResponse.data;

            var $overlay = $('#restore-overlay');
            var $overlayStatus = $overlay.find('.restore-overlay__status');
            var $overlayFill = $overlay.find('.restore-overlay__progress-fill');
            var $overlayText = $overlay.find('.restore-overlay__progress-text');
            $overlayFill.css('width', '0%');
            $overlayText.text('');
            $overlayStatus.text(i18n.getMessage('backupRestoreStatusConnecting'));
            $overlay.removeClass('is-hidden');

            $('span.progressLabel').text(i18n.getMessage('backupRestoreStatusConnecting'));

            var rebootBaud = parseInt($('div#port-picker #baud').val());
            GUI.connect_lock = true;

            CONFIGURATOR.connection.connect(port, {bitrate: rebootBaud}, function(openInfo) {
                if (!openInfo) {
                    $overlay.addClass('is-hidden');
                    GUI.connect_lock = false;
                    GUI.log(i18n.getMessage('failedToOpenSerialPort'));
                    return;
                }

                $overlayStatus.text(i18n.getMessage('backupRestoreStatusConnecting'));
                MSP.disconnect_cleanup();
                var mspListener = function(info) { MSP.read(info); };
                CONFIGURATOR.connection.addOnReceiveCallback(mspListener);

                // FC.CONFIG is null until the first connect calls resetState(). Guarded on
                // !FC.CONFIG so a cached version survives for the query's timeout path.
                if (!FC.CONFIG) {
                    FC.resetState();
                }

                var versionQueryDone = false;
                var versionQueryTimeout = setTimeout(function() {
                    if (!versionQueryDone) {
                        versionQueryDone = true;
                        CONFIGURATOR.connection.removeOnReceiveCallback(mspListener);
                        console.warn('MSP_FC_VERSION query timed out, using cached version');
                        proceedAfterVersionQuery();
                    }
                }, 3000);

                MSP.send_message(MSPCodes.MSP_FC_VERSION, false, false, function() {
                    MSP.send_message(MSPCodes.MSP_BOARD_INFO, false, false, function() {
                        if (!versionQueryDone) {
                            versionQueryDone = true;
                            clearTimeout(versionQueryTimeout);
                            CONFIGURATOR.connection.removeOnReceiveCallback(mspListener);
                            if (isServoTesterOnlyFirmware(FC.CONFIG.capabilities)) {
                                refuseRestore();
                            } else {
                                proceedAfterVersionQuery();
                            }
                        }
                    });
                });

                // It stores no settings
                function refuseRestore() {
                    $overlay.addClass('is-hidden');
                    $('span.progressLabel').text(i18n.getMessage('backupRestoreRestoreFailed'));
                    disconnectSafely(function() { GUI.connect_lock = false; });
                    dialog.alert(i18n.getMessage('servoTesterOnlyFirmware'));
                }

                function proceedAfterVersionQuery() {
                    var currentFcVersion = FC.CONFIG.flightControllerVersion;
                    var { dataToRestore, migrationResult } = prepareRestoreData(fileData, currentFcVersion);

                    if (migrationResult && (migrationResult.summary.totalChanges > 0 ||
                                           migrationResult.summary.warnings.length > 0)) {
                        $overlay.addClass('is-hidden');
                        showMigrationPreview(migrationResult.summary, function onContinue() {
                            GUI.log(i18n.getMessage('backupRestoreMigrationApplied', [
                                migrationResult.summary.fromVersion,
                                migrationResult.summary.toVersion,
                                migrationResult.summary.totalChanges.toString()
                            ]));
                            $overlay.removeClass('is-hidden');
                            executeRestore(port, rebootBaud, dataToRestore, $overlay, { disconnectSafely });
                        }, function onCancel() {
                            $('span.progressLabel').text(i18n.getMessage('backupRestoreRestoreCancelled'));
                            disconnectSafely(function() { GUI.connect_lock = false; });
                        });
                    } else {
                        executeRestore(port, rebootBaud, dataToRestore, $overlay, { disconnectSafely });
                    }
                }
            });
        });

        $('a.open_backups_folder').on('click', function (e) {
            e.preventDefault();
            window.electronAPI.openBackupDir();
        });

        $(document).on('click', 'span.progressLabel a.save_firmware', function () {
            var options = {
                defaultPath: fileName,
                filters: [ {name: "HEX File", extensions: ['hex'] } ]
            };
            dialog.showSaveDialog(options).then(result => {
                if (result.canceled) {
                    return;
                }
                fs.writeFileSync(result.filePath, intel_hex, (err) => {
                    if (err) {
                        GUI.log(i18n.getMessage('ErrorWritingFile'));
                        return console.error(err);
                    }
                });
                let sFilename = String(result.filePath.split('\\').pop().split('/').pop());
                GUI.log(sFilename + i18n.getMessage('savedSuccessfully'));
            });
        });

        
        if (store.get('no_reboot_sequence', false)) {
            $('input.updating').prop('checked', true);
            $('.flash_on_connect_wrapper').show();
        } else {
            $('input.updating').prop('checked', false);
        }

        // bind UI hook so the status is saved on change
        $('input.updating').on('change', function () {
            var status = $(this).is(':checked');

            if (status) {
                $('.flash_on_connect_wrapper').show();
            } else {
                $('input.flash_on_connect').prop('checked', false).trigger('change');
                $('.flash_on_connect_wrapper').hide();
            }

            store.set('no_reboot_sequence', status);
        });

        $('input.updating').trigger('change');
        
        if (store.get('flash_manual_baud', false)) {
            $('input.flash_manual_baud').prop('checked', true);
        } else {
            $('input.flash_manual_baud').prop('checked', false);
        }

        // bind UI hook so the status is saved on change
        $('input.flash_manual_baud').on('change', function () {
            var status = $(this).is(':checked');
            store.set('flash_manual_baud', status);
        });

        $('input.flash_manual_baud').trigger('change');
        

        var flash_manual_baud_rate = store.get('flash_manual_baud_rate', '');
        $('#flash_manual_baud_rate').val(flash_manual_baud_rate);

        // bind UI hook so the status is saved on change
        $('#flash_manual_baud_rate').on('change', function () {
            var baud = parseInt($('#flash_manual_baud_rate').val());
            store.set('flash_manual_baud_rate', baud);
        });

        $('input.flash_manual_baud_rate').trigger('change');

        
        if (store.get('flash_on_connect', false)) {
            $('input.flash_on_connect').prop('checked', true);
        } else {
            $('input.flash_on_connect').prop('checked', false);
        }

        $('input.flash_on_connect').on('change', function () {
            var status = $(this).is(':checked');

            if (status) {
                var catch_new_port = function () {
                    PortHandler.port_detected('flash_detected_device', function (result) {
                        var port = result[0];

                        if (!GUI.connect_lock) {
                            GUI.log('Detected: <strong>' + port + '</strong> - triggering flash on connect');
                            console.log('Detected: ' + port + ' - triggering flash on connect');

                            // Trigger regular Flashing sequence
                            timeout.add('initialization_timeout', function () {
                                $('a.flash_firmware').trigger( "click" );
                            }, 100); // timeout so bus have time to initialize after being detected by the system
                        } else {
                            GUI.log('Detected <strong>' + port + '</strong> - previous device still flashing, please replug to try again');
                        }

                        // Since current port_detected request was consumed, create new one
                        catch_new_port();
                    }, false, true);
                };

                catch_new_port();
            } else {
                PortHandler.flush_callbacks();
            }

            store.set('flash_on_connect', status);
        }).trigger('change');
        

        
        if (store.get('erase_chip', false)) {
            $('input.erase_chip').prop('checked', true);
        } else {
            $('input.erase_chip').prop('checked', false);
        }

        // bind UI hook so the status is saved on change
        $('input.erase_chip').on('change', async function () {
            store.set('erase_chip', $(this).is(':checked'));
        });

        $('input.erase_chip').trigger('change');

        

        $(document).keypress(function (e) {
            if (e.which == 13) { // enter
                // Trigger regular Flashing sequence
                $('a.flash_firmware').trigger( "click" );
            }
        });

        $('a.auto_select_target').on('click', function () {
            firmwareFlasherTab.getTarget();
        });

        GUI.content_ready(callback);
    })).catch(err => console.error('Failed to load the firmware flasher tab:', err));
};

firmwareFlasherTab.FLASH_MESSAGE_TYPES = {NEUTRAL : 'NEUTRAL',
                                             VALID   : 'VALID',
                                             INVALID : 'INVALID',
                                             ACTION  : 'ACTION'};

firmwareFlasherTab.flashingMessage = function(message, type) {
    let self = this;

    let progressLabel_e = $('span.progressLabel');
    switch (type) {
        case self.FLASH_MESSAGE_TYPES.VALID:
            progressLabel_e.removeClass('invalid actionRequired')
                           .addClass('valid');
            break;
        case self.FLASH_MESSAGE_TYPES.INVALID:
            progressLabel_e.removeClass('valid actionRequired')
                           .addClass('invalid');
            break;
        case self.FLASH_MESSAGE_TYPES.ACTION:
            progressLabel_e.removeClass('valid invalid')
                           .addClass('actionRequired');
            break;
        case self.FLASH_MESSAGE_TYPES.NEUTRAL:
        default:
            progressLabel_e.removeClass('valid invalid actionRequired');
            break;
    }
    if (message != null) {
        progressLabel_e.html(message);
    }

    return self;
};

firmwareFlasherTab.flashProgress = function(value) {
    $('.progress').val(value);

    return this;
};

firmwareFlasherTab.cleanup = function (callback) {
    PortHandler.flush_callbacks();

    // unbind "global" events
    $(document).unbind('keypress');
    $(document).off('click', 'span.progressLabel a');

    if (callback) callback();
};

firmwareFlasherTab.getTarget = function() {
    GUI.log(i18n.getMessage('automaticTargetSelect'));
    
    var selected_baud = parseInt($('#baud').val());
    var selected_port = $('#port').find('option:selected').data().isManual ? $('#port-override').val() : String($('#port').val());
    
    if (selected_port !== 'DFU') {
        if (!selected_port || selected_port == '0') {
            GUI.log(i18n.getMessage('targetPrefetchFailNoPort'));
        } else {
            console.log('Connecting to: ' + selected_port);
            GUI.connecting_to = selected_port;

            if (selected_port == 'tcp' || selected_port == 'udp') {
                CONFIGURATOR.connection.connect($portOverride.val(), {}, firmwareFlasherTab.onOpen);
            } else {
                CONFIGURATOR.connection.connect(selected_port, {bitrate: selected_baud}, firmwareFlasherTab.onOpen);
            }
        }
    } else {
        GUI.log(i18n.getMessage('targetPrefetchFailDFU'));
    }
};

firmwareFlasherTab.onOpen = async function(openInfo) {
    if (openInfo) {
        GUI.connected_to = GUI.connecting_to;

        // reset connecting_to
        GUI.connecting_to = false;

        // save selected port with chrome.storage if the port differs
        var last_used_port = store.get('last_used_port', '');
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

        CONFIGURATOR.connection.addOnReceiveListener(SerialBackend.read_serial);

        // disconnect after 10 seconds with error if we don't get IDENT data
        timeout.add('connecting', function () {
            if (!CONFIGURATOR.connectionValid) {
                GUI.log(i18n.getMessage('targetPrefetchFail') + i18n.getMessage('noConfigurationReceived'));

                firmwareFlasherTab.closeTempConnection();
            }
        }, 10000);

        FC.resetState();

        // request configuration data. Start with MSPv1 and
        // upgrade to MSPv2 if possible.
        MSP.protocolVersion = MSP.constants.PROTOCOL_V2;
        MSP.send_message(MSPCodes.MSP_API_VERSION, false, false, function () {
            
            if (FC.CONFIG.apiVersion === "0.0.0") {
                GUI.log("Cannot prefetch target: <span style='color: red; font-weight: bolder'><strong>" + i18n.getMessage("illegalStateRestartRequired") + "</strong></span>");
                FC.restartRequired = true;
                return;
            }

            MSP.send_message(MSPCodes.MSP_FC_VARIANT, false, false, function () {
                if (FC.CONFIG.flightControllerIdentifier == 'INAV') {
                    MSP.send_message(MSPCodes.MSP_FC_VERSION, false, false, function () {
                        if (semver.lt(FC.CONFIG.flightControllerVersion, "5.0.0")) {
                            GUI.log(i18n.getMessage('targetPrefetchFailOld'));
                            firmwareFlasherTab.closeTempConnection();
                        } else {
                            mspHelper.getCraftName(function(name) {
                                if (name) {
                                    FC.CONFIG.name = name;
                                }
                                firmwareFlasherTab.onValidFirmware();  
                            });
                        }
                    });
                } else {
                    GUI.log(i18n.getMessage('targetPrefetchFailNonINAV'));
                    firmwareFlasherTab.closeTempConnection();
                }
            });
        });
    } else {
        GUI.log(i18n.getMessage('targetPrefetchFail') + i18n.getMessage('serialPortOpenFail'));
        return;
    }
};

firmwareFlasherTab.onValidFirmware = function() {
    MSP.send_message(MSPCodes.MSP_BUILD_INFO, false, false, function () {
        MSP.send_message(MSPCodes.MSP_BOARD_INFO, false, false, function () {
            var boardSelect = $('select[name="board"]');
            var normalizedTarget = normalizeTargetName(FC.CONFIG.target);
            boardSelect.val(normalizedTarget);

            GUI.log(i18n.getMessage('targetPrefetchsuccessful') + FC.CONFIG.target);

            firmwareFlasherTab.closeTempConnection();

            // Only trigger change if the board was actually found and selected
            if (boardSelect.val() === normalizedTarget) {
                boardSelect.trigger('change');
            }
        });
    });
};

firmwareFlasherTab.closeTempConnection = function() {
    timeout.killAll();
    interval.killAll(['global_data_refresh', 'msp-load-update', 'ltm-connection-check']);

    mspQueue.flush();
    mspQueue.freeHardLock();
    mspQueue.freeSoftLock();
    mspDeduplicationQueue.flush();
    CONFIGURATOR.connection.emptyOutputBuffer();

    CONFIGURATOR.connectionValid = false;
    GUI.connected_to = false;

    CONFIGURATOR.connection.disconnect();
    MSP.disconnect_cleanup();
};
export default firmwareFlasherTab;
