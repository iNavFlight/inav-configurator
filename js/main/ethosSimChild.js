'use strict';

// Child process of js/main/ethosSim.js: runs one FrSky Ethos WebSimulator (the radio firmware built as WebAssembly, one
// per radio target, https://raw.githubusercontent.com/FrSkyRC/ethos-tools/main/simulation/wasm_simulator.md) for one
// model and ends. The parent starts it with a minimal environment and the Node permission model (no file writes, reads
// only of the simulator's own folder and this script, no child processes) and kills it as soon as the answer is in or
// the time is up; the firmware's own stop() is never called (it aborts in the simulator). The permission model does
// not block the network; installGuard() does that here.
//
// Run (one message { type: 'run', glue, board, file, patch, steps } from the parent):
//   1. the simulator's module factory (glue: absolute path of its .js; options are only print callbacks, no
//      locateFile, wasmBinary, instantiateWasm or mainScriptUrlOrBlob), its in-memory file system only (MEMFS, no
//      host folder), /persist/<board>/models created as the firmware expects it
//   2. default settings and model, start(); base = the model JSON of that default model
//   3. target = base with the keys of patch (name, mixes, logicSwitches, vars, functions); jsonToBin(target, /models/<file>), binToJson back
//   4. loadModel(<file>): the .bin itself becomes the running model; its JSON
//   5. steps: switch and analog positions set, trim buttons pressed shortly (taps) or held (trims), the channel outputs read once they hold still
// Answer: { type: 'result', base, target, readback, running, loaded, bin, outputs, errors, log } (strings and numbers only, bin
// as bytes) or { type: 'error', message }. Judging happens in the parent (js/radioSetup/ethosModel.js).
// Everything the firmware hands back (log lines, JSON) is data only: parsed, never run.

import { createRequire } from 'node:module';

const requireHere = createRequire(import.meta.url);

const LOG_MAX = 200;
const JSON_TIMEOUT_MS = 3000;
const LOAD_TIMEOUT_MS = 3000;
const START_SETTLE_MS = 1500;
const SETTLE_MS = 150;
const TAP_MS = 60;         // shorter than the time after which a held trim repeats
const READ_GAP_MS = 40;
const READS_MAX = 25;

// No network and no new processes from here on: the modules for it refuse to resolve, for require() and import() alike
// (module.registerHooks(); without it the guard refuses to start), process.getBuiltinModule() is gone, the global
// network APIs are gone, and every worker thread (the simulator runs its firmware tasks as pthreads) starts with the
// same guard first. self: this function's own source, handed to the workers.
export function installGuard(req, self) {
    const Module = req('node:module');
    if (typeof Module.registerHooks !== 'function') {
        throw new Error('The simulator process needs module.registerHooks');
    }
    const blocked = new Set(['net', 'tls', 'http', 'https', 'http2', 'dgram', 'dns', 'child_process', 'cluster', 'inspector', 'repl']);
    Module.registerHooks({
        resolve(specifier, context, nextResolve) {
            if (blocked.has(String(specifier).replace(/^node:/, '').split('/')[0])) {
                throw new Error('Not available in the simulator process: ' + specifier);
            }
            return nextResolve(specifier, context);
        },
    });
    process.getBuiltinModule = undefined;
    // The simulator reads the file flag constants at start-up through process.binding('constants'); that is all it gets
    // (the permission model refuses process.binding as a whole)
    const constants = { fs: req('node:fs').constants };
    process.binding = function (name) {
        if (name === 'constants') return constants;
        throw new Error('Not available in the simulator process: process.binding ' + name);
    };
    ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest'].forEach((key) => {
        try {
            delete globalThis[key];
        } catch {
            // not deletable: left as it is
        }
    });
    const threads = req('node:worker_threads');
    const Base = threads.Worker;
    threads.Worker = class GuardedWorker extends Base {
        constructor(file, options = {}) {
            if (options.eval) {
                throw new Error('Worker code from a string is not available in the simulator process');
            }
            const code = `(${self})(require, ${JSON.stringify(self)}); require(${JSON.stringify(String(file))});`;
            super(code, { ...options, eval: true });
        }
    };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readCString(M, ptr) {
    if (!ptr) return null;
    let end = ptr;
    while (M.HEAPU8[end] !== 0) end++;
    return Buffer.from(M.HEAPU8.subarray(ptr, end)).toString('utf8');
}

// Strings handed to the firmware go on its heap (JSON of a model is longer than the stack allows)
function withString(M, text, fn) {
    const ptr = M.stringToNewUTF8(text);
    try {
        return fn(ptr);
    } finally {
        M._free(ptr);
    }
}

