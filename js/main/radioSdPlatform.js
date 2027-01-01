'use strict';

// The rules for the SD card that depend on the operating system. Every function takes the platform and touches neither files
// nor processes, so all three systems are tested on any machine.
//
// What may be ejected:
//   linux   FAT/exFAT mounts below /media, /run/media or /mnt, with udisksctl
//   darwin  a mount root /Volumes/<name>, no symlink: /Volumes/Macintosh HD is one to /
//   win32   a drive root other than the system drive

import path from 'path';

const SUPPORTED_PLATFORMS = Object.freeze(['linux', 'win32', 'darwin']);

// 'fuseblk' (exFAT via FUSE, but also NTFS) is left out on purpose
const LINUX_SD_FS_TYPES = Object.freeze(['vfat', 'msdos', 'exfat']);
const LINUX_REMOVABLE_BASES = Object.freeze(['/media/', '/run/media/', '/mnt/']);
export const DARWIN_VOLUMES = '/Volumes';

export const WIN_EJECT_ENV = 'INAV_EJECT_DRIVE';
// Constant script: the drive comes from the environment, never from string building.
export const WIN_EJECT_SCRIPT = `$d = $env:${WIN_EJECT_ENV}; $ns = (New-Object -ComObject Shell.Application).Namespace($d); `
    + `if ($ns) { $ns.Self.InvokeVerb('Eject') } else { throw ('Drive ' + $d + ' not found or already ejected') }`;

// The files EdgeTX lists (storage/modelslist.cpp:1093-1110)
const MODEL_FILE = /^model[0-9]+\.yml$/i;
const LEN_MODEL_FILENAME = 16;

export function pathFor(platform) {
    return platform === 'win32' ? path.win32 : path.posix;
}

export function isModelFileName(name) {
    return typeof name === 'string' && name.length <= LEN_MODEL_FILENAME && MODEL_FILE.test(name);
}

// Must not start with "model", so no radio takes a half written leftover for a model (modelslist.cpp:1095)
export function tempModelName(nonce) {
    return `inav-write-${String(nonce).replace(/[^A-Za-z0-9]/g, '')}.tmp`;
}

export function modelTargetName(rel) {
    if (typeof rel !== 'string') return null;
    const parts = rel.split('/');
    if (parts.length !== 2 || parts[0].toUpperCase() !== 'MODELS' || !isModelFileName(parts[1])) {
        return null;
    }
    return parts[1];
}

// The root of a drive keeps its separator
export function normalizeRoot(platform, p) {
    const P = pathFor(platform);
    let n = P.normalize(p);
    const root = P.parse(n).root;
    const separators = platform === 'win32' ? ['\\', '/'] : ['/'];
    while (n.length > root.length && separators.includes(n.at(-1))) {
        n = n.slice(0, -1);
    }
    return n;
}

// NOT_SD_ROOT: a subfolder of an EdgeTX card was chosen, MODELS/ for example
export function classifyLayout({ radioYml, modelsDir, parentHasLayout = false, baseName = '' }) {
    if (radioYml && modelsDir) return 'OK';
    const upper = String(baseName).toUpperCase();
    if (parentHasLayout || upper === 'MODELS' || upper === 'RADIO') return 'NOT_SD_ROOT';
    return 'NOT_EDGETX';
}

// /proc/self/mounts, where special characters are octal: \040
export function parseProcMounts(text) {
    const unescape = (s) => s.replace(/\\([0-7]{3})/g, (_m, oct) => String.fromCharCode(parseInt(oct, 8)));
    return String(text || '').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
        const f = line.split(/\s+/);
        return f.length >= 3 ? { source: unescape(f[0]), mountPoint: unescape(f[1]), fsType: f[2] } : null;
    }).filter(Boolean);
}

// Later mounts hide earlier ones
function linuxMountAt(mounts, mountPoint) {
    const hits = (mounts || []).filter((m) => m.mountPoint === mountPoint);
    return hits.length ? hits[hits.length - 1] : null;
}

function underRemovableBase(p) {
    return LINUX_REMOVABLE_BASES.some((base) => p.startsWith(base) && p.length > base.length);
}

function linuxIsSdMount(m) {
    return Boolean(m) && LINUX_SD_FS_TYPES.includes(m.fsType) && m.source.startsWith('/dev/') && underRemovableBase(m.mountPoint);
}

export function candidateRoots(platform, { mounts = [], volumeNames = [], systemDrive = 'C:' } = {}) {
    if (platform === 'linux') {
        return [...new Set(mounts.filter(linuxIsSdMount).map((m) => m.mountPoint))];
    }
    if (platform === 'darwin') {
        return volumeNames.filter((n) => n && !n.startsWith('.') && !n.includes('/')).map((n) => `${DARWIN_VOLUMES}/${n}`);
    }
    if (platform === 'win32') {
        const sys = String(systemDrive || 'C:').charAt(0).toUpperCase();
        const roots = [];
        for (let c = 'C'.charCodeAt(0); c <= 'Z'.charCodeAt(0); c++) {
            const letter = String.fromCharCode(c);
            if (letter !== sys) roots.push(`${letter}:\\`);
        }
        return roots;
    }
    return [];
}

