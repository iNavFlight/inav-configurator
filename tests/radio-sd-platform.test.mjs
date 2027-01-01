#!/usr/bin/env node
/**
 * Radio SD card, OS rules (js/main/radioSdPlatform.js) for linux, win32 and darwin on any machine.
 * Expected values written by hand from proc(5), udisksctl(1), diskutil(8) and the Map Generator's
 * Windows eject (Microsoft Learn FolderItem.InvokeVerb); EdgeTX file name rule from
 * radio/src/storage/modelslist.cpp:1093-1110 (v2.12.5).
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    parseProcMounts, candidateRoots, checkEjectTarget, ejectSteps, linuxWholeDisk, backupDirName,
    planBackup, classifyFsError, isModelFileName, modelTargetName, tempModelName, normalizeRoot,
    classifyLayout, WIN_EJECT_SCRIPT, WIN_EJECT_ENV,
} from '../js/main/radioSdPlatform.js';

const MOUNTS = [
    '/dev/nvme0n1p2 / ext4 rw,relatime 0 0',
    '/dev/nvme0n1p1 /boot/efi vfat rw,relatime,fmask=0077 0 0',
    'tmpfs /run tmpfs rw,nosuid 0 0',
    '/dev/sdb1 /media/pilot/X10S\\040SD vfat rw,nosuid,nodev,relatime,uid=1000 0 0',
    '/dev/sdc1 /media/pilot/BACKUP ext4 rw 0 0',
    '/dev/mmcblk0p1 /run/media/pilot/TX16S exfat rw 0 0',
    '/dev/sdd1 /mnt/sd vfat rw 0 0',
].join('\n');

describe('parseProcMounts and candidates', () => {
    test('fields and octal escapes', () => {
        const m = parseProcMounts(MOUNTS);
        assert.equal(m.length, 7);
        assert.deepEqual(m[3], { source: '/dev/sdb1', mountPoint: '/media/pilot/X10S SD', fsType: 'vfat' });
    });

    test('linux: only FAT/exFAT below /media, /run/media, /mnt (not /boot/efi, not ext4)', () => {
        assert.deepEqual(candidateRoots('linux', { mounts: parseProcMounts(MOUNTS) }),
            ['/media/pilot/X10S SD', '/run/media/pilot/TX16S', '/mnt/sd']);
    });

    test('darwin: /Volumes entries without hidden ones', () => {
        assert.deepEqual(candidateRoots('darwin', { volumeNames: ['Macintosh HD', 'NO NAME', '.timemachine'] }),
            ['/Volumes/Macintosh HD', '/Volumes/NO NAME']);
    });

    test('win32: C..Z without the system drive', () => {
        const roots = candidateRoots('win32', { systemDrive: 'C:' });
        assert.equal(roots.length, 23);
        assert.equal(roots[0], 'D:\\');
        assert.equal(roots[22], 'Z:\\');
        assert.ok(!roots.includes('C:\\'));
        assert.ok(candidateRoots('win32', { systemDrive: 'D:' }).includes('C:\\'));
    });
});

describe('checkEjectTarget', () => {
    const mounts = parseProcMounts(MOUNTS);
    const dir = { exists: true, isDirectory: true, isSymlink: false };

    test('linux: mounted card is accepted with its device', () => {
        const t = checkEjectTarget('linux', '/media/pilot/X10S SD/', { ...dir, realPath: '/media/pilot/X10S SD', mounts });
        assert.deepEqual(t, { ok: true, platform: 'linux', root: '/media/pilot/X10S SD', mountPoint: '/media/pilot/X10S SD', device: '/dev/sdb1' });
    });

    test('linux: refusals', () => {
        assert.equal(checkEjectTarget('linux', 'media/x', dir).code, 'NOT_ABSOLUTE');
        assert.equal(checkEjectTarget('linux', '/media/pilot/X10S SD/MODELS', { ...dir, realPath: '/media/pilot/X10S SD/MODELS', mounts }).code, 'NOT_MOUNT_POINT');
        assert.equal(checkEjectTarget('linux', '/boot/efi', { ...dir, realPath: '/boot/efi', mounts }).code, 'NOT_REMOVABLE_LOCATION');
        assert.equal(checkEjectTarget('linux', '/', { ...dir, realPath: '/', mounts }).code, 'NOT_REMOVABLE_FS');
        assert.equal(checkEjectTarget('linux', '/media/pilot/BACKUP', { ...dir, realPath: '/media/pilot/BACKUP', mounts }).code, 'NOT_REMOVABLE_FS');
        assert.equal(checkEjectTarget('linux', '/media/pilot/link', { ...dir, isSymlink: true, mounts }).code, 'SYMLINK');
        assert.equal(checkEjectTarget('linux', '/mnt/sd', { ...dir, realPath: '/media/other', mounts }).code, 'SYMLINK');
        assert.equal(checkEjectTarget('linux', '/mnt/sd', { exists: false, mounts }).code, 'NOT_FOUND');
    });

    test('darwin: only a real mount root /Volumes/<name>', () => {
        const ok = checkEjectTarget('darwin', '/Volumes/NO NAME', { ...dir, realPath: '/Volumes/NO NAME', dev: 16777234, parentDev: 16777230 });
        assert.deepEqual(ok, { ok: true, platform: 'darwin', root: '/Volumes/NO NAME', mountPoint: '/Volumes/NO NAME' });
        assert.equal(checkEjectTarget('darwin', '/Volumes/Macintosh HD', { ...dir, isSymlink: true }).code, 'SYMLINK');
        assert.equal(checkEjectTarget('darwin', '/Volumes/NO NAME/MODELS', { ...dir, realPath: '/Volumes/NO NAME/MODELS', dev: 2, parentDev: 2 }).code, 'NOT_VOLUME_ROOT');
        assert.equal(checkEjectTarget('darwin', '/Users/me/sd', { ...dir, realPath: '/Users/me/sd', dev: 1, parentDev: 1 }).code, 'NOT_VOLUME_ROOT');
        assert.equal(checkEjectTarget('darwin', '/Volumes/folder', { ...dir, realPath: '/Volumes/folder', dev: 1, parentDev: 1 }).code, 'NOT_MOUNT_POINT');
    });

    test('win32: drive root only, never the system drive', () => {
        assert.deepEqual(checkEjectTarget('win32', 'E:\\', { exists: true, systemDrive: 'C:' }),
            { ok: true, platform: 'win32', root: 'E:\\', drive: 'E:\\' });
        assert.equal(checkEjectTarget('win32', 'e:/', { exists: true }).drive, 'E:\\');
        // "E:" alone is drive-relative (current folder of drive E), not a root
        assert.equal(checkEjectTarget('win32', 'e:', { exists: true }).code, 'NOT_ABSOLUTE');
        assert.equal(checkEjectTarget('win32', 'E:\\MODELS', { exists: true }).code, 'NOT_DRIVE_ROOT');
        assert.equal(checkEjectTarget('win32', 'C:\\', { exists: true, systemDrive: 'C:' }).code, 'SYSTEM_DRIVE');
        assert.equal(checkEjectTarget('win32', '\\\\server\\share', { exists: true }).code, 'NOT_DRIVE_ROOT');
        assert.equal(checkEjectTarget('win32', 'E:\\', { exists: false }).code, 'NOT_FOUND');
        assert.equal(checkEjectTarget('win32', 'relative', { exists: true }).code, 'NOT_ABSOLUTE');
    });

    test('unknown platform is refused', () => {
        assert.equal(checkEjectTarget('freebsd', '/mnt/sd', dir).code, 'UNSUPPORTED_PLATFORM');
    });
});

describe('ejectSteps', () => {
    test('linux: unmount the partition (required), power off the disk (optional)', () => {
        const target = { ok: true, platform: 'linux', root: '/media/pilot/SD', mountPoint: '/media/pilot/SD', device: '/dev/sdb1' };
        assert.deepEqual(ejectSteps(target, { udisksctl: '/usr/bin/udisksctl', wholeDisk: '/dev/sdb' }), [
            { file: '/usr/bin/udisksctl', args: ['unmount', '--block-device', '/dev/sdb1'], required: true },
            { file: '/usr/bin/udisksctl', args: ['power-off', '--block-device', '/dev/sdb'], required: false },
        ]);
        assert.equal(ejectSteps(target, { udisksctl: '/usr/bin/udisksctl', wholeDisk: null }).length, 1);
    });

    test('darwin: diskutil eject <mount point>', () => {
        assert.deepEqual(ejectSteps({ ok: true, platform: 'darwin', mountPoint: '/Volumes/NO NAME' }),
            [{ file: '/usr/sbin/diskutil', args: ['eject', '/Volumes/NO NAME'], required: true }]);
    });

    test('win32: constant PowerShell script, drive only in the environment', () => {
        const [step] = ejectSteps({ ok: true, platform: 'win32', drive: 'E:\\' }, { systemRoot: 'D:\\Win' });
        assert.equal(step.file, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
        assert.deepEqual(step.args, ['-NoProfile', '-NonInteractive', '-Command', WIN_EJECT_SCRIPT]);
        assert.deepEqual(step.env, { [WIN_EJECT_ENV]: 'E:\\' });
        assert.ok(!WIN_EJECT_SCRIPT.includes('E:'));
        assert.ok(WIN_EJECT_SCRIPT.includes("InvokeVerb('Eject')"));
    });

    test('no steps for a refused target', () => {
        assert.deepEqual(ejectSteps({ ok: false, code: 'SYSTEM_DRIVE' }), []);
    });

    test('linuxWholeDisk', () => {
        assert.equal(linuxWholeDisk('/sys/devices/pci0000:00/0000:00:14.0/usb1/1-2/1-2:1.0/host6/target6:0:0/6:0:0:0/block/sdb/sdb1', true), '/dev/sdb');
        assert.equal(linuxWholeDisk('/sys/devices/platform/mmc/mmc0/mmc0:0001/block/mmcblk0/mmcblk0p1', true), '/dev/mmcblk0');
        assert.equal(linuxWholeDisk('/sys/devices/x/block/sdb', false), '/dev/sdb');
    });
});

describe('names and plans', () => {
    test('EdgeTX model file names', () => {
        assert.equal(isModelFileName('model1.yml'), true);
        assert.equal(isModelFileName('MODEL07.YML'), true);
        assert.equal(isModelFileName('model1234567.yml'), true); // 5 + 7 + 4 = 16 characters
        assert.equal(isModelFileName('model12345678.yml'), false); // 17
        assert.equal(isModelFileName('models.yml'), false);
        assert.equal(isModelFileName('labels.yml'), false);
        assert.equal(isModelFileName('model1.yml.tmp'), false);
        assert.equal(isModelFileName('../model1.yml'), false);
    });

    test('target must be MODELS/<model file>', () => {
        assert.equal(modelTargetName('MODELS/model3.yml'), 'model3.yml');
        assert.equal(modelTargetName('models/model3.yml'), 'model3.yml');
        assert.equal(modelTargetName('RADIO/radio.yml'), null);
        assert.equal(modelTargetName('MODELS/labels.yml'), null);
        assert.equal(modelTargetName('MODELS/../RADIO/model1.yml'), null);
        assert.equal(modelTargetName('MODELS\\model1.yml'), null);
        assert.equal(modelTargetName(null), null);
    });

    test('temp name never looks like a model to EdgeTX', () => {
        const name = tempModelName('a1b2/../c3');
        assert.equal(name, 'inav-write-a1b2c3.tmp');
        assert.ok(!name.toLowerCase().startsWith('model'));
    });

    test('normalizeRoot', () => {
        assert.equal(normalizeRoot('linux', '/media/x/SD/'), '/media/x/SD');
        assert.equal(normalizeRoot('linux', '/'), '/');
        assert.equal(normalizeRoot('win32', 'E:\\'), 'E:\\');
        assert.equal(normalizeRoot('win32', 'E:\\SD\\'), 'E:\\SD');
        assert.equal(normalizeRoot('darwin', '/Volumes/NO NAME//'), '/Volumes/NO NAME');
    });

    test('classifyLayout: root, subfolder, foreign folder', () => {
        assert.equal(classifyLayout({ radioYml: true, modelsDir: true }), 'OK');
        assert.equal(classifyLayout({ radioYml: false, modelsDir: false, baseName: 'MODELS' }), 'NOT_SD_ROOT');
        assert.equal(classifyLayout({ radioYml: false, modelsDir: false, baseName: 'IMAGES', parentHasLayout: true }), 'NOT_SD_ROOT');
        assert.equal(classifyLayout({ radioYml: false, modelsDir: true, baseName: 'Downloads' }), 'NOT_EDGETX');
        assert.equal(classifyLayout({ radioYml: true, modelsDir: false, baseName: 'x' }), 'NOT_EDGETX');
    });

    test('backupDirName: local time stamp and board', () => {
        assert.equal(backupDirName(new Date(2026, 11, 2, 9, 5, 7), 'x10'), 'radio-sd-20261202-090507-x10');
        assert.equal(backupDirName(new Date(2026, 0, 31, 23, 59, 0), 'X9D+/2019'), 'radio-sd-20260131-235900-x9d+_2019');
        assert.equal(backupDirName(new Date(2026, 0, 1, 0, 0, 0), null), 'radio-sd-20260101-000000-unknown');
    });

    test('planBackup', () => {
        const ok = planBackup([
            { rel: 'RADIO/radio.yml', size: 4000 }, { rel: 'MODELS/model1.yml', size: 1200 }, { rel: 'MODELS/labels.yml', size: 80 },
        ]);
        assert.deepEqual(ok, { ok: true, entries: ['RADIO/radio.yml', 'MODELS/model1.yml', 'MODELS/labels.yml'], files: 3, bytes: 5280 });
        assert.equal(planBackup([{ rel: 'MODELS/model1.yml', size: 1 }]).code, 'NO_RADIO_YML');
        assert.equal(planBackup([{ rel: 'RADIO/radio.yml', size: 1 }, { rel: 'MODELS/../../x', size: 1 }]).code, 'BAD_LISTING');
        assert.equal(planBackup([{ rel: 'RADIO/radio.yml', size: 1 }, { rel: 'SOUNDS/a.wav', size: 1 }]).code, 'BAD_LISTING');
        assert.equal(planBackup([{ rel: 'RADIO/radio.yml', size: 1 }, { rel: 'MODELS/a', size: 1 }], { maxFiles: 1 }).code, 'TOO_MANY_FILES');
        assert.equal(planBackup([{ rel: 'RADIO/radio.yml', size: 10 }], { maxBytes: 9 }).code, 'TOO_LARGE');
        assert.equal(planBackup(null).code, 'BAD_LISTING');
    });

    test('classifyFsError', () => {
        assert.equal(classifyFsError({ code: 'ENOSPC' }), 'NO_SPACE');
        assert.equal(classifyFsError({ code: 'EROFS' }), 'READ_ONLY');
        assert.equal(classifyFsError({ code: 'EACCES' }), 'READ_ONLY');
        assert.equal(classifyFsError({ code: 'EIO' }), 'CARD_GONE');
        assert.equal(classifyFsError({ code: 'ENOENT' }), 'CARD_GONE');
        assert.equal(classifyFsError({ code: 'EWHATEVER' }), 'FAILED');
        assert.equal(classifyFsError(null), 'FAILED');
    });
});
