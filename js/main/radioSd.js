'use strict';

// Main-process side of the radio SD card (Modes & Radio Wizard): inspect, read a model, back up, write
// one model file, eject. Deliberately narrow (instead of the general writeFile/readFile channels):
//   - reads only RADIO/radio.yml and the listings of RADIO/, MODELS/ and SOUNDS/ of a folder with the
//     EdgeTX layout, MODELS/model<digits>.yml (no symlink, limited size) for the comparison, plus the
//     files of those two folders for the backup
//   - writes on the card only MODELS/model<digits>.yml, never over an existing file, only after
//     a verified backup of the same card made by this module, and only once per backup; before it the
//     announcements it plays, from the bundled voices to SOUNDS/<language>, also never over an existing file
//   - writes elsewhere only below the backup folder (userData/inav-backups)
//   - runs only the fixed eject commands of radioSdPlatform.js, via execFile with an argument list
// One operation at a time (a second call while one runs gets BUSY: double clicks write once).
// File system, commands and clock are injected, so tests run all of it against a temp folder.

import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
    pathFor, normalizeRoot, classifyLayout, parseProcMounts, candidateRoots, checkEjectTarget,
    linuxWholeDisk, ejectSteps, UDISKSCTL_PATHS, backupDirName, planBackup, BACKUP_DIRS,
    isModelFileName, modelTargetName, classifyFsError, DARWIN_VOLUMES,
} from './radioSdPlatform.js';
import { sha256, fail, createExclusive, freshBackupDir, writeNewFile, writeFailCode } from './radioFiles.js';
import { parseRadioYaml } from '../radioSetup/radioSd.js';
import { VOICES, modelSounds, soundLanguage } from '../radioSetup/voices.js';
import { EDGETX_FILE_MAX, modelNameFromHead } from '../radioSetup/edgetxRead.js';

const RADIO_YML_MAX = 1024 * 1024;
const MODEL_MAX = 512 * 1024;
const WALK_DEPTH = 4;
const NAME_BYTES = 4096;             // header.name stands at the beginning of a model file
const NAMES_MAX = 500;               // further files are listed without their name
// Not set on Windows; a link is no file in the listing either
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);

