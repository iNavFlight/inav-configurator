#!/usr/bin/env node
/**
 * Ethos, main process: the simulator's download, cache and run (js/main/ethosSim.js), the write gate
 * (writeCheckedModel()), the radio's drive (js/main/ethosStorage.js) and the guard of the simulator's process
 * (js/main/ethosSimChild.js installGuard()). The simulator itself is stood in for by a fake child process; a synthetic
 * zip with its own hashes stands in for FrSky's asset. Every case that must not write checks that nothing was written.
 *
 * Integration with the real simulator: only when INAV_ETHOS_SIM_ZIP names the X20S-FCC-WebSimulator.zip of the pinned
 * release (its hash is checked as in the app); it runs the simulator, so run it in a sandbox without network.
 * INAV_ETHOS_SIM_CHILD_SCRIPT may name the bundled child script to run instead of the source.
 */

import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as realFs from 'node:fs/promises';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { execFileSync, fork as realFork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { createEthosSim, writeCheckedModel } from '../js/main/ethosSim.js';
import { createEthosStorage } from '../js/main/ethosStorage.js';
import { ETHOS_BOARDS, TEMPLATES, PRESETS, registerRowTemplates, unregisterRowTemplates, ethosModel, ethosMixes } from '../js/radioSetup/index.js';
import { BOX } from '../js/radioSetup/modes.js';
import { assignmentModel, presetModel } from '../js/radioWizardKnobs.js';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const CHILD = fileURLToPath(new URL('../js/main/ethosSimChild.js', import.meta.url));
const URL_T1 = 'https://example.invalid/releases/T1-FCC-WebSimulator.zip';
const FILES = { folder: 'T1', glue: 'T1_FCC.js', wasm: 'T1_FCC.wasm' };

let base;
beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'ethos-main-')); });
afterEach(() => {
    unregisterRowTemplates();
    rmSync(base, { recursive: true, force: true });   // the test's own temp folder
});

async function zipOf(entries) {
    const zip = new JSZip();
    Object.entries(entries).forEach(([name, data]) => zip.file(name, data));
    return zip.generateAsync({ type: 'nodebuffer' });
}

// A target T1 pinned to the given zip (and its glue), with the X20S source table
function tableFor(zip, glue = 'glue code', wasm = 'wasm') {
    const board = {
        row: 'x20', region: 'FCC', zipBytes: zip.length, zipSha256: sha(zip), glueSha256: sha(Buffer.from(glue)), wasmSha256: sha(Buffer.from(wasm)),
        sources: ETHOS_BOARDS.X20S.sources,
    };
    return { board: (n) => (n === 'T1' ? board : null), url: (n) => (n === 'T1' ? URL_T1 : null), files: (n) => (n === 'T1' ? FILES : null) };
}

const served = (buf, { status = 200, length = buf.length } = {}) => async () => new Response(buf, { status, headers: { 'content-length': String(length) } });

// A fake child process: says ready, then answers the run with answer(request) (undefined = never)
function fakeFork(answer, seen) {
    return (script, args, options) => {
        const child = new EventEmitter();
        child.killed = [];
        child.kill = (signal) => { child.killed.push(signal); };
        child.send = (message) => {
            seen.requests.push(message);
            const reply = answer(message);
            if (reply !== undefined) setImmediate(() => child.emit('message', reply));
        };
        seen.forks.push({ script, args, options, child });
        setImmediate(() => child.emit('message', { type: 'ready' }));
        return child;
    };
}

function sim({ zip, glue, wasm, fetch, answer = () => undefined, timeoutMs = 2000, permission = true, platform = 'linux', nonces = ['d1', 'n1', 'n2', 'n3'] } = {}) {
    const seen = { fetched: [], forks: [], requests: [] };
    const tokens = [...nonces];
    const instance = createEthosSim({
        fs: realFs, path, cacheRoot: () => path.join(base, 'cache'), JSZip, execPath: process.execPath, childScript: CHILD,
        env: { PATH: '/usr/bin', NODE_OPTIONS: '--inspect', HOME: '/home/pilot', SystemRoot: 'C:\\Windows' }, platform, timeoutMs, permission,
        table: tableFor(zip, glue, wasm), fetch: async (url) => { seen.fetched.push(url); return fetch(url); }, fork: fakeFork(answer, seen),
        nonce: () => tokens.shift(),
    });
    return { instance, seen };
}

// The model of the X20 row's default assignment for target (the renderer's request without the sweep plan)
function x20Request(target = 'T1') {
    registerRowTemplates();
    const view = assignmentModel({ transmitter: 'x20', linkChannels: 12, servoChannels: [], conditionChannels: [], reservedChannels: [], knobs: {} }).view;
    const model = ethosModel({ template: TEMPLATES.x20, view, board: 'X20S', rcmap: 'AETR', modelName: 'Glider' });
    assert.equal(model.ok, true);
    return { target, file: 'model02.bin', patch: model.patch, channels: model.channels, ranges: view.ranges };
}

const listing = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).sort() : []);

