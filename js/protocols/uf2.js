'use strict';

// UF2 image handling for RP2350 targets (https://github.com/microsoft/uf2).
// Pure functions only: used by the firmware flasher and by the unit tests.

const UF2_MAGIC_START0 = 0x0A324655;
const UF2_MAGIC_START1 = 0x9E5D5157;
const UF2_MAGIC_END = 0x0AB16F30;
const UF2_FLAG_NOT_MAIN_FLASH = 0x00000001;
const UF2_FLAG_FAMILY_ID_PRESENT = 0x00002000;
const UF2_BLOCK_SIZE = 512;
const UF2_PAYLOAD_SIZE = 256;
const UF2_DATA_OFFSET = 32;
const UF2_MAX_PAYLOAD_SIZE = 476; // UF2_BLOCK_SIZE - header (32) - magicEnd (4)

const RP2350_FAMILIES = new Set([
    0xe48bff57, // absolute
    0xe48bff59, // rp2350-arm-s (used by the INAV build)
    0xe48bff5a, // rp2350-riscv
    0xe48bff5b, // rp2350-arm-ns
]);

const RP2350_FLASH_START = 0x10000000;
const RP2350_FLASH_END = 0x12000000; // 32 MB XIP window

// pico-sdk binary_info (src/common/pico_binary_info/include/pico/binary_info/{defs,structure}.h)
const BINARY_INFO_MARKER_START = 0x7188ebf2;
const BINARY_INFO_MARKER_END = 0xe71aa390;
const BINARY_INFO_HEADER_SEARCH_BYTES = 4096;
const BINARY_INFO_MAX_ENTRIES = 1024;
const BINARY_INFO_TYPE_BLOCK_DEVICE = 7;
// Published by src/main/drivers/system_rp2350.c in the firmware.
const BINARY_INFO_TAG_INAV = 0x4E49; // BINARY_INFO_MAKE_TAG('I', 'N')
const BINARY_INFO_INAV_CONFIG_NAME = 'INAV config';
const CONFIG_AREA_MAX_SIZE = 1024 * 1024; // sanity limit for the erase blocks appended

/**
 * True when every data segment of a parsed Intel HEX lies in the RP2350 XIP flash window.
 * STM32 / AT32 images live at 0x08000000, so the two never overlap. Such a HEX cannot be
 * flashed: RP2350 boards are flashed with the .uf2 build.
 * @param {object} parsedHex  result of js/workers/hex_parser.js
 */
function isRp2350Hex(parsedHex) {
    if (!parsedHex || !Array.isArray(parsedHex.data) || parsedHex.data.length === 0) {
        return false;
    }
    return parsedHex.data.every(segment =>
        segment.address >= RP2350_FLASH_START && segment.address + segment.bytes <= RP2350_FLASH_END);
}

function imageView(image) {
    return new DataView(image.buffer, image.byteOffset, image.byteLength);
}

/**
 * Flash contents described by the main-flash blocks of a UF2 image.
 * Returns a reader for little-endian words / strings at flash addresses, or null when the
 * address is not covered by the image.
 */
function flashReader(image) {
    const view = imageView(image);
    const pages = new Map();

    for (let offset = 0; offset < image.length; offset += UF2_BLOCK_SIZE) {
        if (view.getUint32(offset + 8, true) & UF2_FLAG_NOT_MAIN_FLASH) {
            continue;
        }
        const address = view.getUint32(offset + 12, true);
        const size = view.getUint32(offset + 16, true);
        if (size === UF2_PAYLOAD_SIZE && address % UF2_PAYLOAD_SIZE === 0) {
            pages.set(address, image.subarray(offset + UF2_DATA_OFFSET, offset + UF2_DATA_OFFSET + size));
        }
    }

    const byteAt = address => {
        const page = pages.get(address - (address % UF2_PAYLOAD_SIZE));
        return page ? page[address % UF2_PAYLOAD_SIZE] : null;
    };

    let start = null;
    for (const address of pages.keys()) {
        if (start === null || address < start) {
            start = address;
        }
    }

    return {
        start,
        uint32(address) {
            let value = 0;
            for (let i = 3; i >= 0; i--) {
                const b = byteAt(address + i);
                if (b === null) {
                    return null;
                }
                value = value * 256 + b;
            }
            return value;
        },
        uint16(address) {
            const lo = byteAt(address);
            const hi = byteAt(address + 1);
            return lo === null || hi === null ? null : lo | (hi << 8);
        },
        string(address, maxLength = 64) {
            let result = '';
            for (let i = 0; i < maxLength; i++) {
                const b = byteAt(address + i);
                if (b === null) {
                    return null;
                }
                if (b === 0) {
                    return result;
                }
                result += String.fromCodePoint(b);
            }
            return null;
        },
    };
}