// facts: dev and parentDev differ when p is a mount root
export function checkEjectTarget(platform, p, facts = {}) {
    if (!SUPPORTED_PLATFORMS.includes(platform)) return { ok: false, code: 'UNSUPPORTED_PLATFORM' };
    if (typeof p !== 'string' || p === '') return { ok: false, code: 'NOT_ABSOLUTE' };
    const P = pathFor(platform);
    if (!P.isAbsolute(p)) return { ok: false, code: 'NOT_ABSOLUTE' };

    if (platform === 'win32') {
        const m = /^([A-Za-z]):[\\/]$/.exec(p);
        if (!m) return { ok: false, code: 'NOT_DRIVE_ROOT' };
        const letter = m[1].toUpperCase();
        if (letter === String(facts.systemDrive || 'C:').charAt(0).toUpperCase()) return { ok: false, code: 'SYSTEM_DRIVE' };
        if (!facts.exists) return { ok: false, code: 'NOT_FOUND' };
        return { ok: true, platform, root: `${letter}:\\`, drive: `${letter}:\\` };
    }

    const root = normalizeRoot(platform, p);
    if (!facts.exists) return { ok: false, code: 'NOT_FOUND' };
    if (facts.isSymlink) return { ok: false, code: 'SYMLINK' };
    if (!facts.isDirectory) return { ok: false, code: 'NOT_DIRECTORY' };
    if (facts.realPath !== undefined && facts.realPath !== root) return { ok: false, code: 'SYMLINK' };

    if (platform === 'darwin') {
        if (!/^\/Volumes\/[^/]+$/.test(root)) return { ok: false, code: 'NOT_VOLUME_ROOT' };
        if (facts.dev === undefined || facts.dev === facts.parentDev) return { ok: false, code: 'NOT_MOUNT_POINT' };
        return { ok: true, platform, root, mountPoint: root };
    }

    // linux
    const mount = linuxMountAt(facts.mounts, root);
    if (!mount) return { ok: false, code: 'NOT_MOUNT_POINT' };
    if (!LINUX_SD_FS_TYPES.includes(mount.fsType) || !mount.source.startsWith('/dev/')) return { ok: false, code: 'NOT_REMOVABLE_FS' };
    if (!underRemovableBase(root)) return { ok: false, code: 'NOT_REMOVABLE_LOCATION' };
    return { ok: true, platform, root, mountPoint: root, device: mount.source };
}

// The disk of a block device. sysPath: the real path of /sys/class/block/<name>, e.g. /sys/devices/.../block/sdb/sdb1;
// a partition sits inside the folder of its disk.
export function linuxWholeDisk(sysPath, isPartition) {
    const P = path.posix;
    return `/dev/${isPartition ? P.basename(P.dirname(sysPath)) : P.basename(sysPath)}`;
}

// Only for a target checkEjectTarget() passed. The power-off is not required: after the unmount the card is already safe to
// pull.
export function ejectSteps(target, tools = {}) {
    if (!target || !target.ok) return [];
    if (target.platform === 'win32') {
        const systemRoot = tools.systemRoot || 'C:\\Windows';
        return [{
            file: path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
            args: ['-NoProfile', '-NonInteractive', '-Command', WIN_EJECT_SCRIPT],
            env: { [WIN_EJECT_ENV]: target.drive },
            required: true,
        }];
    }
    if (target.platform === 'darwin') {
        return [{ file: '/usr/sbin/diskutil', args: ['eject', target.mountPoint], required: true }];
    }
    const steps = [{ file: tools.udisksctl, args: ['unmount', '--block-device', target.device], required: true }];
    if (tools.wholeDisk) {
        steps.push({ file: tools.udisksctl, args: ['power-off', '--block-device', tools.wholeDisk], required: false });
    }
    return steps;
}

// Absolute, no PATH lookup
export const UDISKSCTL_PATHS = Object.freeze(['/usr/bin/udisksctl', '/bin/udisksctl']);

export function backupDirName(date, board) {
    const two = (n) => String(n).padStart(2, '0');
    const stamp = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
    const b = String(board || 'unknown').toLowerCase().replace(/[^a-z0-9+_-]/g, '_').slice(0, 24) || 'unknown';
    return `radio-sd-${stamp}-${b}`;
}

export const BACKUP_DIRS = Object.freeze(['RADIO', 'MODELS']);
const BACKUP_MAX_FILES = 2000;
const BACKUP_MAX_BYTES = 256 * 1024 * 1024;

// Rejects anything outside RADIO/ and MODELS/ or that would climb out of the backup folder, and listings over the limits
export function planBackup(files, { maxFiles = BACKUP_MAX_FILES, maxBytes = BACKUP_MAX_BYTES } = {}) {
    if (!Array.isArray(files)) return { ok: false, code: 'BAD_LISTING' };
    let bytes = 0;
    const entries = [];
    for (const f of files) {
        const parts = typeof f.rel === 'string' ? f.rel.split('/') : [];
        const top = parts.length > 1 ? parts[0].toUpperCase() : '';
        if (!BACKUP_DIRS.includes(top) || parts.some((s) => s === '' || s === '.' || s === '..' || s.includes('\\') || s.includes(':'))) {
            return { ok: false, code: 'BAD_LISTING', rel: f.rel };
        }
        bytes += Number(f.size) || 0;
        entries.push(f.rel);
    }
    if (!entries.some((rel) => rel.toUpperCase() === 'RADIO/RADIO.YML')) return { ok: false, code: 'NO_RADIO_YML' };
    if (entries.length > maxFiles) return { ok: false, code: 'TOO_MANY_FILES' };
    if (bytes > maxBytes) return { ok: false, code: 'TOO_LARGE' };
    return { ok: true, entries, files: entries.length, bytes };
}

export function classifyFsError(err) {
    const code = err && err.code;
    if (code === 'ENOSPC' || code === 'EDQUOT') return 'NO_SPACE';
    if (code === 'EROFS' || code === 'EACCES' || code === 'EPERM') return 'READ_ONLY';
    if (code === 'ENOENT' || code === 'EIO' || code === 'ENODEV' || code === 'ENXIO' || code === 'EBADF' || code === 'ENOTDIR') return 'CARD_GONE';
    return 'FAILED';
}