describe('download and cache', () => {
    test('the pinned asset: fetched from its fixed address, unzipped, the two files kept; then cached', async () => {
        const zip = await zipOf({ [FILES.glue]: 'glue code', [FILES.wasm]: Buffer.from([0, 97, 115, 109]) });
        const { instance, seen } = sim({ zip, wasm: Buffer.from([0, 97, 115, 109]), fetch: served(zip) });
        assert.deepEqual(await instance.status('T1'), { ok: true, target: 'T1', url: URL_T1, bytes: zip.length, release: '26.2.1', cached: false });
        const result = await instance.download('T1');
        assert.deepEqual(result, { ok: true, target: 'T1', dir: path.join(base, 'cache', '26.2.1', 'T1') });
        assert.deepEqual(seen.fetched, [URL_T1]);
        assert.deepEqual(listing(path.join(base, 'cache')), ['26.2.1', '26.2.1/T1', '26.2.1/T1/T1_FCC.js', '26.2.1/T1/T1_FCC.wasm']);
        assert.equal(readFileSync(path.join(result.dir, FILES.glue), 'utf8'), 'glue code');
        assert.equal((await instance.status('T1')).cached, true);
    });

    test('refused, nothing kept: other bytes of the same size, too large, no network, a server error', async () => {
        const zip = await zipOf({ [FILES.glue]: 'glue code', [FILES.wasm]: 'wasm' });
        const other = Buffer.from(zip);
        other[other.length - 30] ^= 0xff;
        const cases = [
            [served(other), 'HASH_MISMATCH'],
            [served(Buffer.concat([zip, Buffer.from('x')])), 'TOO_LARGE'],                       // said by content-length
            [served(Buffer.concat([zip, Buffer.from('x')]), { length: zip.length }), 'TOO_LARGE'], // found while reading
            [served(zip.subarray(1), { length: zip.length - 1 }), 'HASH_MISMATCH'],
            [async () => { throw new TypeError('fetch failed'); }, 'NETWORK'],
            [served(Buffer.from('not found'), { status: 404 }), 'HTTP'],
        ];
        for (const [fetch, code] of cases) {
            const { instance } = sim({ zip, fetch });
            assert.equal((await instance.download('T1')).code, code, code);
            assert.deepEqual(listing(path.join(base, 'cache')), [], code);
            assert.equal((await instance.status('T1')).cached, false, code);
        }
    });

    test('refused, nothing kept: an archive with another file, without the wasm, or with another glue or wasm', async () => {
        const extra = await zipOf({ [FILES.glue]: 'glue code', [FILES.wasm]: 'wasm', 'readme.txt': 'x' });
        const missing = await zipOf({ [FILES.glue]: 'glue code', 'other.wasm': 'wasm' });
        const otherGlue = await zipOf({ [FILES.glue]: 'glue code 2', [FILES.wasm]: 'wasm' });
        const otherWasm = await zipOf({ [FILES.glue]: 'glue code', [FILES.wasm]: 'wasm 2' });
        for (const zip of [extra, missing, otherGlue, otherWasm]) {
            const { instance } = sim({ zip, fetch: served(zip) });
            assert.equal((await instance.download('T1')).code, 'BAD_ARCHIVE');
            assert.deepEqual(listing(path.join(base, 'cache')), []);
        }
    });

    test('a target not in the table or without a measured source table: nothing fetched', async () => {
        const zip = await zipOf({ [FILES.glue]: 'glue code', [FILES.wasm]: 'wasm' });
        const { instance, seen } = sim({ zip, fetch: served(zip) });
        for (const target of ['X20', 'T2', '../T1', undefined]) {
            assert.equal((await instance.status(target)).code, 'UNKNOWN_TARGET');
            assert.equal((await instance.download(target)).code, 'UNKNOWN_TARGET');
        }
        assert.deepEqual(seen.fetched, []);
    });

    test('a cached simulator changed afterwards is not run', async () => {
        const zip = await zipOf({ [FILES.glue]: 'glue code', [FILES.wasm]: 'wasm' });
        const { instance, seen } = sim({ zip, fetch: served(zip) });
        const { dir } = await instance.download('T1');
        writeFileSync(path.join(dir, FILES.wasm), 'wasm changed');
        assert.equal((await instance.status('T1')).cached, false);
        assert.equal((await instance.makeModel(x20Request())).code, 'CACHE_DAMAGED');
        writeFileSync(path.join(dir, FILES.wasm), 'wasm');
        writeFileSync(path.join(dir, FILES.glue), 'glue changed');
        assert.equal((await instance.makeModel(x20Request())).code, 'CACHE_DAMAGED');
        rmSync(path.join(dir, FILES.glue));
        assert.equal((await instance.makeModel(x20Request())).code, 'NOT_CACHED');
        assert.equal(seen.forks.length, 0);
    });
});

// The outputs of a correct run of x20Request() (tests/radio-ethos-model.test.mjs)
const GOOD = [
    [0, 0, 0, 0, -1024, -1024, -1024], [0, 0, 0, 0, 1024, -1024, -1024], [0, 0, 0, 0, -1024, -1024, -1024],
    [0, 0, 0, 0, -1024, 0, -1024], [0, 0, 0, 0, -1024, 1024, -1024], [0, 0, 0, 0, -1024, -1024, -1024],
    [0, 0, 0, 0, -1024, -1024, 0], [0, 0, 0, 0, -1024, -1024, 1024], [0, 0, 0, 0, -1024, -1024, -1024],
    [1024, 0, 0, 0, -1024, -1024, -1024], [0, 0, 0, 0, -1024, -1024, -1024], [0, 1024, 0, 0, -1024, -1024, -1024], [0, 0, 0, 0, -1024, -1024, -1024],
    [0, 0, 1024, 0, -1024, -1024, -1024], [0, 0, 0, 0, -1024, -1024, -1024], [0, 0, 0, 1024, -1024, -1024, -1024], [0, 0, 0, 0, -1024, -1024, -1024],
];
const RUN_JSON = JSON.stringify({ name: 'Glider', mixes: [] });
const result = (outputs = GOOD) => ({ type: 'result', target: RUN_JSON, readback: RUN_JSON, running: RUN_JSON, loaded: { status: 0 }, bin: new Uint8Array([1, 2, 3]), outputs, errors: [] });