/** Address of the binary_info header in the first 4 KB of the image, or null. */
function findBinaryInfoHeader(flash) {
    for (let offset = 0; offset < BINARY_INFO_HEADER_SEARCH_BYTES; offset += 4) {
        const header = flash.start + offset;
        if (flash.uint32(header) === BINARY_INFO_MARKER_START && flash.uint32(header + 16) === BINARY_INFO_MARKER_END) {
            return header;
        }
    }
    return null;
}

/** [start, end) of the binary_info entry pointer table, or null when it is not sane. */
function binaryInfoEntries(flash, header) {
    const start = flash.uint32(header + 4);
    const end = flash.uint32(header + 8);
    if (start === null || end === null || end < start || (end - start) / 4 > BINARY_INFO_MAX_ENTRIES) {
        return null;
    }
    return { start, end };
}

function isInavConfigEntry(flash, entry) {
    if (entry === null ||
        flash.uint16(entry) !== BINARY_INFO_TYPE_BLOCK_DEVICE ||
        flash.uint16(entry + 2) !== BINARY_INFO_TAG_INAV) {
        return false;
    }
    const namePtr = flash.uint32(entry + 4);
    return namePtr !== null && flash.string(namePtr) === BINARY_INFO_INAV_CONFIG_NAME;
}

function isValidConfigArea(address, size) {
    return address !== null && size !== null && size !== 0 && size <= CONFIG_AREA_MAX_SIZE &&
        address % UF2_PAYLOAD_SIZE === 0 && size % UF2_PAYLOAD_SIZE === 0 &&
        address >= RP2350_FLASH_START && address + size <= RP2350_FLASH_END;
}

/**
 * Reads the INAV config area (binary_info block device "INAV config") from a UF2 image,
 * the same way picotool reads binary_info.
 * @returns {{address: number, size: number} | null}  null for firmware without the entry
 */
function findConfigArea(image) {
    const flash = flashReader(image);
    if (flash.start === null) {
        return null;
    }

    const header = findBinaryInfoHeader(flash);
    const entries = header === null ? null : binaryInfoEntries(flash, header);
    if (entries === null) {
        return null;
    }

    for (let entryPtr = entries.start; entryPtr < entries.end; entryPtr += 4) {
        const entry = flash.uint32(entryPtr);
        if (isInavConfigEntry(flash, entry)) {
            const address = flash.uint32(entry + 8);
            const size = flash.uint32(entry + 12);
            return isValidConfigArea(address, size) ? { address, size } : null;
        }
    }
    return null;
}

/**
 * Validates a UF2 image for RP2350.
 * @param {Uint8Array} image
 * @returns {{valid: true, blocks: number, payloadBytes: number, configArea: ?{address: number, size: number}}
 *          | {valid: false, error: string}}  error is a locale key
 */
function parseUf2(image) {
    try {
        return parseUf2Blocks(image);
    } catch (err) {
        console.error('UF2 parsing failed:', err);
        return { valid: false, error: 'firmwareFlasherUf2Invalid' };
    }
}

