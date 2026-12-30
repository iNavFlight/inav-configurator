'use strict';

// Main-process side of an Ethos radio's storage in USB storage mode (Modes & Radio Wizard, Ethos rows): look at the
// folder the pilot chose, then back up its model files and write one model file in one step. Narrow on purpose, like
// radioSd.js:
//   - an Ethos drive is a folder with radio.bin and models/ (any case) in its root, as the Ethos simulator lays out its
//     storage (writeDefaultSettingsAndModel()); an EdgeTX card (RADIO/radio.yml, MODELS/) has no radio.bin there
//   - reads only the listing of <folder>/models and its model files, and <folder>/radio.bin
//   - writes models on the radio only as models/modelNN.bin, never over an existing file, only right after a verified backup of
//     the same folder in the same operation, and only bytes a checked simulator run produced (the caller hands them
//     over once the backup is done)
//   - before that model, the announcements it plays go from the bundled voices to every voice folder of the drive
//     (audio/<language>/<voice>/ with system/ in it; which one the radio plays from stands in radio.bin only), never
//     over an existing file
//   - writes elsewhere only below the backup folder (userData/inav-backups)
// The folder is identified by the names, sizes and hashes of its model files and radio.bin: a different or changed
// folder between the pilot's confirmation and the write is refused (CHANGED).
// One operation at a time (BUSY). File system and clock are injected, so tests run it against a temp folder.

import { randomBytes } from 'node:crypto';
import { pathFor, normalizeRoot, backupDirName, classifyFsError } from './radioSdPlatform.js';
import { sha256, fail, createExclusive, freshBackupDir, writeNewFile, writeFailCode, readSounds, writeMissing } from './radioFiles.js';

const MODEL_FILE = /^model\d{2}\.bin$/i;
const FILE_MAX = 1024 * 1024;
const FILES_MAX = 500;

