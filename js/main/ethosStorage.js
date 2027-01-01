'use strict';

// The storage of an Ethos radio in USB storage mode: a folder with radio.bin and models/ in its root.
//   - a model file is only written as models/modelNN.bin, never over an existing one, only right after a verified backup of
//     the same folder, and only with bytes a checked simulator run produced
//   - the announcements it plays go to every voice folder of the drive: which one the radio plays from stands in radio.bin
//     only
//   - a folder that changed between the pilot's confirmation and the write is refused (CHANGED)

import { randomBytes } from 'node:crypto';
import { pathFor, normalizeRoot, backupDirName, classifyFsError } from './radioSdPlatform.js';
import { sha256, fail, createExclusive, freshBackupDir, copyVerified, entryOf, writeNewFile, writeFailCode, readSounds, writeMissing } from './radioFiles.js';

const MODEL_FILE = /^model\d{2}\.bin$/i;
const FILE_MAX = 1024 * 1024;
const FILES_MAX = 500;

export function createEthosStorage(deps) {
    const { fs, platform } = deps;
    const P = pathFor(platform);
    const now = deps.now || (() => new Date());
    const nonce = deps.nonce || (() => randomBytes(6).toString('hex'));
    const exclusive = createExclusive();

    async function locate(rawRoot) {
        if (typeof rawRoot !== 'string' || rawRoot === '' || !P.isAbsolute(rawRoot)) return fail('NOT_ABSOLUTE');
        const root = normalizeRoot(platform, rawRoot);
        try {
            if (!(await fs.stat(root)).isDirectory()) return fail('NOT_DIRECTORY', { root });
        } catch {
            return fail('NOT_FOUND', { root });
        }
        const radio = await entryOf(fs, root, 'radio.bin');
        if (!radio || !radio.isFile()) return fail('NO_RADIO_BIN', { root });
        const models = await entryOf(fs, root, 'models');
        if (!models || !models.isDirectory()) return fail('NO_MODELS_DIR', { root });
        return { ok: true, root, modelsDir: P.join(root, models.name), modelsName: models.name, radioBin: P.join(root, radio.name) };
    }

    // The files the backup takes and the identity covers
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

    async function backupOf(loc, files, identity, target) {
        let dir = null;
        try {
            dir = await freshBackupDir(fs, P, deps.getBackupRoot(), backupDirName(now(), `ethos-${target}`));
            const copied = await copyVerified(fs, P, {
                dir, files, read: readSmall, about: () => ({ created: now().toISOString(), source: loc.root, target, identity }),
            });
            if (copied.differs) return fail('BACKUP_VERIFY_FAILED', { root: loc.root, dir, rel: copied.differs, stage: 'backup' });
            return { ok: true, dir, ...copied };
        } catch (err) {
            return fail(classifyFsError(err), { root: loc.root, dir, message: err.message, stage: 'backup' });
        }
    }

    const subfolders = async (dir) => (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => P.join(dir, e.name));
    const subfolder = async (dir, name) => (await subfolders(dir)).find((sub) => P.basename(sub).toLowerCase() === name);

    // audio/<language>/<voice>/ with system/ in it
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

    async function writeSounds(root, sounds) {
        if (!sounds.length) return 0;
        const files = await readSounds(fs, P, deps.voicesDir, sounds);
        const folders = await voiceFolders(root);
        for (const dir of folders) await writeMissing(fs, P, { dir, files, nonce });
        return folders.length;
    }

    // expectedIdentity: of the inspect the pilot confirmed. takeModel() is asked only after the backup is verified, so a
    // checked file is used up only by a write that can happen. silent: the model has announcements, but the drive no voice
    // folder for them.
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
