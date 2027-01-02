#!/usr/bin/env node
/**
 * Tests for the RP2350 UF2 helpers used by the firmware flasher (js/protocols/uf2.js).
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { isRp2350Hex, parseUf2, findConfigArea, appendConfigErase } from '../js/protocols/uf2.js';
import uf2Drive from '../js/main/uf2.js';

const RP2350_ARM_S = 0xe48bff59;
const RP2040 = 0xe48bff56;

function makeUf2(blockCount, { familyId = RP2350_ARM_S, flags = 0x00002000, corruptBlock = -1 } = {}) {
    const image = new Uint8Array(blockCount * 512);
    const view = new DataView(image.buffer);
    for (let i = 0; i < blockCount; i++) {
        const o = i * 512;
        view.setUint32(o + 0, 0x0A324655, true);
        view.setUint32(o + 4, 0x9E5D5157, true);
        view.setUint32(o + 8, flags, true);
        view.setUint32(o + 12, 0x10000000 + i * 256, true);
        view.setUint32(o + 16, 256, true);
        view.setUint32(o + 20, i, true);
        view.setUint32(o + 24, blockCount, true);
        view.setUint32(o + 28, familyId, true);
        view.setUint32(o + 508, i === corruptBlock ? 0 : 0x0AB16F30, true);
    }
    return image;
}

describe('parseUf2', () => {
    test('accepts an RP2350 image', () => {
        assert.deepEqual(parseUf2(makeUf2(4)), { valid: true, blocks: 4, payloadBytes: 1024, configArea: null });
    });

    test('accepts a view into a larger buffer', () => {
        const backing = new Uint8Array(512 * 3 + 16);
        backing.set(makeUf2(3), 16);
        assert.equal(parseUf2(backing.subarray(16)).valid, true);
    });

    test('rejects an empty image or a length that is not whole blocks', () => {
        assert.equal(parseUf2(new Uint8Array(0)).error, 'firmwareFlasherUf2Invalid');
        assert.equal(parseUf2(makeUf2(2).subarray(0, 700)).error, 'firmwareFlasherUf2Invalid');
    });

    test('rejects a block with a broken magic', () => {
        assert.equal(parseUf2(makeUf2(3, { corruptBlock: 2 })).error, 'firmwareFlasherUf2Invalid');
    });

    test('rejects RP2040 and images without a family ID', () => {
        assert.equal(parseUf2(makeUf2(2, { familyId: RP2040 })).error, 'firmwareFlasherUf2NotRp2350');
        assert.equal(parseUf2(makeUf2(2, { flags: 0 })).error, 'firmwareFlasherUf2NotRp2350');
    });

    test('ignores not-main-flash blocks when checking the family', () => {
        const image = makeUf2(2);
        const view = new DataView(image.buffer);
        view.setUint32(512 + 8, 0x00002001, true);
        view.setUint32(512 + 28, RP2040, true);
        assert.deepEqual(parseUf2(image), { valid: true, blocks: 2, payloadBytes: 256, configArea: null });
    });

    test('rejects an image without any main-flash block', () => {
        assert.equal(parseUf2(makeUf2(2, { flags: 0x00002001 })).error, 'firmwareFlasherUf2Invalid');
    });

    test('rejects a block with an impossible payload size or address', () => {
        const badSize = makeUf2(2);
        new DataView(badSize.buffer).setUint32(512 + 16, 477, true);
        assert.equal(parseUf2(badSize).error, 'firmwareFlasherUf2Invalid');

        const zeroSize = makeUf2(2);
        new DataView(zeroSize.buffer).setUint32(16, 0, true);
        assert.equal(parseUf2(zeroSize).error, 'firmwareFlasherUf2Invalid');

        const outside = makeUf2(2);
        new DataView(outside.buffer).setUint32(512 + 12, 0x20000000, true);
        assert.equal(parseUf2(outside).error, 'firmwareFlasherUf2Invalid');
    });

    test('handles a large image', () => {
        assert.equal(parseUf2(makeUf2(125000)).valid, true);
    });
});

describe('isRp2350Hex', () => {
    test('detects an image in the RP2350 XIP window', () => {
        assert.equal(isRp2350Hex({ data: [{ address: 0x10000000, bytes: 4096, data: [] }] }), true);
    });

    test('does not match STM32 images', () => {
        assert.equal(isRp2350Hex({ data: [{ address: 0x08000000, bytes: 4096, data: [] }] }), false);
    });

    test('does not match an empty or missing parse result', () => {
        assert.equal(isRp2350Hex(false), false);
        assert.equal(isRp2350Hex({ data: [] }), false);
    });
});

// Flash image with a pico-sdk binary_info header and one "INAV config" block device entry,
// laid out like the firmware build (header right after the vector table).
function makeImageWithConfigArea({ name = 'INAV config', tag = 0x4E49, address = 0x103F0000, size = 0x10000 } = {}) {
    const flash = new Uint8Array(4 * 256);
    const view = new DataView(flash.buffer);
    view.setUint32(0x110, 0x7188ebf2, true);
    view.setUint32(0x114, 0x10000200, true); // __binary_info_start
    view.setUint32(0x118, 0x10000204, true); // __binary_info_end
    view.setUint32(0x11c, 0, true);
    view.setUint32(0x120, 0xe71aa390, true);
    view.setUint32(0x200, 0x10000300, true); // -> entry
    view.setUint16(0x300, 7, true);          // BINARY_INFO_TYPE_BLOCK_DEVICE
    view.setUint16(0x302, tag, true);
    view.setUint32(0x304, 0x10000340, true); // name
    view.setUint32(0x308, address, true);
    view.setUint32(0x30c, size, true);
    flash.set(new TextEncoder().encode(name + '\0'), 0x340);

    const image = makeUf2(4);
    for (let i = 0; i < 4; i++) {
        image.set(flash.subarray(i * 256, (i + 1) * 256), i * 512 + 32);
    }
    return image;
}

describe('findConfigArea', () => {
    test('reads the INAV config block device from binary_info', () => {
        assert.deepEqual(findConfigArea(makeImageWithConfigArea()), { address: 0x103F0000, size: 0x10000 });
        assert.deepEqual(parseUf2(makeImageWithConfigArea()).configArea, { address: 0x103F0000, size: 0x10000 });
    });

    test('returns null for firmware without the entry', () => {
        assert.equal(findConfigArea(makeUf2(4)), null);
        assert.equal(findConfigArea(makeImageWithConfigArea({ tag: 0x5052 })), null);
        assert.equal(findConfigArea(makeImageWithConfigArea({ name: 'other' })), null);
    });

    test('rejects an area that is not page aligned or outside flash', () => {
        assert.equal(findConfigArea(makeImageWithConfigArea({ address: 0x103F0080 })), null);
        assert.equal(findConfigArea(makeImageWithConfigArea({ address: 0x20000000 })), null);
    });

    test('rejects an implausibly large area', () => {
        assert.equal(findConfigArea(makeImageWithConfigArea({ address: 0x10100000, size: 0x200000 })), null);
    });
});

describe('appendConfigErase', () => {
    test('appends 0xFF pages over the config area and renumbers the blocks', () => {
        const image = makeImageWithConfigArea({ size: 0x1000 });
        const result = appendConfigErase(image, { address: 0x103F0000, size: 0x1000 });
        const view = new DataView(result.buffer);
        const total = result.length / 512;

        assert.equal(total, 4 + 16);
        assert.equal(parseUf2(result).valid, true);
        for (let i = 0; i < total; i++) {
            assert.equal(view.getUint32(i * 512 + 20, true), i);
            assert.equal(view.getUint32(i * 512 + 24, true), total);
        }
        for (let i = 4; i < total; i++) {
            const o = i * 512;
            assert.equal(view.getUint32(o + 8, true), 0x00002000);
            assert.equal(view.getUint32(o + 12, true), 0x103F0000 + (i - 4) * 256);
            assert.equal(view.getUint32(o + 16, true), 256);
            assert.equal(view.getUint32(o + 28, true), RP2350_ARM_S);
            assert.ok(result.subarray(o + 32, o + 288).every(b => b === 0xFF));
        }
        // the original blocks are unchanged apart from numbering
        assert.deepEqual(result.subarray(32, 288), image.subarray(32, 288));
    });

    test('does not duplicate pages the image already writes', () => {
        const image = makeUf2(4); // covers 0x10000000..0x10000400
        const result = appendConfigErase(image, { address: 0x10000200, size: 0x400 });
        assert.equal(result.length / 512, 4 + 2);
    });
});

describe('BOOTSEL drive writer (main process)', () => {
    async function withDrive(fn) {
        const drive = await mkdtemp(path.join(tmpdir(), 'uf2-drive-'));
        try {
            await writeFile(path.join(drive, 'INFO_UF2.TXT'), 'UF2 Bootloader v1.0\nModel: Raspberry Pi RP2\nBoard-ID: RP2350\n');
            await fn(drive);
        } finally {
            await rm(drive, { recursive: true, force: true });
        }
    }

    test('recognises only an absolute path with an RP2350 INFO_UF2.TXT', async () => {
        await withDrive(async drive => {
            assert.equal(await uf2Drive.isRp2350Drive(drive), true);
            assert.equal(await uf2Drive.isRp2350Drive(path.relative(process.cwd(), drive)), false);
            assert.equal(await uf2Drive.isRp2350Drive(''), false);
            assert.equal(await uf2Drive.isRp2350Drive(null), false);
            await writeFile(path.join(drive, 'INFO_UF2.TXT'), 'Board-ID: RPI-RP2\n');
            assert.equal(await uf2Drive.isRp2350Drive(drive), false);
        });
    });

    test('writes the whole image and reports the bytes written', async () => {
        await withDrive(async drive => {
            const image = makeUf2(100);
            const progress = [];
            const result = await uf2Drive.writeImage(drive, image, (written, total) => progress.push([written, total]));
            assert.deepEqual(result, { error: false, written: image.length, total: image.length });
            assert.deepEqual(progress.at(-1), [image.length, image.length]);
            assert.deepEqual(new Uint8Array(await readFile(path.join(drive, 'INAV.UF2'))), image);
        });
    });

    test('rejects bad data without writing', async () => {
        await withDrive(async drive => {
            assert.equal((await uf2Drive.writeImage(drive, new Uint8Array(700), () => {})).written, 0);
            assert.ok((await uf2Drive.writeImage(drive, 'x', () => {})).error);
        });
    });

    test('writes only to the drive selected in the dialog', async () => {
        await withDrive(async drive => {
            const image = makeUf2(4);
            assert.equal(await uf2Drive.selectDrive(drive), true);
            assert.equal(await uf2Drive.isSelectedDrivePresent(), true);
            assert.equal((await uf2Drive.writeSelectedImage(image, () => {})).error, false);
            assert.deepEqual(new Uint8Array(await readFile(path.join(drive, 'INAV.UF2'))), image);

            await writeFile(path.join(drive, 'INFO_UF2.TXT'), 'Board-ID: RPI-RP2\n');
            assert.equal(await uf2Drive.isSelectedDrivePresent(), false);
            assert.equal(await uf2Drive.selectDrive(drive), false);
            assert.equal(await uf2Drive.isSelectedDrivePresent(), false);
            assert.ok((await uf2Drive.writeSelectedImage(image, () => {})).error);

            assert.equal(await uf2Drive.selectDrive(null), false);
            assert.equal((await uf2Drive.writeSelectedImage(image, () => {})).written, 0);
        });
    });
});