describe('the run', () => {
    let request;
    let zip;
    beforeEach(async () => {
        request = x20Request();
        zip = await zipOf({ [FILES.glue]: 'glue code', [FILES.wasm]: 'wasm' });
    });

    test('a correct run: the child is started isolated, killed after its answer, the file kept once under a token', async () => {
        const { instance, seen } = sim({ zip, fetch: served(zip), answer: () => result() });
        await instance.download('T1');
        const made = await instance.makeModel(request);
        assert.deepEqual(made, { ok: true, token: 'n1', bytes: 3, target: 'T1', file: 'model02.bin', steps: 17, sha256: sha(Buffer.from([1, 2, 3])) });
        const [{ script, options, child }] = seen.forks;
        const dir = path.join(base, 'cache', '26.2.1', 'T1');
        assert.equal(script, CHILD);
        assert.deepEqual(options.execArgv, ['--permission', `--allow-fs-read=${dir}`, `--allow-fs-read=${CHILD}`, '--allow-worker']);
        // nothing of the main process's environment (PATH, HOME, NODE_OPTIONS, ...)
        assert.deepEqual(options.env, { ELECTRON_RUN_AS_NODE: '1', INAV_ETHOS_SIM_CHILD: '1' });
        assert.deepEqual(options.stdio, ['ignore', 'ignore', 'ignore', 'ipc']);
        assert.deepEqual(child.killed, ['SIGKILL']);
        // what goes to the child: the glue of the cache, the patch, the switch and stick positions only
        assert.deepEqual(Object.keys(seen.requests[0]).sort(), ['board', 'file', 'glue', 'patch', 'steps', 'type']);
        assert.equal(seen.requests[0].glue, path.join(dir, FILES.glue));
        assert.equal(seen.requests[0].steps.length, 17);
        assert.deepEqual(seen.requests[0].steps[0], { switches: [[5, -100], [0, -100], [1, -100]], analogs: [[3, 0], [2, 0], [1, 0], [0, 0]] });
        assert.deepEqual(seen.requests[0].steps[1], { switches: [[5, 100]], analogs: [] });
        assert.equal(instance.takeVerified('n1', 'model02.bin', 'X20S'), null);   // another target
        assert.equal(instance.takeVerified('n1', 'model03.bin', 'T1'), null);     // another file
        assert.deepEqual(instance.takeVerified('n1', 'model02.bin', 'T1'), { bytes: Buffer.from([1, 2, 3]), sounds: [] });
        assert.equal(instance.takeVerified('n1', 'model02.bin', 'T1'), null);
    });

    test('announcements: the functions go to the simulator, their files are kept with the model', async () => {
        registerRowTemplates();
        const { view, edgetx } = presetModel({ transmitter: 'x20', preset: 'flightNav', reservedChannels: [], linkChannels: 12 });
        const { patch, channels } = ethosModel({ template: TEMPLATES.x20, view, board: 'X20S', preset: edgetx.channels, voice: 'en' });
        const { instance, seen } = sim({ zip, fetch: served(zip), answer: () => result() });
        await instance.download('T1');
        await instance.makeModel({ target: 'T1', file: 'model02.bin', patch, channels, ranges: edgetx.ranges });
        assert.deepEqual(seen.requests[0].patch.functions, patch.functions);
        const sent = seen.requests[0].patch.functions.map((f) => f.elements[0].filename);
        assert.deepEqual([...new Set(sent)].sort(), ['enacrmod', 'enangmod', 'enlncmod', 'enmanmod', 'ennavcrs', 'ennavpos', 'ennavrth', 'ennavwp', 'enosd1', 'enosd2', 'enosd3', 'enosdoff']);
    });

    test('Windows: the child gets SystemRoot and nothing else of the environment', async () => {
        const { instance, seen } = sim({ zip, fetch: served(zip), answer: () => result(), platform: 'win32' });
        await instance.download('T1');
        assert.equal((await instance.makeModel(request)).ok, true);
        assert.deepEqual(seen.forks[0].options.env, { ELECTRON_RUN_AS_NODE: '1', INAV_ETHOS_SIM_CHILD: '1', SystemRoot: 'C:\\Windows' });
    });

    test('the sweep plan is made here: steps sent along are ignored', async () => {
        const { instance, seen } = sim({ zip, fetch: served(zip), answer: () => result() });
        await instance.download('T1');
        const made = await instance.makeModel({ ...request, steps: [] });
        assert.equal(made.ok, true);
        assert.equal(seen.requests[0].steps.length, 17);
    });

    test('one model file is kept: a new run replaces the token of the last', async () => {
        const { instance } = sim({ zip, fetch: served(zip), answer: () => result() });
        await instance.download('T1');
        assert.equal((await instance.makeModel(request)).token, 'n1');
        assert.equal((await instance.makeModel(request)).token, 'n2');
        assert.equal(instance.hasVerified('n1', 'model02.bin', 'T1'), false);
        assert.equal(instance.hasVerified('n2', 'model02.bin', 'T1'), true);
    });

    test('a deviation in the sweep: CHECK_FAILED with the problems, no file kept', async () => {
        const bad = structuredClone(GOOD);
        bad[0][4] = 1024;   // SF up arms
        const { instance } = sim({ zip, fetch: served(zip), answer: () => result(bad) });
        await instance.download('T1');
        const made = await instance.makeModel(request);
        assert.deepEqual([made.ok, made.code, made.token], [false, 'CHECK_FAILED', undefined]);
        assert.deepEqual([...new Set(made.problems.map((p) => p.code))].sort(), ['ARM', 'VALUE']);
        assert.equal(instance.hasVerified('n1', 'model02.bin', 'T1'), false);
    });

    test('a failed run drops the model file an earlier run kept', async () => {
        let outputs = GOOD;
        const { instance } = sim({ zip, fetch: served(zip), answer: () => result(outputs) });
        await instance.download('T1');
        assert.equal((await instance.makeModel(request)).token, 'n1');
        outputs = [];
        assert.equal((await instance.makeModel(request)).code, 'CHECK_FAILED');
        assert.equal(instance.hasVerified('n1', 'model02.bin', 'T1'), false);
    });

    test('no answer in time: killed, TIMEOUT; the child ending early: SIMULATOR; an error answer: SIMULATOR', async (t) => {
        // The clock only moves here, and only once the child has its request: no race with the speed of the machine
        mock.timers.enable({ apis: ['setTimeout'] });
        t.after(() => mock.timers.reset());
        const killed = [];
        const { instance, seen } = sim({ zip, fetch: served(zip), timeoutMs: 30, answer: () => {
            [29, 1].forEach((ms) => { mock.timers.tick(ms); killed.push([...seen.forks[0].child.killed]); });
        } });
        await instance.download('T1');
        assert.equal((await instance.makeModel(request)).code, 'TIMEOUT');
        assert.deepEqual(killed, [[], ['SIGKILL']]);
        const early = sim({ zip, fetch: served(zip), answer: () => { early.seen.forks[0].child.emit('exit', 1, null); } });
        await early.instance.download('T1');
        assert.equal((await early.instance.makeModel(request)).code, 'SIMULATOR');
        const error = sim({ zip, fetch: served(zip), answer: () => ({ type: 'error', message: 'abort' }) });
        await error.instance.download('T1');
        assert.deepEqual(await error.instance.makeModel(request), { ok: false, code: 'SIMULATOR', message: 'abort' });
        assert.equal(error.instance.hasVerified('n1', 'model02.bin', 'T1'), false);
    });

    test('bad requests never start the child', async () => {
        const { instance, seen } = sim({ zip, fetch: served(zip), answer: () => result() });
        await instance.download('T1');
        assert.equal((await instance.makeModel({ ...request, file: '../model02.bin' })).code, 'BAD_TARGET');
        assert.equal((await instance.makeModel({ ...request, file: 'model2.bin' })).code, 'BAD_TARGET');
        assert.equal((await instance.makeModel({ ...request, file: 'model00.bin' })).code, 'BAD_TARGET');
        assert.equal((await instance.makeModel({ ...request, patch: null })).code, 'BAD_MODEL');
        assert.equal((await instance.makeModel({ ...request, ranges: null })).code, 'BAD_MODEL');
        assert.equal((await instance.makeModel({ ...request, target: 'X20' })).code, 'UNKNOWN_TARGET');
        assert.equal(seen.forks.length, 0);
    });

    test('mixes that are not exactly those of the channels: BAD_MODEL, the child is not started', async () => {
        const { instance, seen } = sim({ zip, fetch: served(zip), answer: () => result() });
        await instance.download('T1');
        const variants = {
            // SF arms in the other position than its channel says
            flipped: (r) => { r.patch.mixes.find((m) => m.name === 'SF').actions.forEach((a) => { a.offsetActive = -a.offsetActive; }); },
            // a mix the sweep would not cover
            extraMix: (r) => { r.patch.mixes.push(structuredClone(r.patch.mixes[4])); },
            // a channel without its mix, a mix without its channel
            channelOnly: (r) => { r.patch.mixes.pop(); },
            mixOnly: (r) => { r.channels.pop(); },
            // channels and mixes agree, but not with the target's source table
            otherMember: (r) => { r.channels[4].member += 1; r.patch.mixes = ethosMixes(r.channels); },
            otherKind: (r) => { r.channels[4].simKind = '3POS'; r.channels[4].values.push(1024); r.channels[4].modes.push([]); r.patch.mixes = ethosMixes(r.channels); },
            stickOnAux: (r) => { r.channels[4] = { ...r.channels[0], channel: 5 }; r.patch.mixes = ethosMixes(r.channels); },
            noSteps: (r) => { r.channels = r.channels.slice(0, 4); r.patch.mixes = []; },
            unsorted: (r) => { r.channels.reverse(); r.patch.mixes = ethosMixes(r.channels); },
            longName: (r) => { r.patch.name = 'A name of twenty chars'; },
        };
        for (const [name, change] of Object.entries(variants)) {
            const r = structuredClone(request);
            change(r);
            assert.equal((await instance.makeModel(r)).code, 'BAD_MODEL', name);
        }
        assert.equal(seen.forks.length, 0);
        // the request itself passes
        assert.equal((await instance.makeModel(request)).ok, true);
    });
});

