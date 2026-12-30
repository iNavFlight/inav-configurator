#!/usr/bin/env node
/**
 * Unicmicro UM324xF USB DFU (0x396A:0xDF00) & VCP (0x396A:0x1000) support tests.
 *
 * Adapted from Betaflight's UM324xF dual-memory DFU test suite (betaflight-app#5766):
 * verifies single-session erase, write, verify, and DFU exit across internal Flash
 * (0x08000000, 64 x 8 KiB) and co-packaged QSPI Flash (0x38000000, 128 x 4 KiB),
 * covering both multi-alternate-setting descriptors and single-string multi-region
 * descriptors, plus Intel HEX split-image parsing and USB device filter registration.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { dataModule } from './helpers/dataModule.mjs';
import { makeHarness } from './helpers/harness.mjs';

const { repoRoot, rewriteAndWrite } = makeHarness(
    import.meta.url,
    'stm32usbdfu-um324xf.test.mjs',
    'stm32usbdfu-um324xf-',
);

const STUBS_ID = '__stm32UsbDfuUm324xfStubs';
const FLASH_MESSAGE_TYPES = {
    NEUTRAL: 'NEUTRAL',
    VALID: 'VALID',
    INVALID: 'INVALID',
    ACTION: 'ACTION',
};

const stubs = globalThis[STUBS_ID] = {
    GUI: {
        connect_lock: false,
        operating_system: 'Linux',
        logged: [],
        log(msg) {
            this.logged.push(msg);
        },
    },
    i18n: {
        calls: [],
        getMessage(key, subs) {
            this.calls.push({ key, subs });
            return key;
        },
    },
    flasher: {
        FLASH_MESSAGE_TYPES,
        messages: [],
        progress: [],
        flashingMessage(msg, type) {
            this.messages.push({ msg, type });
            return this;
        },
        flashProgress(val) {
            this.progress.push(val);
            return this;
        },
    },
};

const dfuModuleUrl = rewriteAndWrite('js/protocols/stm32usbdfu.js', [
    [
        /^import GUI from '\.\/\.\.\/gui';$/m,
        `import GUI from '${dataModule(`export default globalThis['${STUBS_ID}'].GUI;`)}';`,
        'import GUI',
    ],
    [
        /^import i18n from '\.\/\.\.\/localization';$/m,
        `import i18n from '${dataModule(`export default globalThis['${STUBS_ID}'].i18n;`)}';`,
        'import i18n',
    ],
    [
        /^import firmwareFlasherTab from '\.\.\/\.\.\/tabs\/firmware_flasher';$/m,
        `import firmwareFlasherTab from '${dataModule(`export default globalThis['${STUBS_ID}'].flasher;`)}';`,
        'import firmwareFlasherTab',
    ],
], 'stm32usbdfu-generated');

const { STM32DFU_protocol, parseSectorRun } = await import(dfuModuleUrl);

const STATE = { dfuIDLE: 2, dfuDNBUSY: 4, dfuDNLOAD_IDLE: 5, dfuUPLOAD_IDLE: 9, dfuERROR: 10 };
const REQ = { DNLOAD: 1, UPLOAD: 2, GETSTATUS: 3, CLRSTATUS: 4, ABORT: 6 };
const ERR_ADDRESS = 0x08;
const FLASH_BASE = 0x08000000;
const QSPI_BASE = 0x38000000;
const TRANSFER_SIZE = 4096;

const UM32_VID = 14698;      // 0x396A
const UM32_DFU_PID = 57088;  // 0xDF00
const UM32_VCP_PID = 4096;   // 0x1000

const MEMORIES = [
    { start: FLASH_BASE, size: 512 * 1024, page: 8 * 1024 },
    { start: QSPI_BASE, size: 512 * 1024, page: 4 * 1024 },
    { start: 0x5200201c, size: 128, page: 128 }, // option bytes
];

const LAYOUTS = [
    {
        name: 'one alternate setting per memory',
        descriptors: [
            '@Internal Flash   /0x08000000/64*008Kg',
            '@QSPI Flash       /0x38000000/128*004Kg',
            '@User Option Area /0x04000000/01*008Ka',
            '@OTP Area         /0x04002000/01*008Ka',
            '@Boot Loader      /0x04004000/01*016Ka',
            '@Unique ID        /0x04008048/01*016Ba',
        ],
        altMemories: [[0], [1], [], [], [], []],
        optionBytesAltSwitches: [],
        switchesForQspi: true,
    },
    {
        name: 'both flashes in one alternate setting (UM3241F ROM string)',
        descriptors: [
            '@Internal Flash   /0x08000000/64*8Kg  @External Flash   /0x38000000/128*4Kg',
            '@Option Bytes /0x5200201C/01*128 e',
        ],
        altMemories: [[0, 1, 2], [2]],
        optionBytesAltSwitches: [1, 0],
        switchesForQspi: false,
    },
];

function encodeUtf16StringDescriptor(str) {
    const len = 2 + str.length * 2;
    const bytes = new Uint8Array(len);
    bytes[0] = len;
    bytes[1] = 0x03;
    for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        bytes[2 + i * 2] = code & 0xff;
        bytes[2 + i * 2 + 1] = (code >> 8) & 0xff;
    }
    return bytes;
}

function buildConfigDescriptor(altCount, transferSize, altNumbers = null) {
    // 9-byte config header + N * 9-byte DFU interface descriptors + 9-byte DFU functional descriptor
    const totalLength = 9 + altCount * 9 + 9;
    const buf = new Uint8Array(totalLength);
    buf.set([9, 0x02, totalLength & 0xff, (totalLength >> 8) & 0xff, 1, 1, 0, 0x80, 50], 0);
    for (let idx = 0; idx < altCount; idx++) {
        const bAlternateSetting = Array.isArray(altNumbers) ? altNumbers[idx] : idx;
        buf.set([9, 0x04, 0, bAlternateSetting, 0, 0xfe, 0x01, 0x02, idx + 1], 9 + idx * 9);
    }
    const fnOffset = 9 + altCount * 9;
    buf.set([9, 0x21, 0x0b, 0xff, 0x00, transferSize & 0xff, (transferSize >> 8) & 0xff, 0x1a, 0x01], fnOffset);
    return buf;
}

/**
 * Emulates a WebUSB `USBDevice` speaking DfuSe (0x396A:0xDF00) including standard
 * configuration/string descriptors and per-alternate-setting address enforcement.
 */