// deps: fs (node:fs/promises), platform, getBackupRoot: () => folder, voicesDir: folder of the bundled voices
//       (js/radioSetup/voices.js), now: () => Date, nonce: () => string
export function createEthosStorage(deps) {
    const { fs, platform } = deps;
    const P = pathFor(platform);
    const now = deps.now || (() => new Date());
    const nonce = deps.nonce || (() => randomBytes(6).toString('hex'));
    const exclusive = createExclusive();

    async function entryOf(dir, name) {
        const list = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
        return list.find((e) => e.name.toLowerCase() === name) || null;
    }

    // { ok, root, modelsDir, modelsName, radioBin } or { ok: false, code }
    async function locate(rawRoot) {
        if (typeof rawRoot !== 'string' || rawRoot === '' || !P.isAbsolute(rawRoot)) return fail('NOT_ABSOLUTE');
        const root = normalizeRoot(platform, rawRoot);
        try {
            if (!(await fs.stat(root)).isDirectory()) return fail('NOT_DIRECTORY', { root });
        } catch {
            return fail('NOT_FOUND', { root });
        }
        const radio = await entryOf(root, 'radio.bin');
        if (!radio || !radio.isFile()) return fail('NO_RADIO_BIN', { root });
        const models = await entryOf(root, 'models');
        if (!models || !models.isDirectory()) return fail('NO_MODELS_DIR', { root });
        return { ok: true, root, modelsDir: P.join(root, models.name), modelsName: models.name, radioBin: P.join(root, radio.name) };
    }

    // Files of the folder that the backup takes and the identity covers: [{ rel, abs, name }]
    async function filesOf(loc) {
        const list = await fs.readdir(loc.modelsDir, { withFileTypes: true });
        const models = list.filter((e) => e.isFile() && MODEL_FILE.test(e.name)).map((e) => e.name).sort();
        if (models.length > FILES_MAX) throw Object.assign(new Error('too many files'), { code: 'ETOOMANY' });
        const out = models.map((name) => ({ rel: `models/${name}`, abs: P.join(loc.modelsDir, name), name }));
        out.push({ rel: 'radio.bin', abs: loc.radioBin, name: P.basename(loc.radioBin) });
        return out;
    }

    async function readSmall(file) {
        const st = await fs.lstat(file);
        if (!st.isFile() || st.size > FILE_MAX) throw Object.assign(new Error('not a model file'), { code: 'EBADFILE' });
        return fs.readFile(file);
    }

    async function identityOf(loc) {
        const files = await filesOf(loc);
        const parts = [];
        for (const f of files) parts.push(`${f.rel}:${sha256(await readSmall(f.abs))}`);
        return { files, identity: sha256(parts.join('\n')) };
    }

    // { ok, root, modelsName (the folder's name as it is on the drive), models: [names of modelNN.bin], identity }
    async function inspect(rawRoot) {
        const loc = await locate(rawRoot);
        if (!loc.ok) return loc;
        try {
            const { files, identity } = await identityOf(loc);
            return {
                ok: true, root: loc.root, modelsName: loc.modelsName,
                models: files.filter((f) => f.rel.startsWith('models/')).map((f) => f.name), identity,
            };
        } catch (err) {
            return fail(err.code === 'ETOOMANY' ? 'TOO_MANY_FILES' : classifyFsError(err), { root: loc.root, message: err.message });
        }
    }

    // Copies the model files and radio.bin into a new backup folder, reads both sides back, writes manifest.json:
    // { ok, dir, files, bytes } or a failure (nothing usable as a backup then)
    async function backupOf(loc, files, identity, target) {
        let dir = null;
        try {
            dir = await freshBackupDir(fs, P, deps.getBackupRoot(), backupDirName(now(), `ethos-${target}`));
            const manifest = [];
            for (const f of files) {
                const data = await readSmall(f.abs);
                const dest = P.join(dir, ...f.rel.split('/'));
                await fs.mkdir(P.dirname(dest), { recursive: true });
                await fs.writeFile(dest, data, { flag: 'wx' });
                manifest.push({ rel: f.rel, size: data.length, sha256: sha256(data) });
            }
            for (let i = 0; i < files.length; i++) {
                const copy = await fs.readFile(P.join(dir, ...files[i].rel.split('/')));
                const again = await readSmall(files[i].abs);
                if (sha256(copy) !== manifest[i].sha256 || sha256(again) !== manifest[i].sha256) {
                    return fail('BACKUP_VERIFY_FAILED', { root: loc.root, dir, rel: files[i].rel, stage: 'backup' });
                }
            }
            await fs.writeFile(P.join(dir, 'manifest.json'), JSON.stringify({
                created: now().toISOString(), source: loc.root, target, identity, files: manifest,
            }, null, 2), { flag: 'wx' });
            return { ok: true, dir, files: manifest.length, bytes: manifest.reduce((sum, m) => sum + m.size, 0) };
        } catch (err) {
            return fail(classifyFsError(err), { root: loc.root, dir, message: err.message, stage: 'backup' });
        }
    }

    const subfolders = async (dir) => (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => P.join(dir, e.name));
    const subfolder = async (dir, name) => (await subfolders(dir)).find((sub) => P.basename(sub).toLowerCase() === name);

    // Voice folders of the drive: audio/<language>/<voice>/ with system/ in it
    async function voiceFolders(root) {
        const audio = await subfolder(root, 'audio');
        const out = [];
        for (const language of audio ? await subfolders(audio) : []) {
            for (const voice of await subfolders(language)) {
                if (await subfolder(voice, 'system')) out.push(voice);
            }
        }
        return out;
    }

    // The announcements [{ voice, file }] into every voice folder that does not have them; the number of those folders
    async function writeSounds(root, sounds) {
        if (!sounds.length) return 0;
        const files = await readSounds(fs, P, deps.voicesDir, sounds);
        const folders = await voiceFolders(root);
        for (const dir of folders) await writeMissing(fs, P, { dir, files, nonce });
        return folders.length;
    }

    // Backup and write in one operation:
    //   expectedIdentity: identity of the inspect the pilot confirmed; target: Ethos target (names the backup folder);
    //   file: the free modelNN.bin; takeModel: () => { bytes, sounds } of the checked model, or null when there is none
    //   (asked only after the backup is verified, so a checked file is used up only by a write that can happen)
    // Order: folder still the confirmed one -> backup, verified -> model file taken -> folder still unchanged and the
    // name still free -> announcements -> temp file in models/ (exclusive create, flushed), read back, renamed to the free
    // name, read back.
    // { ok, root, path, file, bytes, backupDir, backupFiles, silent } or { ok: false, code, stage, backupDir? }
    // silent: folder of the bundled announcements when the model has some, but the drive no voice folder for them; else null
    async function backupAndWrite(rawRoot, { target, file, expectedIdentity, takeModel } = {}) {
        return exclusive(async () => {
            if (typeof file !== 'string' || !/^model\d{2}\.bin$/.test(file)) return fail('BAD_TARGET');
            if (typeof target !== 'string' || !/^[A-Z0-9]+$/.test(target) || typeof takeModel !== 'function') return fail('BAD_TARGET');
            const loc = await locate(rawRoot);
            if (!loc.ok) return loc;
            let before;
            try {
                before = await identityOf(loc);
            } catch (err) {
                return fail(err.code === 'ETOOMANY' ? 'TOO_MANY_FILES' : classifyFsError(err), { root: loc.root, message: err.message, stage: 'backup' });
            }
            if (!expectedIdentity || before.identity !== expectedIdentity) return fail('CHANGED', { root: loc.root, stage: 'backup' });
            const backup = await backupOf(loc, before.files, before.identity, target);
            if (!backup.ok) return backup;
            const backupDir = backup.dir;
            const { bytes = null, sounds = [] } = takeModel() || {};
            if (!bytes || !bytes.length || bytes.length > FILE_MAX) return fail('NOT_CHECKED', { root: loc.root, backupDir, stage: 'write' });
            const data = Buffer.from(bytes);
            try {
                if ((await identityOf(loc)).identity !== expectedIdentity) return fail('CHANGED', { root: loc.root, backupDir, stage: 'write' });
                const taken = (await fs.readdir(loc.modelsDir)).some((name) => name.toLowerCase() === file.toLowerCase());
                if (taken) return fail('TARGET_EXISTS', { root: loc.root, backupDir, file, stage: 'write' });
                const folders = await writeSounds(loc.root, sounds);
                const final = await writeNewFile(fs, P, { dir: loc.modelsDir, name: file, data, nonce });
                return { ok: true, root: loc.root, path: final, file, bytes: data.length, backupDir, backupFiles: backup.files, silent: sounds.length && !folders ? P.join(deps.voicesDir, sounds[0].voice) : null };
            } catch (err) {
                return fail(writeFailCode(err), { root: loc.root, backupDir, file, message: err.message, stage: 'write' });
            }
        });
    }

    return { inspect, backupAndWrite };
}
