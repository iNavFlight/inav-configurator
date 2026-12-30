'use strict';

// OS-dependent rules for the radio SD card of the Modes & Radio Wizard (Linux, Windows, macOS).
// Pure: no file system, no child process. Every function takes the platform ('linux', 'win32',
// 'darwin', as process.platform) and works with path.win32 / path.posix, so all three systems are
// tested on any machine (tests/radio-sd-platform.test.mjs). The main process (js/main/radioSd.js)
// gathers the facts (stat, /proc/self/mounts, ...) and runs the commands these functions return.
//
// Eject per OS (the SD path is checked here before any command runs):
//   linux:  udisksctl unmount --block-device <partition>, then power-off --block-device <disk>
//           (udisksctl(1), udisks2: "unmount: Unmounts a device", "power-off: Arranges for the
//           drive to be safely removed and powered off"). Only FAT/exFAT mounts below /media,
//           /run/media or /mnt (where udisks2 and the desktops mount removable media) qualify.
//   darwin: diskutil eject <mount point> (diskutil(8), DEVICES: "The volume mount point. Any entry
//           of the form of /Volumes/*"). Only a real mount root /Volumes/<name>, no symlink
//           (/Volumes/Macintosh HD is a symlink to /).
//   win32:  Shell.Application Namespace('<X>:\').Self.InvokeVerb('Eject'), the way the Map
//           Generator ejects (Microsoft Learn: FolderItem.InvokeVerb). The drive goes in through an
//           environment variable, the script text is a constant. Only a drive root other than the
//           system drive qualifies.

import path from 'path';

export const SUPPORTED_PLATFORMS = Object.freeze(['linux', 'win32', 'darwin']);

// Kernel file system names of FAT and exFAT as they appear in /proc/self/mounts. EdgeTX cards
// are FAT32 (or exFAT); 'fuseblk' (exFAT via FUSE, but also NTFS) is left out on purpose.
export const LINUX_SD_FS_TYPES = Object.freeze(['vfat', 'msdos', 'exfat']);
// Mount bases of removable media: udisks2 (/media/<user>, /run/media/<user>) and manual mounts.
export const LINUX_REMOVABLE_BASES = Object.freeze(['/media/', '/run/media/', '/mnt/']);
export const DARWIN_VOLUMES = '/Volumes';

export const WIN_EJECT_ENV = 'INAV_EJECT_DRIVE';
// Constant script: the drive comes from the environment, never from string building.
export const WIN_EJECT_SCRIPT = `$d = $env:${WIN_EJECT_ENV}; $ns = (New-Object -ComObject Shell.Application).Namespace($d); `
    + `if ($ns) { $ns.Self.InvokeVerb('Eject') } else { throw ('Drive ' + $d + ' not found or already ejected') }`;

// EdgeTX model file names: "model" + digits + ".yml", max 16 characters
// (storage/modelslist.cpp:1093-1110 only lists such files; LEN_MODEL_FILENAME 16, dataconstants.h).
const MODEL_FILE = /^model[0-9]+\.yml$/i;
const LEN_MODEL_FILENAME = 16;

export function pathFor(platform) {
    return platform === 'win32' ? path.win32 : path.posix;
}

export function isModelFileName(name) {
    return typeof name === 'string' && name.length <= LEN_MODEL_FILENAME && MODEL_FILE.test(name);
}

// Name of the temporary file a model is written to before the rename. It must not start with
// "model", so neither a colour radio (modelslist.cpp:1095) nor a B&W radio (fixed names
// model00..59.yml, sdcard_yaml.cpp:398-406) ever takes a half written leftover for a model.
export function tempModelName(nonce) {
    return `inav-write-${String(nonce).replace(/[^A-Za-z0-9]/g, '')}.tmp`;
}

// Relative target 'MODELS/<file>' -> file name, or null when it is anything else.
export function modelTargetName(rel) {
    if (typeof rel !== 'string') return null;
    const parts = rel.split('/');
    if (parts.length !== 2 || parts[0].toUpperCase() !== 'MODELS' || !isModelFileName(parts[1])) {
        return null;
    }
    return parts[1];
}

// Path without trailing separator (the root of a drive keeps its separator).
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

// Folder chosen by the user -> verdict on the EdgeTX layout. facts: { radioYml, modelsDir }
// (RADIO/radio.yml and MODELS/ exist in the folder), parentHasLayout (its parent folder has
// both), baseName of the folder. Codes: OK, NOT_SD_ROOT (a subfolder of an EdgeTX card was
// chosen, e.g. MODELS/ itself), NOT_EDGETX (no EdgeTX card at all).
export function classifyLayout({ radioYml, modelsDir, parentHasLayout = false, baseName = '' }) {
    if (radioYml && modelsDir) return 'OK';
    const upper = String(baseName).toUpperCase();
    if (parentHasLayout || upper === 'MODELS' || upper === 'RADIO') return 'NOT_SD_ROOT';
    return 'NOT_EDGETX';
}