async function waitFor(check, timeoutMs) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const value = check();
        if (value !== undefined) return value;
        await sleep(10);
    }
    return undefined;
}

export async function runSimulator(message) {
    const { glue, board, file, patch, steps = [] } = message;
    if (typeof glue !== 'string' || !/^[A-Z0-9]+$/.test(String(board)) || !/^model\d{2}\.bin$/.test(String(file))) {
        throw new Error('bad run request');
    }
    const log = [];
    const models = [];
    const remote = [];
    const keep = (line) => {
        if (log.length < LOG_MAX) log.push(String(line).replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''));
    };
    const factory = requireHere(glue);
    const M = await factory({
        print: keep,
        printErr: keep,
        setModelJson: (text) => models.push(String(text)),
        onRemoteResult: (id, status) => remote.push({ id: Number(id), status: Number(status) }),
    });
    const root = `/persist/${board}`;
    M.FS.mkdir('/persist');
    M.FS.mkdir(root);
    M.FS.mkdir(`${root}/models`);
    M.ccall('writeDefaultSettingsAndModel', null, [], []);
    M.ccall('start', null, [], []);
    await sleep(START_SETTLE_MS);

    const modelJson = async () => {
        const before = models.length;
        M.ccall('setModelJsonNeeded', null, ['boolean'], [true]);
        const text = await waitFor(() => (models.length > before ? models[models.length - 1] : undefined), JSON_TIMEOUT_MS);
        M.ccall('setModelJsonNeeded', null, ['boolean'], [false]);
        if (text === undefined) throw new Error('the simulator gave no model JSON');
        return text;
    };

    const base = await modelJson();
    const target = JSON.stringify({ ...JSON.parse(base), ...patch });
    const path = `/models/${file}`;
    const converted = withString(M, target, (json) => withString(M, path, (dest) => M.ccall('jsonToBin', 'number', ['number', 'number'], [json, dest])));
    if (!converted) {
        return { base, target, readback: null, running: null, loaded: null, bin: null, outputs: [], errors: [String(M.ccall('modelJsonError', 'string', [], []))], log };
    }
    const readback = withString(M, path, (p) => readCString(M, M.ccall('binToJson', 'number', ['number'], [p])));
    const bin = M.FS.readFile(`${root}${path}`);

    const id = 4242;
    M.ccall('loadModel', 'number', ['number', 'string'], [id, file]);
    const loaded = await waitFor(() => remote.find((r) => r.id === id), LOAD_TIMEOUT_MS);
    await sleep(SETTLE_MS);
    const running = await modelJson();

    const outputs = () => {
        const base16 = M.ccall('getChannelsOutputs', 'number', [], []) >> 1;
        const count = M.HEAP16[base16];
        return Array.from(M.HEAP16.subarray(base16 + 1, base16 + 1 + count));
    };
    // The outputs of a step once two reads in a row agree
    const settled = async () => {
        await sleep(SETTLE_MS);
        let last = outputs();
        for (let i = 0; i < READS_MAX; i++) {
            await sleep(READ_GAP_MS);
            const now = outputs();
            if (JSON.stringify(now) === JSON.stringify(last)) return now;
            last = now;
        }
        return last;
    };
    const observed = [];
    for (const step of steps) {
        (step.switches || []).forEach(([index, value]) => M.ccall('setSwitchPosition', null, ['number', 'number'], [index, value]));
        (step.analogs || []).forEach(([index, value]) => M.ccall('setAnalogPosition', null, ['number', 'number'], [index, value]));
        const trim = (index, value) => M.ccall('setTrimPressed', null, ['number', 'number'], [index, value]);
        (step.trims || []).forEach(([index, value]) => trim(index, value));
        for (const [index, value] of step.taps || []) {
            trim(index, value);
            await sleep(TAP_MS);
            trim(index, 0);
        }
        if (step.wait) await sleep(step.wait);
        observed.push(await settled());
    }
    return { base, target, readback, running, loaded: loaded || null, bin, outputs: observed, errors: [], log };
}

// Started as a child process: guard first, then one run, the answer to the parent, which ends this process.
if (typeof process.send === 'function' && process.env.INAV_ETHOS_SIM_CHILD === '1') {
    installGuard(requireHere, installGuard.toString());
    process.once('message', (message) => {
        if (!message || message.type !== 'run') {
            process.send({ type: 'error', message: 'unknown request' });
            return;
        }
        runSimulator(message).then(
            (result) => process.send({ type: 'result', ...result }),
            (err) => process.send({ type: 'error', message: String(err && err.message ? err.message : err) }),
        );
    });
    process.send({ type: 'ready' });
}