describe('the write gate (writeCheckedModel())', () => {
    let zip;
    beforeEach(async () => { zip = await zipOf({ [FILES.glue]: 'glue code', [FILES.wasm]: 'wasm' }); });
    // A storage whose backup succeeds (backupOk) and then asks for the bytes, as ethosStorage.js does
    const storage = (calls, backupOk = true) => ({
        backupAndWrite: async (root, options) => {
            calls.push([root, { ...options, takeModel: typeof options.takeModel }]);
            if (!backupOk) return { ok: false, code: 'BACKUP_VERIFY_FAILED', stage: 'backup' };
            const model = options.takeModel();
            return model ? { ok: true, ...model } : { ok: false, code: 'NOT_CHECKED', backupDir: '/b' };
        },
    });
    const checked = async () => {
        const { instance } = sim({ zip, fetch: served(zip), answer: () => result() });
        await instance.download('T1');
        assert.equal((await instance.makeModel(x20Request())).token, 'n1');
        return instance;
    };
    const options = { token: 'n1', target: 'T1', file: 'model02.bin', expectedIdentity: 'id' };

    test('only the checked file of the token, for the same file and target, goes to the radio; once', async () => {
        const s = await checked();
        const calls = [];
        for (const other of [{ token: undefined }, { token: 'other' }, { file: 'model03.bin' }, { target: 'X20S' }]) {
            assert.deepEqual(await writeCheckedModel(s, storage(calls), '/r', { ...options, ...other }), { ok: false, code: 'NOT_CHECKED', stage: 'backup' });
        }
        assert.deepEqual(calls, []);
        assert.equal(s.hasVerified('n1', 'model02.bin', 'T1'), true);   // nothing used up
        const written = await writeCheckedModel(s, storage(calls), '/r', { ...options, bytes: Buffer.from('forged') });
        assert.deepEqual(written, { ok: true, bytes: Buffer.from([1, 2, 3]), sounds: [] });
        assert.deepEqual(calls, [['/r', { target: 'T1', file: 'model02.bin', expectedIdentity: 'id', takeModel: 'function' }]]);
        assert.deepEqual(await writeCheckedModel(s, storage(calls), '/r', options), { ok: false, code: 'NOT_CHECKED', stage: 'backup' });
    });

    test('a backup that fails leaves the token for another try', async () => {
        const s = await checked();
        const calls = [];
        assert.equal((await writeCheckedModel(s, storage(calls, false), '/r', options)).code, 'BACKUP_VERIFY_FAILED');
        assert.equal(s.hasVerified('n1', 'model02.bin', 'T1'), true);
        assert.equal((await writeCheckedModel(s, storage(calls), '/r', options)).ok, true);
    });

    test('a newer run between the check and the backup: its file is not taken for the old token', async () => {
        const s = await checked();
        const late = {
            backupAndWrite: async (root, o) => {
                await s.makeModel(x20Request());   // n2 replaces n1 while the backup runs
                const model = o.takeModel();
                return model ? { ok: true } : { ok: false, code: 'NOT_CHECKED' };
            },
        };
        assert.equal((await writeCheckedModel(s, late, '/r', options)).code, 'NOT_CHECKED');
        assert.equal(s.hasVerified('n2', 'model02.bin', 'T1'), true);
    });
});