class FakeUm324xfWebUsbDevice {
    constructor(layout, { canSwitchAlt = true } = {}) {
        this.vendorId = UM32_VID;
        this.productId = UM32_DFU_PID;
        this.layout = layout;
        this.alt = 0;
        this.pointer = 0;
        this.state = STATE.dfuIDLE;
        this.statusCode = 0;
        this.busy = false;
        this.pending = null;
        this.left = false;
        this.leftAlt = -1;
        this.leftAddress = -1;
        this.memory = new Map();
        this.erased = [];
        this.altSwitches = [];
        this._configBlob = buildConfigDescriptor(layout.descriptors.length, TRANSFER_SIZE, layout.altNumbers);

        if (!canSwitchAlt) {
            this.selectAlternateInterface = undefined;
        }
    }

    open() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    reset() { return Promise.resolve(); }
    claimInterface() { return Promise.resolve(); }
    releaseInterface() { return Promise.resolve(); }

    selectAlternateInterface(_interfaceNumber, alt) {
        this.alt = alt;
        this.altSwitches.push(alt);
        return Promise.resolve();
    }

    memoryInAlt(address) {
        const slot = Array.isArray(this.layout.altNumbers)
            ? this.layout.altNumbers.indexOf(this.alt)
            : this.alt;
        const allowed = slot >= 0 ? (this.layout.altMemories[slot] || []) : [];
        return allowed.find((idx) => {
            const m = (this.layout.memories || MEMORIES)[idx];
            return address >= m.start && address < m.start + m.size;
        });
    }

    reaches(address, length) {
        if (length <= 0) {
            return this.memoryInAlt(address) !== undefined;
        }
        const m = this.memoryInAlt(address);
        return m !== undefined && m === this.memoryInAlt(address + length - 1);
    }