// /proc/self/mounts (proc(5): source, mount point, type, options, dump, pass; blanks and other
// special characters octal-escaped as \040) -> [{ source, mountPoint, fsType }].
export function parseProcMounts(text) {
    const unescape = (s) => s.replace(/\\([0-7]{3})/g, (_m, oct) => String.fromCharCode(parseInt(oct, 8)));
    return String(text || '').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
        const f = line.split(/\s+/);
        return f.length >= 3 ? { source: unescape(f[0]), mountPoint: unescape(f[1]), fsType: f[2] } : null;
    }).filter(Boolean);
}

// Last mount on exactly that path (later mounts hide earlier ones).
export function linuxMountAt(mounts, mountPoint) {
    const hits = (mounts || []).filter((m) => m.mountPoint === mountPoint);
    return hits.length ? hits[hits.length - 1] : null;
}

function underRemovableBase(p) {
    return LINUX_REMOVABLE_BASES.some((base) => p.startsWith(base) && p.length > base.length);
}

export function linuxIsSdMount(m) {
    return Boolean(m) && LINUX_SD_FS_TYPES.includes(m.fsType) && m.source.startsWith('/dev/') && underRemovableBase(m.mountPoint);
}

// Folders worth probing for an EdgeTX card (the caller checks RADIO/radio.yml and MODELS/ in each).
//   linux:  FAT/exFAT mounts below the removable bases, from parseProcMounts()
//   darwin: /Volumes/<name> for every name in volumeNames (readdir of /Volumes)
//   win32:  drive roots C:\ .. Z:\ except the system drive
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

// Checks that p may be ejected, before any command runs. facts (gathered by the main process):
//   exists, isDirectory, isSymlink (lstat of p), realPath (fs.realpath of p),
//   dev, parentDev (stat().dev of p and of its parent: different = p is a mount root),
//   mounts (linux, parseProcMounts), systemDrive (win32, e.g. 'C:').
// Returns { ok: true, platform, root, drive | mountPoint, device } or { ok: false, code }.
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

// Linux: the whole disk of a block device for power-off. sysPath = fs.realpath of
// /sys/class/block/<name>, e.g. /sys/devices/.../block/sdb/sdb1; a partition (the file
// "partition" exists in that folder) sits inside the folder of its disk.
export function linuxWholeDisk(sysPath, isPartition) {
    const P = path.posix;
    return `/dev/${isPartition ? P.basename(P.dirname(sysPath)) : P.basename(sysPath)}`;
}

// Commands that eject a checked target (checkEjectTarget ok). Each step: { file, args, env?,
// required }. A step with required false may fail without failing the eject (power-off after a
// successful unmount: the card is already safe to pull).
//   tools: { udisksctl (absolute path, linux), wholeDisk (linux, may be null),
//            systemRoot (win32, default C:\Windows) }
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

// Where udisksctl may live (absolute, no PATH lookup).
export const UDISKSCTL_PATHS = Object.freeze(['/usr/bin/udisksctl', '/bin/udisksctl']);

// Name of the backup folder: radio-sd-YYYYMMDD-HHMMSS-<board>, local time.
export function backupDirName(date, board) {
    const two = (n) => String(n).padStart(2, '0');
    const stamp = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
    const b = String(board || 'unknown').toLowerCase().replace(/[^a-z0-9+_-]/g, '_').slice(0, 24) || 'unknown';
    return `radio-sd-${stamp}-${b}`;
}

export const BACKUP_DIRS = Object.freeze(['RADIO', 'MODELS']);
export const BACKUP_MAX_FILES = 2000;
export const BACKUP_MAX_BYTES = 256 * 1024 * 1024;

// Backup plan from the listing of RADIO/ and MODELS/: files [{ rel: 'MODELS/model1.yml', size }]
// with '/' separators. Rejects anything that is not inside one of the two folders or would climb
// out of the backup folder, and listings over the limits (a wrong folder, not an EdgeTX card).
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

// errno of a failed file operation -> what the pilot needs to know.
export function classifyFsError(err) {
    const code = err && err.code;
    if (code === 'ENOSPC' || code === 'EDQUOT') return 'NO_SPACE';
    if (code === 'EROFS' || code === 'EACCES' || code === 'EPERM') return 'READ_ONLY';
    if (code === 'ENOENT' || code === 'EIO' || code === 'ENODEV' || code === 'ENXIO' || code === 'EBADF' || code === 'ENOTDIR') return 'CARD_GONE';
    return 'FAILED';
}