describe('the radio\'s drive (ethosStorage.js)', () => {
    let radio;
    let backups;
    const storage = (fs = realFs) => createEthosStorage({ fs, platform: 'linux', getBackupRoot: () => backups, voicesDir: path.join(base, 'voices'), now: () => new Date(2026, 11, 2, 9, 5, 7), nonce: () => 'abc' });
    const modelOf = (text, seen = [], sounds = []) => () => {
        seen.push(listing(backups));
        return { bytes: Buffer.from(text), sounds };
    };
    beforeEach(() => {
        radio = path.join(base, 'radio');
        backups = path.join(base, 'backups');
        mkdirSync(path.join(radio, 'Models'), { recursive: true });
        writeFileSync(path.join(radio, 'Models', 'model00.bin'), 'old model');
        writeFileSync(path.join(radio, 'Models', 'notes.txt'), 'not a model');
        writeFileSync(path.join(radio, 'radio.bin'), 'radio settings');
    });

    test('inspect: the model files and the folder name as on the drive; not an Ethos drive', async () => {
        const s = storage();
        const info = await s.inspect(radio);
        assert.deepEqual([info.ok, info.root, info.modelsName, info.models], [true, radio, 'Models', ['model00.bin']]);
        assert.match(info.identity, /^[0-9a-f]{64}$/);
        assert.equal((await s.inspect('relative/path')).code, 'NOT_ABSOLUTE');
        assert.equal((await s.inspect(path.join(base, 'none'))).code, 'NOT_FOUND');
        assert.equal((await s.inspect(path.join(radio, 'Models'))).code, 'NO_RADIO_BIN');
        // an EdgeTX card: MODELS/ (models/ on FAT), RADIO/radio.yml, no radio.bin
        const card = path.join(base, 'card');
        mkdirSync(path.join(card, 'MODELS'), { recursive: true });
        mkdirSync(path.join(card, 'RADIO'), { recursive: true });
        writeFileSync(path.join(card, 'RADIO', 'radio.yml'), 'board: x20');
        assert.equal((await s.inspect(card)).code, 'NO_RADIO_BIN');
        // radio.bin without models/
        const bare = path.join(base, 'bare');
        mkdirSync(bare);
        writeFileSync(path.join(bare, 'radio.bin'), 'x');
        assert.equal((await s.inspect(bare)).code, 'NO_MODELS_DIR');
    });

    test('backup, then the write under the free name, one operation: the bytes are asked for after the backup', async () => {
        const s = storage();
        const info = await s.inspect(radio);
        const seen = [];
        const written = await s.backupAndWrite(radio, { target: 'X20S', file: 'model01.bin', expectedIdentity: info.identity, takeModel: modelOf('new model', seen) });
        const dir = path.join(backups, 'radio-sd-20261202-090507-ethos-x20s');
        assert.deepEqual(written, { ok: true, root: radio, path: path.join(radio, 'Models', 'model01.bin'), file: 'model01.bin', bytes: 9, backupDir: dir, backupFiles: 2, silent: null });
        // when the bytes were asked for, the backup was complete
        assert.deepEqual(seen, [['radio-sd-20261202-090507-ethos-x20s', 'radio-sd-20261202-090507-ethos-x20s/manifest.json', 'radio-sd-20261202-090507-ethos-x20s/models',
            'radio-sd-20261202-090507-ethos-x20s/models/model00.bin', 'radio-sd-20261202-090507-ethos-x20s/radio.bin']]);
        assert.equal(readFileSync(path.join(dir, 'models', 'model00.bin'), 'utf8'), 'old model');
        assert.equal(readFileSync(path.join(dir, 'radio.bin'), 'utf8'), 'radio settings');
        assert.equal(JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')).identity, info.identity);
        assert.equal(readFileSync(path.join(radio, 'Models', 'model01.bin'), 'utf8'), 'new model');
        assert.deepEqual(listing(path.join(radio, 'Models')), ['model00.bin', 'model01.bin', 'notes.txt']);
    });

    test('a changed or other drive: CHANGED, no backup, the bytes not asked for', async () => {
        const s = storage();
        const info = await s.inspect(radio);
        writeFileSync(path.join(radio, 'radio.bin'), 'other radio');
        const seen = [];
        const result = await s.backupAndWrite(radio, { target: 'X20S', file: 'model01.bin', expectedIdentity: info.identity, takeModel: modelOf('x', seen) });
        assert.deepEqual([result.code, result.backupDir, seen], ['CHANGED', undefined, []]);
        assert.deepEqual(listing(backups), []);
        assert.equal((await s.backupAndWrite(radio, { target: 'X20S', file: 'model01.bin', takeModel: modelOf('x', seen) })).code, 'CHANGED');
        assert.deepEqual(listing(path.join(radio, 'Models')), ['model00.bin', 'notes.txt']);
    });

    test('nothing written after the backup: no checked file, an existing name, a drive changed meanwhile', async () => {
        const s = storage();
        let info = await s.inspect(radio);
        const none = await s.backupAndWrite(radio, { target: 'X20S', file: 'model01.bin', expectedIdentity: info.identity, takeModel: () => null });
        assert.equal(none.code, 'NOT_CHECKED');
        assert.ok(existsSync(path.join(none.backupDir, 'manifest.json')));
        const taken = await s.backupAndWrite(radio, { target: 'X20S', file: 'model00.bin', expectedIdentity: info.identity, takeModel: modelOf('x') });
        assert.deepEqual([taken.code, taken.stage], ['TARGET_EXISTS', 'write']);
        assert.equal(readFileSync(path.join(radio, 'Models', 'model00.bin'), 'utf8'), 'old model');
        const meanwhile = () => {
            writeFileSync(path.join(radio, 'Models', 'model00.bin'), 'changed on the radio');
            return { bytes: Buffer.from('x'), sounds: [] };
        };
        const changed = await s.backupAndWrite(radio, { target: 'X20S', file: 'model01.bin', expectedIdentity: info.identity, takeModel: meanwhile });
        assert.deepEqual([changed.code, changed.stage], ['CHANGED', 'write']);
        info = await s.inspect(radio);
        for (const bad of [{ file: 'model1.bin' }, { file: '../model01.bin' }, { target: '../x' }, { takeModel: undefined }]) {
            const options = { target: 'X20S', file: 'model01.bin', expectedIdentity: info.identity, takeModel: modelOf('x'), ...bad };
            assert.equal((await s.backupAndWrite(radio, options)).code, 'BAD_TARGET', JSON.stringify(bad));
        }
        assert.deepEqual(listing(path.join(radio, 'Models')), ['model00.bin', 'notes.txt']);
    });

    test('a backup that does not read back: no write, the bytes not asked for', async () => {
        const garbled = { ...realFs, readFile: async (file, ...rest) => (String(file).startsWith(backups) ? Buffer.from('garbled') : realFs.readFile(file, ...rest)) };
        const s = storage(garbled);
        const info = await s.inspect(radio);
        const seen = [];
        const result = await s.backupAndWrite(radio, { target: 'X20S', file: 'model01.bin', expectedIdentity: info.identity, takeModel: modelOf('x', seen) });
        assert.deepEqual([result.code, result.stage, seen], ['BACKUP_VERIFY_FAILED', 'backup', []]);
        assert.deepEqual(listing(path.join(radio, 'Models')), ['model00.bin', 'notes.txt']);
    });

    test('a file that reads back different is not kept, under no name', async () => {
        const wrong = { ...realFs, readFile: async (file, ...rest) => (String(file).endsWith('.tmp') ? Buffer.from('garbled') : realFs.readFile(file, ...rest)) };
        const s = storage(wrong);
        const info = await s.inspect(radio);
        const written = await s.backupAndWrite(radio, { target: 'X20S', file: 'model01.bin', expectedIdentity: info.identity, takeModel: modelOf('new model') });
        assert.equal(written.code, 'WRITE_VERIFY_FAILED');
        assert.deepEqual(listing(path.join(radio, 'Models')), ['model00.bin', 'notes.txt']);
    });

    describe('announcements', () => {
        const SOUNDS = [{ voice: 'en', file: 'enangmod.wav' }, { voice: 'en', file: 'ennavrth.wav' }];
        const at = (...parts) => path.join(radio, ...parts);
        const write = async (s = storage()) => s.backupAndWrite(radio, {
            target: 'X20S', file: 'model01.bin', expectedIdentity: (await s.inspect(radio)).identity, takeModel: modelOf('new model', [], SOUNDS),
        });
        beforeEach(() => {
            mkdirSync(path.join(base, 'voices', 'en'), { recursive: true });
            SOUNDS.forEach(({ file }) => writeFileSync(path.join(base, 'voices', 'en', file), `bundled ${file}`));
        });

        test('into every voice folder of the drive, next to system/, never over a file of the pilot', async () => {
            ['en/default/system', 'en/gb/system', 'de/default/system', 'en/system', 'en/empty'].forEach((dir) => mkdirSync(at('Audio', dir), { recursive: true }));
            writeFileSync(at('Audio', 'en', 'gb', 'ENANGMOD.WAV'), 'my own');
            const written = await write();
            assert.deepEqual([written.ok, written.silent], [true, null]);
            assert.deepEqual(listing(at('Audio')), [
                'de', 'de/default', 'de/default/enangmod.wav', 'de/default/ennavrth.wav', 'de/default/system',
                'en', 'en/default', 'en/default/enangmod.wav', 'en/default/ennavrth.wav', 'en/default/system', 'en/empty',
                'en/gb', 'en/gb/ENANGMOD.WAV', 'en/gb/ennavrth.wav', 'en/gb/system', 'en/system',
            ].sort());
            assert.equal(readFileSync(at('Audio', 'en', 'gb', 'ENANGMOD.WAV'), 'utf8'), 'my own');
            assert.equal(readFileSync(at('Audio', 'de', 'default', 'ennavrth.wav'), 'utf8'), 'bundled ennavrth.wav');
        });

        test('a drive without a voice folder: the model is written, silent says so', async () => {
            const written = await write();
            assert.deepEqual([written.ok, written.silent, existsSync(at('audio'))], [true, path.join(base, 'voices', 'en'), false]);
        });

        test('a sound that does not read back, or is missing in the build: no model', async () => {
            mkdirSync(at('audio', 'en', 'default', 'system'), { recursive: true });
            const garbled = { ...realFs, readFile: async (file, ...rest) => (String(file).includes('audio') ? Buffer.from('garbled') : realFs.readFile(file, ...rest)) };
            assert.equal((await write(storage(garbled))).code, 'WRITE_VERIFY_FAILED');
            assert.deepEqual(listing(at('audio', 'en', 'default')), ['system']);
            const missing = { ...realFs, readFile: async (file, ...rest) => (String(file).endsWith('ennavrth.wav') ? realFs.readFile(path.join(base, 'none')) : realFs.readFile(file, ...rest)) };
            assert.deepEqual([(await write(storage(missing))).stage, listing(at('audio', 'en', 'default'))], ['write', ['system']]);
            assert.deepEqual(listing(at('Models')), ['model00.bin', 'notes.txt']);
        });
    });

    test('one operation at a time: a second call while one runs is BUSY', async () => {
        const s = storage();
        const info = await s.inspect(radio);
        const options = { target: 'X20S', file: 'model01.bin', expectedIdentity: info.identity, takeModel: modelOf('new model') };
        const [one, two] = await Promise.all([s.backupAndWrite(radio, options), s.backupAndWrite(radio, options)]);
        assert.deepEqual([one.ok, two.code], [true, 'BUSY']);
    });
});

describe('the guard of the simulator\'s process', () => {
    const script = (body) => `import { installGuard } from ${JSON.stringify(CHILD)};
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
installGuard(require, installGuard.toString());
const out = {};
${body}
console.log(JSON.stringify(out));`;
    // From a file as the app starts it (an --input-type flag would reach the workers' code as well)
    const run = (body, args = []) => {
        const file = path.join(base, 'guard-run.mjs');
        writeFileSync(file, script(body));
        return JSON.parse(execFileSync(process.execPath, [...args, file], { encoding: 'utf8' }));
    };
    const refused = (expr) => `try { ${expr}; out[${JSON.stringify(expr)}] = 'allowed'; } catch (e) { out[${JSON.stringify(expr)}] = 'refused'; }`;

    test('no network modules (require and import), no getBuiltinModule, no fetch; process.binding gives only the file constants', () => {
        const names = ['node:net', 'net', 'tls', 'node:http', 'https', 'http2', 'dgram', 'node:dns', 'dns/promises', 'node:dns/promises', 'child_process', 'cluster', 'inspector', 'inspector/promises', 'repl'];
        const out = run(names.map((n) => refused(`require(${JSON.stringify(n)})`)).join('\n') + '\n'
            + names.map((n) => refused(`await import(${JSON.stringify(n)})`)).join('\n') + `
${refused("process.getBuiltinModule('net')")}
out.getBuiltinModule = typeof process.getBuiltinModule;
out.fetch = typeof fetch; out.WebSocket = typeof WebSocket;
out.constants = typeof process.binding('constants').fs.O_RDONLY;
out.keys = Object.keys(process.binding('constants'));
${refused("process.binding('fs')")}
out.fs = typeof require('node:fs').readFileSync;
out.importFs = typeof (await import('node:fs')).readFileSync;
out.worker = typeof require('node:worker_threads').Worker;`);
        names.forEach((n) => {
            assert.equal(out[`require(${JSON.stringify(n)})`], 'refused', n);
            assert.equal(out[`await import(${JSON.stringify(n)})`], 'refused', n);
        });
        assert.equal(out["process.getBuiltinModule('net')"], 'refused');
        assert.deepEqual([out.getBuiltinModule, out.fetch, out.WebSocket, out.constants, out.keys, out["process.binding('fs')"], out.fs, out.importFs, out.worker],
            ['undefined', 'undefined', 'undefined', 'number', ['fs'], 'refused', 'function', 'function', 'function']);
    });

    test('worker threads: no eval code; a worker of a file gets the same guard', () => {
        const dir = path.join(base, 'w');
        mkdirSync(dir);
        writeFileSync(path.join(dir, 'worker.cjs'), `const { parentPort } = require('node:worker_threads');
let net = 'allowed'; try { require('node:net'); } catch { net = 'refused'; }
const builtin = typeof process.getBuiltinModule;
import('node:dns').then(() => 'allowed', () => 'refused').then((dns) => parentPort.postMessage({ net, dns, builtin, fetch: typeof fetch }));`);
        const out = run(`const { Worker } = require('node:worker_threads');
${refused("new Worker('1', { eval: true })")}
out.worker = await new Promise((resolve) => new Worker(${JSON.stringify(path.join(dir, 'worker.cjs'))}).once('message', resolve));`);
        assert.equal(out["new Worker('1', { eval: true })"], 'refused');
        assert.deepEqual(out.worker, { net: 'refused', dns: 'refused', builtin: 'undefined', fetch: 'undefined' });
    });

    test('the permission flags of the run (Node): no file writes, no child process, reads only where allowed', () => {
        const dir = path.join(base, 'sim');
        mkdirSync(dir);
        writeFileSync(path.join(dir, 'glue.js'), 'x');
        // the run's flags (see 'a correct run' above), plus this test's own entry file
        const flags = ['--permission', `--allow-fs-read=${dir}`, `--allow-fs-read=${CHILD}`, '--allow-worker', `--allow-fs-read=${path.join(base, 'guard-run.mjs')}`];
        const body = `const fs = require('node:fs');
${refused(`fs.writeFileSync(${JSON.stringify(path.join(dir, 'w.txt'))}, 'x')`)}
${refused(`fs.readFileSync(${JSON.stringify(path.join(base, 'elsewhere.txt'))})`)}
out.read = fs.readFileSync(${JSON.stringify(path.join(dir, 'glue.js'))}, 'utf8');`;
        writeFileSync(path.join(base, 'elsewhere.txt'), 'secret');
        const out = run(body, flags);
        assert.equal(out[`fs.writeFileSync(${JSON.stringify(path.join(dir, 'w.txt'))}, 'x')`], 'refused');
        assert.equal(out[`fs.readFileSync(${JSON.stringify(path.join(base, 'elsewhere.txt'))})`], 'refused');
        assert.equal(out.read, 'x');
        assert.equal(existsSync(path.join(dir, 'w.txt')), false);
    });
});

// ---- with the real simulator, only on request ----------------------------------------------------------------------

const SIM_ZIP = process.env.INAV_ETHOS_SIM_ZIP;
describe('integration with the Ethos simulator X20S (INAV_ETHOS_SIM_ZIP)', { skip: !SIM_ZIP && 'INAV_ETHOS_SIM_ZIP not set' }, () => {
    // INAV_ETHOS_SIM_CHILD_SCRIPT: the child script to run (default the source; the bundled .vite/build/ethosSimChild.js to
    // check the build); the runtime is the one running the tests (Electron's own Node with ELECTRON_RUN_AS_NODE=1)
    const real = () => createEthosSim({
        fs: realFs, path, cacheRoot: () => path.join(base, 'cache'), JSZip, fork: realFork, execPath: process.execPath,
        childScript: process.env.INAV_ETHOS_SIM_CHILD_SCRIPT || CHILD, env: process.env, platform: process.platform,
        fetch: async () => { const buf = readFileSync(SIM_ZIP); return new Response(buf, { status: 200 }); },
    });
    const request = (change) => {
        registerRowTemplates();
        const view = assignmentModel({ transmitter: 'x20', linkChannels: 12, servoChannels: [9], conditionChannels: [], reservedChannels: [], knobs: { S1: { channel: 9 } } }).view;
        const model = ethosModel({ template: TEMPLATES.x20, view, board: 'X20S', rcmap: 'TAER', modelName: 'Integration' });
        assert.equal(model.ok, true);
        const r = { target: 'X20S', file: 'model05.bin', patch: model.patch, channels: model.channels, ranges: structuredClone(view.ranges) };
        if (change) change(r);
        return r;
    };

    test('the model is made, read back, loaded and passes the sweep', { timeout: 120000 }, async () => {
        const s = real();
        assert.equal((await s.download('X20S')).ok, true);
        const made = await s.makeModel(request());
        assert.equal(made.ok, true, JSON.stringify(made));
        assert.ok(made.bytes > 100);
    });

    test('both presets: several switches on a channel, OSD knob, in-flight tuning', { timeout: 240000 }, async () => {
        const s = real();
        assert.equal((await s.download('X20S')).ok, true);
        registerRowTemplates();
        for (const preset of PRESETS) {
            const { view, edgetx } = presetModel({ transmitter: 'x20', preset, reservedChannels: [], linkChannels: 12 });
            const model = ethosModel({ template: TEMPLATES.x20, view, board: 'X20S', rcmap: 'AETR', modelName: 'Preset', preset: edgetx.channels, voice: 'en' });
            const made = await s.makeModel(structuredClone({ target: 'X20S', file: 'model05.bin', patch: model.patch, channels: model.channels, ranges: edgetx.ranges }));
            assert.equal(made.ok, true, JSON.stringify(made));
        }
    });

    test('FC ranges that arm in the other position of the switch fail the sweep', { timeout: 120000 }, async () => {
        const s = real();
        assert.equal((await s.download('X20S')).ok, true);
        const made = await s.makeModel(request((r) => {
            // ARM moved to the up position of its switch (988 us), where the switch's cell has no ARM
            const arm = r.ranges.find((range) => range.id === BOX.ARM);
            Object.assign(arm, { start: 900, end: 1200 });
        }));
        assert.equal(made.code, 'CHECK_FAILED');
        assert.ok(made.problems.some((p) => p.code === 'ARM'), JSON.stringify(made.problems));
    });
});