    controlTransferOut(setup, data) {
        if (setup.request === REQ.CLRSTATUS) {
            // Strict DFU 1.1 check: CLRSTATUS is only legal in dfuERROR
            if (this.state !== STATE.dfuERROR) {
                return Promise.reject(new Error('STALL: CLRSTATUS outside dfuERROR'));
            }
            this.state = STATE.dfuIDLE;
            this.statusCode = 0;
            this.busy = false;
            return Promise.resolve({ status: 'ok' });
        }
        if (setup.request === REQ.ABORT) {
            this.state = STATE.dfuIDLE;
            this.statusCode = 0;
            this.busy = false;
            return Promise.resolve({ status: 'ok' });
        }
        if (setup.request === REQ.DNLOAD) {
            const bytes = data ? Array.from(data) : [];
            if (bytes.length === 0) {
                this.left = true;
                this.leftAlt = this.alt;
                this.leftAddress = this.pointer;
            } else {
                this._download(setup.value, bytes);
            }
            return Promise.resolve({ status: 'ok' });
        }
        return Promise.resolve({ status: 'ok' });
    }

    _download(value, bytes) {
        this.busy = true;
        if (value >= 2) {
            const address = this.pointer + (value - 2) * TRANSFER_SIZE;
            this.pending = () => {
                if (!this.reaches(address, bytes.length)) {
                    return ERR_ADDRESS;
                }
                for (let i = 0; i < bytes.length; i++) {
                    this.memory.set(address + i, bytes[i]);
                }
                return 0;
            };
            return;
        }
        const address = ((bytes[1]) | (bytes[2] << 8) | (bytes[3] << 16) | (bytes[4] << 24)) >>> 0;
        this.pending = () => {
            const memory = this.memoryInAlt(address);
            if (memory === undefined) {
                return ERR_ADDRESS;
            }
            this.pointer = address;
            if (bytes[0] === 0x41) {
                const pageSize = (this.layout.memories || MEMORIES)[memory].page;
                const start = address - (address % pageSize);
                this.erased.push({ memory, address: start });
                for (let a = start; a < start + pageSize; a++) {
                    this.memory.delete(a);
                }
            }
            return 0;
        };
    }

    controlTransferIn(setup, length) {
        const wrapView = (arr) => {
            // Non-zero byteOffset in backing ArrayBuffer exercises viewToUint8Array slicing
            const padded = new Uint8Array(arr.length + 8);
            padded.set(arr, 4);
            return new DataView(padded.buffer, 4, arr.length);
        };

        if (setup.requestType === 'standard' && setup.request === 6) {
            const descType = (setup.value >> 8) & 0xff;
            const descIdx = setup.value & 0xff;
            if (descType === 0x02) {
                const slice = this._configBlob.slice(0, Math.min(length, this._configBlob.length));
                return Promise.resolve({ status: 'ok', data: wrapView(slice) });
            }
            if (descType === 0x03) {
                if (descIdx === 0) {
                    return Promise.resolve({ status: 'ok', data: wrapView(new Uint8Array([4, 0x03, 0x09, 0x04])) });
                }
                const str = this.layout.descriptors[descIdx - 1] ?? '';
                return Promise.resolve({ status: 'ok', data: wrapView(encodeUtf16StringDescriptor(str)) });
            }
        }

        if (setup.request === REQ.GETSTATUS) {
            if (this.busy) {
                this.busy = false;
                this.statusCode = this.pending();
                this.state = this.statusCode ? STATE.dfuERROR : STATE.dfuDNLOAD_IDLE;
                return Promise.resolve({ status: 'ok', data: wrapView(new Uint8Array([0, 0, 0, 0, STATE.dfuDNBUSY, 0])) });
            }
            return Promise.resolve({ status: 'ok', data: wrapView(new Uint8Array([this.statusCode, 0, 0, 0, this.state, 0])) });
        }

        if (setup.request === REQ.UPLOAD) {
            const address = this.pointer + (setup.value - 2) * TRANSFER_SIZE;
            if (!this.reaches(address, length)) {
                return Promise.reject(new Error('STALL: UPLOAD outside selected alternate setting'));
            }
            this.state = STATE.dfuUPLOAD_IDLE;
            const chunk = new Uint8Array(length);
            for (let i = 0; i < length; i++) {
                chunk[i] = this.memory.get(address + i) ?? 0xff;
            }
            return Promise.resolve({ status: 'ok', data: wrapView(chunk) });
        }

        return Promise.resolve({ status: 'ok', data: wrapView(new Uint8Array(length)) });
    }
}