// deps:
//   fs:            node:fs/promises (readdir, stat, lstat, readFile, writeFile, open, rename,
//                  unlink, mkdir, realpath, access)
//   platform:      process.platform
//   getBackupRoot: () => absolute folder for backups
//   voicesDir:     folder of the bundled voices (js/radioSetup/voices.js)
//   run:           (file, args, options) => Promise<{ error, stdout, stderr }> (execFile)
//   env:           { SystemDrive, SYSTEMROOT } (win32)
//   now:           () => Date;  nonce: () => string;  sleep: (ms) => Promise
export function createRadioSd(deps) {
    const { fs, platform } = deps;
    const P = pathFor(platform);
    const env = deps.env || {};
    const now = deps.now || (() => new Date());
    const nonce = deps.nonce || (() => randomBytes(6).toString('hex'));
    const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const ejectPollMs = deps.ejectPollMs === undefined ? 500 : deps.ejectPollMs;
    const ejectPolls = deps.ejectPolls === undefined ? 10 : deps.ejectPolls;
    // Backups made here and not yet used for a write: dir -> { root, radioHash }.
    const verifiedBackups = new Map();
    const exclusive = createExclusive();

    async function entryOf(dir, name) {
        let list;
        try {
            list = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            return null;
        }
        const lower = name.toLowerCase();
        return list.find((e) => e.name.toLowerCase() === lower) || null;
    }

    // FAT is case-insensitive; look the names up instead of assuming their case.
    async function layoutOf(root) {
        const radio = await entryOf(root, 'RADIO');
        const models = await entryOf(root, 'MODELS');
        const radioDir = radio && radio.isDirectory() ? P.join(root, radio.name) : null;
        const yml = radioDir ? await entryOf(radioDir, 'radio.yml') : null;
        return {
            radioDir,
            radioYml: yml && yml.isFile() ? P.join(radioDir, yml.name) : null,
            modelsDir: models && models.isDirectory() ? P.join(root, models.name) : null,
        };
    }

    // Root check shared by every operation: absolute, a folder, EdgeTX layout.
    async function locate(rawRoot) {
        if (typeof rawRoot !== 'string' || rawRoot === '' || !P.isAbsolute(rawRoot)) return fail('NOT_ABSOLUTE');
        const root = normalizeRoot(platform, rawRoot);
        let st;
        try {
            st = await fs.stat(root);
        } catch {
            return fail('NOT_FOUND', { root });
        }
        if (!st.isDirectory()) return fail('NOT_DIRECTORY', { root });
        const layout = await layoutOf(root);
        let parentHasLayout = false;
        const parent = P.dirname(root);
        if (!layout.radioYml || !layout.modelsDir) {
            if (parent !== root) {
                const up = await layoutOf(parent);
                parentHasLayout = Boolean(up.radioYml && up.modelsDir);
            }
        }
        const code = classifyLayout({
            radioYml: Boolean(layout.radioYml), modelsDir: Boolean(layout.modelsDir), parentHasLayout, baseName: P.basename(root),
        });
        if (code !== 'OK') return fail(code, { root, suggestion: parentHasLayout ? parent : null });
        return { ok: true, root, ...layout };
    }

    async function readRadioYml(loc) {
        const st = await fs.stat(loc.radioYml);
        if (st.size > RADIO_YML_MAX) throw Object.assign(new Error('radio.yml too large'), { code: 'EFBIG' });
        const buf = await fs.readFile(loc.radioYml);
        return { text: buf.toString('utf8'), hash: sha256(buf) };
    }

    async function modelFiles(loc) {
        const list = await fs.readdir(loc.modelsDir, { withFileTypes: true });
        return list.filter((e) => e.isFile()).map((e) => e.name).sort();
    }

    // First bytes of a file of the card, never more than limit, whatever its size says.
    async function readStart(file, limit) {
        const fh = await fs.open(file, READ_FLAGS);
        try {
            if (!(await fh.stat()).isFile()) throw Object.assign(new Error('not a file'), { code: 'ENOENT' });
            const buffer = Buffer.alloc(limit);
            let length = 0;
            while (length < limit) {
                const { bytesRead } = await fh.read(buffer, length, limit - length, length);
                if (!bytesRead) break;
                length += bytesRead;
            }
            return buffer.subarray(0, length);
        } finally {
            await fh.close();
        }
    }

    // Runs read(loc) on the card of expectedRadioHash. radio.yml is checked afterwards: what was read is
    // only returned when the card is still the same.
    async function readFromCard(rawRoot, expectedRadioHash, read) {
        const loc = await locate(rawRoot);
        if (!loc.ok) return loc;
        try {
            const result = await read(loc);
            if (!expectedRadioHash || (await readRadioYml(loc)).hash !== expectedRadioHash) return fail('CARD_CHANGED', { root: loc.root });
            return result;
        } catch (err) {
            return fail(classifyFsError(err), { root: loc.root, message: err.message });
        }
    }

    // Model files with their names: { ok, models: [{ file, name | null }] }
    async function models(rawRoot, { expectedRadioHash } = {}) {
        return readFromCard(rawRoot, expectedRadioHash, async (loc) => {
            const files = (await modelFiles(loc)).filter(isModelFileName);
            const list = [];
            for (const file of files) {
                const head = list.length < NAMES_MAX ? await readStart(P.join(loc.modelsDir, file), NAME_BYTES).catch(() => null) : null;
                list.push({ file, name: head && modelNameFromHead(head.toString('utf8')) });
            }
            return { ok: true, root: loc.root, models: list };
        });
    }

    // One model file: { ok, file, text }
    async function readModel(rawRoot, { file, expectedRadioHash } = {}) {
        if (!isModelFileName(file)) return fail('BAD_TARGET');
        return readFromCard(rawRoot, expectedRadioHash, async (loc) => {
            if (!(await modelFiles(loc)).includes(file)) return fail('MODEL_GONE', { root: loc.root });
            const data = await readStart(P.join(loc.modelsDir, file), EDGETX_FILE_MAX + 1);
            if (data.length > EDGETX_FILE_MAX) return fail('MODEL_TOO_LARGE', { root: loc.root });
            return { ok: true, root: loc.root, file, text: data.toString('utf8') };
        });
    }

    async function ejectTarget(root) {
        const facts = { systemDrive: env.SystemDrive || 'C:' };
        try {
            const lst = await fs.lstat(root);
            facts.exists = true;
            facts.isSymlink = lst.isSymbolicLink();
            const st = await fs.stat(root);
            facts.isDirectory = st.isDirectory();
            facts.dev = st.dev;
            facts.parentDev = (await fs.stat(P.dirname(root))).dev;
            if (platform !== 'win32') facts.realPath = await fs.realpath(root);
        } catch {
            facts.exists = Boolean(facts.exists);
        }
        if (platform === 'linux') {
            try {
                facts.mounts = parseProcMounts(await fs.readFile('/proc/self/mounts', 'utf8'));
            } catch {
                facts.mounts = [];
            }
        }
        return checkEjectTarget(platform, root, facts);
    }

    async function inspect(rawRoot) {
        const loc = await locate(rawRoot);
        if (!loc.ok) return loc;
        try {
            const radio = await readRadioYml(loc);
            const target = await ejectTarget(loc.root);
            return {
                ok: true,
                root: loc.root,
                radioYml: radio.text,
                radioHash: radio.hash,
                modelFiles: await modelFiles(loc),
                ejectable: target.ok,
                ejectCode: target.ok ? null : target.code,
            };
        } catch (err) {
            return fail(classifyFsError(err), { root: loc.root, message: err.message });
        }
    }

    async function candidates() {
        let roots = [];
        try {
            if (platform === 'linux') {
                roots = candidateRoots(platform, { mounts: parseProcMounts(await fs.readFile('/proc/self/mounts', 'utf8')) });
            } else if (platform === 'darwin') {
                roots = candidateRoots(platform, { volumeNames: await fs.readdir(DARWIN_VOLUMES) });
            } else if (platform === 'win32') {
                roots = candidateRoots(platform, { systemDrive: env.SystemDrive || 'C:' });
            }
        } catch {
            roots = [];
        }
        const found = [];
        for (const root of roots) {
            const loc = await locate(root);
            if (!loc.ok) continue;
            let board = null;
            try {
                board = parseRadioYaml((await readRadioYml(loc)).text).board;
            } catch {
                continue;
            }
            found.push({ root: loc.root, board });
        }
        return found;
    }

    async function walk(dir, rel, depth, out) {
        const list = await fs.readdir(dir, { withFileTypes: true });
        for (const e of list) {
            const abs = P.join(dir, e.name);
            const r = `${rel}/${e.name}`;
            if (e.isDirectory()) {
                if (depth < WALK_DEPTH) await walk(abs, r, depth + 1, out);
            } else if (e.isFile()) {
                const st = await fs.stat(abs);
                out.push({ rel: r, abs, size: st.size });
            }
        }
    }

    // Copies RADIO/ and MODELS/ into a new folder below the backup root, reads source and copy
    // back and compares them, writes manifest.json. expectedRadioHash: radioHash of the inspect the
    // pilot confirmed (another card -> CARD_CHANGED, nothing copied).
    async function backup(rawRoot, { board, expectedRadioHash } = {}) {
        return exclusive(async () => {
            const loc = await locate(rawRoot);
            if (!loc.ok) return loc;
            let dir = null;
            try {
                const radio = await readRadioYml(loc);
                if (!expectedRadioHash || radio.hash !== expectedRadioHash) return fail('CARD_CHANGED', { root: loc.root });
                const files = [];
                for (const top of BACKUP_DIRS) {
                    const abs = top === 'RADIO' ? loc.radioDir : loc.modelsDir;
                    await walk(abs, P.basename(abs), 1, files);
                }
                const plan = planBackup(files.map((f) => ({ rel: f.rel, size: f.size })));
                if (!plan.ok) return fail(plan.code, { root: loc.root });

                dir = await freshBackupDir(fs, P, deps.getBackupRoot(), backupDirName(now(), board));
                const manifest = [];
                for (const f of files) {
                    const data = await fs.readFile(f.abs);
                    const dest = P.join(dir, ...f.rel.split('/'));
                    await fs.mkdir(P.dirname(dest), { recursive: true });
                    await fs.writeFile(dest, data, { flag: 'wx' });
                    manifest.push({ rel: f.rel, size: data.length, sha256: sha256(data) });
                }
                // Read back: the copy must equal what was read, and the card must still hold it.
                for (let i = 0; i < files.length; i++) {
                    const copy = await fs.readFile(P.join(dir, ...files[i].rel.split('/')));
                    const again = await fs.readFile(files[i].abs);
                    if (sha256(copy) !== manifest[i].sha256 || sha256(again) !== manifest[i].sha256) {
                        return fail('BACKUP_VERIFY_FAILED', { root: loc.root, dir, rel: files[i].rel });
                    }
                }
                const bytes = manifest.reduce((sum, m) => sum + m.size, 0);
                await fs.writeFile(P.join(dir, 'manifest.json'), JSON.stringify({
                    created: now().toISOString(), source: loc.root, board: board || null, radioHash: radio.hash, files: manifest,
                }, null, 2), { flag: 'wx' });
                verifiedBackups.set(dir, { root: loc.root, radioHash: radio.hash });
                return { ok: true, root: loc.root, dir, files: manifest.length, bytes };
            } catch (err) {
                return fail(classifyFsError(err), { root: loc.root, dir, message: err.message, stage: 'backup' });
            }
        });
    }

    async function exists(p) {
        try {
            await fs.lstat(p);
            return true;
        } catch {
            return false;
        }
    }

    // Folder dir/name, created when missing
    async function folderIn(dir, name) {
        const found = await entryOf(dir, name);
        if (found && !found.isDirectory()) throw new Error(`${name} is not a folder`);
        if (found) return P.join(dir, found.name);
        const made = P.join(dir, name);
        await fs.mkdir(made);
        return made;
    }

    // Ids of the bundled voices
    async function voices() {
        const folders = await fs.readdir(deps.voicesDir).catch(() => []);
        return VOICES.map(({ id }) => id).filter((id) => folders.includes(id));
    }

    // The announcements the model plays that the card does not have yet
    async function writeSounds(root, sounds, language) {
        if (!sounds.length) return;
        // Read first, and without the error's code: a problem with the bundled files is none of the card
        const files = await Promise.all(sounds.map(async ({ voice, file }) => ({ file, data: await fs.readFile(P.join(deps.voicesDir, voice, file)) })))
            .catch((err) => { throw new Error(err.message); });
        const dir = await folderIn(await folderIn(root, 'SOUNDS'), language);
        const there = new Set((await fs.readdir(dir)).map((name) => name.toLowerCase()));
        for (const { file, data } of files.filter((f) => !there.has(f.file))) {
            await writeNewFile(fs, P, { dir, name: file, nonce, data });
        }
    }

    // Writes one model: temp file in MODELS/ (exclusive create, flushed), read back, rename to the
    // free target name, read back. backupDir must be a verified backup of this card from backup().
    async function writeModel(rawRoot, { rel, text, expectedRadioHash, backupDir } = {}) {
        return exclusive(async () => {
            const name = modelTargetName(rel);
            if (!name) return fail('BAD_TARGET');
            if (typeof text !== 'string' || text.length === 0 || text.length > MODEL_MAX) return fail('BAD_CONTENT');
            const loc = await locate(rawRoot);
            if (!loc.ok) return loc;
            const proof = verifiedBackups.get(backupDir);
            if (!proof || proof.root !== loc.root || proof.radioHash !== expectedRadioHash) return fail('NO_BACKUP', { root: loc.root });

            try {
                const radio = await readRadioYml(loc);
                if (radio.hash !== expectedRadioHash) return fail('CARD_CHANGED', { root: loc.root, backupDir });
                const lower = name.toLowerCase();
                if ((await modelFiles(loc)).some((f) => f.toLowerCase() === lower)) return fail('TARGET_EXISTS', { root: loc.root, backupDir, rel });
                await writeSounds(loc.root, modelSounds(text), soundLanguage(radio.text));
                const final = await writeNewFile(fs, P, {
                    dir: loc.modelsDir, name, nonce, data: Buffer.from(text, 'utf8'), same: (buffer) => buffer.toString('utf8') === text,
                });
                verifiedBackups.delete(backupDir);
                return { ok: true, root: loc.root, rel: `MODELS/${name}`, path: final, bytes: Buffer.byteLength(text, 'utf8'), backupDir };
            } catch (err) {
                return fail(writeFailCode(err), { root: loc.root, backupDir, rel, message: err.message, stage: 'write' });
            }
        });
    }

    async function firstExisting(paths) {
        for (const p of paths) {
            if (await exists(p)) return p;
        }
        return null;
    }

    async function eject(rawRoot) {
        return exclusive(async () => {
            if (typeof rawRoot !== 'string' || rawRoot === '' || !P.isAbsolute(rawRoot)) return fail('NOT_ABSOLUTE');
            const root = platform === 'win32' ? rawRoot : normalizeRoot(platform, rawRoot);
            const target = await ejectTarget(root);
            if (!target.ok) return fail(target.code, { root });
            const tools = { systemRoot: env.SYSTEMROOT || env.SystemRoot };
            if (platform === 'linux') {
                tools.udisksctl = await firstExisting(UDISKSCTL_PATHS);
                if (!tools.udisksctl) return fail('NO_UDISKSCTL', { root });
                try {
                    const dev = P.basename(await fs.realpath(target.device));
                    const sys = await fs.realpath(`/sys/class/block/${dev}`);
                    tools.wholeDisk = linuxWholeDisk(sys, await exists(P.join(sys, 'partition')));
                    target.device = `/dev/${dev}`;
                } catch {
                    tools.wholeDisk = null;
                }
            }
            const loc = await locate(root);
            const marker = loc.ok ? loc.radioYml : null;
            let poweredOff = null;
            for (const step of ejectSteps(target, tools)) {
                const res = await deps.run(step.file, step.args, { timeout: 60000, env: step.env });
                if (res.error) {
                    if (step.required) {
                        const code = res.error.code === 'ENOENT' ? 'NO_TOOL' : 'EJECT_FAILED';
                        return fail(code, { root, message: String(res.stderr || res.error.message || '').trim() });
                    }
                    poweredOff = false;
                } else if (!step.required) {
                    poweredOff = true;
                }
            }
            // Confirm: radio.yml (or the root itself) is gone. Windows ejects asynchronously.
            const probe = marker || root;
            let gone = false;
            for (let i = 0; i <= ejectPolls; i++) {
                if (!(await exists(probe))) {
                    gone = true;
                    break;
                }
                if (i < ejectPolls) await sleep(ejectPollMs);
            }
            return gone ? { ok: true, root, poweredOff } : fail('EJECT_UNCONFIRMED', { root });
        });
    }

    return { inspect, candidates, voices, models, readModel, backup, writeModel, eject };
}
