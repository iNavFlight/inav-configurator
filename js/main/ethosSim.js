'use strict';

// Main-process side of the Ethos WebSimulator (Modes & Radio Wizard, Ethos rows): download and cache one simulator per
// Ethos target, run it in a separate short-lived process to turn the wizard's model into the radio's model file, judge
// that run, and keep the model file only when it passed. FrSky's simulator documentation:
// https://raw.githubusercontent.com/FrSkyRC/ethos-tools/main/simulation/wasm_simulator.md
//
// Download (download()): only the fixed address of js/radioSetup/ethosBoards.js ethosAssetUrl() for the pinned release,
// at most the pinned size, SHA-256 equal to the table's, else nothing is kept. Unzipped in memory (jszip): exactly the
// two files <TARGET>_<REGION>.js and .wasm, both with the SHA-256 of the table as well; written to a fresh folder below
// cacheRoot and renamed into place. Before every run both files are hashed again against the table.
// Run (makeModel()): js/main/ethosSimChild.js in a child process of its own (fork) with a minimal environment and the
// Node permission model: reads only of the simulator's folder and the child script, no file writes, no child
// processes; worker threads allowed (the firmware's pthreads). The permission model does not cover the network: the
// child refuses network modules and APIs itself (installGuard()). The simulator works in its in-memory file system
// only; the model file comes back as bytes over IPC. The child is killed (SIGKILL) as soon as the answer is in or after
// timeoutMs, whichever comes first.
// Model and sweep: the renderer sends the model (ethosModel() patch and channels); it is taken only when it is
// exactly the one of its channels on this target (ethosModelMatches()), and the sweep plan is made here from the channels
// and the target's source table (ethosSweepPlan()). Judging: js/radioSetup/ethosModel.js ethosCheckRun(). The last model
// file that passed is kept under a token; the radio write (writeCheckedModel(), js/main/ethosStorage.js) takes it only
// through that token, once, and only after the backup.

import { randomBytes } from 'node:crypto';
import { sha256, fail, createExclusive } from './radioFiles.js';
import { ethosBoard, ethosAssetUrl, ethosSimulatorFiles, ETHOS_RELEASE } from '../radioSetup/ethosBoards.js';
import { ethosCheckRun, ethosSweepPlan, ethosModelMatches, ethosSounds } from '../radioSetup/ethosModel.js';

export const ETHOS_SIM_TIMEOUT_MS = 60000;
// A preset has more steps than that is made for: more time for each beyond
const LONG_SWEEP = { steps: 100, stepMs: 500 };

