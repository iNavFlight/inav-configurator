#!/usr/bin/env node
/**
 * Regression tests for the servo mixer save silently continuing after the FC
 * refuses a rule.
 *
 * Bug: the FC answers MSP2_INAV_SET_SERVO_MIXER with an error reply ('$X!')
 * when it refuses a rule (e.g. an input this board does not support), but
 * MSPHelper.sendServoMixer() ignored the reply, so the save chain went on to
 * write the EEPROM and reboot with the mixer only partly applied, telling the
 * user nothing.
 *
 * Fix under test:
 *   - completeRequest() passes `error: dataHandler.unsupported === 1` to callbacks
 *   - sendServoMixer() sends every rule, but if any was refused it logs one line per
 *     refused rule, opens a modal, and does NOT call onComplete.
 *
 * The REAL js/msp/MSPHelper.js, js/msp.js, js/servoMixRule.js and
 * js/servoMixerRuleCollection.js are executed (only import specifiers are
 * rewritten). Only MSP.send_message is replaced, to record payloads and
 * answer them; the completeRequest() tests go through the real
 * handleResponse() with a decoder-shaped dataHandler instead.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { dataModule } from './helpers/dataModule.mjs';
import { makeHarness } from './helpers/harness.mjs';
import { makeMspLoader } from './helpers/mspHelperLoader.mjs';
import { loadRealFc } from './helpers/fcModuleLoader.mjs';

const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'servo-mixer-save-refused.test.mjs', 'servo-mixer-refused-');

const { urls, realModuleUrl, loadMspHelper } = makeMspLoader(repoRoot, rewriteAndWrite);
const realMspCodesUrl = urls.mspCodes;
const realMspUrl = urls.msp;
const realDedupUrl = urls.dedup;

// FC is a plain state object the tests control; everything else MSPHelper imports
// is only referenced from switch cases these tests never reach.
const FC_STATE_ID = '__servoMixerRefusedFcState';
globalThis[FC_STATE_ID] = { PIDs: [], FC_CONFIG: undefined };
globalThis.__servoMixerJBoxOpened = [];

const fcStubUrl = dataModule(`
    const FC = globalThis['${FC_STATE_ID}'];
    export default FC;
`);
const guiStubUrl = dataModule(`
    const GUI = { logged: [], log(message) { GUI.logged.push(message); } };
    export default GUI;
`);
const i18nStubUrl = dataModule(`
    const i18n = { getMessage(key, args) { return args ? key + '|' + args.join('|') : key; } };
    export default i18n;
`);
const jBoxStubUrl = dataModule(`
    export default class jBox {
        constructor(type, options) { this.type = type; this.options = options; }
        open() { globalThis.__servoMixerJBoxOpened.push({ type: this.type, options: this.options }); return this; }
    }
`);

const realServoMixRuleUrl = realModuleUrl('js/servoMixRule.js');
const realServoMixerRuleCollectionUrl = rewriteAndWrite('js/servoMixerRuleCollection.js', [
    [/^import ServoMixRule from '\.\/servoMixRule\.js';$/m, `import ServoMixRule from '${realServoMixRuleUrl}';`, "import ServoMixRule"],
], 'servoMixerRuleCollection-generated');

const realMspHelperUrl = loadMspHelper({
    GUI: guiStubUrl,
    i18n: i18nStubUrl,
    FC: fcStubUrl,
    jBox: jBoxStubUrl,
    ServoMixRule: realServoMixRuleUrl,
    BitHelper: realModuleUrl('js/bitHelper.js'),
});


const { default: mspHelper } = await import(realMspHelperUrl);
const { default: MSPCodes } = await import(realMspCodesUrl);
const { default: MSP } = await import(realMspUrl);
const { default: mspDeduplicationQueue } = await import(realDedupUrl);
const { default: GUI } = await import(guiStubUrl);
const FC = globalThis[FC_STATE_ID];

mspHelper.init();

// Real fc.js, used only for getServoMixInputName().
const { FC: realFc } = await loadRealFc('servo-mixer-save-refused.test.mjs');
const { default: ServoMixRule } = await import(realServoMixRuleUrl);
const { default: ServoMixerRuleCollection } = await import(realServoMixerRuleCollectionUrl);
FC.getServoMixInputName = (input) => realFc.getServoMixInputName(input);

// Minimal jQuery stand-in for the modal body construction.
const makeEl = () => { const el = { append() { return el; }, text() { return el; } }; return el; };
globalThis.$ = () => makeEl();

const opened = globalThis.__servoMixerJBoxOpened;
const SET_MIXER = MSPCodes.MSP2_INAV_SET_SERVO_MIXER;

// Rule i has input INPUTS[i]; target = i, rate non-zero so the collection keeps it.
const INPUTS = [0, 1, 2];

function setupRules(count) {
    FC.SERVO_RULES = new ServoMixerRuleCollection();
    FC.SERVO_RULES.setServoCount(count); // getServoRulesCount() = 2 * count
    for (let i = 0; i < count; i++) {
        FC.SERVO_RULES.put(new ServoMixRule(i, INPUTS[i], 100 + i, 5, -1));
    }
}

/**
 * Runs sendServoMixer with N rules; refusedRuleIndexes (0-based) are answered with error:true.
 * Returns what happened. MSP.send_message is the only thing replaced.
 */