function block(address, byteCount, seed) {
    const data = Array.from({ length: byteCount }, (_, i) => (i * 7 + seed) & 0xff);
    return { address, bytes: byteCount, data };
}

function pages(memory, start, count, size) {
    return Array.from({ length: count }, (_, i) => ({ memory, address: start + i * size }));
}

function makeHex(blocks) {
    return {
        bytes_total: blocks.reduce((n, b) => n + b.bytes, 0),
        data: blocks,
        end_of_file: true,
        start_linear_address: FLASH_BASE + 0x1235,
    };
}

function resetStubs() {
    stubs.GUI.logged = [];
    stubs.i18n.calls = [];
    stubs.flasher.messages = [];
    stubs.flasher.progress = [];
}

function runDfuSession(device, hex, options = {}) {
    resetStubs();
    Object.defineProperty(globalThis, 'navigator', {
        value: {
            usb: {
                getDevices: () => Promise.resolve([device]),
            },
        },
        configurable: true,
        writable: true,
    });
    const dfu = new STM32DFU_protocol();
    const usbDevices = [{ vendorId: UM32_VID, productId: UM32_DFU_PID }];

    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('DFU session timed out')), 10000);
        dfu.connect(usbDevices, hex, options, () => {
            clearTimeout(timer);
            resolve(dfu);
        });
    });
}

function parseIntelHexSync(hexText) {
    const workerSrc = readFileSync(join(repoRoot, 'js/workers/hex_parser.js'), 'utf8')
        .replace(/^'use strict';/, '');
    let parsed = null;
    const fn = new Function('postMessage', 'close', `'use strict';\nlet onmessage;\n${workerSrc}\nreturn read_hex_file;`);
    const readHex = fn((res) => { parsed = res; }, () => {});
    readHex(hexText);
    return parsed;
}

function buildIntelHexRecord(byteCount, addr16, type, payloadBytes) {
    const header = [byteCount, (addr16 >> 8) & 0xff, addr16 & 0xff, type, ...payloadBytes];
    const sum = header.reduce((a, b) => a + b, 0);
    const checksum = ((~sum) + 1) & 0xff;
    return ':' + [...header, checksum].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join('');
}

