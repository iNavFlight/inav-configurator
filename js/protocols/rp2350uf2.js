'use strict';

// Flashes RP2350 boards by copying a .uf2 onto the ROM bootloader (BOOTSEL) USB drive
// the user selects.

import GUI from './../gui';
import i18n from './../localization';
import CONFIGURATOR from './../data_storage';
import STM32 from './stm32';
import firmwareFlasherTab from '../../tabs/firmware_flasher';

const DRIVE_POLL_MS = 500;
const DRIVE_GONE_WAIT_MS = 15000;   // ROM reboots once it received the last block

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function message(key, type, params) {
    firmwareFlasherTab.flashingMessage(i18n.getMessage(key, params), type);
}

const RP2350UF2 = {
    async waitForDriveGone(timeoutMs) {
        const deadline = Date.now() + timeoutMs;
        do {
            if (!(await window.electronAPI.uf2IsDrivePresent())) {
                return true;
            }
            await sleep(DRIVE_POLL_MS);
        } while (Date.now() < deadline);
        return false;
    },

    rebootToBootsel(port, rebootBaud, onCliReady) {
        return new Promise(resolve => {
            CONFIGURATOR.connection.connect(port, { bitrate: rebootBaud }, openInfo => {
                if (!openInfo) {
                    GUI.log(i18n.getMessage('failedToOpenSerialPort'));
                    resolve(false);
                    return;
                }
                STM32.sendRebootCommand(success => resolve(success), onCliReady);
            });
        });
    },

    // The main process opens the dialog and keeps the selected drive; the path returned
    // here is only for messages.
    async selectDrive() {
        const result = await window.electronAPI.uf2SelectDrive(i18n.getMessage('firmwareFlasherUf2SelectDriveTitle'));
        return result.canceled ? null : result;
    },

    async writeImage(image) {
        const progressHandler = window.electronAPI.onUf2Progress((written, total) => {
            firmwareFlasherTab.flashProgress(Math.round(written / total * 100));
        });
        try {
            return await window.electronAPI.uf2WriteImage(image);
        } finally {
            window.electronAPI.offUf2Progress(progressHandler);
        }
    },

    fail(key, params) {
        message(key, firmwareFlasherTab.FLASH_MESSAGE_TYPES.INVALID, params);
        GUI.log(i18n.getMessage(key, params));
        $('.progress').addClass('invalid');
        GUI.connect_lock = false;
    },

    // Browser builds cannot write to the drive: the user gets the image as a download.
    async downloadImage(image, fileName) {
        try {
            await window.electronAPI.writeFile(fileName, image);
            message('firmwareFlasherUf2Downloaded', firmwareFlasherTab.FLASH_MESSAGE_TYPES.ACTION);
        } catch (err) {
            console.error('UF2 download failed:', err);
            this.fail('firmwareFlasherUf2CopyFailed', [err.message || String(err)]);
        }
    },

    async rebootIfRequested(options) {
        const port = options.port;
        if (options.noReboot || !port || port === '0' || port === 'DFU') {
            return;
        }
        GUI.log(i18n.getMessage('firmwareFlasherUf2Rebooting'));
        if (!(await this.rebootToBootsel(port, options.rebootBaud, options.onCliReady))) {
            GUI.log(i18n.getMessage('firmwareFlasherUf2RebootFailed'));
        }
    },

    /**
     * Copies the image to the selected drive and waits for the ROM to take it.
     * @returns {Promise<?{key: string, params?: Array}>}  null on success, else the failure message
     */
    async copyImage(image) {
        const write = await this.writeImage(image);
        const writeError = write.error;
        if (writeError) {
            console.log('UF2 write error after ' + write.written + ' of ' + write.total + ' bytes: ' + writeError);
            // Not every block reached the drive (e.g. cable pulled): the drive vanishing
            // proves nothing then.
            if (write.written < write.total || write.total === 0) {
                return { key: 'firmwareFlasherUf2CopyFailed', params: [writeError] };
            }
        }

        // The drive vanishing means the ROM got every block, even if the last flush or
        // close() failed because the device rebooted.
        if (!(await this.waitForDriveGone(DRIVE_GONE_WAIT_MS))) {
            return writeError
                ? { key: 'firmwareFlasherUf2CopyFailed', params: [writeError] }
                : { key: 'firmwareFlasherUf2NotAccepted' };
        }
        return null;
    },

    /** @returns {Promise<boolean>} true when the board took the image */
    async flashToDrive(image, options) {
        await this.rebootIfRequested(options);

        message('firmwareFlasherUf2SelectDrive', firmwareFlasherTab.FLASH_MESSAGE_TYPES.ACTION);
        const selection = await this.selectDrive();
        if (!selection) {
            message('firmwareFlasherUf2Cancelled', firmwareFlasherTab.FLASH_MESSAGE_TYPES.NEUTRAL);
            GUI.connect_lock = false;
            return false;
        }

        if (!selection.isRp2350) {
            this.fail('firmwareFlasherUf2NotRp2350Drive', [selection.drive]);
            return false;
        }

        message('firmwareFlasherUf2Copying', firmwareFlasherTab.FLASH_MESSAGE_TYPES.NEUTRAL, [selection.drive]);

        const failure = await this.copyImage(image);
        if (failure) {
            this.fail(failure.key, failure.params);
            return false;
        }

        firmwareFlasherTab.flashProgress(100);
        $('.progress').addClass('valid');
        message('stm32ProgrammingSuccessful', firmwareFlasherTab.FLASH_MESSAGE_TYPES.VALID);
        GUI.log(i18n.getMessage('stm32ProgrammingSuccessful'));
        GUI.connect_lock = false;
        return true;
    },

    /**
     * @param {Uint8Array} image      validated UF2 image
     * @param {object}     options    { port, rebootBaud, noReboot, onCliReady, fileName }
     * @param {function}   callback   called after a successful flash
     */
    async flash(image, options, callback) {
        if (globalThis.__INAV_BROWSER_BUILD__) {
            await this.downloadImage(image, options.fileName);
            return;
        }

        GUI.connect_lock = true;
        $('.progress').val(0).removeClass('valid invalid');

        let flashed;
        try {
            flashed = await this.flashToDrive(image, options);
        } catch (err) {
            console.error('UF2 flashing failed:', err);
            this.fail('firmwareFlasherUf2CopyFailed', [err.message || String(err)]);
            return;
        }

        if (flashed && callback) {
            callback();
        }
    },
};

export default RP2350UF2;