function run(count, refusedRuleIndexes) {
    setupRules(count);
    // Force the sender to walk exactly `count` rules.
    FC.SERVO_RULES.getServoRulesCount = () => count;
    GUI.logged.length = 0;
    opened.length = 0;
    const sent = [];
    let completeCalls = 0;
    let refusedCalls = 0;
    let sentAtComplete = null;
    const realSend = MSP.send_message;
    MSP.send_message = (code, payload, _cbSent, cb) => {
        sent.push({ code, payload: payload.slice() });
        const error = refusedRuleIndexes.includes(payload[0]);
        cb({ command: code, data: null, length: 0, error });
        return true;
    };
    try {
        mspHelper.sendServoMixer(() => { completeCalls++; sentAtComplete = sent.length; }, () => { refusedCalls++; });
    } finally {
        MSP.send_message = realSend;
    }
    return { sent, completeCalls, refusedCalls, sentAtComplete, logs: GUI.logged.slice(), modals: opened.slice() };
}

test('all rules accepted: onComplete once, after every rule, no log, no modal', () => {
    const r = run(3, []);
    assert.equal(r.sent.length, 3);
    assert.ok(r.sent.every((s) => s.code === SET_MIXER));
    assert.deepEqual(r.sent.map((s) => s.payload[0]), [0, 1, 2], 'rule indexes in order');
    assert.deepEqual(r.sent.map((s) => s.payload[2]), INPUTS, 'real ServoMixRule input encoded');
    assert.equal(r.completeCalls, 1);
    assert.equal(r.sentAtComplete, 3, 'onComplete only after the last rule was sent');
    assert.equal(r.refusedCalls, 0);
    assert.deepEqual(r.logs, []);
    assert.equal(r.modals.length, 0);
});

test('second of three refused: all sent, onComplete NOT called, rule 2 logged, one modal', () => {
    const r = run(3, [1]);
    assert.equal(r.sent.length, 3, 'rules after the refused one are still sent');
    assert.equal(r.completeCalls, 0, 'save chain must not continue to EEPROM write / reboot');
    assert.equal(r.refusedCalls, 1, 'the caller is told, so it can close its own progress UI');
    assert.equal(r.logs.length, 1);
    assert.equal(r.logs[0], 'servoMixerRuleRefused|2|' + realFc.getServoMixInputName(INPUTS[1]));
    assert.equal(r.modals.length, 1);
    assert.equal(r.modals[0].type, 'Modal');
    assert.equal(r.modals[0].options.title, 'servoMixerNotSavedTitle');
});

test('two rules refused: two log lines (rules 1 and 3), a single modal, no onComplete', () => {
    const r = run(3, [0, 2]);
    assert.equal(r.sent.length, 3);
    assert.equal(r.completeCalls, 0);
    assert.deepEqual(r.logs, [
        'servoMixerRuleRefused|1|' + realFc.getServoMixInputName(INPUTS[0]),
        'servoMixerRuleRefused|3|' + realFc.getServoMixInputName(INPUTS[2]),
    ]);
    assert.equal(r.modals.length, 1);
    assert.equal(r.modals[0].options.title, 'servoMixerNotSavedTitle');
});

test('last rule refused is still reported (not swallowed by the completion path)', () => {
    const r = run(3, [2]);
    assert.equal(r.completeCalls, 0);
    assert.equal(r.logs.length, 1);
    assert.equal(r.modals.length, 1);
});

/** Decoder-shaped object for the real handleResponse() -> completeRequest() path. */
function replyHandler(unsupported) {
    let response = null;
    const entry = { code: SET_MIXER, onFinish: (resp) => { response = resp; }, createdOn: Date.now(), sentOn: Date.now(), timer: setTimeout(() => {}, 1) };
    const handler = {
        code: SET_MIXER,
        unsupported,
        message_buffer: new ArrayBuffer(0),
        message_length_expected: 0,
        callbacks: [entry],
    };
    mspDeduplicationQueue.put(SET_MIXER);
    mspHelper.handleResponse(handler);
    return response;
}

test('completeRequest: FC error reply (unsupported=1) gives callback error === true', () => {
    const response = replyHandler(1);
    assert.notEqual(response, null, 'callback must fire');
    assert.strictEqual(response.error, true);
});

test('completeRequest: normal reply (unsupported=0) gives callback error === false', () => {
    const response = replyHandler(0);
    assert.notEqual(response, null, 'callback must fire');
    assert.strictEqual(response.error, false);
});

test('MSP2_INAV_MIXER: byte 9 is the rule count of a profile; without it two rules per servo', () => {
    const count = (...more) => {
        const bytes = Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 1, 18, ...more]);
        FC.MIXER_CONFIG = {};
        FC.MOTOR_RULES = { setMotorCount() {} };
        FC.SERVO_RULES = new ServoMixerRuleCollection();
        mspHelper.handleResponse({ code: MSPCodes.MSP2_INAV_MIXER, unsupported: 0, message_buffer: bytes.buffer, message_length_expected: bytes.length, callbacks: [] });
        return FC.SERVO_RULES.getServoRulesCount();
    };
    assert.deepEqual([count(72), count(42), count()], [72, 42, 36]);
});