// deps:
//   fs:          node:fs/promises
//   path:        node:path (of the platform)
//   cacheRoot:   () => absolute folder for the simulators (userData/ethos-simulator)
//   fetch:       (url) => Promise<Response> (Electron net.fetch)
//   JSZip:       the jszip class
//   fork:        node:child_process fork
//   execPath:    executable of the child (process.execPath; Electron runs it as Node through ELECTRON_RUN_AS_NODE)
//   childScript: absolute path of ethosSimChild.js as built
//   env:         environment of the main process; the child gets only SystemRoot from it (Windows)
//   platform:    process.platform
//   permission:  start the child with the Node permission model (default true)
//   timeoutMs, nonce
//   table:       { board, url, files } lookups of a target, default those of ethosBoards.js (tests give their own)
export function createEthosSim(deps) {
    const { fs, path } = deps;
    const table = deps.table || { board: ethosBoard, url: ethosAssetUrl, files: ethosSimulatorFiles };
    const timeoutMs = deps.timeoutMs || ETHOS_SIM_TIMEOUT_MS;
    const nonce = deps.nonce || (() => randomBytes(8).toString('hex'));
    const permission = deps.permission !== false;
    const platform = deps.platform || process.platform;
    // The last model file that passed: { token, bin, file, target } or null
    let verified = null;
    const exclusive = createExclusive();

    const folderOf = (files) => path.join(deps.cacheRoot(), ETHOS_RELEASE, files.folder);

    // The cached simulator of a target, hashed again: { ok, dir, glue } or { ok: false, code }
    async function verifyCache(target) {
        const board = table.board(target);
        const files = table.files(target);
        if (!board || !board.sources) return fail('UNKNOWN_TARGET');
        const dir = folderOf(files);
        try {
            const glue = await fs.readFile(path.join(dir, files.glue));
            if (sha256(glue) !== board.glueSha256) return fail('CACHE_DAMAGED');
            const wasm = await fs.readFile(path.join(dir, files.wasm));
            if (sha256(wasm) !== board.wasmSha256) return fail('CACHE_DAMAGED');
            return { ok: true, dir, glue: path.join(dir, files.glue) };
        } catch (err) {
            return fail(err && err.code === 'ENOENT' ? 'NOT_CACHED' : 'CACHE_DAMAGED');
        }
    }

    // What the tab tells before a download: { ok, target, url, bytes, cached }
    async function status(target) {
        const board = table.board(target);
        if (!board || !board.sources) return fail('UNKNOWN_TARGET');
        const cache = await verifyCache(target);
        return { ok: true, target, url: table.url(target), bytes: board.zipBytes, release: ETHOS_RELEASE, cached: cache.ok };
    }

    // Body of a response, refused beyond max bytes
    async function readLimited(response, max) {
        const declared = Number(response.headers && response.headers.get ? response.headers.get('content-length') : NaN);
        if (Number.isFinite(declared) && declared > max) throw Object.assign(new Error('too large'), { code: 'TOO_LARGE' });
        const reader = response.body.getReader();
        const chunks = [];
        let length = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > max) {
                await reader.cancel().catch(() => {});
                throw Object.assign(new Error('too large'), { code: 'TOO_LARGE' });
            }
            chunks.push(Buffer.from(value));
        }
        return Buffer.concat(chunks, length);
    }

    async function download(target) {
        return exclusive(async () => {
            const board = table.board(target);
            const files = table.files(target);
            if (!board || !board.sources) return fail('UNKNOWN_TARGET');
            const url = table.url(target);
            let zip;
            try {
                const response = await deps.fetch(url);
                if (!response.ok) return fail('HTTP', { status: response.status });
                zip = await readLimited(response, board.zipBytes);
            } catch (err) {
                return fail(err && err.code === 'TOO_LARGE' ? 'TOO_LARGE' : 'NETWORK', { message: String(err && err.message) });
            }
            if (zip.length !== board.zipBytes || sha256(zip) !== board.zipSha256) return fail('HASH_MISMATCH');
            let glue;
            let wasm;
            try {
                const archive = await deps.JSZip.loadAsync(zip);
                const names = Object.keys(archive.files);
                if (names.length !== 2 || !names.includes(files.glue) || !names.includes(files.wasm)) return fail('BAD_ARCHIVE');
                glue = await archive.file(files.glue).async('nodebuffer');
                wasm = await archive.file(files.wasm).async('nodebuffer');
            } catch {
                return fail('BAD_ARCHIVE');
            }
            if (sha256(glue) !== board.glueSha256 || sha256(wasm) !== board.wasmSha256) return fail('BAD_ARCHIVE');
            const final = folderOf(files);
            const temp = path.join(path.dirname(final), `.download-${nonce()}`);
            try {
                await fs.mkdir(temp, { recursive: true });
                await fs.writeFile(path.join(temp, files.glue), glue, { flag: 'wx' });
                await fs.writeFile(path.join(temp, files.wasm), wasm, { flag: 'wx' });
                // A damaged or older folder of the same target is replaced (it only ever holds this cache)
                await fs.rm(final, { recursive: true, force: true });
                await fs.rename(temp, final);
            } catch (err) {
                await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
                return fail('CACHE_WRITE', { message: String(err && err.message) });
            }
            const check = await verifyCache(target);
            return check.ok ? { ok: true, target, dir: final } : check;
        });
    }

    // One run of the child: resolves with its answer or { type: 'error', message }
    function runChild(cache, request) {
        return new Promise((resolve) => {
            // Nothing of the main process's environment but what Windows needs to start a process
            const env = { ELECTRON_RUN_AS_NODE: '1', INAV_ETHOS_SIM_CHILD: '1' };
            const systemRoot = deps.env && (deps.env.SystemRoot || deps.env.SYSTEMROOT);
            if (platform === 'win32' && systemRoot) env.SystemRoot = systemRoot;
            const execArgv = permission
                ? ['--permission', `--allow-fs-read=${cache.dir}`, `--allow-fs-read=${deps.childScript}`, '--allow-worker']
                : [];
            let child;
            try {
                child = deps.fork(deps.childScript, [], {
                    execPath: deps.execPath, execArgv, env, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
                });
            } catch (err) {
                resolve({ type: 'error', message: String(err && err.message) });
                return;
            }
            let done = false;
            const finish = (answer) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                try {
                    child.kill('SIGKILL');
                } catch {
                    // already gone
                }
                resolve(answer);
            };
            const timer = setTimeout(() => finish({ type: 'error', message: 'timeout', timeout: true }), timeoutMs + LONG_SWEEP.stepMs * Math.max(0, request.steps.length - LONG_SWEEP.steps));
            child.on('message', (message) => {
                if (message && message.type === 'ready') {
                    child.send({ type: 'run', ...request, glue: cache.glue });
                    return;
                }
                finish(message && typeof message === 'object' ? message : { type: 'error', message: 'bad answer' });
            });
            child.on('error', (err) => finish({ type: 'error', message: String(err && err.message) }));
            child.on('exit', (code, signal) => finish({ type: 'error', message: `simulator ended (${code === null ? signal : code})` }));
        });
    }

    // Makes, checks and keeps the model file:
    //   target: ETHOS_BOARDS key; file: modelNN.bin (model01..model99); patch: ethosModel().patch;
    //   channels: ethosModel().channels; ranges: the FC ranges of the model (view.ranges)
    // { ok, token, bytes, target, file, steps } or { ok: false, code, problems?, message? }
    async function makeModel({ target, file, patch, channels, ranges } = {}) {
        return exclusive(async () => {
            const board = table.board(target);
            if (!board || !board.sources) return fail('UNKNOWN_TARGET');
            if (typeof file !== 'string' || !/^model\d{2}\.bin$/.test(file) || file === 'model00.bin') return fail('BAD_TARGET');
            if (!ethosModelMatches({ patch, channels, sources: board.sources }) || !Array.isArray(ranges)) return fail('BAD_MODEL');
            const steps = ethosSweepPlan(channels, board.sources);
            const cache = await verifyCache(target);
            if (!cache.ok) return cache;
            verified = null;
            const answer = await runChild(cache, {
                board: target, file, patch: { name: patch.name, mixes: patch.mixes, ...(patch.logicSwitches ? { logicSwitches: patch.logicSwitches } : {}), ...(patch.vars ? { vars: patch.vars } : {}), ...(patch.functions ? { functions: patch.functions } : {}) },
                steps: steps.map((s) => ({ switches: s.switches, analogs: s.analogs, ...(s.taps ? { taps: s.taps } : {}), ...(s.trims ? { trims: s.trims } : {}), ...(s.wait ? { wait: s.wait } : {}) })),
            });
            if (!answer || answer.type !== 'result') {
                return fail(answer && answer.timeout ? 'TIMEOUT' : 'SIMULATOR', { message: answer && answer.message });
            }
            const judged = ethosCheckRun({ run: answer, steps, channels, ranges });
            if (!judged.ok) return fail('CHECK_FAILED', { problems: judged.problems });
            const bin = Buffer.from(answer.bin);
            const token = nonce();
            verified = { token, bin, file, target, sounds: ethosSounds(patch) };
            return { ok: true, token, bytes: bin.length, target, file, steps: steps.length, sha256: sha256(bin) };
        });
    }

    // Whether token names the kept model file for file and target (nothing used up)
    function hasVerified(token, file, target) {
        return Boolean(verified && typeof token === 'string' && verified.token === token && verified.file === file && verified.target === target);
    }

    // The kept model file of token, once: { bytes, sounds: the announcements it plays (ethosSounds()) }, or null
    function takeVerified(token, file, target) {
        if (!hasVerified(token, file, target)) return null;
        const { bin, sounds } = verified;
        verified = null;
        return { bytes: bin, sounds };
    }

    return { status, download, makeModel, hasVerified, takeVerified };
}

// The write the renderer asks for (ipc ethosRadioWrite), one operation of js/main/ethosStorage.js backupAndWrite():
// only for the model file a checked run kept under token, for the same file and target; the token is used up only once
// the backup is verified. Anything else: NOT_CHECKED, nothing backed up or written.
//   options: { token, target, file, expectedIdentity }
export function writeCheckedModel(sim, storage, root, options) {
    const { token, target, file, expectedIdentity } = options || {};
    if (!sim.hasVerified(token, file, target)) {
        return { ok: false, code: 'NOT_CHECKED', stage: 'backup' };
    }
    return storage.backupAndWrite(root, { target, file, expectedIdentity, takeModel: () => sim.takeVerified(token, file, target) });
}