function parseUf2Blocks(image) {
    if (!(image instanceof Uint8Array) || image.length === 0 || image.length % UF2_BLOCK_SIZE !== 0) {
        return { valid: false, error: 'firmwareFlasherUf2Invalid' };
    }

    const view = imageView(image);
    const blocks = image.length / UF2_BLOCK_SIZE;
    let payloadBytes = 0;
    let mainFlashBlocks = 0;

    for (let blockNo = 0; blockNo < blocks; blockNo++) {
        const offset = blockNo * UF2_BLOCK_SIZE;
        if (view.getUint32(offset + 0, true) !== UF2_MAGIC_START0 ||
            view.getUint32(offset + 4, true) !== UF2_MAGIC_START1 ||
            view.getUint32(offset + UF2_BLOCK_SIZE - 4, true) !== UF2_MAGIC_END) {
            return { valid: false, error: 'firmwareFlasherUf2Invalid' };
        }

        const flags = view.getUint32(offset + 8, true);
        if (flags & UF2_FLAG_NOT_MAIN_FLASH) {
            continue;
        }
        if (!(flags & UF2_FLAG_FAMILY_ID_PRESENT) || !RP2350_FAMILIES.has(view.getUint32(offset + 28, true))) {
            return { valid: false, error: 'firmwareFlasherUf2NotRp2350' };
        }
        const address = view.getUint32(offset + 12, true);
        const size = view.getUint32(offset + 16, true);
        if (size === 0 || size > UF2_MAX_PAYLOAD_SIZE ||
            address < RP2350_FLASH_START || address + size > RP2350_FLASH_END) {
            return { valid: false, error: 'firmwareFlasherUf2Invalid' };
        }
        payloadBytes += size;
        mainFlashBlocks++;
    }

    if (mainFlashBlocks === 0) {
        return { valid: false, error: 'firmwareFlasherUf2Invalid' };
    }

    return { valid: true, blocks, payloadBytes, configArea: findConfigArea(image) };
}

/**
 * Returns a copy of the image with 0xFF blocks appended over the config area, so the
 * bootloader erases the settings together with the firmware update. The new blocks copy
 * flags and family ID of the first main-flash block; blockNo / numBlocks are renumbered
 * over the whole file. Pages the image already covers are never overwritten: the erase
 * must not be able to damage the firmware, whatever the image contains.
 * @param {Uint8Array} image      valid RP2350 UF2 image
 * @param {{address: number, size: number}} configArea
 * @returns {Uint8Array}
 */
function appendConfigErase(image, configArea) {
    const view = imageView(image);
    const covered = new Set();
    let templateOffset = -1;

    for (let offset = 0; offset < image.length; offset += UF2_BLOCK_SIZE) {
        if (view.getUint32(offset + 8, true) & UF2_FLAG_NOT_MAIN_FLASH) {
            continue;
        }
        if (templateOffset === -1) {
            templateOffset = offset;
        }
        covered.add(view.getUint32(offset + 12, true));
    }

    const erasePages = [];
    for (let address = configArea.address; address < configArea.address + configArea.size; address += UF2_PAYLOAD_SIZE) {
        if (!covered.has(address)) {
            erasePages.push(address);
        }
    }

    const result = new Uint8Array(image.length + erasePages.length * UF2_BLOCK_SIZE);
    result.set(image);
    const resultView = imageView(result);
    const flags = view.getUint32(templateOffset + 8, true);
    const familyId = view.getUint32(templateOffset + 28, true);

    erasePages.forEach((address, i) => {
        const offset = image.length + i * UF2_BLOCK_SIZE;
        resultView.setUint32(offset + 0, UF2_MAGIC_START0, true);
        resultView.setUint32(offset + 4, UF2_MAGIC_START1, true);
        resultView.setUint32(offset + 8, flags, true);
        resultView.setUint32(offset + 12, address, true);
        resultView.setUint32(offset + 16, UF2_PAYLOAD_SIZE, true);
        resultView.setUint32(offset + 28, familyId, true);
        result.fill(0xFF, offset + UF2_DATA_OFFSET, offset + UF2_DATA_OFFSET + UF2_PAYLOAD_SIZE);
        resultView.setUint32(offset + UF2_BLOCK_SIZE - 4, UF2_MAGIC_END, true);
    });

    const totalBlocks = result.length / UF2_BLOCK_SIZE;
    for (let blockNo = 0; blockNo < totalBlocks; blockNo++) {
        resultView.setUint32(blockNo * UF2_BLOCK_SIZE + 20, blockNo, true);
        resultView.setUint32(blockNo * UF2_BLOCK_SIZE + 24, totalBlocks, true);
    }

    return result;
}

export { isRp2350Hex, parseUf2, findConfigArea, appendConfigErase };