for (const layout of LAYOUTS) {
    describe(`UM324xF DFU flashing (${layout.name})`, () => {
        test('erases, writes, verifies internal + QSPI blocks and exits DFU on alt 0', async () => {
            const device = new FakeUm324xfWebUsbDevice(layout);
            const vectors = block(FLASH_BASE, 1024, 1);
            const code = block(FLASH_BASE + 0x4000, 9000, 2);
            const qspi = block(QSPI_BASE, 5000, 3);

            await runDfuSession(device, makeHex([vectors, code, qspi]));

            assert.deepEqual(stubs.flasher.messages.at(-1), {
                msg: 'stm32ProgrammingSuccessful',
                type: FLASH_MESSAGE_TYPES.VALID,
            });
            for (const b of [vectors, code, qspi]) {
                const actual = Array.from({ length: b.bytes }, (_, i) => device.memory.get(b.address + i));
                assert.deepEqual(actual, b.data);
            }
            assert.deepEqual(device.erased, [
                { memory: 0, address: FLASH_BASE },
                { memory: 0, address: FLASH_BASE + 0x4000 },
                { memory: 0, address: FLASH_BASE + 0x6000 },
                { memory: 1, address: QSPI_BASE },
                { memory: 1, address: QSPI_BASE + 0x1000 },
            ]);
            if (layout.switchesForQspi) {
                assert.ok(device.altSwitches.length > layout.optionBytesAltSwitches.length);
            } else {
                assert.deepEqual(device.altSwitches, layout.optionBytesAltSwitches);
            }
            assert.equal(device.left, true);
            assert.equal(device.leftAlt, 0);
            assert.equal(device.leftAddress, FLASH_BASE);
        });

        test('accepts a >512 KiB combined internal + QSPI image within the 1024 KiB dual-flash budget', async () => {
            const device = new FakeUm324xfWebUsbDevice(layout);
            // 400 KiB internal + 300 KiB QSPI = 700 KiB (> 512 KiB internal Flash alone)
            const internal = block(FLASH_BASE, 400 * 1024, 11);
            const qspi = block(QSPI_BASE, 300 * 1024, 23);

            await runDfuSession(device, makeHex([internal, qspi]));

            assert.deepEqual(stubs.flasher.messages.at(-1), {
                msg: 'stm32ProgrammingSuccessful',
                type: FLASH_MESSAGE_TYPES.VALID,
            });
            assert.equal(device.memory.get(FLASH_BASE), internal.data[0]);
            assert.equal(device.memory.get(QSPI_BASE + 300 * 1024 - 1), qspi.data.at(-1));
        });

        test('full chip erase erases all pages of both target flashes', async () => {
            const device = new FakeUm324xfWebUsbDevice(layout);
            await runDfuSession(device, makeHex([block(FLASH_BASE, 2048, 1), block(QSPI_BASE, 2048, 2)]), {
                erase_chip: true,
            });

            assert.equal(stubs.flasher.messages.at(-1)?.msg, 'stm32ProgrammingSuccessful');
            assert.deepEqual(device.erased, [
                ...pages(0, FLASH_BASE, 64, 0x2000),
                ...pages(1, QSPI_BASE, 128, 0x1000),
            ]);
        });

        test('does not switch to QSPI alternate setting for internal-flash-only images', async () => {
            const device = new FakeUm324xfWebUsbDevice(layout);
            await runDfuSession(device, makeHex([block(FLASH_BASE, 4096, 5)]));

            assert.equal(stubs.flasher.messages.at(-1)?.msg, 'stm32ProgrammingSuccessful');
            assert.deepEqual(device.altSwitches, layout.optionBytesAltSwitches);
        });

        test('refuses a hex containing addresses outside every writable flash before erasing', async () => {
            const device = new FakeUm324xfWebUsbDevice(layout);
            await runDfuSession(device, makeHex([block(FLASH_BASE, 1024, 1), block(0x04004000, 256, 2)]));

            assert.ok(stubs.flasher.messages.some((m) => m.msg === 'dfu_hex_address_errors'));
            assert.deepEqual(device.erased, []);
            assert.equal(device.left, false, 'must keep device in DFU mode on address validation failure');
        });
    });
}

