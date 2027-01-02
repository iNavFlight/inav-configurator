'use strict';

import $ from 'jquery';
import i18n from '../js/localization';
import BackupRestore from '../js/backup_restore';
import RP2350UF2 from '../js/protocols/rp2350uf2';
import { appendConfigErase } from '../js/protocols/uf2';

/**
 * RP2350 (.uf2) helpers for the Firmware Flasher tab.
 *
 * Extracted from firmware_flasher.js so the tab's closures stay shallow. Everything the
 * helpers need is passed in explicitly.
 */

// Browser build file IDs are "browser-file-<n>-<name>" (js/browser/platform.js).
const BROWSER_FILE_ID_PREFIX = /^browser-file-\d+-/;
const FILE_EXTENSION = /\.[^.]*$/;

/**
 * Adds a release to the target's list, skipping duplicates of the same version and status
 * (e.g. both hyphen and underscore variants of a target name). A target can publish both a
 * .hex and a .uf2 for the same version; the .uf2 is the one to flash.
 */
export function addReleaseDescriptor(list, descriptor) {
    const index = list.findIndex(d => d.version === descriptor.version && d.status === descriptor.status);
    if (index === -1) {
        list.push(descriptor);
    } else if (descriptor.format === 'uf2' && list[index].format !== 'uf2') {
        list[index] = descriptor;
    }
}

/** File name of a local .uf2, without the directory and the browser build's file ID prefix. */
export function localUf2FileName(filePath) {
    return filePath.split(/[\\/]/).pop().replace(BROWSER_FILE_ID_PREFIX, '');
}

/** The file read / downloaded as a Uint8Array view. */
export function toUint8Array(data) {
    return data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/**
 * Downloads an online .uf2. Rejects on network / HTTP errors only.
 * @returns {Promise<ArrayBuffer>}
 */
export async function downloadUf2(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error('HTTP ' + response.status);
    }
    return response.arrayBuffer();
}

function showProgressLabel(msgKey) {
    $('span.progressLabel').text(i18n.getMessage(msgKey));
}

/**
 * Flashes a validated UF2 image through the RP2350 BOOTSEL drive.
 * @param {object}   args
 * @param {Uint8Array} args.image        validated UF2 image
 * @param {?object}    args.configArea   settings area from binary_info
 * @param {boolean}    args.eraseChip    append 0xFF blocks over the settings area
 * @param {string}     args.port         port used to reboot the FC to BOOTSEL
 * @param {number}     args.baud         baud rate for the reboot
 * @param {boolean}    args.noReboot     FC is already in BOOTSEL ("No reboot sequence")
 * @param {string}     args.fileName     name of the loaded firmware file
 * @param {function}   onComplete        called after a successful flash
 * @returns {void}
 */
export function flashUf2({ image, configArea, eraseChip, port, baud, noReboot, fileName }, onComplete) {
    const onCliReady = noReboot ? null : BackupRestore.createOnCliReadyHandler(showProgressLabel);
    const flashImage = eraseChip ? appendConfigErase(image, configArea) : image;

    // Errors are handled here, so callers do not get a promise to handle.
    RP2350UF2.flash(flashImage, {
        port,
        rebootBaud: baud,
        noReboot,
        onCliReady,
        fileName: fileName.replace(FILE_EXTENSION, '') + '.uf2',
    }, onComplete).catch(err => console.error('UF2 flashing failed:', err));
}
