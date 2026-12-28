#!/usr/bin/env node
/**
 * mspHelper.loadLogicConditions() goes on after 1 s without an answer, while the MSP queue asks again
 * only after its own, longer timeout. A lost reply then leaves a gap in FC.LOGIC_CONDITIONS and a late
 * one is appended, so conditions stand in the wrong slot. The list is written back by position (servo
 * wizard, JavaScript Programming, Programming tab): such a list must never be written.
 *
 * The frames go through the real queue, decoder and MSPHelper (tests/helpers/mspHelperLoader.mjs).
 */

import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dataModule } from './helpers/dataModule.mjs';
import { makeHarness } from './helpers/harness.mjs';
import { makeMspLoader } from './helpers/mspHelperLoader.mjs';

// js/logicCondition.js draws its rows with jQuery; only its getters are needed here
const names = ['Enabled', 'ActivatorId', 'Operation', 'OperandAType', 'OperandAValue', 'OperandBType', 'OperandBValue', 'Flags'];
const LogicCondition = dataModule(`export default function (...values) {
    ${JSON.stringify(names)}.forEach((name, i) => { this['get' + name] = () => values[i]; });
}`);
let list = [];
const FC = {
    LOGIC_CONDITIONS_CONFIGURED_MASK: null,
    LOGIC_CONDITIONS: { put: (c) => list.push(c), get: () => list, flush: () => { list = []; }, getCount: () => list.length, getMaxLogicConditionCount: () => 64 },
};
globalThis.__lcIncompleteFC = FC;
const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'logic-conditions-incomplete.test.mjs', 'logic-conditions-incomplete-');
const { urls, realModuleUrl, loadMspHelper } = makeMspLoader(repoRoot, rewriteAndWrite);
const guiUrl = dataModule('const GUI = { logged: [], log(message) { GUI.logged.push(message); } }; export default GUI;');
const defaultOf = async (url) => (await import(url)).default;
const mspHelper = await defaultOf(loadMspHelper({
    LogicCondition, GUI: guiUrl, FC: dataModule('export default globalThis.__lcIncompleteFC;'),
    i18n: dataModule('export default { getMessage: (key) => key };'), BitHelper: realModuleUrl('js/bitHelper.js'),
}));
const [MSPCodes, MSP, mspQueue, mspDeduplicationQueue, CONFIGURATOR, GUI] =
    await Promise.all([urls.mspCodes, urls.msp, urls.mspQueue, urls.dedup, urls.configurator, guiUrl].map(defaultOf));
MSP.init();
mspHelper.init();
mspQueue.unlock();