describe('UM324xF DFU edge cases & Intel HEX integration', () => {
    const [separateAlts, combinedAlt0] = LAYOUTS;

    test('refuses multi-alt image when transport lacks selectAlternateInterface, without erasing', async () => {
        const device = new FakeUm324xfWebUsbDevice(separateAlts, { canSwitchAlt: false });
        await runDfuSession(device, makeHex([block(FLASH_BASE, 1024, 1), block(QSPI_BASE, 1024, 2)]));

        assert.ok(stubs.flasher.messages.some((m) => m.msg === 'dfu_hex_alt_switch_unsupported'));
        assert.deepEqual(device.erased, []);
        assert.equal(device.left, false, 'must keep device in DFU mode when alt switching is unavailable');
    });

    test('selects isolated option-bytes alternate setting before read-protection check', async () => {
        const isolatedObLayout = {
            name: 'isolated option bytes on alt 2',
            descriptors: [
                '@Internal Flash   /0x08000000/64*008Kg',
                '@QSPI Flash       /0x38000000/128*004Kg',
                '@Option Bytes     /0x5200201C/01*128 e',
            ],
            // alt 0 reaches ONLY internal Flash, alt 1 ONLY QSPI, alt 2 ONLY option bytes
            altMemories: [[0], [1], [2]],
            switchesForQspi: true,
        };
        const device = new FakeUm324xfWebUsbDevice(isolatedObLayout);
        const internal = block(FLASH_BASE, 2048, 7);
        const qspi = block(QSPI_BASE, 2048, 9);

        await runDfuSession(device, makeHex([internal, qspi]));

        assert.equal(stubs.flasher.messages.at(-1)?.msg, 'stm32ProgrammingSuccessful');
        assert.equal(device.altSwitches[0], 2, 'must switch to option_bytes alternate before reading OB');
        assert.equal(device.altSwitches[1], 0, 'must switch back to internal Flash alternate for erase');
        assert.equal(device.left, true);
        assert.equal(device.leftAlt, 0);
        assert.equal(device.leftAddress, FLASH_BASE);
    });

    test('exits DFU from internal Flash even when QSPI blocks precede internal blocks in HEX', async () => {
        const device = new FakeUm324xfWebUsbDevice(separateAlts);
        const qspi = block(QSPI_BASE, 4096, 13);
        const highInternal = block(FLASH_BASE + 0x4000, 2048, 17);
        const vectors = block(FLASH_BASE, 1024, 19);

        // Deliberately place QSPI first and vector table last
        await runDfuSession(device, makeHex([qspi, highInternal, vectors]));

        assert.equal(stubs.flasher.messages.at(-1)?.msg, 'stm32ProgrammingSuccessful');
        assert.equal(device.left, true);
        assert.equal(device.leftAlt, 0, 'must exit on primary internal Flash alternate, not QSPI');
        assert.equal(device.leftAddress, FLASH_BASE, 'must exit at lowest internal Flash block address');
    });

    test('propagates non-sequential USB bAlternateSetting numbers instead of descriptor array indices', async () => {
        const sparseAltLayout = {
            name: 'sparse alternate numbers 0 and 3',
            altNumbers: [0, 3],
            descriptors: [
                '@Internal Flash   /0x08000000/64*008Kg',
                '@QSPI Flash       /0x38000000/128*004Kg',
            ],
            altMemories: [[0], [1]],
            switchesForQspi: true,
        };
        const device = new FakeUm324xfWebUsbDevice(sparseAltLayout);
        const internal = block(FLASH_BASE, 2048, 21);
        const qspi = block(QSPI_BASE, 2048, 23);

        await runDfuSession(device, makeHex([internal, qspi]));

        assert.equal(stubs.flasher.messages.at(-1)?.msg, 'stm32ProgrammingSuccessful');
        assert.ok(device.altSwitches.includes(3), 'must select advertised bAlternateSetting 3');
        assert.ok(!device.altSwitches.includes(1), 'must never select array index 1');
        assert.equal(device.left, true);
        assert.equal(device.leftAlt, 0);
    });

    test('parseSectorRun handles byte, KiB, and MiB DfuSe units without shrinking MiB sectors', async () => {
        assert.deepEqual(parseSectorRun('01*016Ba'), { num_pages: 1, page_size: 16, writable: false });
        assert.deepEqual(parseSectorRun('01*512 g'), { num_pages: 1, page_size: 512, writable: true });
        assert.deepEqual(parseSectorRun('04*016Kg'), { num_pages: 4, page_size: 16 * 1024, writable: true });
        assert.deepEqual(parseSectorRun('01*001Mg'), { num_pages: 1, page_size: 1024 * 1024, writable: true });

        const mibLayout = {
            name: 'megabyte sector descriptor',
            descriptors: ['@Internal Flash   /0x08000000/01*001Mg'],
            altMemories: [[0]],
            memories: [{ start: FLASH_BASE, size: 1024 * 1024, page: 1024 * 1024 }],
        };
        const device = new FakeUm324xfWebUsbDevice(mibLayout);
        // Block at +64 KiB would have been rejected if 1*001Mg were parsed as 1 KiB
        await runDfuSession(device, makeHex([block(FLASH_BASE, 1024, 1), block(FLASH_BASE + 0x10000, 1024, 2)]));
        assert.equal(stubs.flasher.messages.at(-1)?.msg, 'stm32ProgrammingSuccessful');
    });

    test('routes secondary flash writes after a read-only sector gap to the secondary alternate', async () => {
        const gappedQspiLayout = {
            ...separateAlts,
            descriptors: [
                '@Internal Flash   /0x08000000/64*008Kg',
                // 128 KiB writable + 128 KiB read-only gap + 256 KiB writable (writableTotal = 384 KiB = 0x60000)
                '@QSPI Flash       /0x38000000/32*004Kg,32*004Ka,64*004Kg',
            ],
        };

        // Block in the read-only gap [0x38020000, 0x38040000) is still rejected
        const devGapRejected = new FakeUm324xfWebUsbDevice(gappedQspiLayout);
        await runDfuSession(devGapRejected, makeHex([block(FLASH_BASE, 1024, 1), block(QSPI_BASE + 0x20000, 1024, 2)]));
        assert.ok(stubs.flasher.messages.some((m) => m.msg === 'dfu_hex_address_errors'));
        assert.equal(devGapRejected.left, false);

        // Block at 0x38070000 (> 0x38000000 + writableTotal 0x60000) lies in the second writable run and must use alt 1
        const devAfterGap = new FakeUm324xfWebUsbDevice(gappedQspiLayout);
        const lateQspi = block(QSPI_BASE + 0x70000, 2048, 31);
        await runDfuSession(devAfterGap, makeHex([block(FLASH_BASE, 1024, 1), lateQspi]));
        assert.equal(stubs.flasher.messages.at(-1)?.msg, 'stm32ProgrammingSuccessful');
        assert.equal(devAfterGap.memory.get(QSPI_BASE + 0x70000), lateQspi.data[0]);
        assert.equal(devAfterGap.left, true);
        assert.equal(devAfterGap.leftAlt, 0);
    });

    test('flashes combined alt-0 dual-region layout even when selectAlternateInterface is absent', async () => {
        const device = new FakeUm324xfWebUsbDevice(combinedAlt0, { canSwitchAlt: false });
        await runDfuSession(device, makeHex([block(FLASH_BASE, 1024, 1), block(QSPI_BASE, 1024, 2)]));

        assert.equal(stubs.flasher.messages.at(-1)?.msg, 'stm32ProgrammingSuccessful');
    });

    test('enforces writable sector attributes on secondary flash while preserving primary flash compatibility', async () => {
        const partialQspiLayout = {
            ...separateAlts,
            descriptors: [
                '@Internal Flash   /0x08000000/02*008Ka,62*008Kg',
                '@QSPI Flash       /0x38000000/64*004Kg,64*004Ka',
            ],
        };

        // Writing to read-only half of QSPI (0x38040000) is refused
        const devRefused = new FakeUm324xfWebUsbDevice(partialQspiLayout);
        await runDfuSession(devRefused, makeHex([block(FLASH_BASE, 1024, 1), block(QSPI_BASE + 0x40000, 1024, 2)]));
        assert.ok(stubs.flasher.messages.some((m) => m.msg === 'dfu_hex_address_errors'));
        assert.deepEqual(devRefused.erased, []);

        // Writing to primary read-only-marked page 0 + writable QSPI half succeeds, and erase_chip skips read-only QSPI pages
        const devAllowed = new FakeUm324xfWebUsbDevice(partialQspiLayout);
        await runDfuSession(devAllowed, makeHex([block(FLASH_BASE, 1024, 1), block(QSPI_BASE, 1024, 2)]), {
            erase_chip: true,
        });
        assert.equal(stubs.flasher.messages.at(-1)?.msg, 'stm32ProgrammingSuccessful');
        assert.deepEqual(devAllowed.erased, [
            ...pages(0, FLASH_BASE, 64, 0x2000),
            ...pages(1, QSPI_BASE, 64, 0x1000),
        ]);
    });

    test('hex_parser splits extended linear address jumps cleanly even when 16-bit offsets collide', async () => {
        // Segment 1 ends at 16-bit offset 0x0010; Segment 2 (0x38000000) starts at 16-bit offset 0x0010!
        const lines = [
            buildIntelHexRecord(2, 0x0000, 0x04, [0x08, 0x00]),
            buildIntelHexRecord(16, 0x0000, 0x00, Array.from({ length: 16 }, (_, i) => i + 1)),
            buildIntelHexRecord(2, 0x0000, 0x04, [0x38, 0x00]),
            buildIntelHexRecord(16, 0x0010, 0x00, Array.from({ length: 16 }, (_, i) => 0xa0 + i)),
            buildIntelHexRecord(4, 0x0000, 0x05, [0x08, 0x00, 0x12, 0x35]),
            buildIntelHexRecord(0, 0x0000, 0x01, []),
        ].join('\n');

        const parsed = parseIntelHexSync(lines);
        assert.ok(parsed, 'hex_parser must accept split internal + QSPI Intel HEX');
        assert.equal(parsed.data.length, 2, 'must not coalesce across 0x04 extended linear address jump');
        assert.equal(parsed.data[0].address, 0x08000000);
        assert.equal(parsed.data[1].address, 0x38000010);

        const device = new FakeUm324xfWebUsbDevice(separateAlts);
        await runDfuSession(device, parsed);
        assert.equal(stubs.flasher.messages.at(-1)?.msg, 'stm32ProgrammingSuccessful');
        assert.equal(device.memory.get(0x08000000), 1);
        assert.equal(device.memory.get(0x38000010), 0xa0);
    });

    test('parses and flashes real UMDEMO47F_V03 Intel HEX artifact when present on disk', async () => {
        const siblingHex = join(repoRoot, '..', 'inav', 'build', 'inav_10.0.0_UMDEMO47F_V03.hex');
        if (!existsSync(siblingHex)) {
            return;
        }
        const parsed = parseIntelHexSync(readFileSync(siblingHex, 'utf8'));
        assert.ok(parsed && parsed.bytes_total > 512 * 1024);
        assert.ok(parsed.data.some((b) => b.address >= FLASH_BASE && b.address < FLASH_BASE + 512 * 1024));
        assert.ok(parsed.data.some((b) => b.address >= QSPI_BASE && b.address < QSPI_BASE + 512 * 1024));

        for (const layout of LAYOUTS) {
            const device = new FakeUm324xfWebUsbDevice(layout);
            await runDfuSession(device, parsed);
            assert.deepEqual(stubs.flasher.messages.at(-1), {
                msg: 'stm32ProgrammingSuccessful',
                type: FLASH_MESSAGE_TYPES.VALID,
            });
            assert.equal(device.left, true);
            assert.equal(device.leftAlt, 0);
        }
    });
});

