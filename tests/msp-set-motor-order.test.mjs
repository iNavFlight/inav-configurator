#!/usr/bin/env node
/**
 * The last MSP_SET_MOTOR the flight controller gets must be the last one that was requested.
 *
 * Bug: a motor value that the queue rejected, because the previous one had no response yet, was
 * tried again every 150 ms. It could go out after the stop, and the motor kept running. The same
 * happened when a value was sent again after its response was lost.
 *
 * Runs the real msp.js, serial_queue.js and MSPHelper.js against a connection that answers late
 * or not at all.
 */

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

import { makeHarness } from './helpers/harness.mjs';
import { makeMspLoader } from './helpers/mspHelperLoader.mjs';

mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1000 });

const { repoRoot, rewriteAndWrite } = makeHarness(import.meta.url, 'msp-set-motor-order.test.mjs', 'msp-set-motor-order-');
const { urls, loadMspHelper } = makeMspLoader(repoRoot, rewriteAndWrite);
const { default: mspHelper } = await import(loadMspHelper({}));
const { default: MSP } = await import(urls.msp);
const { default: MSPCodes } = await import(urls.mspCodes);
const { default: mspQueue } = await import(urls.mspQueue);
const { default: mspDeduplicationQueue } = await import(urls.dedup);
const { default: CONFIGURATOR } = await import(urls.configurator);

const SPIN = 1150;
const STOP = 1000;

let now = 0;
let sent = [];       // [time, value of motor 1]
let responses = [];  // [time, frame]
let responseTime;    // of the n-th request in ms, Infinity: lost

CONFIGURATOR.connection = {
    getTimeout: () => 6000, // slow serial link, the longest one
    send(buffer, callback) {
        const frame = new Uint8Array(buffer);
        const after = responseTime(sent.length);
        sent.push([now, frame[8] | frame[9] << 8]);
        callback({ bytesSent: frame.length });
        if (after !== Infinity) responses.push([now + after, responseFrame(frame[4] | frame[5] << 8)]);
    },
};
MSP.init();
MSP.setProcessData(mspHelper.handleResponse);

function responseFrame(code) {
    const body = [0, code & 0xFF, code >> 8, 0, 0];
    return [0x24, 0x58, 0x3E, ...body, body.reduce((crc, byte) => MSP._crc8_dvb_s2(crc, byte), 0)];
}

function pass(ms) {
    for (const end = now + ms; now < end; now++) {
        mock.timers.tick(1);
        while (responses.length && responses[0][0] <= now) {
            MSP.read({ data: new Uint8Array(responses.shift()[1]).buffer });
        }
    }
}

function setMotor(value, callback) {
    MSP.send_message(MSPCodes.MSP_SET_MOTOR, [value & 0xFF, value >> 8, ...Array(14).fill(0)], false, callback);
}

// Like the Mixer Wizard: a value every 10 ms, three short pulses every 800 ms, then the stop
function pulseAndStop(duration) {
    sent = [];
    const start = now;
    const pulse = setInterval(() => {
        const elapsed = (now - start) % 800;
        setMotor(elapsed < 100 && elapsed % 40 < 20 ? SPIN : STOP);
    }, 10);
    pass(duration);
    clearInterval(pulse);
    setMotor(STOP);
    const stopped = now;
    pass(20000);
    return sent.filter(([time, value]) => time >= stopped && value !== STOP).length;
}

for (const [name, time] of Object.entries({
    'fast link': () => 3,
    'response after 12 ms': () => 12,
    'slow link': () => 250,
    'every 20th response lost': (n) => (n % 20 === 2 ? Infinity : 12),
})) {
    test(`no motor value overtakes the stop: ${name}`, () => {
        responseTime = time;
        for (let duration = 1000; duration < 1800; duration += 37) {
            const late = pulseAndStop(duration);
            assert.equal(sent.at(-1)[1], STOP, `stopped after ${duration} ms: the motor keeps running`);
            assert.equal(late, 0, `stopped after ${duration} ms: old values went out after the stop`);
        }
    });
}

test('the stop still goes out when the response to the value before it is lost', () => {
    responseTime = (n) => (n === 0 ? Infinity : 3);
    sent = [];
    setMotor(SPIN);
    pass(50);
    setMotor(STOP);
    pass(10000);
    assert.deepEqual(sent.map(([, value]) => value), [SPIN, STOP]);
});

test('a stop that got lost is sent again', () => {
    responseTime = (n) => (n === 1 ? Infinity : 3);
    sent = [];
    setMotor(SPIN);
    pass(50);
    setMotor(STOP);
    pass(20000);
    assert.deepEqual(sent.map(([, value]) => value), [SPIN, STOP, STOP]);
});

test('the stop replaces a value that has not been sent yet', () => {
    responseTime = () => 3;
    sent = [];
    const replies = [];
    mspQueue.setSoftLock();
    setMotor(SPIN, (response) => replies.push(response));
    setMotor(STOP, () => replies.push('stop'));
    pass(10000);
    assert.deepEqual(sent.map(([, value]) => value), [STOP]);
    assert.deepEqual(replies, [false, 'stop']);
});

test('the stop waits as long as the value before it has no response', () => {
    responseTime = (n) => (n === 0 ? 20000 : 3);
    sent = [];
    CONFIGURATOR.connection.getTimeout = () => 15000;
    setMotor(SPIN);
    pass(50);
    setMotor(STOP);
    pass(30000);
    CONFIGURATOR.connection.getTimeout = () => 6000;
    assert.deepEqual(sent.map(([, value]) => value), [SPIN, STOP]);
});

test('a value that still waits at the disconnect does not go out after a reconnect', () => {
    responseTime = (n) => (n === 0 ? Infinity : 3);
    sent = [];
    setMotor(STOP);
    pass(50);
    setMotor(SPIN);
    pass(500);
    mspQueue.flush();
    mspDeduplicationQueue.flush();
    MSP.disconnect_cleanup();
    pass(10000);
    assert.deepEqual(sent.map(([, value]) => value), [STOP]);
});

test('a replaced value reports back, so nobody waits for it', () => {
    responseTime = () => 100;
    const replies = [];
    setMotor(SPIN, () => replies.push('first'));
    setMotor(SPIN, (response) => replies.push(response));
    setMotor(STOP, () => replies.push('stop'));
    pass(1000);
    assert.deepEqual(replies.sort(), [false, 'first', 'stop']);
});
