#!/usr/bin/env node
/**
 * Radio SD card, main process (js/main/radioSd.js) against a fake card in a temp folder: inspect,
 * backup with read-back, writing one model without ever overwriting, eject command flow, and the
 * failure cases of brief etappe-3a (card pulled, wrong folder, target exists / double click,
 * switch types, read-only or full card). Faults are injected by wrapping node:fs/promises.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as realFs from 'node:fs/promises';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRadioSd } from '../js/main/radioSd.js';

const RADIO_YML = 'semver: 2.12.6\r\nboard: x10\r\nswitchConfig: \r\n   SA: \r\n      type: 3POS\r\n      name: ""\r\n';
const MODEL = 'header:\r\n   name: "INAV"\r\n';

let base;
let card;
let backups;

function makeCard(dir) {
    mkdirSync(path.join(dir, 'RADIO'), { recursive: true });
    mkdirSync(path.join(dir, 'MODELS', 'UNUSED'), { recursive: true });
    mkdirSync(path.join(dir, 'SOUNDS'), { recursive: true });
    writeFileSync(path.join(dir, 'RADIO', 'radio.yml'), RADIO_YML);
    writeFileSync(path.join(dir, 'MODELS', 'model1.yml'), 'header:\r\n   name: "Old"\r\n');
    writeFileSync(path.join(dir, 'MODELS', 'labels.yml'), 'labels:\r\n');
    writeFileSync(path.join(dir, 'MODELS', 'UNUSED', 'model9.yml'), 'x');
    writeFileSync(path.join(dir, 'SOUNDS', 'big.wav'), 'not backed up');
}

function sd(overrides = {}) {
    return createRadioSd({
        fs: overrides.fs || realFs,
        platform: 'linux',
        getBackupRoot: () => backups,
        now: () => new Date(2026, 11, 2, 9, 5, 7),
        nonce: () => 'n1',
        run: overrides.run || (async () => ({ error: null, stdout: '', stderr: '' })),
        sleep: async () => {},
        ejectPolls: 2,
        ...overrides.deps,
    });
}

// node:fs/promises with some functions replaced.
function faultyFs(patch) {
    return { ...realFs, ...patch };
}

async function backedUp(api) {
    const info = await api.inspect(card);
    const b = await api.backup(card, { board: 'x10', expectedRadioHash: info.radioHash });
    assert.equal(b.ok, true, JSON.stringify(b));
    return { info, b };
}

beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'inav-radio-sd-'));
    card = path.join(base, 'card');
    backups = path.join(base, 'backups');
    makeCard(card);
});

afterEach(() => {
    rmSync(base, { recursive: true, force: true }); // test's own temp folder
});

describe('inspect', () => {
    test('EdgeTX card: radio.yml, hash, model listing', async () => {
        const r = await sd().inspect(card + '/');
        assert.equal(r.ok, true);
        assert.equal(r.root, card);
        assert.equal(r.radioYml, RADIO_YML);
        assert.match(r.radioHash, /^[0-9a-f]{64}$/);
        assert.deepEqual(r.modelFiles, ['labels.yml', 'model1.yml']);
        assert.equal(r.ejectable, false); // a temp folder is no removable mount
    });

    test('failure case 2: MODELS/ itself, a subfolder, or a foreign folder is refused', async () => {
        const models = await sd().inspect(path.join(card, 'MODELS'));
        assert.equal(models.ok, false);
        assert.equal(models.code, 'NOT_SD_ROOT');
        assert.equal(models.suggestion, card);
        assert.equal((await sd().inspect(path.join(card, 'SOUNDS'))).code, 'NOT_SD_ROOT');
        assert.equal((await sd().inspect(base)).code, 'NOT_EDGETX');
        assert.equal((await sd().inspect('card')).code, 'NOT_ABSOLUTE');
        assert.equal((await sd().inspect(path.join(base, 'gone'))).code, 'NOT_FOUND');
    });

    test('names are found case-insensitively (FAT)', async () => {
        const other = path.join(base, 'lower');
        mkdirSync(path.join(other, 'radio'), { recursive: true });
        mkdirSync(path.join(other, 'models'));
        writeFileSync(path.join(other, 'radio', 'RADIO.YML'), RADIO_YML);
        assert.equal((await sd().inspect(other)).ok, true);
    });
});

describe('backup', () => {
    test('copies RADIO/ and MODELS/ (with subfolders), not the rest, and writes a manifest', async () => {
        const api = sd();
        const { b } = await backedUp(api);
        assert.equal(b.dir, path.join(backups, 'radio-sd-20261202-090507-x10'));
        assert.equal(b.files, 4);
        const copy = (rel) => readFileSync(path.join(b.dir, rel), 'utf8');
        assert.equal(copy('RADIO/radio.yml'), RADIO_YML);
        assert.equal(copy('MODELS/model1.yml'), 'header:\r\n   name: "Old"\r\n');
        assert.equal(copy('MODELS/UNUSED/model9.yml'), 'x');
        assert.equal(existsSync(path.join(b.dir, 'SOUNDS')), false);
        const manifest = JSON.parse(copy('manifest.json'));
        assert.equal(manifest.source, card);
        assert.equal(manifest.files.length, 4);
        // model1.yml 25 bytes ("header:" 7 + CRLF 2 + '   name: "Old"' 14 + CRLF 2), labels.yml 9, model9.yml 1
        assert.equal(b.bytes, RADIO_YML.length + 25 + 9 + 1);
    });

    test('a second backup in the same second gets its own folder', async () => {
        const api = sd();
        const first = (await backedUp(api)).b;
        const second = (await backedUp(api)).b;
        assert.equal(second.dir, first.dir + '-2');
    });

    test('another card than the one inspected -> nothing copied', async () => {
        const api = sd();
        const info = await api.inspect(card);
        writeFileSync(path.join(card, 'RADIO', 'radio.yml'), RADIO_YML.replace('x10', 'tx16s'));
        const b = await api.backup(card, { board: 'x10', expectedRadioHash: info.radioHash });
        assert.equal(b.code, 'CARD_CHANGED');
        assert.equal(existsSync(backups), false);
    });

    test('failure case 1 (backup): card pulled while copying -> clear code, nothing written to the card', async () => {
        let reads = 0;
        const api = sd({ fs: faultyFs({
            readFile: async (p, o) => {
                if (String(p).startsWith(card) && String(p).includes('MODELS') && ++reads === 2) {
                    throw Object.assign(new Error('EIO'), { code: 'EIO' });
                }
                return realFs.readFile(p, o);
            },
        }) });
        const info = await api.inspect(card);
        const b = await api.backup(card, { board: 'x10', expectedRadioHash: info.radioHash });
        assert.equal(b.ok, false);
        assert.equal(b.code, 'CARD_GONE');
        assert.deepEqual(readdirSync(path.join(card, 'MODELS')).sort(), ['UNUSED', 'labels.yml', 'model1.yml']);
        // and no write is accepted with that failed backup
        const w = await api.writeModel(card, { rel: 'MODELS/model2.yml', text: MODEL, expectedRadioHash: info.radioHash, backupDir: b.dir });
        assert.equal(w.code, 'NO_BACKUP');
    });

    test('a copy that reads back differently fails the backup', async () => {
        const api = sd({ fs: faultyFs({
            readFile: async (p, o) => {
                const data = await realFs.readFile(p, o);
                return String(p).startsWith(backups) && String(p).endsWith('model1.yml') ? Buffer.from('broken') : data;
            },
        }) });
        const info = await api.inspect(card);
        const b = await api.backup(card, { board: 'x10', expectedRadioHash: info.radioHash });
        assert.equal(b.code, 'BACKUP_VERIFY_FAILED');
        assert.equal(b.rel, 'MODELS/model1.yml');
    });
});

describe('writeModel', () => {
    test('writes the free target after a backup, reads it back, leaves no temp file', async () => {
        const api = sd();
        const { info, b } = await backedUp(api);
        const w = await api.writeModel(card, { rel: 'MODELS/model2.yml', text: MODEL, expectedRadioHash: info.radioHash, backupDir: b.dir });
        assert.equal(w.ok, true, JSON.stringify(w));
        assert.equal(w.path, path.join(card, 'MODELS', 'model2.yml'));
        assert.equal(readFileSync(w.path, 'utf8'), MODEL);
        assert.deepEqual(readdirSync(path.join(card, 'MODELS')).sort(), ['UNUSED', 'labels.yml', 'model1.yml', 'model2.yml']);
    });

    test('the announcements of the model go to the language of the radio, never over a file of the card', async () => {
        const voicesDir = path.join(base, 'voices');
        mkdirSync(path.join(voicesDir, 'es'), { recursive: true });
        ['esmanmod', 'esangmod'].forEach((name) => writeFileSync(path.join(voicesDir, 'es', `${name}.wav`), name));
        const text = `${MODEL}customFn: \r\n${['esmanmod', 'esangmod', 'esmanmod', 'hello'].map((name, i) => `   ${i}: \r\n      def: "${name},1,!1x"\r\n`).join('')}`;
        writeFileSync(path.join(card, 'RADIO', 'radio.yml'), `${RADIO_YML}ttsLanguage: "de"\r\n`);
        mkdirSync(path.join(card, 'SOUNDS', 'de'));
        writeFileSync(path.join(card, 'SOUNDS', 'de', 'ESANGMOD.WAV'), 'of the pilot');
        const api = sd({ deps: { voicesDir } });
        const { info, b } = await backedUp(api);
        const w = await api.writeModel(card, { rel: 'MODELS/model2.yml', text, expectedRadioHash: info.radioHash, backupDir: b.dir });
        assert.equal(w.ok, true, JSON.stringify(w));
        assert.deepEqual(readdirSync(path.join(card, 'SOUNDS', 'de')).sort(), ['ESANGMOD.WAV', 'esmanmod.wav']);
        assert.equal(readFileSync(path.join(card, 'SOUNDS', 'de', 'ESANGMOD.WAV'), 'utf8'), 'of the pilot');
    });

    test('an announcement that cannot be written: no model on the card', async () => {
        const api = sd({ deps: { voicesDir: path.join(base, 'none') } });
        const { info, b } = await backedUp(api);
        const w = await api.writeModel(card, {
            rel: 'MODELS/model2.yml', text: `${MODEL}customFn: \r\n   0: \r\n      def: "enmanmod,1,!1x"\r\n`, expectedRadioHash: info.radioHash, backupDir: b.dir,
        });
        assert.equal(w.code, 'FAILED', 'not a problem of the card');
        assert.equal(existsSync(path.join(card, 'MODELS', 'model2.yml')), false);
    });

    test('SOUNDS that is no folder, or a link out of the card: nothing written; missing folders are created', async () => {
        const voicesDir = path.join(base, 'voices');
        mkdirSync(path.join(voicesDir, 'en'), { recursive: true });
        writeFileSync(path.join(voicesDir, 'en', 'enmanmod.wav'), 'wav');
        const api = sd({ deps: { voicesDir } });
        const { info, b } = await backedUp(api);
        const write = () => api.writeModel(card, {
            rel: 'MODELS/model2.yml', text: `${MODEL}customFn: \r\n   0: \r\n      def: "enmanmod,1,!1x"\r\n`, expectedRadioHash: info.radioHash, backupDir: b.dir,
        });
        assert.deepEqual(await api.voices(), ['en']);
        const sounds = path.join(card, 'SOUNDS');
        rmSync(sounds, { recursive: true });
        writeFileSync(sounds, 'x');
        assert.equal((await write()).code, 'FAILED');
        rmSync(sounds);
        mkdirSync(path.join(base, 'elsewhere'));
        symlinkSync(path.join(base, 'elsewhere'), sounds);
        assert.equal((await write()).code, 'FAILED');
        assert.deepEqual(readdirSync(path.join(base, 'elsewhere')), []);
        rmSync(sounds);
        assert.equal((await write()).ok, true, 'the same backup, second attempt');
        assert.deepEqual(readdirSync(path.join(sounds, 'en')), ['enmanmod.wav']);
    });

    test('never without a backup of this card', async () => {
        const api = sd();
        const info = await api.inspect(card);
        assert.equal((await api.writeModel(card, { rel: 'MODELS/model2.yml', text: MODEL, expectedRadioHash: info.radioHash })).code, 'NO_BACKUP');
        assert.equal((await api.writeModel(card, { rel: 'MODELS/model2.yml', text: MODEL, expectedRadioHash: info.radioHash, backupDir: backups })).code, 'NO_BACKUP');
        assert.equal(existsSync(path.join(card, 'MODELS', 'model2.yml')), false);
    });

    test('only MODELS/model<digits>.yml', async () => {
        const api = sd();
        const { info, b } = await backedUp(api);
        for (const rel of ['RADIO/radio.yml', 'MODELS/labels.yml', 'MODELS/models.yml', 'MODELS/../RADIO/model1.yml', '/etc/model1.yml']) {
            assert.equal((await api.writeModel(card, { rel, text: MODEL, expectedRadioHash: info.radioHash, backupDir: b.dir })).code, 'BAD_TARGET', rel);
        }
        assert.equal(readFileSync(path.join(card, 'RADIO', 'radio.yml'), 'utf8'), RADIO_YML);
    });

    test('failure case 3: target exists -> no overwrite (also with other case)', async () => {
        const api = sd();
        const { info, b } = await backedUp(api);
        const w = await api.writeModel(card, { rel: 'MODELS/MODEL1.yml', text: MODEL, expectedRadioHash: info.radioHash, backupDir: b.dir });
        assert.equal(w.code, 'TARGET_EXISTS');
        assert.equal(readFileSync(path.join(card, 'MODELS', 'model1.yml'), 'utf8'), 'header:\r\n   name: "Old"\r\n');
    });

    test('failure case 3: double click -> one write; a second write needs a new backup', async () => {
        const api = sd();
        const { info, b } = await backedUp(api);
        const opts = { rel: 'MODELS/model2.yml', text: MODEL, expectedRadioHash: info.radioHash, backupDir: b.dir };
        const [one, two] = await Promise.all([api.writeModel(card, opts), api.writeModel(card, opts)]);
        assert.deepEqual([one.ok, two.code], [true, 'BUSY']);
        assert.equal((await api.writeModel(card, { ...opts, rel: 'MODELS/model3.yml' })).code, 'NO_BACKUP');
        assert.equal(existsSync(path.join(card, 'MODELS', 'model3.yml')), false);
    });

    test('target appearing between listing and rename is not overwritten, temp removed', async () => {
        const target = path.join(card, 'MODELS', 'model2.yml');
        const api = sd({ fs: faultyFs({
            open: async (p, flags) => {
                const fh = await realFs.open(p, flags);
                writeFileSync(target, 'someone else');
                return fh;
            },
        }) });
        const { info, b } = await backedUp(api);
        const w = await api.writeModel(card, { rel: 'MODELS/model2.yml', text: MODEL, expectedRadioHash: info.radioHash, backupDir: b.dir });
        assert.equal(w.code, 'TARGET_EXISTS');
        assert.equal(readFileSync(target, 'utf8'), 'someone else');
        assert.deepEqual(readdirSync(path.join(card, 'MODELS')).sort(), ['UNUSED', 'labels.yml', 'model1.yml', 'model2.yml']);
    });

    test('failure case 1 (write): card pulled mid-write -> no model file, clear code', async () => {
        const api = sd({ fs: faultyFs({
            open: async (p, flags) => {
                const fh = await realFs.open(p, flags);
                return {
                    writeFile: async (data) => {
                        await fh.writeFile(String(data).slice(0, 5));
                        throw Object.assign(new Error('EIO'), { code: 'EIO' });
                    },
                    sync: () => fh.sync(),
                    close: () => fh.close(),
                };
            },
        }) });
        const { info, b } = await backedUp(api);
        const w = await api.writeModel(card, { rel: 'MODELS/model2.yml', text: MODEL, expectedRadioHash: info.radioHash, backupDir: b.dir });
        assert.equal(w.code, 'CARD_GONE');
        assert.equal(w.backupDir, b.dir);
        assert.deepEqual(readdirSync(path.join(card, 'MODELS')).sort(), ['UNUSED', 'labels.yml', 'model1.yml']);
        assert.equal(existsSync(path.join(b.dir, 'RADIO', 'radio.yml')), true); // backup stays
    });

    test('failure case 1 (write): rename fails after the temp file -> temp name only, never a model name', async () => {
        const api = sd({ fs: faultyFs({
            rename: async () => { throw Object.assign(new Error('ENODEV'), { code: 'ENODEV' }); },
            unlink: async () => { throw Object.assign(new Error('ENODEV'), { code: 'ENODEV' }); },
        }) });
        const { info, b } = await backedUp(api);
        const w = await api.writeModel(card, { rel: 'MODELS/model2.yml', text: MODEL, expectedRadioHash: info.radioHash, backupDir: b.dir });
        assert.equal(w.code, 'CARD_GONE');
        const left = readdirSync(path.join(card, 'MODELS')).sort();
        assert.deepEqual(left, ['UNUSED', 'inav-write-n1.tmp', 'labels.yml', 'model1.yml']);
        assert.ok(!left.includes('model2.yml'));
    });

    test('failure case 5: full or read-only card -> message, backup stays, nothing half written', async () => {
        for (const [errno, code] of [['ENOSPC', 'NO_SPACE'], ['EROFS', 'READ_ONLY']]) {
            const api = sd({ fs: faultyFs({
                open: async () => { throw Object.assign(new Error(errno), { code: errno }); },
            }) });
            const { info, b } = await backedUp(api);
            const w = await api.writeModel(card, { rel: 'MODELS/model2.yml', text: MODEL, expectedRadioHash: info.radioHash, backupDir: b.dir });
            assert.equal(w.code, code);
            assert.equal(existsSync(path.join(b.dir, 'manifest.json')), true);
            assert.deepEqual(readdirSync(path.join(card, 'MODELS')).sort(), ['UNUSED', 'labels.yml', 'model1.yml']);
        }
    });

    test('a model file that reads back differently is moved off its model name', async () => {
        const target = path.join(card, 'MODELS', 'model2.yml');
        const api = sd({ fs: faultyFs({
            readFile: async (p, o) => (String(p) === target ? 'garbage' : realFs.readFile(p, o)),
        }) });
        const { info, b } = await backedUp(api);
        const w = await api.writeModel(card, { rel: 'MODELS/model2.yml', text: MODEL, expectedRadioHash: info.radioHash, backupDir: b.dir });
        assert.equal(w.code, 'WRITE_VERIFY_FAILED');
        assert.equal(existsSync(target), false);
    });

    test('card swapped after the backup -> CARD_CHANGED', async () => {
        const api = sd();
        const { info, b } = await backedUp(api);
        writeFileSync(path.join(card, 'RADIO', 'radio.yml'), RADIO_YML + 'x');
        const w = await api.writeModel(card, { rel: 'MODELS/model2.yml', text: MODEL, expectedRadioHash: info.radioHash, backupDir: b.dir });
        assert.equal(w.code, 'CARD_CHANGED');
    });
});

describe('eject', () => {
    test('a folder that is no removable mount is refused before any command runs', async () => {
        const calls = [];
        const api = sd({ run: async (...a) => { calls.push(a); return { error: null }; } });
        const r = await api.eject(card);
        assert.equal(r.ok, false);
        assert.equal(r.code, 'NOT_MOUNT_POINT');
        assert.deepEqual(calls, []);
        assert.equal((await api.eject('relative/path')).code, 'NOT_ABSOLUTE');
    });

    // Linux flow with the facts of a mounted card injected (no real mount in a test).
    function linuxCardFs({ udisks = true } = {}) {
        const mountPoint = '/media/pilot/SD';
        const mounts = '/dev/sdb1 /media/pilot/SD vfat rw 0 0\n';
        let mounted = true;
        const dirent = (name, dir) => ({ name, isDirectory: () => dir, isFile: () => !dir });
        return {
            mountPoint,
            unmount: () => { mounted = false; },
            fs: {
                ...realFs,
                readFile: async (p, o) => (p === '/proc/self/mounts' ? mounts : realFs.readFile(p, o)),
                lstat: async (p) => {
                    if (p === mountPoint || (mounted && p === `${mountPoint}/RADIO/radio.yml`)) return { isSymbolicLink: () => false };
                    if (UDISKS.includes(p) && udisks) return { isSymbolicLink: () => false };
                    if (p === '/sys/devices/usb/block/sdb/sdb1/partition') return {};
                    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
                },
                stat: async (p) => ({ isDirectory: () => true, dev: p === mountPoint ? 2 : 1, size: 10 }),
                realpath: async (p) => (p.startsWith('/sys/class/block/') ? '/sys/devices/usb/block/sdb/sdb1' : p),
                readdir: async (p) => {
                    if (p === mountPoint) return [dirent('RADIO', true), dirent('MODELS', true)];
                    if (p === `${mountPoint}/RADIO`) return [dirent('radio.yml', false)];
                    return [];
                },
            },
        };
    }
    const UDISKS = ['/usr/bin/udisksctl'];

    test('linux: udisksctl unmount then power-off, confirmed by radio.yml gone', async () => {
        const fake = linuxCardFs();
        const calls = [];
        const api = sd({ fs: fake.fs, run: async (file, args) => { calls.push([file, ...args]); if (args[0] === 'unmount') fake.unmount(); return { error: null }; } });
        const r = await api.eject(fake.mountPoint);
        assert.deepEqual(r, { ok: true, root: fake.mountPoint, poweredOff: true });
        assert.deepEqual(calls, [
            ['/usr/bin/udisksctl', 'unmount', '--block-device', '/dev/sdb1'],
            ['/usr/bin/udisksctl', 'power-off', '--block-device', '/dev/sdb'],
        ]);
    });

    test('linux without udisksctl: reported, no crash, no command', async () => {
        const fake = linuxCardFs({ udisks: false });
        const calls = [];
        const api = sd({ fs: fake.fs, run: async (...a) => { calls.push(a); return { error: null }; } });
        assert.equal((await api.eject(fake.mountPoint)).code, 'NO_UDISKSCTL');
        assert.deepEqual(calls, []);
    });

    test('linux: unmount refused -> EJECT_FAILED with the tool message; power-off failure alone is fine', async () => {
        const fake = linuxCardFs();
        const api = sd({ fs: fake.fs, run: async () => ({ error: new Error('exit 1'), stderr: 'Error unmounting /dev/sdb1: target is busy\n' }) });
        const r = await api.eject(fake.mountPoint);
        assert.equal(r.code, 'EJECT_FAILED');
        assert.equal(r.message, 'Error unmounting /dev/sdb1: target is busy');

        const fake2 = linuxCardFs();
        const api2 = sd({ fs: fake2.fs, run: async (_f, args) => {
            if (args[0] === 'unmount') { fake2.unmount(); return { error: null }; }
            return { error: new Error('not authorized') };
        } });
        assert.deepEqual(await api2.eject(fake2.mountPoint), { ok: true, root: fake2.mountPoint, poweredOff: false });
    });

    test('command claims success but the card is still there -> EJECT_UNCONFIRMED', async () => {
        const fake = linuxCardFs();
        const api = sd({ fs: fake.fs, run: async () => ({ error: null }) });
        assert.equal((await api.eject(fake.mountPoint)).code, 'EJECT_UNCONFIRMED');
    });
});