describe('UM32 USB DFU & VCP device registration across Configurator', () => {
    test('registers UM32 DFU (14698:57088) and VCP (14698:4096) in all filter lists and udev rules', () => {
        const portHandler = readFileSync(join(repoRoot, 'js/port_handler.js'), 'utf8');
        assert.match(portHandler, /vendorId['"]?\s*:\s*14698\s*,\s*['"]?productId['"]?\s*:\s*57088/);

        const mainJs = readFileSync(join(repoRoot, 'js/main/main.js'), 'utf8');
        assert.match(mainJs, /vendorId\s*:\s*14698\s*,\s*productId\s*:\s*57088/);
        assert.doesNotMatch(
            mainJs,
            /usbBootloaderIds\[idx\]/,
            'select-usb-device must match against any entry in usbBootloaderIds, not index by deviceList position',
        );

        const serialJs = readFileSync(join(repoRoot, 'js/connection/connectionSerial.js'), 'utf8');
        assert.match(serialJs, /vendorId\s*:\s*14698\s*,\s*productId\s*:\s*4096/);

        const udev = readFileSync(join(repoRoot, 'assets/linux/45-inav.rules'), 'utf8');
        assert.match(udev, /idVendor\}==\"396a\".*idProduct\}==\"df00\"/);
        assert.match(udev, /idVendor\}==\"396a\".*idProduct\}==\"1000\"/);

        const manifest = readFileSync(join(repoRoot, 'manifest.json'), 'utf8');
        assert.match(manifest, /14698[\s\S]*57088/);
    });
});
