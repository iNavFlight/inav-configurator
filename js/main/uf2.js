import path from 'node:path';
import { readFile, open } from 'node:fs/promises';

// RP2350 ROM bootloader (BOOTSEL) mass-storage drive: INFO_UF2.TXT contains "Board-ID: RP2350".
const INFO_FILE = 'INFO_UF2.TXT';
const BOARD_ID = /^Board-ID:\s*RP2350\s*$/m;
const WRITE_CHUNK_SIZE = 64 * 512; // 64 UF2 blocks
const TARGET_FILE_NAME = 'INAV.UF2';
const UF2_BLOCK_SIZE = 512;
const UF2_MAX_IMAGE_SIZE = 64 * 1024 * 1024;

// Drive picked in the main-process folder dialog. The renderer never passes a path, so it
// can only write to the folder the user selected.
let selectedDrive = null;

async function isRp2350Drive(drive) {
    if (typeof drive !== 'string' || !path.isAbsolute(drive)) {
        return false;
    }
    try {
        const info = await readFile(path.join(drive, INFO_FILE), 'utf8');
        return BOARD_ID.test(info);
    } catch {
        return false;
    }
}

/**
 * Writes the UF2 image to the user-selected BOOTSEL drive, flushing every chunk so the
 * progress is real. The ROM reboots the chip once it received the last block, so the
 * drive can vanish before the last flush or close() returns; the caller decides success
 * by watching the drive disappear, but only when every byte was handed to the drive.
 * @returns {Promise<{error: false|string, written: number, total: number}>}
 *          written counts the bytes passed to write() before any error
 */
async function writeImage(drive, data, onProgress) {
    const result = (error, written = 0, total = 0) => ({ error, written, total });

    if (!(await isRp2350Drive(drive))) {
        return result('Not an RP2350 bootloader drive: ' + drive);
    }

    let image;
    if (data instanceof Uint8Array) {
        image = data;
    } else if (data instanceof ArrayBuffer) {
        image = new Uint8Array(data);
    } else {
        return result('Invalid UF2 image');
    }
    if (image.length === 0 || image.length % UF2_BLOCK_SIZE !== 0 || image.length > UF2_MAX_IMAGE_SIZE) {
        return result('Invalid UF2 image size: ' + image.length);
    }

    let handle;
    let total = 0;
    try {
        handle = await open(path.join(drive, TARGET_FILE_NAME), 'w');
        for (let offset = 0; offset < image.length; offset += WRITE_CHUNK_SIZE) {
            const chunk = image.subarray(offset, Math.min(offset + WRITE_CHUNK_SIZE, image.length));
            for (let written = 0; written < chunk.length;) {
                const { bytesWritten } = await handle.write(chunk, written, chunk.length - written);
                written += bytesWritten;
                total += bytesWritten;
            }
            await handle.datasync();
            onProgress(offset + chunk.length, image.length);
        }
        await handle.close();
        return result(false, total, image.length);
    } catch (err) {
        if (handle) {
            await handle.close().catch(() => {});
        }
        return result(err.message || String(err), total, image.length);
    }
}

/**
 * Remembers the folder picked in the dialog when it is an RP2350 bootloader drive.
 * @returns {Promise<boolean>} true when the folder is an RP2350 bootloader drive
 */
async function selectDrive(drive) {
    selectedDrive = null;
    if (!(await isRp2350Drive(drive))) {
        return false;
    }
    selectedDrive = drive;
    return true;
}

function isSelectedDrivePresent() {
    return selectedDrive ? isRp2350Drive(selectedDrive) : Promise.resolve(false);
}

function writeSelectedImage(data, onProgress) {
    if (!selectedDrive) {
        return Promise.resolve({ error: 'No RP2350 bootloader drive selected', written: 0, total: 0 });
    }
    return writeImage(selectedDrive, data, onProgress);
}

export default { isRp2350Drive, writeImage, selectDrive, isSelectedDrivePresent, writeSelectedImage };
