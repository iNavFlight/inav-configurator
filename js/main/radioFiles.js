'use strict';

// File steps shared by radioSd.js and ethosStorage.js. No failure may leave a half file under a model name.

import { createHash } from 'node:crypto';
import { tempModelName, classifyFsError } from './radioSdPlatform.js';

export function sha256(data) {
    return createHash('sha256').update(data).digest('hex');
}

export function fail(code, extra = {}) {
    return { ok: false, code, ...extra };
}

// A call while another runs gets BUSY, so a double click writes once
export function createExclusive() {
    let busy = false;
    return async function exclusive(fn) {
        if (busy) return fail('BUSY');
        busy = true;
        try {
            return await fn();
        } finally {
            busy = false;
        }
    };
}

export async function freshBackupDir(fs, P, base, name) {
    await fs.mkdir(base, { recursive: true });
    for (let k = 1; k < 100; k++) {
        const dir = P.join(base, k === 1 ? name : `${name}-${k}`);
        try {
            await fs.mkdir(dir);
            return dir;
        } catch (err) {
            if (err.code !== 'EEXIST') throw err;
        }
    }
    throw Object.assign(new Error('no free backup folder name'), { code: 'EEXIST' });
}

// FAT ignores the case of a name
export async function entryOf(fs, dir, name) {
    const list = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    return list.find((e) => e.name.toLowerCase() === name.toLowerCase()) || null;
}

// Reads both sides back. differs: the copy does not equal what was read, or the radio no longer holds it; no manifest then.
export async function copyVerified(fs, P, { dir, files, read, about }) {
    const manifest = [];
    for (const f of files) {
        const data = await read(f.abs);
        const dest = P.join(dir, ...f.rel.split('/'));
        await fs.mkdir(P.dirname(dest), { recursive: true });
        await fs.writeFile(dest, data, { flag: 'wx' });
        manifest.push({ rel: f.rel, size: data.length, sha256: sha256(data) });
    }
    for (let i = 0; i < files.length; i++) {
        const copy = await fs.readFile(P.join(dir, ...files[i].rel.split('/')));
        const again = await read(files[i].abs);
        if (sha256(copy) !== manifest[i].sha256 || sha256(again) !== manifest[i].sha256) return { differs: files[i].rel };
    }
    await fs.writeFile(P.join(dir, 'manifest.json'), JSON.stringify({ ...about(), files: manifest }, null, 2), { flag: 'wx' });
    return { files: manifest.length, bytes: manifest.reduce((sum, m) => sum + m.size, 0) };
}

export async function exists(fs, p) {
    try {
        await fs.lstat(p);
        return true;
    } catch {
        return false;
    }
}

// Writes a temp file, reads it back, renames it only while name is still free and reads it back again. On any failure the
// file this call created is removed. EVERIFY: read back differs, ETARGET: name taken meanwhile.
export async function writeNewFile(fs, P, { dir, name, data, nonce, same = (buffer) => buffer.equals(data) }) {
    let temp = null;
    let renamed = false;
    const final = P.join(dir, name);
    try {
        const tempPath = P.join(dir, tempModelName(nonce()));
        const fh = await fs.open(tempPath, 'wx');
        temp = tempPath; // only a file this call created is ever removed again
        try {
            await fh.writeFile(data);
            await fh.sync();
        } finally {
            await fh.close();
        }
        if (!same(await fs.readFile(temp))) {
            throw Object.assign(new Error('temporary file differs after writing'), { code: 'EVERIFY' });
        }
        if (await exists(fs, final)) {
            throw Object.assign(new Error('target appeared while writing'), { code: 'ETARGET' });
        }
        await fs.rename(temp, final);
        renamed = true;
        if (!same(await fs.readFile(final))) {
            throw Object.assign(new Error('model file differs after writing'), { code: 'EVERIFY' });
        }
        return final;
    } catch (err) {
        // Back to the temp name first: removing it may fail
        if (renamed) {
            await fs.rename(final, temp).catch(() => {});
        }
        if (temp) {
            await fs.unlink(temp).catch(() => {});
        }
        throw err;
    }
}

export function writeFailCode(err) {
    return { EVERIFY: 'WRITE_VERIFY_FAILED', ETARGET: 'TARGET_EXISTS' }[err && err.code] || classifyFsError(err);
}

// The bundled announcements, read before anything is written. The error goes without its code: a problem with the bundled
// files is none of the radio's.
export async function readSounds(fs, P, voicesDir, sounds) {
    return Promise.all(sounds.map(async ({ voice, file }) => ({ file, data: await fs.readFile(P.join(voicesDir, voice, file)) })))
        .catch((err) => { throw new Error(err.message); });
}

export async function writeMissing(fs, P, { dir, files, nonce }) {
    const there = new Set((await fs.readdir(dir)).map((name) => name.toLowerCase()));
    for (const { file, data } of files.filter((f) => !there.has(f.file))) {
        await writeNewFile(fs, P, { dir, name: file, nonce, data });
    }
}