const crc8 = (crc, byte) => { crc ^= byte; for (let i = 0; i < 8; i++) crc = crc & 0x80 ? ((crc << 1) & 0xFF) ^ 0xD5 : (crc << 1) & 0xFF; return crc; };
const frame = (direction, code, payload) => {
    const body = [0, code & 0xFF, code >> 8, payload.length, 0, ...payload];
    return Uint8Array.from([0x24, 0x58, direction.charCodeAt(0), ...body, body.reduce(crc8, 0)]);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const { MSP2_INAV_LOGIC_CONDITIONS_SINGLE: SINGLE, MSP2_INAV_LOGIC_CONDITIONS_CONFIGURED: MASK, MSP2_INAV_SET_LOGIC_CONDITIONS: SET } = MSPCodes;

// The connection stays open for the write after a load
let close = async () => {};
afterEach(() => close());

// An FC with conditions 3, 5 and 9 in use, operand A holds the slot. first(slot): how the first
// request for a slot is answered: a delay in ms, null (lost) or '!'. mask: null is no answer.
// timeout: when the queue asks again
async function load(first = () => 1, mask = true, timeout = 3000) {
    CONFIGURATOR.cliActive = false;
    GUI.logged.length = 0;
    const sent = [];
    const asked = new Set();
    CONFIGURATOR.connection = {
        getTimeout: () => timeout,
        send(buffer, onSent) {
            const f = new Uint8Array(buffer);
            const code = f[4] | (f[5] << 8);
            onSent({ bytesSent: buffer.byteLength });
            sent.push(code);
            const answer = (bytes, ms) => setTimeout(() => CONFIGURATOR.connection && MSP.read({ data: bytes.buffer }), ms);
            if (code === MASK && mask !== null) answer(mask ? frame('>', code, [0b00101000, 0b10, 0, 0, 0, 0, 0, 0]) : frame('!', code, []), 1);
            if (code !== SINGLE) return;
            const slot = f[8];
            const how = asked.has(slot) ? 1 : first(slot);
            asked.add(slot);
            if (how === '!') answer(frame('!', code, []), 1);
            else if (how !== null) answer(frame('>', code, [1, 255, 1, 0, slot, 0, 0, 0, 0, 0, 0, 0, 0, 0]), how);
        },
    };
    const pump = setInterval(() => mspQueue.executor(), 2);
    close = async () => {
        clearInterval(pump);
        CONFIGURATOR.connection = false;
        MSP.callbacks_cleanup();
        CONFIGURATOR.cliActive = true; // ends the retries of requests the queue has not taken yet
        await wait(200);
        mspQueue.flush();
        mspDeduplicationQueue.flush();
        mspQueue.freeHardLock();
        mspQueue.freeSoftLock();
    };
    const result = await new Promise((resolve) => mspHelper.loadLogicConditions(resolve));
    const slots = list.map((c, i) => (c.getEnabled() ? [i, c.getOperandAValue()] : null)).filter(Boolean);
    return { result, slots, count: list.length, sent };
}

async function writes(sent) {
    const before = sent.length;
    let continued = false;
    mspHelper.sendLogicConditions(() => { continued = true; });
    await wait(60);
    return { set: sent.slice(before).includes(SET), continued };
}

test('every reply arrives: each condition in its slot, and it may be written', async () => {
    const { result, slots, count, sent } = await load();
    assert.deepEqual([result, slots, count], [true, [[3, 3], [5, 5], [9, 9]], 64]);
    assert.equal((await writes(sent)).set, true);
    assert.deepEqual(GUI.logged, []);
});

test('a lost reply: the load says so and nothing is written', async () => {
    const { result, count, sent } = await load((slot) => (slot === 5 ? null : 1));
    assert.equal(result, false);
    // 9 waits behind the pending request for 5 and is given up too
    assert.equal(count, 62);
    assert.ok(GUI.logged.includes('logicConditionsIncomplete'));
    assert.deepEqual(await writes(sent), { set: false, continued: false });
});

test('a late reply fills the list to 64: still not complete, nothing is written', async () => {
    const { result, count, sent } = await load((slot) => (slot === 9 ? 1300 : 1));
    await wait(500);
    assert.equal(result, false);
    assert.deepEqual([count, list.length], [63, 64], 'sanity: the count alone looks complete');
    assert.equal(list[63].getOperandAValue(), 9, 'sanity: condition 9 stands at the end');
    assert.deepEqual(await writes(sent), { set: false, continued: false });
});

test('firmware without the mask: a refused read counts as a gap', async () => {
    const good = await load(() => 1, false);
    assert.deepEqual([good.result, good.count], [true, 64]);
    await close();
    const { result, count } = await load((slot) => (slot === 20 ? '!' : 1), false);
    assert.deepEqual([result, count], [false, 63]);
});

test('a request answered twice shifts the later conditions: nothing is written', async () => {
    const { count, sent } = await load((slot) => (slot === 20 ? 130 : 1), false, 100);
    await wait(100);
    assert.deepEqual([count, list.length], [64, 65], 'sanity: the surplus reply comes last');
    assert.deepEqual(await writes(sent), { set: false, continued: false });
});

test('a load left behind by a tab change does not touch the next one', async () => {
    load(() => 1, null);
    await close();
    const { result, sent } = await load();
    await wait(600);
    assert.deepEqual([result, list.length, GUI.logged], [true, 64, []]);
    assert.equal((await writes(sent)).set, true);
});

test('servo wizard: no state and no backup from an incomplete list', async () => {
    const source = readFileSync(new URL('../tabs/servoWizard.js', import.meta.url), 'utf8');
    const cut = (start, env) => {
        const from = source.indexOf(start);
        assert.ok(from >= 0, start);
        const name = start.match(/function (\w+)/)[1];
        return new Function(...Object.keys(env), `${source.slice(from, source.indexOf('\n}', from) + 2)}; return ${name};`)(...Object.values(env));
    };
    const env = (complete) => ({ mspHelper: { logicConditionsComplete: () => complete, loadLogicConditions: (done) => done(complete) },
        withTimeout: (p) => p, LOAD_TIMEOUT_MS: 1, t: (k) => k });
    await assert.rejects(cut('async function loadLogicConditions() {', env(false))(), /logicConditionsIncomplete/);
    await cut('async function loadLogicConditions() {', env(true))();
    const requireLogicConditions = cut('function requireLogicConditions() {', env(false));
    assert.throws(cut('function currentFcPlain() {', { requireLogicConditions }), /logicConditionsIncomplete/);
});
